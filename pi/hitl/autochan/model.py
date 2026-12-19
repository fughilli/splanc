"""hitl-autochan pure logic: congestion estimates, scoring, the fleet plan, the gates.

Nothing here does I/O, so all of it is unit-tested with recorded and synthetic
`iw` data (autochan_test.py). agent.py wires it to the radio, the reservation
daemon and the peers.

Model
-----
Every rig keeps a time-decayed estimate per candidate 2.4 GHz channel of the
*external* congestion there: airtime the rig's own AP did not cause.

* survey busy fraction: (busy - own tx) / active, from `iw survey dump`.
* interference index: the BSSes a scan hears, each weighted by how strongly it is
  heard and how much its channel overlaps the candidate (20 MHz channels 5 apart
  do not overlap; 1 apart overlap 80 %), plus the QBSS channel utilisation a BSS
  advertises. The fleet's own APs (hitl-rig-*, amd-rig-ap, mac-mini-hitl) are not
  external: they enter the plan as co-channel peers instead.

Each sample updates an exponentially decayed weighted mean (half-life
`half_life_s`), so an estimate is a rolling, time-weighted figure, never one
sample, and old evidence fades when sampling is sparse (a busy rig is rarely idle
enough to measure off-channel).

Plan
----
The rigs share one rack, so they hear each other and the same neighbours. Every
rig computes the same fleet-wide assignment from the published states: the
channel per movable rig minimising

    sum_i ext_cost(c_i) + sum_{i<j in range} cochannel_penalty * overlap(c_i, c_j)
    + sum_i move_penalty * [c_i != current_i]

by brute force (3^n for n <= ~7 rigs). ext_cost pools every rig's estimate
(weighted by its confidence, the rig's own counted twice), since they hear the
same air. Hysteresis: the plan must beat the current assignment by `min_gain`;
each rig keeps a channel at least `min_dwell_s`; only ONE rig moves at a time (the
eligible mover with the largest gain, ties by name) and none while any rig
switched within `settle_s`, so each move is measured before the next.
"""

from __future__ import annotations

import dataclasses
import itertools
import math
from typing import Iterable, Mapping, Optional, Sequence

from iwparse import Bss, SurveyEntry

DEFAULT_CHANNELS = (1, 6, 11)

# Fleet APs that are not external interference but co-channel peers. A rig that
# runs autochan publishes its channel; these fixed APs are learned from scans.
DEFAULT_FLEET_SSID_PREFIXES = ("hitl-", "amd-rig-ap", "mac-mini-hitl")


def overlap(ch_a: int, ch_b: int) -> float:
    """Spectral overlap of two 20 MHz 2.4 GHz channels: 1 when equal, 0 at >= 5 apart."""
    return max(0.0, 1.0 - abs(ch_a - ch_b) / 5.0)


def rssi_weight(signal_dbm: Optional[float]) -> float:
    """How much a BSS heard at this RSSI contends: 1 at -50 dBm or louder, 0 at -90."""
    if signal_dbm is None:
        return 0.5
    return min(1.0, max(0.0, (signal_dbm + 90.0) / 40.0))


def is_fleet_ssid(ssid: str, prefixes: Sequence[str] = DEFAULT_FLEET_SSID_PREFIXES) -> bool:
    return any(ssid.startswith(p) for p in prefixes)


# --- measurements -> per-channel samples ------------------------------------


def survey_busy(entries: Iterable[SurveyEntry]) -> dict[int, float]:
    """Per 2.4 GHz channel external busy fraction (own tx excluded), 0..1."""
    out: dict[int, float] = {}
    for e in entries:
        ch = e.channel
        if ch is None or not e.active_ms or e.busy_ms is None:
            continue
        busy = e.busy_ms - (e.tx_ms or 0)
        out[ch] = min(1.0, max(0.0, busy / e.active_ms))
    return out


def scan_interference(
    bsses: Iterable[Bss],
    channels: Sequence[int],
    fleet_prefixes: Sequence[str] = DEFAULT_FLEET_SSID_PREFIXES,
) -> dict[int, float]:
    """Per candidate channel interference index from a scan (external BSSes only).

    Each BSS adds overlap * rssi_weight, and a BSS that advertises QBSS load adds
    its utilisation (0..1) on top, scaled the same way. Several virtual BSSes of
    one radio (a mesh node's main + guest SSIDs) share a channel and an RSSI, so
    they are counted once per (channel, rounded RSSI) to avoid one noisy mesh node
    reading as five.
    """
    seen: set[tuple[int, int]] = set()
    out = {c: 0.0 for c in channels}
    for b in bsses:
        ch = b.channel
        if ch is None or ch > 14 or is_fleet_ssid(b.ssid, fleet_prefixes):
            continue
        key = (ch, int(round(b.signal_dbm if b.signal_dbm is not None else -70)))
        if key in seen:
            continue
        seen.add(key)
        w = rssi_weight(b.signal_dbm)
        util = (b.utilization or 0) / 255.0
        for c in channels:
            out[c] += overlap(c, ch) * w * (1.0 + util)
    return out


def scan_fleet_aps(
    bsses: Iterable[Bss], fleet_prefixes: Sequence[str] = DEFAULT_FLEET_SSID_PREFIXES
) -> dict[str, tuple[int, float]]:
    """Fleet APs heard in a scan: ssid -> (channel, strongest RSSI)."""
    out: dict[str, tuple[int, float]] = {}
    for b in bsses:
        ch = b.channel
        if ch is None or ch > 14 or not is_fleet_ssid(b.ssid, fleet_prefixes):
            continue
        sig = b.signal_dbm if b.signal_dbm is not None else -70.0
        if b.ssid not in out or sig > out[b.ssid][1]:
            out[b.ssid] = (ch, sig)
    return out


# --- estimator ---------------------------------------------------------------


@dataclasses.dataclass
class Ewma:
    """Exponentially time-decayed weighted mean."""

    mean: float = 0.0
    weight: float = 0.0
    t: float = 0.0

    def decayed_weight(self, now: float, half_life_s: float) -> float:
        if self.weight <= 0:
            return 0.0
        return self.weight * math.pow(2.0, -max(0.0, now - self.t) / half_life_s)

    def update(self, value: float, now: float, half_life_s: float, w: float = 1.0) -> None:
        old = self.decayed_weight(now, half_life_s)
        self.weight = old + w
        self.mean = (self.mean * old + value * w) / self.weight
        self.t = now

    def to_json(self) -> dict:
        return {"mean": self.mean, "weight": self.weight, "t": self.t}

    @classmethod
    def from_json(cls, d: Mapping) -> "Ewma":
        return cls(float(d.get("mean", 0.0)), float(d.get("weight", 0.0)), float(d.get("t", 0.0)))


METRICS = ("busy", "interference")


@dataclasses.dataclass
class ChannelEstimates:
    """Per channel, per metric decayed estimates."""

    half_life_s: float
    est: dict[int, dict[str, Ewma]] = dataclasses.field(default_factory=dict)

    def add(self, metric: str, per_channel: Mapping[int, float], now: float) -> None:
        for ch, v in per_channel.items():
            self.est.setdefault(ch, {}).setdefault(metric, Ewma()).update(v, now, self.half_life_s)

    def get(self, ch: int, metric: str, now: float) -> tuple[Optional[float], float]:
        e = self.est.get(ch, {}).get(metric)
        if e is None:
            return None, 0.0
        w = e.decayed_weight(now, self.half_life_s)
        return (e.mean if w > 0 else None), w

    def to_json(self, now: float) -> dict:
        """Published form: means plus weights decayed to `now`, keyed by channel."""
        out: dict[str, dict] = {}
        for ch, per in self.est.items():
            out[str(ch)] = {
                m: {"mean": e.mean, "weight": e.decayed_weight(now, self.half_life_s)}
                for m, e in per.items()
            }
        return out

    def to_state(self) -> dict:
        return {str(ch): {m: e.to_json() for m, e in per.items()} for ch, per in self.est.items()}

    @classmethod
    def from_state(cls, d: Mapping, half_life_s: float) -> "ChannelEstimates":
        ce = cls(half_life_s)
        for ch, per in (d or {}).items():
            ce.est[int(ch)] = {m: Ewma.from_json(v) for m, v in per.items()}
        return ce


# --- scoring -------------------------------------------------------------------


@dataclasses.dataclass(frozen=True)
class Weights:
    busy: float = 1.0
    # Interference index -> cost in 0..1: an index of `interference_cap` (two loud
    # co-channel neighbours) or more costs what a fully busy survey would.
    interference: float = 0.5
    interference_cap: float = 2.0
    cochannel: float = 1.0
    move: float = 0.05


def pooled_metric(
    published: Mapping[str, Mapping], ch: int, metric: str, self_name: str
) -> Optional[float]:
    """Confidence-weighted mean of `metric` on `ch` across every rig's published estimates."""
    num = den = 0.0
    for name, est in published.items():
        v = (est or {}).get(str(ch), {}).get(metric)
        if not v:
            continue
        w = float(v.get("weight", 0.0)) * (2.0 if name == self_name else 1.0)
        if w <= 0:
            continue
        num += w * float(v["mean"])
        den += w
    return num / den if den > 0 else None


def ext_cost(published: Mapping[str, Mapping], ch: int, self_name: str, w: Weights) -> float:
    """External congestion cost of channel `ch`, 0..1 (0 = no evidence of congestion)."""
    parts = []
    busy = pooled_metric(published, ch, "busy", self_name)
    if busy is not None:
        parts.append((w.busy, busy))
    intf = pooled_metric(published, ch, "interference", self_name)
    if intf is not None:
        parts.append((w.interference, min(intf, w.interference_cap) / w.interference_cap))
    if not parts:
        return 0.0
    tot = sum(a for a, _ in parts)
    return sum(a * v for a, v in parts) / tot


# --- plan ------------------------------------------------------------------------


@dataclasses.dataclass
class Rig:
    """One AP as the planner sees it."""

    name: str
    channel: int
    movable: bool  # runs autochan in "on" mode and its state is fresh
    eligible: bool = False  # idle, dwell elapsed, not disabled: could switch right now
    estimates: Mapping = dataclasses.field(default_factory=dict)  # published ChannelEstimates
    last_switch: float = 0.0
    quarantine: Mapping[int, float] = dataclasses.field(default_factory=dict)  # channel -> until
    intent: Optional[Mapping] = None  # {"channel", "ts"} while announcing a move
    # How much airtime this AP's clients use, 0..1, scaling its co-channel penalty.
    # A test rig is 1; a fleet AP learned from scans (amd-rig's phone bench, the mac
    # bench) carries little traffic and defaults lower.
    load: float = 1.0


@dataclasses.dataclass
class Plan:
    assignment: dict[str, int]
    current_cost: float
    planned_cost: float
    movers: list[str]
    gains: dict[str, float]

    @property
    def improvement(self) -> float:
        return self.current_cost - self.planned_cost


def objective(
    assign: Mapping[str, int],
    rigs: Mapping[str, Rig],
    costs: Mapping[str, Mapping[int, float]],
    in_range: Mapping[frozenset, bool],
    w: Weights,
) -> float:
    total = 0.0
    names = sorted(assign)
    for n in names:
        r = rigs[n]
        if r.movable:
            total += costs[n].get(assign[n], 0.0)
            if assign[n] != r.channel:
                total += w.move
    for a, b in itertools.combinations(names, 2):
        if in_range.get(frozenset((a, b)), True):
            total += w.cochannel * overlap(assign[a], assign[b]) * rigs[a].load * rigs[b].load
    return total


def plan(
    rigs: Mapping[str, Rig],
    channels: Sequence[int],
    now: float,
    w: Weights = Weights(),
    in_range: Optional[Mapping[frozenset, bool]] = None,
    self_name: str = "",
) -> Plan:
    """Best fleet assignment. Fixed rigs keep their channel; movable rigs pick one."""
    in_range = in_range or {}
    published = {n: r.estimates for n, r in rigs.items()}
    costs = {
        n: {c: ext_cost(published, c, n, w) for c in channels} for n, r in rigs.items() if r.movable
    }
    names = sorted(rigs)
    movable = [n for n in names if rigs[n].movable]
    current = {n: rigs[n].channel for n in names}
    cur_cost = objective(current, rigs, costs, in_range, w)

    def options(n: str) -> list[int]:
        r = rigs[n]
        opts = [c for c in channels if r.quarantine.get(c, 0.0) <= now or c == r.channel]
        return opts or [r.channel]

    best = dict(current)
    best_cost = cur_cost
    for combo in itertools.product(*(options(n) for n in movable)):
        assign = dict(current)
        assign.update(zip(movable, combo))
        cst = objective(assign, rigs, costs, in_range, w)
        # Strictly better only, so ties keep the status quo (and are deterministic:
        # product() enumerates in a fixed order).
        if cst < best_cost - 1e-9:
            best, best_cost = assign, cst

    movers = [n for n in movable if best[n] != current[n]]
    gains = {}
    for n in movers:
        # A mover's gain: the objective drop from moving only it, from the status quo.
        solo = dict(current)
        solo[n] = best[n]
        gains[n] = cur_cost - objective(solo, rigs, costs, in_range, w)
    return Plan(best, cur_cost, best_cost, movers, gains)


@dataclasses.dataclass(frozen=True)
class Policy:
    min_gain: float = 0.15
    min_dwell_s: float = 12 * 3600
    settle_s: float = 3600
    intent_ttl_s: float = 600


def next_mover(p: Plan, rigs: Mapping[str, Rig]) -> Optional[str]:
    """The ONE rig that should move now: an eligible mover, largest gain first, then name."""
    cands = [n for n in p.movers if rigs[n].eligible]
    if not cands:
        return None
    return sorted(cands, key=lambda n: (-round(p.gains.get(n, 0.0), 6), n))[0]


def decide(
    self_name: str,
    rigs: Mapping[str, Rig],
    channels: Sequence[int],
    now: float,
    policy: Policy = Policy(),
    w: Weights = Weights(),
    in_range: Optional[Mapping[frozenset, bool]] = None,
) -> tuple[Optional[int], str, Plan]:
    """Should THIS rig switch now? Returns (target channel or None, reason, plan)."""
    p = plan(rigs, channels, now, w, in_range, self_name)
    me = rigs[self_name]
    if self_name not in p.movers:
        return None, "plan keeps this rig", p
    if p.improvement < policy.min_gain:
        return None, f"gain {p.improvement:.3f} < min_gain {policy.min_gain}", p
    if now - me.last_switch < policy.min_dwell_s:
        return None, "min dwell not elapsed", p
    for n, r in rigs.items():
        if n != self_name and r.last_switch and now - r.last_switch < policy.settle_s:
            return None, f"settling after {n}'s switch", p
    for n, r in rigs.items():
        if n == self_name or not r.intent:
            continue
        if now - float(r.intent.get("ts", 0)) < policy.intent_ttl_s:
            return None, f"{n} is announcing a switch", p
    mover = next_mover(p, rigs)
    if mover != self_name:
        return None, f"waiting for {mover or 'an eligible mover'} to move first", p
    return p.assignment[self_name], f"gain {p.improvement:.3f}", p


def intent_wins(
    self_name: str, my_ts: float, rigs: Mapping[str, Rig], now: float, ttl: float
) -> bool:
    """After announcing, does our intent beat every live peer intent? Earliest (ts, name) wins."""
    mine = (my_ts, self_name)
    for n, r in rigs.items():
        if n == self_name or not r.intent:
            continue
        ts = float(r.intent.get("ts", 0))
        if now - ts < ttl and (ts, n) < mine:
            return False
    return True


# --- gates ----------------------------------------------------------------------


@dataclasses.dataclass
class IdleTracker:
    """Tracks how long the reservation daemon has been continuously idle."""

    idle_since: Optional[float] = None

    def observe(self, maint: Optional[Mapping], now: float) -> None:
        if is_idle(maint):
            if self.idle_since is None:
                self.idle_since = now
        else:
            self.idle_since = None

    def idle_for(self, now: float) -> float:
        return 0.0 if self.idle_since is None else now - self.idle_since


def is_idle(maint: Optional[Mapping]) -> bool:
    """0 active, 0 queued, not cordoned by someone else. Unknown (daemon down) = not idle."""
    if not maint:
        return False
    return (
        not maint.get("cordoned", False)
        and int(maint.get("active", 1)) == 0
        and int(maint.get("queued", 1)) == 0
    )


def gate_open(
    maint: Optional[Mapping], tracker: IdleTracker, now: float, min_idle_s: float
) -> bool:
    """May an off-channel operation (scan, survey, channel switch) start?"""
    return is_idle(maint) and tracker.idle_for(now) >= min_idle_s


def cordon_held(maint_after_cordon: Optional[Mapping]) -> bool:
    """After our POST /maintenance: still nothing active (a reservation may have won the race)."""
    return (
        bool(maint_after_cordon)
        and bool(maint_after_cordon.get("cordoned"))
        and int(maint_after_cordon.get("active", 1)) == 0
    )


# --- verification ---------------------------------------------------------------


def reassociated(before: int, after: int, fraction: float = 1.0) -> bool:
    """Did the DUTs come back? At least `fraction` of the stations associated before."""
    if before <= 0:
        return True
    return after >= math.ceil(before * fraction)
