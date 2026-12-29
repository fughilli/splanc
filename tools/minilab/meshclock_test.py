import contextlib
import io
import os
import struct
import tempfile
import unittest

import meshclock
from records import Unreadable

T0 = 1798498700000000


def record(qerr=60, src=2, agree=2, sync=2, epoch=0, flags=1):
    b = bytearray(120)
    b[0], b[1], b[24], b[25], b[61] = flags, sync, src, agree, epoch
    struct.pack_into("<I", b, 16, qerr)
    return bytes(b)


class Clock(unittest.TestCase):
    def test_every_way_to_be_unusable_is_named(self):
        def why(**kw):
            return meshclock.fault(meshclock.telemetry(record(**kw)), 2)

        self.assertEqual(why(), "")
        self.assertEqual(why(qerr=199), "")
        self.assertIn("qerr", why(qerr=200))
        self.assertIn("1 of 2", why(agree=1))
        # A board without anyone to compare with reports a small number.
        self.assertIn("0 of 2", why(qerr=40, src=0, agree=0))
        self.assertIn("show time", why(epoch=1))
        self.assertIn("not in step", why(sync=3))
        self.assertIn("not in step", why(flags=0))
        with self.assertRaises(ValueError):
            meshclock.telemetry(b"\1" * 20)

    def page(self, q, extra="", lines=False):
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "board1.log"), "w") as f:
                for i, x in enumerate(q):
                    f.write(
                        "%d [mt] st synced now=%d err=40 peers=2 qerr=%d spread=0 src=2/2\n"
                        % (T0 + i * 10**7, i * 10**7, x)
                    )
                f.write(extra)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(meshclock.logs(d, "00:00", "24:00", lines), 0)
            return out.getvalue()

    def test_one_long_stretch_is_told_from_scattered_readings(self):
        long, spread = [60] * 200, [60] * 200
        long[50:60] = [1200] * 10
        for i in range(0, 200, 20):
            spread[i] = 1200
        self.assertIn("1000 or more: 10 readings (5.000 %) in 1 stretches", self.page(long))
        self.assertIn("for 90 s (10)", self.page(long))
        self.assertIn("1000 or more: 10 readings (5.000 %) in 10 stretches", self.page(spread))
        self.assertIn(
            "err under 100): 10 readings in 1 stretches; longest 90 s (10 readings)",
            self.page(long),
        )
        self.assertIn(
            "err under 100): 10 readings in 10 stretches; longest 0 s (1 readings)",
            self.page(spread),
        )

    def test_a_spike_is_shown_with_what_decides_its_cause(self):
        t = T0 + 5 * 10**7
        x = "%d [mt] st synced now=1 err=40 qoff=12 qerr=1070 spread=9 src=2/2\n" % t
        x += "%d [mt] peer id=00aa lat=-1003\n%d [wifi] joined SECRETNAME\n" % (
            t - 10**6,
            t - 2 * 10**6,
        )
        x += "%d [mt] st synced now=1 err=40 qoff=0 qerr=4294967295 spread=0 src=0/1\n" % t
        page = self.page([60] * 20, x, lines=True)
        self.assertIn("qoff=12 qerr=1070 err=40 spread=9 src=2/2 lat=-1003 | -2 s [wifi]", page)
        self.assertNotIn("SECRETNAME", page)
        self.assertIn("unknown (nothing compared yet): 1 readings", page)
        self.assertIn("highest 1070", page)

    def test_link_delays_over_the_limit_are_counted_with_and_without_a_spike(self):
        x = ""
        for i, (a, b) in enumerate([(-960, -960), (-1003, -1001), (-1002, -999), (-1001, -1004)]):
            t = T0 + i * 10**7
            x += "%d [mt] peer id=00aa lat=%d\n%d [mt] peer id=00bb lat=%d\n" % (t, a, t + 9, b)
        page = self.page([60, 1070] + [60] * 10, x)
        self.assertIn("all over 1000: 1 rounds with a qerr of 1000 or more, 1 without", page)
        self.assertIn("some over 1000: 0 rounds with a qerr of 1000 or more, 1 without", page)
        self.assertIn("none over 1000: 0 rounds with a qerr of 1000 or more, 1 without", page)

    def test_a_neighbour_that_went_silent_is_not_counted(self):
        x = ""
        for i in range(3):
            for n in ("00aa", "00bb"):
                x += "%d [mt] peer id=%s st=synced age_ms=%d lat=-1010\n" % (
                    T0 + i * 10**7,
                    n,
                    i * 10**7,
                )
        page = self.page([60] * 12, x)
        self.assertIn("all over 1000: 0 rounds with a qerr of 1000 or more, 1 without", page)
        self.assertIn("neighbour lines left out (not heard for over 5 s): 4", page)
        # What a board says of itself when nobody is left: never good for the test.
        alone = meshclock.telemetry(record(qerr=0, src=0, agree=0))
        self.assertIn("0 of 2", meshclock.fault(alone, 2))

    def test_short_spikes_cost_their_time_and_many_cost_the_test(self):
        def run(bad, n=301, epoch=False):
            return meshclock.verdict([(1000.0 + 2 * i, i not in bad) for i in range(n)], epoch)

        self.assertIn("left out 0 of 600 s", run([]))
        self.assertEqual(
            meshclock.left_out([(0.0, True), (20.0, False), (40.0, True), (60.0, True)]),
            [(0.0, 45.0)],
        )
        self.assertIn("left out 14 of 600 s", run([100]))
        self.assertIn("left out 16 of 600 s", run([100, 101]))
        self.assertIn("TEST COUNTS", run([100, 200]))
        self.assertIn("more than 20 %", run(range(0, 300, 10)))
        self.assertIn("less than 480 s", run([], n=100))
        self.assertIn("show time", run([], epoch=True))
        self.assertIn("DOESN'T COUNT", meshclock.verdict([], False))

    def test_a_show_time_is_reported(self):
        self.assertIn("none seen", self.page([60] * 20))
        x = "%d [mt] epoch heard gen=3 origin=00aa mesh=1\n" % T0
        self.assertIn("1 lines", self.page([60] * 20, x))

    def test_a_log_without_clock_lines_is_no_result(self):
        with self.assertRaises(Unreadable):
            self.page([60] * 3)


if __name__ == "__main__":
    unittest.main()
