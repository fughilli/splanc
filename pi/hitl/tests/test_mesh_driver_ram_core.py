"""mesh_driver_ram_core: the #2225 gate's verdict from serial lines (real ones from rig 4)."""

from __future__ import annotations

import unittest

import mesh_driver_ram_core as core

# #2180's head before the fix (driver in the main heap), rig-4 c6-86ff9c, 580+580, mesh on.
BAD = [
    "90220 [heap] alloc FAILED: 292 B caps=0x80c in heap_caps_malloc  (free=10072 max=7668)",
    "90225 [heap] alloc FAILED: 132 B caps=0x80c in heap_caps_malloc  (free=10108 max=7668)",
    "90300 [ft] r30:29018/33330/34294 w29:30641/33396/34651 dt100 fps=10 sl=25-30",
]
ON = "298375 [mesh] ok on block=53236 (kept) counter_mark=917504 create_stack_used=10329/14336 ch=1"
GOOD = ["295600 [ft] r30:29018/33330/34294 w29:30641/33396/34651 dt100 fps=10 sl=25-30"]
# The periodic report, and the line the lamp adds while driver memory is in the main heap
# (rig-4, #2180's fixed head, the padded replacement loaded).
STACK = "46700 [stack] free loopTask=2876 render=2344 xmit=816 logdrain=1140 esp_timer=1596"
DRVMAIN = "46700 [drv] main heap: 2752 B held (1 allocations went there; low-power RAM had no room)"
CLEAN = ["51732 [stack] free loopTask=2876 render=2344 xmit=816 logdrain=1140 esp_timer=1596"]


def run(cycles, replace=None, **kw):
    r = {
        "want_cycles": len(cycles),
        "cycles": cycles,
        "replace": replace if replace is not None else {"big": {"ok": True, "running_after": True}},
        "alloc_failed": [],
        "placement": core.driver_placement([], [], CLEAN),
    }
    r.update(kw)
    return r


class Verdict(unittest.TestCase):
    def test_pass(self):
        c = [core.cycle_row(i, GOOD, ON, {"ok": True}) for i in (1, 2, 3)]
        self.assertEqual(core.verdict(run(c)), "PASS")
        self.assertIn("verdict=PASS", core.summary(run(c)))

    def test_ble_controller_starved(self):
        c = [core.cycle_row(1, BAD, ON, {"ok": True})]
        self.assertEqual(c[0]["fails_n"], 2)
        r = run(c, alloc_failed=core.alloc_failures(BAD))
        self.assertEqual(core.verdict(r), "FAIL")
        self.assertIn("2 failed allocations", core.problems(r)[0])

    def test_replacement_refused(self):
        c = [core.cycle_row(1, GOOD, ON, None)]
        r = run(
            c,
            replace={"big": {"ok": False, "error": "no_memory: not enough heap for the driver VM"}},
        )
        self.assertEqual(
            core.problems(r), ["driver big refused: no_memory: not enough heap for the driver VM"]
        )

    def test_restart_while_drivers_are_replaced(self):
        c = [core.cycle_row(1, GOOD, ON, {"ok": True})]
        r = run(
            c, restarts=core.restarts(GOOD + ["rst:0xc (SW_CPU),boot:0x6c (SPI_FAST_FLASH_BOOT)"])
        )
        self.assertEqual(core.verdict(r), "FAIL")
        self.assertIn("restarted outside the mesh cycles", core.problems(r)[0])

    def test_main_heap_line_while_the_padded_driver_is_loaded_passes(self):
        c = [core.cycle_row(1, GOOD, ON, {"ok": True, "s": 16.0})]
        r = run(c, placement=core.driver_placement([], [STACK, DRVMAIN], CLEAN))
        self.assertEqual(core.problems(r), [])
        self.assertIn("drv_main=no drv_main_padded=yes", core.summary(r))

    def test_main_heap_line_after_the_original_is_back_fails_before_any_mesh_off(self):
        # The first report after the original's confirmed return, before the first MESH OFF.
        r = run(
            [core.cycle_row(1, GOOD, ON, None)],
            placement=core.driver_placement([], [], [STACK, DRVMAIN]),
        )
        p = core.problems(r)
        self.assertTrue(any("after the original came back" in x for x in p), p)

    def test_main_heap_line_during_a_cycle_fails(self):
        after = CLEAN + ["60000 [mesh] ok off", STACK.replace("46700", "64000"), DRVMAIN]
        r = run([core.cycle_row(1, GOOD, ON, None)], placement=core.driver_placement([], [], after))
        self.assertEqual(core.verdict(r), "FAIL")

    def test_main_heap_line_before_the_replacements_fails(self):
        r = run(
            [core.cycle_row(1, GOOD, ON, None)],
            placement=core.driver_placement([STACK, DRVMAIN], [], CLEAN),
        )
        self.assertTrue(any("before the replacements" in x for x in core.problems(r)))

    def test_no_report_after_the_original_is_back_fails(self):
        r = run([core.cycle_row(1, GOOD, ON, None)], placement=core.driver_placement([], [], GOOD))
        self.assertTrue(any("unconfirmed" in x for x in core.problems(r)))

    def test_slow_bluetooth_request_fails_but_the_adapter_wait_is_not_counted(self):
        slow = core.cycle_row(1, GOOD, ON, {"ok": True, "s": 55.8, "lock_s": 2.0})
        p = core.problems(run([slow]))
        self.assertTrue(any("took 53.8 s" in x for x in p), p)
        queued = core.cycle_row(1, GOOD, ON, {"ok": True, "s": 55.8, "lock_s": 38.0})
        self.assertEqual(core.problems(run([queued])), [])

    def test_mesh_on_failed_and_no_frames(self):
        c = [
            core.cycle_row(
                1, [], "[mesh] fail on no 54260-byte block", {"ok": False, "error": "no reply"}
            )
        ]
        p = core.problems(run(c))
        self.assertTrue(any("MESH ON failed" in x for x in p))
        self.assertTrue(any("Bluetooth request" in x for x in p))
        self.assertTrue(any("no frames" in x for x in p))

    def test_short_run(self):
        c = [core.cycle_row(1, GOOD, ON, None)]
        r = run(c)
        r["want_cycles"] = 3
        self.assertIn("1 of 3 mesh cycles ran", core.problems(r))

    def test_reset(self):
        c = [core.cycle_row(1, GOOD + ["ESP-ROM:esp32c6 rst:0xc (SW_CPU)"], ON, None)]
        self.assertTrue(c[0]["reset"])


if __name__ == "__main__":
    unittest.main()
