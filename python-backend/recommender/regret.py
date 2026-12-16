"""Online logistic skip predictor (regret model).

Predicts P(skip) from cheap per-track features and adapts with SGD.
Used inside `_recommend_pro_impl` to pre-emptively demote tracks likely
to be skipped before they are shown.
"""
import json
import math
import os
import threading
import time

import numpy as np

FEATURE_DIM = 9


def features(audio_sim: float, fatigue: float, artist_pen: float, taste_sat: float,
             p_cnt: int, s_cnt: int, discovery: float, is_seed: bool) -> np.ndarray:
    return np.array([
        float(audio_sim),
        float(min(4.0, fatigue)) / 4.0,
        float(artist_pen),
        float(taste_sat),
        math.log1p(max(0, p_cnt)) / 4.0,
        math.log1p(max(0, s_cnt)) / 4.0,
        max(0.0, min(1.0, discovery)),
        1.0 if is_seed else 0.0,
        1.0,  # bias (w[-1] inicjalizowane na -1.0)
    ], dtype=np.float64)


class SkipRegretModel:
    def __init__(self, lr: float = 0.08, l2: float = 1e-4, dim: int = FEATURE_DIM):
        self.lr = lr
        self.l2 = l2
        self.dim = dim
        self.w = np.zeros(dim, dtype=np.float64)
        self.w[-1] = -1.0  # bias: initial prior -> low skip prob
        self.n = 0
        self._lock = threading.Lock()
        self.pending = {}

    def predict(self, x: np.ndarray) -> float:
        with self._lock:
            z = float(self.w @ x)
        return 1.0 / (1.0 + math.exp(-max(-20.0, min(20.0, z))))

    def remember(self, video_id: str, x: np.ndarray, ts: int = None):
        with self._lock:
            self.pending[str(video_id)] = (np.asarray(x, dtype=np.float64), int(ts or time.time()))
            if len(self.pending) > 2000:
                for k in list(self.pending.keys())[: len(self.pending) - 2000]:
                    self.pending.pop(k, None)

    def update(self, video_id: str, skipped: bool):
        with self._lock:
            item = self.pending.pop(str(video_id), None)
            if item is None:
                return False
            x, _ = item
            z = float(self.w @ x)
            p = 1.0 / (1.0 + math.exp(-max(-20.0, min(20.0, z))))
            grad = (p - (1.0 if skipped else 0.0)) * x + self.l2 * self.w
            self.w -= self.lr * grad
            self.n += 1
            return True

    def to_dict(self) -> dict:
        with self._lock:
            return {"w": self.w.tolist(), "n": int(self.n), "lr": self.lr, "l2": self.l2, "dim": self.dim}

    @classmethod
    def from_dict(cls, d: dict) -> "SkipRegretModel":
        obj = cls(float(d.get("lr") or 0.08), float(d.get("l2") or 1e-4), int(d.get("dim") or FEATURE_DIM))
        w = d.get("w")
        if w and len(w) == obj.dim:
            obj.w = np.asarray(w, dtype=np.float64)
        obj.n = int(d.get("n") or 0)
        return obj

    def save(self, path: str):
        data = self.to_dict()
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f)
        os.replace(tmp, path)

    @classmethod
    def load(cls, path: str) -> "SkipRegretModel":
        if not os.path.exists(path):
            return cls()
        try:
            with open(path, "r", encoding="utf-8") as f:
                return cls.from_dict(json.load(f))
        except Exception:
            return cls()
