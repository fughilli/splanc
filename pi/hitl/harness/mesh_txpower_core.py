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
# The adaptive phase may not deliver worse than the fixed-power reference by more than this,
# and only a gap the paired blocks show beyond noise counts (T_CRIT). The reference is fixed
# 0x14 measured in blocks interleaved with the held phase's: the channel's ACK rate drifts by
# several points from one 10 s phase to the next (other rigs and tests share it), so a
# baseline measured a minute earlier is not a reference. main 5b661cbf, 2026-12-24: held
# 0.910-0.940 vs a baseline of 0.958-0.964, 3 of 3 attempts, while the rigs' TX cap (WIFI
# TXATTEN 20, power byte 0x04) sent both phases at the same power; interleaved on the same
# pairs, 0x08 and 0x14 delivered 0.966 / 0.963 with the cap lifted, 0.963 / 0.961 with it.
SLACK = 0.02
# One-sided 1 % Student t critical values by degrees of freedom (pairs - 1): a link that
# delivers the same at both powers fails the gap check in <= 1 % of runs.
T_CRIT = {
    1: 31.82,
    2: 6.965,
    3: 4.541,
    4: 3.747,
    5: 3.365,
    6: 3.143,
    7: 2.998,
    8: 2.896,
    9: 2.821,
    10: 2.764,
    11: 2.718,
    12: 2.681,
    13: 2.650,
    14: 2.624,
    15: 2.602,
}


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
class Pair:
    """One interleaved block pair of the held phase: (ACKed, attempts) with the loop on, and
    with every frame at 0x14."""

    held_ok: int
    held_attempts: int
    ref_ok: int
    ref_attempts: int


def paired_gap(pairs: list[Pair]) -> tuple[float, float, float]:
    """(pooled reference rate - pooled held rate, the standard error of the mean per-pair gap,
    its t statistic) over the pairs that have attempts on both sides. The t statistic is 0
    with fewer than 2 pairs, and infinite when every pair shows the same positive gap."""
    ps = [p for p in pairs if p.held_attempts > 0 and p.ref_attempts > 0]
    if not ps:
        return 0.0, 0.0, 0.0
    held = sum(p.held_ok for p in ps) / sum(p.held_attempts for p in ps)
    ref = sum(p.ref_ok for p in ps) / sum(p.ref_attempts for p in ps)
    gap = ref - held
    if len(ps) < 2:
        return gap, 0.0, 0.0
    d = [p.ref_ok / p.ref_attempts - p.held_ok / p.held_attempts for p in ps]
    mean = sum(d) / len(d)
    var = sum((x - mean) ** 2 for x in d) / (len(d) - 1)
    se = (var / len(d)) ** 0.5
    if se == 0.0:
        return gap, 0.0, float("inf") if mean > 0 else 0.0
    return gap, se, mean / se


@dataclass
class Result:
    fixed: Phase | None = None  # adaptive off, every frame at 0x14
    converge: Phase | None = None  # adaptive on from 0x14: the loop at work
    held: Phase | None = None  # adaptive on, settled: what the link delivers
    ref: Phase | None = None  # 0x14, in blocks interleaved with held's: the reference
    pairs: list[Pair] = field(default_factory=list)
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
    # Worse than fixed power on the same channel: beyond SLACK, and beyond the blocks' noise.
    if not r.ref or len(r.pairs) < 2:
        why.append("no interleaved fixed-power reference")
    else:
        gap, se, t = paired_gap(r.pairs)
        if gap > SLACK and t > T_CRIT[min(len(r.pairs) - 1, max(T_CRIT))]:
            why.append(
                f"adaptive delivered worse than fixed: {r.held.rate:.3f} vs {r.ref.rate:.3f} "
                f"(gap {gap:.3f} +- {se:.3f} over {len(r.pairs)} interleaved block pairs)"
            )
    # The loop is bounded: few level changes while held.
    if r.held.changes > 4:
        why.append(f"{r.held.changes} level changes while held (flapping)")
    # Owner rule (effects keep running): render cadence must not drop with the loop on.
    fa, fb = r.render_fixed.get("fps_median"), r.render_adaptive.get("fps_median")
    if fa and fb and fb < fa * 0.9:
        why.append(f"render fps dropped {fa} -> {fb}")
    return not why, why


def markdown(r: Result, ok: bool, why: list[str]) -> str:
    rows = [p.row() for p in (r.fixed, r.converge, r.held, r.ref) if p]
    out = ["## mesh_txpower (D-906, T7)", "", f"**{'PASS' if ok else 'FAIL'}**", ""]
    out.append("| phase | ACK rate | attempts | pwr at end | level changes |")
    out.append("| --- | --- | --- | --- | --- |")
    for x in rows:
        out.append(
            f"| {x['phase']} | {x['ack_rate']} | {x['attempts']} | {x['pwr_end']} | {x['changes']} |"
        )
    if r.pairs:
        gap, se, t = paired_gap(r.pairs)
        out += [
            "",
            f"held vs ref (interleaved, {len(r.pairs)} pairs): gap {gap:+.4f} +- {se:.4f}, t={t:.2f}",
        ]
    out += ["", f"render (fixed): {r.render_fixed}", f"render (adaptive): {r.render_adaptive}"]
    out += [f"- {w}" for w in why]
    return "\n".join(out) + "\n"
