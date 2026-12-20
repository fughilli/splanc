"""ctrl_soak's pure parts: the seeded walk (reproducible, bounded, >= 5 min) and the
taxonomy's classification of drop evidence."""

import unittest

import ctrl_soak_plan as plan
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

    def test_new_kinds_are_opt_in_and_member_ota_targets_a_member(self):
        default = plan.plan(5, LAMPS, ["p"], 8)
        kinds = {e.kind for x in default for e in x.events}
        self.assertFalse(kinds & {"share_effect", "ota_member"})
        both = plan.plan(5, LAMPS, ["p"], 8, allowed=set(plan.EVENT_KINDS))
        evs = [(x, e) for x in both for e in x.events]
        self.assertTrue(any(e.kind == "share_effect" for _, e in evs))
        om = [(x, e) for x, e in evs if e.kind == "ota_member"]
        self.assertTrue(om)
        for x, e in om:
            self.assertIn(e.target, x.members)


class MemberOtaTest(unittest.TestCase):
    def test_request_line_round_trip(self):
        import ctrl_soak_member_ota as mo

        ln = "[ctrl-soak] 13:01:02 " + mo.request_line(3, 1, "b", "192.168.2.14")
        self.assertEqual(
            mo.parse_request(ln), {"n": 3, "scenario": 1, "target": "b", "ip": "192.168.2.14"}
        )
        self.assertIsNone(mo.parse_request("[ctrl-soak] event slider_flick"))


class BigEffectTest(unittest.TestCase):
    def test_source_is_deterministic_and_varies(self):
        from ctrl_soak_journeys import big_effect_source

        self.assertEqual(big_effect_source(1), big_effect_source(1))
        self.assertNotEqual(big_effect_source(1), big_effect_source(2))
        # ~18 KB of source -> ~10.5 KB of bytecode (checked with the app's compiler).
        self.assertGreater(len(big_effect_source(0)), 16000)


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


if __name__ == "__main__":
    unittest.main()
