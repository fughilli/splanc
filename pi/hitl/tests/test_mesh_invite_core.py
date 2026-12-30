"""Unit tests for mesh_invite_core (docs/design/mesh-discovery-invite.md §13)."""

import base64
import random
import re

from mesh_invite_core import (
    GAP_CAP,
    VIA_BLE,
    ble_drops,
    ble_links,
    camp_channel,
    camp_home,
    drops_delta,
    forge_parts,
    gap_report,
    gap_second,
    inv_stats,
    invitable,
    joined_ap,
    mesh_info,
    near_rtts,
    nearby_entry,
    off_air,
    rtt_summary,
    signflip_p,
    slow_sends,
    split_windows,
    stat_delta,
    t3_gap,
    t3_v2,
    uplink_writes,
    verdict,
    verdict_ble,
    verdict_camp,
)

INV = (
    "12345 [inv] window_ms={w} held=0 heard=3 not_mine=1 stale=0 foreign={f} held_n={h} "
    "confirmed=0 bad_sig=0 accepted={a} carried=1 delivered={d}"
)
INFO = "999 [mesh] info id=3170 phase=member mesh_id=5e1f00d1 ch=11 rule_ch=11 moves=0 pwr=20"


def test_lines():
    before = inv_stats(["x", INV.format(w=1000, f=0, h=0, a=0, d=0)])
    after = inv_stats([INV.format(w=900, f=1, h=0, a=1, d=2), "noise"])
    assert after["window_ms"] == 900 and stat_delta(before, after, "accepted") == 1
    assert stat_delta(before, after, "delivered") == 2 and stat_delta({}, {}, "held_n") == 0
    i = mesh_info(["noise", INFO])
    assert (i["id"], i["mesh_id"], i["phase"]) == (0x3170, 0x5E1F00D1, "member")
    assert inv_stats([]) == {} and mesh_info([]) == {}


def test_nearby_entry():
    kh = base64.b64encode(bytes([0xAB] * 8)).decode()
    s = {
        "nearby": [
            {
                "node": 0x2222,
                "keyHash": kh,
                "nonce": 7,
                "heardBy": 0x3A41,
                "via": 1,
                "invitable": True,
            }
        ]
    }
    e = nearby_entry(s, 0x2222)
    assert e and e["key_hash"] == "ab" * 8 and e["heard_by"] == 0x3A41 and invitable(e)
    assert nearby_entry(s, 0x1111) is None and not invitable(None)
    assert not invitable(nearby_entry({"nearby": [{"node": 5}]}, 5))


def _phases(**over):
    p = {
        "form": {"formed": True},
        "nearby": {"listed": True, "invitable": True},
        "invite": {
            "stale_error": "MESH_ADMIN_STALE_NONCE",
            "error": "MESH_ADMIN_OK",
            "joined": True,
            "c_mesh_id": 5,
            "mesh_id": 5,
            "accepted": 1,
            "delivered": 2,
        },
        "control": {"sent": 8, "ok": 8},
        "foreign": {"foreign": 1, "stayed": True},
        "held": {"held": 1, "joined_unconfirmed": False, "joined_confirmed": True},
        "t3": _t3([[10.0] * 100] * 30, [[10.0] * 99 + [18.0]] * 30),
    }
    for k, v in over.items():
        p[k] = {**p[k], **v}
    return p


def _t3(quiet: list[list[float]], busy: list[list[float]]) -> dict:
    v2 = t3_v2(quiet, busy)
    v2.update({"pings_sent": 6000, "rig_samples": 6000, "rto": 0})
    return {
        "v2": v2,
        "quiet": rtt_summary([x for w in quiet for x in w], 0, 0),
        "busy": rtt_summary([x for w in busy for x in w], 0, 0),
    }


def _jitter(i: int, n: int = 100, base: float = 10.0) -> list[float]:
    """A window of quiet-looking RTTs: base +- a few ms, deterministic."""
    return [base + ((i * 7 + k * 13) % 9) * 0.5 for k in range(n)]


def test_verdict():
    ok, why = verdict(_phases(), {"a": []}, {})
    assert ok, why
    ok, why = verdict(_phases(foreign={"stayed": False}), {}, {})
    assert not ok and any("foreign" in w for w in why)
    ok, why = verdict(_phases(held={"joined_unconfirmed": True}), {"c": ["boot"]}, {"x": "E"})
    assert not ok and len(why) == 3
    ok, why = verdict(_phases(t3={"v2": {}}), {}, {})
    assert not ok and "T3 measured nothing" in why
    s = rtt_summary([], 3, 0)
    assert s["p50_ms"] is None and s["drops"] == 3


def test_t3_v2_null_passes():
    q = [_jitter(i) for i in range(30)]
    b = [_jitter(i + 100) for i in range(30)]
    g = t3_v2(q, b)
    assert g["fail"] is None and g["pairs"] == 30, g
    # One AP hiccup (a burst of late pings) in one busy window is one pair: no late fail.
    b2 = [list(w) for w in b]
    b2[7][:6] = [300.0, 250.0, 200.0, 150.0, 100.0, 50.0]
    assert t3_v2(q, b2)["fail"] is None


def test_t3_v2_late_shift_stall():
    q = [_jitter(i) for i in range(30)]
    # More late pings in most busy windows: late.
    late = [_jitter(i + 100)[:-2] + [45.0, 45.0] for i in range(30)]
    assert t3_v2(q, late)["fail"] == "late"
    # Every busy window 3.5 ms slower: shift.
    shift = [[x + 3.5 for x in _jitter(i + 100)] for i in range(30)]
    g = t3_v2(q, shift)
    assert g["fail"] == "shift" and g["shift_ms"] > 1.5
    # A 300 ms stall in 4 busy windows, none in quiet: stall (not enough pairs for late).
    st = [_jitter(i + 100) for i in range(30)]
    for i in (3, 11, 19, 27):
        st[i][50] = 400.0
    assert t3_v2(q, st)["fail"] == "stall"
    # The same stalls in 3 quiet windows too: busy 4 < quiet 3 + 3, no stall fail.
    q2 = [list(w) for w in q]
    for i in (1, 9, 17):
        q2[i][20] = 400.0
    assert t3_v2(q2, st)["fail"] is None
    ok, why = verdict(_phases(t3=_t3(q, shift)), {}, {})
    assert not ok and any(w.startswith("T3 shift") for w in why)


# The two mesh_invite failures of #2164 (runs 52394500432 and 52661829794), in seconds since T3
# began: pings of 80 ms or more over the median (time, window kind, ms over it), the boards'
# slow sends, and the gateway's `[net]` lines that count a send attempt never on the air.
FAIL_A = {
    "ev": "11.4b208 34.6q183 91.4b180 93.9b271 114.8q133 154.2q85 213.8b259 273.8q147 274.1q159"
    " 315.8q169 333.6b120 335.9b145 365.8q175 367.0q89 385.6b162 418.8b115 453.7b252 455.3b138"
    " 484.3q109 490.6b101 505.2b174 527.0q134 573.8b111 576.5b184",
    "a": [94.47, 94.55, 214.27, 284.06, 296.05, 301.32, 316.3, 394.25, 454.17],
    "others": [[335.21, 509.38], [94.97, 214.28, 454.28]],
    "net": "99.2 119.2 159.2 164.2 214.3 219.3 239.3 274.3 284.3 299.3 304.3 319.4 334.3 369.4"
    " 394.4 419.4 454.4",
}
FAIL_B = {
    "ev": "1.1q127 56.3b87 59.8b332 71.8q107 119.9q88 179.8b201 240.0b411 260.4q176 318.9b99"
    " 360.0b259 362.9b175 369.4b103 370.7b249 386.9q138 400.8b178 409.8b119 420.1q134 428.5q196"
    " 479.8b118 505.7q192 519.4b131 520.2b144 558.4b134",
    "a": [60.55, 180.52, 240.73, 253.1, 324.26, 346.75, 360.51, 370.47, 420.31, 420.71]
    + [420.88, 510.87, 540.89],
    "others": [[], [110.22]],
    "net": "14.0 59.1 64.1 124.1 149.1 184.1 244.2 254.2 289.2 304.2 319.2 324.3 329.3 364.3"
    " 374.3 384.3 409.3 424.3 454.3 509.3 514.3 524.3 544.4 574.4",
}
QUIET = {"ev": "", "a": [], "others": [[], []], "net": ""}


def _replay(run: dict, extra: list[tuple[float, str, float]] = (), net: list[float] = ()):
    """(t3_v2 result, t3_gap result) of a run rebuilt from its events: 60 windows, ABBA, median
    11 ms, each event in the window of its kind nearest to it. `extra` adds stalls."""
    ws = [(i * 10.0, "qbbq"[i % 4]) for i in range(60)]
    wins = [[(11.0, int((t + 0.2 * k) * 1e6)) for k in range(48)] for t, _ in ws]
    evs = [re.fullmatch(r"([\d.]+)([qb])(\d+)", e).groups() for e in run["ev"].split()]
    for t, c, ms in [(float(t), c, float(ms)) for t, c, ms in evs] + list(extra):
        i = min((i for i, w in enumerate(ws) if w[1] == c), key=lambda i: abs(ws[i][0] + 4.8 - t))
        wins[i].append((11.0 + ms, int(t * 1e6)))
    slow = "[loop] slow ns 60 ms: ble 0 ble_player 0 rx 5 mesh 0 join 0 tcp 0 "

    def lines(ts: list[float]) -> list[tuple[int, str]]:
        return [(int(t * 1e6), slow) for t in ts]

    nets = sorted([float(x) for x in run["net"].split()] + list(net))
    a = lines(run["a"]) + [(-1, "[net] t=1 segs=0 txr=9/9/0/0/0 txr_max=1us")]
    a += [(int(t * 1e6), f"[net] t=1 segs=0 txr=9/9/0/0/{n + 1} ") for n, t in enumerate(nets)]
    q = [w for w, (_, c) in zip(wins, ws) if c == "q"]
    b = [w for w, (_, c) in zip(wins, ws) if c == "b"]
    v2 = t3_v2([[x for x, _ in w] for w in q], [[x for x, _ in w] for w in b])
    return v2, t3_gap(v2, q, b, sorted(a), [lines(o) for o in run["others"]])


def test_gap_both_failures():
    """Both: today's rule fails, the report says all three stalls were the interference."""
    for run in (FAIL_A, FAIL_B):
        v2, g = _replay(run)
        assert v2["fail"] == "stall" and v2["stall_windows"] == [0, 3], v2
        assert g["second_known"] and g["minutes"] >= 4 and g["counts"] is False, g
        assert g["fail"] is None and len(g["would_leave_out"]) == 3, g
        assert v2["fail"] == "stall"  # the report leaves the counting verdict alone
        text = gap_report(v2, g)
        assert "today's rule (counts): FAIL (stall)" in text[0]
        assert "information only" in text[1] and "ok" in text[1]
        assert sum("would be left out" in x for x in text) == 3


def test_gap_slow_search_still_fails():
    """Stalls from a slow search (busy windows, any second, each also "never on the air") on top
    of either failure's interference, or on a run with none: both rules fail."""
    rnd = random.Random(4)
    for run in (FAIL_A, FAIL_B, QUIET):
        for _ in range(20):
            ws = rnd.sample([i for i in range(60) if i % 4 in (1, 2)], 8)
            ex = [(w * 10.0 + rnd.uniform(1, 8.5), "b", 400.0) for w in ws]
            v2, g = _replay(run, ex, [t + 2.0 for t, _, _ in ex])
            assert v2["fail"] is not None and g["fail"] is not None, (v2["fail"], g)
            assert g["stall_today"] and g["stall_new"] is not None, g


def test_gap_a_search_cannot_excuse_itself():
    # Stalls once a minute at the same second, in busy windows only, never on the air: no quiet
    # window has evidence, so the second is not known and today's rule applies unchanged.
    ex = [(t, "b", 400.0) for t in (13.0, 73.2, 253.2, 313.4, 373.4)]
    slow = {**QUIET, "a": [t + 0.1 for t, _, _ in ex]}  # its slow sends are busy windows' too
    v2, g = _replay(slow, ex, [t + 2.0 for t, _, _ in ex])
    assert v2["fail"] == "stall" and not g["second_known"] and g["fail"] == "stall"
    assert g["would_leave_out"] == []
    assert "NOT known" in gap_report(v2, g)[1]


def test_gap_cap_and_conditions():
    # A fourth busy window on the second: over the cap, fails.
    assert GAP_CAP == 3
    v2, g = _replay(FAIL_A, [(334.2, "b", 300.0)])
    assert len(g["would_leave_out"]) == 4 and g["fail"] == "too many left out", g
    # On the second, but the lamp's log counts no attempt that never got on the air: stays.
    v2, g = _replay({**FAIL_A, "net": ""})
    assert g["second_known"] and g["would_leave_out"] == [] and g["fail"] == "stall"
    # Late and shift are not touched by the report.
    late = {**v2, "fail": "late"}
    w = [[(11.0, 0), (12.0, 1000)]]
    g = t3_gap(late, w, w, [], [])
    assert g["fail"] == "late" and g["stall_today"] and g["stall_new"] is None
    assert t3_gap({"fail": "no pairs"}, [], [], [], [])["fail"] == "no pairs"


def test_gap_lines():
    ns = "[loop] slow ns {} ms: ble 0 ble_player 0 rx 5 mesh {} join {} tcp 0 "
    lines = [(1, ns.format(60, 0, 0)), (2, ns.format(60, 40, 0)), (3, ns.format(60, 0, 40))]
    lines += [(4, ns.format(39, 0, 0)), (5, ns.format(179, 0, 0))]
    assert slow_sends(lines) == [1]
    net = "[net] t=5 segs=0 txr=212/207/5/0/{} txr_max=511us"
    # The first line only sets the count; a restart (it falls) is no rise.
    assert off_air([(i, net.format(n)) for i, n in enumerate((3, 3, 4, 0, 1))]) == [2, 4]
    assert gap_second([5.0, 65.1, 125.2]) == (3, None)
    n, key = gap_second([5.0, 65.1, 125.2, 185.3, 200.0])
    assert n == 4 and key is not None


def test_signflip_p():
    assert signflip_p([0, 0, -1]) == 1.0
    assert signflip_p([1]) == 0.5
    assert signflip_p([1] * 10) == 1 / 1024


def test_split_windows_and_uplink_exclusion():
    # 2 windows of 3 pings (quiet, busy); ping 1 timed out (no sample); ping 4 lies 0.1 s
    # from a 25 ms uplink write and is left out; a 10 ms write excludes nothing.
    writes = uplink_writes(
        [
            (4_100_000, "[loop] slow ws 30 ms: in 9 B dispatch 1, reply 600 B write 25 prio 9"),
            (1_000_000, "[loop] slow ws 12 ms: in 9 B dispatch 1, reply 60 B write 10 prio 9"),
        ]
    )
    assert writes == [4_100_000]
    samples = [10.0, 11.0, 12.0, 13.0, 14.0]
    at = [0, 2_000_000, 3_000_000, 4_000_000, 5_000_000]
    idx = [0, 2, 3, 4, 5]
    q, b, left = split_windows(samples, at, idx, [("quiet", 3), ("busy", 3)], writes)
    assert q == [[10.0, 11.0]] and b == [[12.0, 14.0]] and left == 1


def _ble_phases(**over) -> dict:
    p = {
        "form": {"formed": True},
        "nearby": {
            "listed": True,
            "entry": {"key_hash": "ab" * 8, "nonce": 5, "via": VIA_BLE, "heard_by": 0x0B0B},
        },
        "invite": {
            "stale_error": "MESH_ADMIN_STALE_NONCE",
            "error": "MESH_ADMIN_OK",
            "joined": True,
            "mesh_id": 7,
            "c_mesh_id": 7,
            "delivered_by": {"a": 0, "b": 1},
            "heard_by": "0b0b",
            "b_id": "0b0b",
            "a_id": "0a0a",
        },
        "control": {"sent": 8, "ok": 8},
        "topology": {"c_ble_links": [0x0B0B]},
        "effect": {
            "c_applied_s": 1.4,
            "ctl_sent": 8,
            "ctl_ok": 8,
            "drops": {"b": (0, 0, 2), "c": (0, 0, 0)},
        },
        "time": {"agree": {"beacons": 40, "c": {"p95_abs_us": 900}}},
    }
    for k, v in over.items():
        p[k] = {**p[k], **v}
    return p


def test_verdict_ble():
    ok, why = verdict_ble(_ble_phases(), {"a": [], "b": [], "c": []}, {})
    assert ok, why
    # Listed over Wi-Fi: not the BLE leg.
    e = dict(_ble_phases()["nearby"]["entry"], via=1)
    ok, why = verdict_ble(_ble_phases(nearby={"entry": e}), {}, {})
    assert not ok and any("T1" in w for w in why)
    # The gateway delivered it, b did not (T6).
    ok, why = verdict_ble(_ble_phases(invite={"delivered_by": {"a": 1, "b": 0}}), {}, {})
    assert not ok and sum("T6" in w for w in why) == 2
    # The gateway took an invite with an old nonce (the lamp would drop it without a word).
    ok, why = verdict_ble(_ble_phases(invite={"stale_error": "MESH_ADMIN_OK"}), {}, {})
    assert not ok and any("old nonce" in w for w in why)
    # The gateway lists c (it hears c's beacon itself): fine; a stranger listing it is not.
    ok, why = verdict_ble(_ble_phases(invite={"heard_by": "0a0a"}), {}, {})
    assert ok, why
    ok, why = verdict_ble(_ble_phases(invite={"heard_by": "0c0c"}), {}, {})
    assert not ok and "T6" in why[0]
    # T4: one control lost; T5: the BLE member drifts past 5 ms.
    ok, why = verdict_ble(_ble_phases(control={"ok": 7}), {}, {})
    assert not ok and "T4" in why[0]
    ok, why = verdict_ble(
        _ble_phases(time={"agree": {"beacons": 40, "c": {"p95_abs_us": 9000}}}), {}, {}
    )
    assert not ok and "T5" in why[0]
    ok, why = verdict_ble(_ble_phases(time={"agree": {}}), {}, {})
    assert not ok and "T5" in why[0]
    # A c that camps left the AP: no beacons to compare, but it must be on b's mesh time.
    synced = {"time": {"st": "synced"}, "peers": [{"st": "synced"}]}
    camped = {"agree": {"beacons": 0}, "c_camps": True}
    ok, why = verdict_ble(_ble_phases(time={**camped, "c_time": synced}), {}, {})
    assert ok, why
    for bad in ({}, {**synced, "peers": []}, {**synced, "time": {"st": "forming"}}):
        ok, why = verdict_ble(_ble_phases(time={**camped, "c_time": bad}), {}, {})
        assert not ok and "T5" in why[0], bad
    # Beacons there: measured, camped or not.
    far = {"beacons": 40, "c": {"p95_abs_us": 9000}}
    ok, why = verdict_ble(
        _ble_phases(time={"agree": far, "c_camps": True, "c_time": synced}), {}, {}
    )
    assert not ok and "5000" in why[0]
    # The effect: too slow, never applied, a control lost, a control frame dropped.
    ok, why = verdict_ble(_ble_phases(effect={"c_applied_s": 2.6}), {}, {})
    assert not ok and "2.6 s" in why[0]
    ok, why = verdict_ble(_ble_phases(effect={"c_applied_s": None}), {}, {})
    assert not ok and "never applied" in why[0]
    ok, why = verdict_ble(_ble_phases(effect={"ctl_ok": 7}), {}, {})
    assert not ok and "7/8" in why[0]
    ok, why = verdict_ble(_ble_phases(effect={"drops": {"b": (0, 1, 0), "c": (0, 0, 0)}}), {}, {})
    assert not ok and "b dropped" in why[0]
    ok, why = verdict_ble(_ble_phases(effect={"drops": {"b": (0, 0, 0), "c": None}}), {}, {})
    assert not ok and "from c" in why[0]


def test_ble_drops():
    line = "[ble] on=1 air=0 tx=40 tx_err=0 dropped=3 drops=0/1/2 once=5 connects=1"
    assert ble_drops(line) == (0, 1, 2) and ble_drops("[ble] on=1") is None
    later = line.replace("drops=0/1/2", "drops=0/1/7")
    assert drops_delta(line, later) == (0, 0, 5) and drops_delta("", later) is None


def test_ble_links():
    s = {
        "members": [
            {"node": 1, "neighbours": [{"node": 2, "ble": False}]},
            {"node": 2, "neighbours": [{"node": 3, "ble": True}, {"node": 1}]},
            {"node": 3, "neighbours": [{"node": 2, "ble": True}]},
        ]
    }
    assert ble_links(s, 3) == [2] and ble_links(s, 1) == [] and ble_links({}, 3) == []


def test_forge_parts_fit_the_console_line():
    frame = "ab" * 154
    lines = forge_parts(frame)
    assert all(len(x) <= 127 for x in lines), [len(x) for x in lines]
    assert lines[-1].startswith("MESH FORGE INV ") and all(
        x.startswith("MESH FORGE INV+ ") for x in lines[:-1]
    )
    assert "".join(x.split(" ")[-1] for x in lines) == frame
    assert forge_parts("ab" * 10) == ["MESH FORGE INV " + "ab" * 10]


def test_near_rtts():
    # Pings (u, 40 B) every 50 ms answered by pongs (d, 58 B) 12 ms later; a push (d, 200 B)
    # and a websockets keepalive (u, 23 B) in between are not pings or pongs; the last ping's
    # pong never came (a drop).
    recs = []
    for i in range(5):
        t = 1_000_000 + i * 50_000
        recs.append((t, "u", 40))
        if i < 4:
            recs.append((t + 12_000 + i * 1000, "d", 58))
        if i == 1:
            recs += [(t + 3_000, "d", 200), (t + 20_000, "u", 23)]
    recs.sort()
    r = near_rtts(recs)
    assert r["samples_ms"] == [12.0, 13.0, 14.0, 15.0] and r["unpaired"] == 1
    assert r["idx"] == [0, 1, 2, 3]
    assert (r["up_len"], r["down_len"]) == (40, 58)
    # A pong that arrives after the next ping belongs to no ping (the harness waited no
    # longer): unpaired, not a late sample.
    r = near_rtts([(0, "u", 40), (60_000, "u", 40), (70_000, "d", 58)])
    assert r["samples_ms"] == [10.0] and r["unpaired"] == 1


def test_verdict_rig_stamps():
    # The gate compares the rig-timed windows; a rig count short of the pings the runner got
    # answers to means the stamps are not the same pings.
    t = _phases()["t3"]
    t["v2"] = {**t["v2"], "rig_samples": 5990}
    ok, why = verdict(_phases(t3=t), {}, {})
    assert not ok and any("rig stamps" in w for w in why)


def _camp_phases(**over) -> dict:
    ctl = {"sent": 8, "ok": 8}
    p = {
        "form": {"formed": True},
        "invite": {"joined": True},
        "camp": {
            "camp_lines": [
                "[wifi] mesh-only: camping on ch 1, left the AP (no AP; credentials kept)"
            ],
            "camp_ch": 1,
            "mesh_ch": 1,
            "joins_after": [],
        },
        "control": dict(ctl),
        "reboot": {"rebooted": True, "back_member": True, "joins_after": []},
        "control_reboot": dict(ctl),
        "sweep": {"found_ch": 1, "mesh_ch": 1, "joins_after": []},
        "control_sweep": dict(ctl),
    }
    for k, v in over.items():
        p[k] = {**p[k], **v}
    return p


def test_camp_lines():
    assert camp_channel(["x", "[mesh] camp: on ch 6 (mesh-only: no AP)"]) == 6
    assert camp_channel(["[wifi] mesh-only: camping on ch 11 (no AP; credentials kept)"]) == 11
    assert camp_channel(["[mesh] camp: off"]) is None
    assert camp_home("[mesh] camp: home ch 1 (found by sweep; sweeps=1 found=1 followed=0)") == 1
    assert camp_home(None) is None
    assert joined_ap("[t=1234] auth ok -> assoc")
    assert joined_ap("DHCP LEASE ACQUIRED  IP 10.0.0.5")
    assert not joined_ap("[mesh] camp: on ch 1 (mesh-only: no AP)")


def test_verdict_camp():
    ok, why = verdict_camp(_camp_phases(), {"a": [], "b": [], "c": []}, {})
    assert ok, why
    ok, why = verdict_camp(_camp_phases(camp={"joins_after": ["auth ok -> assoc"]}), {}, {})
    assert not ok and "joined the AP" in why[0]
    ok, why = verdict_camp(_camp_phases(camp={"camp_ch": 6}), {}, {})
    assert not ok and "camped on ch 6" in why[0]
    ok, why = verdict_camp(_camp_phases(reboot={"back_member": False}), {}, {})
    assert not ok and "after a reboot" in why[0]
    ok, why = verdict_camp(_camp_phases(control_sweep={"ok": 7}), {}, {})
    assert not ok and "control_sweep" in why[0]
    ok, why = verdict_camp(_camp_phases(sweep={"found_ch": None}), {}, {})
    assert not ok and "sweep" in why[0]
