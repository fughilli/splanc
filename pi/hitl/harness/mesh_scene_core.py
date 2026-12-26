"""mesh_scene's pure part (hitl_mesh_scene.py; docs/design/mesh-messaging.md §4): the
firmware's scene log lines parsed, and the verdict. Unit-tested in //pi/hitl/tests.

The firmware logs (scene_ffi.rs, sched_ffi.rs):

  [scene] cue id=<scene> entry=<i> effect=<id> anchor_ms=<utc ms, 0 = at once> me=<node hex>
  [sched] mesh id=0 k=<show-grid frame the cue lands on>       (on a mesh)
  [sched] applied id=0 at_ms=<device ms> due_ms=.. late_ms=.. unix_ms=<the frame's UTC ms>
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

SCENE_ID = "hitl-rock"
PUB_FX = "sc_pub"  # the rock's entry (by node)
SUB_FX = "sc_sub"  # everyone else: the topic follower
# Two members on one show grid apply on the same frame; their wall clocks (mesh-synced)
# may disagree by a few ms on top.
UNIX_SPREAD_MAX_MS = 40
LATE_JOIN_MAX_S = 60.0

_CUE = re.compile(
    r"\[scene\] cue id=(\S+) entry=(-?\d+) effect=(\S*) anchor_ms=(\d+) me=([0-9a-f]+)"
)
_MESH = re.compile(r"\[sched\] mesh id=0 k=(-?\d+)")
_APPLIED = re.compile(
    r"\[sched\] applied id=0 at_ms=(-?\d+) due_ms=(-?\d+) late_ms=(-?\d+) unix_ms=(-?\d+)"
)


@dataclass
class Cue:
    scene: str
    entry: int
    effect: str
    anchor_ms: int
    me: int


@dataclass
class Member:
    """One member's view of a cue, from its log since the cue was sent."""

    cue: Cue | None = None
    k: int | None = None
    unix_ms: int | None = None
    late_ms: int | None = None


def parse(lines: list[str], scene: str = SCENE_ID) -> Member:
    """The first cue of `scene` in `lines`, the grid frame and the applied frame after it."""
    m = Member()
    for ln in lines:
        if m.cue is None:
            c = _CUE.search(ln)
            if c and c.group(1) == scene:
                m.cue = Cue(
                    c.group(1), int(c.group(2)), c.group(3), int(c.group(4)), int(c.group(5), 16)
                )
            continue
        if m.k is None and (k := _MESH.search(ln)):
            m.k = int(k.group(1))
        if m.unix_ms is None and (a := _APPLIED.search(ln)):
            m.late_ms, m.unix_ms = int(a.group(3)), int(a.group(4))
    return m


@dataclass
class SceneRun:
    store_answers: dict = field(default_factory=dict)  # what -> {node: status}
    gateway: Member = field(default_factory=Member)
    rock: Member = field(default_factory=Member)
    late: Member = field(default_factory=Member)  # the member that rejoined after the cue
    late_join_s: float | None = None
    late_programs: list = field(default_factory=list)  # its DEVICE_LOG_MEMBER programs
    rock_node: int = 0
    resets: dict = field(default_factory=dict)

    def summary(self) -> dict:
        return {k: (v.__dict__ if isinstance(v, Member) else v) for k, v in self.__dict__.items()}


def _bad_answers(answers: dict) -> list[str]:
    return [
        f"{what}: node {n:#06x} {s}"
        for what, a in answers.items()
        for n, s in a.items()
        if s not in ("MESH_MEMBER_OK", "0")
    ]


def verdict(r: SceneRun) -> tuple[str, list[str]]:
    why = _bad_answers(r.store_answers)
    for label, m, fx, entry in (("gateway", r.gateway, SUB_FX, 1), ("rock", r.rock, PUB_FX, 0)):
        if m.cue is None:
            why.append(f"{label}: no [scene] cue line")
            continue
        if (m.cue.entry, m.cue.effect) != (entry, fx):
            why.append(
                f"{label}: took entry {m.cue.entry} ({m.cue.effect!r}), expected {entry} ({fx!r})"
            )
        if m.k is None or m.k < 0:
            why.append(f"{label}: the cue was not put on the mesh show grid (k={m.k})")
        if m.unix_ms is None:
            why.append(f"{label}: the scene's crossfade never applied")
    if r.rock.cue and r.rock.cue.me != r.rock_node:
        why.append(f"the rock logged node {r.rock.cue.me:#06x}, expected {r.rock_node:#06x}")
    if r.gateway.k is not None and r.rock.k is not None and r.gateway.k != r.rock.k:
        why.append(f"not the same frame: gateway k={r.gateway.k}, rock k={r.rock.k}")
    if r.gateway.unix_ms is not None and r.rock.unix_ms is not None:
        d = abs(r.gateway.unix_ms - r.rock.unix_ms)
        if d > UNIX_SPREAD_MAX_MS:
            why.append(f"applied {d} ms apart (wall clocks), > {UNIX_SPREAD_MAX_MS} ms")
    if r.late.cue is None:
        why.append(
            f"the rejoined member never took the scene (no [scene] cue in {LATE_JOIN_MAX_S:.0f} s)"
        )
    else:
        if (r.late.cue.entry, r.late.cue.effect) != (1, SUB_FX):
            why.append(
                f"the rejoined member took entry {r.late.cue.entry} ({r.late.cue.effect!r}), expected 1 ({SUB_FX!r})"
            )
        if r.late.cue.anchor_ms != 0:
            why.append(
                f"the rejoined member's cue was not the catch-up's (anchor {r.late.cue.anchor_ms})"
            )
        if not any(p.get("id") == SUB_FX and p.get("renders") for p in r.late_programs):
            why.append(
                f"the rejoined member's records do not show {SUB_FX} rendering: {r.late_programs}"
            )
    for label, rs in r.resets.items():
        if rs:
            why.append(f"{label} reset: {rs[:2]}")
    return ("PASS" if not why else "FAIL"), why


def result_line(v: str, r: SceneRun) -> str:
    spread = (
        abs(r.gateway.unix_ms - r.rock.unix_ms)
        if r.gateway.unix_ms is not None and r.rock.unix_ms is not None
        else None
    )
    late = f"{r.late_join_s:.1f}" if r.late_join_s is not None else "-"
    return (
        f"RESULT mesh_scene verdict={v} k_gateway={r.gateway.k} k_rock={r.rock.k} "
        f"applied_spread_ms={spread} late_gateway_ms={r.gateway.late_ms} late_rock_ms={r.rock.late_ms} "
        f"late_join_s={late}"
    )
