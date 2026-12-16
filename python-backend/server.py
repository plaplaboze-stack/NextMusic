import hashlib
import json
import math
import os
import random
import sqlite3
import threading
import time
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from collections import deque
from urllib.parse import parse_qs, quote, urlparse

import numpy as np

from recommender.bandit import LinUCBBandit, context_vector, cluster_delta, reward_from_outcome
from recommender.regret import SkipRegretModel, features as regret_features
from recommender.dpp import mmr_select, dpp_select

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "user_taste.db")
SEEDS_PATH = os.path.join(BASE_DIR, "my_seeds.json")
INDEX_PATH = os.path.join(BASE_DIR, "music_index.npz")
META_PATH = os.path.join(BASE_DIR, "music_meta.json")
PORT = 8000

import mimetypes
from urllib.parse import unquote

MUSIC_DIRS = [
    os.path.expanduser("~/storage/music"),
    os.path.expanduser("~/storage/downloads"),
]
AUDIO_EXTS = (".mp3", ".flac", ".m4a", ".ogg", ".wav", ".opus", ".aac")

def list_local_audio():
    items = []
    seen = set()
    for base in MUSIC_DIRS:
        if not os.path.isdir(base):
            continue
        for root, _, files in os.walk(base):
            if "PulseMusic" in root:
                continue
            for fn in files:
                if fn.lower().endswith(AUDIO_EXTS):
                    full = os.path.join(root, fn)
                    real = os.path.realpath(full)
                    if real in seen:
                        continue
                    seen.add(real)
                    name = os.path.splitext(fn)[0]
                    parts = name.split(" - ", 1)
                    artist = parts[0].strip() if len(parts) == 2 else "Lokalna biblioteka"
                    title = parts[1].strip() if len(parts) == 2 else name
                    items.append({
                        "id": "local_" + hashlib.md5(real.encode("utf-8")).hexdigest()[:16],
                        "title": title,
                        "artist": artist,
                        "audioUrl": "/api/local-file?path=" + quote(real),
                        "thumb": "/icon-192.png",
                        "fallbackThumb": "/icon-192.png",
                        "localPath": real,
                    })
                    if len(items) >= 300:
                        return items
    return items


LOG_PATH = os.path.join(BASE_DIR, "pulsemusic.log")
LOG_BUF = deque(maxlen=250)
LOG_LOCK = threading.Lock()

def add_log(tag, msg):
    line = f"[{datetime.now().strftime('%H:%M:%S')}] [{tag}] {msg}"
    with LOG_LOCK:
        LOG_BUF.append(line)
        try:
            with open(LOG_PATH, "a", encoding="utf-8") as f:
                f.write(line + "\n")
        except Exception:
            pass


EVENT_WEIGHTS = {
    "play_start": 0.0,
    "skip_early": -2.0,
    "skip_heard": 0.0,
    "skip_mood": 0.0,
    "skip_dislike": -3.0,
    "skip_mid": -0.8,
    "skip_late": 0.3,
    "complete": 1.0,
    "seek_back": 3.0,
    "queue_add": 2.5,
    "manual_play": 4.0,
    "search": 0.2,
}

db_lock = threading.Lock()
conn = sqlite3.connect(DB_PATH, check_same_thread=False)
conn.row_factory = sqlite3.Row


class MusicVectorEngine:
    def __init__(self):
        self.ready = False
        self.meta = []
        self.id_to_idx = {}
        self.mert = None
        self.mel = None
        self.rhy = None
        self.tim = None
        self.mulan = None
        self.has_mulan = False
        self.bpm = None
        self.camelot = []
        self.energy = None
        self.loudness = None
        self.popularity = None
        self.is_seed = None
        self.clusters = []
        self.clusters_tim = []
        self.clusters_rhy = []
        self.clusters_mel = []
        self.load()

    def load(self):
        if not (os.path.exists(INDEX_PATH) and os.path.exists(META_PATH)):
            self.ready = False
            return False
        try:
            with open(META_PATH, "r", encoding="utf-8") as f:
                meta = json.load(f)
            npz = np.load(INDEX_PATH, allow_pickle=False)
            n = min(len(meta), len(npz["mert"]))
            if n == 0:
                self.ready = False
                return False

            self.meta = meta[:n]
            self.id_to_idx = {m["id"]: i for i, m in enumerate(self.meta)}

            def norm_mat(arr):
                m = np.nan_to_num(arr[:n].astype(np.float32), nan=0.0)
                norms = np.linalg.norm(m, axis=1, keepdims=True) + 1e-9
                return m / norms

            self.mert = norm_mat(npz["mert"])
            self.mel = norm_mat(npz["merit_mel"]) if "merit_mel" in npz else None
            self.rhy = norm_mat(npz["merit_rhy"]) if "merit_rhy" in npz else None
            self.tim = norm_mat(npz["merit_tim"]) if "merit_tim" in npz else None

            if "mulan" in npz:
                mu = np.nan_to_num(npz["mulan"][:n].astype(np.float32), nan=0.0)
                mu_norms = np.linalg.norm(mu, axis=1, keepdims=True)
                self.has_mulan = bool(np.any(mu_norms > 1e-6))
                self.mulan = mu / (mu_norms + 1e-9)
            else:
                self.has_mulan = False
                self.mulan = None

            self.bpm = np.nan_to_num(npz["bpm"][:n].astype(np.float32), nan=120.0)
            self.camelot = [str(c) for c in npz["camelot"][:n]]
            self.energy = np.nan_to_num(npz["energy"][:n].astype(np.float32), nan=0.5)
            self.loudness = np.nan_to_num(npz["loudness_db"][:n].astype(np.float32), nan=-14.0)
            self.popularity = np.nan_to_num(npz["popularity"][:n].astype(np.float32), nan=0.5)
            self.is_seed = np.array([bool(m.get("is_seed", False)) for m in self.meta], dtype=bool)
            self._build_taste_clusters()
            self.ready = True
            return True
        except Exception as e:
            print("Błąd ładowania indeksu:", e)
            self.ready = False
            return False

    def _build_taste_clusters(self, max_k=5):
        seed_idxs = np.where(self.is_seed)[0]
        if len(seed_idxs) < 3:
            seed_idxs = np.arange(len(self.meta))
        if len(seed_idxs) == 0 or len(self.meta) == 0:
            self.clusters = []
            self.clusters_tim, self.clusters_rhy, self.clusters_mel = [], [], []
            return
        vecs = self.mert[seed_idxs]
        k = min(max_k, max(1, len(vecs) // 4))
        labels = np.zeros(len(seed_idxs), dtype=int)
        if k <= 1:
            c = vecs.mean(axis=0)
            self.clusters = [c / (np.linalg.norm(c) + 1e-9)]
        else:
            rng = np.random.default_rng(42)
            centroids = vecs[rng.choice(len(vecs), size=k, replace=False)].copy()
            for _ in range(10):
                sims = vecs @ centroids.T
                labels = np.argmax(sims, axis=1)
                for j in range(k):
                    pts = vecs[labels == j]
                    if len(pts) > 0:
                        c = pts.mean(axis=0)
                        centroids[j] = c / (np.linalg.norm(c) + 1e-9)
            self.clusters = [centroids[j] for j in range(k)]

        # Multi-space centroidy (ulepszaja cold start bez sesji):
        # kazdy klaster dostaje tez centroid w przestrzeni timbre/rhythm/melody.
        self.clusters_tim = [None] * len(self.clusters)
        self.clusters_rhy = [None] * len(self.clusters)
        self.clusters_mel = [None] * len(self.clusters)
        for j in range(len(self.clusters)):
            pts_mask = labels == j
            if not np.any(pts_mask):
                continue
            sub = seed_idxs[pts_mask]
            for mat, out in ((self.tim, self.clusters_tim), (self.rhy, self.clusters_rhy), (self.mel, self.clusters_mel)):
                if mat is None:
                    continue
                c = mat[sub].mean(axis=0)
                nm = float(np.linalg.norm(c)) + 1e-9
                out[j] = c / nm

    @staticmethod
    def camelot_score(c1: str, c2: str) -> float:
        if not c1 or not c2 or len(c1) < 2 or len(c2) < 2:
            return 0.5
        try:
            n1, l1 = int(c1[:-1]), c1[-1].upper()
            n2, l2 = int(c2[:-1]), c2[-1].upper()
        except ValueError:
            return 0.5
        if n1 == n2 and l1 == l2:
            return 1.0
        if n1 == n2 and l1 != l2:
            return 0.90  # Względna durowa/molowa (np. 8A <-> 8B)
        diff = min((n1 - n2) % 12, (n2 - n1) % 12)
        if l1 == l2 and diff == 1:
            return 0.85  # Sąsiad na kole kwintowym (np. 8A <-> 9A)
        if l1 == l2 and diff == 2:
            return 0.50  # Energy boost (+2)
        return 0.0

    @staticmethod
    def bpm_score(b1: float, b2: float) -> float:
        if b1 <= 0 or b2 <= 0:
            return 0.5
        ratios = [abs(b2 - b1) / b1, abs(b2 * 2.0 - b1) / b1, abs(b2 * 0.5 - b1) / b1]
        best_diff = min(ratios)
        return math.exp(-(best_diff ** 2) / (2 * (0.08 ** 2)))

    @staticmethod
    def target_volume(loud_db: float) -> int:
        # Normalizacja głośności względem -14 dB dla YouTube IFrame (skala 35-100)
        delta = -14.0 - float(loud_db)
        vol = 80.0 * (10.0 ** (delta / 40.0))
        return int(max(35, min(100, round(vol))))


engine_lock = threading.Lock()
engine = MusicVectorEngine()

# Online models (bandit + regret) – persisted next to DB.
BANDIT_PATH = os.path.join(BASE_DIR, "bandit_state.json")
REGRET_PATH = os.path.join(BASE_DIR, "regret_state.json")
bandit_model = LinUCBBandit.load(BANDIT_PATH, 1)
regret_model = SkipRegretModel.load(REGRET_PATH)
_model_lock = threading.Lock()


def _save_models():
    try:
        with _model_lock:
            bandit_model.save(BANDIT_PATH)
            regret_model.save(REGRET_PATH)
    except Exception:
        pass


def init_db():
    with db_lock:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ts INTEGER NOT NULL,
                hour INTEGER NOT NULL,
                event_type TEXT NOT NULL,
                video_id TEXT,
                title TEXT,
                artist TEXT,
                position_sec REAL DEFAULT 0,
                duration_sec REAL DEFAULT 0,
                weight REAL DEFAULT 0,
                discovery INTEGER DEFAULT 50,
                energy INTEGER DEFAULT 50,
                bpm_match INTEGER DEFAULT 50,
                meta TEXT
            );
            CREATE TABLE IF NOT EXISTS tracks_cache (
                video_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                artist TEXT NOT NULL,
                thumb TEXT,
                fallback_thumb TEXT,
                source TEXT DEFAULT 'seed',
                play_count INTEGER DEFAULT 0,
                skip_early_count INTEGER DEFAULT 0,
                last_played_ts INTEGER DEFAULT 0,
                taste_score REAL DEFAULT 0.0
            );
            CREATE TABLE IF NOT EXISTS ab_tests (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ts INTEGER NOT NULL,
                seed_id TEXT,
                winner TEXT NOT NULL,
                pro_side TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS lyrics_cache (
                cache_key TEXT PRIMARY KEY,
                data_json TEXT NOT NULL,
                ts INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS favorite_artists (
                artist_key TEXT PRIMARY KEY,
                artist_name TEXT,
                crawled INTEGER DEFAULT 0,
                ts INTEGER DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS saved_queues (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ts INTEGER NOT NULL,
                name TEXT,
                tracks_json TEXT NOT NULL
            );
            """
        )

        try:
            conn.execute("ALTER TABLE tracks_cache ADD COLUMN cooldown_until INTEGER DEFAULT 0")
            conn.commit()
        except Exception:
            pass
        conn.execute("""
            CREATE TABLE IF NOT EXISTS worker_pending (
                video_id TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL,
                ts INTEGER NOT NULL
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS rec_context (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ts INTEGER NOT NULL,
                video_id TEXT NOT NULL,
                cluster_idx INTEGER DEFAULT 0,
                hour INTEGER,
                weekday INTEGER,
                energy INTEGER,
                discovery INTEGER,
                bpm_match INTEGER,
                outcome TEXT DEFAULT '',
                reward REAL DEFAULT 0.0
            )
        """)
        conn.execute("""
            CREATE INDEX IF NOT EXISTS idx_rec_context_video ON rec_context(video_id, ts)
        """)
        # P1 #33: Crowd Wisdom (mirror tabeli z AppDatabase.java; wypelniana przez crowd-sync)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS crowd_links (
                source_id TEXT NOT NULL,
                target_id TEXT NOT NULL,
                score REAL DEFAULT 0.5,
                source_tag TEXT DEFAULT 'ytm',
                ts INTEGER NOT NULL,
                PRIMARY KEY (source_id, target_id)
            )
        """)
        # P2 #36: user rules (explicit)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS user_rules (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                kind TEXT NOT NULL,
                target TEXT NOT NULL,
                weight REAL DEFAULT 1.0,
                ts INTEGER NOT NULL
            )
        """)
        # P1 #30: federated learning state
        conn.execute("""
            CREATE TABLE IF NOT EXISTS federated_state (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                last_pull_ts INTEGER DEFAULT 0,
                last_push_ts INTEGER DEFAULT 0,
                n_peers INTEGER DEFAULT 0,
                agg_b_json TEXT DEFAULT ''
            )
        """)
        try:
            conn.execute("ALTER TABLE events ADD COLUMN play_id TEXT DEFAULT ''")
            conn.commit()
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE favorite_artists ADD COLUMN freq INTEGER DEFAULT 0")
            conn.commit()
        except Exception:
            pass
        conn.commit()


def record_event(payload: dict):
    now = int(time.time())
    hour = datetime.now().hour
    ev_type = str(payload.get("event_type", "play_start"))
    play_id = str(payload.get("play_id") or "")
    vid = str(payload.get("video_id") or "")
    title = str(payload.get("title") or "")
    artist = str(payload.get("artist") or "")
    thumb = str(payload.get("thumb") or "")
    fb_thumb = str(payload.get("fallback_thumb") or "")
    pos = float(payload.get("position_sec") or 0.0)
    dur = float(payload.get("duration_sec") or 0.0)
    _disc = payload.get("discovery")
    _eng = payload.get("energy")
    _bpm = payload.get("bpm_match")
    disc = 45 if _disc is None else int(_disc)
    eng = 65 if _eng is None else int(_eng)
    bpm = 80 if _bpm is None else int(_bpm)
    meta = json.dumps(payload.get("meta") or {}, ensure_ascii=False)
    # Jeśli użytkownik szybko pominął utwór, który wcześniej lubił -> zamień na skip_mood (bez psucia stałego gustu!)
    if ev_type == "skip_early" and vid:
        with db_lock:
            row = conn.execute("SELECT taste_score, source FROM tracks_cache WHERE video_id = ?", (vid,)).fetchone()
        if row and (float(row[0] or 0) >= 1.5 or str(row[1] or "") in ("liked", "playlist")):
            ev_type = "skip_mood"
            payload["event_type"] = "skip_mood"

    weight = EVENT_WEIGHTS.get(ev_type, 0.0)
    cooldown_until = 0
    if ev_type == "skip_heard":
        cooldown_until = now + 14 * 86400  # 14 dni przerwy bez kary
    elif ev_type == "skip_dislike":
        cooldown_until = now + 180 * 86400
    elif ev_type in ("skip_early", "skip_mood"):
        # Quarantine: po 3 skipach tego utworu -> 30 dni bez rankingu, ale zapis zostaje
        # w tracks_cache i events (model regret/bandit nadal sie uczy z negatywnego sygnalu).
        with db_lock:
            _row = conn.execute("SELECT skip_early_count, taste_score FROM tracks_cache WHERE video_id = ?", (vid,)).fetchone()
        if _row and (int(_row[0] or 0) >= 3 or float(_row[1] or 0.0) <= -3.0):
            cooldown_until = now + 30 * 86400

    with db_lock:
        conn.execute(
            """
            INSERT INTO events (ts, hour, event_type, video_id, title, artist, position_sec, duration_sec, weight, discovery, energy, bpm_match, meta, play_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (now, hour, ev_type, vid, title, artist, pos, dur, weight, disc, eng, bpm, meta, play_id),
        )
        if vid and title:
            conn.execute(
                """
                INSERT INTO tracks_cache (video_id, title, artist, thumb, fallback_thumb, source, play_count, skip_early_count, last_played_ts, taste_score)
                VALUES (?, ?, ?, ?, ?, 'live', ?, ?, ?, ?)
                ON CONFLICT(video_id) DO UPDATE SET
                    title = CASE WHEN excluded.title != '' THEN excluded.title ELSE tracks_cache.title END,
                    artist = CASE WHEN excluded.artist != '' THEN excluded.artist ELSE tracks_cache.artist END,
                    thumb = CASE WHEN excluded.thumb != '' THEN excluded.thumb ELSE tracks_cache.thumb END,
                    play_count = tracks_cache.play_count + ?,
                    skip_early_count = tracks_cache.skip_early_count + ?,
                    last_played_ts = CASE WHEN ? > 0 THEN ? ELSE tracks_cache.last_played_ts END,
                    taste_score = tracks_cache.taste_score + ?, cooldown_until = MAX(COALESCE(tracks_cache.cooldown_until, 0), ?)
                """,
                (
                    vid, title, artist, thumb, fb_thumb,
                    1 if ev_type == "play_start" else 0,
                    1 if ev_type in ("skip_early", "skip_dislike") else 0,
                    now if ev_type == "play_start" else 0,
                    weight,
                    1 if ev_type == "play_start" else 0,
                    1 if ev_type in ("skip_early", "skip_dislike") else 0,
                    now if ev_type == "play_start" else 0,
                    now if ev_type == "play_start" else 0,
                    weight,
                    cooldown_until,
                ),
            )
        conn.commit()

    # Online learning: attribute outcome to the recently recommended context.
    if vid:
        try:
            if ev_type in ("skip_early", "skip_mood", "skip_dislike", "skip_mid", "skip_late", "complete", "seek_back"):
                comp = (pos / dur) if dur and dur > 0 else 0.0
                comp = max(0.0, min(1.0, comp))
                skipped = ev_type in ("skip_early", "skip_mood", "skip_dislike", "skip_mid")
                # P0 #24 (deadlock): _model_lock i db_lock NIE moga byc zagniezdzone.
                with _model_lock:
                    regret_model.update(vid, skipped)
                    _need_cal = regret_model.n > 0 and (regret_model.n % 60 == 0)
                    reward = reward_from_outcome(ev_type, comp)
                    if bandit_model.update(vid, reward):
                        bandit_model.dirty = True
                # P1 #35: log czynnikow do rec_context (opcjonalnie) - tu tylko reward/outcome
                if _need_cal:
                    try: regret_model.fit_platt()
                    except Exception: pass
                # zapis rec_context poza _model_lock (kolejnosc zawsze db_lock -> model)
                with db_lock:
                    conn.execute(
                        "UPDATE rec_context SET outcome = ?, reward = ? WHERE id = (SELECT id FROM rec_context WHERE video_id = ? ORDER BY id DESC LIMIT 1)",
                        (ev_type, reward, vid),
                    )
                    conn.commit()
                _save_models()
        except Exception as e:
            add_log("ERR", f"online update: {e}")


def save_seeds(payload: dict):
    tracks = payload.get("tracks") or []
    subs = payload.get("subscriptions") or []
    clean_tracks, seen = [], set()
    with db_lock:
        for tr in tracks:
            vid = str(tr.get("id") or "").strip()
            if not vid or vid in seen:
                continue
            seen.add(vid)
            title = str(tr.get("title") or "").strip()
            artist = str(tr.get("artist") or "Nieznany").strip()
            thumb = str(tr.get("thumb") or "").strip()
            fb = str(tr.get("fallbackThumb") or "").strip()
            src = str(tr.get("source") or "ytmusic").strip()
            clean_tracks.append({"video_id": vid, "title": title, "artist": artist, "thumb": thumb, "source": src})
            conn.execute(
                """
                INSERT INTO tracks_cache (video_id, title, artist, thumb, fallback_thumb, source)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(video_id) DO UPDATE SET
                    title = excluded.title,
                    artist = excluded.artist,
                    thumb = CASE WHEN excluded.thumb != '' THEN excluded.thumb ELSE tracks_cache.thumb END,
                    fallback_thumb = CASE WHEN excluded.fallback_thumb != '' THEN excluded.fallback_thumb ELSE tracks_cache.fallback_thumb END
                """,
                (vid, title, artist, thumb, fb, src),
            )
        conn.commit()
    export_obj = {"exported_at": datetime.now().isoformat(), "total_tracks": len(clean_tracks), "tracks": clean_tracks, "subscriptions": subs}
    with open(SEEDS_PATH, "w", encoding="utf-8") as f:
        json.dump(export_obj, f, ensure_ascii=False, indent=2)
    return export_obj



def get_phase5_metrics():
    with db_lock:
        outcomes = [
            dict(r) for r in conn.execute(
                "SELECT video_id, event_type, hour FROM events WHERE event_type IN ('skip_early','skip_mid','skip_late','complete') ORDER BY id ASC"
            ).fetchall()
        ]
        plays_cnt = conn.execute("SELECT COUNT(*) FROM events WHERE event_type = 'play_start'").fetchone()[0]
        early_cnt = conn.execute("SELECT COUNT(*) FROM events WHERE event_type = 'skip_early'").fetchone()[0]
        ab_rows = [dict(r) for r in conn.execute("SELECT winner, pro_side FROM ab_tests").fetchall()]
        non_seed_cache = {
            r[0] for r in conn.execute("SELECT video_id FROM tracks_cache WHERE source NOT IN ('liked','playlist')").fetchall()
        }

    # Passa bez skipu + Discovery Success Rate
    cur_streak, max_streak = 0, 0
    disc_pos, disc_tot = 0, 0
    buckets = {"rano": 0, "dzien": 0, "wieczor": 0, "noc": 0}

    for ev in outcomes:
        b_name, _ = get_time_bucket(ev["hour"])
        buckets[b_name] += 1
        is_good = ev["event_type"] in ("complete", "skip_late")
        if is_good:
            cur_streak += 1
            if cur_streak > max_streak:
                max_streak = cur_streak
        else:
            cur_streak = 0

        vid = ev["video_id"]
        is_discovery = False
        if engine.ready and vid in engine.id_to_idx:
            is_discovery = not bool(engine.is_seed[engine.id_to_idx[vid]])
        elif vid in non_seed_cache:
            is_discovery = True
        if is_discovery:
            disc_tot += 1
            if is_good:
                disc_pos += 1

    disc_rate = round((disc_pos / disc_tot) * 100, 1) if disc_tot > 0 else 0.0
    early_rate = round((early_cnt / plays_cnt) * 100, 1) if plays_cnt > 0 else 0.0
    ab_pro_wins = sum(1 for r in ab_rows if r["winner"] == r["pro_side"])
    return {
        "discovery_success_rate": disc_rate,
        "discovery_samples": disc_tot,
        "early_skip_rate": early_rate,
        "max_streak": max_streak,
        "cur_streak": cur_streak,
        "hourly_buckets": buckets,
        "ab_total": len(ab_rows),
        "ab_pro_wins": ab_pro_wins,
    }


def generate_ab_test(payload: dict):
    if not engine.ready:
        return {"error": "Wgraj najpierw music_index.npz z Kaggle."}
    seed_id = str(payload.get("current_id") or "")
    if seed_id not in engine.id_to_idx:
        seed_id = engine.meta[0]["id"]

    with engine_lock:
        seed_meta = dict(engine.meta[engine.id_to_idx[seed_id]])
        seed_artist = seed_meta.get("artist", "")

    _d = payload.get("discovery"); _e = payload.get("energy"); _b = payload.get("bpm_match")
    pro_res = recommend_pro({
        "current_id": seed_id,
        "current_artist": seed_artist,
        "recent_ids": [seed_id],
        "discovery": 55 if _d is None else _d,
        "energy": 65 if _e is None else _e,
        "bpm_match": 85 if _b is None else _b,
        "limit": 6,
    })["tracks"]

    # Zestaw 2: Symulacja klasycznego algorytmu (głównie popularność + brak Camelota/fali/skipów)
    with engine_lock:
        s_idx = engine.id_to_idx[seed_id]
        s_mert = engine.mert[s_idx]
        sims = engine.mert @ s_mert
        classic_scores = 0.55 * sims + 0.45 * engine.popularity
        order = np.argsort(classic_scores)[::-1]
        classic_tracks = []
        for idx in order:
            idx = int(idx)
            m = engine.meta[idx]
            if m["id"] == seed_id:
                continue
            classic_tracks.append({
                "id": m["id"],
                "title": m["title"],
                "artist": m["artist"],
                "thumb": m.get("thumb") or f"https://i.ytimg.com/vi/{m['id']}/maxresdefault.jpg",
                "fallbackThumb": f"https://i.ytimg.com/vi/{m['id']}/hqdefault.jpg",
                "meta_info": f"{round(float(engine.bpm[idx]))} BPM · {engine.camelot[idx]} · pop {int(engine.popularity[idx]*100)}%",
            })
            if len(classic_tracks) >= 6:
                break

    # Dodaj meta_info do pro_res dopiero do ujawnienia po głosowaniu
    pro_clean = []
    for t in pro_res:
        t_copy = dict(t)
        t_copy["meta_info"] = t_copy.pop("reason", "")
        pro_clean.append(t_copy)

    pro_side = random.choice(["A", "B"])
    return {
        "seed": seed_meta,
        "pro_side": pro_side,
        "set_a": pro_clean if pro_side == "A" else classic_tracks,
        "set_b": classic_tracks if pro_side == "A" else pro_clean,
    }


def save_ab_vote(payload: dict):
    seed_id = str(payload.get("seed_id") or "")
    winner = str(payload.get("winner") or "")
    pro_side = str(payload.get("pro_side") or "")
    if winner in ("A", "B") and pro_side in ("A", "B"):
        with db_lock:
            conn.execute(
                "INSERT INTO ab_tests (ts, seed_id, winner, pro_side) VALUES (?, ?, ?, ?)",
                (int(time.time()), seed_id, winner, pro_side),
            )
            conn.commit()
        add_log("AI", f"Wynik slepego testu A/B: wybral={winner}, PRO_v4={pro_side}")
    return get_phase5_metrics()



def get_recap(period="week"):
    now = int(time.time())
    days_map = {"week": 7, "month": 30, "quarter": 90, "year": 365, "all": 36500}
    days = days_map.get(period, 7)
    cutoff = now - days * 86400

    with db_lock:
        evs = [
            dict(r) for r in conn.execute(
                "SELECT ts, hour, event_type, video_id, title, artist, position_sec, duration_sec, weight FROM events WHERE ts >= ? ORDER BY ts ASC",
                (cutoff,)
            ).fetchall()
        ]

    plays = [e for e in evs if e["event_type"] == "play_start" and e["video_id"]]
    outcomes = [e for e in evs if e["event_type"] in ("complete", "skip_late", "skip_mid", "skip_early") and e["video_id"]]

    # Szacowany czas słuchania
    total_sec = 0.0
    for o in outcomes:
        pos = float(o["position_sec"] or 0.0)
        dur = float(o["duration_sec"] or 0.0)
        if o["event_type"] == "complete" and dur > 0:
            total_sec += min(600.0, dur)
        elif pos > 0:
            total_sec += min(600.0, pos)
    if total_sec < len(plays) * 30 and len(plays) > 0:
        total_sec = max(total_sec, len(plays) * 165.0)

    artist_counts, track_counts, track_meta = {}, {}, {}
    for pl in plays:
        vid = pl["video_id"]
        art = (pl["artist"] or "Nieznany").strip()
        tit = (pl["title"] or "Utwor").strip()
        artist_counts[art] = artist_counts.get(art, 0) + 1
        track_counts[vid] = track_counts.get(vid, 0) + 1
        track_meta[vid] = {"id": vid, "title": tit, "artist": art}

    def get_thumb(vid):
        if engine.ready and vid in engine.id_to_idx:
            return engine.meta[engine.id_to_idx[vid]].get("thumb") or f"https://i.ytimg.com/vi/{vid}/maxresdefault.jpg"
        return f"https://i.ytimg.com/vi/{vid}/maxresdefault.jpg"

    top_artists = [
        {"artist": a, "plays": c, "minutes": round((c * (total_sec / max(1, len(plays)))) / 60.0)}
        for a, c in sorted(artist_counts.items(), key=lambda x: x[1], reverse=True)[:5]
    ]
    top_tracks = [
        {**track_meta[vid], "plays": c, "thumb": get_thumb(vid), "fallbackThumb": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"}
        for vid, c in sorted(track_counts.items(), key=lambda x: x[1], reverse=True)[:5]
    ]

    # Rozkład stylów / energii / BPM / pór dnia
    bpms, energies, cam_counts, style_counts = [], [], {}, {}
    disc_count, good_outcomes = 0, 0
    buckets = {"rano": 0, "dzien": 0, "wieczor": 0, "noc": 0}

    for pl in plays:
        b_name, _ = get_time_bucket(pl["hour"])
        buckets[b_name] += 1
        vid = pl["video_id"]
        if engine.ready and vid in engine.id_to_idx:
            idx = engine.id_to_idx[vid]
            b = float(engine.bpm[idx])
            e = float(engine.energy[idx])
            bpms.append(b)
            energies.append(e)
            c = engine.camelot[idx]
            cam_counts[c] = cam_counts.get(c, 0) + 1
            if not bool(engine.is_seed[idx]):
                disc_count += 1
            g = (engine.meta[idx].get("genre") or "").strip()
            if not g:
                if b < 95: g = "Chill / Ambient"
                elif b < 118: g = "Groove / Mid-Tempo"
                elif b < 134: g = "Electronic / Dance"
                else: g = "High Tempo"
            style_counts[g] = style_counts.get(g, 0) + 1

    for o in outcomes:
        if o["event_type"] in ("complete", "skip_late"):
            good_outcomes += 1

    top_styles = [{"label": k, "count": v} for k, v in sorted(style_counts.items(), key=lambda x: x[1], reverse=True)[:5]]
    if not top_styles:
        top_styles = [{"label": k.capitalize(), "count": v} for k, v in buckets.items() if v > 0]

    # Seria do wykresu słupkowego (7, 10 lub 12 słupków)
    n_bars = 7 if period == "week" else (10 if period == "month" else 12)
    span = max(86400, (now - cutoff) if period != "all" else (max(86400, (now - evs[0]["ts"]) if evs else 7 * 86400)))
    step_sec = span / n_bars
    start_ts = now - span
    series = []
    DAY_NAMES = ["Pn", "Wt", "Sr", "Cz", "Pt", "So", "Nd"]
    MONTH_NAMES = ["Sty", "Lut", "Mar", "Kwi", "Maj", "Cze", "Lip", "Sie", "Wrz", "Paz", "Lis", "Gru"]
    for i in range(n_bars):
        b_start = start_ts + i * step_sec
        b_end = b_start + step_sec
        cnt = sum(1 for pl in plays if b_start <= pl["ts"] < b_end + (1 if i == n_bars - 1 else 0))
        dt = datetime.fromtimestamp(b_start + step_sec * 0.5)
        if period == "week":
            lbl = DAY_NAMES[dt.weekday()]
        elif period == "year":
            lbl = MONTH_NAMES[dt.month - 1]
        else:
            lbl = dt.strftime("%d.%m")
        series.append({"label": lbl, "value": cnt})

    avg_bpm = round(float(np.mean(bpms))) if bpms else 120
    avg_energy = round(float(np.mean(energies)) * 100) if energies else 60
    top_cam = max(cam_counts.items(), key=lambda x: x[1])[0] if cam_counts else "8A"
    disc_pct = round((disc_count / len(plays)) * 100) if plays else 0
    skip_free_pct = round((good_outcomes / len(outcomes)) * 100) if outcomes else 100

    # Archetyp słuchacza
    dom_bucket = max(buckets.items(), key=lambda x: x[1])[0]
    if disc_pct >= 50:
        archetype = "Lowca Niszy"
        arch_desc = "Często sięgasz po nowych, nieznanych wykonawców spoza głównych list."
    elif dom_bucket == "noc":
        archetype = "Nocny Odkrywca"
        arch_desc = "Twoje najlepsze sesje muzyczne rozkręcają się późnym wieczorem i w nocy."
    elif avg_bpm >= 124:
        archetype = "Architekt Pulsu"
        arch_desc = "Wybierasz wyraziste tempo i dynamiczne przejścia bez zwalniania."
    else:
        archetype = "Koneser Klimatu"
        arch_desc = "Cenisz spójną barwę dźwięku i płynny przepływ nastroju."

    return {
        "period": period,
        "total_plays": len(plays),
        "total_minutes": max(0, round(total_sec / 60.0)),
        "unique_tracks": len(track_counts),
        "unique_artists": len(artist_counts),
        "discovery_pct": disc_pct,
        "skip_free_pct": skip_free_pct,
        "avg_bpm": avg_bpm,
        "avg_energy": avg_energy,
        "top_camelot": top_cam,
        "archetype": archetype,
        "archetype_desc": arch_desc,
        "top_artists": top_artists,
        "top_tracks": top_tracks,
        "top_styles": top_styles,
        "hourly_buckets": buckets,
        "series": series,
    }



import re
try:
    import requests as _req
except Exception:
    _req = None
_ytm_instance = None
def get_ytm():
    global _ytm_instance
    if _ytm_instance is not None:
        return _ytm_instance
    try:
        from ytmusicapi import YTMusic
        _ytm_instance = YTMusic()
        return _ytm_instance
    except Exception as e:
        add_log("ERR", f"ytmusicapi init blad: {e}")
        return None



def worker_queue_db(op, vid=None, item=None):
    with db_lock:
        try:
            if op == "add" and vid and item:
                conn.execute("INSERT OR REPLACE INTO worker_pending (video_id, payload_json, ts) VALUES (?, ?, ?)", (vid, json.dumps(item, ensure_ascii=False), int(time.time())))
                conn.commit()
            elif op == "del" and vid:
                conn.execute("DELETE FROM worker_pending WHERE video_id = ?", (vid,))
                conn.commit()
            elif op == "load":
                rows = conn.execute("SELECT payload_json FROM worker_pending ORDER BY ts ASC").fetchall()
                return [json.loads(r[0]) for r in rows]
        except Exception as e:
            add_log("ERR", f"worker_queue_db({op}): {e}")
    return []

def artist_db_handler(action, artist_name):
    akey = str(artist_name or "").lower().strip()
    if not akey:
        return 0, False
    with db_lock:
        if action == "mark_crawled":
            conn.execute(
                "INSERT INTO favorite_artists (artist_key, artist_name, crawled, ts) VALUES (?, ?, 1, ?) ON CONFLICT(artist_key) DO UPDATE SET crawled=1, ts=excluded.ts",
                (akey, artist_name, int(time.time()))
            )
            conn.commit()
            return 0, True
        row = conn.execute("SELECT crawled FROM favorite_artists WHERE artist_key = ?", (akey,)).fetchone()
        already = bool(row and row[0] == 1)
        cnt = conn.execute(
            "SELECT COUNT(DISTINCT video_id) FROM tracks_cache WHERE lower(artist) LIKE ? AND skip_early_count = 0",
            (f"%{akey}%",)
        ).fetchone()[0]
        return cnt, already


def _clean_lrc_q(s):
    s = re.sub(r"[\(\[].*?[\)\]]", " ", str(s or ""))
    s = re.sub(r"\b(feat\.?|ft\.?|official|video|audio|lyrics|hd|4k)\b", " ", s, flags=re.I)
    return re.sub(r"\s+", " ", s).strip()


def parse_lrc(lrc_text):
    synced = []
    for line in (lrc_text or "").splitlines():
        m = re.findall(r"\[(\d+):(\d+(?:\.\d+)?)\]", line)
        txt = re.sub(r"\[\d+:\d+(?:\.\d+)?\]", "", line).strip()
        if m and txt:
            for mm, ss in m:
                synced.append({"time": int(mm) * 60 + float(ss), "text": txt})
    synced.sort(key=lambda x: x["time"])
    return synced



THUMB_CACHE = {}

def fetch_thumb_bytes(vid="", url=""):
    key = f"{vid}::{url}"
    if key in THUMB_CACHE:
        return THUMB_CACHE[key]
    cands = []
    if url and url.startswith("http"):
        cands.append(url)
    if vid and not vid.startswith("local_"):
        cands.extend([
            f"https://i.ytimg.com/vi/{vid}/sddefault.jpg",
            f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
            f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg",
        ])
    headers = {"User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36"}
    for u in cands:
        try:
            if _req is None:
                break
            r = _req.get(u, headers=headers, timeout=5)
            if r.status_code == 200 and len(r.content) > 1200:
                mime = r.headers.get("Content-Type", "image/jpeg").split(";")[0]
                if len(THUMB_CACHE) > 250:
                    THUMB_CACHE.pop(next(iter(THUMB_CACHE)))
                THUMB_CACHE[key] = (mime, r.content)
                return mime, r.content
        except Exception:
            pass
    icon_p = os.path.join(BASE_DIR, "icon-192.png")
    if os.path.exists(icon_p):
        with open(icon_p, "rb") as f:
            return "image/png", f.read()
    return None, None

def get_lyrics_data(artist, title, video_id=""):
    ca, ct = _clean_lrc_q(artist), _clean_lrc_q(title)
    ckey = f"{ca.lower()}::{ct.lower()}"
    with db_lock:
        row = conn.execute("SELECT data_json FROM lyrics_cache WHERE cache_key = ?", (ckey,)).fetchone()
        if row:
            try:
                return json.loads(row[0])
            except Exception:
                pass

    res = {"synced": [], "plain": [], "source": "brak"}
    if _req is not None and ct:
        try:
            r = _req.get("https://lrclib.net/api/get", params={"artist_name": ca, "track_name": ct}, timeout=6)
            items = [r.json()] if r.status_code == 200 else []
            if not items or (not items[0].get("syncedLyrics") and not items[0].get("plainLyrics")):
                r2 = _req.get("https://lrclib.net/api/search", params={"q": f"{ca} {ct}"}, timeout=6)
                if r2.status_code == 200 and r2.json():
                    items = r2.json()
            if items:
                best = items[0]
                if best.get("syncedLyrics"):
                    res["synced"] = parse_lrc(best["syncedLyrics"])
                    res["plain"] = [x["text"] for x in res["synced"]]
                    res["source"] = "LRCLIB (sync)"
                elif best.get("plainLyrics"):
                    res["plain"] = [l.strip() for l in best["plainLyrics"].splitlines() if l.strip()]
                    res["source"] = "LRCLIB"
        except Exception:
            pass

    ytm = get_ytm()
    if not res["plain"] and ytm is not None and video_id:
        try:
            wp = ytm.get_watch_playlist(videoId=video_id, limit=5)
            lid = wp.get("lyrics")
            if lid:
                try:
                    ly = ytm.get_lyrics(lid, timestamps=True)
                except TypeError:
                    ly = ytm.get_lyrics(lid)
                raw_ly = ly.get("lyrics") if ly else None
                if isinstance(raw_ly, list) and raw_ly:
                    synced_yt = []
                    for item in raw_ly:
                        txt = getattr(item, "text", None) if not isinstance(item, dict) else item.get("text")
                        st_ms = getattr(item, "start_time", None) if not isinstance(item, dict) else item.get("start_time")
                        if txt and str(txt).strip():
                            t_sec = (float(st_ms) / 1000.0) if st_ms is not None else -1.0
                            synced_yt.append({"time": t_sec, "text": str(txt).strip()})
                    if synced_yt:
                        if any(x["time"] >= 0 for x in synced_yt):
                            res["synced"] = [x for x in synced_yt if x["time"] >= 0]
                        res["plain"] = [x["text"] for x in synced_yt]
                        res["source"] = "YouTube Music (sync)"
                elif isinstance(raw_ly, str) and raw_ly.strip():
                    res["plain"] = [l.strip() for l in raw_ly.splitlines() if l.strip()]
                    res["source"] = "YouTube Music"
        except Exception:
            pass

    if res["plain"]:
        with db_lock:
            conn.execute(
                "INSERT OR REPLACE INTO lyrics_cache (cache_key, data_json, ts) VALUES (?, ?, ?)",
                (ckey, json.dumps(res, ensure_ascii=False), int(time.time()))
            )
            conn.commit()
    return res


def translate_lines(lines, target="pl"):
    if not lines or _req is None:
        return lines
    out = []
    # Tłumaczymy paczkami po 25 linijek, oddzielonych separatorem
    chunk_size = 25
    for i in range(0, len(lines), chunk_size):
        chunk = lines[i : i + chunk_size]
        joined = "\n".join(chunk)
        try:
            r = _req.get(
                "https://translate.googleapis.com/translate_a/single",
                params={"client": "gtx", "sl": "auto", "tl": target, "dt": "t", "q": joined},
                timeout=8
            )
            if r.status_code == 200:
                tr_txt = "".join(seg[0] for seg in r.json()[0] if seg and seg[0])
                parts = tr_txt.split("\n")
                if len(parts) == len(chunk):
                    out.extend([p.strip() for p in parts])
                    continue
        except Exception:
            pass
        # Fallback po pojedynczym lub oryginale
        out.extend(chunk)
    return out


def search_ytm_rich(query):
    ytm = get_ytm()
    if not ytm or not query:
        return {"songs": [], "artists": [], "albums": []}
    songs, artists, albums = [], [], []
    try:
        for it in ytm.search(query, filter="songs", limit=15):
            vid = it.get("videoId")
            if not vid: continue
            art = ((it.get("artists") or [{}])[0]).get("name", "Nieznany")
            th = (it.get("thumbnails") or [{}])[-1].get("url", "")
            extra = {}
            if engine.ready and vid in engine.id_to_idx:
                ix = engine.id_to_idx[vid]
                extra = {"bpm": round(float(engine.bpm[ix])), "camelot": engine.camelot[ix], "indexed": True}
            songs.append({
                "id": vid, "title": it.get("title", ""), "artist": art,
                "duration": it.get("duration", ""),
                "thumb": f"https://i.ytimg.com/vi/{vid}/maxresdefault.jpg",
                "fallbackThumb": th or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                **extra
            })
    except Exception:
        pass
    try:
        for it in ytm.search(query, filter="artists", limit=6):
            if it.get("browseId"):
                artists.append({
                    "browseId": it["browseId"],
                    "name": it.get("artist") or it.get("title", ""),
                    "thumb": (it.get("thumbnails") or [{}])[-1].get("url", ""),
                })
    except Exception:
        pass
    try:
        for it in ytm.search(query, filter="albums", limit=6):
            if it.get("browseId"):
                albums.append({
                    "browseId": it["browseId"],
                    "title": it.get("title", ""),
                    "artist": ((it.get("artists") or [{}])[0]).get("name", ""),
                    "year": it.get("year", ""),
                    "thumb": (it.get("thumbnails") or [{}])[-1].get("url", ""),
                })
    except Exception:
        pass
    return {"songs": songs, "artists": artists, "albums": albums}


_VIEWS_CACHE = {}

def _fmt_views_pl(raw):
    if raw is None or raw == "":
        return ""
    s = str(raw).strip()
    if s.isdigit():
        n = int(s)
        if n >= 1_000_000_000:
            return f"{n / 1e9:.1f}".replace(".", ",") + " mld wyśw."
        if n >= 1_000_000:
            val = f"{n / 1e6:.1f}".replace(".", ",") if n < 10_000_000 else str(round(n / 1e6))
            return f"{val} mln wyśw."
        if n >= 1_000:
            return f"{round(n / 1e3)} tys. wyśw."
        return f"{n} wyśw."
    import re as _re
    m = _re.search(r"([\d.,]+)\s*([BMKbmktT])?", s)
    if not m:
        return s
    num = m.group(1).replace(".", ",")
    suf = (m.group(2) or "").upper()
    if suf == "B":
        return f"{num} mld wyśw."
    if suf == "M":
        return f"{num} mln wyśw."
    if suf == "K":
        return f"{num} tys. wyśw."
    return f"{num} wyśw."

def _enrich_views_parallel(ytm, items, limit=25):
    from concurrent.futures import ThreadPoolExecutor as _TPE
    need = [t for t in items[:limit] if not t.get("views") and t.get("id")]
    if not need:
        return
    for t in need:
        if t["id"] in _VIEWS_CACHE:
            t["views"] = _VIEWS_CACHE[t["id"]]
    missing = [t for t in need if not t.get("views")]
    if not missing:
        return
    def _fetch_one(vid):
        try:
            sg = ytm.get_song(vid)
            vc = (sg.get("videoDetails") or {}).get("viewCount")
            if vc:
                fm = _fmt_views_pl(vc)
                _VIEWS_CACHE[vid] = fm
                return vid, fm
        except Exception:
            pass
        return vid, ""
    try:
        with _TPE(max_workers=6) as ex:
            res_map = dict(ex.map(lambda t: _fetch_one(t["id"]), missing, timeout=3.5))
        for t in missing:
            if res_map.get(t["id"]):
                t["views"] = res_map[t["id"]]
    except Exception:
        pass

def get_artist_panel(name="", browse_id=""):
    ytm = get_ytm()
    if not ytm:
        return {"error": "Brak ytmusicapi"}
    bid = browse_id
    if not bid and name:
        try:
            res = ytm.search(name, filter="artists", limit=1)
            if res and res[0].get("browseId"):
                bid = res[0]["browseId"]
        except Exception:
            pass
    if not bid:
        return {"error": "Nie znaleziono profilu wykonawcy"}
    info = ytm.get_artist(bid)
    aname = info.get("name") or name
    cnt, crawled = artist_db_handler("check", aname)

    indexed_cnt = 0
    if engine.ready:
        ak = aname.lower()
        indexed_cnt = sum(1 for m in engine.meta if ak in m.get("artist", "").lower())

    raw_songs = list((info.get("songs") or {}).get("results", []))
    songs_bid = (info.get("songs") or {}).get("browseId")
    if songs_bid:
        try:
            pl_data = ytm.get_playlist(songs_bid, limit=25)
            seen_ids = {x.get("videoId") for x in raw_songs if x.get("videoId")}
            for pt in (pl_data.get("tracks") or []):
                pvid = pt.get("videoId")
                if pvid and pvid not in seen_ids:
                    seen_ids.add(pvid)
                    raw_songs.append(pt)
        except Exception:
            pass

    if len(raw_songs) < 5:
        try:
            srch = ytm.search(aname, filter="songs", limit=20)
            seen_ids = {x.get("videoId") for x in raw_songs if x.get("videoId")}
            ak_low = aname.lower()
            for st in (srch or []):
                svid = st.get("videoId")
                if not svid or svid in seen_ids:
                    continue
                arts = " ".join((a.get("name") or "").lower() for a in (st.get("artists") or []))
                if ak_low in arts or not arts:
                    seen_ids.add(svid)
                    raw_songs.append(st)
        except Exception:
            pass

    songs = []
    for s in raw_songs[:25]:
        vid = s.get("videoId")
        if not vid: continue
        th = (s.get("thumbnails") or [{}])[-1].get("url", "")
        extra = {}
        if engine.ready and vid in engine.id_to_idx:
            ix = engine.id_to_idx[vid]
            extra = {"bpm": round(float(engine.bpm[ix])), "camelot": engine.camelot[ix], "indexed": True}
        v_raw = s.get("views") or s.get("plays") or ""
        songs.append({
            "id": vid, "title": s.get("title", ""), "artist": aname,
            "views": _fmt_views_pl(v_raw) if v_raw else "",
            "thumb": f"https://i.ytimg.com/vi/{vid}/maxresdefault.jpg",
            "fallbackThumb": th or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
            **extra
        })

    _enrich_views_parallel(ytm, songs, limit=20)

    albums = []
    for sec_k in ("albums", "singles"):
        for alb in (info.get(sec_k) or {}).get("results", [])[:8]:
            if alb.get("browseId"):
                albums.append({
                    "browseId": alb["browseId"], "title": alb.get("title", ""),
                    "year": alb.get("year", ""),
                    "thumb": (alb.get("thumbnails") or [{}])[-1].get("url", ""),
                })

    related = []
    for r in (info.get("related") or {}).get("results", [])[:8]:
        if r.get("browseId"):
            related.append({
                "browseId": r["browseId"], "name": r.get("title", ""),
                "thumb": (r.get("thumbnails") or [{}])[-1].get("url", ""),
            })

    return {
        "name": aname,
        "browseId": bid,
        "subscribers": info.get("subscribers", ""),
        "description": (info.get("description") or "")[:360],
        "thumb": (info.get("thumbnails") or [{}])[-1].get("url", ""),
        "discovered_count": cnt,
        "threshold": 15,
        "crawled": crawled,
        "indexed_count": indexed_cnt,
        "songs": songs,
        "albums": albums,
        "related": related,
    }


def get_album_tracks(browse_id):
    ytm = get_ytm()
    if not ytm or not browse_id:
        return {"tracks": []}
    adata = ytm.get_album(browse_id)
    art = ((adata.get("artists") or [{}])[0]).get("name", "")
    th = (adata.get("thumbnails") or [{}])[-1].get("url", "")
    tracks = []
    for tr in adata.get("tracks", []):
        vid = tr.get("videoId")
        if not vid: continue
        extra = {}
        if engine.ready and vid in engine.id_to_idx:
            ix = engine.id_to_idx[vid]
            extra = {"bpm": round(float(engine.bpm[ix])), "camelot": engine.camelot[ix], "indexed": True}
        v_raw = tr.get("views") or tr.get("plays") or ""
        tracks.append({
            "id": vid, "title": tr.get("title", ""), "artist": art or adata.get("title", ""),
            "duration": tr.get("duration", ""),
            "views": _fmt_views_pl(v_raw) if v_raw else "",
            "thumb": f"https://i.ytimg.com/vi/{vid}/maxresdefault.jpg",
            "fallbackThumb": th or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
            **extra
        })
    _enrich_views_parallel(ytm, tracks, limit=25)
    return {"title": adata.get("title", ""), "artist": art, "thumb": th, "tracks": tracks}



def get_analysis_details():
    st = worker.get_status()
    pending = worker.get_pending_snapshot(40)
    recent = list(worker.recent_results)
    failed = list(worker.failed_items)

    # Jeśli jeszcze nic nie przeliczono w tej sesji, pokaż ostatnie utwory z indeksu + wyniki analiz
    if len(recent) < 12 and engine.ready:
        existing_r = {r["id"] for r in recent}
        with engine_lock:
            n = len(engine.meta)
            for idx in range(n - 1, max(-1, n - 25), -1):
                m = engine.meta[idx]
                if m["id"] in existing_r:
                    continue
                c_num, c_pct = 1, 0
                if engine.clusters:
                    cs = [float(np.dot(engine.mert[idx], c)) for c in engine.clusters]
                    bc = int(np.argmax(cs))
                    c_num = bc + 1
                    c_pct = round(max(0.0, min(1.0, cs[bc])) * 100)
                recent.append({
                    "id": m["id"],
                    "title": m["title"],
                    "artist": m["artist"],
                    "thumb": m.get("thumb", ""),
                    "bpm": round(float(engine.bpm[idx]), 1),
                    "camelot": engine.camelot[idx],
                    "energy_pct": round(float(engine.energy[idx]) * 100),
                    "loudness_db": round(float(engine.loudness[idx]), 1),
                    "popularity_pct": round(float(engine.popularity[idx]) * 100),
                    "mode": "Indeks PRO" if m.get("is_seed") is False else "Ziarno + Indeks PRO",
                    "cluster_num": c_num,
                    "cluster_pct": c_pct,
                    "time_str": "Indeks",
                })

    # Statystyki całego indeksu (histogram BPM + Top tonacje Camelota)
    with engine_lock:
        clusters_count = len(engine.clusters)
    overview = {"bpm_bins": [], "top_camelots": [], "avg_bpm": 0, "avg_energy_pct": 0, "avg_loudness_db": 0, "clusters_count": clusters_count}
    if engine.ready and len(engine.meta) > 0:
        with engine_lock:
            bpms = engine.bpm
            overview["bpm_bins"] = [
                {"label": "<90", "count": int(np.sum(bpms < 90))},
                {"label": "90-109", "count": int(np.sum((bpms >= 90) & (bpms < 110)))},
                {"label": "110-124", "count": int(np.sum((bpms >= 110) & (bpms < 125)))},
                {"label": "125-139", "count": int(np.sum((bpms >= 125) & (bpms < 140)))},
                {"label": "140+", "count": int(np.sum(bpms >= 140))},
            ]
            cam_map = {}
            for c in engine.camelot:
                cam_map[c] = cam_map.get(c, 0) + 1
            overview["top_camelots"] = [{"code": k, "count": v} for k, v in sorted(cam_map.items(), key=lambda x: x[1], reverse=True)[:6]]
            overview["avg_bpm"] = round(float(np.mean(bpms)), 1)
            overview["avg_energy_pct"] = round(float(np.mean(engine.energy)) * 100)
            overview["avg_loudness_db"] = round(float(np.mean(engine.loudness)), 1)

    # Kandydaci ulubionych wykonawców (próg 15 utworów)
    art_rows, crawled_set = [], set()
    try:
        with db_lock:
            art_rows = conn.execute(
            "SELECT artist, COUNT(DISTINCT video_id) AS cnt FROM tracks_cache WHERE skip_early_count = 0 AND artist != '' GROUP BY lower(artist) ORDER BY cnt DESC LIMIT 10"
        ).fetchall()
            crawled_set = {r[0] for r in conn.execute("SELECT artist_key FROM favorite_artists WHERE crawled = 1").fetchall()}
    except Exception:
        pass

    fav_cands = [
        {"artist": r[0], "count": r[1], "crawled": r[0].lower().strip() in crawled_set}
        for r in art_rows
    ]

    return {
        "status": st,
        "pending": pending,
        "recent_analyzed": recent,
        "failed": failed,
        "overview": overview,
        "favorite_candidates": fav_cands,
    }



SESSION_CACHE_PATH = os.path.join(BASE_DIR, "yt_session_cache.json")

def load_session_cache():
    if os.path.exists(SESSION_CACHE_PATH):
        try:
            with open(SESSION_CACHE_PATH, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {}

def save_session_cache(data):
    with open(SESSION_CACHE_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    return True

def get_stats():
    with db_lock:
        total_events = conn.execute("SELECT COUNT(*) FROM events").fetchone()[0]
        total_tracks = conn.execute("SELECT COUNT(*) FROM tracks_cache").fetchone()[0]
        skips = conn.execute("SELECT COUNT(*) FROM events WHERE event_type IN ('skip_early', 'skip_mid')").fetchone()[0]
        plays = conn.execute("SELECT COUNT(*) FROM events WHERE event_type = 'play_start'").fetchone()[0]
        completions = conn.execute("SELECT COUNT(*) FROM events WHERE event_type IN ('complete', 'skip_late')").fetchone()[0]
        recent = [
            dict(r)
            for r in conn.execute(
                "SELECT ts, hour, event_type, title, artist, round(position_sec, 1) AS pos, weight FROM events ORDER BY id DESC LIMIT 8"
            ).fetchall()
        ]
    skip_rate = round((skips / plays) * 100, 1) if plays > 0 else 0.0
    return {
        "total_events": total_events,
        "total_tracks": total_tracks,
        "index_tracks": len(engine.meta) if engine.ready else 0,
        "engine_mode": "PRO (MERT-330M + MERIT + Camelot)" if engine.ready else "Faza 1 (tylko SQLite)",
        "plays": plays,
        "completions": completions,
        "skip_rate": skip_rate,
        "seeds_ready": os.path.exists(SEEDS_PATH),
        "recent_events": recent,
        "phase5": get_phase5_metrics(),
        "worker_status": worker.get_status(),
    }



def get_time_bucket(h=None):
    if h is None:
        h = datetime.now().hour
    if 5 <= h <= 10:
        return "rano", (5, 6, 7, 8, 9, 10)
    if 11 <= h <= 16:
        return "dzien", (11, 12, 13, 14, 15, 16)
    if 17 <= h <= 21:
        return "wieczor", (17, 18, 19, 20, 21)
    return "noc", (22, 23, 0, 1, 2, 3, 4)


def parse_prompt_intent(prompt_text, engine_obj):
    txt = str(prompt_text or "").strip().lower()
    res = {
        "active": bool(txt),
        "bpm_mult": 1.0,
        "energy_delta": 0.0,
        "w_mert": 0.45,
        "w_tim": 0.20,
        "w_rhy": 0.15,
        "w_mel": 0.10,
        "w_mulan": 0.10,
        "q_prompt_mert": None,
        "meta_bonus": np.zeros(len(engine_obj.meta), dtype=np.float32),
        "tags": [],
    }
    if not txt:
        return res

    # Tempo (P0 #27: club/klub/rave przeniesione do energy_delta, zeby nie bylo podwojnego wzmocnienia)
    if any(w in txt for w in ("szyb", "fast", "workout", "bieg", "cardio", "tempo+")):
        res["bpm_mult"] = 1.14
        res["tags"].append("szybciej")
    elif any(w in txt for w in ("woln", "spokoj", "slow", "sen", "sleep", "chill", "relaks", "wycisz")):
        res["bpm_mult"] = 0.86
        res["tags"].append("wolniej")

    # Energia
    if any(w in txt for w in ("mocn", "energi", "ogien", "bas", "bass", "hard", "ciezk", "ciężk", "workout", "rave", "club", "klub", "impreza", "party")):
        res["energy_delta"] += 0.24
        res["tags"].append("energia+")
    if any(w in txt for w in ("spokoj", "cich", "chill", "relaks", "sen", "ambient", "wycisz", "soft", "delikat")):
        res["energy_delta"] -= 0.26
        res["tags"].append("wyciszenie")

    # Wokal vs Instrumental (przesuwamy wagi MERIT)
    if any(w in txt for w in ("bez wokal", "instrumental", "no vocal", "tylko bit", "bez slow", "bez słów")):
        res["w_mel"] = 0.03
        res["w_rhy"] = 0.24
        res["w_tim"] = 0.28
        res["tags"].append("instrumental")
    elif any(w in txt for w in ("wokal", "vocal", "spiew", "śpiew", "tekst")):
        res["w_mel"] = 0.24
        res["w_tim"] = 0.14
        res["tags"].append("wokal")

    # Dopasowanie słów kluczowych do metadanych (gatunek, rok, klimat) + wektorowe przyciąganie MERT
    stop = {"bez", "wokal", "wokalu", "szybciej", "szybszy", "wolniej", "spokojniej", "wiecej", "więcej", "mniej", "cos", "coś", "jak", "ale", "pod", "lata"}
    tokens = [t.strip(",.;!?") for t in txt.split() if len(t.strip(",.;!?")) >= 3 and t.strip(",.;!?") not in stop]
    matched_idxs = []
    if tokens:
        for i, m in enumerate(engine_obj.meta):
            hay = f"{m.get('title','')} {m.get('artist','')} {m.get('genre','')} {m.get('year','')}".lower()
            hits = sum(1 for tok in tokens if tok in hay)
            if hits > 0:
                res["meta_bonus"][i] = min(0.45, 0.25 * hits)
                matched_idxs.append(i)
    if matched_idxs:
        pm = engine_obj.mert[matched_idxs].mean(axis=0)
        nm = np.linalg.norm(pm)
        if nm > 1e-6:
            res["q_prompt_mert"] = pm / nm
            res["tags"].append(f"dopasowano {len(matched_idxs)} wzorcow")
    return res

def _build_play_signals_and_markov(limit_plays=80):
    with db_lock:
        rows = [dict(r) for r in conn.execute(
            "SELECT ts, hour, event_type, video_id, artist, position_sec, duration_sec, COALESCE(play_id, '') AS play_id FROM events WHERE video_id != '' ORDER BY id DESC LIMIT 260"
        ).fetchall()]
    rows.reverse()
    groups, by_pid, legacy = [], {}, {}
    for r in rows:
        pid, vid, ts, et = r["play_id"], r["video_id"], r["ts"], r["event_type"]
        if pid:
            g = by_pid.get(pid)
            if g is None:
                g = {"video_id": vid, "artist": r["artist"] or "", "ts": ts, "hour": r["hour"], "evs": set(), "pos": 0.0, "dur": 0.0}
                by_pid[pid] = g
                groups.append(g)
        else:
            g = legacy.get(vid)
            if g is None or et in ("play_start", "manual_play") or (ts - g["ts"] > 900):
                g = {"video_id": vid, "artist": r["artist"] or "", "ts": ts, "hour": r["hour"], "evs": set(), "pos": 0.0, "dur": 0.0}
                legacy[vid] = g
                groups.append(g)
        if r["artist"]:
            g["artist"] = r["artist"]
        if ts >= g["ts"]:
            g["ts"], g["hour"] = ts, r["hour"]
        g["evs"].add(et)
        # Najwyzsza zarejestrowana pozycja w tej sesji sluchania = przyblizony "wysluchany %"
        try:
            p = float(r["position_sec"] or 0.0)
            d = float(r["duration_sec"] or 0.0)
            if p > g["pos"]: g["pos"] = p
            if d > g["dur"]: g["dur"] = d
        except Exception:
            pass

    chron = []
    for g in groups:
        evs = g["evs"]
        is_exp = bool(evs & {"manual_play", "queue_add", "seek_back"})
        comp = (g["pos"] / g["dur"]) if g["dur"] > 0 else 0.0
        comp = max(0.0, min(1.0, comp))
        if "skip_dislike" in evs: out, w = "skip_dislike", -1.40
        elif "skip_mood" in evs: out, w = "skip_mood", -1.15
        elif "skip_early" in evs: out, w = "skip_early", -0.90
        elif "skip_mid" in evs: out, w = "skip_mid", -0.35
        else:
            w = 0.0
            if "manual_play" in evs: w += 1.25
            if "queue_add" in evs: w += 0.90
            if "seek_back" in evs: w += 1.10
            if "complete" in evs: w += 0.90
            elif "skip_late" in evs:
                # Nuans: skip_late na 95% to prawie complete, na 60% to ledwo polowa.
                w += 0.50 * (0.35 + 0.65 * comp)
            if w == 0.0 and "play_start" in evs: w = 0.08 + 0.05 * comp
            w = min(1.85, w)
            out = "complete" if "complete" in evs else ("skip_late" if "skip_late" in evs else "play_start")
        chron.append({"video_id": g["video_id"], "artist": g["artist"], "ts": g["ts"], "hour": g["hour"], "outcome": out, "weight": w, "is_explicit": is_exp, "completion": comp})

    markov = {}
    for i in range(len(chron) - 1):
        a, b = chron[i], chron[i + 1]
        if a["video_id"] == b["video_id"] or (b["ts"] - a["ts"] > 900) or a["weight"] <= 0.15:
            continue
        delta = 0.09 if b["weight"] >= 0.45 else (-0.22 if b["outcome"] in ("skip_early", "skip_dislike") else 0.0)
        if delta != 0.0:
            row = markov.setdefault(a["video_id"], {})
            row[b["video_id"]] = max(-0.35, min(0.18, row.get(b["video_id"], 0.0) + delta))

    return list(reversed(chron))[:limit_plays], markov


def _recommend_baseline(payload: dict):
    """P1 #34: baseline uzywany gdy ab_tests wskaze, ze PRO przegrywa."""
    excluded_ids = set(payload.get("recent_ids") or []) | set(payload.get("played_ids") or []) | set(payload.get("queued_ids") or [])
    current_id = str(payload.get("current_id") or "")
    if current_id: excluded_ids.add(current_id)
    _d = payload.get("discovery")
    discovery = 45 if _d is None else int(_d)
    _l = payload.get("limit")
    limit = max(1, min(24, 6 if _l is None else int(_l)))
    bucket_name, _ = get_time_bucket()
    d_norm = discovery / 100.0
    n = len(engine.meta)
    fit = np.full(n, -999.0, dtype=np.float32)
    for i in range(n):
        vid = engine.meta[i]["id"]
        if vid in excluded_ids:
            continue
        pop = float(engine.popularity[i])
        if d_norm >= 0.5:
            k = (d_norm - 0.5) * 2.0
            disc_sc = (0.22 * k) - 0.26 * k * pop - (0.24 * k if engine.is_seed[i] else 0.0)
        else:
            k = (0.5 - d_norm) * 2.0
            disc_sc = (0.28 * k if engine.is_seed[i] else 0.0)
        fit[i] = 0.55 * pop + 0.35 * float(engine.popularity[i]) + disc_sc
    order = np.argsort(fit)[::-1]
    picked = []
    for i in order[:limit]:
        i = int(i)
        m = engine.meta[i]
        picked.append({
            "id": m["id"], "title": m["title"], "artist": m["artist"],
            "thumb": m.get("thumb") or f"https://i.ytimg.com/vi/{m['id']}/maxresdefault.jpg",
            "fallbackThumb": f"https://i.ytimg.com/vi/{m['id']}/hqdefault.jpg",
            "reason": f"baseline · {bucket_name}",
            "target_volume": engine.target_volume(engine.loudness[i]),
        })
    return {"tracks": picked, "engine": f"pro-baseline-{bucket_name}", "time_bucket": bucket_name}


def _build_markov2(play_signals):
    """P1 #28: order-2 Markov. Klucz = (prev2_id, prev1_id) -> {next_id: delta}."""
    m2 = {}
    seq = sorted(play_signals, key=lambda x: x["ts"])
    for i in range(len(seq) - 2):
        a, b, c = seq[i], seq[i + 1], seq[i + 2]
        if a["video_id"] == b["video_id"] or b["video_id"] == c["video_id"]:
            continue
        if c["ts"] - a["ts"] > 1800:
            continue
        if a["weight"] <= 0.15 or b["weight"] <= 0.15:
            continue
        delta = 0.11 if c["weight"] >= 0.45 else (-0.26 if c["outcome"] in ("skip_early", "skip_dislike") else 0.0)
        if delta == 0.0:
            continue
        key = (a["video_id"], b["video_id"])
        row = m2.setdefault(key, {})
        row[c["video_id"]] = max(-0.40, min(0.22, row.get(c["video_id"], 0.0) + delta))
    return m2


def recommend_pro(payload: dict):
    # Silnik mutuje tablice numpy pod engine_lock (worker). Bez blokady odczyt
    # w trakcie vstack/append moze dac niespojne dlugosci meta vs wektory.
    with engine_lock:
        return _recommend_pro_impl(payload)


def _recommend_pro_impl(payload: dict):
    # P1 #34: A/B decision - gdy ab_tests wskaze baseline, wracamy do prostszego rankingu.
    _ab_mode = "upgraded"
    try:
        _ab = get_ab_decision()
        if _ab.get("mode") == "baseline":
            _ab_mode = "baseline"
    except Exception:
        pass
    if _ab_mode == "baseline":
        try:
            return _recommend_baseline(payload)
        except Exception:
            pass
    excluded_ids = set(payload.get("recent_ids") or []) | set(payload.get("played_ids") or []) | set(payload.get("queued_ids") or [])
    current_id = str(payload.get("current_id") or "")
    current_artist = str(payload.get("current_artist") or "").lower().strip()
    trans_from_id = str(payload.get("transition_from_id") or current_id)
    rejected_id = str(payload.get("rejected_id") or "")
    skip_trigger = str(payload.get("skip_trigger") or "")
    if current_id: excluded_ids.add(current_id)
    if rejected_id: excluded_ids.add(rejected_id)

    recent_artists = [str(a).lower().strip() for a in (payload.get("recent_artists") or []) if str(a).strip()]
    if not recent_artists and current_artist:
        recent_artists = [current_artist]

    _d = payload.get("discovery")
    _e = payload.get("energy")
    _b = payload.get("bpm_match")
    _l = payload.get("limit")
    discovery = 45 if _d is None else int(_d)
    energy_slider = 65 if _e is None else int(_e)
    bpm_match = 80 if _b is None else int(_b)
    prompt_text = str(payload.get("prompt") or "").strip()
    limit = max(1, min(24, 6 if _l is None else int(_l)))

    bucket_name, bucket_hours = get_time_bucket()
    placeholders = ",".join("?" for _ in bucket_hours)
    now = int(time.time())
    _now_dt = datetime.now()
    try:
        jitter = float(payload.get("jitter") or 0.0)
    except Exception:
        jitter = 0.0
    jitter = max(0.0, min(0.35, jitter))
    rotation_seed = str(payload.get("rotation_seed") or "")
    jitter_seed = str(payload.get("jitter_seed") or payload.get("queue_revision") or now)
    ctx_vec = context_vector(_now_dt.hour, _now_dt.weekday(), energy_slider, discovery, bpm_match)
    with _model_lock:
        bandit_model.ensure_arms(len(engine.clusters) if engine.clusters else 1)
    cluster_bonus = cluster_delta(bandit_model, ctx_vec, 0, 0.0)  # per-cluster applied below

    with db_lock:
        cache_rows = {r["video_id"]: dict(r) for r in conn.execute("SELECT * FROM tracks_cache").fetchall()}
        time_events = [
            dict(r) for r in conn.execute(
                f"SELECT video_id, weight FROM events WHERE hour IN ({placeholders}) AND video_id != '' AND event_type != 'skip_mood' AND weight != 0 ORDER BY id DESC LIMIT 30",
                bucket_hours
            ).fetchall()
        ]
        recent_plays_count = conn.execute(
            "SELECT COUNT(*) FROM events WHERE event_type = 'play_start' AND ts > ?", (now - 5400,)
        ).fetchone()[0]

    play_signals, markov = _build_play_signals_and_markov(80)
    # P1 #28: trigram (order-2) jako rozszerzenie Markowa 1. rzedu
    try:
        markov2 = _build_markov2(play_signals)
    except Exception:
        markov2 = {}
    n = len(engine.meta)
    curr_idx = engine.id_to_idx.get(current_id)
    intent = parse_prompt_intent(prompt_text, engine)
    # Uwaga: parse_prompt_intent juz ustawia w_mel=0.03 dla "bez wokal"/"instrumental".
    # Wczesniej ten blok nadpisywal je na 0.08, oslabiajac filtr instrumentalny.

    q_session = np.zeros(engine.mert.shape[1], dtype=np.float32)
    q_long = np.zeros(engine.mert.shape[1], dtype=np.float32)
    q_mel = np.zeros(engine.mel.shape[1], dtype=np.float32) if engine.mel is not None else None
    q_rhy = np.zeros(engine.rhy.shape[1], dtype=np.float32) if engine.rhy is not None else None
    q_tim = np.zeros(engine.tim.shape[1], dtype=np.float32) if engine.tim is not None else None
    q_mu = np.zeros(engine.mulan.shape[1], dtype=np.float32) if engine.has_mulan else None

    sess_pos_idxs, neg_vecs, neg_weights = [], [], []
    sess_skip_excl = set()
    curr_is_rejected = bool(current_id and current_id == rejected_id and skip_trigger in ("skip_mood", "skip_dislike", "skip_early"))

    if curr_idx is not None and not curr_is_rejected:
        q_session += 1.10 * engine.mert[curr_idx]
        if q_mel is not None: q_mel += 1.10 * engine.mel[curr_idx]
        if q_rhy is not None: q_rhy += 1.10 * engine.rhy[curr_idx]
        if q_tim is not None: q_tim += 1.10 * engine.tim[curr_idx]
        if q_mu is not None: q_mu += 1.10 * engine.mulan[curr_idx]
        sess_pos_idxs.append(curr_idx)

    if rejected_id:
        sess_skip_excl.add(rejected_id)
        rj_ix = engine.id_to_idx.get(rejected_id)
        if rj_ix is not None:
            neg_vecs.append(engine.mert[rj_ix])
            neg_weights.append(1.15 if skip_trigger == "skip_mood" else (1.25 if skip_trigger == "skip_dislike" else 0.90))

    pos_cnt = 0
    for ps in play_signals:
        age_sec = max(0, now - ps["ts"])
        if age_sec < 3600 and ps["outcome"] in ("skip_mood", "skip_early", "skip_dislike"):
            sess_skip_excl.add(ps["video_id"])
        ix = engine.id_to_idx.get(ps["video_id"])
        if ix is None:
            continue
        if ps["weight"] < 0 and age_sec <= 2700 and len(neg_vecs) < 6 and ps["video_id"] != rejected_id:
            neg_vecs.append(engine.mert[ix])
            neg_weights.append(abs(ps["weight"]) * math.exp(-(age_sec / 60.0) / 25.0))
        elif ps["weight"] > 0.12:
            # Glebsze zaangazowanie (wyzszy completion) -> mocniejszy sygnal pozytywny.
            comp_boost = 0.70 + 0.55 * float(ps.get("completion") or 0.0)
            lw = ps["weight"] * (1.25 if ps["is_explicit"] else 0.85) * comp_boost
            q_long += lw * engine.mert[ix]
            if age_sec <= 5400 and pos_cnt < 14 and ps["video_id"] not in (rejected_id, current_id):
                sw = ps["weight"] * math.exp(-(age_sec / 60.0) / 35.0)
                q_session += sw * engine.mert[ix]
                if q_mel is not None: q_mel += sw * engine.mel[ix]
                if q_rhy is not None: q_rhy += sw * engine.rhy[ix]
                if q_tim is not None: q_tim += sw * engine.tim[ix]
                if q_mu is not None: q_mu += sw * engine.mulan[ix]
                if len(sess_pos_idxs) < 4: sess_pos_idxs.append(ix)
                pos_cnt += 1

    if not intent["active"] and len(sess_pos_idxs) >= 2:
        def _coh(mat):
            if mat is None: return 0.0
            vals = [float(np.dot(mat[sess_pos_idxs[a]], mat[sess_pos_idxs[b]])) for a in range(len(sess_pos_idxs)) for b in range(a + 1, len(sess_pos_idxs))]
            return sum(vals) / max(1, len(vals))
        e_tim = 0.20 * math.exp(_coh(engine.tim) / 0.18)
        e_rhy = 0.15 * math.exp(_coh(engine.rhy) / 0.18)
        e_mel = 0.10 * math.exp(_coh(engine.mel) / 0.18)
        sc = 0.45 / (e_tim + e_rhy + e_mel + 1e-6)
        intent["w_tim"], intent["w_rhy"], intent["w_mel"] = e_tim * sc, e_rhy * sc, e_mel * sc

    q_time = np.zeros(engine.mert.shape[1], dtype=np.float32)
    time_energies = []
    for tev in time_events:
        tidx = engine.id_to_idx.get(tev["video_id"])
        if tidx is not None:
            tw = max(-1.0, min(2.0, float(tev["weight"])))
            q_time += tw * engine.mert[tidx]
            if tw > 0: time_energies.append(float(engine.energy[tidx]))

    def norm_v(v):
        if v is None: return None
        nm = float(np.linalg.norm(v))
        return (v / nm) if nm > 1e-6 else None

    curr_cluster_idx = 0
    s_norm = float(np.linalg.norm(q_session))
    if s_norm > 1e-5:
        q_mert = q_session / s_norm
        if engine.clusters:
            # Soft session intent: weighted mixture of top clusters instead of hard argmax.
            _cs = np.array([float(np.dot(c, q_mert)) for c in engine.clusters], dtype=np.float32)
            _cs = _cs - float(np.max(_cs))
            _cs = np.exp(_cs / 0.12)
            _probs = _cs / (float(np.sum(_cs)) + 1e-9)
            curr_cluster_idx = int(np.argmax(_probs))
            _mix = np.zeros_like(engine.clusters[0], dtype=np.float32)
            for _ci, _p in enumerate(_probs):
                if _p > 0.05:
                    _mix += float(_p) * engine.clusters[_ci]
            _nm = float(np.linalg.norm(_mix))
            if _nm > 1e-6:
                _mix = _mix / _nm
                q_mert = 0.78 * q_mert + 0.22 * _mix
            else:
                q_mert = 0.84 * q_mert + 0.16 * engine.clusters[curr_cluster_idx]
        if np.linalg.norm(q_long) > 1e-5: q_mert = 0.85 * q_mert + 0.15 * norm_v(q_long)
        if np.linalg.norm(q_time) > 1e-5: q_mert = 0.88 * q_mert + 0.12 * norm_v(q_time)
    elif np.linalg.norm(q_long) > 1e-5:
        q_mert = norm_v(q_long)
        if engine.clusters:
            curr_cluster_idx = int(np.argmax([float(np.dot(c, q_mert)) for c in engine.clusters]))
    elif np.linalg.norm(q_time) > 1e-5:
        q_mert = norm_v(q_time)
    else:
        if not engine.clusters:
            q_mert = np.zeros(engine.mert.shape[1], dtype=np.float32)
            curr_cluster_idx = 0
        else:
            # Wybor klastra proporcjonalnie do "masy" gustu z tracks_cache (taste_score > 0)
            # zamiast czysto losowego - cold start lepiej trafia w to, co user lubi.
            curr_cluster_idx = random.randrange(len(engine.clusters))
            best_mass, best_j = -1.0, curr_cluster_idx
            for j, c in enumerate(engine.clusters):
                mass = 0.0
                for vid, cr in cache_rows.items():
                    ix = engine.id_to_idx.get(vid)
                    if ix is None: continue
                    ts_ = float(cr.get("taste_score") or 0.0)
                    if ts_ <= 0: continue
                    mass += ts_ * max(0.0, float(np.dot(engine.mert[ix], c)))
                if mass > best_mass:
                    best_mass, best_j = mass, j
            if best_mass > 0:
                curr_cluster_idx = best_j
            q_mert = engine.clusters[curr_cluster_idx].copy()
        # Multi-space cold start: jesli mamy centroidy timbre/rhythm/melody dla tego klastra,
        # ustaw je zamiast domyslnych wag (dzieki temu 1. rekomendacja nie jest losowa).
        if engine.clusters_tim and curr_cluster_idx < len(engine.clusters_tim) and engine.clusters_tim[curr_cluster_idx] is not None:
            q_tim = engine.clusters_tim[curr_cluster_idx].copy()
        if engine.clusters_rhy and curr_cluster_idx < len(engine.clusters_rhy) and engine.clusters_rhy[curr_cluster_idx] is not None:
            q_rhy = engine.clusters_rhy[curr_cluster_idx].copy()
        if engine.clusters_mel and curr_cluster_idx < len(engine.clusters_mel) and engine.clusters_mel[curr_cluster_idx] is not None:
            q_mel = engine.clusters_mel[curr_cluster_idx].copy()

    if skip_trigger == "skip_mood" and len(engine.clusters) >= 2 and curr_is_rejected:
        q_mert = 0.65 * norm_v(q_mert) + 0.35 * engine.clusters[(curr_cluster_idx + 1) % len(engine.clusters)]
    if intent["q_prompt_mert"] is not None:
        q_mert = 0.60 * norm_v(q_mert) + 0.40 * intent["q_prompt_mert"]
    q_mert = norm_v(q_mert)

    if neg_vecs:
        q_anchor = q_mert.copy()
        for nv, nw in zip(neg_vecs, neg_weights):
            proj = max(0.0, float(np.dot(nv, q_anchor)))
            v_diff = nv - proj * q_anchor
            dn = float(np.linalg.norm(v_diff))
            if dn > 1e-6:
                q_mert = q_mert - (0.24 * nw) * (v_diff / dn)
        q_mert = norm_v(q_mert)
    # Po odjeciu negatywow wektor moze sie wyzerowac - wtedy kazdy dot() da 0
    # i cala rekomendacja bedzie plaska. Fallback do klastra/sesji.
    if q_mert is None:
        if s_norm > 1e-5:
            q_mert = norm_v(q_session)
        if q_mert is None and engine.clusters:
            q_mert = engine.clusters[curr_cluster_idx % len(engine.clusters)].copy()
        if q_mert is None:
            q_mert = np.zeros(engine.mert.shape[1], dtype=np.float32)

    q_mel, q_rhy, q_tim, q_mu = norm_v(q_mel), norm_v(q_rhy), norm_v(q_tim), norm_v(q_mu)

    audio_sim = intent["w_mert"] * (engine.mert @ q_mert)
    used_w = intent["w_mert"]
    # Uzywamy MERIT-timbre/rhythm/melody zawsze gdy wektor jest dostepny
    # (wczesniej warunek s_norm > 1e-5 blokowal cold-start, gdzie q_tim/rhy/mel
    # pochodza z centroidow klastra, a nie z sesji).
    if q_tim is not None and engine.tim is not None:
        audio_sim += intent["w_tim"] * (engine.tim @ q_tim); used_w += intent["w_tim"]
    if q_rhy is not None and engine.rhy is not None:
        audio_sim += intent["w_rhy"] * (engine.rhy @ q_rhy); used_w += intent["w_rhy"]
    if q_mel is not None and engine.mel is not None:
        audio_sim += intent["w_mel"] * (engine.mel @ q_mel); used_w += intent["w_mel"]
    if q_mu is not None and engine.mulan is not None:
        audio_sim += intent["w_mulan"] * (engine.mulan @ q_mu); used_w += intent["w_mulan"]
    audio_sim = audio_sim / used_w + intent["meta_bonus"]

    for nv, nw in zip(neg_vecs, neg_weights):
        sim_n = engine.mert @ nv
        ov = np.maximum(0.0, sim_n - 0.70) / 0.30
        audio_sim -= (ov ** 2) * 0.62 * nw

    base_energy = (energy_slider / 100.0) + intent["energy_delta"]
    if time_energies and not intent["active"]:
        base_energy = 0.85 * base_energy + 0.15 * float(np.mean(time_energies))
    # P2 #37: adaptacyjna krzywa energii per hour (14 dni, blend 0.6 slider + 0.4 curve gdy >=20 probek)
    if not intent["active"] and engine.ready:
        try:
            _h = _now_dt.hour
            with db_lock:
                _erow = conn.execute(
                    "SELECT COUNT(*) AS n, AVG(energy) AS e FROM events WHERE hour = ? AND ts > ? AND event_type = 'play_start'",
                    (_h, now - 14 * 86400),
                ).fetchone()
            if _erow and int(_erow["n"] or 0) >= 20 and _erow["e"] is not None:
                _curve = float(_erow["e"]) / 100.0
                base_energy = 0.60 * base_energy + 0.40 * _curve
        except Exception:
            pass
    base_energy = float(max(0.05, min(0.98, base_energy)))

    d_norm = discovery / 100.0
    dj_w = (bpm_match / 100.0) * 0.28
    fit = np.full(n, -999.0, dtype=np.float32)

    # Artyści ostatnio pomijani (skip_mood/dislike w ciagu 1h) -> miekki penalty,
    # zeby nie odpalac "tej samej piosenki obok" tylko dlatego, ze audio_sim jest wysokie.
    skip_artists = set()
    for ps in play_signals:
        if ps["outcome"] in ("skip_mood", "skip_dislike") and (now - ps["ts"]) < 3600:
            a = str(ps.get("artist") or "").lower().strip()
            if a: skip_artists.add(a)

    # Pozytywna affinity artysty (ostatnie 24h) - wygladza ranking artystow, ktorych user lubi.
    # P2 #38: cache 5 min (unika przeliczania w kazdym requescie)
    _aff_cache = globals().get("_aff_cache") or {}
    _aff_now = time.time()
    if _aff_cache.get("expires", 0) > _aff_now:
        artist_affinity = _aff_cache["data"]
    else:
        artist_affinity = {}
        for ps in play_signals:
            if ps["weight"] > 0.15 and (now - ps["ts"]) < 86400:
                a = str(ps.get("artist") or "").lower().strip()
                if a:
                    artist_affinity[a] = artist_affinity.get(a, 0.0) + float(ps["weight"])
        globals()["_aff_cache"] = {"expires": _aff_now + 300, "data": artist_affinity}

    # P2 #36: user rules (explicit) + P1 #33: Crowd Wisdom links.
    rules_ban_artist, rules_ban_video, rules_boost_artist = set(), set(), {}
    try:
        with db_lock:
            _rr = conn.execute("SELECT kind, target, weight FROM user_rules").fetchall()
        for r in _rr:
            k = str(r["kind"]); t = str(r["target"]).lower().strip()
            if k == "ban_artist": rules_ban_artist.add(t)
            elif k == "ban_video": rules_ban_video.add(t)
            elif k == "boost_artist": rules_boost_artist[t] = float(r["weight"] or 1.0)
    except Exception:
        pass
    crowd_map = {}
    try:
        with db_lock:
            _cr = conn.execute("SELECT target_id, AVG(score) AS s FROM crowd_links GROUP BY target_id").fetchall()
        crowd_map = {str(r["target_id"]): float(r["s"] or 0.0) for r in _cr}
    except Exception:
        pass

    # Exploration bonus (UCB-like) rosnie z suwakiem discovery - daje szanse nowym utworom
    # zamiast monopolizacji topki przez kilka pewniakow.
    explore_k = 0.10 * max(0.0, d_norm - 0.35)

    for i in range(n):
        vid = engine.meta[i]["id"]
        if vid in excluded_ids or vid in sess_skip_excl:
            continue
        cr = cache_rows.get(vid)
        if cr and (cr.get("cooldown_until") or 0) > now:
            continue
        pop = float(engine.popularity[i])
        p_cnt = cr["play_count"] if cr else 0
        s_cnt = cr["skip_early_count"] if cr else 0
        last_ts = cr["last_played_ts"] if cr else 0
        taste_raw = float(cr["taste_score"]) if cr else 0.0
        taste_sat = math.tanh(taste_raw / 12.0)

        redisc, fatigue = 0.0, 0.0
        if last_ts > 0:
            hrs = max(0.0, (now - last_ts) / 3600.0)
            if hrs < 0.75: fatigue = 4.0
            elif hrs < 72.0: fatigue = 1.40 * math.exp(-hrs / 8.0) + 0.35 * math.exp(-hrs / 48.0)
            if taste_raw >= 6.0 and hrs > 336.0: redisc = 0.14
            if s_cnt > 0: fatigue += 0.26 * min(3, s_cnt) * math.exp(-hrs / 96.0)
        elif s_cnt > 0:
            fatigue += 0.20 * min(3, s_cnt)

        if d_norm >= 0.5:
            k = (d_norm - 0.5) * 2.0
            disc_sc = (0.22 * k / (1.0 + p_cnt)) - 0.26 * k * pop - (0.24 * k if engine.is_seed[i] else 0.0)
        else:
            k = (0.5 - d_norm) * 2.0
            disc_sc = (0.28 * k if engine.is_seed[i] else 0.0) + 0.16 * k * max(0.0, taste_sat)

        artist_pen = 0.0
        if skip_artists:
            cand_art = str(engine.meta[i].get("artist") or "").lower().strip()
            if cand_art and cand_art in skip_artists:
                artist_pen = 0.18

        # Deterministic pseudo-random exploration (stabilne w obrebie sesji, ale rotuje z rotation_seed)
        _salt = (rotation_seed or str(datetime.now().timetuple().tm_yday)).encode("utf-8")
        _h = hashlib.md5(vid.encode("utf-8") + b"|" + _salt).hexdigest()
        _r01 = (int(_h[:8], 16) % 1000) / 1000.0
        expl = explore_k * (1.0 / math.sqrt(1.0 + p_cnt + 0.5 * s_cnt)) * _r01

        # Regret: predict P(skip) and demote before showing.
        _p_skip = 0.0
        if regret_model.n > 0:
            _xf = regret_features(float(audio_sim[i]), fatigue, artist_pen, taste_sat,
                                  p_cnt, s_cnt, d_norm, bool(engine.is_seed[i]))
            _p_skip = regret_model.predict(_xf)

        # Bandit per-cluster bonus (cluster of this track, soft via max cluster dot).
        _cb = 0.0
        if engine.clusters and bandit_model.n_arms > 1:
            _tr_cl = int(np.argmax([float(np.dot(c, engine.mert[i])) for c in engine.clusters]))
            _cb = cluster_delta(bandit_model, ctx_vec, _tr_cl, 0.12)

        cand_art = str(engine.meta[i].get("artist") or "").lower().strip()
        aff = min(0.12, 0.06 * artist_affinity.get(cand_art, 0.0)) if cand_art else 0.0
        rep_pen = 0.0
        if cand_art and recent_artists:
            for _di, _ra in enumerate(recent_artists[:6]):
                if cand_art == _ra:
                    rep_pen = max(rep_pen, 0.22 / (_di + 1))
                    break
        jit = 0.0
        if jitter > 0.0:
            _hj = hashlib.md5(vid.encode("utf-8") + b"|j|" + jitter_seed.encode("utf-8")).hexdigest()
            jit = jitter * ((int(_hj[:8], 16) % 1000) / 1000.0 - 0.5)
        nov = (0.06 * _r01) if (p_cnt == 0 and d_norm >= 0.40) else 0.0
        # P1 #32: content prior dla nowych utworow (discovery >= 50)
        prior = 0.0
        if p_cnt == 0 and d_norm >= 0.50:
            _crowd = float(crowd_map.get(vid, 0.0))
            prior = 0.10 * d_norm * (0.5 * float(audio_sim[i]) + 0.3 * float(engine.popularity[i]) + 0.2 * _crowd)
        # P1 #33: Crowd Wisdom w rankingu (nie przy niskim discovery)
        crowd_adj = 0.0
        if vid in crowd_map:
            if d_norm > 0.5:
                crowd_adj = 0.05 * crowd_map[vid]
            elif d_norm < 0.2:
                crowd_adj = -0.02 * crowd_map[vid]
        # P2 #36: user rules
        rule_pen = 0.0
        if cand_art and cand_art in rules_ban_artist:
            rule_pen += 1.0
        if vid in rules_ban_video:
            rule_pen += 1.0
        if cand_art and cand_art in rules_boost_artist:
            rule_pen -= 0.12 * rules_boost_artist[cand_art]
        fit[i] = (float(audio_sim[i]) + 0.14 * taste_sat + redisc + disc_sc
                  - fatigue - artist_pen + expl - 1.15 * _p_skip + _cb
                  + aff - rep_pen + jit + nov + prior + crowd_adj - rule_pen)

    alt_cluster = engine.clusters[(curr_cluster_idx + 1) % len(engine.clusters)] if len(engine.clusters) >= 2 else None
    order = np.argsort(fit)[::-1]
    cand_pool = [int(i) for i in order[:(n if n <= 400 else 140)] if fit[i] > -500]
    if alt_cluster is not None and n > 400:
        in_p = set(cand_pool)
        br_sc = np.where(fit > -500, 0.50 * fit + 0.50 * (engine.mert @ alt_cluster), -999.0)
        for ix in np.argsort(br_sc)[::-1]:
            ix = int(ix)
            if fit[ix] <= -500: break
            if ix not in in_p:
                cand_pool.append(ix)
                in_p.add(ix)
                if len(cand_pool) >= 170: break

    # P1 #31: DPP (exact greedy determinant) pre-selection on candidate pool.
    if cand_pool and engine.mert is not None:
        _raw = [(int(ix), float(fit[ix])) for ix in cand_pool]
        _pre = dpp_select(_raw, engine.mert, min(len(_raw), 64), lam=0.85)
        if _pre:
            cand_pool = _pre

    wave_std = [-0.04, 0.0, 0.11, 0.08, 0.02, -0.09]
    wave_night = [-0.03, -0.05, -0.02, -0.06, -0.08, -0.04]
    wave_work = [0.02, 0.06, 0.10, 0.12, 0.07, 0.01]
    pt_low = prompt_text.lower()
    _work_words = ("workout", "szyb", "energi", "impreza", "party", "club", "klub", "rave", "trening", "bieg")
    active_wave = wave_work if any(w in pt_low for w in _work_words) else (wave_night if (bucket_name == "noc" or any(w in pt_low for w in ("sen", "chill", "relaks"))) else wave_std)

    start_prev = engine.id_to_idx.get(trans_from_id) if (trans_from_id and trans_from_id != rejected_id) else None
    beams = [{"path": [], "arts": [], "prev": start_prev, "score": 0.0}]

    for step_idx in range(limit):
        w_pos = (recent_plays_count + step_idx) % 6
        step_eng = float(max(0.05, min(0.98, base_energy + active_wave[w_pos])))
        is_bridge = (w_pos == 5 and alt_cluster is not None and not intent["active"])
        next_beams = []
        for b in beams:
            for idx in cand_pool:
                if idx in b["path"]:
                    continue
                anchor = float(fit[idx])
                if is_bridge:
                    anchor = 0.62 * anchor + 0.38 * float(np.dot(engine.mert[idx], alt_cluster))
                trans_sc = 0.0
                if b["prev"] is not None:
                    p_ix = b["prev"]
                    dj_tr = 0.55 * engine.camelot_score(engine.camelot[p_ix], engine.camelot[idx]) + 0.45 * engine.bpm_score(float(engine.bpm[p_ix]) * intent["bpm_mult"], float(engine.bpm[idx]))
                    tim_c = float(np.dot(engine.tim[p_ix], engine.tim[idx])) if engine.tim is not None else float(np.dot(engine.mert[p_ix], engine.mert[idx]))
                    rhy_c = float(np.dot(engine.rhy[p_ix], engine.rhy[idx])) if engine.rhy is not None else float(np.dot(engine.mert[p_ix], engine.mert[idx]))
                    trans_sc = dj_w * dj_tr + 0.14 * (0.60 * tim_c + 0.40 * rhy_c)
                    trans_sc += markov.get(engine.meta[p_ix]["id"], {}).get(engine.meta[idx]["id"], 0.0)
                    # P1 #28: trigram gdy mamy 2 poprzednikow w beamie
                    if len(b["path"]) >= 2:
                        _p2 = engine.meta[b["path"][-2]]["id"]
                        trans_sc += markov2.get((_p2, engine.meta[p_ix]["id"]), {}).get(engine.meta[idx]["id"], 0.0)
                eng_sc = 1.0 - min(1.0, abs(float(engine.energy[idx]) - step_eng) * 1.45)

                cand_art = engine.meta[idx]["artist"].lower().strip()
                art_pen, dist = 0.0, 1
                if cand_art:
                    for pa in reversed(b["arts"]):
                        if dist > 8: break
                        if cand_art == pa:
                            art_pen = max(art_pen, 0.85 if dist == 1 else 0.65 / dist)
                        dist += 1
                    if art_pen == 0.0:
                        for ra in recent_artists:
                            if dist > 9: break
                            if cand_art == ra:
                                art_pen = max(art_pen, 0.85 if dist == 1 else 0.65 / dist)
                                break
                            dist += 1
                mmr_pen = 0.18 * max(float(np.dot(engine.mert[idx], engine.mert[p])) for p in b["path"]) if b["path"] else 0.0
                next_beams.append({
                    "path": b["path"] + [idx],
                    "arts": b["arts"] + [cand_art],
                    "prev": idx,
                    "score": b["score"] + anchor + trans_sc + 0.20 * eng_sc - art_pen - mmr_pen,
                })
        if not next_beams:
            break
        next_beams.sort(key=lambda x: x["score"], reverse=True)
        beams = next_beams[:4]

    best_path = beams[0]["path"] if beams else []
    # Gwarancja roznorodnosci: jesli beam zwrocil za malo utworow (np. limit > liczba
    # kandydatow albo wszystko zostalo odfiltrowane), dobierzemy z cand_pool.
    if len(best_path) < limit and cand_pool:
        used = set(best_path)
        for ix in cand_pool:
            if len(best_path) >= limit:
                break
            if ix not in used:
                best_path.append(ix)
                used.add(ix)
    picked, prev_r = [], start_prev
    for step_idx, best_i in enumerate(best_path):
        m = engine.meta[best_i]
        w_pos = (recent_plays_count + step_idx) % 6
        step_eng = float(max(0.05, min(0.98, base_energy + active_wave[w_pos])))
        is_bridge = (w_pos == 5 and alt_cluster is not None and not intent["active"])
        bpm_txt = f"{round(float(engine.bpm[best_i]))} BPM · {engine.camelot[best_i]}"
        sim_pct = int(max(50, min(99, round(float(audio_sim[best_i]) * 100))))
        cam_p = engine.camelot_score(engine.camelot[prev_r], engine.camelot[best_i]) if prev_r is not None else 0.5
        # P1 #35: Explainability z realnych czynnikow (affinity, harmonic, novelty, bpm).
        _why = []
        _b_ix = best_i
        _b_art = str(m.get("artist") or "").lower().strip()
        if _b_art and _b_art in rules_ban_artist: _why.append("reguła")
        if _b_art and _b_art in rules_boost_artist: _why.append("boost")
        if _b_art and _b_art in artist_affinity and artist_affinity.get(_b_art, 0.0) > 0.5: _why.append("lubisz artystę")
        _b_cr = cache_rows.get(m["id"])
        _b_pc = _b_cr["play_count"] if _b_cr else 0
        if _b_pc == 0 and d_norm >= 0.40: _why.append("nowe")
        if prev_r is not None and cam_p >= 0.85: _why.append("harmonicznie")
        if intent["active"]: _why.append("filtr AI")
        if d_norm >= 0.65 and not engine.is_seed[best_i]: _why.append("nisza")
        if not _why: _why.append(f"fala {int(step_eng * 100)}%")
        reason = f"{bpm_txt} · {' · '.join(_why[:3])} · {sim_pct}%"
        prev_r = best_i
        picked.append({
            "id": m["id"], "title": m["title"], "artist": m["artist"],
            "thumb": m.get("thumb") or f"https://i.ytimg.com/vi/{m['id']}/maxresdefault.jpg",
            "fallbackThumb": f"https://i.ytimg.com/vi/{m['id']}/hqdefault.jpg",
            "reason": reason, "target_volume": engine.target_volume(engine.loudness[best_i]),
        })
    # Remember impressions for online learning (bandit + regret) and log context.
    try:
        with db_lock:
            for t in picked:
                vid = str(t.get("id") or "")
                if not vid:
                    continue
                _ix = engine.id_to_idx.get(vid)
                _cl = curr_cluster_idx
                if _ix is not None and engine.clusters:
                    _cl = int(np.argmax([float(np.dot(c, engine.mert[_ix])) for c in engine.clusters]))
                conn.execute(
                    "INSERT INTO rec_context (ts, video_id, cluster_idx, hour, weekday, energy, discovery, bpm_match) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (now, vid, _cl, _now_dt.hour, _now_dt.weekday(), energy_slider, discovery, bpm_match),
                )
            conn.commit()
    except Exception as e:
        add_log("ERR", f"rec_context: {e}")

    # P0 #24: _model_lock POZA db_lock (kolejnosc zawsze db_lock -> model)
    try:
        with _model_lock:
            for t in picked:
                vid = str(t.get("id") or "")
                if not vid:
                    continue
                _ix = engine.id_to_idx.get(vid)
                _cl = curr_cluster_idx
                if _ix is not None and engine.clusters:
                    _cl = int(np.argmax([float(np.dot(c, engine.mert[_ix])) for c in engine.clusters]))
                bandit_model.remember(vid, min(_cl, bandit_model.n_arms - 1), ctx_vec, now)
                if regret_model.n > 0 and _ix is not None:
                    _cr = cache_rows.get(vid)
                    _pc = _cr["play_count"] if _cr else 0
                    _sc = _cr["skip_early_count"] if _cr else 0
                    _ts = float(_cr["taste_score"]) if _cr else 0.0
                    _xf = regret_features(float(audio_sim[_ix]), 0.0, 0.0, math.tanh(_ts / 12.0),
                                          _pc, _sc, d_norm, bool(engine.is_seed[_ix]))
                    regret_model.remember(vid, _xf, now)
    except Exception as e:
        add_log("ERR", f"model remember: {e}")
    except Exception as e:
        add_log("ERR", f"rec_context: {e}")
    return {"tracks": picked, "engine": f"pro-v5-{bucket_name}", "time_bucket": bucket_name}


# Cold-start: zbuduj ranking artystow z polubionych + playlist YT.
# Liked wazy 2x, playlist tracks 1x. Zapisuje do tracks_cache (zeby mial z czego
# liczyc i zeby model znal gust) i do favorite_artists.freq (kolejnosc analizy).
def coldstart_from_yt(payload: dict):
    liked = payload.get("liked") or []
    playlist_tracks = payload.get("playlist_tracks") or []
    playlist_names = payload.get("playlist_names") or []
    auto_crawl = bool(payload.get("auto_crawl", True))
    artist_freq = {}
    seen_ids = set()

    def _add_track(t, source):
        vid = str(t.get("id") or t.get("video_id") or "").strip()
        if not vid or vid in seen_ids:
            return
        seen_ids.add(vid)
        title = str(t.get("title") or "").strip()
        artist = str(t.get("artist") or "Nieznany").replace(" - Topic", "").strip()
        thumb = str(t.get("thumb") or "").strip()
        fb = str(t.get("fallbackThumb") or t.get("fallback_thumb") or "").strip()
        if artist:
            akey = artist.lower().strip()
            w = 2 if source == "liked" else 1
            artist_freq[akey] = artist_freq.get(akey, 0) + w
        with db_lock:
            try:
                conn.execute(
                    """INSERT INTO tracks_cache (video_id, title, artist, thumb, fallback_thumb, source)
                       VALUES (?, ?, ?, ?, ?, ?)
                       ON CONFLICT(video_id) DO UPDATE SET
                         title = CASE WHEN excluded.title != '' THEN excluded.title ELSE tracks_cache.title END,
                         artist = CASE WHEN excluded.artist != '' THEN excluded.artist ELSE tracks_cache.artist END,
                         thumb = CASE WHEN excluded.thumb != '' THEN excluded.thumb ELSE tracks_cache.thumb END,
                         fallback_thumb = CASE WHEN excluded.fallback_thumb != '' THEN excluded.fallback_thumb ELSE tracks_cache.fallback_thumb END""",
                    (vid, title, artist, thumb, fb, source),
                )
            except Exception:
                pass

    for t in liked:
        _add_track(t, "liked")
    for t in playlist_tracks:
        _add_track(t, "playlist")
    with db_lock:
        conn.commit()
        for akey, freq in artist_freq.items():
            conn.execute(
                "INSERT INTO favorite_artists (artist_key, artist_name, crawled, ts, freq) VALUES (?, ?, 0, ?, ?) "
                "ON CONFLICT(artist_key) DO UPDATE SET freq = excluded.freq, ts = excluded.ts",
                (akey, akey, int(time.time()), int(freq)),
            )
        conn.commit()
        rows = [dict(r) for r in conn.execute(
            "SELECT artist_key, artist_name, freq, crawled FROM favorite_artists WHERE freq > 0 ORDER BY freq DESC, ts DESC LIMIT 100"
        ).fetchall()]
    ranked = [{"name": r["artist_name"], "freq": int(r["freq"] or 0), "crawled": bool(r["crawled"])} for r in rows]
    queued = 0
    if auto_crawl and ranked:
        top = [r["name"] for r in ranked if not r["crawled"]][:30]
        if top:
            threading.Thread(target=worker.bootstrap_from_artists, args=(top, 30), daemon=True).start()
            queued = len(top)
    add_log("COLD", f"Cold-start: {len(seen_ids)} utworow, {len(ranked)} artystow, crawl={queued}")
    return {"ok": True, "tracks_seen": len(seen_ids), "artists": ranked[:60], "crawl_started": queued}


def get_coldstart_plan():
    with db_lock:
        rows = [dict(r) for r in conn.execute(
            "SELECT artist_key, artist_name, freq, crawled FROM favorite_artists WHERE freq > 0 ORDER BY freq DESC, ts DESC LIMIT 100"
        ).fetchall()]
    return {"ok": True, "artists": [{"name": r["artist_name"], "freq": int(r["freq"] or 0), "crawled": bool(r["crawled"])} for r in rows]}


def get_quarantine():
    now = int(time.time())
    with db_lock:
        rows = [dict(r) for r in conn.execute(
            "SELECT video_id, title, artist, thumb, skip_early_count, taste_score, cooldown_until FROM tracks_cache WHERE COALESCE(cooldown_until, 0) > ? ORDER BY cooldown_until DESC LIMIT 200",
            (now,),
        ).fetchall()]
    return {"ok": True, "tracks": rows, "now": now}


def restore_quarantine(payload: dict):
    vid = str(payload.get("video_id") or "").strip()
    all_ = bool(payload.get("all", False))
    with db_lock:
        if all_:
            conn.execute("UPDATE tracks_cache SET cooldown_until = 0, skip_early_count = 0, taste_score = 0 WHERE COALESCE(cooldown_until, 0) > ?", (int(time.time()),))
        elif vid:
            conn.execute("UPDATE tracks_cache SET cooldown_until = 0, skip_early_count = 0, taste_score = 0 WHERE video_id = ?", (vid,))
        conn.commit()
    return {"ok": True}


def recommend_faza1_fallback(payload: dict):
    recent_ids = set(payload.get("recent_ids") or [])
    current_artist = str(payload.get("current_artist") or "").lower()
    discovery = int(payload.get("discovery") or 45)
    limit = int(payload.get("limit") or 5)

    now = int(time.time())
    with db_lock:
        rows = [dict(r) for r in conn.execute(
            "SELECT * FROM tracks_cache WHERE skip_early_count < 2 AND (COALESCE(cooldown_until, 0) <= ?)", (now,)
        ).fetchall()]
    if not rows:
        # Wszystko w kwarantannie -> wroc do wszystkich (lepiej pokazac niz pustke) i zwroc mniej.
        with db_lock:
            rows = [dict(r) for r in conn.execute("SELECT * FROM tracks_cache").fetchall()]
    candidates = [r for r in rows if r["video_id"] not in recent_ids] or rows
    now = int(time.time())
    scored = []
    for r in candidates:
        sc = (1.0 / (1.0 + r["play_count"])) * (discovery / 25.0) + (r["taste_score"] * 0.5) * ((100 - discovery) / 60.0)
        if 0 < now - r["last_played_ts"] < 1800:
            sc -= 3.0
        scored.append((sc + random.uniform(0, 0.35), r))
    scored.sort(key=lambda x: x[0], reverse=True)

    picked, used_artists = [], ({current_artist} if current_artist else set())
    for _, r in scored:
        art = r["artist"].lower()
        if art in used_artists and len(candidates) > limit * 2:
            continue
        used_artists.add(art)
        picked.append({
            "id": r["video_id"], "title": r["title"], "artist": r["artist"],
            "thumb": r["thumb"] or f"https://i.ytimg.com/vi/{r['video_id']}/maxresdefault.jpg",
            "fallbackThumb": r["fallback_thumb"] or f"https://i.ytimg.com/vi/{r['video_id']}/hqdefault.jpg",
            "reason": "Z lokalnej bazy (wgraj music_index.npz z Kaggle dla trybu PRO)",
        })
        if len(picked) >= limit:
            break
    return {"tracks": picked, "engine": "faza1-fallback"}


class PulseHandler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def send_json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/health":
            return self.send_json({"ok": True, "pro_ready": engine.ready, "index_tracks": len(engine.meta)})
        
        if path == "/api/local-tracks":
            return self.send_json({"tracks": list_local_audio()})
        if path == "/api/local-file":
            qs = parse_qs(urlparse(self.path).query)
            fpath = os.path.realpath((qs.get("path") or [""])[0])
            # Bez os.sep prefix-check przepuscilby np. /storage/music_evil/x.mp3
            allowed = False
            for d in MUSIC_DIRS:
                if not os.path.isdir(d):
                    continue
                rd = os.path.realpath(d)
                try:
                    if os.path.commonpath([fpath, rd]) == rd:
                        allowed = True
                        break
                except ValueError:
                    continue
            if not allowed or not os.path.isfile(fpath):
                return self.send_json({"error": "Not found"}, status=404)
            mime = mimetypes.guess_type(fpath)[0] or "audio/mpeg"
            size = os.path.getsize(fpath)
            range_hdr = self.headers.get("Range")
            if range_hdr and range_hdr.startswith("bytes="):
                spec = range_hdr.replace("bytes=", "").split(",")[0].strip()
                pts = spec.split("-")
                try:
                    if not pts[0]:
                        # suffix range: bytes=-N -> ostatnie N bajtow
                        suffix = int(pts[1]) if len(pts) > 1 and pts[1] else 0
                        suffix = max(0, min(suffix, size))
                        start = size - suffix
                        end = size - 1
                    else:
                        start = int(pts[0])
                        end = int(pts[1]) if len(pts) > 1 and pts[1] else size - 1
                except ValueError:
                    return self.send_json({"error": "Bad Range"}, status=416)
                start = max(0, min(start, max(0, size - 1)))
                end = max(start, min(end, size - 1))
                length = max(0, end - start + 1)
                self.send_response(206)
                self.send_header("Content-Type", mime)
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
                self.send_header("Content-Length", str(length))
                self.end_headers()
                with open(fpath, "rb") as f:
                    f.seek(start)
                    self.wfile.write(f.read(length))
            else:
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Length", str(size))
                self.end_headers()
                with open(fpath, "rb") as f:
                    self.wfile.write(f.read())
            return

        if path == "/api/recap":
            qs = parse_qs(urlparse(self.path).query)
            per = (qs.get("period") or ["week"])[0]
            return self.send_json(get_recap(per))
        
        if path == "/api/analysis-details":
            try:
                return self.send_json(get_analysis_details())
            except Exception as e:
                add_log("ERR", f"analysis-details blad: {e}")
                return self.send_json({"error": str(e)}, status=500)
        if path == "/api/bandit-stats":
            with _model_lock:
                b = bandit_model.to_dict()
                r = regret_model.to_dict()
            return self.send_json({"bandit_arms": b.get("n_arms"), "bandit_pulls": b.get("pulls"),
                                   "bandit_b": b.get("b"),
                                   "regret_n": r.get("n"), "regret_w": r.get("w"),
                                   "regret_cal": {"a": r.get("cal_a"), "b": r.get("cal_b")}})
        if path == "/api/federated/pull":
            return self.send_json(federated_pull())
        if path == "/api/adaptive-energy":
            try:
                with db_lock:
                    rows = [dict(r) for r in conn.execute(
                        "SELECT hour, COUNT(*) AS n, AVG(energy) AS e FROM events WHERE ts > ? AND event_type = 'play_start' GROUP BY hour",
                        (int(time.time()) - 14 * 86400,),
                    ).fetchall()]
                curve = {int(r["hour"]): {"n": int(r["n"] or 0), "e": float(r["e"] or 0.0)} for r in rows}
            except Exception:
                curve = {}
            return self.send_json({"ok": True, "curve": curve})
        if path == "/api/rules":
            return self.send_json(get_user_rules())
        if path == "/api/ab-decision":
            return self.send_json(get_ab_decision())
        if path == "/api/coldstart/plan":
            return self.send_json(get_coldstart_plan())
        if path == "/api/quarantine":
            return self.send_json(get_quarantine())
        if path == "/api/worker-status":
            return self.send_json(worker.get_status())
        
        if path == "/api/thumb":
            qs = parse_qs(urlparse(self.path).query)
            vid = (qs.get("id") or [""])[0]
            u = (qs.get("u") or [""])[0]
            mime, data = fetch_thumb_bytes(vid, u)
            if not data:
                return self.send_json({"error": "No thumb"}, status=404)
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Cache-Control", "public, max-age=86400")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        if path == "/api/lyrics":
            qs = parse_qs(urlparse(self.path).query)
            return self.send_json(get_lyrics_data((qs.get("artist") or [""])[0], (qs.get("title") or [""])[0], (qs.get("video_id") or [""])[0]))
        if path == "/api/search-ytm":
            qs = parse_qs(urlparse(self.path).query)
            return self.send_json(search_ytm_rich((qs.get("q") or [""])[0]))
        if path == "/api/artist":
            qs = parse_qs(urlparse(self.path).query)
            return self.send_json(get_artist_panel((qs.get("name") or [""])[0], (qs.get("browse_id") or [""])[0]))
        if path == "/api/album":
            qs = parse_qs(urlparse(self.path).query)
            return self.send_json(get_album_tracks((qs.get("browse_id") or [""])[0]))

        if path == "/api/session-cache":
            return self.send_json(load_session_cache())
        if path == "/api/stats":
            return self.send_json(get_stats())
        if path == "/api/logs":
            with LOG_LOCK:
                lines = list(LOG_BUF)
            return self.send_json({"lines": lines})
        if path == "/api/reload-index":
            ok = engine.load()
            return self.send_json({"ok": ok, "index_tracks": len(engine.meta)})
        if path == "/api/seeds":
            if os.path.exists(SEEDS_PATH):
                with open(SEEDS_PATH, "r", encoding="utf-8") as f:
                    return self.send_json(json.load(f))
            return self.send_json({"tracks": [], "total_tracks": 0})
        super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            payload = self.read_json()
        except Exception as e:
            return self.send_json({"error": str(e)}, status=400)
        if path == "/api/event":
            record_event(payload)
            if payload.get('event_type') != 'play_start':
                add_log('EVENT', f"{payload.get('event_type')} - {payload.get('title') or (payload.get('meta') or {}).get('query', '')} ({round(float(payload.get('position_sec') or 0), 1)}s)")
            return self.send_json({"ok": True, "stats": get_stats()})
        if path == "/api/seeds":
            res = save_seeds(payload)
            return self.send_json({"ok": True, "total_tracks": res["total_tracks"]})
        if path == "/api/logs/clear":
            with LOG_LOCK:
                LOG_BUF.clear()
                open(LOG_PATH, "w", encoding="utf-8").close()
            add_log("SYS", "Wyczyszczono logi")
            return self.send_json({"ok": True})
        if path == "/api/worker/flush":
            with engine_lock:
                if engine.ready:
                    engine._build_taste_clusters()
                    worker._persist()
            return self.send_json({"ok": True, "clusters": len(engine.clusters)})
        if path == "/api/session-cache":
            save_session_cache(payload)
            return self.send_json({"ok": True})
        if path == "/api/session-cache/clear":
            if os.path.exists(SESSION_CACHE_PATH): os.remove(SESSION_CACHE_PATH)
            return self.send_json({"ok": True})
        if path == "/api/worker-config":
            worker.update_config(payload.get("battery_pct"), payload.get("charging"), payload.get("min_battery_pct"), payload.get("batch_size"), payload.get("continuous"))
            return self.send_json({"ok": True, "stats": get_stats()})
        if path == "/api/discover-now":
            added = worker.smart_discover(payload.get("seed"), int(payload.get("count")) if payload.get("count") else None)
            return self.send_json({"ok": True, "queued": added, "stats": get_stats()})
        if path == "/api/ab-test":
            return self.send_json(generate_ab_test(payload))
        if path == "/api/ab-vote":
            return self.send_json({"ok": True, "phase5": save_ab_vote(payload)})
        if path == "/api/federated/push":
            return self.send_json(federated_push(payload))
        if path == "/api/federated/blend":
            agg = payload.get("b")
            if agg is None:
                r = federated_pull()
                agg = r.get("b")
            ok = federated_blend_local(agg) if agg else False
            return self.send_json({"ok": bool(ok)})
        if path == "/api/rules/add":
            return self.send_json(add_user_rule(payload))
        if path == "/api/rules/delete":
            return self.send_json(del_user_rule(payload))
        if path == "/api/coldstart":
            return self.send_json(coldstart_from_yt(payload))
        if path == "/api/quarantine/restore":
            return self.send_json(restore_quarantine(payload))
        
        if path == "/api/translate":
            return self.send_json({"translated": translate_lines(payload.get("lines") or [], payload.get("target") or "pl")})
        if path == "/api/artist/analyze-all":
            aname = str(payload.get("name") or "")
            bid = str(payload.get("browse_id") or "")
            threading.Thread(target=worker.crawl_full_artist_library, args=(aname, bid), daemon=True).start()
            return self.send_json({"ok": True})
        if path == "/api/queue/save":
            q_tracks = payload.get("tracks") or []
            q_name = str(payload.get("name") or f"Kolejka {datetime.now().strftime('%d.%m %H:%M')}")
            with db_lock:
                conn.execute("INSERT INTO saved_queues (ts, name, tracks_json) VALUES (?, ?, ?)", (int(time.time()), q_name, json.dumps(q_tracks, ensure_ascii=False)))
                conn.commit()
            add_log("SYS", f"Zapisano kolejke: {q_name} ({len(q_tracks)} utw.)")
            return self.send_json({"ok": True, "name": q_name})

        if path == "/api/recommend":
            if engine.ready:
                res_pro = recommend_pro(payload)
                add_log('AI', f"Rekomendacja PRO: dobrano {len(res_pro.get('tracks', []))} utw. (nisza={payload.get('discovery')}%, eng={payload.get('energy')}%, bpm={payload.get('bpm_match')}%)")
                return self.send_json(res_pro)
            res_f1 = recommend_faza1_fallback(payload)
            add_log('AI', f"Rekomendacja Faza 1: dobrano {len(res_f1.get('tracks', []))} utw.")
            return self.send_json(res_f1)
        self.send_json({"error": "Not found"}, status=404)



# P1 #30: Federated on-device learning (gradienty b, bez historii).
# Kazdy klient wysyla lokalny wektor b per arm (zszumiony DP-sigma), serwer
# agreguje wazone liczba pulli. Pull zwraca zagregowany b - klient miesza go
# z lokalnym (alpha 0.15). Nic nie wychodzi poza statystyki armow.
FED_SIGMA = 0.02  # DP noise
FED_BLEND = 0.15


def federated_push(payload: dict):
    """POST /api/federated/push - klient wysyla lokalne b (list of lists) + pulls."""
    try:
        arms = payload.get("b") or []
        pulls = payload.get("pulls") or []
        n_arms = int(payload.get("n_arms") or 0)
        if n_arms <= 0 or len(arms) != n_arms:
            return {"ok": False, "error": "bad payload"}
        noise = np.random.normal(0.0, FED_SIGMA, size=(n_arms, len(arms[0])))
        with db_lock:
            row = conn.execute("SELECT agg_b_json, n_peers FROM federated_state WHERE id = 1").fetchone()
            if row and row["agg_b_json"]:
                old = np.asarray(json.loads(row["agg_b_json"]), dtype=np.float64)
                old_peers = int(row["n_peers"] or 0)
            else:
                old = np.zeros_like(np.asarray(arms, dtype=np.float64))
                old_peers = 0
            new_b = np.asarray(arms, dtype=np.float64) + noise
            w = 1.0 / (old_peers + 1)
            agg = (1.0 - w) * old + w * new_b
            conn.execute(
                "INSERT INTO federated_state (id, last_push_ts, n_peers, agg_b_json) VALUES (1, ?, ?, ?) "
                "ON CONFLICT(id) DO UPDATE SET last_push_ts = excluded.last_push_ts, n_peers = excluded.n_peers, agg_b_json = excluded.agg_b_json",
                (int(time.time()), old_peers + 1, json.dumps(agg.tolist())),
            )
            conn.commit()
        return {"ok": True, "n_peers": old_peers + 1}
    except Exception as e:
        return {"ok": False, "error": str(e)}


def federated_pull():
    """GET /api/federated/pull - zwraca zagregowane b (lub null)."""
    try:
        with db_lock:
            row = conn.execute("SELECT agg_b_json, n_peers, last_push_ts FROM federated_state WHERE id = 1").fetchone()
        if not row or not row["agg_b_json"]:
            return {"ok": True, "b": None, "n_peers": 0}
        return {"ok": True, "b": json.loads(row["agg_b_json"]), "n_peers": int(row["n_peers"] or 0), "last_push_ts": int(row["last_push_ts"] or 0)}
    except Exception as e:
        return {"ok": False, "error": str(e)}


def federated_blend_local(agg_b):
    """Mieszaj zagregowane b z lokalnym (FED_BLEND)."""
    try:
        with _model_lock:
            n_arms = bandit_model.n_arms
            if len(agg_b) != n_arms:
                return False
            for i in range(n_arms):
                local = bandit_model.b[i]
                remote = np.asarray(agg_b[i], dtype=np.float64)
                if local.shape == remote.shape:
                    bandit_model.b[i] = (1.0 - FED_BLEND) * local + FED_BLEND * remote
            bandit_model.dirty = True
        _save_models()
        return True
    except Exception:
        return False


# P2 #36: user rules (explicit)
def get_user_rules():
    with db_lock:
        rows = [dict(r) for r in conn.execute("SELECT id, kind, target, weight, ts FROM user_rules ORDER BY id DESC").fetchall()]
    return {"ok": True, "rules": rows}


def add_user_rule(payload: dict):
    kind = str(payload.get("kind") or "").strip().lower()
    target = str(payload.get("target") or "").strip().lower()
    weight = float(payload.get("weight") or 1.0)
    if kind not in ("ban_artist", "ban_video", "boost_artist") or not target:
        return {"ok": False, "error": "kind must be ban_artist|ban_video|boost_artist and target non-empty"}
    with db_lock:
        conn.execute("INSERT INTO user_rules (kind, target, weight, ts) VALUES (?, ?, ?, ?)",
                     (kind, target, weight, int(time.time())))
        conn.commit()
    return {"ok": True}


def del_user_rule(payload: dict):
    rid = int(payload.get("id") or 0)
    if rid <= 0:
        return {"ok": False, "error": "bad id"}
    with db_lock:
        conn.execute("DELETE FROM user_rules WHERE id = ?", (rid,))
        conn.commit()
    return {"ok": True}


# P1 #34: A/B decision based on ab_tests (>=200 votes, >55% pro -> upgraded, else baseline)
def get_ab_decision():
    with db_lock:
        row = conn.execute("SELECT COUNT(*) AS n, SUM(CASE WHEN winner = pro_side THEN 1 ELSE 0 END) AS pro_wins FROM ab_tests").fetchone()
    n = int(row["n"] or 0) if row else 0
    pro_wins = int(row["pro_wins"] or 0) if row else 0
    if n < 200:
        return {"mode": "upgraded", "n": n, "pro_rate": None, "reason": "not enough votes"}
    rate = pro_wins / n
    if rate >= 0.55:
        return {"mode": "upgraded", "n": n, "pro_rate": rate, "reason": "PRO wins"}
    return {"mode": "baseline", "n": n, "pro_rate": rate, "reason": "baseline wins"}


def get_taste_context():
    with db_lock:
        top = [dict(r) for r in conn.execute("SELECT video_id, title, artist FROM tracks_cache WHERE skip_early_count = 0 ORDER BY taste_score DESC, play_count DESC LIMIT 12").fetchall()]
        banned = {r[0].lower() for r in conn.execute("SELECT DISTINCT artist FROM tracks_cache WHERE (skip_early_count >= 4 AND taste_score < -2.0) OR cooldown_until > ?", (int(time.time()) + 30 * 86400,)).fetchall() if r[0]}
        searches = []
        for r in conn.execute("SELECT meta FROM events WHERE event_type = 'search' ORDER BY id DESC LIMIT 6").fetchall():
            try:
                q = json.loads(r[0] or "{}").get("query", "")
                if q: searches.append(q)
            except Exception:
                pass
    return {"top_tracks": top, "banned_artists": banned, "searches": searches}


from local_worker import LocalIndexerWorker

# Tabele (worker_pending, tracks_cache, events, favorite_artists...) musza istniec
# ZANIM worker zaladuje pending queue i ZANIM zacznie uzywac artist_db_fn/taste_context_fn.
init_db()

worker = LocalIndexerWorker(
    BASE_DIR,
    engine,
    engine_lock,
    taste_context_fn=get_taste_context,
    log_fn=add_log if "add_log" in globals() else None,
    artist_db_fn=artist_db_handler if "artist_db_handler" in globals() else None,
    queue_db_fn=worker_queue_db,
)
if "add_log" in globals():
    add_log("SYS", f"Start serwera (indeks={'PRO ' + str(len(engine.meta)) + ' utw.' if engine.ready else 'brak music_index.npz'})")

if __name__ == "__main__":
    os.chdir(BASE_DIR)
    init_db()
    ThreadingHTTPServer.allow_reuse_address = True
    ThreadingHTTPServer(("127.0.0.1", PORT), PulseHandler).serve_forever()
