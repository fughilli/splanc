"""Landing-time estimator for the merge-train queue, and its backtest.

A Monte Carlo replay of the merge-train runner (mergetrain.py), with parameters
measured from its own log:

* Trains are batches of the next K eligible PRs, in queue order. A PR boards only
  once its parent has merged or is on a train ahead of it (or in the same train).
  At most MAX_HITL trains run HITL at once, and MAX_CHAIN trains in all.
* Each train's BUILT -> verdict time is drawn from the measured durations of recent
  trains. The congestion variant scales the draw by the HITL queue depth now
  (see below). A train already running is drawn conditional on its elapsed time.
* Outcomes come from measured rates:
  - An exogenous cancel (a member's head moved, main moved, a member left):
    the members go back to the queue, and one of them waits a CI gate.
  - Red: one member is the culprit and fails for good with the measured
    probability; the rest go back.
  - Green.
  A red or cancelled train cancels every train behind it (the cascade).
* Only the chain head merges. A green train behind it waits for the trains ahead.

Variants, all backtested, so the dashboard shows which predicts best:
  pooled     durations of the last 7 days
  recent     durations of the last 24 h (the current congestion regime)
  congestion the 7-day durations x exp(b * (Q_now - Q_ref)), where Q is the fleet's
             HITL queue depth (sum of hitl_queue_depth) and b is fitted on the mean
             depth while each train ran, log-linear

Pure functions only (no I/O), so the tests can drive it with a fixed seed.
"""

from __future__ import annotations

import math
import random
import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta

import runlog

MAX_HITL = 3
MAX_CHAIN = 5
HORIZON_H = 72.0
VARIANTS = ("pooled", "recent", "congestion")
# Windows in which something outside the queue slowed CI: (start, the PR whose merge ended it).
# Trains that overlap one are left out of the duration samples; their outcomes (red,
# cancelled) still count. A window stays open until the log shows its PR merged.
INFLATED = [
    # The informational simulator lane (#1538) held about 12 of 26 Actions jobs on PRs and
    # trains. #1621 restricts it to main.
    (datetime(2026, 12, 24, 16, 14, tzinfo=runlog.UTC), 1621),
]


def inflated(tr: runlog.Train, merged: dict[int, datetime]) -> bool:
    """tr overlapped an INFLATED window; merged = runlog.merges(events)."""
    end = tr.verdict or tr.ended
    return any(
        (end is None or end > start) and (pr not in merged or tr.built < merged[pr])
        for start, pr in INFLATED
    )


@dataclass
class Params:
    variant: str
    dur: list[float]  # minutes, BUILT -> verdict, HITL trains
    dur_nohitl: list[float]
    mult: float = 1.0  # congestion multiplier applied to draws
    p_red: float = 0.15
    p_cancel: float = 0.2  # exogenous cancels per train
    cancel_frac: list[float] = field(default_factory=lambda: [0.5])
    p_culprit_fails: float = 0.5  # a red is real (one member fails for good), else a flake
    conflicts_per_merge: float = 0.0  # waiting PRs a train merge pushes into CONFLICT
    rebase_min: list[float] = field(
        default_factory=lambda: [60.0]
    )  # CONFLICT -> head moved (inf = never)
    k: int = 4
    gate_min: float = 35.0  # a PR whose head moved waits its Test gate before boarding
    merge_min: float = 1.0
    max_hitl: int = MAX_HITL
    max_chain: int = MAX_CHAIN
    # Diagnostics, shown on the dashboard.
    n_trains: int = 0
    q_ref: float | None = None
    q_now: float | None = None
    b_q: float = 0.0
    r_q: float | None = None


@dataclass
class QItem:
    pr: int
    eligible_at: datetime
    parent: int | None = None
    hitl: bool = True


@dataclass
class ChainTrain:
    id: str
    members: list[int]
    built: datetime
    hitl: bool = True


@dataclass
class State:
    now: datetime
    chain: list[ChainTrain]
    queue: list[QItem]


def q(vals: list[float], p: float) -> float | None:
    if not vals:
        return None
    s = sorted(vals)
    i = min(len(s) - 1, max(0, int(round(p * (len(s) - 1)))))
    return s[i]


# --------------------------------------------------------------------------- fitting
def _loglin(xs: list[float], ys: list[float]) -> tuple[float, float | None]:
    """Slope of log(y) on x, and the correlation. 0 when it cannot be fitted."""
    n = len(xs)
    if n < 8:
        return 0.0, None
    ly = [math.log(max(y, 1.0)) for y in ys]
    mx, my = sum(xs) / n, sum(ly) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    syy = sum((y - my) ** 2 for y in ly)
    if sxx <= 0 or syy <= 0:
        return 0.0, None
    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ly))
    return sxy / sxx, sxy / math.sqrt(sxx * syy)


def fit(
    trains: dict[str, runlog.Train],
    events: list[runlog.Event],
    t: datetime,
    variant: str,
    q_mean_during=None,
    q_now: float | None = None,
    k: int | None = None,
) -> Params:
    """Parameters from the log as it was at time t (only trains that ended before t).

    q_mean_during(train) -> mean fleet queue depth while the train ran (or None);
    q_now = the depth at t. Both only matter for the congestion variant."""
    look = timedelta(hours=24 if variant == "recent" else 24 * 7)
    done = [
        tr
        for tr in trains.values()
        if tr.ended is not None
        and tr.ended <= t
        and tr.built >= t - look
        and not tr.id.startswith("adopt-")
    ]
    merged = {pr: at for pr, at in runlog.merges(events).items() if at <= t}
    clean = [tr for tr in done if tr.verdict and not inflated(tr, merged)]
    if variant == "recent" and len(clean) < 6:
        # Too few trains in 24 h to say anything: fall back to the week.
        p = fit(trains, events, t, "pooled", q_mean_during, q_now, k)
        p.variant = "recent"
        return p
    verd = [tr for tr in done if tr.verdict is not None and tr.outcome in ("green", "red")]
    timed = [tr for tr in verd if not inflated(tr, merged)]
    if not any(tr.hitl for tr in timed):
        timed = verd  # inflated samples beat none
    dur = [(tr.verdict - tr.built).total_seconds() / 60 for tr in timed if tr.hitl]
    dur_n = [(tr.verdict - tr.built).total_seconds() / 60 for tr in timed if not tr.hitl]
    if not dur:
        dur = [120.0]
    if len(dur_n) < 5:
        dur_n = [d * 0.9 for d in dur]
    reds = sum(1 for tr in verd if tr.outcome == "red")
    p_red = reds / len(verd) if verd else 0.15
    # Exogenous cancels: the train's own member moved / left, or main moved. "the
    # train ahead failed" is the cascade, which the simulation produces itself.
    exo = []
    for e in events:
        if (
            e.kind == "train_cancelled"
            and e.t <= t
            and e.t >= t - look
            and "train ahead" not in e.text
        ):
            tr = trains.get(e.train)
            if tr is not None:
                exo.append(tr)
    n_start = len(done)
    p_cancel = len(exo) / n_start if n_start else 0.2
    med = q(dur, 0.5) or 120.0
    cancel_frac = [
        min(1.0, max(0.02, (tr.ended - tr.built).total_seconds() / 60 / med)) for tr in exo
    ] or [0.5]
    # Culprits: a red train, then (within 24 h) a member marked FAILING.
    failing_after = 0
    for tr in (x for x in verd if x.outcome == "red"):
        for e in events:
            if (
                e.kind == "failing"
                and e.pr in tr.members
                and tr.verdict <= e.t <= tr.verdict + timedelta(hours=24)
            ):
                if e.t <= t:
                    failing_after += 1
                    break
    p_culprit = failing_after / reds if reds else 0.5
    # Conflicts: CONFLICT lines within 10 min after a train's merge, per train merge;
    # and how long the author takes to push a rebase (CONFLICT -> head moved).
    merged_trains = [tr for tr in done if tr.merged is not None]
    conf = [e for e in events if e.kind == "conflict" and t - look <= e.t <= t]
    n_after = sum(
        1
        for e in conf
        if any(tr.merged <= e.t <= tr.merged + timedelta(minutes=10) for tr in merged_trains)
    )
    cpm = n_after / len(merged_trains) if merged_trains else 0.0
    rebase = []
    for e in conf:
        nxt = next(
            (x for x in events if x.pr == e.pr and x.t > e.t and x.kind in ("back", "merged")), None
        )
        if nxt is not None and nxt.t <= t and (nxt.t - e.t) <= timedelta(hours=48):
            rebase.append((nxt.t - e.t).total_seconds() / 60)
        elif e.t <= t - timedelta(hours=48):
            rebase.append(math.inf)
    if k is None:
        k = 4
        for e in events:
            if e.t > t:
                break
            if e.kind == "train_built":
                m = _K.search(e.text)
                if m:
                    k = int(m[1])
    p = Params(
        variant=variant,
        dur=dur,
        dur_nohitl=dur_n,
        p_red=p_red,
        p_cancel=min(0.6, p_cancel),
        cancel_frac=cancel_frac,
        p_culprit_fails=min(1.0, max(0.1, p_culprit)),
        conflicts_per_merge=cpm,
        rebase_min=rebase or [60.0],
        k=k,
        n_trains=len(verd),
        q_now=q_now,
    )
    if variant == "congestion" and q_mean_during is not None and q_now is not None:
        xs, ys = [], []
        for tr in timed:
            if not tr.hitl:
                continue
            qd = q_mean_during(tr)
            if qd is not None:
                xs.append(qd)
                ys.append((tr.verdict - tr.built).total_seconds() / 60)
        b, r = _loglin(xs, ys)
        if xs:
            p.q_ref = sum(xs) / len(xs)
            p.b_q, p.r_q = max(0.0, b), r
            p.mult = math.exp(p.b_q * (q_now - p.q_ref))
            p.mult = min(3.0, max(0.33, p.mult))
    return p


_K = re.compile(r"K=(\d+)")


# ------------------------------------------------------------------------ simulation
@dataclass
class _T:
    members: list[int]
    built: float  # minutes from now (negative = already running)
    hitl: bool
    end: float = 0.0
    kind: str = "green"  # green / red / cancel
    resolved: bool = False
    culprit: int | None = None  # a real failure travelling through bisection


def _draw(rng: random.Random, p: Params, hitl: bool, elapsed: float = 0.0) -> float:
    src = p.dur if hitl else p.dur_nohitl
    m = p.mult if hitl else 1.0
    for _ in range(64):
        d = rng.choice(src) * m
        if d > elapsed:
            return d
    return elapsed + rng.uniform(5, 30)


def _outcome(rng: random.Random, p: Params, tr: _T, dur: float, elapsed: float) -> None:
    u = rng.random()
    if u < p.p_cancel:
        when = tr.built + rng.choice(p.cancel_frac) * dur
        if when > 0:
            tr.end, tr.kind = when, "cancel"
            return
    tr.end = tr.built + dur
    tr.kind = "red" if rng.random() < p.p_red else "green"


def simulate_once(
    st: State, p: Params, rng: random.Random, horizon_min: float = HORIZON_H * 60
) -> dict[int, float]:
    """One replay. Returns PR -> minutes from st.now until it merges (inf = not within
    the horizon, or failed)."""
    merged: dict[int, float] = {}
    failed: set[int] = set()
    parents = {it.pr: it.parent for it in st.queue}
    hitl_of = {it.pr: it.hitl for it in st.queue}
    queue = [[it.pr, (it.eligible_at - st.now).total_seconds() / 60] for it in st.queue]
    chain: list[_T] = []
    for ct in st.chain:
        el = (st.now - ct.built).total_seconds() / 60
        tr = _T(list(ct.members), -el, ct.hitl)
        d = _draw(rng, p, ct.hitl, el)
        _outcome(rng, p, tr, d, el)
        chain.append(tr)
        for m in ct.members:
            hitl_of.setdefault(m, ct.hitl)
    on_chain = lambda pr: any(pr in tr.members for tr in chain)  # noqa: E731
    now = 0.0

    def form() -> None:
        while len(chain) < p.max_chain:
            n_hitl = sum(1 for tr in chain if tr.hitl)
            take: list[int] = []
            hitl_ok = n_hitl < p.max_hitl
            for item in queue:
                pr, el = item
                if el > now or pr in failed:
                    continue
                if not hitl_ok and hitl_of.get(pr, True):
                    continue
                par = parents.get(pr)
                if (
                    par
                    and par not in merged
                    and not on_chain(par)
                    and par not in take
                    and par in parents
                ):
                    continue
                take.append(pr)
                if len(take) >= p.k:
                    break
            if not take:
                return
            hitl = any(hitl_of.get(x, True) for x in take)
            tr = _T(take, now + 1.0, hitl)
            d = _draw(rng, p, hitl)
            _outcome(rng, p, tr, d, 0.0)
            chain.append(tr)
            queue[:] = [it for it in queue if it[0] not in take]

    def fail_from(i: int, kind: str) -> None:
        """Train i went red or was cancelled: it and every train behind it leave the
        chain. A red multi-PR train is split in halves that are rebuilt at once (the
        runner bisects); a real culprit keeps failing until it is alone, then fails for
        good. Cancelled trains' members queue again (one waits a CI gate)."""
        head = chain[i]
        back: list[list] = []
        rebuilt: list[_T] = []
        mem = list(head.members)
        if kind == "red":
            culprit = head.culprit if head.culprit is not None else rng.choice(mem)
            real = head.culprit is not None or rng.random() < p.p_culprit_fails
            if len(mem) == 1:
                if real:
                    failed.add(mem[0])
                else:
                    back.append([mem[0], now])
            else:
                h = len(mem) // 2
                for half in (mem[:h], mem[h:]):
                    tr = _T(half, now + 1.0, head.hitl)
                    _outcome(rng, p, tr, _draw(rng, p, head.hitl), 0.0)
                    if real and culprit in half:
                        tr.kind, tr.culprit = "red", culprit
                    elif tr.kind == "red":
                        tr.kind = "green"  # the flake does not repeat in the clean half
                    rebuilt.append(tr)
        else:
            gate_one = rng.choice(mem) if mem else None
            for m in mem:
                back.append([m, now + (p.gate_min if m == gate_one else 0.0)])
        for tr in chain[i + 1 :]:
            for m in tr.members:
                back.append([m, now])
        del chain[i:]
        chain.extend(rebuilt)
        queue[:0] = back

    def conflicts() -> None:
        """After a merge some waiting PRs conflict and wait for a rebase + CI gate."""
        n = p.conflicts_per_merge
        k = int(n) + (1 if rng.random() < n - int(n) else 0)
        waiting = [it for it in queue if it[0] not in failed]
        for it in rng.sample(waiting, min(k, len(waiting))):
            it[1] = max(it[1], now) + rng.choice(p.rebase_min) + p.gate_min

    form()
    for _ in range(10000):
        if now > horizon_min:
            break
        # Next event: the earliest unresolved train end, the head merging, or a PR
        # becoming eligible while there is room on the chain.
        cand = []
        for i, tr in enumerate(chain):
            if not tr.resolved:
                cand.append((max(tr.end, now), 0, i))
        if chain and chain[0].resolved and chain[0].kind == "green":
            cand.append((now, 1, 0))
        if len(chain) < p.max_chain:
            later = [el for pr, el in queue if el > now and pr not in failed]
            if later:
                cand.append((min(later), 2, -1))
        if not cand:
            break
        t, typ, i = min(cand)
        now = t
        if typ == 0:
            tr = chain[i]
            if tr.kind == "green":
                tr.resolved = True
            else:
                fail_from(i, tr.kind)
        elif typ == 1:
            tr = chain.pop(0)
            for m in tr.members:
                merged[m] = now + p.merge_min
            now += p.merge_min
            conflicts()
        form()
    out = {}
    for it in st.queue:
        out[it.pr] = merged.get(it.pr, math.inf)
    for ct in st.chain:
        for m in ct.members:
            out[m] = merged.get(m, math.inf)
    return out


def simulate(st: State, p: Params, runs: int = 300, seed: int = 1) -> dict[int, dict]:
    """PR -> {p10, p50, p90 (minutes from now, inf = beyond the horizon), p_24h}."""
    rng = random.Random(seed)
    samples: dict[int, list[float]] = {}
    for _ in range(runs):
        for pr, m in simulate_once(st, p, rng).items():
            samples.setdefault(pr, []).append(m)
    out = {}
    for pr, v in samples.items():
        v.sort()
        out[pr] = {
            "p10": v[int(0.1 * (len(v) - 1))],
            "p50": v[int(0.5 * (len(v) - 1))],
            "p90": v[int(0.9 * (len(v) - 1))],
            "p_24h": sum(1 for x in v if x <= 24 * 60) / len(v),
        }
    return out


# -------------------------------------------------------------------------- backtest
def state_from_log(
    events: list[runlog.Event],
    trains: dict[str, runlog.Train],
    t: datetime,
    order: dict[int, int],
    parents: dict[int, int],
    nohitl: set[int],
    gate_min: float = 35.0,
) -> State:
    """The queue as the log shows it at time t (for the backtest)."""
    st = runlog.pr_state_at(events, t, trains)
    chain = []
    for tr in runlog.chain_at(trains, t):
        if tr.built < t - timedelta(hours=8):
            continue  # a train the log never closed (runner restart); not live
        built = tr.built
        for e in events:  # an infra re-run restarts the clock
            if e.t > t:
                break
            if e.kind == "train_infra_rerun" and e.train == tr.id:
                built = e.t
        chain.append(ChainTrain(tr.id, list(tr.members), built, tr.hitl))
    on = {m for c in chain for m in c.members}
    queue = []
    for pr, s in st.items():
        if s["state"] != "waiting" or pr in on:
            continue
        if s["since"] < t - timedelta(hours=24):
            continue  # waiting a day without boarding: not eligible (CI red, held, ...)
        el = t
        if s.get("why") == "back":
            el = max(t, s["since"] + timedelta(minutes=gate_min))
        queue.append(QItem(pr, el, parents.get(pr), pr not in nohitl))
    queue = drop_blocked_children(queue, on, lambda par: st.get(par, {}).get("state") == "merged")
    queue.sort(key=lambda it: (order.get(it.pr, 10**6), it.pr))
    return State(t, chain, queue)


def drop_blocked_children(queue: list[QItem], on_chain: set[int], is_merged) -> list[QItem]:
    """A PR whose parent is not merged, not on the chain and not itself in the queue
    cannot board (the runner waits for the parent). Repeats down the stack."""
    while True:
        ids = {it.pr for it in queue}
        keep = [
            it
            for it in queue
            if not it.parent or it.parent in ids or it.parent in on_chain or is_merged(it.parent)
        ]
        if len(keep) == len(queue):
            return keep
        queue = keep


def backtest(
    events: list[runlog.Event],
    trains: dict[str, runlog.Train],
    start: datetime,
    end: datetime,
    order: dict[int, int],
    parents: dict[int, int],
    nohitl: set[int],
    q_at=None,
    q_mean_during=None,
    every_min: int = 30,
    runs: int = 200,
    variants=VARIANTS,
) -> dict:
    """Predict from snapshots every `every_min` between start and end, using only the
    log up to each snapshot, and score against the merges that actually happened (up
    to `end`, the end of the log)."""
    merged = runlog.merges(events)
    rows = []
    t = start
    while t <= end - timedelta(minutes=every_min):
        st = state_from_log(events, trains, t, order, parents, nohitl)
        if st.queue or st.chain:
            qn = q_at(t) if q_at else None
            for v in variants:
                p = fit(trains, events, t, v, q_mean_during, qn)
                pred = simulate(st, p, runs=runs, seed=int(t.timestamp()) % 100000)
                for pr, r in pred.items():
                    act = merged.get(pr)
                    act_min = (act - t).total_seconds() / 60 if act and act > t else None
                    rows.append(
                        {
                            "t": t,
                            "variant": v,
                            "pr": pr,
                            "p10": r["p10"],
                            "p50": r["p50"],
                            "p90": r["p90"],
                            "actual": act_min,
                            "censor": (end - t).total_seconds() / 60,
                        }
                    )
        t += timedelta(minutes=every_min)
    return {"rows": rows, "summary": score(rows)}


def score(rows: list[dict]) -> dict[str, dict]:
    """Per variant: p50 error on PRs that merged, and how often the actual landing fell
    at or under p90 and inside [p10, p90]. A PR still unmerged at the end of the log
    counts only where the outcome is known (its p90 already passed = a miss)."""
    out = {}
    for v in sorted({r["variant"] for r in rows}):
        rs = [r for r in rows if r["variant"] == v]
        errs, cov90, cov80 = [], [], []
        for r in rs:
            a, p10, p50, p90, c = r["actual"], r["p10"], r["p50"], r["p90"], r["censor"]
            if a is not None:
                if math.isfinite(p50):
                    errs.append(p50 - a)
                cov90.append(a <= p90)
                cov80.append(p10 <= a <= p90)
            elif math.isfinite(p90) and p90 < c:
                cov90.append(False)
                cov80.append(False)
        abs_e = sorted(abs(e) for e in errs)
        out[v] = {
            "n_pred": len(rs),
            "n_scored": len(errs),
            "mae_min": round(sum(abs_e) / len(abs_e), 1) if abs_e else None,
            "median_abs_err_min": round(q(abs_e, 0.5), 1) if abs_e else None,
            "p90_abs_err_min": round(q(abs_e, 0.9), 1) if abs_e else None,
            "bias_min": round(sum(errs) / len(errs), 1) if errs else None,
            "p90_coverage_pct": round(100 * sum(cov90) / len(cov90), 1) if cov90 else None,
            "p10_p90_coverage_pct": round(100 * sum(cov80) / len(cov80), 1) if cov80 else None,
            "n_coverage": len(cov90),
        }
    return out
