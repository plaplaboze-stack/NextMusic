"""LinUCB contextual bandit for per-cluster exploration/exploitation.

Context features are cheap, per-request scalars. Each cluster is an arm.
The reward is an outcome score derived from play completion / skip.
State is persisted as JSON so it survives restarts and can be updated
online from `record_event` without retraining.
"""
import json
import math
import os
import threading
import time

import numpy as np

CONTEXT_DIM = 8
# 1 hour_sin, 2 hour_cos, 3 weekday_sin, 4 weekday_cos,
# 5 energy_norm, 6 discovery_norm, 7 bpm_norm, 8 bias

ALPHA = 0.35          # exploration strength
DEFAULT_PRIOR = 1.0   # pulls before data -> optimistic-ish


def context_vector(hour: int, weekday: int, energy: int, discovery: int, bpm_match: int) -> np.ndarray:
    h = float(hour % 24) / 24.0 * 2.0 * math.pi
    w = float(weekday % 7) / 7.0 * 2.0 * math.pi
    return np.array([
        math.sin(h), math.cos(h),
        math.sin(w), math.cos(w),
        max(0.0, min(1.0, energy / 100.0)),
        max(0.0, min(1.0, discovery / 100.0)),
        max(0.0, min(1.0, bpm_match / 100.0)),
        1.0,
    ], dtype=np.float64)


def reward_from_outcome(event_type: str, completion: float = 0.0) -> float:
    et = str(event_type or "")
    if et == "complete":
        return 1.0 + 0.5 * max(0.0, min(1.0, completion))
    if et == "skip_late":
        return 0.4 + 0.4 * max(0.0, min(1.0, completion))
    if et in ("skip_mid",):
        return -0.4
    if et in ("skip_early", "skip_mood", "skip_dislike"):
        return -1.2
    if et in ("seek_back", "manual_play", "queue_add"):
        return 0.8
    if et == "play_start":
        return 0.0
    return 0.0


class LinUCBBandit:
    def __init__(self, n_arms: int, dim: int = CONTEXT_DIM, alpha: float = ALPHA):
        self.n_arms = max(1, int(n_arms))
        self.dim = dim
        self.alpha = alpha
        self._lock = threading.Lock()
        # A_inv per arm, b per arm
        self.A_inv = [np.identity(dim) for _ in range(self.n_arms)]
        self.b = [np.zeros(dim) for _ in range(self.n_arms)]
        # simple pull/pending accounting for reward attribution
        self.pulls = [0 for _ in range(self.n_arms)]
        self.pending = {}  # video_id -> (arm_idx, ctx_vec, ts)
        self.dirty = False

    def ensure_arms(self, n: int):
        with self._lock:
            if n <= self.n_arms:
                return
            for _ in range(n - self.n_arms):
                self.A_inv.append(np.identity(self.dim))
                self.b.append(np.zeros(self.dim))
                self.pulls.append(0)
            self.n_arms = n
            self.dirty = True

    def score(self, arm: int, ctx: np.ndarray) -> float:
        with self._lock:
            a = self.A_inv[arm]
            b = self.b[arm]
            theta = a @ b
            bonus = self.alpha * math.sqrt(max(0.0, float(ctx @ a @ ctx)))
            return float(theta @ ctx) + bonus

    def score_all(self, ctx: np.ndarray) -> np.ndarray:
        with self._lock:
            out = np.empty(self.n_arms, dtype=np.float64)
            for arm in range(self.n_arms):
                a = self.A_inv[arm]
                b = self.b[arm]
                theta = a @ b
                out[arm] = float(theta @ ctx) + self.alpha * math.sqrt(max(0.0, float(ctx @ a @ ctx)))
            return out

    def choose(self, ctx: np.ndarray) -> int:
        scores = self.score_all(ctx)
        return int(np.argmax(scores))

    def remember(self, video_id: str, arm: int, ctx: np.ndarray, ts: int = None):
        now = int(ts or time.time())
        with self._lock:
            self.pending[str(video_id)] = (int(arm), np.asarray(ctx, dtype=np.float64), now)
            # P0 #25: TTL 30 min + cap 2000 (prune wg wieku i rozmiaru)
            if len(self.pending) > 2000 or (self.pending and (len(self.pending) % 64 == 0)):
                cutoff = now - 1800
                for k in list(self.pending.keys()):
                    if self.pending.get(k, (0, None, 0))[2] < cutoff:
                        self.pending.pop(k, None)
                if len(self.pending) > 2000:
                    for k in list(self.pending.keys())[: len(self.pending) - 2000]:
                        self.pending.pop(k, None)

    def update(self, video_id: str, reward: float):
        with self._lock:
            item = self.pending.pop(str(video_id), None)
            if item is None:
                return False
            arm, ctx, _ = item
            if arm < 0 or arm >= self.n_arms:
                return False
            # Sherman-Morrison update: A_inv <- A_inv - (A_inv x x^T A_inv)/(1 + x^T A_inv x)
            a = self.A_inv[arm]
            x = ctx
            ax = a @ x
            denom = 1.0 + float(x @ ax)
            if denom <= 1e-9:
                return False
            self.A_inv[arm] = a - np.outer(ax, ax) / denom
            self.b[arm] = self.b[arm] + float(reward) * x
            self.pulls[arm] += 1
            self.dirty = True
            return True

    def to_dict(self) -> dict:
        with self._lock:
            return {
                "n_arms": self.n_arms,
                "dim": self.dim,
                "alpha": self.alpha,
                "A_inv": [a.tolist() for a in self.A_inv],
                "b": [b.tolist() for b in self.b],
                "pulls": list(self.pulls),
            }

    @classmethod
    def from_dict(cls, d: dict) -> "LinUCBBandit":
        obj = cls(int(d.get("n_arms") or 1), int(d.get("dim") or CONTEXT_DIM), float(d.get("alpha") or ALPHA))
        A = d.get("A_inv") or []
        b = d.get("b") or []
        pulls = d.get("pulls") or []
        for i in range(obj.n_arms):
            if i < len(A):
                obj.A_inv[i] = np.asarray(A[i], dtype=np.float64)
            if i < len(b):
                obj.b[i] = np.asarray(b[i], dtype=np.float64)
            if i < len(pulls):
                obj.pulls[i] = int(pulls[i])
        obj.dirty = False
        return obj

    def save(self, path: str):
        data = self.to_dict()
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f)
        os.replace(tmp, path)

    @classmethod
    def load(cls, path: str, n_arms: int = 1) -> "LinUCBBandit":
        if not os.path.exists(path):
            return cls(n_arms)
        try:
            with open(path, "r", encoding="utf-8") as f:
                d = json.load(f)
            return cls.from_dict(d)
        except Exception:
            return cls(n_arms)


def cluster_delta(bandit: LinUCBBandit, ctx: np.ndarray, cluster_idx: int, scale: float = 0.10) -> float:
    """Return a signed bonus/malus for one cluster relative to the mean of arms."""
    if bandit is None or bandit.n_arms <= 1:
        return 0.0
    scores = bandit.score_all(ctx)
    mean = float(np.mean(scores))
    c = int(cluster_idx) % bandit.n_arms
    return float(np.clip((scores[c] - mean) * scale, -0.12, 0.12))
