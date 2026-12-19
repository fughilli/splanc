"""mesh_loop_sync_core: the boundary/frame pairing and the verdict."""

import mesh_loop_sync_core as core
from loop_core import schedule

ANCHOR = 1_797_000_000_000
DUR = [20, 20, 20]


def log(boundaries, k0=5000, skip=()):
    """A DUT log: an `[mt] apply` then a `[loop] boundary` per (entry, unix ms)."""
    out = ["[ft] r35:1/2/3 w35:1/2/3 dt29 fps=35 sl=1-2"]
    for n, (idx, t) in enumerate(boundaries):
        if n not in skip:
            out.append(f"[mt] apply us={n * 20_000_000} k={k0 + n * 600} ms={n * 20_000}")
        out.append(f"[loop] boundary id=1 idx={idx} late_ms=3 unix_ms={int(t) + 3}")
        out.append("[ft] r35:1/2/3 w35:1/2/3 dt29 fps=35 sl=1-2")
    return out


def rep(member_k0=5000, member_skip=(), reboot_ms=0.0, member_plays=2):
    exp = schedule(ANCHOR, DUR, 3)
    r = core.Report(anchor_ms=ANCHOR, durations_s=DUR, gw_err_ms=5, member_err_ms=8)
    r.expected = exp
    r.fanout = {"play": {"members": [{"node": 1, "status": "MESH_MEMBER_OK"}]}}
    r.reboot_ms = reboot_ms
    for label, k0, skip in (("gw", 5000, ()), ("member", member_k0, member_skip)):
        lines = log(exp, k0, skip)
        r.frames[label] = core.boundary_frames(lines)
        r.render[label] = {"windows": 1}
        r.late[label] = []
    r.plays = {"gw": [(1, ANCHOR, 0)], "member": [(1, ANCHOR, 0)] * member_plays}
    return r


def test_pairs_each_boundary_with_the_frame_before_it():
    fs = core.boundary_frames(log([(1, ANCHOR + 20_000), (2, ANCHOR + 40_000)], skip=(1,)))
    assert [(b.idx, k) for b, k in fs] == [(1, 5000), (2, None)]
    assert core.find(fs, 2, ANCHOR + 40_500)[0].idx == 2
    assert core.find(fs, 2, ANCHOR + 60_000) is None


def test_pass_on_one_frame():
    assert core.verdict(rep()) == ("PASS", [])


def test_different_frames_fail():
    v, why = core.verdict(rep(member_k0=5001))
    assert v == "FAIL" and any("frames" in w for w in why)


def test_a_member_refusing_fails():
    r = rep()
    r.fanout["store __loop_a"] = {
        "members": [{"node": 1, "status": "MESH_MEMBER_FAILED", "code": 0xB021}]
    }
    v, why = core.verdict(r)
    assert v == "FAIL" and "store __loop_a" in why[0]


def test_reboot_window_is_not_gated_but_the_resume_is():
    # The member misses the boundaries around its reset (no lines there), then is back.
    reboot = ANCHOR + 70_000
    exp = schedule(ANCHOR, DUR, 3)
    gone = {n for n, (_, t) in enumerate(exp) if reboot - 2000 <= t < reboot + core.REJOIN_MS}
    r = rep(reboot_ms=reboot)
    lines = [
        ln
        for n, (i, t) in enumerate(exp)
        if n not in gone
        for ln in log([(i, t)], 5000 + n * 600)[1:]
    ]
    r.frames["member"] = core.boundary_frames(lines)
    assert core.verdict(r) == ("PASS", [])
    # ... but it must have resumed from its record.
    r.plays["member"] = [(1, ANCHOR, 0)]
    v, why = core.verdict(r)
    assert v == "FAIL" and "record" in why[0]


def test_late_frames_and_no_render_fail():
    r = rep()
    r.late["member"] = [{"n": 2, "save_us": None}]
    r.render["gw"] = {}
    v, why = core.verdict(r)
    assert v == "FAIL" and len(why) == 2
