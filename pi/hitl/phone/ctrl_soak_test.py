"""ctrl_soak's pure parts: the seeded walk (reproducible, bounded, >= 5 min) and the
taxonomy's classification of drop evidence."""

import unittest

import ctrl_soak as soak
import ctrl_soak_plan as plan
import ctrl_soak_runner as runner
import ctrl_soak_taxonomy as tax

LAMPS = plan.parse_lamps("a=c6-blue,b=c6-red,c=c6-green,d=p4-0:p4c6,e=p4-1:p4")


class PlanTest(unittest.TestCase):
    def test_same_seed_same_plan(self):
        a = plan.to_json(plan.plan(11, LAMPS, ["android-qr"], 8))
        b = plan.to_json(plan.plan(11, LAMPS, ["android-qr"], 8))
        self.assertEqual(a, b)
        self.assertNotEqual(a, plan.to_json(plan.plan(12, LAMPS, ["android-qr"], 8)))

    def test_round_trip(self):
        s = plan.plan(3, LAMPS, ["android-qr"], 4)
        self.assertEqual(plan.to_json(plan.from_json(plan.to_json(s))), plan.to_json(s))

    def test_five_minute_floor(self):
        with self.assertRaises(ValueError):
            plan.plan(1, LAMPS, ["p"], 1, duration_s=120)

    def test_topologies_cover_every_size_and_gateway(self):
        s = plan.plan(5, LAMPS, ["p"], 25)
        self.assertEqual({x.size for x in s}, {1, 2, 3, 4, 5})
        self.assertEqual({x.gateway for x in s}, {"a", "b", "c", "d", "e"})
        kinds = {x.kinds({lamp.label: lamp for lamp in LAMPS}) for x in s}
        self.assertTrue({"c6", "p4c6", "p4"} <= kinds | {"c6"})
        self.assertTrue(any(k.startswith("mixed") for k in kinds))

    def test_walk_respects_state(self):
        for seed in range(40):
            for sc in plan.plan(seed, LAMPS, ["p"], 5):
                in_mesh, removed, dark = set(sc.members), set(), {}
                last = -1.0
                for e in sc.events:
                    self.assertGreaterEqual(e.t, last)
                    self.assertLess(e.t, sc.duration_s)
                    last = e.t
                    if e.kind in ("member_reset", "member_power_cut", "member_remove"):
                        self.assertIn(e.target, in_mesh)
                    if e.kind == "member_remove":
                        in_mesh.discard(e.target)
                        removed.add(e.target)
                    if e.kind == "member_add":
                        self.assertIn(e.target, removed)
                        removed.discard(e.target)
                        in_mesh.add(e.target)
                    if e.kind in plan.GATEWAY_TAKING:
                        self.assertEqual(e.target, sc.gateway)
                    if e.kind in ("member_power_cut", "gateway_power_cut"):
                        self.assertFalse(any(v > e.t for v in dark.values()), (seed, sc.index, e))
                        dark[e.target] = e.t + e.hold_s + 25.0
                if not sc.members:
                    self.assertFalse([e for e in sc.events if e.kind in plan.NEEDS_MEMBER])

    def test_events_filter(self):
        s = plan.plan(2, LAMPS, ["p"], 3, allowed={"slider_flick", "background"})
        self.assertTrue(all(e.kind in ("slider_flick", "background") for x in s for e in x.events))

    def test_ota_is_opt_in(self):
        default = plan.plan(5, LAMPS, ["p"], 8)
        self.assertFalse(any(e.kind == "ota_gateway" for x in default for e in x.events))
        ota = plan.plan(
            5, LAMPS, ["p"], 8, allowed=(set(plan.EVENT_KINDS) - plan.OPT_IN) | {"ota_gateway"}
        )
        evs = [(x, i) for x in ota for i, e in enumerate(x.events) if e.kind == "ota_gateway"]
        self.assertTrue(evs)
        for x, i in evs:  # nothing else until the update is through
            if i + 1 < len(x.events):
                self.assertGreaterEqual(x.events[i + 1].t - x.events[i].t, plan.OTA_BUSY_S)


def inc(kind="drop", gw="a", serial=None, app=None, logcat=None, cause_event=""):
    return {
        "kind": kind,
        "gateway": gw,
        "cause_event": cause_event,
        "t_into": 12.0,
        "evidence": {
            "serial": serial or {},
            "app": [(0.0, s) for s in (app or [])],
            "logcat": [(0.0, s) for s in (logcat or [])],
        },
    }


class TaxonomyTest(unittest.TestCase):
    def test_gateway_panic_beats_reboot(self):
        c = tax.classify(
            inc(
                serial={
                    "a": [(0, "Guru Meditation Error: Core 0 panic'ed"), (1, "rst:0xc (SW_CPU)")]
                }
            )
        )
        self.assertEqual(c[:2], ("gateway_crash", "panic"))

    def test_member_reboot_is_not_gateway_crash(self):
        c = tax.classify(inc(serial={"b": [(0, "SPI_FAST_FLASH_BOOT")]}))
        self.assertEqual(c[0], "unattributed")

    def test_harness_reset_is_expected(self):
        c = tax.classify(
            inc(
                kind="no_recovery",
                serial={"a": [(0, "SPI_FAST_FLASH_BOOT")]},
                cause_event="gateway_reset",
            )
        )
        self.assertEqual(c[:2], ("expected_disconnect", "gateway_reset"))

    def test_phone_wifi(self):
        c = tax.classify(
            inc(logcat=["12-20 WifiClientModeImpl: CTRL-EVENT-DISCONNECTED bssid=..."])
        )
        self.assertEqual(c[0], "phone_network")

    def test_mesh_busy_refusal_is_c1(self):
        x = inc(serial={"a": [(-0.2, "[mesh] gw send op=1239 refused err=4")]})
        x["pill"] = "error error"
        self.assertEqual(
            tax.classify(x)[:2], ("gateway_refused_mesh_send", "BUSY=4 -> app 'error' state")
        )

    def test_status_line_is_not_a_heap_failure(self):
        status = "[player-netstack] map=0 leds heap=42336 max=28148 min=33720 rx16_low=0"
        c = tax.classify(
            inc(serial={"a": [(-1.0, status), (0.3, "[wss] closing: peer ws close (0) session 1")]})
        )
        self.assertEqual(c[0], "phone_closed_socket")
        c = tax.classify(inc(serial={"a": [(0, "allocation failed: 4096 B")]}))
        self.assertEqual(c[0], "gateway_heap")

    def test_rules_respect_their_window(self):
        # A TLS line 20 s after the drop is the reconnect, not the cause.
        x = inc(serial={"a": [(20.0, "[wss] handshake error -0x7780")]})
        self.assertEqual(tax.classify(x)[0], "unattributed")

    def test_summary_ranks_by_severity(self):
        res = {
            "seed": 1,
            "scenarios": [
                {
                    "index": 0,
                    "hammered_s": 300,
                    "rtt_ms": [10, 20, 30],
                    "incidents": [
                        inc(kind="stall"),
                        inc(
                            kind="no_recovery",
                            serial={"a": [(0, "task_wdt: Task watchdog got triggered")]},
                        ),
                    ],
                }
            ],
        }
        s = tax.summarize([res])
        self.assertEqual(s["rows"][0]["kind"], "no_recovery")
        self.assertEqual(s["rows"][0]["cause"], "gateway_crash")
        self.assertEqual(s["failures"], 2)
        self.assertIn("| 1 | no_recovery | gateway_crash | watchdog |", tax.render(s))


class OrderedResetTest(unittest.TestCase):
    """From seed 1001 (2026-12-20): the app noticed a gateway reset 15.7 s later."""

    RESET = [(-15.7, "[soak] ACTION reset"), (-15.5, "rst:0x15 boot:0x8 (SPI_FAST_FLASH_BOOT)")]
    UP = [(2.3, "*** WS UPGRADED")]

    def kind(self, lines, **kw):
        x = inc(serial={"a": lines})
        x.update({"auto_recovered": True, **kw})
        res = tax.summarize([{"scenarios": [{"index": 0, "incidents": [x]}]}])
        return res["rows"][0]["kind"], res["rows"][0]["cause"], res["failures"]

    def test_expected_until_the_lamp_answers(self):
        self.assertEqual(self.kind(self.RESET + self.UP)[::2], ("expected", 0))
        late = [(t - 60, s) for t, s in self.RESET]
        self.assertEqual(self.kind(late + self.UP)[::2], ("expected", 0))

    def test_power_cut(self):
        cut = [(-20.0, "[soak] ACTION hard_off 2.2s")] + self.RESET
        self.assertEqual(tax.down_since(cut, 0.0), (-20.0, "gateway_power_cut"))

    def test_a_drop_after_it_answered_counts(self):
        lines = self.RESET + [(-3.0, "*** WS UPGRADED")]
        self.assertEqual(self.kind(lines), ("drop", "unattributed", 1))

    def test_a_crash_after_the_reset_counts(self):
        again = self.RESET + [(-8.0, "rst:0xc boot:0x8 (SPI_FAST_FLASH_BOOT)")]
        self.assertEqual(self.kind(again), ("drop", "gateway_crash", 1))
        panic = self.RESET + [(-8.0, "Guru Meditation Error: Core 0 panic'ed")]
        self.assertEqual(self.kind(panic), ("drop", "gateway_crash", 1))

    def test_no_recovery_counts(self):
        self.assertEqual(self.kind(self.RESET, auto_recovered=False)[::2], ("drop", 1))

    def test_a_reset_after_the_drop_is_no_excuse(self):
        self.assertEqual(self.kind([(t + 17, s) for t, s in self.RESET])[::2], ("drop", 1))


class SettleTest(unittest.TestCase):
    def test_a_late_cause_keeps_its_recovery_time(self):
        """The power cut that ended as its scenario did: judged after RECOVER_S, not at once."""
        cut = {"kind": "expected"}
        self.assertEqual(runner.recovery_left_s(cut, 100.0, 101.0), runner.RECOVER_S - 1.0)
        self.assertEqual(runner.recovery_left_s(cut, 100.0, 100.0 + runner.RECOVER_S), 0.0)

    def test_nothing_to_wait_for(self):
        self.assertEqual(runner.recovery_left_s(None, 100.0, 100.0), 0.0)
        self.assertEqual(runner.recovery_left_s({"kind": "drop"}, 100.0, 100.0), 0.0)
        self.assertEqual(runner.recovery_left_s({"kind": "expected"}, None, 100.0), 0.0)


class GangTest(unittest.TestCase):
    def units(self, components):
        lamps = [x.unit for x in plan.parse_lamps(soak.DEFAULT_LAMPS)]
        return soak.gang_units(soak.DEFAULT_PHONE_UNIT, lamps, [], components)

    def test_defaults_are_three_reservations(self):
        """hitl-rig-mac-2 admits 3 at once: the phone unit already holds one lamp."""
        units, phone_c6 = self.units(soak.catalog_components(soak.DEFAULT_SERVER))
        self.assertEqual(units, ["android-qr", "c6-red", "c6-green"])
        self.assertEqual(phone_c6, "c6-blue")

    def test_unknown_phone_unit_is_an_error(self):
        with self.assertRaises(SystemExit):
            self.units({})

    def test_lamps_are_different_boards(self):
        soak.check_boards({"a": "01", "b": "02", "c": "03"})
        for macs in ({"a": "01", "b": "01"}, {"a": "01", "b": ""}):
            with self.assertRaises(SystemExit):
                soak.check_boards(macs)

    def test_budget_ends_before_the_hold_limit(self):
        self.assertEqual(soak.soak_budget_s(6, 300, 0, 100), 6 * 1200 + 1800)
        self.assertEqual(soak.soak_budget_s(6, 300, 3600, 120), 3600 - 120 - soak.WRAP_UP_S)
        with self.assertRaises(SystemExit):
            soak.soak_budget_s(6, 300, 3600, 3200)


if __name__ == "__main__":
    unittest.main()
