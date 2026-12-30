"""Unit tests for hitl-autochan: parsers, estimates, scoring, the plan, the gates, the switch.

Recorded data (testdata/): a brcmfmac `iw survey dump` from rig-1 and an
`iw scan ap-force` from rig-4 (rtw89), both 2026-12-19, neighbour SSIDs and
BSSIDs anonymised. Everything else is synthetic.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import iwparse  # noqa: E402
import linkhealth  # noqa: E402
import model  # noqa: E402

import agent  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))


def testdata(name: str) -> str:
    with open(os.path.join(HERE, "testdata", name)) as f:
        return f.read()


SURVEY = "rig1_survey_2026-12-19.txt"
SCAN = "rig4_scan_2026-12-19.txt"

STATIONS_RTW89 = """Station a0:f2:62:87:71:88 (on ap0)
\tinactive time:\t120 ms
\trx packets:\t289
\ttx packets:\t242
\ttx retries:\t3
\ttx failed:\t1
\tsignal:  \t-38 [-38] dBm
\ttx bitrate:\t18.0 MBit/s
\trx bitrate:\t12.0 MBit/s
\tconnected time:\t67 seconds
Station a0:f2:62:86:ff:9c (on ap0)
\ttx retries:\t0
\ttx failed:\t0
\tsignal:  \t-31 [-31] dBm
\ttx bitrate:\t36.0 MBit/s MCS 4
\trx bitrate:\t6.0 MBit/s
\tconnected time:\t63 seconds
"""

STATIONS_BRCMFMAC = """Station 8c:fd:49:11:f9:14 (on wlan0)
\ttx failed:\t0
\ttx bitrate:\t1.0 MBit/s
\trx bitrate:\t6.0 MBit/s
\tconnected time:\t168 seconds
"""

IW_INFO = """Interface wlan0
\tifindex 3
\ttype AP
\tchannel 11 (2462 MHz), width: 20 MHz, center1: 2462 MHz
\ttxpower 31.00 dBm
"""


class ParseTest(unittest.TestCase):
    def test_freq_channel(self):
        self.assertEqual(iwparse.freq_to_channel(2412), 1)
        self.assertEqual(iwparse.freq_to_channel(2462.0), 11)
        self.assertEqual(iwparse.freq_to_channel(2484), 14)
        self.assertIsNone(iwparse.freq_to_channel(5180))
        for ch in range(1, 15):
            self.assertEqual(iwparse.freq_to_channel(iwparse.channel_to_freq(ch)), ch)

    def test_survey_recorded(self):
        entries = iwparse.parse_survey(testdata(SURVEY))
        self.assertEqual(len(entries), 12)
        e1 = entries[0]
        self.assertEqual(
            (e1.channel, e1.active_ms, e1.busy_ms, e1.tx_ms, e1.noise_dbm), (1, 80, 26, 9, -83)
        )
        self.assertIsNone(entries[-1].channel)  # 5680 MHz
        busy = model.survey_busy(entries)
        self.assertEqual(set(busy), set(range(1, 12)))  # 5 GHz dropped
        self.assertAlmostEqual(busy[1], (26 - 9) / 80)  # own tx excluded
        self.assertAlmostEqual(busy[9], (27 - 2) / 80)

    def test_survey_in_use_and_empty(self):
        e = iwparse.parse_survey("Survey data from ap0\n\tfrequency:\t2437 MHz [in use]\n")
        self.assertTrue(e[0].in_use)
        self.assertEqual(model.survey_busy(e), {})  # no times (rtw89-style) -> no sample
        self.assertEqual(iwparse.parse_survey(""), [])

    def test_scan_recorded(self):
        bsses = iwparse.parse_scan(testdata(SCAN))
        self.assertEqual(len(bsses), 37)
        by_ssid = {b.ssid: b for b in bsses if b.ssid}
        self.assertEqual(by_ssid["hitl-rig-5"].channel, 1)
        self.assertEqual(by_ssid["hitl-rig-5"].signal_dbm, -47.0)
        na = by_ssid["neighbour-a"]
        self.assertEqual((na.channel, na.station_count, na.utilization), (11, 2, 118))
        fleet = model.scan_fleet_aps(bsses)
        self.assertEqual(
            {k: v[0] for k, v in fleet.items()},
            {
                "hitl-rig-1": 1,
                "hitl-rig-2": 11,
                "hitl-rig-5": 1,
                "amd-rig-ap": 6,
                "mac-mini-hitl": 11,
            },
        )

    def test_scan_interference_recorded(self):
        intf = model.scan_interference(iwparse.parse_scan(testdata(SCAN)), (1, 6, 11))
        # The house mesh sits on 7 at -45..-56 dBm: 6 is by far the worst, 1 the quietest.
        self.assertGreater(intf[6], intf[11])
        self.assertGreater(intf[11], intf[1])
        # Fleet APs are not external interference.
        only_fleet = [b for b in iwparse.parse_scan(testdata(SCAN)) if b.ssid.startswith("hitl-")]
        self.assertEqual(model.scan_interference(only_fleet, (1, 6, 11)), {1: 0.0, 6: 0.0, 11: 0.0})

    def test_scan_dedups_virtual_bsses(self):
        one = "BSS 02:00:00:00:00:01(on ap0)\n\tfreq: 2412\n\tsignal: -50.00 dBm\n\tSSID: x\n"
        two = one + one.replace(":01(", ":02(").replace("SSID: x", "SSID: x_Guest")
        a = model.scan_interference(iwparse.parse_scan(one), (1,))
        b = model.scan_interference(iwparse.parse_scan(two), (1,))
        self.assertEqual(a, b)

    def test_stations(self):
        s = iwparse.parse_stations(STATIONS_RTW89)
        self.assertEqual(len(s), 2)
        self.assertEqual(
            (s[0].tx_packets, s[0].tx_retries, s[0].tx_failed, s[0].signal_dbm), (242, 3, 1, -38)
        )
        self.assertEqual(s[1].tx_bitrate_mbps, 36.0)
        b = iwparse.parse_stations(STATIONS_BRCMFMAC)
        self.assertIsNone(b[0].tx_retries)
        self.assertEqual(b[0].tx_failed, 0)

    def test_iface_channel(self):
        self.assertEqual(iwparse.parse_iface_channel(IW_INFO), 11)
        self.assertIsNone(iwparse.parse_iface_channel("Interface wlan0\n\ttype AP\n"))


class EstimateTest(unittest.TestCase):
    def test_overlap_and_rssi(self):
        self.assertEqual(model.overlap(1, 1), 1.0)
        self.assertEqual(model.overlap(1, 6), 0.0)
        self.assertAlmostEqual(model.overlap(6, 7), 0.8)
        self.assertEqual(model.rssi_weight(-40), 1.0)
        self.assertEqual(model.rssi_weight(-95), 0.0)
        self.assertAlmostEqual(model.rssi_weight(-70), 0.5)

    def test_ewma_time_weighting(self):
        e = model.Ewma()
        hl = 3600.0
        e.update(1.0, 0.0, hl)
        e.update(0.0, 0.0, hl)
        self.assertAlmostEqual(e.mean, 0.5)
        # One half-life later the old pair weighs 1 (2 * 0.5), the new sample 1.
        e.update(1.0, hl, hl)
        self.assertAlmostEqual(e.mean, (0.5 * 1 + 1.0) / 2)
        self.assertAlmostEqual(e.decayed_weight(2 * hl, hl), 1.0)

    def test_one_spike_does_not_dominate(self):
        ce = model.ChannelEstimates(6 * 3600)
        for i in range(10):
            ce.add("busy", {1: 0.1}, i * 600.0)
        ce.add("busy", {1: 0.9}, 6000.0)
        v, _ = ce.get(1, "busy", 6000.0)
        self.assertLess(v, 0.25)

    def test_old_evidence_fades(self):
        ce = model.ChannelEstimates(3600)
        ce.add("busy", {6: 0.9}, 0.0)
        _, w0 = ce.get(6, "busy", 0.0)
        _, w = ce.get(6, "busy", 10 * 3600.0)
        self.assertLess(w, w0 / 1000)

    def test_state_roundtrip(self):
        ce = model.ChannelEstimates(3600)
        ce.add("busy", {1: 0.3, 6: 0.5}, 100.0)
        back = model.ChannelEstimates.from_state(json.loads(json.dumps(ce.to_state())), 3600)
        self.assertEqual(back.get(6, "busy", 200.0), ce.get(6, "busy", 200.0))

    def test_pooled_cost_weights_own_double(self):
        pub = {
            "a": {"1": {"busy": {"mean": 0.0, "weight": 1.0}}},
            "b": {"1": {"busy": {"mean": 0.6, "weight": 1.0}}},
        }
        self.assertAlmostEqual(model.pooled_metric(pub, 1, "busy", "a"), 0.2)
        self.assertAlmostEqual(model.pooled_metric(pub, 1, "busy", "b"), 0.4)
        self.assertIsNone(model.pooled_metric(pub, 6, "busy", "a"))
        self.assertEqual(model.ext_cost(pub, 6, "a", model.Weights()), 0.0)


def est(**per_channel_busy) -> dict:
    """Published estimates with busy fractions: est(c1=0.1, c6=0.5)."""
    return {k[1:]: {"busy": {"mean": v, "weight": 5.0}} for k, v in per_channel_busy.items()}


def rig(name, ch, movable=True, eligible=True, **kw):
    return model.Rig(name=name, channel=ch, movable=movable, eligible=eligible, **kw)


CH = (1, 6, 11)
NOW = 1_000_000.0


class PlanTest(unittest.TestCase):
    def test_cochannel_pair_splits(self):
        e = est(c1=0.1, c6=0.1, c11=0.1)
        rigs = {"r1": rig("r1", 1, estimates=e), "r2": rig("r2", 1, estimates=e)}
        p = model.plan(rigs, CH, NOW)
        self.assertNotEqual(p.assignment["r1"], p.assignment["r2"])
        self.assertEqual(len(p.movers), 1)

    def test_avoids_congested_channel(self):
        e = est(c1=0.1, c6=0.8, c11=0.2)
        rigs = {"r1": rig("r1", 1, estimates=e), "r2": rig("r2", 6, estimates=e)}
        p = model.plan(rigs, CH, NOW)
        self.assertEqual(p.assignment, {"r1": 1, "r2": 11})

    def test_hysteresis_small_gain_stays(self):
        # 11 is a bit better than 6, but not by min_gain: stay put.
        e = est(c1=0.1, c6=0.25, c11=0.15)
        rigs = {"r1": rig("r1", 1, estimates=e), "r2": rig("r2", 6, estimates=e)}
        target, reason, p = model.decide("r2", rigs, CH, NOW)
        self.assertIsNone(target)
        self.assertIn("gain", reason)

    def test_move_penalty_keeps_ties(self):
        e = est(c1=0.1, c6=0.1, c11=0.1)
        rigs = {"r1": rig("r1", 6, estimates=e), "r2": rig("r2", 11, estimates=e)}
        p = model.plan(rigs, CH, NOW)
        self.assertEqual(p.movers, [])

    def test_min_dwell(self):
        e = est(c1=0.1, c6=0.1, c11=0.1)
        rigs = {n: rig(n, 1, estimates=e, last_switch=NOW - 3600) for n in ("r1", "r2")}
        pol = model.Policy(min_dwell_s=12 * 3600, settle_s=0)
        mover = p_mover(rigs)
        t, reason, _ = model.decide(mover, rigs, CH, NOW, pol)
        self.assertIsNone(t)
        self.assertIn("dwell", reason)
        t, _, _ = model.decide(mover, rigs, CH, NOW + 12 * 3600, pol)
        self.assertIsNotNone(t)

    def test_settle_after_peer_switch(self):
        e = est(c1=0.1, c6=0.1, c11=0.1)
        rigs = {
            "r1": rig("r1", 1, estimates=e),
            "r2": rig("r2", 1, estimates=e),
            "r3": rig("r3", 6, estimates=e, last_switch=NOW - 600),
        }
        mover = p_mover(rigs)
        t, reason, _ = model.decide(
            mover, rigs, CH, NOW, model.Policy(settle_s=3600, min_dwell_s=0)
        )
        self.assertIsNone(t)
        self.assertIn("settling", reason)

    def test_one_mover_at_a_time(self):
        # Four rigs on one channel: the plan moves two, but only one may go now.
        e = est(c1=0.1, c6=0.1, c11=0.1)
        rigs = {n: rig(n, 1, estimates=e) for n in ("r1", "r2", "r3", "r4")}
        p = model.plan(rigs, CH, NOW)
        self.assertGreaterEqual(len(p.movers), 2)
        go = [
            n
            for n in rigs
            if model.decide(n, rigs, CH, NOW, model.Policy(min_dwell_s=0))[0] is not None
        ]
        self.assertEqual(len(go), 1)
        self.assertEqual(go[0], model.next_mover(p, rigs))

    def test_ineligible_mover_lets_next_go(self):
        e = est(c1=0.1, c6=0.1, c11=0.1)
        rigs = {n: rig(n, 1, estimates=e) for n in ("r1", "r2", "r3")}
        p = model.plan(rigs, CH, NOW)
        first = model.next_mover(p, rigs)
        rigs[first].eligible = False
        second = model.next_mover(p, rigs)
        self.assertNotEqual(first, second)
        self.assertIn(second, p.movers)

    def test_peer_intent_blocks(self):
        e = est(c1=0.1, c6=0.1, c11=0.1)
        rigs = {
            "r1": rig("r1", 1, estimates=e),
            "r2": rig("r2", 1, estimates=e),
            "r3": rig("r3", 11, estimates=e, intent={"channel": 6, "ts": NOW - 30}),
        }
        for n in ("r1", "r2"):
            t, reason, _ = model.decide(n, rigs, CH, NOW, model.Policy(min_dwell_s=0))
            self.assertIsNone(t)

    def test_intent_tiebreak(self):
        rigs = {
            "r1": rig("r1", 1, intent={"channel": 6, "ts": 100.0}),
            "r2": rig("r2", 1, intent={"channel": 11, "ts": 100.0}),
        }
        self.assertTrue(model.intent_wins("r1", 100.0, rigs, 120.0, 600))
        self.assertFalse(model.intent_wins("r2", 100.0, rigs, 120.0, 600))
        # An expired intent does not block.
        self.assertTrue(model.intent_wins("r2", 100.0, rigs, 100.0 + 601, 600))

    def test_fixed_rigs_never_move(self):
        e = est(c1=0.1, c6=0.1, c11=0.1)
        rigs = {
            "r1": rig("r1", 1, estimates=e),
            "observer": rig("observer", 1, movable=False, eligible=False),
        }
        p = model.plan(rigs, CH, NOW)
        self.assertEqual(p.assignment["observer"], 1)
        self.assertEqual(p.movers, ["r1"])

    def test_quarantine(self):
        e = est(c1=0.1, c6=0.0, c11=0.4)
        rigs = {
            "r1": rig("r1", 1, estimates=e),
            "r2": rig("r2", 1, estimates=e, quarantine={6: NOW + 3600}),
        }
        p = model.plan(rigs, CH, NOW)
        self.assertNotEqual(p.assignment["r2"], 6)
        rigs["r2"].quarantine = {6: NOW - 1}  # expired
        rigs["r1"].quarantine = {6: NOW + 3600}
        p = model.plan(rigs, CH, NOW)
        self.assertEqual(p.assignment["r2"], 6)

    def test_out_of_range_rigs_may_share(self):
        e = est(c1=0.0, c6=0.5, c11=0.5)
        rigs = {"a": rig("a", 1, estimates=e), "b": rig("b", 1, estimates=e)}
        p = model.plan(rigs, CH, NOW, in_range={frozenset(("a", "b")): False})
        self.assertEqual(p.movers, [])

    def test_light_fixed_ap_is_a_cheaper_neighbour(self):
        e = est(c1=0.1, c6=0.1, c11=0.1)
        rigs = {
            "r1": rig("r1", 1, estimates=e),
            "r2": rig("r2", 11, estimates=e),
            "r3": rig("r3", 11, estimates=e),
            "amd-rig-ap": rig("amd-rig-ap", 6, movable=False, eligible=False, load=0.3),
        }
        p = model.plan(rigs, CH, NOW)
        # Sharing 6 with a light AP beats sharing 11 with a test rig.
        self.assertEqual(sorted(p.assignment[n] for n in ("r1", "r2", "r3")), [1, 6, 11])

    def recorded_estimates(self):
        ce = model.ChannelEstimates(6 * 3600)
        ce.add("interference", model.scan_interference(iwparse.parse_scan(testdata(SCAN)), CH), NOW)
        busy = model.survey_busy(iwparse.parse_survey(testdata(SURVEY)))
        ce.add("busy", {c: busy[c] for c in CH}, NOW)
        return ce.to_json(NOW)

    def fleet(self, channels, e, links=None):
        """The four test rigs (rig-4/5 are RTL8851BU dongle APs) + the two light fleet APs."""
        links = links or {}
        radio = {"hitl-rig-4": 2.0, "hitl-rig-5": 2.0}
        rigs = {
            n: rig(n, ch, estimates=e, radio=radio.get(n, 1.0), link=links.get(n, {}))
            for n, ch in channels.items()
        }
        rigs["amd-rig-ap"] = rig("amd-rig-ap", 6, movable=False, eligible=False, load=0.3)
        rigs["mac-mini-hitl"] = rig("mac-mini-hitl", 11, movable=False, eligible=False, load=0.3)
        return rigs

    def test_recorded_ch6_is_worse_for_a_dongle_than_sharing(self):
        """D-887: rig-5 alone on 6 (house mesh on 7) did worse than sharing 1 or 11 with a
        brcmfmac rig. The recorded data must reproduce that ordering."""
        e = self.recorded_estimates()
        w = model.Weights()
        r5 = rig("hitl-rig-5", 11, estimates=e, radio=2.0)
        sens = model.sensitivity(r5, w)
        alone_on_6 = (
            model.rig_channel_cost(r5, {"r": e}, 6, w, sens) + w.cochannel * 0.3 * sens
        )  # amd-rig-ap
        shared_11 = model.rig_channel_cost(r5, {"r": e}, 11, w, sens) + w.cochannel * sens * 1.0
        self.assertGreater(alone_on_6, shared_11)

    def test_live_fleet_2026_12_19_d887(self):
        """Channels after D-887 (rig-1+rig-4 on 1, rig-2+rig-5 on 11): already one dongle per
        brcmfmac rig. The only move worth making is a brcmfmac rig trying the loud 6."""
        e = self.recorded_estimates()
        rigs = self.fleet({"hitl-rig-1": 1, "hitl-rig-4": 1, "hitl-rig-2": 11, "hitl-rig-5": 11}, e)
        p = model.plan(rigs, CH, NOW)
        self.assertEqual(len(p.movers), 1)
        self.assertIn(p.movers[0], ("hitl-rig-1", "hitl-rig-2"))
        self.assertEqual(p.assignment[p.movers[0]], 6)
        self.assertNotEqual(p.assignment["hitl-rig-4"], p.assignment["hitl-rig-5"])
        self.assertNotEqual(p.assignment["hitl-rig-4"], 6)
        self.assertNotEqual(p.assignment["hitl-rig-5"], 6)

    def test_dongle_rigs_never_paired(self):
        e = self.recorded_estimates()
        rigs = self.fleet({"hitl-rig-1": 1, "hitl-rig-2": 1, "hitl-rig-4": 11, "hitl-rig-5": 11}, e)
        p = model.plan(rigs, CH, NOW)
        self.assertNotEqual(p.assignment["hitl-rig-4"], p.assignment["hitl-rig-5"])
        self.assertGreater(p.improvement, model.Policy().min_gain)

    def test_mixed_pairs_beat_like_pairs(self):
        e = est(c1=0.1, c6=0.1, c11=0.1)
        # Only two channels: two pairs are unavoidable; dongle+brcmfmac twice beats
        # dongle+dongle and brcmfmac+brcmfmac (2+2 < 4+1).
        rigs = {
            "b1": rig("b1", 1, estimates=e),
            "b2": rig("b2", 1, estimates=e),
            "d1": rig("d1", 11, estimates=e, radio=2.0),
            "d2": rig("d2", 11, estimates=e, radio=2.0),
        }
        p = model.plan(rigs, (1, 11), NOW)
        self.assertNotEqual(p.assignment["d1"], p.assignment["d2"])
        self.assertNotEqual(p.assignment["b1"], p.assignment["b2"])

    def test_most_suffering_rig_gets_the_clean_channel(self):
        e = est(c1=0.1, c6=0.1, c11=0.1)
        hurt = {"6": {"dup": {"mean": 0.3, "weight": 3.0}, "retry": {"mean": 0.3, "weight": 3.0}}}
        fine = {"6": {"dup": {"mean": 0.01, "weight": 3.0}}}
        rigs = {
            "r1": rig("r1", 1, estimates=e),
            "r2": rig("r2", 1, estimates=e),
            "r3": rig("r3", 6, estimates=e, link=fine),
            "r4": rig("r4", 6, estimates=e, link=hurt),
        }
        p = model.plan(rigs, CH, NOW)
        alone = [n for n in rigs if list(p.assignment.values()).count(p.assignment[n]) == 1]
        self.assertIn("r4", alone)

    def test_link_evidence_penalises_the_channel_it_was_seen_on(self):
        w = model.Weights()
        bad6 = {"6": {"dup": {"mean": 0.4, "weight": 2.0}}}
        r = rig("r", 1, link=bad6)
        e = est(c1=0.1, c6=0.1, c11=0.1)
        s = model.sensitivity(r, w)
        self.assertEqual(s, 1.0)  # no evidence on its current channel
        self.assertGreater(
            model.rig_channel_cost(r, {"r": e}, 6, w, s),
            model.rig_channel_cost(r, {"r": e}, 11, w, s),
        )

    def test_suffering_and_sensitivity(self):
        w = model.Weights()
        self.assertEqual(model.suffering({}, 1, w), (None, 0.0))
        link = {"1": {"dup": {"mean": 0.2, "weight": 0.5}, "retry": {"mean": 0.4, "weight": 4}}}
        val, conf = model.suffering(link, 1, w)
        self.assertAlmostEqual(val, 0.2 + 0.5 * 0.4)
        self.assertEqual(conf, 1.0)
        self.assertAlmostEqual(
            model.sensitivity(rig("d", 1, radio=2.0, link=link), w), 2.0 * (1 + 2.0 * 0.4)
        )
        self.assertEqual(model.radio_factor("rtw89_8851bu_git"), 2.0)
        self.assertEqual(model.radio_factor("brcmfmac"), 1.0)
        self.assertEqual(model.radio_factor(""), 1.0)


def p_mover(rigs):
    return model.next_mover(model.plan(rigs, CH, NOW), rigs) or sorted(rigs)[0]


class GateTest(unittest.TestCase):
    def test_is_idle(self):
        self.assertTrue(model.is_idle({"cordoned": False, "active": 0, "queued": 0}))
        self.assertFalse(model.is_idle({"cordoned": False, "active": 1, "queued": 0}))
        self.assertFalse(model.is_idle({"cordoned": False, "active": 0, "queued": 2}))
        self.assertFalse(
            model.is_idle({"cordoned": True, "active": 0, "queued": 0})
        )  # an operator's cordon
        self.assertFalse(model.is_idle(None))  # daemon unreachable
        self.assertFalse(model.is_idle({}))

    def test_min_idle(self):
        t = model.IdleTracker()
        idle = {"cordoned": False, "active": 0, "queued": 0}
        t.observe(idle, 0.0)
        self.assertFalse(model.gate_open(idle, t, 60.0, 120.0))
        self.assertTrue(model.gate_open(idle, t, 130.0, 120.0))
        t.observe({"cordoned": False, "active": 1, "queued": 0}, 140.0)
        t.observe(idle, 150.0)
        self.assertFalse(model.gate_open(idle, t, 200.0, 120.0))  # clock restarted at 150

    def test_cordon_race(self):
        self.assertTrue(model.cordon_held({"cordoned": True, "active": 0, "queued": 3}))
        self.assertFalse(model.cordon_held({"cordoned": True, "active": 1, "queued": 0}))
        self.assertFalse(model.cordon_held(None))

    def test_reassociated(self):
        self.assertTrue(model.reassociated(0, 0))
        self.assertTrue(model.reassociated(3, 3))
        self.assertFalse(model.reassociated(3, 2))
        self.assertTrue(model.reassociated(3, 2, fraction=0.5))


class FakeIo(agent.Io):
    """A rig: an AP on a channel, DUT stations that follow (or not), a daemon."""

    def __init__(self, cfg, channel=1, stations=2, follow=True):
        super().__init__(cfg)
        self.t = 1_000_000.0
        self.channel = channel
        self.n_sta = stations
        self.follow = follow
        self.maint = {"cordoned": False, "active": 0, "queued": 0}
        self.after_cordon = None  # override what POST /maintenance returns (race)
        self.calls = []
        self.offchan = []  # (kind, cordoned at the time, daemon snapshot)
        self.up_fails_for = set()
        self.peer_states = {}

    def now(self):
        return self.t

    def sleep(self, s):
        self.t += s

    def iw(self, *args, timeout=30.0):
        self.calls.append(("iw",) + args)
        if args[0] == "info":
            return 0, IW_INFO.replace(
                "channel 11 (2462",
                f"channel {self.channel} ({iwparse.channel_to_freq(self.channel)}",
            )
        if args[:2] == ("station", "dump"):
            out = "".join(
                f"Station 02:00:00:00:01:{i:02x} (on wlan0)\n\ttx failed:\t0\n"
                for i in range(self.n_sta)
            )
            return 0, out
        if args[:2] == ("survey", "dump"):
            self.offchan.append(("survey", self.maint["cordoned"], dict(self.maint)))
            return 0, testdata(SURVEY)
        if args[0] == "scan":
            self.offchan.append(("scan", self.maint["cordoned"], dict(self.maint)))
            return 0, testdata(SCAN)
        return 1, "unknown"

    def nmcli(self, *args, timeout=90.0):
        self.calls.append(("nmcli",) + args)
        if args[:2] == ("connection", "modify"):
            self.pending = int(args[-1])
            return 0, ""
        if "up" in args:
            if self.pending in self.up_fails_for:
                return 4, "Error: activation failed"
            moved = self.pending != self.channel
            self.channel = self.pending
            if moved and not self.follow and self.pending != getattr(self, "home", None):
                self.n_sta = 0
            elif moved:
                self.n_sta = getattr(self, "base_sta", self.n_sta)
            return 0, ""
        return 1, ""

    def http_json(self, method, url, timeout=8.0):
        self.calls.append((method, url))
        if url.endswith("/maintenance") and method == "GET":
            return dict(self.maint)
        if url.endswith("/maintenance") and method == "POST":
            self.maint["cordoned"] = True
            return dict(self.after_cordon or self.maint)
        if url.endswith("/maintenance/release"):
            self.maint["cordoned"] = False
            return dict(self.maint)
        if url.endswith("/state"):
            return self.peer_states.get(url)
        return None


def make_agent(**io_kw):
    d = tempfile.mkdtemp()
    cfg = agent.Config(
        host="hitl-rig-9",
        mode="on",
        state_dir=os.path.join(d, "state"),
        textfile_dir=d,
        ap_lock_dir=os.path.join(d, "aplock"),
        verify_stations_s=60,
        min_dwell_s=0,
        settle_s=0,
        intent_hold_s=5,
    )
    os.makedirs(cfg.ap_lock_dir)
    io = FakeIo(cfg, **io_kw)
    io.home = io.channel
    io.base_sta = io.n_sta
    a = agent.Agent(cfg, io)
    return a, io


class AgentTest(unittest.TestCase):
    def idle_for_a_while(self, a, io):
        a.tracker.observe(io.maint, io.t)
        io.t += 600

    def test_switch_ok(self):
        a, io = make_agent(channel=1, stations=2)
        self.idle_for_a_while(a, io)
        ran, result = a.gated("switch", lambda: a.switch(6, "test"))
        self.assertTrue(ran)
        self.assertEqual(result, "ok")
        self.assertEqual(io.channel, 6)
        self.assertEqual(a.state["desired_channel"], 6)
        self.assertFalse(io.maint["cordoned"])  # cordon released
        self.assertFalse(a.state["cordon_owned"])
        self.assertEqual(a.state["history"][-1]["event"], "switch_ok")

    def test_switch_rollback_when_duts_do_not_follow(self):
        a, io = make_agent(channel=1, stations=3, follow=False)
        self.idle_for_a_while(a, io)
        ran, result = a.gated("switch", lambda: a.switch(6, "test"))
        self.assertEqual(result, "rollback")
        self.assertEqual(io.channel, 1)  # back where the DUTs are
        self.assertEqual(io.n_sta, 3)
        self.assertIn("6", a.state["quarantine"])
        self.assertEqual(a.state["consecutive_failures"], 1)
        self.assertFalse(a.state["disabled"])
        self.assertFalse(io.maint["cordoned"])
        ev = a.state["history"][-1]
        self.assertEqual(ev["event"], "switch_rollback")
        self.assertTrue(ev["alert"])
        # A second failure disables switching until an operator resets it.
        io.t += 10
        a.gated("switch", lambda: a.switch(11, "test"))
        self.assertTrue(a.state["disabled"])
        self.assertIn("hitl_autochan_disabled 1", a.metrics_text())

    def test_switch_nmcli_failure_rolls_back(self):
        a, io = make_agent(channel=1, stations=1)
        io.up_fails_for = {11}
        self.idle_for_a_while(a, io)
        _, result = a.gated("switch", lambda: a.switch(11, "test"))
        self.assertEqual(result, "rollback")
        self.assertEqual(io.channel, 1)

    def test_gate_closed_while_busy(self):
        a, io = make_agent()
        io.maint = {"cordoned": False, "active": 1, "queued": 0}
        self.idle_for_a_while(a, io)
        ran, _ = a.gated("switch", lambda: self.fail("must not run"))
        self.assertFalse(ran)
        self.assertNotIn(("POST", a.cfg.daemon_url + "/maintenance"), io.calls)

    def test_gate_needs_min_idle(self):
        a, io = make_agent()
        ran, _ = a.gated("switch", lambda: self.fail("must not run"))  # idle, but only just
        self.assertFalse(ran)

    def test_gate_respects_operator_cordon(self):
        a, io = make_agent()
        io.maint = {"cordoned": True, "active": 0, "queued": 0}
        self.idle_for_a_while(a, io)
        ran, _ = a.gated("switch", lambda: self.fail("must not run"))
        self.assertFalse(ran)
        self.assertTrue(io.maint["cordoned"])  # never released someone else's cordon

    def test_cordon_race_aborts_and_releases(self):
        a, io = make_agent()
        self.idle_for_a_while(a, io)
        io.after_cordon = {"cordoned": True, "active": 1, "queued": 0}
        ran, _ = a.gated("switch", lambda: self.fail("must not run"))
        self.assertFalse(ran)
        self.assertFalse(io.maint["cordoned"])

    def test_stale_cordon_released_on_start(self):
        a, io = make_agent()
        a.state["cordon_owned"] = True
        io.maint["cordoned"] = True
        a.release_stale_cordon()
        self.assertFalse(io.maint["cordoned"])

    def test_ap_lock_held_aborts(self):
        import fcntl

        a, io = make_agent()
        fd = os.open(os.path.join(a.cfg.ap_lock_dir, "lock"), os.O_CREAT | os.O_RDWR)
        fcntl.flock(fd, fcntl.LOCK_EX)
        try:
            self.idle_for_a_while(a, io)
            _, result = a.gated("switch", lambda: a.switch(6, "test"))
            self.assertEqual(result, "aborted")
            self.assertEqual(io.channel, 1)
        finally:
            os.close(fd)

    def test_measure_updates_estimates_and_fleet_aps(self):
        a, io = make_agent()
        self.idle_for_a_while(a, io)
        ran, _ = a.gated("measure", a.measure)
        self.assertTrue(ran)
        v, w = a.est.get(1, "busy", io.t)
        self.assertAlmostEqual(v, (26 - 9) / 80)
        self.assertIsNotNone(a.est.get(6, "interference", io.t)[0])
        self.assertEqual(a.state["fleet_aps"]["amd-rig-ap"]["channel"], 6)
        text = a.metrics_text()
        self.assertIn('hitl_autochan_congestion{channel="1",metric="busy"}', text)
        self.assertIn('hitl_autochan_measurements_total{kind="scan",result="ok"} 1', text)

    def test_tick_plans_and_switches_off_a_shared_channel(self):
        a, io = make_agent(channel=1, stations=2)
        a.cfg.peers = {"hitl-rig-8": "http://hitl-rig-8:8089"}
        e = est(c1=0.1, c6=0.1, c11=0.1)
        # hitl-rig-8 shares channel 1, is on and is not eligible (busy), so we move.
        io.peer_states["http://hitl-rig-8:8089/state"] = {
            "host": "hitl-rig-8",
            "mode": "on",
            "channel": 1,
            "eligible": False,
            "estimates": e,
            "last_switch": 0,
            "quarantine": {},
            "intent": None,
            "disabled": False,
            "fleet_aps": {},
        }
        a.est.add("busy", {1: 0.1, 6: 0.1, 11: 0.1}, io.t)
        a.tick()  # first tick: idle clock starts, measurement gate still closed
        io.t += 600
        a.last_planned = 0
        a.last_measure = io.t  # skip the measurement this time
        a.tick()
        self.assertNotEqual(io.channel, 1)
        self.assertEqual(a.state["history"][-1]["event"], "switch_ok")
        self.assertIsNone(a.intent)
        self.assertTrue(os.path.exists(os.path.join(a.cfg.textfile_dir, "hitl_autochan.prom")))

    def test_observe_mode_never_switches(self):
        a, io = make_agent(channel=1)
        a.cfg.mode = "observe"
        a.cfg.peers = {"hitl-rig-8": "http://hitl-rig-8:8089"}
        io.peer_states["http://hitl-rig-8:8089/state"] = {
            "host": "hitl-rig-8",
            "mode": "observe",
            "channel": 1,
            "estimates": {},
            "fleet_aps": {},
        }
        a.tick()
        io.t += 600
        a.last_planned = 0
        a.tick()
        self.assertEqual(io.channel, 1)
        self.assertFalse(any(c[0] == "nmcli" for c in io.calls))

    def test_reapply_desired_after_reboot(self):
        a, io = make_agent(channel=11)
        a.state["desired_channel"] = 6
        a.tracker.observe(io.maint, io.t)
        io.t += 600
        a.channel = 11
        a.reapply_desired()
        self.assertEqual(io.channel, 6)

    def test_state_persists(self):
        a, io = make_agent()
        a.est.add("busy", {1: 0.4}, io.t)
        a.state["desired_channel"] = 11
        a.save()
        b = agent.Agent(a.cfg, io)
        self.assertEqual(b.state["desired_channel"], 11)
        self.assertAlmostEqual(b.est.get(1, "busy", io.t)[0], 0.4)

    def test_published_state_is_json(self):
        a, io = make_agent()
        a.tick()
        d = json.loads(json.dumps(a.published(), default=str))
        self.assertEqual(d["host"], "hitl-rig-9")
        self.assertIn("estimates", d)


class SurveyGateTest(unittest.TestCase):
    """brcmfmac's `iw survey dump` retunes the radio to every channel for 80 ms (about
    3.3 s off-channel per dump; brcmf_cfg80211_dump_survey), and a scan leaves the
    channel for seconds on any driver. Neither may ever run outside the idle gate."""

    def run_ticks(self, maint, ticks=6, step=600):
        a, io = make_agent()
        a.cfg.mode = "observe"
        io.maint = dict(maint)
        for _ in range(ticks):
            a.last_measure = 0
            a.tick()
            io.t += step
        return a, io

    def test_never_while_active(self):
        _, io = self.run_ticks({"cordoned": False, "active": 1, "queued": 0})
        self.assertEqual(io.offchan, [])

    def test_never_while_queued(self):
        _, io = self.run_ticks({"cordoned": False, "active": 0, "queued": 4})
        self.assertEqual(io.offchan, [])

    def test_never_under_an_operator_cordon(self):
        _, io = self.run_ticks({"cordoned": True, "active": 0, "queued": 0})
        self.assertEqual(io.offchan, [])

    def test_never_before_min_idle(self):
        _, io = self.run_ticks({"cordoned": False, "active": 0, "queued": 0}, ticks=3, step=30)
        self.assertEqual(io.offchan, [])

    def test_never_when_daemon_unreachable(self):
        a, io = make_agent()
        io.http_json = lambda *a_, **k: None
        for _ in range(4):
            a.last_measure = 0
            a.tick()
            io.t += 600
        self.assertEqual(io.offchan, [])

    def test_only_inside_our_cordon_when_idle(self):
        _, io = self.run_ticks({"cordoned": False, "active": 0, "queued": 0})
        self.assertTrue(io.offchan)
        for kind, cordoned, snap in io.offchan:
            self.assertTrue(cordoned, kind)
            self.assertEqual(snap["active"], 0)
        self.assertEqual({k for k, _, _ in io.offchan}, {"survey", "scan"})

    def test_aborts_when_a_reservation_wins_the_race(self):
        a, io = make_agent()
        a.tracker.observe(io.maint, io.t)
        io.t += 600
        io.after_cordon = {"cordoned": True, "active": 1, "queued": 0}
        a.last_measure = 0
        a.tick()
        self.assertEqual(io.offchan, [])


SERIAL = """\
52534365063 [net] t=15003 segs=0 ooo=0 dup=0 txr=0/0/0/0/0 txr_max=0us
52539380171 [net] t=20008 segs=600 ooo=0 dup=60 txr=400/300/90/10/0 txr_max=1us
52544373429 [net] t=25009 segs=1000 ooo=0 dup=200 txr=900/600/250/50/0 txr_max=1us
something else
52549373429 [net] t=5000 segs=100 ooo=0 dup=10 txr=100/90/10/0/0 txr_max=1us
"""


class LinkHealthTest(unittest.TestCase):
    def test_parse_serial_sums_across_counter_resets(self):
        st = linkhealth.parse_serial(SERIAL)
        self.assertEqual((st.segs, st.dup), (1100, 210))
        self.assertEqual((st.frames, st.retried, st.failed), (1000, 260, 50))
        self.assertAlmostEqual(st.dup_rate, 210 / 1100)
        self.assertAlmostEqual(st.retry_rate, 310 / 1000)

    def test_too_little_traffic(self):
        st = linkhealth.parse_serial("x [net] t=1 segs=100 dup=50 txr=10/5/5/0/0\n")
        self.assertIsNone(st.dup_rate)
        self.assertIsNone(st.retry_rate)

    def test_unit_of(self):
        self.assertEqual(
            linkhealth.unit_of(
                "d/pi_hitl_harness__live_latency_netstack__serial-c6-877188-1fa7efe25749f3a1.log"
            ),
            "c6-877188",
        )
        self.assertIsNone(linkhealth.unit_of("d/notes.txt"))

    def test_aggregate_per_rig(self):
        logs = [
            ("a__serial-c6-877188-1fa7efe25749f3a1.log", SERIAL, 10_000.0),
            ("b__serial-c6-86ff9c-0000000000000001.log", SERIAL, 11_000.0),
            (
                "c__serial-c6-107950-0000000000000002.log",
                SERIAL.replace("dup=200", "dup=0"),
                9_000.0,
            ),
            ("d__serial-c6-ffffff-0000000000000003.log", SERIAL, 9_000.0),  # unknown unit
        ]
        units = {"c6-877188": "hitl-rig-4", "c6-86ff9c": "hitl-rig-4", "c6-107950": "hitl-rig-1"}
        agg = linkhealth.aggregate(logs, units)
        self.assertEqual(set(agg), {"hitl-rig-4", "hitl-rig-1"})
        self.assertEqual(agg["hitl-rig-4"]["segs"], 2200)
        self.assertEqual(agg["hitl-rig-4"]["logs"], 2)
        self.assertAlmostEqual(agg["hitl-rig-4"]["dup"], 420 / 2200)
        self.assertEqual(agg["hitl-rig-4"]["since"], 10_000.0 - linkhealth.ATTEMPT_MAX_S)
        self.assertLess(agg["hitl-rig-1"]["dup"], agg["hitl-rig-4"]["dup"])


class IngestTest(unittest.TestCase):
    def test_ingest_attributes_to_current_channel(self):
        a, io = make_agent(channel=11)
        a.tick()
        ok, _ = a.ingest_link_health({"dup": 0.25, "retry": 0.3, "since": io.t - 600})
        self.assertTrue(ok)
        self.assertAlmostEqual(a.link.get(11, "dup", io.t)[0], 0.25)
        self.assertIn("11", a.published()["link"])
        self.assertIn('hitl_autochan_link{channel="11",metric="dup"} 0.25', a.metrics_text())

    def test_ingest_drops_samples_spanning_a_switch(self):
        a, io = make_agent(channel=11)
        a.tick()
        a.state["last_switch"] = io.t - 100
        ok, why = a.ingest_link_health({"dup": 0.25, "since": io.t - 600})
        self.assertFalse(ok)
        self.assertIn("switch", why)
        self.assertIsNone(a.link.get(11, "dup", io.t)[0])

    def test_ingest_rejects_garbage(self):
        a, io = make_agent()
        a.tick()
        self.assertFalse(a.ingest_link_health({"dup": 7, "since": io.t})[0])
        self.assertFalse(a.ingest_link_health({"since": io.t})[0])

    def test_link_health_raises_sensitivity_in_the_plan(self):
        a, io = make_agent(channel=1)
        a.cfg.radio_driver = "rtw89_8851bu_git"
        a.driver = "rtw89_8851bu_git"
        a.tick()
        a.ingest_link_health({"dup": 0.3, "retry": 0.3, "since": io.t})
        me = a.rigs()[a.cfg.host]
        self.assertEqual(me.radio, 2.0)
        self.assertGreater(model.sensitivity(me, model.Weights()), 2.0)

    def test_http_post(self):
        import urllib.request

        a, io = make_agent(channel=6)
        a.tick()
        srv = agent.serve(a, 0)
        try:
            port = srv.server_address[1]
            body = json.dumps({"dup": 0.1, "retry": 0.2, "since": io.t}).encode()
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/link-health", data=body, method="POST"
            )
            req.add_header("Content-Type", "application/json")
            with urllib.request.urlopen(req, timeout=5) as r:
                self.assertTrue(json.loads(r.read())["ok"])
        finally:
            srv.shutdown()
        self.assertAlmostEqual(a.link.get(6, "retry", io.t)[0], 0.2)


class ResolveLocalTest(unittest.TestCase):
    """Peers are <host>.local; each lookup runs in a fresh getent process because
    nss-mdns returns EBUSY for every later lookup in a process once one fails."""

    def io(self, results):
        io = agent.Io(agent.Config(host="hitl-rig-4", getent="/bin/getent"))
        calls = []

        def run(argv, timeout=30.0):
            calls.append(argv)
            return results.get(argv[-1], (2, ""))

        io.run = run
        return io, calls

    def test_local_host_rewritten_to_ipv4(self):
        io, calls = self.io({"hitl-rig-5.local": (0, "192.168.68.84   STREAM hitl-rig-5.local\n")})
        self.assertEqual(
            io.resolve_local("http://hitl-rig-5.local:8089/state"),
            "http://192.168.68.84:8089/state",
        )
        self.assertEqual(calls, [["/bin/getent", "ahostsv4", "hitl-rig-5.local"]])

    def test_dead_peer_does_not_poison_the_next(self):
        io, _ = self.io({"hitl-rig-5.local": (0, "192.168.68.84 STREAM hitl-rig-5.local\n")})
        # hitl-rig-3 is offline: getent fails, the URL is left alone (the fetch then fails)
        self.assertEqual(
            io.resolve_local("http://hitl-rig-3.local:8089/state"),
            "http://hitl-rig-3.local:8089/state",
        )
        self.assertEqual(
            io.resolve_local("http://hitl-rig-5.local:8089/state"),
            "http://192.168.68.84:8089/state",
        )

    def test_non_local_untouched(self):
        io, calls = self.io({})
        self.assertEqual(
            io.resolve_local("http://127.0.0.1:8087/maintenance"),
            "http://127.0.0.1:8087/maintenance",
        )
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
