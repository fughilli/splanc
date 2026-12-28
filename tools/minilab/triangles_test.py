import unittest

import triangles


def report(ab, ac, bc):
    two = [("a", "b", ab), ("a", "c", ac), ("b", "c", bc)]
    return [{"from": x, "to": y, "m": m} for p, q, m in two for x, y in ((p, q), (q, p))]


class Triangles(unittest.TestCase):
    def test_a_common_offset_alone_is_not_flagged(self):
        for off in (0.0, -0.4, -0.7, -1.0):
            # Also three in a row, where the rule holds with nothing to spare.
            for ab, ac, bc in ((1.98, 1.45, 1.6), (1.0, 2.0, 1.0)):
                got = triangles.broken(report(ab + off, ac + off, bc + off))
                self.assertEqual(got, [], (off, ab))

    def test_seen_on_the_boards(self):
        for sides, over in (((1.64, 0.35, -0.7), 1.99), ((4.3, 0.6, 0.3), 3.4)):
            got = triangles.broken(report(*sides))
            self.assertEqual(got, [{"lamps": ["a", "b", "c"], "over_m": over}])
        # Boards in a sound position.
        self.assertEqual(triangles.broken(report(1.58, 0.76, 0.76)), [])

    def test_calibrated_is_stricter_and_a_missing_side_is_no_triangle(self):
        self.assertEqual(triangles.broken(report(2.0, 0.8, 0.7)), [])
        self.assertEqual(len(triangles.broken(report(2.0, 0.8, 0.7), calibrated=True)), 1)
        self.assertEqual(triangles.broken(report(9.0, 1.0, 1.0)[:4]), [])


if __name__ == "__main__":
    unittest.main()
