"""Adaptive per-link TX power on hardware (D-906; docs/design/mesh-discovery-invite.md §4,
HITL T7): the pure logic of hitl_mesh_txpower.py, unit-tested in
//pi/hitl/tests:test_mesh_txpower_core.

The metric is the link's per-attempt ACK rate, from the sender's `[mesh] nb` counters for
the peer (what the firmware's loop targets): attempts = ACKed + retries + 4 per given-up
frame (MESH TRIES default 4)."""

from __future__ import annotations

from dataclasses import dataclass, field

from mesh_spike_core import parse_line

TOP = 0x14
CLEAN_MAX = 0x12
# Per-attempt ACK rate (txpower::TARGET_PCT): healthy links sit at 0.95-0.96 per attempt,
# a power-independent floor (rig-2, 2026-12-20).
TARGET = 0.90
# The adaptive phase may not deliver worse than the fixed-power baseline by more than this
# (two 500-frame phases differ by ~1 point at the same power).
SLACK = 0.02


@dataclass
class LinkSample:
    """One `[mesh] nb` line's counters and power state for one peer."""

    tx_ok: int
    tx_fail: int
    retries: int
    pwr: int
    pwr_est: int
    pwr_windows: int
    pwr_changes: int
    rssi_avg: int

    @staticmethod
    def from_kv(kv: dict[str, str]) -> "LinkSample":
        return LinkSample(
            tx_ok=int(kv["tx_ok"]),
            tx_fail=int(kv["tx_fail"]),
            retries=int(kv["retries"]),
            pwr=int(kv.get("pwr", "-1")),
            pwr_est=int(kv.get("pwr_est", "-1")),
            pwr_windows=int(kv.get("pwr_windows", "0")),
            pwr_changes=int(kv.get("pwr_changes", "0")),
            rssi_avg=int(kv["rssi_avg"]),
        )


def link(lines: list[str], peer: str) -> LinkSample | None:
    """The sender's `nb` line for `peer` in one `MESH NB` reply (the last one wins)."""
    out = None
    for t in lines:
        p = parse_line(t)
        if p and p[0] == "nb" and p[1].get("id") == peer:
            try:
                out = LinkSample.from_kv(p[1])
            except (KeyError, ValueError):
                continue
    return out


def attempt_rate(before: LinkSample, after: LinkSample, tries: int = 4) -> tuple[float, int]:
    """(ACKed attempts / attempts, attempts) between two samples."""
    ok = after.tx_ok - before.tx_ok
    fail = after.tx_fail - before.tx_fail
    retries = after.retries - before.retries
    attempts = ok + retries + fail * tries
    if attempts <= 0:
        return 0.0, 0
    return ok / attempts, attempts


@dataclass
class Phase:
    name: str
    rate: float = 0.0
    attempts: int = 0
    pwr_end: int = -1
    changes: int = 0

    def row(self) -> dict:
        return {
            "phase": self.name,
            "ack_rate": round(self.rate, 4),
            "attempts": self.attempts,
            "pwr_end": f"0x{self.pwr_end:02x}" if self.pwr_end >= 0 else None,
            "changes": self.changes,
        }


@dataclass
class Result:
    fixed: Phase | None = None  # adaptive off, every frame at 0x14
    converge: Phase | None = None  # adaptive on from 0x14: the loop at work
    held: Phase | None = None  # adaptive on, settled: what the link delivers
    render_fixed: dict = field(default_factory=dict)
    render_adaptive: dict = field(default_factory=dict)
    resets: dict = field(default_factory=dict)
    errors: dict = field(default_factory=dict)


def verdict(r: Result) -> tuple[bool, list[str]]:
    why: list[str] = []
    if r.errors:
        why += [f"error {k}: {v}" for k, v in r.errors.items()]
    for label, rs in r.resets.items():
        if rs:
            why.append(f"{label} reset: {rs[0]}")
    if not (r.fixed and r.converge and r.held):
        why.append("a phase is missing")
        return False, why
    if r.fixed.attempts < 200 or r.held.attempts < 200:
        why.append(f"too few attempts (fixed {r.fixed.attempts}, held {r.held.attempts})")
    if r.converge.pwr_end >= TOP:
        why.append(f"the loop never left the top level (pwr 0x{r.converge.pwr_end:02x})")
    if r.held.pwr_end > CLEAN_MAX:
        why.append(f"settled above 0x{CLEAN_MAX:02x}: 0x{r.held.pwr_end:02x}")
    if r.held.rate < TARGET:
        why.append(f"held ACK rate {r.held.rate:.3f} < {TARGET}")
    if r.held.rate + SLACK < r.fixed.rate:
        why.append(f"adaptive delivered worse than fixed: {r.held.rate:.3f} vs {r.fixed.rate:.3f}")
    # The loop is bounded: few level changes while held.
    if r.held.changes > 4:
        why.append(f"{r.held.changes} level changes while held (flapping)")
    # Owner rule (effects keep running): render cadence must not drop with the loop on.
    fa, fb = r.render_fixed.get("fps_median"), r.render_adaptive.get("fps_median")
    if fa and fb and fb < fa * 0.9:
        why.append(f"render fps dropped {fa} -> {fb}")
    return not why, why


def markdown(r: Result, ok: bool, why: list[str]) -> str:
    rows = [p.row() for p in (r.fixed, r.converge, r.held) if p]
    out = ["## mesh_txpower (D-906, T7)", "", f"**{'PASS' if ok else 'FAIL'}**", ""]
    out.append("| phase | ACK rate | attempts | pwr at end | level changes |")
    out.append("| --- | --- | --- | --- | --- |")
    for x in rows:
        out.append(
            f"| {x['phase']} | {x['ack_rate']} | {x['attempts']} | {x['pwr_end']} | {x['changes']} |"
        )
    out += ["", f"render (fixed): {r.render_fixed}", f"render (adaptive): {r.render_adaptive}"]
    out += [f"- {w}" for w in why]
    return "\n".join(out) + "\n"
