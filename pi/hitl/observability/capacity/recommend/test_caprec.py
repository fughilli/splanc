#!/usr/bin/env python3
"""Unit tests for the capacity recommender. The replay tests need the hitl-reserve
simulator (SCHEDSIM_DIR=<hitl-reserve>/tools/schedsim) and are skipped without it."""

from __future__ import annotations

import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import caprec as cr  # noqa: E402
import run_caprec as rc  # noqa: E402

CATALOG = json.load(open(os.path.join(HERE, "catalog.json")))
# catalog.json keeps few templates (each costs CI minutes); the tests cover every kind.
FULL = dict(
    CATALOG,
    candidates=[
        dict(t, count=[1, 2]) if t["key"] in ("c6", "c6-la") else t for t in CATALOG["candidates"]
    ]
    + [
        {
            "key": "la-retrofit",
            "title": "logic analyzer on an existing C6",
            "retrofit": True,
            "placements": "existing",
        }
    ],
)
SCHEDSIM = os.environ.get("SCHEDSIM_DIR", "")


def status(host, n_c6, la=0):
    units = []
    for i in range(n_c6):
        caps = ["chip:esp32c6"] + cr.STD_C6_CAPS + (cr.LA_CAPS if i < la else [])
        units.append({"name": f"c6-{host[-1]}{i}", "type": "esp32c6", "capabilities": caps})
    return {"host": host, "units": units}


def job(jid, arrival, work, n=1, caps=(), pins=(), owner="t", prio="pr-ci", coloc=None):
    return {
        "id": jid,
        "owner": owner,
        "prio": prio,
        "arrival": float(arrival),
        "n": n,
        "type": "esp32c6",
        "caps": list(caps),
        "pins": list(pins),
        "coloc": coloc or ("rig" if n > 1 else "any"),
        "work": float(work),
        "dead_lease": False,
        "obs": {"start": float(arrival), "wait": 0.0},
    }


class ShapedJobs(unittest.TestCase):
    P = "2026-12-24T0{}:00:00+00:00 hitl-rig-4 hitl-reserved[1]: x "

    def lines(self, shape, units):
        i = "id=12b255d055e5ccd6"
        return [
            self.P.format(1)
            + f'reserve: {i} owner="mesh_invite" class=pr-ci shape={shape} within=rf queued',
            self.P.format(2)
            + f"reconcile: {i} class=pr-ci active {units} endpoint=h:2226 (waited 1h0m0s)",
            self.P.format(3)
            + f'release: {i} class=pr-ci reason="released by holder" wasActive=true',
        ]

    def test_a_group_counts_every_board(self):
        (j,), ids = cr.shaped_jobs(self.lines("3x[type=esp32c6]", "units=[c6-a c6-b c6-c]"))
        self.assertEqual((j["n"], j["type"], j["pins"], j["coloc"]), (3, "esp32c6", [], "rig"))
        self.assertEqual((j["work"], j["obs"]["wait"]), (3600.0, 3600.0))
        self.assertEqual(j["obs"]["units"], ["c6-a", "c6-b", "c6-c"])
        self.assertEqual(ids, {"12b255d055e5ccd6"})

    def test_named_boards_stay_pins(self):
        shape = "1x[unit=c6-b]+1x[unit=c6-a]"
        (j,), _ = cr.shaped_jobs(self.lines(shape, "units=[c6-a c6-b]"))
        self.assertEqual((j["n"], j["pins"]), (2, ["c6-a", "c6-b"]))

    def test_one_board_shape_and_plain_reservations(self):
        (j,), _ = cr.shaped_jobs(self.lines("1x[type=esp32c6]", "unit=c6-a"))
        self.assertEqual((j["n"], j["coloc"], j["obs"]["units"]), (1, "any", ["c6-a"]))
        plain = [
            x.replace("shape=1x[type=esp32c6] within=rf", 'unit="" type="esp32c6"')
            for x in self.lines("1x[type=esp32c6]", "unit=c6-a")
        ]
        self.assertEqual(cr.shaped_jobs(plain), ([], set()))


class FleetAndCandidates(unittest.TestCase):
    def test_a_full_rig_says_its_limit_must_go_up(self):
        host = dict(status("hitl-rig-1", 4), max_concurrent_per_class={"esp32c6": 4})
        roomy = dict(status("hitl-rig-2", 4), max_concurrent_per_class={"esp32c6": 5})
        fleet = cr.fleet_from_status([host, roomy], CATALOG)
        c = {c["id"]: c["describe"] for c in cr.expand_candidates(CATALOG, fleet)}
        self.assertIn("limit of 4 C6s", c["c6:x1@rig-1"])
        self.assertNotIn("limit", c["c6:x1@rig-2"])

    def setUp(self):
        self.fleet = cr.fleet_from_status(
            [status("hitl-rig-1", 4), status("hitl-rig-2", 5, la=2), status("hitl-rig-3", 3)],
            CATALOG,
        )

    def test_fleet_domains_and_exclusions(self):
        hosts = {u["host"] for u in self.fleet["units"]}
        self.assertEqual(hosts, {"hitl-rig-1", "hitl-rig-2"})  # rig-3 is excluded in the catalog
        u = next(u for u in self.fleet["units"] if u["host"] == "hitl-rig-2")
        self.assertEqual(u["domains"], ["ap:rig-2"])
        self.assertNotIn("chip:esp32c6", u["caps"])
        self.assertEqual(self.fleet["domains"]["ap:rig-2"]["kind"], "rf")

    def test_candidates_costs_and_slots(self):
        cands = {c["id"]: c for c in cr.expand_candidates(FULL, self.fleet)}
        self.assertIn("c6:x1@rig-1", cands)
        self.assertIn("c6-la:x2@rig-1", cands)
        # rig-2 has 5 of its 6 slots used: x1 fits, x2 does not
        self.assertIn("c6:x1@rig-2", cands)
        self.assertNotIn("c6:x2@rig-2", cands)
        p = CATALOG["parts"]
        self.assertAlmostEqual(
            cands["c6-la:x2@rig-1"]["cost_usd"],
            2 * (p["c6_devkit"]["usd"] + p["hub_port"]["usd"] + p["logic_analyzer"]["usd"]),
        )
        la = cands["c6-la:x2@rig-1"]["add_units"]
        self.assertTrue(all(set(cr.LA_CAPS) <= set(u["caps"]) for u in la))
        self.assertIn("each with a logic analyzer", cands["c6-la:x2@rig-1"]["describe"])
        # the retrofit picks a plain board (rig-2's first two are already tapped)
        r = cands["la-retrofit@rig-2"]
        (unit,) = r["modify"]
        self.assertNotIn(unit, ("c6-20", "c6-21"))
        host = cands["host:x4@rig-new"]
        self.assertEqual({u["domains"][0] for u in host["add_units"]}, {"ap:rig-new"})
        self.assertIn("ap:rig-new", host["new_domains"])

    def test_ci_search_stays_small(self):
        """Each candidate costs ~2 min of CI: 22 of them ran into the 90 min limit."""
        cands = cr.expand_candidates(CATALOG, self.fleet)
        self.assertLessEqual(len(cands), 10)
        self.assertEqual(
            {c["key"] for c in cands} & {"c6", "c6-la", "host"}, {"c6", "c6-la", "host"}
        )

    def test_a_cut_search_says_so(self):
        s = rc.incomplete_sentence(["buying order from step 3", "demand growth forecast"], 7200)
        self.assertIn("INCOMPLETE", s)
        self.assertIn("120 min", s)
        self.assertIn("buying order from step 3; demand growth forecast", s)

    def test_a_growth_day_over_its_limit_is_named(self):
        gres = {
            "baseline@x1.5": {"2026-12-24": {"timeout": True}, "2026-12-22": {"start": {}}},
            "bundle@x1.5": {"2026-12-24": {"start": {}}, "2026-12-22": {"start": {}}},
        }
        (s,) = rc.growth_days_cut(gres, 900)
        self.assertIn("2026-12-24", s)
        self.assertNotIn("2026-12-22", s)
        self.assertEqual(rc.growth_days_cut({"a": {"2026-12-22": {"start": {}}}}, 900), [])

    def test_middle_days(self):
        days = {d: {"jobs": [0] * n} for d, n in (("a", 9), ("b", 1), ("c", 5), ("d", 4), ("e", 6))}
        self.assertEqual(rc.middle_days(days, 3), {"c", "d", "e"})
        self.assertEqual(rc.middle_days(days, 0), set(days))

    def test_apply_candidates(self):
        cands = {c["id"]: c for c in cr.expand_candidates(FULL, self.fleet)}
        f = cr.apply_candidates(
            self.fleet, [cands["c6:x1@rig-1"], cands["c6:x1@rig-1"], cands["la-retrofit@rig-1"]]
        )
        names = [u["name"] for u in f["units"]]
        self.assertEqual(len(names), len(set(names)))  # the same template twice gets unique names
        self.assertEqual(len(f["units"]), len(self.fleet["units"]) + 2)
        mod = next(iter(cands["la-retrofit@rig-1"]["modify"]))
        self.assertTrue(
            set(cr.LA_CAPS) <= set(next(u for u in f["units"] if u["name"] == mod)["caps"])
        )
        self.assertNotIn(
            "logic-analyzer", next(u for u in self.fleet["units"] if u["name"] == mod)["caps"]
        )  # input untouched


class Demand(unittest.TestCase):
    def test_generalize_pins(self):
        j = job("a", 0, 60, n=2, pins=["c6-003f08", "c6-fa0324"], owner="mesh_lone_gateway")
        k = job("b", 0, 60, pins=["c6-003f08"], owner="some-agent")
        out = cr.apply_demand_rules([j, k], CATALOG)
        self.assertEqual(out[0]["pins"], [])
        self.assertIn("logic-analyzer-led-strip", out[0]["caps"])
        self.assertEqual(out[1]["pins"], ["c6-003f08"])  # an agent's pin stays a pin

    def test_overrides_disabled_by_default(self):
        out = cr.apply_demand_rules([job("a", 0, 60, n=2, owner="mesh_range")], CATALOG)
        self.assertNotIn("rf-atten", out[0]["caps"])
        cat = dict(CATALOG, demand_overrides=dict(CATALOG["demand_overrides"], enabled=True))
        out = cr.apply_demand_rules([job("a", 0, 60, n=2, owner="mesh_range")], cat)
        self.assertIn("rf-atten", out[0]["caps"])

    def test_scale_copies_whole_bursts(self):
        js = [job(f"j{i}", 1000 + i, 60) for i in range(10)] + [job("late", 9000, 60)]
        x2 = cr.scale_jobs(js, 2.0)
        self.assertEqual(len(x2), 22)
        copies = [j for j in x2 if j.get("copy")]
        burst = [j for j in copies if j["id"].startswith("j")]
        offs = {round(j["arrival"] - (1000 + int(j["id"][1:].split("~")[0])), 6) for j in burst}
        self.assertEqual(len(offs), 1)  # one offset per burst
        self.assertEqual(len(cr.scale_jobs(js, 1.0)), 11)
        self.assertLess(len(cr.scale_jobs(js * 1, 0.01)), 11)

    def test_shapes(self):
        self.assertEqual(cr.job_shape(job("a", 0, 1, n=3)), "gang x3")
        self.assertEqual(
            cr.job_shape(job("a", 0, 1, caps=["logic-analyzer-led-strip"])), "c6 + analyzer"
        )
        self.assertEqual(cr.job_shape(job("a", 0, 1, pins=["x"])), "c6 pinned")


class Compare(unittest.TestCase):
    def bank(self):
        days = {
            "2026-12-10": {
                "t0": 0.0,
                "t1": 7200.0,
                "jobs": [job(f"j{i}", i * 600, 300) for i in range(12)],
            }
        }
        return cr.Bank(days, {"j0": "mesh_smoke"})

    def res(self, wait):
        return {
            "2026-12-10": {
                "start": {f"j{i}": i * 600 + wait(i) for i in range(12)},
                "unserved": [],
                "busy": {},
                "t0": 0.0,
                "t_end": 9000.0,
            }
        }

    def test_reduction_and_benefits(self):
        b = self.bank()
        base = self.res(lambda i: 600)
        var = self.res(lambda i: 300)
        c = cr.compare(b, base, var, n_boot=50)
        self.assertAlmostEqual(c["mean_pct"], 50.0)
        self.assertLessEqual(c["ci90"][0], 50.0)
        self.assertGreaterEqual(c["ci90"][1], 50.0)
        self.assertEqual(c["benefits"][0]["saved_min_per_day"], 55.0)  # 11 unlabelled jobs x 5 min
        self.assertIn("mesh_smoke", [x["test"] for x in c["benefits"]])
        same = cr.compare(b, base, base, n_boot=10)
        self.assertEqual(same["mean_pct"], 0.0)

    def test_sentence_format(self):
        cmp = {
            "mean_pct": 15.2,
            "ci90": [11.0, 19.0],
            "p90_pct": 22.0,
            "benefits": [
                {"test": "mesh_range", "share": 0.5},
                {"test": "mesh_smoke", "share": 0.3},
            ],
        }
        s = cr.sentence("two P4+C6 DUTs in colocation domain rf:rig-4", 166, 14, cmp)
        self.assertTrue(
            s.startswith(
                "Mean queue time drops ~15% (90% CI 11–19%; p90 -22%) if you add two P4+C6 DUTs"
            )
        )
        self.assertIn("Est. cost $166", s)
        self.assertIn("mostly helps mesh_range/mesh_smoke", s)
        self.assertIn(
            "would not measurably", cr.sentence("x", 10, 7, dict(cmp, mean_pct=0.4, ci90=[-1, 2]))
        )

    def test_pick_one_per_kind(self):
        rows = [
            {
                "id": "c6:x1@rig-1",
                "kind": "c6",
                "host": "hitl-rig-1",
                "mean_pct": 10,
                "ci_lo": 8,
                "per_100usd": 50,
            },
            {
                "id": "c6:x1@rig-2",
                "kind": "c6",
                "host": "hitl-rig-2",
                "mean_pct": 9,
                "ci_lo": 7,
                "per_100usd": 45,
            },
            {
                "id": "c6-la:x1@rig-1",
                "kind": "c6-la",
                "host": "hitl-rig-1",
                "mean_pct": 12,
                "ci_lo": 9,
                "per_100usd": 30,
            },
            {
                "id": "noisy",
                "kind": "host",
                "host": "x",
                "mean_pct": 5,
                "ci_lo": -1,
                "per_100usd": 90,
            },
        ]
        got = [r["id"] for r in rc.pick_recommendations(rows, "value", 1.0, 5)]
        self.assertEqual(got, ["c6:x1@rig-1", "c6-la:x1@rig-1"])
        rows.append(
            {
                "id": "c6:x2@rig-5",
                "kind": "c6",
                "host": "hitl-rig-5",
                "mean_pct": 19,
                "ci_lo": 17,
                "per_100usd": 46,
                "cost_usd": 36,
            }
        )
        got = [r["id"] for r in rc.pick_recommendations(rows, "value", 1.0, 5)]
        self.assertEqual(got[0], "c6:x2@rig-5")  # within 15% of the best value, twice the impact

    def test_unused_feature_note(self):
        c = {"add_units": [{"caps": ["flash", "rf-atten"]}], "modify": {}}
        self.assertEqual(rc.unused_features(c, {"flash"}), ["the attenuator"])
        self.assertEqual(rc.unused_features(c, {"rf-atten"}), [])

    def test_ci_wall(self):
        b = self.bank()
        b.runs = [
            {
                "id": 1,
                "start": 0.0,
                "end": 9000.0,
                "cls": "pr-ci",
                "jobs": [f"j{i}" for i in range(12)],
            }
        ]
        base = cr.ci_wall(b, self.res(lambda i: 600))
        var = cr.ci_wall(b, self.res(lambda i: 0))
        self.assertAlmostEqual(base["mean_min"] - var["mean_min"], 10.0)


class StableDays(unittest.TestCase):
    def test_days_every_replay_finished(self):
        a = {"d1": {"start": {}}, "d2": {"timeout": True}, "d3": {"start": {}}}
        b = {"d1": {"start": {}}, "d2": {"start": {}}, "d3": {"timeout": True}}
        self.assertEqual(cr.stable_days(a, b), {"d1"})
        self.assertEqual(set(cr.only_days(a, {"d1"})), {"d1"})


class Labels(unittest.TestCase):
    def test_parse_log(self):
        ts = "2026-12-16T16:19:35.1549061Z "
        lines = [
            ts + "==================== Test output for //pi/hitl/harness:rig_isolation:",
            ts
            + "reserved: id=96ce5fd1c47fdbe1 on http://hitl-rig-2:8087 unit=c6-11f914 class=merge-queue",
            ts + "================================================================================",
            ts + "reserved: id=ffffffffffffffff stray",
        ]
        self.assertEqual(
            rc.parse_log_labels(lines), [{"test": "rig_isolation", "ids": ["96ce5fd1c47fdbe1"]}]
        )


@unittest.skipUnless(
    SCHEDSIM and os.path.exists(os.path.join(SCHEDSIM, "sim.py")), "SCHEDSIM_DIR not set"
)
class Replay(unittest.TestCase):
    def test_extra_board_cuts_waits(self):
        sim, _ = cr.load_schedsim(SCHEDSIM)
        fleet = cr.fleet_from_status([status("hitl-rig-1", 2)], CATALOG)
        jobs = [job(f"j{i}", i * 10, 600) for i in range(6)] + [
            job("g", 5, 300, n=3),
            job("pin", 7, 60, pins=["nope"]),
        ]
        tr = {"t0": 0.0, "t1": 4000.0, "jobs": jobs}
        base = cr.replay_day(sim, tr, fleet, CATALOG["policy"])
        self.assertIn("g", base["unserved"])  # 3 boards in one domain: impossible on 2 boards
        self.assertIn("pin", base["unserved"])  # pinned to a board that does not exist
        cands = {c["id"]: c for c in cr.expand_candidates(FULL, fleet)}
        f = cr.apply_candidates(fleet, [cands["c6:x2@rig-1"]])
        var = cr.replay_day(sim, tr, f, CATALOG["policy"])
        self.assertIn("g", var["start"])  # now the 3-board gang fits
        b = cr.Bank({"d": tr})
        c = cr.compare(b, {"d": base}, {"d": var}, n_boot=20)
        self.assertGreater(c["mean_pct"], 30)


if __name__ == "__main__":
    unittest.main()
