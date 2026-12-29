"""mesh_effect_core (the mesh M6 `mesh_effect` HITL's pure logic): line parsing and the gate."""

from mesh_effect_core import (
    applied,
    frame_aligned,
    gw_apply,
    late_frames,
    round_ok,
    scenes,
    verdict,
)

FT = "[ft] r1000:80/80/0 w0:0/0/0 dt12 fps=80 sl=0-0"


def test_applied_and_alignment():
    a = applied(["x", "[mesh] fx applied us=1000 k=812 ms=1 load_us=4100"])
    assert a == [{"us": 1000, "k": 812, "ms": 1, "load_us": 4100}]
    ok, ks = frame_aligned({"a": a, "b": [{"k": 812}], "c": [{"k": 812}]})
    assert ok and ks == {"a": 812, "b": 812, "c": 812}
    assert not frame_aligned({"a": a, "b": [{"k": 813}]})[0]
    assert not frame_aligned({"a": a, "b": []})[0]
    assert not frame_aligned({"a": a, "b": [{"k": 812}, {"k": 900}]})[0], "loaded twice"
    assert not frame_aligned({"a": [{"k": -1}], "b": [{"k": -1}]})[0], "off the grid"


def test_scenes_and_gateway():
    s = scenes(
        [
            "[mesh] scene have op=0x80000600 blobs=1 fetch_ms=640 heap=41000 heap_min=36200",
            "[mesh] scene apply op=0x600 at=9000 staged=1 late=0 catch_up=0 skipped=0 frames=0 status=Ok code=0",
        ]
    )
    assert [x["kind"] for x in s] == ["have", "apply"]
    assert s[0]["heap_min"] == 36200 and s[1]["staged"] == 1 and s[1]["op"] == 0x600
    g = gw_apply(
        [
            "[mesh] gw share apply op=0x600 have=2/2 fetch_ms=700 at=9000 lead_ms=250 sent=1 local=staged"
        ]
    )
    assert g[0]["have_n"] == 2 and g[0]["of_n"] == 2 and g[0]["local"] == "staged"


def test_late_frames_attributed():
    lines = [
        FT,
        "[mesh] fx applied us=1 k=2 ms=3 load_us=9000",
        FT,
        "[late] n=1 max=26000 ago_ms=400",
        FT,
    ]
    assert [x["effect_load"] for x in late_frames(lines)] == [True]
    # The gateway staging a cued effect (seen in CI: one 19.5 ms frame) is a load.
    cue = [FT, "[mesh] gw cue apply op=306 at=90818 cued_ms=2575 local=staged", FT]
    cue += ["[late] n=1 max=19514 ago_ms=183"]
    assert late_frames(cue)[0]["effect_load"]
    assert not late_frames([FT, "[mesh] gw cue apply op=1 at=2 cued_ms=3 local=none", FT, cue[-1]])[
        0
    ]["effect_load"]


def test_save_excuse_needs_the_writes_own_span():
    # The late frame started at 100.0 - 0.1 = 99.9 s.
    late = (100.0, "[late] n=1 max=30000 ago_ms=100")
    # A state save logged at 100.01 that ran 126 ms (99.884 .. 100.01) covers it; one of
    # 50 ms (99.96 .. 100.01) does not.
    assert late_frames([late, (100.01, "[mesh] state saved ok us=126000")])[0]["save_us"] == 126000
    assert late_frames([late, (100.01, "[mesh] state saved ok us=50000")])[0]["save_us"] is None
    # The shared-effect persist line's own duration counts as its span too.
    lf = late_frames([(99.94, "[mesh] shared effect persisted ok 3100 B us=48000"), late])
    assert lf[0]["save_us"] == 48000
    # The writer's own [fs] wrote line excuses nothing (#1932's writes): reported with it.
    lf = late_frames([late, (101.0, "[fs] wrote /lfs/fx.pb 2880 B us=1580000")])
    assert lf[0]["save_us"] is None
    assert lf[0]["fs_write"] == {"path": "/lfs/fx.pb", "us": 1580000}
    # No time, or a save line without a duration: no excuse.
    assert (
        late_frames(["[late] n=1 max=30000 ago_ms=100", "[mesh] state saved ok us=9000000"])[0][
            "save_us"
        ]
        is None
    )
    assert late_frames([late, (100.0, "[mesh] state erased ok")])[0]["save_us"] is None


def test_late_frames_in_fs_writes_are_listed():
    from mesh_effect_core import in_fs_writes

    x = {
        "n": 1,
        "max_us": 74600,
        "save_us": None,
        "fs_write": {"path": "/lfs/fx.pb", "us": 1581101},
    }
    assert in_fs_writes({"share": {"late": {"b": [x, {**x, "fs_write": None}]}}}) == [
        {
            "phase": "share",
            "dut": "b",
            "path": "/lfs/fx.pb",
            "write_us": 1581101,
            "max_us": 74600,
            "n": 1,
        }
    ]


def test_save_excuse_has_a_limit():
    import mesh_effect_core as core

    x = {
        "n": 1,
        "max_us": core.SAVE_LATE_LIMIT_US + 1,
        "effect_load": False,
        "save_us": 9,
        "tls": False,
    }
    y = {**x, "max_us": core.SAVE_LATE_LIMIT_US}
    good = {
        "share": {"rounds": [_round()], "late": {"b": [y]}},
        "late_joiner": {"caught_up": True, "uniforms_match": True},
        "reboot": {"caught_up": True, "resets": 1},
    }
    assert verdict(good, 5.0) == (True, [])
    assert core.save_excused(good) == {
        "count": 1,
        "longest_us": core.SAVE_LATE_LIMIT_US,
        "limit_us": core.SAVE_LATE_LIMIT_US,
        "with_tls": 0,
    }
    over = {**good, "share": {"rounds": [_round()], "late": {"b": [x]}}}
    ok, why = verdict(over, 5.0)
    assert not ok and "late frame" in why[0]
    assert core.save_excused(over)["count"] == 0


def _round(**kw):
    r = {
        "round": 0,
        "effect_id": "storm0",
        "reply": "result_ready",
        "members": {"4464": "MESH_MEMBER_OK", "7442": "MESH_MEMBER_OK"},
        "duts": 3,
        "running": {"a": "storm0", "b": "storm0", "c": "storm0"},
        "aligned": True,
        "scenes": {"b": {"late": False}, "c": {"late": False}},
        "all_ms": 1200,
    }
    r.update(kw)
    return r


def test_gate():
    assert round_ok(_round())
    assert not round_ok(_round(aligned=False))
    assert not round_ok(_round(running={"a": "storm0", "b": "x", "c": "storm0"}))
    assert not round_ok(_round(members={"4464": "MESH_MEMBER_MISSING"}))
    assert not round_ok(_round(scenes={"b": {"late": True}}))
    good = {
        "share": {"rounds": [_round()], "late": {"b": [{"effect_load": True, "save_us": None}]}},
        "late_joiner": {"caught_up": True, "uniforms_match": True},
        "reboot": {"caught_up": True, "resets": 1},
    }
    assert verdict(good, 5.0) == (True, [])
    slow = {**good, "share": {"rounds": [_round(all_ms=9000)]}}
    assert not verdict(slow, 5.0)[0]
    stall = {
        **good,
        "share": {"rounds": [_round()], "late": {"c": [{"effect_load": False, "save_us": None}]}},
    }
    ok, why = verdict(stall, 5.0)
    assert not ok and "late frame" in why[0]
    reset = {**good, "share": {"rounds": [_round()], "resets": 1}}
    assert not verdict(reset, 5.0)[0]
    assert not verdict({**good, "late_joiner": {"caught_up": True, "uniforms_match": False}}, 5.0)[
        0
    ]


def test_skew_on_the_ap_clock():
    from mesh_effect_core import ap_refs, apply_skew, on_ap_clock

    ra = ap_refs(["[mt] ap tsf=5000000 rx=100000 hw=1 mesh=2 st=synced lag=3"])
    rb = ap_refs(["[mt] ap tsf=5000000 rx=900000 hw=1 mesh=2 st=synced lag=3"])
    assert on_ap_clock(ra, 150000) == 5050000
    assert on_ap_clock(ra, 100000 + 4_000_000) is None, "too far from any beacon"
    per = {"a": [{"us": 150000}], "b": [{"us": 950700}]}
    assert apply_skew(per, {"a": ra, "b": rb}) == 700
    assert apply_skew({"a": [{"us": 1}], "b": []}, {"a": ra, "b": rb}) is None


def test_save_logged_after_its_late_line():
    lines = [
        (10.0, FT),
        (10.5, "[mesh] joined epoch=1"),
        (11.0, FT),
        (12.0, "[late] n=1 max=34362 ago_ms=35"),
        (12.01, "[mesh] state saved ok us=126133"),
        (12.02, FT),
    ]
    assert late_frames(lines)[0]["save_us"] == 126133


def test_upload_decode_span_and_untimed_windows():
    lines = [
        (10.0, "[upload] kind 2 id 1: first window 1024 B"),
        (10.5, "[late] n=1 max=21000 ago_ms=57"),
        (12.0, "[late] n=1 max=21000 ago_ms=57"),
        (12.1, "[upload] MAP: 9000 B in 3 windows, decoded in 200 ms: reply 9 B (arm 2)"),
    ]
    # The window line carries no duration: excuses nothing. The decode ran 11.9 .. 12.1.
    assert [x["save_us"] for x in late_frames(lines)] == [None, 200000]


def test_tls_handshake_late_frames_are_reported_not_gated():
    lines = [
        FT,
        "*** TLS HANDSHAKE COMPLETE (TLS-ECDHE) ***",
        FT,
        "[late] n=22 max=24022 ago_ms=215",
    ]
    lf = late_frames(lines)
    assert lf[0]["tls"] and lf[0]["save_us"] is None


def test_cue_and_deck_b_phases():
    from mesh_effect_core import cue_ok, deck_b_ok

    ok = {"a": "MESH_MEMBER_OK"}
    cue = {
        "effect_id": "cue100",
        "cue_members": {"1": "MESH_MEMBER_OK", "2": "MESH_MEMBER_OK"},
        "loaded_on_cue": [],
        "switch": {
            "aligned": True,
            "k": [7],
            "codes": {"1": 0, "2": 0},
            "running": {"a": "cue100", "b": "cue100", "c": "cue100"},
            "at_err_ms": {"a": 7.0, "b": 7.0, "c": 7.0},
            "gw_cued": True,
        },
    }
    assert cue_ok(cue) == []
    assert cue_ok({**cue, "loaded_on_cue": ["b"]})
    late = {**cue, "switch": {**cue["switch"], "codes": {"1": 0, "2": 0xB011}}}
    assert "0xb011" in cue_ok(late)[0]
    assert cue_ok({**cue, "switch": {**cue["switch"], "gw_cued": False}})
    db = {
        "effect_id": "xfB",
        "share_members": ok,
        "fade_members": ok,
        "back_members": ok,
        "deck_b": {"a": "xfB", "b": "xfB"},
        "crossfade": {"b": 1.0, "c": 1.0},
        "crossfade_back": {"b": 0.0, "c": 0.0},
        "deck_a": {"a": "storm7", "b": "storm7"},
    }
    assert deck_b_ok(db) == []
    assert deck_b_ok({**db, "crossfade": {"b": 1.0, "c": 0.4}})
    assert deck_b_ok({**db, "deck_a": {"a": "storm7", "b": "xfB"}})
    assert deck_b_ok({**db, "fade_members": {"a": "MESH_MEMBER_MISSING"}})
    # Start values with the switch (D-687): every DUT runs them.
    sv = {"want": [0.75], "got": {"a": [0.75], "b": [0.75], "c": [0.75]}}
    assert cue_ok({**cue, "start_values": sv}) == []
    bad = {**sv, "got": {"a": [0.75], "b": [0.5], "c": [0.75]}}
    assert "start values" in cue_ok({**cue, "start_values": bad})[0]
    # The glides (D-685).
    good = {"members": ok, "check": {"ok": True}}
    assert deck_b_ok({**db, "glide": good, "glide_back": good}) == []
    assert deck_b_ok({**db, "glide": {**good, "check": {"ok": False}}})
    assert deck_b_ok({**db, "glide": {**good, "members": {"a": "MESH_MEMBER_MISSING"}}})


def test_late_frames_during_a_glide_are_the_crossfade():
    """Both decks shade every frame while a glide runs: its late frames are reported with it,
    not gated; one elsewhere in the phase still fails."""
    from mesh_effect_core import crossfade_lates

    x = {
        "n": 17,
        "max_us": 28116,
        "ago_ms": 603,
        "effect_load": False,
        "save_us": None,
        "tls": False,
    }
    y = {"n": 2, "max_us": 26000, "ago_ms": 50, "effect_load": False, "save_us": None, "tls": False}
    glide = {"members": {"a": "MESH_MEMBER_OK"}, "check": {"ok": True}, "late": {"b": [x]}}
    p = {"glide": glide, "glide_back": {**glide, "late": {}}}
    assert crossfade_lates(p) == {"b": [x]}
    good = {
        "share": {"rounds": [_round()], "late": {}},
        "late_joiner": {"caught_up": True, "uniforms_match": True},
        "reboot": {"caught_up": True},
    }
    ok, why = verdict({**good, "deck_b": {**p, "late": {"b": [x]}}}, 5.0)
    assert not any("late frame" in w for w in why), why
    ok, why = verdict({**good, "deck_b": {**p, "late": {"b": [x, y]}}}, 5.0)
    assert any("late frame" in w and "26000" in w for w in why), why


def test_glide_check():
    from mesh_effect_core import curve_at, glide_check

    at, dur = 10_000.0, 6000.0

    def reads(f, rtt=30.0, step=100.0, start=-300.0, end=6400.0):
        out = []
        t = at + start
        while t < at + end:
            out.append((t, t + rtt, f(t + rtt / 2)))
            t += step
        return out

    ease = lambda t: curve_at(1, (t - at) / dur)  # noqa: E731
    on = {d: reads(ease) for d in "abc"}
    r = glide_check(on, at, dur, 0.0, 1.0, 1)
    assert r["ok"], r
    assert r["a"]["inside"] >= 50 and r["a"]["back"] == 0
    # One DUT 300 ms behind (not in step): off the curve.
    late = {**on, "c": reads(lambda t: curve_at(1, (t - at - 300) / dur))}
    r = glide_check(late, at, dur, 0.0, 1.0, 1)
    assert not r["ok"] and not r["c"]["ok"] and r["a"]["ok"]
    # Steps at 10 Hz (choppy: held between steps), read every 20 ms: it repeats values.
    stepped = {
        d: reads(lambda t: curve_at(1, ((t - at) // 100 * 100) / dur), step=20.0) for d in "abc"
    }
    r = glide_check(stepped, at, dur, 0.0, 1.0, 1)
    assert r["ok"] is False and r["a"]["still"] > 0.5 * r["a"]["inside"], r["a"]
    # Steps at 2 Hz: off the curve between them, too.
    coarse = {d: reads(lambda t: curve_at(1, ((t - at) // 500 * 500) / dur)) for d in "abc"}
    assert glide_check(coarse, at, dur, 0.0, 1.0, 1)["a"]["over_tol"] > 0
    # A blip back: not monotonic.
    blip = [list(x) for x in on["b"]]
    blip[30][2] -= 0.05
    r = glide_check({**on, "b": [tuple(x) for x in blip]}, at, dur, 0.0, 1.0, 1)
    assert r["b"]["back"] >= 1 and not r["ok"]
    # A cut (no glide): the readings sit at the end at once.
    cut = {d: reads(lambda t: 1.0 if t >= at else 0.0) for d in "abc"}
    assert glide_check(cut, at, dur, 0.0, 1.0, 1)["ok"] is False
    # Too few readings inside the glide.
    few = {d: reads(ease, step=2000.0) for d in "abc"}
    assert glide_check(few, at, dur, 0.0, 1.0, 1)["ok"] is False
    # Linear, falling.
    lin = {d: reads(lambda t: 1.0 - curve_at(0, (t - at) / 3000.0), end=3400.0) for d in "abc"}
    assert glide_check(lin, at, 3000.0, 1.0, 0.0, 0)["ok"]


def _cue_switch(applied_lines, refs, at=102193):
    """The `cue` phase judged from the DUTs' own lines, as hitl_mesh_effect builds it."""
    from mesh_effect_core import apply_skew, switch_err_ms

    per = {d: applied(x) for d, x in applied_lines.items()}
    skew = apply_skew(per, refs)
    return {
        "effect_id": "cue100",
        "cue_members": {"1": "MESH_MEMBER_OK", "2": "MESH_MEMBER_OK"},
        "loaded_on_cue": [],
        "switch": {
            "aligned": all(len(v) == 1 for v in per.values())
            and skew is not None
            and skew <= 12_500,
            "codes": {"1": 0, "2": 0},
            "running": dict.fromkeys(per, "cue100"),
            "at_err_ms": switch_err_ms(per, at),
            "gw_cued": True,
        },
    }


def _fx(us, k):
    return [f"[mesh] fx applied us={us} k={k} ms={us // 1000} load_us=4000"]


REFS = {"a": [(1_000_000, 50_000_000)], "b": [(2_000_000, 50_000_000)]}


def test_cue_is_judged_by_the_frame_the_lamps_logged():
    from mesh_effect_core import cue_ok

    # The first attempt in run 52395326380: apply_at 102,193, every lamp on k=8176 (102,200),
    # its lines 300 to 490 ms late at the host. On time, so it passes.
    good = {"a": _fx(1_100_000, 8176), "b": _fx(2_100_647, 8176)}
    assert cue_ok(_cue_switch(good, REFS)) == []

    # One frame late, all together: only the instant shows it.
    late = {"a": _fx(1_112_500, 8177), "b": _fx(2_113_147, 8177)}
    assert ["first frame due" in w for w in cue_ok(_cue_switch(late, REFS))] == [True]
    # One frame early, and one lamp alone a frame late.
    assert cue_ok(_cue_switch({"a": _fx(1_087_500, 8175), "b": _fx(2_087_500, 8175)}, REFS))
    assert cue_ok(_cue_switch({**good, "b": _fx(2_113_147, 8177)}, REFS))


def test_cue_same_frame_number_on_different_time_bases_fails():
    from mesh_effect_core import cue_ok

    # Both log k=8176, but on the AP's clock b loaded 78 ms after a.
    why = cue_ok(_cue_switch({"a": _fx(1_100_000, 8176), "b": _fx(2_178_519, 8176)}, REFS))
    assert len(why) == 1 and "not on one frame" in why[0]


def test_cue_missing_or_off_grid_load_fails():
    from mesh_effect_core import cue_ok, switch_err_ms

    good = _fx(1_100_000, 8176)
    for b in ([], _fx(2_100_000, -1)):
        assert any("first frame due" in w for w in cue_ok(_cue_switch({"a": good, "b": b}, REFS)))
    assert cue_ok(_cue_switch({"a": [], "b": []}, REFS))
    # A planned instant exactly on the grid: that frame is on time, the next one is not.
    assert switch_err_ms({"a": applied(good)}, 102200) == {"a": 0.0}
    assert switch_err_ms({"a": applied(_fx(1_112_500, 8177))}, 102200) == {"a": 12.5}
