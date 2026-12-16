"""Deeper synthetic simulation of the NextMusic recommender upgrade.

Models:
 - 4 listener archetypes (loyalist, explorer, mood-driven, artist-fan)
 - 3 seeds x 4 archetypes x 15 sessions x 12 picks per variant
 - session mood drift, time-of-day energy curve
 - per-track and per-artist fatigue, novelty/familiarity decay
 - skip thresholds, seek_back, like probability
 - ablation: baseline / no-bandit / no-regret / no-dpp / full
 - calibration of the regret model (predicted skip prob vs actual)

Run:
    python sim_recommender.py
"""
import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from recommender.bandit import LinUCBBandit, context_vector
from recommender.regret import SkipRegretModel, features as regret_features
from recommender.dpp import mmr_select

DIM = 32
N_CLUSTERS = 6
N_TRACKS = 700
N_ARTISTS = 90


def make_catalog(seed: int = 11) -> dict:
    rng = np.random.default_rng(seed)
    centers = rng.normal(size=(N_CLUSTERS, DIM)).astype(np.float32)
    centers /= np.linalg.norm(centers, axis=1, keepdims=True)
    cluster = rng.integers(0, N_CLUSTERS, size=N_TRACKS)
    mert = centers[cluster] + 0.35 * rng.normal(size=(N_TRACKS, DIM)).astype(np.float32)
    mert /= np.linalg.norm(mert, axis=1, keepdims=True)
    energy = np.clip(rng.normal(0.55, 0.18, size=N_TRACKS), 0.05, 0.98).astype(np.float32)
    bpm = (energy * 100 + rng.normal(0, 12, size=N_TRACKS)).astype(np.float32)
    popularity = rng.random(N_TRACKS).astype(np.float32)
    is_seed = rng.random(N_TRACKS) < 0.35
    artist = rng.integers(0, N_ARTISTS, size=N_TRACKS)
    hash01 = rng.random(N_TRACKS).astype(np.float32)
    # hidden "trap" latent: some tracks have long intros / bad vocal that cause skips
    # regardless of audio similarity. Learned by regret from fatigue/seed signals.
    trap = (rng.random(N_TRACKS) < 0.12).astype(np.float32)
    return {
        "n": N_TRACKS, "mert": mert, "cluster": cluster, "energy": energy,
        "bpm": bpm, "popularity": popularity, "is_seed": is_seed,
        "artist": artist, "hash01": hash01, "trap": trap,
        "clusters": [centers[i] for i in range(N_CLUSTERS)],
    }


ARCHETYPES = [
    ("loyalist", 0.55, 0.15, 0.50, 0.20, 35, 0.10),
    ("explorer", 0.58, 0.10, 0.20, 0.80, 70, 0.12),
    ("mood", 0.52, 0.45, 0.15, 0.40, 50, 0.20),
    ("artist_fan", 0.57, 0.10, 0.70, 0.25, 40, 0.10),
]


def make_user(cat: dict, arche, seed: int) -> dict:
    name, strict, efocus, afocus, novelty, discovery, amp = arche
    rng = np.random.default_rng(seed + (sum(ord(ch) for ch in name) % 1000))
    c = int(rng.integers(0, N_CLUSTERS))
    taste = cat["clusters"][c] + 0.25 * rng.normal(size=DIM).astype(np.float32)
    taste /= (np.linalg.norm(taste) + 1e-9)
    n_fav = int(2 + afocus * 8)
    fav = set(int(x) for x in rng.choice(N_ARTISTS, size=n_fav, replace=False))
    curve = np.zeros(24, dtype=np.float32)
    for h in range(24):
        base = 0.45 + amp * math.sin((h - 6) / 24.0 * 2 * math.pi)
        curve[h] = float(np.clip(base, 0.15, 0.9))
    # Contextual mood: taste shifts toward a different cluster in the evening.
    c2 = (c + 1 + int(rng.integers(0, N_CLUSTERS - 1))) % N_CLUSTERS
    taste_evening = cat["clusters"][c2] + 0.30 * rng.normal(size=DIM).astype(np.float32)
    taste_evening /= (np.linalg.norm(taste_evening) + 1e-9)
    return {
        "name": name, "taste": taste, "taste_evening": taste_evening,
        "strictness": strict, "energy_focus": efocus,
        "artist_focus": afocus, "novelty": novelty, "discovery": discovery,
        "fav_artists": fav, "energy_curve": curve,
    }


def _fatigue(state: dict, n: int) -> np.ndarray:
    last = state["last_played_h"]
    hrs = np.maximum(0.0, state["now_h"] - last)
    seen = last > -1e6
    fat = np.zeros(n, dtype=np.float32)
    m1 = seen & (hrs < 0.75)
    fat[m1] = 4.0
    m2 = seen & (hrs >= 0.75) & (hrs < 72.0)
    if m2.any():
        fat[m2] = (1.40 * np.exp(-hrs[m2] / 8.0) + 0.35 * np.exp(-hrs[m2] / 48.0)).astype(np.float32)
    return fat


def _common_terms(cat: dict, state: dict, current_idx, discovery: int, energy_slider: int):
    n = cat["n"]
    q = cat["mert"][current_idx] if current_idx is not None else state["mood"]
    audio_sim = cat["mert"] @ q
    d_norm = discovery / 100.0
    p_cnt = state["plays_count"]
    taste_sat = np.tanh(state["taste_score"] / 12.0)
    fatigue = _fatigue(state, n)
    pop = cat["popularity"]
    is_seed = cat["is_seed"].astype(np.float32)
    if d_norm >= 0.5:
        k = (d_norm - 0.5) * 2.0
        disc_sc = 0.22 * k / (1.0 + p_cnt) - 0.26 * k * pop - 0.24 * k * is_seed
    else:
        k = (0.5 - d_norm) * 2.0
        disc_sc = 0.28 * k * is_seed + 0.16 * k * taste_sat
    explore_k = 0.10 * max(0.0, d_norm - 0.35)
    expl = explore_k * (1.0 / np.sqrt(1.0 + p_cnt)) * cat["hash01"]
    eng_pen = 0.30 * np.abs(cat["energy"] - energy_slider / 100.0)
    fit = audio_sim + 0.14 * taste_sat + disc_sc - fatigue - eng_pen + expl
    return fit, audio_sim, fatigue, taste_sat, d_norm


def score_baseline(cat, user, state, current_idx, recent_ids, energy_slider, discovery, bpm_match):
    fit, _, _, _, _ = _common_terms(cat, state, current_idx, discovery, energy_slider)
    if current_idx is not None:
        fit[current_idx] = -999.0
    for r in recent_ids:
        fit[r] = -999.0
    order = np.argsort(fit)[::-1]
    return order[:24].tolist(), None


def score_upgraded(cat, user, state, current_idx, recent_ids, energy_slider, discovery, bpm_match,
                   ctx_vec, bandit, regret,
                   use_bandit: bool, use_regret: bool, use_dpp: bool):
    fit, audio_sim, fatigue, taste_sat, d_norm = _common_terms(cat, state, current_idx, discovery, energy_slider)
    n = cat["n"]
    is_seed = cat["is_seed"].astype(np.float32)
    p_cnt = state["plays_count"]
    s_cnt = state["skip_count"]

    p_skip = np.zeros(n, dtype=np.float32)
    if use_regret and regret is not None and regret.n > 0:
        w = regret.w
        if len(w) == 9:
            z = (w[0] * audio_sim + w[1] * np.minimum(4.0, fatigue) / 4.0 + w[3] * taste_sat
                 + w[4] * np.log1p(p_cnt) / 4.0 + w[5] * np.log1p(s_cnt) / 4.0
                 + w[6] * d_norm + w[7] * is_seed + w[8])
            z = np.clip(z, -20.0, 20.0)
            p_skip = (1.0 / (1.0 + np.exp(-z))).astype(np.float32)
            fit = fit - 1.15 * p_skip

    if use_bandit and bandit is not None and bandit.n_arms > 1:
        scores = bandit.score_all(ctx_vec)
        mean = float(np.mean(scores))
        cb = np.zeros(n, dtype=np.float32)
        for cl in range(N_CLUSTERS):
            d = float(np.clip((scores[cl % bandit.n_arms] - mean) * 0.12, -0.12, 0.12))
            cb[cat["cluster"] == cl] = d
        fit = fit + cb

    if current_idx is not None:
        fit[current_idx] = -999.0
    for r in recent_ids:
        fit[r] = -999.0
    order = np.argsort(fit)[::-1]
    cands = [int(i) for i in order[:80] if fit[i] > -500]
    if use_dpp and cands:
        raw = [(i, float(fit[i])) for i in cands]
        pre = mmr_select(raw, cat["mert"], min(len(raw), 24), lam=0.88)
        return pre if pre else cands[:24], p_skip
    return cands[:24], p_skip


def simulate(cat, user, variant: str, seed: int = 5, sessions: int = 15, picks: int = 12):
    use_bandit = variant in ("full", "no-regret", "no-dpp")
    use_regret = variant in ("full", "no-bandit", "no-dpp")
    use_dpp = variant in ("full", "no-bandit", "no-regret")
    rng = np.random.default_rng(seed)
    bandit = LinUCBBandit(N_CLUSTERS)
    regret = SkipRegretModel()
    for arm in range(bandit.n_arms):
        bandit.remember(f"__w_{arm}", arm, context_vector(12, 1, 65, 45, 80), 0)
        bandit.update(f"__w_{arm}", 0.0)

    # global state across sessions
    n = cat["n"]
    state = {
        "now_h": 0.0,
        "last_played_h": np.full(n, -1e9, dtype=np.float32),
        "plays_count": np.zeros(n, dtype=np.float32),
        "skip_count": np.zeros(n, dtype=np.float32),
        "taste_score": np.zeros(n, dtype=np.float32),
        "mood": user["taste"].copy(),
    }

    comps, skips, likes, played = [], 0, 0, 0
    clusters_played = []
    artist_played = []
    session_lens = []
    calib_pairs = []  # (pred_skip_prob, actual_skip)

    for s in range(sessions):
        hour = int(rng.integers(0, 24))
        weekday = int(rng.integers(0, 7))
        day_offset = s // 3  # 3 sessions per day
        state["now_h"] = day_offset * 24.0 + hour
        discovery = user["discovery"]
        energy_slider = int(round(user["energy_curve"][hour] * 100))
        bpm_match = 80
        ctx = context_vector(hour, weekday, energy_slider, discovery, bpm_match)
        # contextual mood: evening shifts toward secondary taste cluster
        evening_w = 0.55 if hour >= 18 or hour < 4 else 0.10
        state["mood"] = (1 - evening_w) * user["taste"] + evening_w * user["taste_evening"]
        drift = rng.normal(0, 0.05, size=DIM).astype(np.float32)
        state["mood"] = state["mood"] + drift
        state["mood"] /= (np.linalg.norm(state["mood"]) + 1e-9)

        recent_ids = []
        current_idx = None
        sess_plays = 0
        for step in range(picks):
            if variant == "baseline":
                order, _ = score_baseline(cat, user, state, current_idx, recent_ids,
                                          energy_slider, discovery, bpm_match)
                p_skip_arr = None
            else:
                order, p_skip_arr = score_upgraded(
                    cat, user, state, current_idx, recent_ids, energy_slider, discovery, bpm_match,
                    ctx, bandit, regret, use_bandit, use_regret, use_dpp)
            if not order:
                break
            pick = order[0]
            # true completion: depends on audio_sim (current mood), energy, artist,
            # fatigue (recently played -> skip), seed/discovery interaction, and trap latent.
            base = float(np.dot(cat["mert"][pick], state["mood"]))
            e_fit = 1.0 - min(1.0, abs(float(cat["energy"][pick]) - energy_slider / 100.0) * 1.6)
            artist_bonus = 0.15 * user["artist_focus"] if int(cat["artist"][pick]) in user["fav_artists"] else 0.0
            hrs_since = state["now_h"] - float(state["last_played_h"][pick])
            fatigue_pen = 0.35 if (state["last_played_h"][pick] > -1e6 and hrs_since < 0.75) else (
                0.15 * math.exp(-max(0.0, hrs_since) / 8.0) if state["last_played_h"][pick] > -1e6 else 0.0)
            seed_disc_pen = 0.12 if (cat["is_seed"][pick] and discovery >= 60) else 0.0
            trap_pen = 0.18 * float(cat["trap"][pick])
            comp = (0.50 * (0.5 + 0.5 * base) + 0.28 * e_fit + 0.10 * float(cat["popularity"][pick])
                    + artist_bonus - fatigue_pen - seed_disc_pen - trap_pen)
            comp += rng.normal(0, 0.07)
            comp = float(np.clip(comp, 0.0, 1.0))

            is_skip = comp < user["strictness"]
            is_like = comp > 0.82
            played += 1
            sess_plays += 1
            comps.append(comp)
            if is_skip:
                skips += 1
            if is_like:
                likes += 1
            clusters_played.append(int(cat["cluster"][pick]))
            artist_played.append(int(cat["artist"][pick]))

            # calibration for regret
            if p_skip_arr is not None and len(p_skip_arr) > pick:
                calib_pairs.append((float(p_skip_arr[pick]), 1.0 if is_skip else 0.0))

            # update state
            state["last_played_h"][pick] = state["now_h"]
            state["plays_count"][pick] += 1
            if is_skip:
                state["skip_count"][pick] += 1
            state["taste_score"][pick] += (1.2 if is_like else (0.5 if not is_skip else -1.0))

            # online learning
            if variant != "baseline":
                if use_bandit:
                    bandit.remember(f"{s}_{step}_{pick}", int(cat["cluster"][pick]), ctx, s)
                    bandit.update(f"{s}_{step}_{pick}", 1.0 + 0.5 * comp if not is_skip else -1.2)
                if use_regret:
                    # trening na tych samych cechach, ktore widzi inferencja
                    _audio = float(np.dot(cat["mert"][pick], state["mood"]))
                    _fat = float(_fatigue(state, n)[pick])
                    _tsat = float(math.tanh(state["taste_score"][pick] / 12.0))
                    _pc = float(state["plays_count"][pick])
                    _sc = float(state["skip_count"][pick])
                    xf = regret_features(_audio, _fat, 0.0, _tsat, _pc, _sc,
                                         discovery / 100.0, bool(cat["is_seed"][pick]))
                    regret.remember(f"{s}_{step}_{pick}", xf, s)
                    regret.update(f"{s}_{step}_{pick}", is_skip)

            recent_ids.append(pick)
            current_idx = pick
        session_lens.append(sess_plays)

    comp_arr = np.array(comps) if comps else np.array([0.0])
    ent = 0.0
    if clusters_played:
        counts = np.bincount(clusters_played, minlength=N_CLUSTERS).astype(np.float64)
        p = counts / counts.sum()
        ent = float(-np.sum([x * math.log(x + 1e-12) for x in p if x > 0]))
    artist_ent = 0.0
    if artist_played:
        counts = np.bincount(artist_played, minlength=N_ARTISTS).astype(np.float64)
        p = counts / counts.sum()
        artist_ent = float(-np.sum([x * math.log(x + 1e-12) for x in p if x > 0]))

    calib = None
    if len(calib_pairs) > 30:
        arr = np.array(calib_pairs)
        pred, actual = arr[:, 0], arr[:, 1]
        # Brier + bin-wise calibration error
        brier = float(np.mean((pred - actual) ** 2))
        bins = np.linspace(0, 1, 6)
        ece = 0.0
        for i in range(5):
            m = (pred >= bins[i]) & (pred < bins[i + 1])
            if m.sum() > 0:
                ece += (m.sum() / len(pred)) * abs(pred[m].mean() - actual[m].mean())
        calib = {"brier": brier, "ece": float(ece)}

    return {
        "plays": played,
        "skip_rate": skips / max(1, played),
        "completion_mean": float(comp_arr.mean()),
        "completion_p25": float(np.percentile(comp_arr, 25)),
        "like_rate": likes / max(1, played),
        "cluster_entropy": ent,
        "artist_entropy": artist_ent,
        "avg_session": float(np.mean(session_lens)) if session_lens else 0.0,
        "calibration": calib,
    }


def aggregate(cat, variants, seeds=(5, 6, 7), sessions=12, picks=10):
    results = {v: [] for v in variants}
    for arche in ARCHETYPES:
        for sd in seeds:
            user = make_user(cat, arche, sd)
            for v in variants:
                results[v].append(simulate(cat, user, v, seed=sd, sessions=sessions, picks=picks))
    agg = {}
    for v, rows in results.items():
        keys = ("skip_rate", "completion_mean", "completion_p25", "like_rate",
                "cluster_entropy", "artist_entropy", "avg_session")
        out = {k: float(np.mean([r[k] for r in rows])) for k in keys}
        out["_std"] = {k: float(np.std([r[k] for r in rows])) for k in keys}
        cal = [r["calibration"] for r in rows if r.get("calibration")]
        if cal:
            out["brier"] = float(np.mean([c["brier"] for c in cal]))
            out["ece"] = float(np.mean([c["ece"] for c in cal]))
        out["plays"] = int(np.mean([r["plays"] for r in rows]))
        agg[v] = out
    return agg


def main():
    cat = make_catalog()
    variants = ["baseline", "no-bandit", "no-regret", "no-dpp", "full"]
    agg = aggregate(cat, variants, seeds=(5, 6), sessions=12, picks=10)
    cols = ["baseline", "no-bandit", "no-regret", "no-dpp", "full"]
    print("=== Synthetic simulation: 4 archetypes x 2 seeds x 12 sessions x 10 picks ===")
    header = f"{'metric':<18}" + "".join(f"{c:>13}" for c in cols)
    print(header)
    for k in ("skip_rate", "completion_mean", "completion_p25", "like_rate",
              "cluster_entropy", "artist_entropy", "avg_session", "brier", "ece"):
        row = f"{k:<18}"
        for c in cols:
            val = agg[c].get(k)
            sd = (agg[c].get("_std") or {}).get(k, 0.0)
            row += f"{val:>9.3f}±{sd:<3.2f}" if val is not None else f"{'n/a':>13}"
        print(row)


if __name__ == "__main__":
    main()
