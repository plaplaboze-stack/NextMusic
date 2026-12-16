"""Synthetic simulation: baseline recommender vs upgraded (bandit + regret + DPP).

Run:
    python sim_recommender.py

Builds a synthetic catalog (clusters in MERT space, per-track energy/bpm),
a synthetic listener with a latent taste vector and skipping behaviour, then
runs N listening sessions for both systems and prints comparison metrics.
"""
import math
import os
import random
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from recommender.bandit import LinUCBBandit, context_vector, cluster_delta, reward_from_outcome
from recommender.regret import SkipRegretModel, features as regret_features
from recommender.dpp import mmr_select

RNG = np.random.default_rng(7)


def normalize(v):
    n = np.linalg.norm(v)
    return v / n if n > 1e-9 else v


def make_catalog(n_tracks=1500, n_clusters=6, dim=64, seed=11):
    rng = np.random.default_rng(seed)
    centers = rng.normal(size=(n_clusters, dim)).astype(np.float32)
    centers /= np.linalg.norm(centers, axis=1, keepdims=True)
    cluster_of = rng.integers(0, n_clusters, size=n_tracks)
    mert = centers[cluster_of] + 0.35 * rng.normal(size=(n_tracks, dim)).astype(np.float32)
    mert = mert / np.linalg.norm(mert, axis=1, keepdims=True)
    energy = np.clip(rng.normal(0.55, 0.18, size=n_tracks), 0.05, 0.98).astype(np.float32)
    bpm = (energy * 100 + rng.normal(0, 12, size=n_tracks)).astype(np.float32)
    popularity = rng.random(n_tracks).astype(np.float32)
    is_seed = (rng.random(n_tracks) < 0.35)
    return {
        "mert": mert, "cluster": cluster_of, "energy": energy, "bpm": bpm,
        "popularity": popularity, "is_seed": is_seed,
        "clusters": [normalize(centers[i]) for i in range(n_clusters)],
        "n": n_tracks,
    }


def make_user(cat, seed=3):
    rng = np.random.default_rng(seed)
    c = int(rng.integers(0, len(cat["clusters"])))
    taste = normalize(cat["clusters"][c] + 0.2 * rng.normal(size=cat["mert"].shape[1]).astype(np.float32))
    return {
        "taste": taste,
        "fav_energy": float(np.clip(rng.normal(0.6, 0.15), 0.15, 0.9)),
        "discovery": 45,
        "strictness": 0.58,   # completion threshold below which a track is skipped
    }


def true_completion(user, cat, i, rng):
    base = float(np.dot(cat["mert"][i], user["taste"]))
    e_fit = 1.0 - min(1.0, abs(float(cat["energy"][i]) - user["fav_energy"]) * 1.6)
    sim = 0.5 + 0.5 * base
    comp = 0.55 * sim + 0.30 * e_fit + 0.15 * float(cat["popularity"][i])
    comp += rng.normal(0, 0.07)
    return float(np.clip(comp, 0.0, 1.0))


def score_baseline(cat, user, current_idx, recent, energy_slider, discovery, bpm_match, rng):
    n = cat["n"]
    q = cat["mert"][current_idx] if current_idx is not None else user["taste"]
    audio_sim = cat["mert"] @ q
    d_norm = discovery / 100.0
    fit = np.empty(n, dtype=np.float32)
    for i in range(n):
        p_cnt = 1 if i in recent else 0
        fatigue = 4.0 if (i in recent and recent[i] < 0.75) else 0.0
        if d_norm >= 0.5:
            k = (d_norm - 0.5) * 2.0
            disc_sc = (0.22 * k / (1.0 + p_cnt)) - 0.26 * k * cat["popularity"][i] - (0.24 * k if cat["is_seed"][i] else 0.0)
        else:
            k = (0.5 - d_norm) * 2.0
            disc_sc = (0.28 * k if cat["is_seed"][i] else 0.0)
        explore_k = 0.10 * max(0.0, d_norm - 0.35)
        expl = explore_k * (1.0 / math.sqrt(1.0 + p_cnt)) * (hash(str(i)) % 1000 / 1000.0)
        eng_pen = 0.30 * abs(float(cat["energy"][i]) - energy_slider / 100.0)
        fit[i] = float(audio_sim[i]) + disc_sc - fatigue - eng_pen + expl
    if current_idx is not None:
        fit[current_idx] = -999.0
    for i in recent:
        fit[i] = -999.0
    order = np.argsort(fit)[::-1]
    return [int(i) for i in order[:24]]


def score_upgraded(cat, user, current_idx, recent, energy_slider, discovery, bpm_match, rng,
                   bandit, regret, ctx_vec):
    n = cat["n"]
    q = cat["mert"][current_idx] if current_idx is not None else user["taste"]
    audio_sim = cat["mert"] @ q
    d_norm = discovery / 100.0
    fit = np.empty(n, dtype=np.float32)
    for i in range(n):
        p_cnt = 1 if i in recent else 0
        fatigue = 4.0 if (i in recent and recent[i] < 0.75) else 0.0
        if d_norm >= 0.5:
            k = (d_norm - 0.5) * 2.0
            disc_sc = (0.22 * k / (1.0 + p_cnt)) - 0.26 * k * cat["popularity"][i] - (0.24 * k if cat["is_seed"][i] else 0.0)
        else:
            k = (0.5 - d_norm) * 2.0
            disc_sc = (0.28 * k if cat["is_seed"][i] else 0.0)
        explore_k = 0.10 * max(0.0, d_norm - 0.35)
        expl = explore_k * (1.0 / math.sqrt(1.0 + p_cnt)) * (hash(str(i)) % 1000 / 1000.0)
        eng_pen = 0.30 * abs(float(cat["energy"][i]) - energy_slider / 100.0)
        p_skip = 0.0
        if regret.n > 0:
            xf = regret_features(float(audio_sim[i]), fatigue, 0.0, 0.0, p_cnt, 0, d_norm, bool(cat["is_seed"][i]))
            p_skip = regret.predict(xf)
        cb = cluster_delta(bandit, ctx_vec, int(cat["cluster"][i]), 0.12)
        fit[i] = float(audio_sim[i]) + disc_sc - fatigue - eng_pen + expl - 1.15 * p_skip + cb
    if current_idx is not None:
        fit[current_idx] = -999.0
    for i in recent:
        fit[i] = -999.0
    order = np.argsort(fit)[::-1]
    cands = [int(i) for i in order[:80] if fit[i] > -500]
    raw = [(i, float(fit[i])) for i in cands]
    pre = mmr_select(raw, cat["mert"], min(len(raw), 24), lam=0.88)
    return pre if pre else cands[:24]


def simulate(cat, user, upgraded: bool, sessions=25, picks_per_session=8, seed=5):
    rng = np.random.default_rng(seed)
    bandit = LinUCBBandit(len(cat["clusters"]))
    regret = SkipRegretModel()
    for arm in range(bandit.n_arms):
        bandit.remember(f"__warm_{arm}", arm, context_vector(12, 1, 65, 45, 80), 0)
        bandit.update(f"__warm_{arm}", 0.0)

    completions, skips, likes, played, sessions_len = [], 0, 0, 0, []
    clusters_played = []
    for s in range(sessions):
        hour = int(rng.integers(0, 24))
        weekday = int(rng.integers(0, 7))
        energy = int(rng.integers(30, 95))
        discovery = user["discovery"]
        bpm_match = 80
        ctx = context_vector(hour, weekday, energy, discovery, bpm_match)
        recent = {}
        current = None
        sess_plays = 0
        for step in range(picks_per_session):
            if upgraded:
                order = score_upgraded(cat, user, current, recent, energy, discovery, bpm_match, rng,
                                       bandit, regret, ctx)
            else:
                order = score_baseline(cat, user, current, recent, energy, discovery, bpm_match, rng)
            if not order:
                break
            pick = order[0]
            comp = true_completion(user, cat, pick, rng)
            played += 1
            sess_plays += 1
            completions.append(comp)
            clusters_played.append(int(cat["cluster"][pick]))
            is_skip = comp < user["strictness"]
            if is_skip:
                skips += 1
            else:
                likes += 1 if comp > 0.82 else 0
            if upgraded:
                _audio = float(np.dot(cat["mert"][pick], user["taste"]))
                xf = regret_features(_audio, 0.0, 0.0, 0.0, 1 if pick in recent else 0, 0, discovery / 100.0, bool(cat["is_seed"][pick]))
                bandit.remember(f"sim_{s}_{step}_{pick}", int(cat["cluster"][pick]), ctx, s)
                reward = 1.0 + 0.5 * comp if not is_skip else -1.2
                bandit.update(f"sim_{s}_{step}_{pick}", reward)
                regret.remember(f"sim_{s}_{step}_{pick}", xf, s)
                regret.update(f"sim_{s}_{step}_{pick}", is_skip)
            recent[pick] = 0.5 + 0.1 * rng.random()
            current = pick
        sessions_len.append(sess_plays)
    comp = np.array(completions)
    ent = 0.0
    if clusters_played:
        counts = np.bincount(clusters_played, minlength=len(cat["clusters"])).astype(np.float64)
        p = counts / counts.sum()
        ent = float(-np.sum([x * math.log(x + 1e-12) for x in p if x > 0]))
    return {
        "plays": played,
        "skip_rate": skips / max(1, played),
        "completion_mean": float(comp.mean()) if len(comp) else 0.0,
        "completion_p25": float(np.percentile(comp, 25)) if len(comp) else 0.0,
        "like_rate": likes / max(1, played),
        "cluster_entropy": ent,
        "avg_session": float(np.mean(sessions_len)),
    }


def main():
    cat = make_catalog()
    user = make_user(cat)
    base = simulate(cat, user, upgraded=False)
    up = simulate(cat, user, upgraded=True)
    print("=== Synthetic simulation (25 sessions, 8 picks each) ===")
    print(f"{'metric':<20}{'baseline':>12}{'upgraded':>12}{'delta':>12}")
    for k in ("plays", "skip_rate", "completion_mean", "completion_p25", "like_rate", "cluster_entropy", "avg_session"):
        b, u = base[k], up[k]
        print(f"{k:<20}{b:>12.3f}{u:>12.3f}{u - b:>+12.3f}")


if __name__ == "__main__":
    main()
