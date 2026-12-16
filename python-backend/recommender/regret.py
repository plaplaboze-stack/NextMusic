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
        # P1 #29: Platt scaling (kalibracja). p = sigmoid(a*z + b), a,b trenowane na (z,y).
        self.cal_a = 1.0
        self.cal_b = 0.0
        self.cal_pairs = []  # (z, y) bufor do kalibracji

    def predict(self, x: np.ndarray) -> float:
        with self._lock:
            z = float(self.w @ x)
            z = self.cal_a * z + self.cal_b
        return 1.0 / (1.0 + math.exp(-max(-20.0, min(20.0, z))))

    def fit_platt(self, max_pairs: int = 500, iters: int = 80):
        """P1 #29: dopasuj a,b do ostatnich par (z,y). Bez scipy - gradient descent."""
        with self._lock:
            pairs = list(self.cal_pairs[-max_pairs:])
        if len(pairs) < 30:
            return False
        zs = np.array([p[0] for p in pairs], dtype=np.float64)
        ys = np.array([p[1] for p in pairs], dtype=np.float64)
        a, b = 1.0, 0.0
        lr = 0.05
        for _ in range(iters):
            q = 1.0 / (1.0 + np.exp(-np.clip(a * zs + b, -20, 20)))
            ga = float(np.mean((q - ys) * zs)) + 1e-4 * a
            gb = float(np.mean(q - ys))
            a -= lr * ga
            b -= lr * gb
        a = max(0.05, min(5.0, a))
        b = max(-5.0, min(5.0, b))
        with self._lock:
            self.cal_a = a
            self.cal_b = b
        return True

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
            z_raw = float(self.w @ x)
            z = z_raw
            p = 1.0 / (1.0 + math.exp(-max(-20.0, min(20.0, z))))
            grad = (p - (1.0 if skipped else 0.0)) * x + self.l2 * self.w
            self.w -= self.lr * grad
            self.n += 1
            # P1 #29: zbieraj pary (z_raw, y) do Platt scaling
            self.cal_pairs.append((z_raw, 1.0 if skipped else 0.0))
            if len(self.cal_pairs) > 800:
                self.cal_pairs = self.cal_pairs[-500:]
            if self.n > 0 and self.n % 60 == 0:
                pass  # fit_platt wywolywane z record_event poza lockiem
            return True

    def to_dict(self) -> dict:
        with self._lock:
            return {
                "w": self.w.tolist(), "n": int(self.n), "lr": self.lr, "l2": self.l2, "dim": self.dim,
                "cal_a": float(self.cal_a), "cal_b": float(self.cal_b),
                "cal_pairs_tail": self.cal_pairs[-120:],
            }

    @classmethod
    def from_dict(cls, d: dict) -> "SkipRegretModel":
        obj = cls(float(d.get("lr") or 0.08), float(d.get("l2") or 1e-4), int(d.get("dim") or FEATURE_DIM))
        w = d.get("w")
        if w and len(w) == obj.dim:
            obj.w = np.asarray(w, dtype=np.float64)
        obj.n = int(d.get("n") or 0)
        obj.cal_a = float(d.get("cal_a") or 1.0)
        obj.cal_b = float(d.get("cal_b") or 0.0)
        tail = d.get("cal_pairs_tail") or []
        try:
            obj.cal_pairs = [(float(p[0]), float(p[1])) for p in tail if len(p) == 2]
        except Exception:
            obj.cal_pairs = []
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
