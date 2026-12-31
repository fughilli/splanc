"""mesh_gateway's analysis (mesh_gateway_core): rounds clustered on the AP reference, the
firmware's refusal and result lines, decoded MeshResults and the verdict."""

from mesh_apply_at_skew_core import ApPair, Apply
from mesh_gateway_core import (
    CONFIRMED_MIN,
    absent_reasons,
    absent_windows,
    all_ok,
    clock_errors,
    clock_reasons,
    cluster_rounds,
    devlog_verdict,
    get_device_log_frame,
    gw_results,
    member_results,
    mesh_came_on,
    metrics,
    parse_device_log,
    parse_telemetry,
    refusals,
    skew_stats,
    telemetry_verdict,
    verdict,
)


def _pairs(off: int) -> list[ApPair]:
    # A member whose clock is AP time + off, one beacon a second for 20 s.
    return [ApPair(s * 1_000_000, s * 1_000_000 + off, 0, "synced", 0) for s in range(1, 21)]


def test_rounds_cluster_by_ap_time_across_clocks():
    pairs = {"a": _pairs(0), "b": _pairs(5_000_000), "c": _pairs(-3_000_000)}
    # Three rounds 1.5 s apart; b lags 300 µs in round 2; c misses round 3.
    apps = {
        "a": [Apply(2_000_000, 10, 0), Apply(3_500_000, 30, 0), Apply(5_000_000, 50, 0)],
        "b": [Apply(7_000_100, 10, 0), Apply(8_500_300, 30, 0), Apply(10_000_000, 50, 0)],
        "c": [Apply(-1_000_000 + 50, 10, 0), Apply(500_000, 30, 0)],
    }
    cs = cluster_rounds(apps, pairs)
    assert len(cs) == 3
    s = skew_stats(cs, ["a", "b", "c"], 3)
    assert (s["measured"], s["partial"], s["same_frame"]) == (2, 1, 2)
    assert s["skew_max_us"] == 300
    assert round(cs[0].skew_us()) == 100


def test_firmware_lines():
    lines = [
        "123 [mesh] ctl refused op=1073741826 arm=27 from=1a2b (not relayed over the mesh)",
        "124 [mesh] gw result op=1073741826 n=2 ok=0 complete=1 nodes=[3c4d, 5e6f] lat_ms=[9, 12] "
        "status=[Refused, Refused] codes=[27, 27] gw=0",
    ]
    assert refusals(lines) == [{"op": 1073741826, "arm": 27, "from": "1a2b"}]
    r = gw_results(lines)[1073741826]
    assert (r["n"], r["ok"], r["complete"]) == (2, 0, True)


def test_member_results_and_verdict():
    res = {
        "members": [
            {"node": 5, "latencyMs": 9},
            {"node": 6, "status": "MESH_MEMBER_REFUSED", "code": 27},
        ]
    }
    assert member_results(res) == {5: ("MESH_MEMBER_OK", 0, 9), 6: ("MESH_MEMBER_REFUSED", 27, 0)}
    assert not all_ok(res, 2)
    assert all_ok({"members": [{"node": 5}, {"node": 6}]}, 2)
    assert not all_ok({"members": [{"node": 5}]}, 2)
    good = {
        "baseline": {"fps_min": 80},
        "gateway": {"epoch_refused": True, "fps_min": 80},
        "control": {
            "skew": {"rounds": 10, "measured": 10, "skew_max_us": 900},
            "results": {"sent": 10, "all_ok": 10},
            "fps_min": 79,
        },
        "live": {"live": {"sent": 60, "dispatched": {"b": 60, "c": 58}}},
        "refused": {
            "refused": {"by_arm": {"27": ["b", "c"]}, "dispatched": {}, "gateway_refused": True}
        },
    }
    assert verdict(good, 2) == (True, [])
    drag_ok = {
        "drag": {
            "sent": 5895,
            "replies": {"control_ack": 5888, "mesh_refused": 7},
            "refusals": {"MESH_SEND_BUSY": 7},
            "closed_at_s": None,
        }
    }
    assert verdict({**good, "drag": drag_ok}, 2) == (True, [])
    unread = {"refused": {**good["refused"]["refused"], "counters_unread": ["b"]}}
    assert "could not read the counters" in verdict({**good, "refused": unread}, 2)[1][0]
    assert verdict({**good, "deploy": {"fps_min": 30, "fps_exempt": "autoscaler"}}, 2) == (True, [])
    bad = {
        **good,
        "gateway": {"epoch_refused": False},
        "control": {
            "skew": {"rounds": 10, "measured": 8, "skew_max_us": 12_000},
            "results": {"sent": 10, "all_ok": 7},
            "fps_min": 70,
        },
        "refused": {
            "refused": {"by_arm": {"27": ["b"]}, "dispatched": {"c": 1}, "gateway_refused": False}
        },
        "ble": {"resets": 1},
        "drag": {
            "drag": {
                "sent": 100,
                "replies": {"control_ack": 90, "mesh_refused": 9, "error": 1},
                "refusals": {"MESH_SEND_BUSY": 9},
                "closed_at_s": 41.5,
            }
        },
    }
    ok, why = verdict(bad, 2)
    assert not ok
    joined = " | ".join(why)
    for needle in (
        "rounds applied",
        "skew 12.00 ms",
        "every member OK in 7/10",
        "refused by 1/2",
        "dispatched",
        "did not refuse",
        "show epoch",
        "render 70 fps",
        "1 reset",
        "control socket to the gateway closed",
        "unexpected replies to the drag",
        "9/100 drag batches refused busy",
    ):
        assert needle in joined, needle


def test_device_log_frames():
    # get_device_log{max_bytes: 1024, node: 0x1002}: key 161 = 0x8a 0x0a.
    assert get_device_log_frame(0x1002) == bytes(
        [0x8A, 0x0A, 6, 0x18, 0x80, 0x08, 0x28, 0x82, 0x20]
    )
    assert get_device_log_frame(0x1002, part=1, offset=300)[3:7] == bytes([0x08, 1, 0x10, 0xAC])
    # ServerMessage{device_log{data: "hi", next: 2, node: 0x1003 (appended by the gateway)}}.
    raw = bytes([0xEA, 0x04, 9, 0x38, 2, 0x42, 2, ord("h"), ord("i"), 0x18, 0x83, 0x20])
    assert parse_device_log(raw) == {"data": b"hi", "error": "", "next": 2, "node": 0x1003}
    err = bytes([0xEA, 0x04, 6, 0x72, 4]) + b"busy"
    assert parse_device_log(err)["error"] == "busy"
    assert parse_device_log(bytes([0xBA, 0x03, 0])) is None
    assert parse_device_log(raw[:-1]) is None


def _st(qerr: int, heard: int = 2, state: str = "synced") -> str:
    return (
        f"9 [mt] st {state} now=1 mesh=2 off=1 err=40 agree=2 conf=High rep=synced qoff=4 "
        f"qerr={qerr} spread=9 src={heard}/{heard}"
    )


def test_clocks_that_run_free_fail():
    # What three C6 on Wi-Fi logged: healthy, and with the fault of #2221.
    lines = [_st(76), _st(300_000_000, state="forming"), _st(1_055, heard=1), _st(74)]
    assert clock_errors(lines) == [76, 74]
    ok = {"a": [74] * 30, "b": [76] * 28 + [2_814] * 2}
    phases = {"gateway": {"clock_err_us": ok}, "drag": {"clock_err_us": ok}}
    assert clock_reasons(phases) == []
    assert verdict(phases, 2) == (True, [])
    bad = {"gateway": {"clock_err_us": {"a": [74] * 30, "b": [1_178] * 30, "c": [75] * 5}}}
    why = clock_reasons(bad)
    assert len(why) == 2 and "b is off by a median of 1178 us" in why[0] and "c" in why[1]
    assert not verdict(bad, 2)[0]
    assert verdict(bad, 1)[0], "two lamps: nobody has two others to compare with"


def test_device_log_verdict():
    ok = {
        "node": 0x1002,
        "quiet": {"bytes": 128, "node": 0x1002},
        "after": {"bytes": 128, "node": 0x1002},
        "sent_during_drag": 0,
        "asked_during_drag": 40,
        "busy_baseline": 2,
        "busy_with_log": 4,
    }
    assert devlog_verdict("devlog", ok) == []
    bad = dict(ok, sent_during_drag=1, busy_with_log=9, after={"bytes": 0})
    why = devlog_verdict("devlog", bad)
    assert len(why) == 3 and "went out during the drag" in why[1]


def test_commit_readback_flags_a_lost_commit_and_an_unread_dut():
    from mesh_gateway_core import commit_mismatches

    want = {1: 0.25, 2: 0.5, 0: 0.987}
    got = {
        "a": {0: 0.987, 1: 0.25, 2: 0.5},
        "b": {0: 0.987, 1: 0.2500001, 2: 0.5},
        "c": {0: 0.987, 1: 0.75, 2: 0.5},  # an older commit of slot 1 stands
        "d": {0: 0.987, 1: 0.25},
        "e": "TimeoutError()",
    }
    m = commit_mismatches(want, got)
    assert set(m) == {"c", "d", "e"}
    assert m["c"] == ["slot 1: 0.75 != last commit 0.25"]
    assert m["d"] == ["slot 2: missing (want 0.5)"]
    ok, why = verdict({"commits": {"commits": {"sent": 40, "mismatch": m, "closed_at_s": None}}}, 2)
    assert not ok and any("c lost a commit" in w for w in why)
    ok, why = verdict(
        {"commits": {"commits": {"sent": 40, "mismatch": {}, "closed_at_s": None}}}, 2
    )
    assert ok, why
    ok, why = verdict({"commits": {"commits": {"sent": 0, "mismatch": {}}}}, 2)
    assert not ok


def _commit(op, t, ms, b="MESH_MEMBER_OK", c="MESH_MEMBER_OK"):
    return {
        "op": op,
        "t": t,
        "ms": ms,
        "complete": b == c == "MESH_MEMBER_OK",
        "members": {"000b": b, "000c": c},
    }


def test_absent_member_gate():
    """ctrldrop C11: commits while a member is away report it missing (never OK, never
    complete), stop waiting for it (bounded slow ones per window), and it is waited for
    again once back; no BUSY, no socket close."""
    miss = "MESH_MEMBER_MISSING"
    windows = [
        {"kind": "ota", "node": "000b", "from": 10.0, "to": 90.0},
        {"kind": "cut", "node": "000c", "from": 100.0, "to": 125.0},
    ]
    commits = [_commit(1, 5.0, 60)]
    # The update: the commit in flight at the handoff waits its timeout, the rest settle.
    commits += [_commit(2, 10.5, 3000, b=miss)]
    commits += [_commit(10 + i, 11.0 + i, 80, b=miss) for i in range(70)]
    commits += [_commit(90, 95.0, 70)]
    # The power cut: two timeouts to detect it plus the one in flight, then settled.
    commits += [_commit(100 + i, 101.0 + i, 3000 if i < 3 else 90, c=miss) for i in range(20)]
    commits += [_commit(200, 130.0, 70)]
    judged = absent_windows(commits, windows)
    assert [
        (w["kind"], w["n"], w["slow"], w["lied"], w["unanswered"], w["back"]) for w in judged
    ] == [
        ("ota", 71, 1, [], [], 2),
        ("cut", 20, 3, [], [], 1),
    ]
    ab = {
        "sent": 7000,
        "replies": {"control_ack": 6900, "result_ready": 1, "welcome": 1},
        "refusals": {},
        "closed_at_s": None,
        "windows_judged": judged,
    }
    assert absent_reasons("absent", ab) == []
    assert verdict({"absent": {"absent": ab}}, 2) == (True, [])
    # Every way to fail it.
    lied = [_commit(300, 12.0, 80, b="MESH_MEMBER_OK")]
    slow = [_commit(400 + i, 102.0 + i, 3000, c=miss) for i in range(3)]
    lost = [{"op": 500, "t": 103.5, "ms": None, "complete": False, "members": {}}]
    never_back = [c for c in commits if c["op"] != 200]
    bad_w = absent_windows(commits + lied + slow + lost, windows)
    bad = {
        **ab,
        "refusals": {"MESH_SEND_BUSY": 3},
        "closed_at_s": 41.5,
        "replies": {"control_ack": 10, "error": 1},
        "step_errors": {"cut": "esptool failed"},
        "gw_resets": 1,
        "windows_judged": bad_w,
    }
    why = " | ".join(absent_reasons("absent", bad))
    for needle in (
        "socket to the gateway closed (41.5 s)",
        "3/7000 batches or commits refused busy",
        "unexpected replies: {'error': 1}",
        "cut did not happen: esptool failed",
        "the gateway reset 1 time(s)",
        "ota of 000b: commits [300] claimed it applied them",
        "cut of 000c: commits [500] got no result",
        "cut of 000c: 6/24 commits waited their full timeout",
    ):
        assert needle in why, (needle, why)
    gone = absent_reasons("absent", {**ab, "windows_judged": absent_windows(never_back, windows)})
    assert gone == ["absent: cut of 000c: never waited for again after it came back"]
    assert absent_reasons("absent", {**ab, "windows_judged": []}) == ["absent: no member was away"]


# firmware/player_app/telemetry_record_test.cc kGolden (layout 1, every field set).
TELEMETRY_GOLDEN = bytes.fromhex(
    "87030700bd51010042001301c8feffff640100005800000004033d000200d204e0b1ffff04100000"
    "589effff0100000000000000d4c3b2a10500000004010900dc05000015cd5b07a0d95b07cd810100"
    "b004e204a00f4f0001001100504eda020c0003000600a4010302010734120042da020000"
)


def test_telemetry_record_parses_as_the_firmware_packs_it():
    r = parse_telemetry(TELEMETRY_GOLDEN)
    assert r["sync"] == 3 and r["boot_count"] == 7 and r["q_offset_us"] == -312
    assert r["steps"] == 2 and r["last_step_us"] == -20000 and r["last_step_age_ms"] == 4100
    assert r["load_source"] == "catch_up" and r["local_look"] and r["load_age_ms"] == 1500
    assert (
        r["iv_us"] == [12000, 12500, 40000] and r["stalls_long"] == 3 and r["stall_max_ms"] == 730
    )
    assert r["reset_reason"] == 3 and r["incident_kind"] == 2
    assert parse_telemetry(TELEMETRY_GOLDEN[:100]) is None


def _tm(**over):
    base = parse_telemetry(TELEMETRY_GOLDEN)
    rec = lambda **k: dict(base, **k)  # noqa: E731
    tm = {
        "node": 0x1002,
        "baseline": base,
        "stall": {
            "ms": 800,
            "stalls_long_before": 3,
            "record": rec(stall_max_ms=812, stalls_long=4),
            "seen_s": 1.2,
        },
        "step": {
            "us": 3000,
            "steps_before": 2,
            "record": rec(steps=3, last_step_us=3000),
            "seen_s": 0.9,
        },
        "load": {
            "within_ms": 5000,
            "record": rec(load_source="app", load_age_ms=700),
            "seen_s": 1.0,
        },
        "reboot": {"boot_before": 7, "record": rec(boot_count=8, reset_reason=3), "seen_s": 0.0},
        "control_drops": {"controls_not_all_ok": 0, "a.ctl_failed": 0},
    }
    tm.update(over)
    return tm


def test_telemetry_verdict_passes_each_fault_seen_right_and_in_time():
    assert telemetry_verdict("telemetry", _tm()) == []


def test_telemetry_verdict_names_what_went_wrong():
    t = _tm()
    t["step"]["record"]["last_step_us"] = 2900  # 100 µs off
    t["stall"]["seen_s"] = 6.0
    t["reboot"]["record"]["reset_reason"] = 4
    t["control_drops"]["b.ctl_failed"] = 1
    why = " | ".join(telemetry_verdict("telemetry", t))
    assert "step never showed right" in why
    assert "stall showed after 6.0 s" in why
    assert "reboot never showed right" in why
    assert "b.ctl_failed = 1" in why
    assert telemetry_verdict("telemetry", {"node": 1, "baseline": None})[0].startswith(
        "telemetry: no telemetry"
    )


def test_metrics_report_every_change_not_only_the_logged_ones():
    phases = {
        "control": {
            "results": {"sent": 24, "all_ok": 23},
            "e2e_result_ms": {"n": 24, "max_ms": 270},
        },
        "ble": {"results": {"sent": 12, "all_ok": 12}, "e2e_result_ms": {"n": 0}},
        "live": {},
    }
    got = {(m["metric"], m["phase"]): m for m in metrics(phases)}
    assert set(got) == {
        ("control_confirmed", None),
        ("control_confirmed", "ble"),
        ("control_answer_latency", None),
    }
    c = got["control_confirmed", None]
    assert (round(c["value"], 4), c["limit"], c["n"]) == (0.9583, CONFIRMED_MIN, 24)
    assert metrics({}) == []


def test_mesh_on_counts_only_if_it_came_on_just_now():
    before = "1 [mesh] heap before_on free=43964 min=38316 largest=29172"
    after = "2 [mesh] heap after_on free=43728 min=39420 largest=30196"
    already = "3 [mesh] ok on (already)"
    assert mesh_came_on([before]) is None
    assert mesh_came_on([before, after]) == after
    assert mesh_came_on([before, already]) == already, "the end of the first answer got lost"
    assert mesh_came_on([already]) is None, "it was on all along"
