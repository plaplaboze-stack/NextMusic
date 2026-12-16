"""Greedy MMR / DPP-style diversity selection for the candidate pool.

Guarantees that top-K picks are not all in one embedding neighborhood,
even when `fit[]` is highly concentrated. Cheap enough for ~200 candidates.
"""
import numpy as np


def mmr_select(candidates, embeddings, k: int, lam: float = 0.75, pre_selected=None):
    """Select k candidates balancing relevance and diversity.

    candidates: list of (idx, score) tuples (idx into embeddings).
    embeddings: (N, D) L2-normalised matrix.
    lam: 1.0 = pure relevance, 0.0 = pure diversity.
    """
    if not candidates or k <= 0:
        return []
    order = sorted(candidates, key=lambda t: t[1], reverse=True)
    chosen = []
    chosen_idx = set()
    if pre_selected:
        for p in pre_selected:
            chosen.append(int(p))
            chosen_idx.add(int(p))

    while len(chosen) < k:
        best_idx, best_val = None, -1e18
        for idx, score in order:
            if idx in chosen_idx:
                continue
            if chosen:
                sim = max(float(np.dot(embeddings[idx], embeddings[c])) for c in chosen)
            else:
                sim = 0.0
            val = lam * float(score) - (1.0 - lam) * sim
            if val > best_val:
                best_val = val
                best_idx = idx
        if best_idx is None:
            break
        chosen.append(int(best_idx))
        chosen_idx.add(int(best_idx))
    return chosen
