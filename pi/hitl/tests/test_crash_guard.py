"""hitl_crash_guard.py on a fake lamp: a taken Bluetooth adapter is waited for and named, and
the lamp's own way back is what counts when the order never got out (#2616)."""

from __future__ import annotations

import base64
import contextlib
import io
import re
import unittest
from unittest import mock

import hitl_crash_guard as cg
import ota_core as oc

BOOT = "[boot] reset_reason=SW (3)"
RETURNS = "[loader] nothing going on: returning to the app (reason=crash_loop)"
BUSY = "RigBusy: rig BLE adapter lock busy for 20s"


class Lamp:
    """Clock, console and exchange in one. The adapter is taken `busy` seconds from the
    `after`-th exchange on; the loader returns by itself `idle` s after the last hello."""

    def __init__(self, busy=0.0, after=1, idle=300.0, deaf=False):
        self.t = 1000.0
        self.busy, self.after, self.deaf, self.idle = busy, after, deaf, idle
        self.free_at = 0.0
        self.n = 0
        self.sent = []
        self.events = []  # (time, line)
        self.returns_at = self.t + idle

    def monotonic(self):
        return self.t

    def sleep(self, s):
        self.t += s
        if self.returns_at is not None and self.t >= self.returns_at:
            self.boot(RETURNS)

    def boot(self, *lines):
        self.returns_at = None
        self.events += [(self.t, x) for x in (*lines, BOOT)]

    def since(self, t0):
        return [x for t, x in self.events if t >= t0]

    def exchange(self, frame, lock_wait=20):
        if self.n == self.after:
            self.free_at = self.t + self.busy
        self.n += 1
        wait = max(0.0, self.free_at - self.t)
        self.sleep(min(wait, lock_wait))
        if wait > lock_wait:
            return {"ok": False, "error": BUSY}
        self.sleep(5)
        self.sent.append(frame)
        if self.deaf and len(self.sent) > 1:
            return {"ok": False, "error": "BLE transport failed: gone"}
        if len(self.sent) == 1:
            self.returns_at = self.t + self.idle
        else:
            self.boot()
        return {"ok": True, "replies_b64": [base64.b64encode(b"x").decode()]}


class CrashGuardTest(unittest.TestCase):
    def loader(self, lamp):
        g = cg.Guard.__new__(cg.Guard)
        g.con, g.fails, g.exchange = lamp, [], lamp.exchange
        out = io.StringIO()
        with (
            mock.patch.object(cg, "time", lamp),
            mock.patch.object(oc, "server", lambda _b: ("welcome", None)),
            mock.patch.object(oc, "in_loader", lambda _w: True),
            contextlib.redirect_stdout(out),
        ):
            ok = g.loader_over_ble("a")
        return ok, g.fails, out.getvalue()

    def test_free_adapter(self):
        ok, fails, log = self.loader(Lamp())
        self.assertEqual((ok, fails), (True, []))
        self.assertIn("NOT CHECKED here: the loader's own return", log)

    def test_taken_for_two_minutes_is_waited_for(self):
        lamp = Lamp(busy=130)  # the failure of 2026-12-31: three tries of 20 s each
        ok, fails, _log = self.loader(lamp)
        self.assertEqual((ok, fails, len(lamp.sent)), (True, [], 2))

    def test_never_free_names_the_adapter_and_checks_the_own_return(self):
        lamp = Lamp(busy=10_000)
        ok, fails, log = self.loader(lamp)
        self.assertFalse(ok)
        self.assertEqual(len(fails), 1)
        self.assertIn("never sent: the rig's Bluetooth adapter was taken", fails[0])
        self.assertIn(BUSY, log)
        self.assertRegex(log, r"ok   a: back in the app by itself")

    def test_lamp_that_never_returns_fails_twice(self):
        ok, fails, _log = self.loader(Lamp(busy=10_000, idle=100_000))
        self.assertFalse(ok)
        self.assertTrue(any("by itself" in f for f in fails), fails)

    def test_order_lost_is_not_blamed_on_the_adapter(self):
        lamp = Lamp(deaf=True)
        ok, fails, log = self.loader(lamp)
        self.assertFalse(ok)
        self.assertEqual(len(lamp.sent), 4)  # the hello, three orders
        self.assertNotIn("adapter was taken", fails[0])
        self.assertEqual(len(re.findall("BLE transport failed: gone", log)), 3)


if __name__ == "__main__":
    unittest.main()
