"""Pure logic for the mesh M6 `mesh_effect` HITL (docs/design/mesh-m6.md): parsing the
firmware's effect-sharing lines and the gate. No hardware here; unit-tested in
//pi/hitl/tests:test_mesh_effect_core.
"""

from __future__ import annotations

import re

_KV = re.compile(r"(\w+)=(\S+)")
_APPLIED = re.compile(r"\[mesh\] fx applied us=(-?\d+) k=(-?\d+) ms=(-?\d+) load_us=(-?\d+)")
_SCENE = re.compile(r"\[mesh\] scene (have|apply) ")
_GW_APPLY = re.compile(r"\[mesh\] gw share apply ")
_PERSIST = re.compile(r"\[mesh\] shared effect persisted (\S+) (\d+) B us=(\d+)")


def kv(line: str) -> dict[str, str]:
    return dict(_KV.findall(line))


def _num(v: str) -> int | str:
    try:
        return int(v, 0)
    except ValueError:
        return v


def applied(lines: list[str]) -> list[dict]:
    """The render task's staged loads: {us, k (grid frame), ms, load_us}."""
    out = []
    for t in lines:
        if m := _APPLIED.search(t):
            out.append(
                {
                    "us": int(m.group(1)),
                    "k": int(m.group(2)),
                    "ms": int(m.group(3)),
                    "load_us": int(m.group(4)),
                }
            )
    return out


def scenes(lines: list[str]) -> list[dict]:
    """A member's scene lines ("have": fetched and held; "apply": applied), as dicts."""
    out = []
    for t in lines:
        if m := _SCENE.search(t):
            d = {k: _num(v) for k, v in kv(t).items()}
            d["kind"] = m.group(1)
            out.append(d)
    return out


def gw_apply(lines: list[str]) -> list[dict]:
    """The gateway's second phases: have=a/b, fetch_ms, at, local."""
    out = []
    for t in lines:
        if _GW_APPLY.search(t):
            d: dict = {k: _num(v) for k, v in kv(t).items()}
            have = str(d.get("have", "0/0")).split("/")
            d["have_n"], d["of_n"] = int(have[0]), int(have[1]) if len(have) > 1 else 0
            out.append(d)
    return out


def persists(lines: list[str]) -> list[dict]:
    return [
        {"ok": m.group(1) == "ok", "bytes": int(m.group(2)), "us": int(m.group(3))}
        for t in lines
        if (m := _PERSIST.search(t))
    ]


def frame_aligned(per_dut: dict[str, list[dict]]) -> tuple[bool, dict[str, int | None]]:
    """Every DUT loaded the shared effect exactly once, on the same grid frame k."""
    ks = {d: (a[-1]["k"] if a else None) for d, a in per_dut.items()}
    vals = set(ks.values())
    ok = None not in vals and len(vals) == 1 and all(len(a) == 1 for a in per_dut.values())
    return ok and -1 not in vals, ks


GRID_MS = 12.5  # the mesh's frame grid (firmware mesh_grid.h kGridUs)


def switch_err_ms(per_dut: dict[str, list[dict]], apply_at_ms: int) -> dict[str, float | None]:
    """How far after `apply_at_ms` each DUT switched, by the grid frame k it logged (frame k
    is k * 12.5 ms on the show clock), so a log line that reaches the host late changes
    nothing. The first frame due gives 0 .. < 12.5. None: no line, or a load off the grid."""
    return {
        d: (a[-1]["k"] * GRID_MS - apply_at_ms if a and a[-1]["k"] >= 0 else None)
        for d, a in per_dut.items()
    }


def round_ok(r: dict) -> bool:
    """One share round: the direct reply was result_ready, every member answered OK, every
    DUT runs the effect, all switched on one frame, none late."""
    return (
        r.get("reply") == "result_ready"
        and bool(r.get("members"))
        and all(s == "MESH_MEMBER_OK" for s in r["members"].values())
        and all(e == r.get("effect_id") for e in r.get("running", {}).values())
        and len(r.get("running", {})) == r.get("duts", 0)
        and bool(r.get("aligned"))
        and not any(s.get("late") for s in r.get("scenes", {}).values())
    )


def cue_ok(p: dict) -> list[str]:
    """The `cue` phase (mesh_cue, mesh-m6.md "Cue, then switch at a given time"): the held
    cue loaded nothing anywhere; the switch at an explicit apply_at loaded every DUT on one
    frame (`aligned`: the loads compared on the AP's clock), the first one due at the instant
    (`at_err_ms`, see switch_err_ms; a DUT without a value fails), none late (no 0xb011), the
    fetch skipped (the gateway's `cued_ms`), and every DUT runs it."""
    why: list[str] = []
    if p.get("cue_members") is None or any(
        v != "MESH_MEMBER_OK" for v in p["cue_members"].values()
    ):
        why.append(f"cue: members {p.get('cue_members')}")
    if p.get("loaded_on_cue"):
        why.append(f"cue: loaded on the cue (no apply_at yet): {p['loaded_on_cue']}")
    sw = p.get("switch") or {}
    if not sw.get("aligned"):
        why.append(f"cue: switch not on one frame: k={sw.get('k')} skew_us={sw.get('skew_us')}")
    if any(c for c in (sw.get("codes") or {}).values()):
        why.append(f"cue: member codes {sw.get('codes')} (0xb011 = late)")
    if any(e != p.get("effect_id") for e in (sw.get("running") or {}).values()) or not sw.get(
        "running"
    ):
        why.append(f"cue: running {sw.get('running')}")
    sv = p.get("start_values")
    if sv is not None and (
        not sv.get("got") or any(v != sv.get("want") for v in sv["got"].values())
    ):
        why.append(f"cue: start values (set_uniforms{{effect_id}} with the switch) {sv}")
    err = sw.get("at_err_ms") or {}
    if not err or any(v is None or not 0 <= v < GRID_MS for v in err.values()):
        why.append(f"cue: not on the first frame due: {err} ms off (0 .. < {GRID_MS})")
    if not sw.get("gw_cued"):
        why.append("cue: the gateway fetched again (no `gw cue apply`)")
    return why


def curve_at(curve: int, u: float) -> float:
    """SetCrossfade.curve at progress `u` (0..1): linear, ease, ease in, ease out."""
    t = min(1.0, max(0.0, u))
    if curve == 1:
        return t * t * (3 - 2 * t)
    if curve == 2:
        return t * t
    if curve == 3:
        return 1 - (1 - t) * (1 - t)
    return t


# How far off the curve a reading may be beyond its own timing uncertainty: the frame the
# glide starts on (its first frame boundary at/after the instant) and the frame a reading
# is answered on (~12.5..40 ms), and the host's view of the show clock (a few ms).
GLIDE_FRAME_MS = 45.0
GLIDE_SLACK = 0.02


def glide_check(
    samples: dict[str, list[tuple[float, float, float]]],
    at_ms: float,
    dur_ms: float,
    frm: float,
    to: float,
    curve: int,
    min_inside: int = 10,
) -> dict:
    """A crossfade glide ("xf_ramp", set_crossfade{duration_ms, curve} at apply_at) read
    back while it ran: per DUT, readings (show-clock ms sent, show-clock ms answered, the
    crossfade). Smooth and in step = every reading is on the expected curve within what
    its own round trip and a frame allow (the curve's steepest slope times that, plus
    GLIDE_SLACK), never goes back, moves between consecutive readings inside the glide
    (5..95 %; at most 10 % repeat a value: a stepped fade read faster than its steps holds
    between them), and at least `min_inside` readings fell inside it on every DUT. Returns
    {dut: {n, inside, max_err, over_tol, back, still, ok}} and ok."""
    slope = {1: 1.5, 2: 2.0, 3: 2.0}.get(curve, 1.0) * abs(to - frm) / max(dur_ms, 1.0)
    sign = 1.0 if to >= frm else -1.0
    out: dict = {}
    for d, rows in samples.items():
        err = 0.0
        worst = 0.0
        back = 0
        inside = 0
        still = 0
        prev = None
        for t_send, t_recv, x in rows:
            mid = (t_send + t_recv) / 2
            u = (mid - at_ms) / dur_ms
            if 0.05 < u < 0.95:
                inside += 1
                if prev is not None and abs(x - prev) < 1e-6:
                    still += 1
            want = frm + (to - frm) * curve_at(curve, u)
            tol = slope * ((t_recv - t_send) / 2 + GLIDE_FRAME_MS) + GLIDE_SLACK
            e = abs(x - want)
            err = max(err, e)
            worst = max(worst, e - tol)
            if prev is not None and sign * (x - prev) < -1e-3:
                back += 1
            prev = x
        ok = (
            bool(rows)
            and worst <= 0
            and back == 0
            and inside >= min_inside
            and still <= 0.1 * inside
        )
        out[d] = {
            "n": len(rows),
            "inside": inside,
            "max_err": round(err, 4),
            "over_tol": round(worst, 4),
            "back": back,
            "still": still,
            "ok": ok,
        }
    out["ok"] = bool(samples) and all(v["ok"] for k, v in out.items() if k != "ok")
    return out


def deck_b_ok(p: dict) -> list[str]:
    """The `deck_b` phase: a share onto deck B (running, unseen) reached every member, a
    relayed crossfade at one apply_at showed it everywhere, and the fade back to deck A
    did too; deck A kept its effect throughout."""
    why: list[str] = []
    for k in ("share_members", "fade_members", "back_members"):
        v = p.get(k)
        if not v or any(x != "MESH_MEMBER_OK" for x in v.values()):
            why.append(f"deck_b: {k} {v}")
    if any(e != p.get("effect_id") for e in (p.get("deck_b") or {}).values()) or not p.get(
        "deck_b"
    ):
        why.append(f"deck_b: deck B runs {p.get('deck_b')}")
    if any(x is None or x < 0.99 for x in (p.get("crossfade") or {}).values()) or not p.get(
        "crossfade"
    ):
        why.append(f"deck_b: crossfade after the fade {p.get('crossfade')}")
    if any(x is None or x > 0.01 for x in (p.get("crossfade_back") or {}).values()) or not p.get(
        "crossfade_back"
    ):
        why.append(f"deck_b: crossfade after the fade back {p.get('crossfade_back')}")
    if len(set((p.get("deck_a") or {}).values())) != 1:
        why.append(f"deck_b: deck A changed {p.get('deck_a')}")
    # The glides ("xf_ramp"): one relayed set_crossfade each, advanced per frame on every
    # DUT in step (glide_check). Absent: firmware without it (the phase didn't run them).
    for k in ("glide", "glide_back"):
        g = p.get(k)
        if g is not None and not (g.get("check") or {}).get("ok"):
            why.append(
                f"deck_b: {k} not smooth/in step: {g.get('check')} members {g.get('members')}"
            )
        if g is not None and (
            not g.get("members") or any(x != "MESH_MEMBER_OK" for x in g["members"].values())
        ):
            why.append(f"deck_b: {k} members {g.get('members')}")
    return why


def verdict(
    phases: dict[str, dict],
    max_share_s: float,
    allow_save_late: bool = True,
) -> tuple[bool, list[str]]:
    """The gate. Rounds of shared effects all pass, within `max_share_s` each; the late joiner
    and the rebooted member catch up (effect and uniforms); render never drops below the
    baseline's floor outside effect loads; no resets outside the reboot phase."""
    why: list[str] = []
    sh = phases.get("share", {})
    rounds = sh.get("rounds", [])
    if not rounds:
        why.append("no share rounds")
    for r in rounds:
        if not round_ok(r):
            why.append(f"round {r.get('round')}: {r.get('fail')}")
        elif (r.get("all_ms") or 1e9) > max_share_s * 1000:
            why.append(f"round {r.get('round')}: {r.get('all_ms')} ms to all (> {max_share_s} s)")
    lj = phases.get("late_joiner", {})
    if not lj.get("caught_up"):
        why.append(f"late joiner did not catch up: {lj.get('fail')}")
    if not lj.get("uniforms_match"):
        why.append(f"late joiner's uniforms differ: {lj.get('uniforms')}")
    bl = phases.get("ble")
    if bl is not None and not bl.get("pass"):
        why.append(f"BLE round: {bl}")
    if "cue" in phases:
        why += cue_ok(phases["cue"])
    if "deck_b" in phases:
        why += deck_b_ok(phases["deck_b"])
    rb = phases.get("reboot", {})
    if not rb.get("caught_up"):
        why.append(f"rebooted member did not catch up: {rb.get('fail')}")
    for name, p in phases.items():
        if name != "reboot" and p.get("resets"):
            why.append(f"{name}: {p['resets']} reset(s)")
        xf = crossfade_lates(p)
        for d, lates in (p.get("late") or {}).items():
            for x in lates:
                if (
                    x.get("save_us") is not None
                    and allow_save_late
                    and x.get("max_us", 0) <= SAVE_LATE_LIMIT_US
                ):
                    continue
                if x.get("effect_load") or x.get("tls"):
                    continue
                if x in xf.get(d, []):
                    continue
                why.append(f"{name}: {d} late frame(s) {x}")
    return (not why), why


def crossfade_lates(p: dict) -> dict:
    """The late frames of a phase's glides (deck_b), per DUT: while a crossfade runs both
    decks shade every frame, so a fixture at its frame budget with one effect runs over it
    until the fps autoscaler steps down. That is what any crossfade of two effects costs
    (the app's included), not mesh work: reported with the glide, not gated."""
    out: dict = {}
    for k in ("glide", "glide_back"):
        for d, lates in ((p.get(k) or {}).get("late") or {}).items():
            out.setdefault(d, []).extend(lates)
    return out


_LATE = re.compile(r"\[late\] n=(\d+) max=(\d+) ago_ms=(\d+)")
_FT_LINE = re.compile(r"\[ft\] r\d+:")
# A save that says how long it ran, among the lines today's rule counted as saves: the mesh's
# state save, a shared effect's persist (its queue time on loopTask), and an upload's decode
# (`decoded in <ms> ms`: the frame streamed back off flash). It ran from (log time -
# duration) to its log time; a late frame that started inside that span is excused (up to
# SAVE_LATE_LIMIT_US). The writer's own `[fs] wrote <path> <n> B us=<µs>` lines excuse
# NOTHING (desk 2026-12-27: those are the 1.2-1.6 s writes #1932 fixes, and a user sees
# their late frames); a late frame inside one is reported with the write (`fs_write`).
_SPAN_US = re.compile(
    r"\[mesh\] state (?:saved|erased) \S* ?us=(\d+)|\[mesh\] shared effect persisted \S+ \d+ B us=(\d+)"
)
_FS_WROTE = re.compile(r"\[fs\] wrote (\S+) (\d+) B us=(\d+)")
_SPAN_MS = re.compile(r"\[upload\] .*decoded in (\d+) ms")
# The excuse's upper limit: the longest save-time late frame a run may have. Set by a rule
# fixed before the data was read: p99 (nearest rank) of the late frames inside a write's span
# in main's full HITL runs 2026-12-13 .. run 52134734622 (that run, the 74.6 ms case,
# excluded), rounded up to 0.1 ms: n=143 frames, 64 runs, p99 128.6 ms. A save-time late
# frame above it fails. TEMPORARY: fx.pb saves on main run 1.2-1.6 s until #1932 (the
# writer's priority) lands. Once #1932 is on main and at least 30 full runs carry it, re-set
# it by the same method, downwards only; if the values do not fall, that is a finding on
# #1932, not a reason to keep this limit.
SAVE_LATE_LIMIT_US = 128_700
# A TLS server handshake (the harness opening a connection to check what a fixture runs):
# its ECDHE competes with render for the CPU. Not mesh work; reported, not gated.
_TLS = re.compile(r"TLS HANDSHAKE COMPLETE|TLS hs state ->")
# A load: an applied effect, or the gateway staging the cued one (`gw cue apply
# local=staged`: lm_fx_stage prepares it under the player mutex, which the render task
# waits on for that frame).
_LOAD = re.compile(
    r"\[mesh\] fx applied |\[mesh\] scene apply .*staged=0|\[mesh\] gw share apply .*local=now"
    r"|\[mesh\] gw cue apply .*local=staged"
)


def write_spans(lines: list) -> list[tuple[float, float, int]]:
    """(start s, end s, duration µs) of every timed flash write in `lines` ((t, text) pairs;
    a line with no time is no span)."""
    out = []
    for item in lines:
        t, text = item if isinstance(item, tuple) else (None, item)
        if t is None:
            continue
        if m := _SPAN_US.search(text):
            us = int(next(g for g in m.groups() if g is not None))
        elif m := _SPAN_MS.search(text):
            us = int(m.group(1)) * 1000
        else:
            continue
        out.append((t - us / 1e6, t, us))
    return out


def fs_spans(lines: list) -> list[tuple[float, float, str, int]]:
    """(start s, end s, path, duration µs) of the writer's `[fs] wrote` lines (reported only)."""
    out = []
    for item in lines:
        t, text = item if isinstance(item, tuple) else (None, item)
        if t is not None and (m := _FS_WROTE.search(text)):
            us = int(m.group(3))
            out.append((t - us / 1e6, t, m.group(1), us))
    return out


def late_frames(lines: list) -> list[dict]:
    """The firmware's `[late]` windows (a render-start interval over 1.5 frame periods),
    attributed: `effect_load` when an effect was loaded in that [ft] window or the one before
    (the load itself: any effect switch, mesh or not, costs its frame); `save_us` (the
    write's duration) when a timed flash write's own span (log time - duration .. log time)
    covers the late frame's start (log time - ago_ms): a littlefs write stalls the chip.
    A write line without a duration, or a line without a time, excuses nothing. Lines are
    (rig-clock s, text) pairs; plain strings carry no time. Unattributed late frames are
    what effect sharing must never cause (transfers, hashing, scenes)."""
    spans = write_spans(lines)
    fss = fs_spans(lines)
    out: list[dict] = []
    cur = {"load": False, "tls": False}
    prev = dict(cur)
    for item in lines:
        t, text = item if isinstance(item, tuple) else (None, item)
        if _LOAD.search(text):
            cur["load"] = True
        if _TLS.search(text):
            cur["tls"] = True
        if _FT_LINE.search(text):
            prev, cur = cur, {"load": False, "tls": False}
        elif _LOAD.search(text):
            # A load logged after the [late] line of its window, before the next [ft].
            for x in reversed(out):
                if x.get("_win") != id(prev):
                    break
                x["effect_load"] = True
        elif m := _LATE.search(text):
            ago = int(m.group(3))
            at = None if t is None else t - ago / 1000.0
            cover = [s for s in spans if at is not None and s[0] <= at <= s[1]]
            fsw = [f for f in fss if at is not None and f[0] <= at <= f[1]]
            out.append(
                {
                    "n": int(m.group(1)),
                    "max_us": int(m.group(2)),
                    "ago_ms": ago,
                    "effect_load": prev["load"] or cur["load"],
                    "save_us": max(s[2] for s in cover) if cover else None,
                    "tls": prev["tls"] or cur["tls"],
                    "fs_write": {"path": fsw[0][2], "us": fsw[0][3]} if fsw else None,
                    "_win": id(prev),
                }
            )
    for x in out:
        x.pop("_win", None)
    return out


def in_fs_writes(phases: dict[str, dict]) -> list[dict]:
    """Every late frame that started inside an `[fs] wrote` span (not excused): phase, DUT,
    file, write duration and frame length. The cause of those retries until #1932."""
    return [
        {
            "phase": name,
            "dut": d,
            "path": x["fs_write"]["path"],
            "write_us": x["fs_write"]["us"],
            "max_us": x["max_us"],
            "n": x.get("n", 1),
        }
        for name, p in phases.items()
        for d, lates in (p.get("late") or {}).items()
        for x in lates
        if x.get("fs_write")
    ]


def save_excused(phases: dict[str, dict]) -> dict:
    """The late frames excused as save-time (inside a write's span, at most the limit):
    count and the longest, over every phase and DUT."""
    xs = [
        x
        for p in phases.values()
        for lates in (p.get("late") or {}).values()
        for x in lates
        if x.get("save_us") is not None and x.get("max_us", 0) <= SAVE_LATE_LIMIT_US
    ]
    return {
        "count": sum(x.get("n", 1) for x in xs),
        "longest_us": max((x["max_us"] for x in xs), default=0),
        "limit_us": SAVE_LATE_LIMIT_US,
        # Excused frames that also overlapped a TLS handshake (the next re-set can tell the
        # two causes apart).
        "with_tls": sum(x.get("n", 1) for x in xs if x.get("tls")),
    }


_AP = re.compile(r"\[mt\] ap tsf=(\d+) rx=(-?\d+)")


def ap_refs(lines: list[str]) -> list[tuple[int, int]]:
    """(device µs, AP TSF µs) of the rig AP's beacons as this DUT heard them (`[mt] ap`):
    every DUT hears one beacon at the same instant, so they map device time onto one clock."""
    return [(int(m.group(2)), int(m.group(1))) for t in lines if (m := _AP.search(t))]


def on_ap_clock(refs: list[tuple[int, int]], us: int, max_gap_us: int = 3_000_000) -> int | None:
    """Device time `us` on the AP's clock, from the beacon heard nearest to it."""
    best = min(refs, key=lambda r: abs(r[0] - us), default=None)
    if best is None or abs(best[0] - us) > max_gap_us:
        return None
    return best[1] + (us - best[0])


def apply_skew(
    per_dut: dict[str, list[dict]], refs: dict[str, list[tuple[int, int]]]
) -> int | None:
    """The spread (µs) of the DUTs' effect loads on the AP clock (None: not measurable)."""
    ts = []
    for d, a in per_dut.items():
        if not a:
            return None
        t = on_ap_clock(refs.get(d, []), a[-1]["us"])
        if t is None:
            return None
        ts.append(t)
    return max(ts) - min(ts) if ts else None
