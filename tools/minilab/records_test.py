import contextlib
import io
import os
import sys
import tempfile
import unittest
from unittest import mock

import jump
import night
from records import Unreadable, records

T0 = 1798498700000000


def lines(extra="", seconds=120, shift=0.0, h="@H"):
    """Made-up lines of one board exactly as the recorder writes them (extra: a rig's own time in between)."""
    out = ["%d #port open" % T0]

    def add(t, s):
        out.append("%d %s%s" % (T0 + int(t * 1e6), extra, s))

    for i in range(seconds):
        up = 5000000 + i * 1000000
        add(i + 0.01, "%s %d 4 3250 34540 32188 24564 %d 0" % (h, up, 700 + i // 60))
        add(i + 0.02, "@F %d %d %d 3 361263 2172" % (up, up + 7, i))
        for peer, x4 in (("00aa", 5716), ("00bb", 5720 + (i >= 60) * shift / 0.05855)):
            add(
                i + 0.03,
                "@E %d %s %d 2727146633 -5064 159533 2421884904 -12898 158106 -4263 %d 0 41 41"
                % (up, peer, i, x4),
            )
        if i % 5 == 0:
            add(i + 0.04, "[mesh] info id=00cc phase=member ch=11 rule_ch=11")
            add(i + 0.05, "[mt] st synced now=%d off=2 peers=2 qerr=53" % up)
            add(i + 0.06, "@G %d 114040 108692 674" % up)
    return "\n".join(out) + "\n"


class Records(unittest.TestCase):
    def tool(self, main, text, *args):
        """-> exit code, output of a program on a folder with one log."""
        d = tempfile.mkdtemp()
        with open(os.path.join(d, "board1.log"), "w") as f:
            f.write(text)
        o = io.StringIO()
        with mock.patch.object(sys, "argv", ["x", d, *args]), contextlib.redirect_stdout(o):
            try:
                rc = main()
            except Unreadable as e:
                return 2, str(e)
        return rc, o.getvalue()

    def at(self):
        import time

        return time.strftime("%H:%M:%S", time.localtime(T0 / 1e6 + 60))

    def test_both_line_formats(self):
        for extra in ("", "1115254365618 "):
            rc, s = self.tool(night.main, lines(extra))
            self.assertEqual(rc, 0, s)
            self.assertIn("beats shown: 120", s)
            self.assertIn("exchanges: 240", s)
            self.assertIn("left out meanwhile: 1\n", s)
            self.assertIn("synced 100.00 %", s)
            self.assertIn("over 110 ms 24 ", s)
            rc, s = self.tool(
                jump.main,
                lines(extra, shift=1.0),
                "--at",
                self.at(),
                "--minutes",
                "1",
                "--names",
                "3=00cc,B=00bb,A=00aa",
            )
            self.assertEqual(rc, 0, s)
            self.assertIn("3>B  +1.41 / +2.40 m", s)
            self.assertIn("3>A  +1.17 / +1.17 m", s)
            self.assertIn("NOT RECORDED: board A, B", s)

    def test_a_restart_and_a_missing_kind_are_not_silent(self):
        a, b = lines(), lines().replace("%d" % (T0 // 10**9), "%d" % (T0 // 10**9 + 1))
        rc, s = self.tool(night.main, a + b)
        self.assertEqual(rc, 0, s)
        self.assertIn("restarts: 1;", s)
        rc, s = self.tool(
            night.main, "\n".join(x for x in a.split("\n") if " @F" not in x and " [m" not in x)
        )
        self.assertEqual(rc, 0, s)
        self.assertIn("beats shown: NONE RECORDED", s)
        self.assertIn("NOT RECORDED (the recorder ran with --quiet?)", s)

    def test_nothing_or_too_little_found_is_an_error(self):
        other = lines(h="H@")
        for text in (
            "",
            "hello\n",
            other,
            lines(extra="x "),
            lines(seconds=5),
            lines().replace(" @", " "),
        ):
            rc, s = self.tool(night.main, text)
            self.assertEqual(rc, 2, s)
            rc, s = self.tool(jump.main, text, "--at", self.at())
            self.assertEqual(rc, 2, s)
        rc, s = self.tool(jump.main, lines(), "--at", "03:00:00")  # a time that isn't in the log
        self.assertEqual(rc, 2, s)

    def test_names(self):
        d = tempfile.mkdtemp()
        with open(os.path.join(d, "a"), "w") as f:
            f.write(lines("77 "))
        self.assertEqual(
            {k for _, k, _ in records(f.name)}, {"#port", "@H", "@F", "@E", "@G", "[mesh]", "[mt]"}
        )


if __name__ == "__main__":
    unittest.main()
