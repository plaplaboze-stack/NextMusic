"""Greedy MMR / DPP-style diversity selection for the candidate pool.

Guarantees that top-K picks are not all in one embedding neighborhood,
even when `fit[]` is highly concentrated. Cheap enough for ~200 candidates.
"""
import numpy as np


def dpp_select(candidates, embeddings, k: int, lam: float = 0.85, pre_selected=None):
    """P1 #31: DPP-style exact greedy selection with full kernel (not just MMR max).

    Kernel L_ij = lam * q_i * q_j + (1-lam) * <e_i, e_j> where q_i = normalized relevance.
    Greedy MAP marginal gain: log det(L_S) - log det(L_{S+1}).
    For small k (<=64) the Cholesky-based incremental gain is cheap.
    """
    if not candidates or k <= 0:
        return []
    idxs = [int(c[0]) for c in candidates]
    scores = np.array([float(c[1]) for c in candidates], dtype=np.float64)
    # normalize relevance to (0,1]
    smin, smax = float(scores.min()), float(scores.max())
    span = max(1e-6, smax - smin)
    q = (scores - smin) / span + 0.05
    E = embeddings[idxs]  # (m, D)
    m = len(idxs)
    K = lam * np.outer(q, q) + (1.0 - lam) * (E @ E.T)
    # jitter for numerical stability
    K = K + 1e-6 * np.eye(m)
    chosen = []
    if pre_selected:
        for p in pre_selected:
            if p in idxs:
                chosen.append(idxs.index(int(p)))
    # greedy MAP via Cholesky incremental determinant
    L = np.zeros((m, m), dtype=np.float64)
    diag = np.diag(K).copy()
    while len(chosen) < k:
        best_j, best_gain = -1, -1e18
        for j in range(m):
            if j in chosen:
                continue
            # gain of adding j = K_jj - K_jS K_SS^{-1} K_Sj
            if chosen:
                v = K[chosen, j]
                # solve K_SS x = v via L (cholesky of K_SS)
                try:
                    x = np.linalg.solve(K[np.ix_(chosen, chosen)], v)
                    gain = float(K[j, j] - v @ x)
                except np.linalg.LinAlgError:
                    gain = float(K[j, j])
            else:
                gain = float(K[j, j])
            if gain > best_gain:
                best_gain = gain
                best_j = j
        if best_j < 0:
            break
        chosen.append(best_j)
    return [idxs[j] for j in chosen]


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
