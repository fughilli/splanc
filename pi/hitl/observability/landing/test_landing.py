#!/usr/bin/env python3
"""Unit tests for the landing dashboard pipeline (stdlib unittest; deterministic: fixed
seeds, synthetic logs and scrapes, no network)."""
from __future__ import annotations

import math
import os
import random
import sys
import unittest
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import model  # noqa: E402
import planner  # noqa: E402
import publish  # noqa: E402
import runlog  # noqa: E402

UTC = timezone.utc

LOG = """\
22:00:00 TRAIN 1220-1 #500 BUILT on aaaa members [10, 11] hitl (chain 1, K=4)
22:00:01 10 requested HITL (TRAIN 1220-1 #500, chain position 1)
22:00:01 11 requested HITL (TRAIN 1220-1 #500, chain position 1)
22:05:00 TRAIN 1220-2 #501 BUILT on bbbb members [12] nohitl (chain 2, K=4)
22:05:01 12 requested HITL (TRAIN 1220-2 #501, chain position 2)
23:50:00 TRAIN 1220-1 #500 GREEN [10, 11]
23:50:05 10 MERGED 1111 (TRAIN 1220-1 #500)
23:50:10 11 MERGED 2222 (TRAIN 1220-1 #500)
23:50:11 TRAIN 1220-1 #500 MERGED [10, 11] - main tree == tested tree
23:50:20 13 CONFLICT with main - skipping; needs a rebase ['a.py']
00:30:00 13 head moved - back in the queue
00:40:00 TRAIN 1220-2 #501 cancelled: #12 head moved
00:41:00 12 head moved - back in the queue
01:00:00 TRAIN 1221-3 #502 BUILT on cccc members [12, 13] hitl (chain 1, K=4)
01:00:01 12 requested HITL (TRAIN 1221-3 #502, chain position 1)
01:00:01 13 requested HITL (TRAIN 1221-3 #502, chain position 1)
02:00:00 TRAIN 1221-3 #502 RED ['hitl_tests'] - bisecting [12] | [13] (https://example.invalid)
"""


class RunlogTest(unittest.TestCase):
    def setUp(self):
        self.ev = runlog.parse(LOG)
        self.tr = runlog.trains(self.ev)

    def test_dates_from_train_ids_and_rollover(self):
        self.assertEqual(self.ev[0].t, datetime(2026, 12, 20, 22, 0, tzinfo=UTC))
        self.assertEqual(self.ev[-1].t, datetime(2026, 12, 21, 2, 0, tzinfo=UTC))

    def test_trains(self):
        t1, t2, t3 = self.tr["1220-1"], self.tr["1220-2"], self.tr["1221-3"]
        self.assertEqual((t1.outcome, t1.members, t1.hitl), ("green", [10, 11], True))
        self.assertEqual(t1.merged, datetime(2026, 12, 20, 23, 50, 11, tzinfo=UTC))
        self.assertEqual((t2.outcome, t2.hitl), ("cancelled", False))
        self.assertEqual(t3.outcome, "red")

    def test_pr_state_at(self):
        t = datetime(2026, 12, 21, 0, 45, tzinfo=UTC)
        st = runlog.pr_state_at(self.ev, t, self.tr)
        self.assertEqual(st[10]["state"], "merged")
        self.assertEqual(st[12]["state"], "waiting")  # its train was cancelled
        self.assertEqual(st[13]["state"], "waiting")  # rebased after the conflict
        t = datetime(2026, 12, 20, 23, 55, tzinfo=UTC)
        st = runlog.pr_state_at(self.ev, t, self.tr)
        self.assertEqual(st[13]["state"], "blocked")
        self.assertEqual(st[12]["state"], "in_train")

    def test_chain_at(self):
        t = datetime(2026, 12, 20, 23, 0, tzinfo=UTC)
        self.assertEqual([c.id for c in runlog.chain_at(self.tr, t)], ["1220-1", "1220-2"])


def _params(**kw):
    base = dict(variant="pooled", dur=[100.0], dur_nohitl=[50.0], p_red=0.0, p_cancel=0.0, k=4)
    base.update(kw)
    return model.Params(**base)


class ModelTest(unittest.TestCase):
    now = datetime(2026, 12, 21, 12, 0, tzinfo=UTC)

    def test_running_train_merges_after_its_remaining_time(self):
        st = model.State(
            self.now, [model.ChainTrain("x", [1, 2], self.now - timedelta(minutes=40))], []
        )
        out = model.simulate_once(st, _params(), random.Random(1))
        self.assertAlmostEqual(out[1], 61.0)  # 100 - 40 elapsed + 1 merge
        self.assertEqual(out[1], out[2])

    def test_queue_boards_behind_the_chain_and_only_the_head_merges(self):
        st = model.State(
            self.now,
            [model.ChainTrain("x", [1], self.now)],
            [model.QItem(5, self.now), model.QItem(6, self.now)],
        )
        out = model.simulate_once(st, _params(k=1), random.Random(1))
        self.assertAlmostEqual(out[1], 101.0)
        # 5 and 6 board at t=1 (chain has room), finish at 101, merge behind 1 in order.
        self.assertGreater(out[5], out[1])
        self.assertGreater(out[6], out[5])

    def test_child_waits_for_parent(self):
        st = model.State(
            self.now, [], [model.QItem(7, self.now, parent=8), model.QItem(8, self.now)]
        )
        out = model.simulate_once(st, _params(k=1), random.Random(1))
        self.assertGreater(out[7], out[8])

    def test_red_culprit_fails_and_others_still_land(self):
        p = _params(p_red=1.0, p_culprit_fails=1.0)
        st = model.State(self.now, [], [model.QItem(1, self.now), model.QItem(2, self.now)])
        out = model.simulate_once(st, p, random.Random(3), horizon_min=600)
        # The train is red and the culprit is real: it is bisected, the culprit's half
        # fails for good and the clean half lands.
        self.assertEqual(sorted(math.isinf(v) for v in out.values()), [False, True])

    def test_simulate_is_deterministic(self):
        st = model.State(self.now, [], [model.QItem(i, self.now) for i in range(1, 9)])
        p = _params(dur=[60.0, 90.0, 120.0, 200.0], p_red=0.2, p_cancel=0.1)
        self.assertEqual(
            model.simulate(st, p, runs=50, seed=4), model.simulate(st, p, runs=50, seed=4)
        )

    def test_drop_blocked_children(self):
        q = [
            model.QItem(2, self.now, parent=1),
            model.QItem(3, self.now, parent=2),
            model.QItem(4, self.now),
        ]
        self.assertEqual(
            [x.pr for x in model.drop_blocked_children(q, set(), lambda p: False)], [4]
        )
        self.assertEqual(
            [x.pr for x in model.drop_blocked_children(q, {1}, lambda p: False)], [2, 3, 4]
        )

    def test_score(self):
        rows = [
            {
                "variant": "v",
                "p10": 10,
                "p50": 60,
                "p90": 120,
                "actual": 90,
                "censor": 999,
            },  # inside
            {
                "variant": "v",
                "p10": 10,
                "p50": 60,
                "p90": 80,
                "actual": 100,
                "censor": 999,
            },  # past p90
            {
                "variant": "v",
                "p10": 10,
                "p50": 60,
                "p90": 80,
                "actual": None,
                "censor": 999,
            },  # unmerged, p90 passed
            {
                "variant": "v",
                "p10": 10,
                "p50": 60,
                "p90": 80,
                "actual": None,
                "censor": 50,
            },  # unknown yet
        ]
        s = model.score(rows)["v"]
        self.assertEqual(s["n_scored"], 2)
        self.assertEqual(s["mae_min"], 35.0)
        self.assertEqual(s["bias_min"], -35.0)
        self.assertEqual(s["n_coverage"], 3)
        self.assertAlmostEqual(s["p90_coverage_pct"], 33.3)

    def test_fit_measures_rates(self):
        ev = runlog.parse(LOG)
        tr = runlog.trains(ev)
        p = model.fit(tr, ev, datetime(2026, 12, 21, 3, 0, tzinfo=UTC), "pooled")
        self.assertEqual(p.k, 4)
        self.assertEqual(sorted(p.dur), [60.0, 110.0])
        self.assertAlmostEqual(p.p_red, 0.5)
        self.assertGreater(p.p_cancel, 0)


T0 = 1_800_000_000  # a realistic epoch: the parser tells ms from s by magnitude


def _scrape(rows):
    """[(host, ts, unit, seq, kind, state, at)] -> series format (times relative to T0)."""
    series = {}
    for host, ts, unit, seq, kind, state, at in rows:
        key = (host, unit, str(seq), kind, state)
        series.setdefault(key, []).append(((T0 + ts) * 1000, T0 + at))
    return [
        ({"host": h, "unit": u, "seq": s, "kind": k, "state": st}, pts)
        for (h, u, s, k, st), pts in series.items()
    ]


class PlannerTest(unittest.TestCase):
    def test_plan_vs_actual(self):
        A = "1x[type=esp32c6] ci@runner1 #aaaaaaaaaaaaaaaa (planned, binding)"
        B = "1x[type=esp32c6] dev #bbbbbbbbbbbbbbbb (planned)"
        Ar = "1x[type=esp32c6] ci@runner1 #aaaaaaaaaaaaaaaa"
        Br = "1x[type=esp32c6] dev #bbbbbbbbbbbbbbbb"
        rows = [
            # t=1000: both queued; plan: A at 1100 on u1, B at 1200 on u1.
            ("r", 1000, "u1", 0, "running", "1x[type=esp32c6] x #cccccccccccccccc", 900),
            ("r", 1000, "u1", 1, "planned", A, 1100),
            ("r", 1000, "u1", 2, "planned", B, 1200),
            ("r", 1000, "u1", 3, "free", "free", 1300),
            # t=1150: greedy started B first, on u2.
            ("r", 1150, "u2", 0, "running", Br, 1120),
            ("r", 1150, "u1", 0, "planned", A, 1400),
            # t=1500: A runs on u1.
            ("r", 1500, "u1", 0, "running", Ar, 1450),
        ]
        scr = planner.series_to_scrapes(_scrape(rows))
        res = {r["id"]: r for r in planner.reservations(scr, {("r", "esp32c6"): 2})}
        a, b = res["aaaaaaaa"], res["bbbbbbbb"]
        self.assertEqual(a["owner"], "ci")  # cut at '@'
        self.assertTrue(a["binding"])
        self.assertEqual(a["planned_wait_min"], round(100 / 60, 1))
        self.assertEqual(a["actual_wait_min"], round(450 / 60, 1))
        self.assertEqual(b["same_units"], False)
        self.assertTrue(a["scarce"])
        inv = planner.inversions(list(res.values()))
        self.assertEqual(len(inv), 1)
        self.assertIn("#aaaaaaaa", inv[0]["plan_first"])

    def test_slots_of(self):
        evs = [(0, "running", "x #1", 10.0), (1, "free", "free", 20.0)]
        self.assertEqual(
            planner.slots_of(evs), [("running", "x #1", 10.0, 20.0), ("free", "free", 20.0, None)]
        )


class PublishTest(unittest.TestCase):
    def test_features(self):
        self.assertEqual(
            publish.feature_of("netstack: ESP32-C5 port M1", "agent/netstack-c5-m1-rx"),
            "C5 netstack port",
        )
        self.assertEqual(
            publish.feature_of("mesh: an absent member (ctrldrop C11)", "fw/x"),
            "Control-link fixes",
        )
        self.assertEqual(
            publish.feature_of("ota: the member-update tunnel", "agent/mesh-ota-1-tunnel"),
            "Mesh member updates",
        )
        self.assertEqual(
            publish.feature_of("FUG-89 S7: the model", "agent/fug89-s7-model"),
            "FUG-89 requirements",
        )
        self.assertEqual(publish.feature_of("something else", "misc"), "Other")

    def test_ci_state(self):
        self.assertEqual(
            publish.ci_state({"test": "success", "lint": "success", "firmware": "success"})[0],
            "green",
        )
        self.assertEqual(
            publish.ci_state({"test": "failure", "lint": "success"}), ("failing", "test")
        )
        self.assertEqual(publish.ci_state({"test": "in_progress"})[0], "pending")
        self.assertEqual(publish.ci_state({})[0], "none")

    def test_queue_state(self):
        self.assertEqual(
            publish.queue_state("in TRAIN 1221-190 #1329 (testing, position 2 of the chain)")[0],
            "in train",
        )
        self.assertEqual(
            publish.queue_state("SKIPPED (FAILING/CONFLICT; see x) until its head moves")[0],
            "blocked",
        )
        self.assertEqual(publish.queue_state(None)[0], "not queued")


class InflatedWindowTest(unittest.TestCase):
    """Trains slowed by something outside the queue do not set the duration samples."""

    def setUp(self):
        self.start, pr = model.INFLATED[0]
        self.end = self.start + timedelta(hours=12)
        self.landed = [runlog.Event(t=self.end, kind="merged", text="", pr=pr)]
        self.trains = {}
        for name, after_h, dur_h in (
            ("before", -9, 1),
            ("into", -1, 4),
            ("in", 1, 3),
            ("after", 13, 2),
        ):
            built = self.start + timedelta(hours=after_h)
            done = built + timedelta(hours=dur_h)
            self.trains[name] = runlog.Train(name, 1, built, [1], True, done, "green", done, done)

    def fit(self, events, names=("before", "into", "in", "after")):
        trains = {n: self.trains[n] for n in names}
        return model.fit(trains, events, self.end + timedelta(hours=9), "pooled")

    def test_the_window_ends_when_its_pr_merges(self):
        p = self.fit(self.landed)
        self.assertEqual(sorted(p.dur), [60.0, 120.0])
        self.assertEqual(p.n_trains, 4)  # their outcomes still count

    def test_the_window_is_open_until_then(self):
        self.assertEqual(self.fit([]).dur, [60.0])

    def test_inflated_samples_are_used_when_there_are_no_others(self):
        self.assertEqual(sorted(self.fit(self.landed, ("into", "in")).dur), [180.0, 240.0])


if __name__ == "__main__":
    unittest.main()
