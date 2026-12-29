import unittest

import numpy as np
import tape


def channels(rng, d, gains):
    """A direct path of d metres and a weaker one 3 m longer, both ways, every channel with a gain and a half turn."""
    out = {}
    for c in range(1, 12):
        f = 2.407 + 5e-3 * c + tape.SC
        h = np.exp(-2j * np.pi * f * d / tape.C) + 0.4 * np.exp(
            -2j * np.pi * f * (d + 3) / tape.C + 1j
        )
        out[c] = (tape.level((h * h * gains[c - 1] * rng.choice([-1, 1]))[None])[0], 20)
    return out


class Tape(unittest.TestCase):
    def test_reading_is_the_distance_whatever_the_gains(self):
        rng = np.random.default_rng(1)
        for d in (1.0, 2.5):
            for gains in (np.ones(11), rng.uniform(0.5, 2, 11)):
                f, s, _ = tape.join(channels(rng, d, gains), False)
                self.assertAlmostEqual(tape.first_path(f, tape.root(s)), d, delta=0.1)

    def test_change_ignores_a_fixed_phase_per_channel(self):
        rng = np.random.default_rng(2)
        off = np.exp(1j * rng.uniform(0, 6.28, 11))
        a, b = channels(rng, 1.0, off), channels(rng, 2.5, off)
        self.assertAlmostEqual(tape.change(a, b), 1.5, delta=0.1)

    def verdict(self, err):
        return tape.verdict(
            {
                (n, p): (err(n, p), 2.0 if tape.PLAN[n - 1][0] else 0.5)
                for n in range(1, 7)
                for p in range(3)
            },
            2.0,
        )[0]

    def test_rule(self):
        def tape_of(n):
            return 2.0 if tape.PLAN[n - 1][0] else 0.5

        self.assertEqual(self.verdict(lambda n, p: tape_of(n) + 0.7), "WORKS")
        self.assertNotEqual(self.verdict(lambda n, p: 1.0), "WORKS")
        self.assertEqual(self.verdict(lambda n, p: None), "DOESN'T WORK")
        self.assertEqual(
            self.verdict(lambda n, p: tape_of(n) + (3 * n * (p + 1) % 7)), "DOESN'T WORK"
        )
        # One pair useless: 12 hits, two pairs with 6 of 6.
        self.assertEqual(self.verdict(lambda n, p: tape_of(n) + (0.0 if p else 5.0 + n)), "WORKS")


if __name__ == "__main__":
    unittest.main()
