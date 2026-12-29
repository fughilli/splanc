import contextlib
import io
import os
import struct
import sys
import tempfile
import unittest
from unittest import mock

import numpy as np
import tape
from records import Unreadable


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

    def step(self, seed, metres=0.0, degrees=0.0, at=600):
        """An 8-minute step: flight times and phase directions, both with a level per channel, changing at a visit."""
        rng = np.random.default_rng(seed)
        v = np.sort(rng.choice(1200, 400, replace=False))
        c = rng.integers(2, 12, 400)
        far = 1.5 + 0.1 * c + rng.normal(0, 0.6, 400) + metres * (v >= at)
        far[rng.choice(400, 12)] += 15
        turn = np.radians(40.0 * c + rng.normal(0, 12, 400) + degrees * (v >= at))
        use = [
            (int(k), np.full(52, np.exp(1j * t)), 1.0 + 0j, int(n)) for k, t, n in zip(c, turn, v)
        ]
        return tape.pieces(np.c_[v, c, far], use, -1)

    def test_a_steady_step_has_no_jump(self):
        for seed in range(20):
            self.assertEqual(self.step(seed), [], seed)

    def test_a_jump_is_found_where_it_is(self):
        # Seen in the first night: +5.6 m, +1.0 m, -1.3 m; and one the time of flight doesn't show.
        for metres, degrees in ((5.6, 0), (1.0, 0), (-1.3, 0), (0, 60), (1.0, 60)):
            for at in (200, 600, 1050):
                p = self.step(3, metres, degrees, at)
                self.assertEqual(len(p), 2, (metres, degrees, at))
                self.assertAlmostEqual(p[0]["to_s"], at * tape.VISIT_S, delta=30)
                self.assertAlmostEqual(p[1]["flight"] - p[0]["flight"], metres, delta=0.35)

    def test_only_a_reading_shown_steady_counts(self):
        def judge(*r):
            return tape.jumped({"pieces": [{"reading": x} for x in r]})

        self.assertFalse(judge())
        self.assertFalse(judge(1.0, 1.2))
        self.assertTrue(judge(1.0, 6.6))
        self.assertTrue(judge(1.0, None))

    def test_a_walk_it_cannot_read_is_an_error(self):
        lx = b"LX\x01\0" + struct.pack("<HHBBhIiIiII", 7, 1, 1, 0, 0, 1, 0, 2, 0, 3, 4)
        for data in (b"", b"LQ" + bytes(60), lx):
            d = tempfile.mkdtemp()
            w = os.path.join(d, "tape-1-hop")
            os.mkdir(w)
            for i in (1, 2, 3):
                with open(os.path.join(w, "csi-lamp%d.bin" % i), "wb") as f:
                    f.write(len(data).to_bytes(2, "little") + data if data else b"")
            with mock.patch.object(sys, "argv", ["x", d]), contextlib.redirect_stdout(
                io.StringIO()
            ):
                self.assertRaises(Unreadable, tape.main)  # lamp1.json is missing
                for i in (1, 2, 3):
                    open(os.path.join(w, "lamp%d.json" % i), "w").close()
                self.assertRaises(Unreadable, tape.main)  # nothing in the datagrams
                self.assertRaises(Unreadable, tape.trial, w, {})

    def walk(self, silent=None):
        """A short walk of three boards; silent: (board, peer) whose exchanges stop early."""
        d, ids = tempfile.mkdtemp(), (0x11, 0x22, 0x33)
        for i, me in enumerate(ids):
            out = b""
            for v in range(60):
                frames = b""
                for peer in (x for x in ids if x != me):
                    head = bytearray(48)
                    struct.pack_into("<H", head, 0, 128)
                    head[2:4] = peer.to_bytes(2, "big")
                    struct.pack_into("<H", head, 4, (v + 1) << 4)
                    frames += bytes(head) + bytes(range(1, 129))
                lc = b"LC" + struct.pack("<HHHBB", v, 0, len(frames), v % 11 + 1, 0) + frames
                peers = [x for x in ids if x != me and ((me, x) != silent or v < 5)]
                lx = b"LX" + bytes([len(peers), 0])
                for p in peers:
                    t = v * 400000 + ids.index(me) * 1000
                    lx += struct.pack("<HHBBhIiIiII", p, v + 1, v % 11 + 1, 0, 0, t, 0, t, 0, 3, 4)
                for g in (lc, lx):
                    out += len(g).to_bytes(2, "little") + g
            with open(os.path.join(d, "csi-lamp%d.bin" % (i + 1)), "wb") as f:
                f.write(out)
            with open(os.path.join(d, "lamp%d.json" % (i + 1)), "w") as f:
                f.write('{"exchanges": [[1, 1, "0022", 5696]]}')
        return d

    def test_trial(self):
        for silent, rc, word in ((None, 0, "TRIAL GOOD"), ((0x11, 0x22), 2, "3-A")):
            o = io.StringIO()
            with contextlib.redirect_stdout(o):
                self.assertEqual(tape.trial(self.walk(silent), {}), rc, o.getvalue())
            self.assertIn(word, o.getvalue())


if __name__ == "__main__":
    unittest.main()
