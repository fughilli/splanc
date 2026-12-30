"""What the hitl-reserve planner planned, against what actually ran.

Input: the `hitl_schedule_event` series each rig's daemon exports (GET
/metrics/schedule, scraped every 5 s by the rig's Alloy). Each scrape is the rig's whole
plan as change points: per unit, `seq` 0, 1, 2, ... with kind = running, planned or
free, a `state` label `<shape> <owner> #<id> (planned[, binding])` and, as the value,
the Unix time the state starts. The next change point on the same unit is when it ends.

A rig in `--planner=off` exports only running slots. A rig in `shadow` also exports
the plan for its queue, so plan vs actual exists only for shadow rigs, from the time
they went shadow.

Per reservation:
  first_seen    the first scrape that shows it (queued: planned; else running)
  planned_start the start in the first plan that included it (the ETA it would have
                been quoted); planned units likewise
  actual_start  when it started running (greedy placement in shadow), on which units
  binding       the plan reserved units for it (scarce-first / reserve-after-30-min)
  gang          a multi-unit shape (Nx with N > 1)
and from those the planned and actual waits and the slip (actual - planned start).

"Where `on` would differ": in shadow the plan is what `on` would have done at that
moment. Two reservations whose planned order is the reverse of the order in which they
actually started are an inversion: greedy (today's FIFO-by-class) and the planner
disagree on who goes first. A reservation that started on a different unit than planned
is a placement difference.
"""

from __future__ import annotations

import re
from collections import defaultdict

RID = re.compile(r"#([0-9a-f]{6,})")
FLAGS = re.compile(r"\(([^)]*)\)\s*$")
GANG = re.compile(r"^(\d+)x")


def _owner(state: str) -> str:
    """The owner label without any @host / @runner suffix (no hostnames in public data)."""
    parts = state.split()
    if len(parts) < 2:
        return ""
    o = parts[1]
    return o.split("@", 1)[0]


def _shape(state: str) -> str:
    return state.split()[0] if state else ""


def _type_of(shape: str) -> str:
    m = re.search(r"type=([\w-]+)", shape)
    if m:
        return m[1]
    m = re.search(r"unit=([\w-]+)", shape)
    return f"unit:{m[1]}" if m else "any"


def series_to_scrapes(series):
    """[(labels, [(t_ms, value)])] -> {(host, t): {unit: [(seq, kind, state, at)]}}"""
    scr = defaultdict(lambda: defaultdict(list))
    for lb, pts in series:
        host, unit = lb.get("host") or lb.get("rig"), lb.get("unit")
        try:
            seq = int(lb.get("seq", "0"))
        except ValueError:
            seq = 0
        for t, v in pts:
            if v is None:
                continue
            ts = int(t // 1000) if t > 10**11 else int(t)
            scr[(host, ts)][unit].append((seq, lb.get("kind", ""), lb.get("state", ""), float(v)))
    for d in scr.values():
        for evs in d.values():
            evs.sort()
    return scr


def slots_of(unit_events):
    """One unit's change points at one scrape -> [(kind, state, start, end|None)]."""
    out = []
    for i, (_, kind, state, at) in enumerate(unit_events):
        end = unit_events[i + 1][3] if i + 1 < len(unit_events) else None
        out.append((kind, state, at, end))
    return out


def reservations(scrapes, unit_counts=None):
    """Per-reservation records from the scrapes (see the module doc)."""
    unit_counts = unit_counts or {}
    R: dict[tuple, dict] = {}
    for host, ts in sorted(scrapes, key=lambda k: k[1]):
        for unit, evs in scrapes[(host, ts)].items():
            for kind, state, start, end in slots_of(evs):
                if kind not in ("planned", "running"):
                    continue
                m = RID.search(state)
                if not m:
                    continue
                rid = m[1]
                key = (host, rid)
                r = R.get(key)
                if r is None:
                    shape = _shape(state)
                    g = GANG.match(shape)
                    r = R[key] = {
                        "host": host,
                        "id": rid[:8],
                        "owner": _owner(state),
                        "shape": shape,
                        "type": _type_of(shape),
                        "gang": int(g[1]) if g else 1,
                        "first_seen": ts,
                        "planned_start": None,
                        "planned_end": None,
                        "planned_units": set(),
                        "plan_ts": None,
                        "binding": False,
                        "actual_start": None,
                        "actual_units": set(),
                        "last_running": None,
                    }
                if kind == "planned":
                    fl = FLAGS.search(state)
                    if fl and "binding" in fl[1]:
                        r["binding"] = True
                    if r["plan_ts"] is None or r["plan_ts"] == ts:
                        r["plan_ts"] = ts
                        r["planned_start"] = (
                            start if r["planned_start"] is None else min(r["planned_start"], start)
                        )
                        if end is not None:
                            r["planned_end"] = (
                                end if r["planned_end"] is None else max(r["planned_end"], end)
                            )
                        r["planned_units"].add(unit)
                else:
                    if r["actual_start"] is None:
                        r["actual_start"] = start
                    r["actual_units"].add(unit)
                    r["last_running"] = ts
    out = []
    for r in R.values():
        n_type = unit_counts.get((r["host"], r["type"]))
        r["scarce"] = n_type is not None and n_type <= 2
        fs, ps, a = r["first_seen"], r["planned_start"], r["actual_start"]
        if a is not None and a < fs:
            # It was already running when first seen (granted at once, or before the
            # data starts): there was no wait to plan.
            r["first_seen"] = fs = min(fs, int(a))
        r["planned_wait_min"] = None if ps is None else round(max(0.0, ps - fs) / 60, 1)
        r["actual_wait_min"] = None if a is None else round(max(0.0, a - fs) / 60, 1)
        r["slip_min"] = None if (ps is None or a is None) else round((a - ps) / 60, 1)
        pu, au = r["planned_units"], r["actual_units"]
        r["same_units"] = None if not pu or not au else pu == au
        r["planned_units"] = sorted(pu)
        r["actual_units"] = sorted(au)
        out.append(r)
    out.sort(key=lambda r: (r["host"], r["first_seen"]))
    return out


def inversions(resv):
    """Pairs on the same host, both planned and both started, whose planned order is
    the reverse of their actual start order (by more than 60 s both ways)."""
    by_host = defaultdict(list)
    for r in resv:
        if r["planned_start"] is not None and r["actual_start"] is not None:
            by_host[r["host"]].append(r)
    out = []
    for host, rs in by_host.items():
        rs.sort(key=lambda r: r["planned_start"])
        for i, a in enumerate(rs):
            for b in rs[i + 1 :]:
                if b["planned_start"] - a["planned_start"] < 60:
                    continue
                if b["planned_start"] - a["planned_start"] > 6 * 3600:
                    break
                if a["actual_start"] - b["actual_start"] > 60:
                    out.append(
                        {
                            "host": host,
                            "t": a["first_seen"],
                            "plan_first": f"{a['owner']} #{a['id']} {a['shape']}",
                            "ran_first": f"{b['owner']} #{b['id']} {b['shape']}",
                            "plan_gap_min": round(
                                (b["planned_start"] - a["planned_start"]) / 60, 1
                            ),
                            "actual_gap_min": round(
                                (a["actual_start"] - b["actual_start"]) / 60, 1
                            ),
                            "plan_first_binding": a["binding"],
                            "plan_first_gang": a["gang"] > 1,
                        }
                    )
    return out


def _q(v, p):
    if not v:
        return None
    s = sorted(v)
    return round(s[min(len(s) - 1, int(round(p * (len(s) - 1))))], 1)


def summary(resv, hosts_mode):
    """Per host and class (all / single / gang / scarce / binding): counts, planned vs
    actual wait p50/p90, slip, and how often placement agreed."""
    rows = []
    classes = {
        "all": lambda r: True,
        "single board": lambda r: r["gang"] == 1 and not r["scarce"],
        "gang (multi-board)": lambda r: r["gang"] > 1,
        "scarce type (<=2 boards)": lambda r: r["scarce"],
        "plan reserved units (binding)": lambda r: r["binding"],
    }
    for host in sorted({r["host"] for r in resv}):
        hr = [
            r
            for r in resv
            if r["host"] == host
            and r["planned_start"] is not None
            and r["actual_start"] is not None
        ]
        for cname, f in classes.items():
            rs = [r for r in hr if f(r)]
            if not rs:
                continue
            pw = [r["planned_wait_min"] for r in rs]
            aw = [r["actual_wait_min"] for r in rs]
            sl = [r["slip_min"] for r in rs]
            same = [r["same_units"] for r in rs if r["same_units"] is not None]
            rows.append(
                {
                    "host": host,
                    "mode": hosts_mode.get(host, "?"),
                    "class": cname,
                    "n": len(rs),
                    "planned_wait_p50": _q(pw, 0.5),
                    "planned_wait_p90": _q(pw, 0.9),
                    "actual_wait_p50": _q(aw, 0.5),
                    "actual_wait_p90": _q(aw, 0.9),
                    "slip_p50": _q(sl, 0.5),
                    "slip_p10": _q(sl, 0.1),
                    "slip_p90": _q(sl, 0.9),
                    "same_units_pct": round(100 * sum(same) / len(same), 1) if same else None,
                }
            )
    return rows


def gantt(scrapes, resv, host_units, t0, t1, step=60):
    """Plan-vs-actual Gantt rows (long format: time, row, state) for [t0, t1), two rows
    per board:
      `<rig> <board> · first plan` = where and when the planner FIRST put each request
                                     (the slot it would have quoted), and
      `<rig> <board> · actual`     = what ran there.
    state "" = idle. Where first plans overlap on a board, the later-planned one shows."""
    rows = []
    plan = defaultdict(list)  # (host, unit) -> [(start, end, label)]
    for r in resv:
        if r["planned_start"] is None or not r["planned_units"]:
            continue
        end = r["planned_end"] or r["planned_start"] + 600
        lab = f"{r['owner']} #{r['id'][:6]}" + (" (binding)" if r["binding"] else "")
        for u in r["planned_units"]:
            plan[(r["host"], u)].append((r["planned_start"], end, lab))
    actual = defaultdict(dict)  # (host, unit) -> {label: [start, last_seen]}
    for (host, ts), units in scrapes.items():
        if ts >= t1:
            continue
        for unit, evs in units.items():
            for kind, state, start, _ in slots_of(evs):
                if kind == "running":
                    lab = _label(state)
                    a = actual[(host, unit)].setdefault(lab, [start, ts])
                    a[0], a[1] = min(a[0], start), max(a[1], ts)
    for host, units in sorted(host_units.items()):
        for unit in sorted(units):
            for name, slots in (
                ("first plan", sorted(plan.get((host, unit), []))),
                (
                    "actual",
                    sorted((a, b, lab) for lab, (a, b) in actual.get((host, unit), {}).items()),
                ),
            ):
                row = f"{host.replace('hitl-', '')} {unit} · {name}"
                for t in range(int(t0), int(t1), step):
                    lab = ""
                    for s0, e, l in slots:
                        if s0 <= t < e:
                            lab = l  # the latest-starting slot covering t wins
                    rows.append({"t": t, "row": row, "state": lab})
    return rows


def _label(state: str) -> str:
    m = RID.search(state)
    rid = m[1][:6] if m else ""
    g = GANG.match(_shape(state))
    gang = f"{g[1]}x " if g and g[1] != "1" else ""
    fl = FLAGS.search(state)
    tag = " (binding)" if fl and "binding" in fl[1] else ""
    return f"{gang}{_owner(state)} #{rid}{tag}"
