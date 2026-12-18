"""Pure logic for the `mesh_loop_sync` HITL (docs/design/loop-mode.md "On a mesh"): a group's
loop, written once through the gateway, steps on the same show-grid frame on both DUTs; a
member rebooted mid-run comes back on the entry the time says and is on the shared frame
again from the next boundary.

Observables, per DUT serial log:
- `[loop] boundary id= idx= late_ms= unix_ms=`: a boundary's glide started (loop_ffi.rs);
- `[mt] apply us= k= ms=`: the frame it started on, on the show epoch's grid (the dev mesh
  image logs every scheduled change it applies; the boundary's internal frame is one, logged
  just before its boundary line);
- `[loop] play id= anchor_ms= uptime=`: a run started, or resumed from its record at boot.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from loop_core import Boundary, boundaries, on_time, plays

_APPLY_K = re.compile(r"\[mt\] apply us=(-?\d+) k=(-?\d+)")
_BOUNDARY_LINE = re.compile(r"\[loop\] boundary ")
# A boundary on two DUTs: the same entry within this of each other (UTC ms).
PAIR_MS = 5000.0
MESH_OK = ("MESH_MEMBER_OK", 0, "0", None)
# A rebooted member is gated again from this long after its reset: its boot, Wi-Fi, the
# mesh's session and the mesh clock's refresh (30 s) to the member.
REJOIN_MS = 75_000.0


def boundary_frames(lines: list[str]) -> list[tuple[Boundary, int | None]]:
    """Each `[loop] boundary` with the grid frame k of the `[mt] apply` just before it (None
    if there is none since the previous boundary)."""
    out: list[tuple[Boundary, int | None]] = []
    k: int | None = None
    for ln in lines:
        m = _APPLY_K.search(ln)
        if m:
            k = int(m[2])
            continue
        if _BOUNDARY_LINE.search(ln):
            bs = boundaries(ln)
            if bs:
                out.append((bs[0], k))
            k = None
    return out


def find(bs: list[tuple[Boundary, int | None]], idx: int, target_ms: float):
    """The boundary onto entry `idx` nearest `target_ms` (within PAIR_MS), or None."""
    near = [b for b in bs if b[0].idx == idx and abs(b[0].unix_ms - target_ms) <= PAIR_MS]
    return min(near, key=lambda b: abs(b[0].unix_ms - target_ms)) if near else None


@dataclass
class Report:
    anchor_ms: float = 0.0
    durations_s: list[int] = field(default_factory=list)
    gw_err_ms: float = 0.0
    member_err_ms: float = 0.0
    # The mesh_send results (store shares, set_loop pages, play): name -> pushed result.
    fanout: dict[str, dict] = field(default_factory=dict)
    # The boundaries the harness waited through: (entry, UTC ms).
    expected: list[tuple[int, float]] = field(default_factory=list)
    # When the member was rebooted (UTC ms; 0: not rebooted).
    reboot_ms: float = 0.0
    # Per DUT ("gw", "member"): its boundaries with their frames, and its play lines.
    frames: dict[str, list] = field(default_factory=dict)
    plays: dict[str, list] = field(default_factory=dict)
    render: dict[str, dict] = field(default_factory=dict)
    late: dict[str, list[dict]] = field(default_factory=dict)


def member_statuses(result: dict | None) -> list:
    return [m.get("status") for m in (result or {}).get("members") or []]


def verdict(rep: Report) -> tuple[str, list[str]]:
    """PASS:
    - every store share, set_loop page and the play reached the member (mesh_send: OK);
    - every boundary started on both DUTs on time (vs the harness's UTC) and on the SAME
      show-grid frame;
    - the rebooted member resumed its run from the record (a `[loop] play` at the same
      anchor after the reboot) and was on the shared frame for every boundary from the
      first one REJOIN_MS after its reset;
    - render ran on both, with no late frame a flash write, an effect load or TLS did not
      explain, while the loop ran (the harness hands in the run's lines only: the setup's
      store and loop writes stall the chip by design; the member's reset is left out)."""
    why: list[str] = []
    for name, r in rep.fanout.items():
        st = member_statuses(r)
        if not st or any(s not in MESH_OK for s in st):
            why.append(f"{name}: {r or 'no result'}")
    rejoin_ms = rep.reboot_ms + REJOIN_MS if rep.reboot_ms else 0.0
    shared = 0
    for idx, target in rep.expected:
        ks = {}
        for label in ("gw", "member"):
            if label == "member" and rep.reboot_ms and rep.reboot_ms - 2000 <= target < rejoin_ms:
                continue  # rebooting, or before its clock came back over the mesh
            b = find(rep.frames.get(label, []), idx, target)
            if b is None:
                why.append(f"{label}: no boundary onto entry {idx} at {target:.0f}")
                continue
            err = rep.gw_err_ms if label == "gw" else max(rep.gw_err_ms, rep.member_err_ms)
            ok, msg = on_time(b[0].unix_ms, target, err)
            if not ok:
                why.append(f"{label}: boundary onto entry {idx} {msg}")
            if b[1] is None:
                why.append(
                    f"{label}: boundary onto entry {idx} at {target:.0f}: no `[mt] apply` frame"
                )
            else:
                ks[label] = b[1]
        if len(ks) == 2:
            if ks["gw"] != ks["member"]:
                why.append(f"boundary onto entry {idx} at {target:.0f}: frames {ks}")
            else:
                shared += 1
    if not rep.expected:
        why.append("no boundary was waited for")
    if rep.reboot_ms:
        back = [p for p in rep.plays.get("member", []) if p[1] == round(rep.anchor_ms)]
        if len(back) < 2:
            why.append(
                f"member: the run did not resume from its record ({rep.plays.get('member')})"
            )
        after = [t for _, t in rep.expected if t >= rejoin_ms]
        if not after:
            why.append("no boundary after the rebooted member rejoined")
    for label in ("gw", "member"):
        r = rep.render.get(label) or {}
        if not r.get("windows"):
            why.append(f"{label}: no [ft] line: render not running")
        bad = [
            x
            for x in rep.late.get(label, [])
            if x.get("save_us") is None and not x.get("effect_load") and not x.get("tls")
        ]
        if bad:
            why.append(
                f"{label}: {sum(x['n'] for x in bad)} late frame(s) not from a flash write, load or TLS"
            )
    return ("PASS" if not why else "FAIL"), why


__all__ = ["Report", "boundary_frames", "find", "plays", "verdict"]
