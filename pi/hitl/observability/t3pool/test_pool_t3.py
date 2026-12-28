"""Unit tests for pool_t3 (no network): pooling per rig and the Fisher check."""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pool_t3  # noqa: E402
from mesh_invite_core import fisher_greater, pooled_check, run_late_counts  # noqa: E402


def _run(rig: str, late_q: int, late_b: int, n: int = 30) -> dict:
    """A gate-v2 results.json: n windows of 100 pings at 10 ms, some 50 ms (late) pings."""

    def windows(late: int) -> list[list[float]]:
        ws = [[10.0] * 100 for _ in range(n)]
        for k in range(late):
            ws[k % n][k // n] = 50.0
        return ws

    return {
        "phases": {
            "t3": {
                "v2": {"rig": rig},
                "windows": {"quiet": windows(late_q), "busy": windows(late_b)},
            }
        }
    }


class PoolTest(unittest.TestCase):
    def test_counts(self) -> None:
        r = _run("hitl-rig-4", 3, 7)["phases"]["t3"]["windows"]
        self.assertEqual(run_late_counts(r["quiet"], r["busy"]), (3, 3000, 7, 3000))

    def test_fisher(self) -> None:
        self.assertAlmostEqual(fisher_greater(5, 100, 5, 100), 0.626, places=2)
        self.assertLess(fisher_greater(64, 10000, 107, 10000), 0.001)
        self.assertEqual(pooled_check([])["fail"], "no pings")

    def test_day_rows_pool_per_rig(self) -> None:
        # rig-4: 10 runs, busy 1.0 % vs quiet 0.6 % late, pooled: fails; one run alone: no.
        res = [_run("hitl-rig-4", 18, 30) for _ in range(10)] + [_run("hitl-rig-2", 18, 18)]
        rows = {r["rig"]: r for r in pool_t3.day_rows("2026-12-27", res)}
        self.assertEqual(rows["hitl-rig-4"]["runs"], 10)
        self.assertEqual(rows["hitl-rig-4"]["fail"], "late")
        self.assertEqual(rows["hitl-rig-2"]["fail"], "")
        one = pool_t3.day_rows("d", [_run("hitl-rig-4", 18, 30)])[0]
        self.assertEqual(one["fail"], "")
        # Old-gate runs (no windows) are skipped.
        self.assertEqual(pool_t3.day_rows("d", [{"phases": {"t3": {"quiet": {}}}}]), [])

    def test_merge_history(self) -> None:
        old = [{"day": "a", "rig": "r", "runs": 1}, {"day": "b", "rig": "r", "runs": 1}]
        new = [{"day": "b", "rig": "r", "runs": 2}]
        self.assertEqual(
            pool_t3.merge_history(old, new),
            [{"day": "a", "rig": "r", "runs": 1}, {"day": "b", "rig": "r", "runs": 2}],
        )


if __name__ == "__main__":
    unittest.main()
