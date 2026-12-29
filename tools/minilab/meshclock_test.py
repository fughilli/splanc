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

    def page(self, q, extra=""):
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
                self.assertEqual(meshclock.logs(d, "00:00", "24:00"), 0)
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

    def test_a_show_time_is_reported(self):
        self.assertIn("none seen", self.page([60] * 20))
        x = "%d [mt] epoch heard gen=3 origin=00aa mesh=1\n" % T0
        self.assertIn("1 lines", self.page([60] * 20, x))

    def test_a_log_without_clock_lines_is_no_result(self):
        with self.assertRaises(Unreadable):
            self.page([60] * 3)


if __name__ == "__main__":
    unittest.main()
