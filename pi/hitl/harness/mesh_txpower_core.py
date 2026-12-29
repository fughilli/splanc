"""Adaptive per-link TX power on hardware (D-906; docs/design/mesh-discovery-invite.md §4,
HITL T7): the pure logic of hitl_mesh_txpower.py, unit-tested in
//pi/hitl/tests:test_mesh_txpower_core.

The metric is the link's per-attempt ACK rate, from the sender's `[mesh] nb` counters for
the peer (what the firmware's loop targets): attempts = ACKed + retries + 4 per given-up
frame (MESH TRIES default 4)."""

from __future__ import annotations

import math
from dataclasses import dataclass, field

from mesh_spike_core import parse_line

TOP = 0x14
CLEAN_MAX = 0x12
# txpower::RSSI_ROOM_DBM: a link whose average RSSI is below this never steps down (it has no
# margin to spend). On such a link holding the top level is the loop's rule, not a fault.
RSSI_ROOM = -65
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
# The loop's own checks (it leaves the top, settles low, doesn't flap) assume a channel on
# which some level meets TARGET with room: its sequential test (H0 95 % vs H1 85 %) is
# indifferent near 91 %, so on a link that delivers less than this at fixed 0x14 it rightly
# keeps searching. Below CLEAN_REF they are reported, not gated.
CLEAN_REF = 0.93
# The healthy per-attempt floor every rig measures at any power on a quiet channel (rig-2,
# 2026-12-20: 0.95-0.96). A reference at or above it is a clean channel, where the loop must
# deliver within SLACK of fixed power. Below it the channel is busy, and the loop is held to
# what it promises (D-906: at least TARGET per attempt, at the lowest power that holds it),
# not to fixed power: on train 1225-415's crowded channel every level held TARGET, the low
# ones 3 points under 0x14 (0.901 vs 0.930) with no frame lost, a trade of retry airtime for
# power the design makes. The gap and the retry airtime are reported there, not gated.
HEALTHY_REF = 0.96
# The loop's lossy rate (txpower.rs LLR_*: H1 85 % per attempt against H0 95 %). It leaves a
# level only once that sequential test decides "lossy"; a level delivering 85-90 % is held on
# purpose (#1511: one-window verdicts flapped healthy links), so at 87 % the ratio takes ~250
# attempts to fail it. On a busy channel the gate holds the loop to that promise: held below
# LOSSY beyond its own error is a loop that didn't act. Between LOSSY and TARGET is the band
# the design accepts; its shortfall and retry airtime are recorded as metrics (train 1226-464,
# rig-2: held 0.872 at 0x0a over 937 attempts against 0x14's 0.930, retry airtime 0.147 vs
# 0.076, no frame given up), so how often the band costs double airtime is on the dashboard.
LOSSY = 0.85
# A busy channel gives up frames at fixed 0x14 too (train 1226-475, rig-4: ref 0x14 gave up 1
# of 858 attempts, held 0x08 1 of 859, both 0.95 per attempt). So held is judged against the
# interleaved reference on the same channel: it fails when it gave up more frames than 0x14
# beyond chance, an exact one-sided test at this level. At 5 %: 1 vs 0 passes (p = 0.5), 6 vs 0
# fails (train 1226-484, rig-1: held 0x08-0x0a gave up 6 of 929 attempts, 0x14 none, p = 0.019);
# at equal loss in both phases a run fails <= 3 % of the time (0.14 % at one frame each).
TX_FAIL_ALPHA = 0.05
# The loop's bound on level changes, from its design (txpower.rs "comes back in one move").
# Without a lost frame a settled link stays put: at most HOLD_CHANGES in the hold. A frame given
# up after every try is a disturbance the loop must answer, and one costs at most
# LOSS_CHANGES moves: up, back to the lowest level not known to fail, one retry of the level
# that failed once that is forgotten, and up again if it fails; after a second failure the loop
# stays up for at least 32 windows (~5 blocks). A further frame lost in the same disturbance
# costs at most MORE_LOSS_CHANGES: a probe away from the level it was lost at, and the move
# back over it. The one-unit walk back down took 12 for one frame (#1408).
HOLD_CHANGES = 4
LOSS_CHANGES = 4
MORE_LOSS_CHANGES = 2
# One-sided 1 % normal quantile: held is below TARGET only beyond its own binomial error.
Z_1PCT = 2.326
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
    tx_fail: int = 0  # frames given up after every try

    def row(self) -> dict:
        return {
            "phase": self.name,
            "ack_rate": round(self.rate, 4),
            "attempts": self.attempts,
            "pwr_end": f"0x{self.pwr_end:02x}" if self.pwr_end >= 0 else None,
            "changes": self.changes,
            "tx_fail": self.tx_fail,
        }


@dataclass
class Pair:
    """One interleaved block pair of the held phase: (ACKed, attempts) with the loop on, and
    with every frame at 0x14."""

    held_ok: int
    held_attempts: int
    ref_ok: int
    ref_attempts: int
    held_lost: int = 0  # frames given up in the held block
    held_changes: int = 0  # level changes in it
    held_pwr: int = -1  # the level at its end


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
    rssi: int | None = None  # the sender's rssi_avg for the peer at the end of held
    errors: dict = field(default_factory=dict)


def below(p: Phase, rate: float) -> bool:
    """`p` delivers less than `rate` per attempt beyond its own binomial error."""
    if p.attempts <= 0:
        return True
    se = (p.rate * (1 - p.rate) / p.attempts) ** 0.5
    return p.rate + Z_1PCT * se < rate


def below_target(p: Phase) -> bool:
    """`p` delivers less than TARGET per attempt beyond its own binomial error."""
    return below(p, TARGET)


def gave_up_more(held: Phase, ref: Phase) -> float | None:
    """When held gave up more frames than the reference, the one-sided p-value of that excess
    under equal per-attempt loss (given both counts, held's share is binomial with p = held's
    share of the attempts); None when it did not."""
    h, f = held.tx_fail, ref.tx_fail
    if h <= f or held.attempts + ref.attempts <= 0:
        return None
    n, p = h + f, held.attempts / (held.attempts + ref.attempts)
    return sum(math.comb(n, k) * p**k * (1 - p) ** (n - k) for k in range(h, n + 1))


def loss_budget(lost: int) -> int:
    """Level changes the loop may make for `lost` frames given up in one disturbance."""
    return LOSS_CHANGES + (lost - 1) * MORE_LOSS_CHANGES if lost > 0 else 0


def flapping(r: Result) -> list[str]:
    """Where the held blocks changed level more often than the loop's design allows. The hold is
    split at each disturbance (a held block that lost a frame, together with the next ones while
    they lose frames too; the counters don't resolve finer): HOLD_CHANGES before the first, and
    loss_budget() from each one to the next."""
    lost = r.converge.tx_fail  # its recovery may run into the hold
    limit, what = HOLD_CHANGES + loss_budget(lost), "with no frame lost"
    if lost:
        what = f"after {lost} lost while converging"
    out, changes, run = [], 0, 0

    def close() -> None:
        if changes > limit:
            out.append(f"{changes} level changes {what}, at most {limit} (flapping)")

    for i, p in enumerate(r.pairs, 1):
        if p.held_lost > 0:
            if run == 0:
                close()
                changes = 0
                first = i
            run += p.held_lost
            limit = loss_budget(run)
            what = f"after {run} lost frame(s) from held block {first}"
            changes += p.held_changes
            continue
        run = 0
        changes += p.held_changes
    close()
    return out


def busy(r: Result) -> bool:
    """The interleaved reference shows a busy channel: fixed 0x14 under the healthy floor but
    at TARGET or above (below TARGET the link itself is ungraded)."""
    return r.ref is not None and TARGET <= r.ref.rate < HEALTHY_REF


def metrics(r: Result) -> list[dict]:
    """What the run measured, as hitl_metrics.emit() keyword sets (gate mesh_txpower): held
    and reference rates, held's shortfall under TARGET and both phases' retry airtime, with
    `phase` "busy" or "clean" by the reference. Gated values carry their limit."""
    if not (r.held and r.ref and r.held.rate > 0 and r.ref.rate > 0):
        return []
    ch = "busy" if busy(r) else "clean"
    air_h, air_r = retry_airtime(r.held), retry_airtime(r.ref)
    out = [
        {
            "metric": "held_ack_rate",
            "value": 100 * r.held.rate,
            "unit": "pct",
            "phase": ch,
            "n": r.held.attempts,
            **({"limit": 100 * LOSSY, "cmp": ">="} if ch == "busy" else {}),
        },
        {
            "metric": "ref_ack_rate",
            "value": 100 * r.ref.rate,
            "unit": "pct",
            "phase": ch,
            "n": r.ref.attempts,
        },
        {
            "metric": "held_target_shortfall",
            "value": 100 * max(0.0, TARGET - r.held.rate),
            "unit": "pct",
            "phase": ch,
        },
        {"metric": "held_retry_airtime", "value": 100 * air_h, "unit": "pct", "phase": ch},
        {"metric": "ref_retry_airtime", "value": 100 * air_r, "unit": "pct", "phase": ch},
        {"metric": "held_level_changes", "value": r.held.changes, "unit": "count", "phase": ch},
        {"metric": "held_tx_fail", "value": r.held.tx_fail, "unit": "count", "phase": ch},
        {"metric": "ref_tx_fail", "value": r.ref.tx_fail, "unit": "count", "phase": ch},
    ]
    if air_r > 0:
        out.append(
            {
                "metric": "retry_airtime_ratio",
                "value": 100 * air_h / air_r,
                "unit": "pct",
                "phase": ch,
            }
        )
    return out


def retry_airtime(p: Phase) -> float:
    """Attempts per ACKed attempt, less one: the extra airtime retries cost."""
    return 1 / p.rate - 1 if p.rate > 0 else float("inf")


def busy_numbers(r: Result) -> str:
    """On a busy channel: held against the reference as numbers, not a verdict."""
    gap, se, _ = paired_gap(r.pairs)
    return (
        f"busy channel (ref {r.ref.rate:.3f} < {HEALTHY_REF}): held {r.held.rate:.3f} at "
        f"0x{r.held.pwr_end:02x}, gap {gap:+.3f} +- {se:.3f}, retry airtime "
        f"{retry_airtime(r.held):.3f} vs {retry_airtime(r.ref):.3f} at 0x14"
    )


def channel_evidence(r: Result) -> str:
    """The fixed-power link's own numbers: what the channel and the two boards delivered."""
    parts = []
    if r.fixed:
        parts.append(f"fixed {r.fixed.rate:.3f}")
    if r.ref:
        parts.append(f"interleaved ref {r.ref.rate:.3f}")
    blocks = [p.ref_ok / p.ref_attempts for p in r.pairs if p.ref_attempts > 0]
    if blocks:
        parts.append(f"ref blocks {min(blocks):.3f}..{max(blocks):.3f}")
    if r.rssi is not None:
        parts.append(f"rssi {r.rssi} dBm")
    return ", ".join(parts)


def notes(r: Result) -> list[str]:
    """What the run showed about the loop that it does not gate: its own checks on a channel
    that delivers less than CLEAN_REF at fixed 0x14, where no level reliably holds TARGET."""
    if not (r.ref and r.converge and r.held):
        return []
    out = [busy_numbers(r)] if r.ref.rate < HEALTHY_REF else []
    if busy(r) and below_target(r.held) and not below(r.held, LOSSY):
        out.append(
            f"held in the loop's hold band ({LOSSY}-{TARGET}): {r.held.rate:.3f}, "
            f"{100 * (TARGET - r.held.rate):.1f} points under the target, retry airtime "
            f"{retry_airtime(r.held):.3f} vs {retry_airtime(r.ref):.3f} at 0x14"
        )
    if r.ref.rate >= CLEAN_REF and no_room(r):
        out.append(
            f"no RSSI room (rssi {r.rssi} dBm < {RSSI_ROOM}): the loop holds its level by design"
        )
    lost = r.converge.tx_fail + r.held.tx_fail
    if lost and r.ref.rate >= CLEAN_REF:
        out.append(
            f"{lost} frame(s) given up with the loop on: {r.held.changes} level changes while "
            f"held, 0x{r.held.pwr_end:02x} at the end"
        )
    if r.ref.rate >= CLEAN_REF:
        return out
    if r.converge.pwr_end >= TOP:
        out.append(f"the loop never left the top level (ref {r.ref.rate:.3f} < {CLEAN_REF})")
    if r.held.pwr_end > CLEAN_MAX:
        out.append(f"settled at 0x{r.held.pwr_end:02x} (ref {r.ref.rate:.3f} < {CLEAN_REF})")
    if r.held.changes > HOLD_CHANGES:
        out.append(
            f"{r.held.changes} level changes while held (ref {r.ref.rate:.3f} < {CLEAN_REF})"
        )
    return out


def no_room(r: Result) -> bool:
    """The peer's average RSSI is below txpower::RSSI_ROOM_DBM: the loop never steps down."""
    return r.rssi is not None and r.rssi < RSSI_ROOM


def verdict(r: Result) -> tuple[bool, list[str]]:
    """Held is judged only against the interleaved fixed-power reference. When neither the
    reference nor held reaches TARGET, the link could not deliver at any power the loop tried:
    the run can't grade the loop, and it FAILS saying so with the channel evidence (owner
    decision D-648: no HITL test SKIPs; a lossy channel, a lossy board or firmware that drops
    frames must all stay visible)."""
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
    if not r.ref or len(r.pairs) < 2:
        why.append("no interleaved fixed-power reference")
        return False, why
    if not busy(r):
        # Clean channel, or one where fixed power itself misses TARGET (ungraded below): worse
        # than fixed power on the same channel, beyond SLACK and beyond the blocks' noise.
        gap, se, t = paired_gap(r.pairs)
        if gap > SLACK and t > T_CRIT[min(len(r.pairs) - 1, max(T_CRIT))]:
            why.append(
                f"adaptive delivered worse than fixed: {r.held.rate:.3f} vs {r.ref.rate:.3f} "
                f"(gap {gap:.3f} +- {se:.3f} over {len(r.pairs)} interleaved block pairs)"
            )
    else:
        # Busy channel: the loop's own promise. It leaves a level its sequential test finds
        # lossy (LOSSY) and gives up no more frames than 0x14 on the same channel beyond chance
        # (TX_FAIL_ALPHA); 85-90 % is the band it holds on purpose.
        if below(r.held, LOSSY):
            why.append(
                f"held below the loop's {LOSSY} lossy rate on a busy channel, a level it should "
                f"have left: {r.held.rate:.3f} over {r.held.attempts} attempts at "
                f"0x{r.held.pwr_end:02x} ({busy_numbers(r)})"
            )
        pv = gave_up_more(r.held, r.ref)
        if pv is not None and pv < TX_FAIL_ALPHA:
            why.append(
                f"held gave up {r.held.tx_fail} frames on a busy channel against "
                f"{r.ref.tx_fail} at 0x14 (p={pv:.4f}; {busy_numbers(r)})"
            )
    if r.ref.rate < TARGET and r.held.rate < TARGET:
        why.append(
            f"ungraded: the fixed-power reference delivered {r.ref.rate:.3f} < {TARGET}, so the "
            f"link, not the loop, is what lost frames ({channel_evidence(r)})"
        )
        return False, why
    if r.ref.rate >= CLEAN_REF:
        lost = r.converge.tx_fail + r.held.tx_fail
        # Below the RSSI room the loop must not step down, so "left the top" and "settled low"
        # don't apply (train 1225-409: rig-4 pair at -66 dBm, 0x14 held with 0 changes, 0.96).
        # A frame given up sends the loop to the top on purpose, for a while: not "settled".
        if r.converge.pwr_end >= TOP and not no_room(r) and not r.converge.tx_fail:
            why.append(f"the loop never left the top level (pwr 0x{r.converge.pwr_end:02x})")
        if r.held.pwr_end > CLEAN_MAX and not no_room(r) and not lost:
            why.append(f"settled above 0x{CLEAN_MAX:02x}: 0x{r.held.pwr_end:02x}")
        why += flapping(r)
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
    out += ["", f"channel: {channel_evidence(r)}"]
    out += ["", f"render (fixed): {r.render_fixed}", f"render (adaptive): {r.render_adaptive}"]
    out += [f"- {w}" for w in why]
    out += [f"- note (not gated): {n}" for n in notes(r)]
    return "\n".join(out) + "\n"
