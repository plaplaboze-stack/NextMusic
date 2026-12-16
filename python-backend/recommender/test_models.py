"""Unit tests for bandit / regret / dpp. Run: python -m unittest discover."""
import os
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from recommender.bandit import LinUCBBandit, context_vector, cluster_delta, reward_from_outcome
from recommender.regret import SkipRegretModel, features
from recommender.dpp import mmr_select


class BanditTests(unittest.TestCase):
    def test_context_vector_shape(self):
        v = context_vector(12, 3, 70, 50, 80)
        self.assertEqual(v.shape, (8,))
        self.assertAlmostEqual(float(v[-1]), 1.0)

    def test_update_changes_scores(self):
        b = LinUCBBandit(3)
        ctx = context_vector(20, 1, 65, 45, 80)
        s0 = b.score_all(ctx).copy()
        b.remember("v1", 0, ctx, 1)
        self.assertTrue(b.update("v1", 2.0))
        s1 = b.score_all(ctx)
        self.assertGreater(float(s1[0]), float(s0[0]))

    def test_persist_roundtrip(self):
        b = LinUCBBandit(2)
        ctx = context_vector(8, 2, 40, 30, 60)
        b.remember("x", 1, ctx, 1)
        b.update("x", -1.5)
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "b.json")
            b.save(p)
            b2 = LinUCBBandit.load(p, 2)
            self.assertEqual(b2.n_arms, 2)
            np.testing.assert_allclose(b2.b[1], b.b[1])

    def test_cluster_delta_bounded(self):
        b = LinUCBBandit(3)
        ctx = context_vector(10, 1, 50, 50, 50)
        for arm in range(3):
            b.remember(f"v{arm}", arm, ctx, 1)
            b.update(f"v{arm}", 5.0 if arm == 0 else -5.0)
        d = cluster_delta(b, ctx, 0, 1.0)
        self.assertLessEqual(abs(d), 0.12)

    def test_reward_mapping(self):
        self.assertGreater(reward_from_outcome("complete", 1.0), reward_from_outcome("skip_early", 0.0))
        self.assertLess(reward_from_outcome("skip_mood", 0.0), 0.0)


class RegretTests(unittest.TestCase):
    def test_predict_in_range(self):
        m = SkipRegretModel()
        x = features(0.8, 0.2, 0.0, 0.5, 3, 0, 0.5, False)
        p = m.predict(x)
        self.assertGreaterEqual(p, 0.0)
        self.assertLessEqual(p, 1.0)

    def test_learns_skip(self):
        m = SkipRegretModel()
        x = features(0.2, 0.9, 0.1, -0.5, 5, 4, 0.2, True)
        p0 = m.predict(x)
        for i in range(30):
            m.remember(f"v{i}", x, i)
            m.update(f"v{i}", True)
        p1 = m.predict(x)
        self.assertGreater(p1, p0)

    def test_persist(self):
        m = SkipRegretModel()
        x = features(0.5, 0.1, 0.0, 0.3, 1, 0, 0.4, False)
        m.remember("a", x, 1)
        m.update("a", True)
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "r.json")
            m.save(p)
            m2 = SkipRegretModel.load(p)
            np.testing.assert_allclose(m2.w, m.w)


class DppTests(unittest.TestCase):
    def test_diversity_prefers_spread(self):
        # 3 points on a line, two nearly identical, one far away
        emb = np.array([
            [1.0, 0.0],
            [0.99, 0.05],
            [0.0, 1.0],
        ], dtype=np.float64)
        emb /= np.linalg.norm(emb, axis=1, keepdims=True)
        cands = [(0, 1.0), (1, 0.99), (2, 0.5)]
        picked = mmr_select(cands, emb, 2, lam=0.5)
        self.assertEqual(len(picked), 2)
        self.assertIn(2, picked)  # diverse one should be selected

    def test_pure_relevance(self):
        emb = np.eye(3)
        cands = [(0, 0.1), (1, 0.9), (2, 0.5)]
        picked = mmr_select(cands, emb, 2, lam=1.0)
        self.assertEqual(picked, [1, 2])

    def test_k_larger_than_pool(self):
        emb = np.eye(2)
        picked = mmr_select([(0, 1.0), (1, 0.5)], emb, 5, lam=0.7)
        self.assertEqual(len(picked), 2)


if __name__ == "__main__":
    unittest.main()
