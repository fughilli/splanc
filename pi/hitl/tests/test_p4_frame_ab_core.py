"""p4_frame_ab_core: frame statistics from PerfReports and the A/B verdict."""

import unittest

from p4_frame_ab_core import Frames, compare, frames, per_image


def report(cycles, overruns=0):
    return {"ticks": [{"frameCycles": c} for c in cycles], "overruns": overruns}


class FrameAbTest(unittest.TestCase):
    def test_frames_median_and_p95(self):
        f = frames(report(list(range(1, 101))))
        self.assertEqual((f.median, f.p95, f.n), (50.5, 95.0, 100))
        self.assertIsNone(frames({"ticks": []}))

    def test_rounds_take_the_median(self):
        r = [
            {"x": Frames(100, 110, 10, 0)},
            {"x": Frames(104, 120, 10, 1)},
            {"x": Frames(300, 400, 10, 0)},
        ]
        self.assertEqual(per_image(r)["x"].median, 104)  # one disturbed round doesn't move it
        self.assertEqual(per_image(r)["x"].overruns, 1)

    def test_one_effect_over_its_margin_fails(self):
        a = {"x": Frames(100, 1, 1, 0), "y": Frames(100, 1, 1, 0)}
        b = {"x": Frames(106, 1, 1, 0), "y": Frames(94, 1, 1, 0)}
        v = compare(a, b)
        self.assertTrue(any(w.startswith("x:") for w in v.why))
        self.assertFalse(any("geometric" in w for w in v.why))  # 1.06 * 0.94 is about 1

    def test_broad_drift_fails_with_no_single_offender(self):
        a = {k: Frames(100, 1, 1, 0) for k in "abcd"}
        b = {k: Frames(103, 1, 1, 0) for k in "abcd"}
        v = compare(a, b)
        self.assertEqual(len(v.why), 1)
        self.assertIn("geometric", v.why[0])

    def test_equal_images_pass(self):
        a = {k: Frames(100, 1, 1, 0) for k in "abc"}
        self.assertEqual(compare(a, dict(a)).why, [])


if __name__ == "__main__":
    unittest.main()
