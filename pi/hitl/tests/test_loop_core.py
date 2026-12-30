"""loop_core: the serial-log parsers, the boundary schedule, the on-time bound, and the
verdict over the loop / after_reset phases."""

from __future__ import annotations

import loop_core as core

T0 = 1_700_042_400 - 36000  # the UTC midnight before 10:00:00Z
A = (T0 + 36000) * 1000.0  # the anchor, 10:00:00Z
LOG = """\
10:00:00.500Z [loop] play id=1 anchor_ms=1700042400000 uptime=0
10:00:01.000Z [ft] r84:11970/12000/12040 w84:1/1/1 dt12 fps=80 sl=11-11
10:00:20.012Z [loop] boundary id=1 idx=1 late_ms=0 unix_ms=1700042420012
10:00:23.020Z [loop] xf_done id=1 idx=1 ms=3008 lag_ms=12
10:00:30.000Z [ft] r84:11970/12000/12040 w84:1/1/1 dt12 fps=80 sl=11-11
10:00:40.008Z [loop] boundary id=1 idx=2 late_ms=0 unix_ms=1700042440008
10:00:41.020Z [loop] xf_done id=1 idx=2 ms=1012 lag_ms=4
10:00:50.000Z [loop] play id=1 anchor_ms=1700042400000 uptime=0
10:00:52.000Z [ft] r84:11970/12000/12040 w84:1/1/1 dt12 fps=80 sl=11-11
10:00:58.900Z [loop] stage id=1 idx=0 in_ms=2000 deck=0
10:00:59.510Z [loop] move id=1 idx=0 by_ms=-893 in_ms=497
10:01:00.010Z [loop] boundary id=1 idx=0 late_ms=0 unix_ms=1700042460010
10:01:01.020Z [loop] xf_done id=1 idx=0 ms=1004 lag_ms=180
"""
PHASES = {"loop": (T0 + 36000, T0 + 36045), "after_reset": (T0 + 36050, T0 + 36062)}


def good() -> core.Report:
    rep = core.Report(anchor_ms=A, durations_s=[20, 20, 20], fades_ms=[1000, 3000, 1000])
    rep.clock_err_ms = 12.0
    rep.expect_before = [(1, A + 20000), (2, A + 40000)]
    rep.expect_after = [(0, A + 60000)]
    rep.boundary_lines = core.boundaries(LOG)
    rep.xf_lines = core.xf_done(LOG)
    rep.play_lines = core.plays(LOG)
    rep.moves = core.moves(LOG)
    rep.after_reset_entry = rep.after_reset_expected = 2
    rep.effect_ids = ["a", "b", "c"]
    rep.after_reset_effect = "c"
    rep.per_phase = core.frames(LOG, PHASES)
    return rep


def test_parsers():
    b = core.boundaries(LOG)
    assert [(x.idx, x.late_ms) for x in b] == [(1, 0), (2, 0), (0, 0)]
    assert b[0].unix_ms == 1_700_042_420_012
    assert core.xf_done(LOG) == [(1, 1, 3008), (1, 2, 1012), (1, 0, 1004)]
    assert core.moves(LOG) == [(1, 0, -893)]
    assert core.plays(LOG) == [(1, 1_700_042_400_000, 0)] * 2


def test_schedule_and_entry_at():
    assert core.schedule(0, [20, 30, 10]) == [
        (1, 20000.0),
        (2, 50000.0),
        (0, 60000.0),
        (1, 80000.0),
        (2, 110000.0),
    ]
    assert [core.entry_at(0, [20, 30, 10], t) for t in (0, 19999, 20000, 59999, 60000, 125000)] == [
        0,
        0,
        1,
        2,
        0,
        0,
    ]


def test_on_time_bounds():
    assert core.on_time(1012, 1000, 5)[0]
    assert core.on_time(990, 1000, 5)[0]
    assert not core.on_time(1100, 1000, 5)[0]
    assert not core.on_time(950, 1000, 5)[0]


def test_good_run_passes():
    assert core.verdict(good()) == ("PASS", [])


def test_late_boundary_fails():
    rep = good()
    rep.boundary_lines[1].unix_ms += 200
    v, why = core.verdict(rep)
    assert v == "FAIL" and any("entry 2" in w for w in why)


def test_missing_boundary_fails():
    rep = good()
    rep.boundary_lines = rep.boundary_lines[:1]
    v, why = core.verdict(rep)
    assert v == "FAIL" and any("no boundary to entry 2" in w for w in why)


def test_a_boundary_left_behind_by_the_clock_fails():
    # #2470: planned on the slow clock, it came 0.9 s late.
    rep = good()
    rep.moves = []
    rep.boundary_lines[2].unix_ms += 888
    v, why = core.verdict(rep)
    assert v == "FAIL" and len(why) == 2, why
    assert "+898 ms from its instant" in why[0] and "did not move" in why[1]
    # On time, but not planned before the clock was put right: that proves nothing.
    rep = good()
    rep.moves = []
    assert core.verdict(rep)[0] == "FAIL"


def test_wrong_crossfade_fails():
    rep = good()
    rep.xf_lines[0] = (1, 1, 1000)
    v, why = core.verdict(rep)
    assert v == "FAIL" and any("crossfade to entry 1" in w for w in why)


def test_crossfade_is_held_to_a_frame():
    # A glide that ran 150 ms long fails (it once passed as the loop task's lag).
    rep = good()
    rep.xf_lines[2] = (1, 0, 1150)
    v, why = core.verdict(rep)
    assert v == "FAIL" and any("crossfade to entry 0" in w for w in why)
    rep.xf_lines[2] = (1, 0, 1040)
    assert core.verdict(rep)[0] == "PASS"


def test_reset_on_the_wrong_entry_fails():
    rep = good()
    rep.after_reset_entry = 0
    assert core.verdict(rep)[0] == "FAIL"
    rep = good()
    rep.play_lines = rep.play_lines[:1]
    v, why = core.verdict(rep)
    assert v == "FAIL" and any("did not resume" in w for w in why)


def test_late_frames_or_no_render_fail():
    rep = good()
    rep.per_phase["loop"]["late"] = [{"t": 1.0, "n": 2}]
    assert core.verdict(rep)[0] == "FAIL"
    rep = good()
    rep.per_phase["after_reset"]["ft"] = 0
    assert core.verdict(rep)[0] == "FAIL"
