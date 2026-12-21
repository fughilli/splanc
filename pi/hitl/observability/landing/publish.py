#!/usr/bin/env python3
"""Build the "Feature work, landing ETAs & HITL planner" dashboard assets and upload
them to the `landing-data` release (flat JSON row lists the Infinity datasource reads by
URL, like ciperf-data / fxbench-data).

  publish.py queue   [--upload]   # agent container: merge-train queue, ETAs, backtest
  publish.py planner [--upload]   # anywhere with a Grafana token: plan vs actual

`queue` needs the merge-train runner's files (mergeq.txt, mergetrain.state.json,
mergetrain.status, mergeq.runner.out), which live only in the agent container, plus
the rigs' daemons over the tailnet (live queue depth, /quote). It is run by
local_loop.sh. `planner` reads only Prometheus through Grafana, so
.github/workflows/hitl-landing.yaml runs it on a cron.

Public data only: PR numbers and titles (already public), feature groups, desk project
names, rig names, reservation ids with the owner label cut at '@'. No desk text, no
mergeq.txt comments, no hostnames of runners or people.

Env: GITHUB_TOKEN (PR list + upload), GITHUB_REPOSITORY (default fughilli/splanc),
GRAFANA_URL (default https://splanc.grafana.net), GRAFANA_TOKEN.
"""
from __future__ import annotations

import argparse
import bisect
import json
import math
import os
import re
import sys
import time
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import model  # noqa: E402
import planner  # noqa: E402
import runlog  # noqa: E402
import sources as S  # noqa: E402

UTC = timezone.utc
RELEASE_TAG = "landing-data"
CI_RIGS = ("hitl-rig-1", "hitl-rig-2", "hitl-rig-4", "hitl-rig-5")
REQUIRED = ("test", "lint", "firmware")

# Feature groups, first match wins, on "<title> <branch>". Order matters: control-link
# fixes that touch the mesh are control-link work; member updates before mesh in general.
FEATURES = [
    ("C5 netstack port", r"netstack-c5|esp32-c5|\bc5\b|d-929"),
    (
        "Control-link fixes",
        r"ctrldrop|ctrl[-_]soak|control link|commit-no-loss|absent-member|loopstall|off loopTask",
    ),
    (
        "Mesh member updates",
        r"mesh-ota|member update|member firmware|mesh-camp|mesh-only members|camp",
    ),
    ("Mesh invites", r"mesh-invite|invite"),
    ("Mesh (other)", r"\bmesh\b|mesh-"),
    (
        "RAM / flash budget",
        r"flash-cut|for size|flash cache|rodata|\bram\b|heap|flash-writes|littlefs",
    ),
    ("FUG-89 requirements", r"fug-?89|requirements|traceab"),
    ("BLE", r"\bble\b|ble-"),
    ("Netstack (Wi-Fi)", r"netstack|dhcp|rejoin"),
    ("P4", r"\bp4\b|p4-"),
    ("Effects, previews, editor", r"\bfx\b|fx-|fxprev|effect|preview|show mode|decks"),
    ("HITL infrastructure", r"hitl|\brig\b|catalog|bench|alloy|ios-|dut_id"),
    ("CI / build", r"^ci/|\bci\b|nix|gh-pages|workflow"),
    ("App / web", r"\bapp\b|web|ui/|phone app"),
]
FEATURE_RX = [(n, re.compile(rx, re.I)) for n, rx in FEATURES]


def feature_of(title: str, branch: str) -> str:
    s = f"{title} {branch}"
    for name, rx in FEATURE_RX:
        if rx.search(s):
            return name
    return "Other"


def iso(t: float | datetime | None) -> str | None:
    if t is None:
        return None
    if isinstance(t, datetime):
        return t.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    return datetime.fromtimestamp(t, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def r1(x):
    return None if x is None or (isinstance(x, float) and not math.isfinite(x)) else round(x, 1)


def dumps(obj) -> bytes:
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False, default=list).encode()


# ------------------------------------------------------------------ queue depth (Prom)
class QueueDepth:
    """The fleet's HITL queue depth (sum of hitl_queue_depth over the CI rigs) as a step
    function, for the congestion variant and the backtest."""

    def __init__(self, prom: S.GrafanaProm | None, start: float, end: float, step: int = 300):
        self.ts: list[float] = []
        self.vs: list[float] = []
        if prom is None:
            return
        hosts = "|".join(CI_RIGS)
        try:
            res = prom.chunked(
                f'sum(hitl_queue_depth{{host=~"{hosts}"}})', start, end, step, 3 * 86400
            )
        except Exception as e:  # noqa: BLE001
            S.log(f"queue depth unavailable: {e}")
            return
        pts = sorted((t / 1000, v) for _, ps in res for t, v in ps if v is not None)
        self.ts = [t for t, _ in pts]
        self.vs = [v for _, v in pts]

    def at(self, t: datetime) -> float | None:
        x = t.timestamp()
        i = bisect.bisect_right(self.ts, x) - 1
        if i < 0 or x - self.ts[i] > 900:
            return None
        return self.vs[i]

    def mean_during(self, tr: runlog.Train) -> float | None:
        if tr.verdict is None:
            return None
        a, b = tr.built.timestamp(), tr.verdict.timestamp()
        i, j = bisect.bisect_left(self.ts, a), bisect.bisect_right(self.ts, b)
        v = self.vs[i:j]
        return sum(v) / len(v) if v else None


# ------------------------------------------------------------------------------ queue
def ci_state(checks: dict) -> tuple[str, str]:
    """('green' | 'failing' | 'pending' | 'none', detail) from the required checks."""
    got = {k: v for k, v in checks.items() if k in REQUIRED}
    if not got:
        return "none", ""
    bad = sorted(
        k
        for k, v in got.items()
        if v in ("failure", "cancelled", "timed_out", "error", "action_required")
    )
    if bad:
        return "failing", ",".join(bad)
    pend = sorted(k for k, v in got.items() if v not in ("success", "skipped", "neutral"))
    if pend:
        return "pending", ",".join(pend)
    return "green", ""


def queue_state(status: str | None) -> tuple[str, str]:
    if not status:
        return "not queued", ""
    s = status
    m = re.match(r"in TRAIN (\S+) #\d+ \((\w+), position (\d+)", s)
    if m:
        return "in train", f"train {m[1]} ({m[2]}, chain position {m[3]})"
    if s.startswith("SKIPPED"):
        return "blocked", "failing or conflicting: needs its author"
    if s.startswith("waiting for a train"):
        return "waiting", "waiting for a train"
    if "parent" in s:
        return "waiting", "waiting for its parent"
    return "other", s[:80]


def build_queue_assets(args) -> dict[str, bytes]:
    now = datetime.now(UTC)
    Q = S.read_queue(args.ram)
    events = runlog.parse(S.runner_log(args.ram))
    trains = runlog.trains(events)
    token = _token(args)
    prs = S.open_prs(args.repo, token) if token else []
    by_num = {p["number"]: p for p in prs}
    by_head = {p["head"]: p["number"] for p in prs}

    grafana = _grafana(args)
    qd = QueueDepth(grafana, (now - timedelta(days=8)).timestamp(), now.timestamp())

    # Live rigs: queue depth, oldest wait, planner mode and its quote for one board.
    rigs = []
    q_live = 0.0
    for host in args.rigs.split(","):
        st = S.rig_status(host)
        row = {"rig": host.replace("hitl-", ""), "up": st is not None}
        if st:
            units = st.get("units") or []
            feats = st.get("features") or []
            row.update(
                units=len(units),
                busy=sum(1 for u in units if u.get("active")),
                queue=st.get("queue_length", 0),
                planner="on" if "quote" in feats else None,
            )
            q_live += st.get("queue_length", 0) or 0
            qt = S.rig_quote(host)
            if qt and qt.get("feasible") and qt.get("start_seconds") is not None:
                row["quote_start_min"] = r1(qt["start_seconds"] / 60)
                row["quote_estimate_min"] = r1((qt.get("estimate_seconds") or 0) / 60)
            sch = S.rig_schedule(host)
            if sch:
                row["planner"] = sch.get("mode")
        rigs.append(row)
    q_now = qd.at(now)
    if q_now is None:
        q_now = q_live

    # ----- live simulation state
    chain = []
    for c in Q["state"].get("chain", []):
        built = datetime.fromtimestamp(c.get("built") or now.timestamp(), UTC)
        for e in events:
            if e.kind == "train_infra_rerun" and e.train == c["id"] and e.t > built:
                built = e.t
        chain.append(
            model.ChainTrain(
                c["id"], [m["n"] for m in c["members"]], built, bool(c.get("hitl", True))
            )
        )
    on_chain = {m for c in chain for m in c.members}
    params = {v: model.fit(trains, events, now, v, qd.mean_during, q_now) for v in model.VARIANTS}
    gate = params["pooled"].gate_min
    queue = []
    for n, s in Q["status"].items():
        if n in on_chain or not s.startswith("waiting"):
            continue
        p = by_num.get(n)
        if p is None:
            continue  # closed or merged since the status was written
        ci, _ = ci_state(p["checks"])
        if ci == "failing":
            continue
        el = now if ci == "green" else now + timedelta(minutes=gate / 2)
        queue.append(model.QItem(n, el, Q["parents"].get(n), n not in Q["nohitl"]))
    # A parent that is still open and neither queued nor on a train blocks its stack.
    queue = model.drop_blocked_children(queue, on_chain, lambda par: par not in by_num)
    queue.sort(key=lambda it: (Q["order"].get(it.pr, 10**6), it.pr))
    st = model.State(now, chain, queue)
    sim_ids = {it.pr for it in queue} | on_chain

    # ----- backtest: today (UTC) so far, and the scores that pick the headline variant
    bt_start = datetime(now.year, now.month, now.day, tzinfo=UTC)
    if (now - bt_start) < timedelta(hours=6):
        bt_start -= timedelta(days=1)
    bt = model.backtest(
        events,
        trains,
        bt_start,
        events[-1].t if events else now,
        Q["order"],
        Q["parents"],
        Q["nohitl"],
        q_at=qd.at,
        q_mean_during=qd.mean_during,
        every_min=args.backtest_every,
        runs=args.backtest_runs,
    )
    summ = bt["summary"]

    def rank(v):
        s = summ.get(v) or {}
        cov = s.get("p90_coverage_pct") or 0
        return ((s.get("mae_min") or 1e9) * (1.0 if cov >= 70 else 1.5), v)

    headline = min(model.VARIANTS, key=rank)
    preds = {v: model.simulate(st, params[v], runs=args.runs, seed=7) for v in model.VARIANTS}

    def eta(pr, v=None):
        r = preds[v or headline].get(pr)
        if not r:
            return {}

        def f(m):
            return None if not math.isfinite(m) else iso(now + timedelta(minutes=m))

        def h(m):
            return None if not math.isfinite(m) else round(m / 60, 2)

        return {
            "eta_p10": f(r["p10"]),
            "eta_p50": f(r["p50"]),
            "eta_p90": f(r["p90"]),
            "h_p10": h(r["p10"]),
            "h_p50": h(r["p50"]),
            "h_p90": h(r["p90"]),
            "p_24h": round(r["p_24h"] * 100),
        }

    # ----- PR rows (every open PR except the trains themselves)
    desk = S.desk_projects([p["number"] for p in prs], args.rd) if args.rd else {}
    rows = []
    for p in prs:
        n = p["number"]
        if p["head"].startswith("mergetrain/"):
            continue
        qs, qdetail = queue_state(Q["status"].get(n))
        par0 = Q["parents"].get(n)
        if qs == "waiting" and n not in sim_ids and par0 and par0 in by_num:
            root, seen_r = par0, set()
            while Q["parents"].get(root) in by_num and root not in sim_ids and root not in seen_r:
                seen_r.add(root)
                nxt = Q["parents"][root]
                if nxt in sim_ids:
                    break
                root = nxt
            why = queue_state(Q["status"].get(root))[0] if root in Q["status"] else "not queued"
            qs, qdetail = "blocked", f"stack blocked at #{root} ({why})"
        elif qs == "waiting" and n not in sim_ids:
            qs, qdetail = "blocked", "required checks failing on its head"
        if n in Q["order"] and n not in Q["status"] and n not in Q["done"] and qs == "not queued":
            qs, qdetail = "queued (not seen by the runner yet)", ""
        ci, cidetail = ci_state(p["checks"])
        parent = Q["parents"].get(n) or (by_head.get(p["base"]) if p["base"] != "main" else None)
        depth, x, seen = 0, parent, set()
        while x and x not in seen and x in by_num:
            seen.add(x)
            depth += 1
            x = Q["parents"].get(x) or (
                by_head.get(by_num[x]["base"]) if by_num[x]["base"] != "main" else None
            )
        hitl = (
            "no (nohitl)"
            if n in Q["nohitl"]
            else ("yes" if n in Q["order"] else "label" if "hitl" in p["labels"] else "-")
        )
        row = {
            "pr": n,
            "title": p["title"][:120],
            "group": feature_of(p["title"], p["head"]),
            "desk": desk.get(n, ""),
            "draft": p["draft"],
            "ci": ci,
            "ci_detail": cidetail,
            "hitl": hitl,
            "queue": qs,
            "queue_detail": qdetail,
            "position": Q["order"].get(n),
            "parent": parent,
            "stack_depth": depth,
            "age_days": round(
                (now - datetime.fromisoformat(p["created"].replace("Z", "+00:00"))).total_seconds()
                / 86400,
                1,
            ),
        }
        row.update(eta(n))
        rows.append(row)
    # Landing order first (by p50), then blocked queued PRs, then the rest.
    rows.sort(
        key=lambda r: (
            r.get("h_p50") is None,
            r.get("h_p50") or 0,
            r["queue"] == "not queued",
            r["pr"],
        )
    )
    # Queue position as a rank among queued PRs.
    ranked = sorted(
        (r for r in rows if r["position"] is not None and r["queue"] != "not queued"),
        key=lambda r: r["position"],
    )
    for i, r in enumerate(ranked):
        r["position"] = i + 1
    for r in rows:
        if r["queue"] == "not queued":
            r["position"] = None

    # ----- per feature: when does all of its queued work land?
    groups = []
    for g in sorted({r["group"] for r in rows}):
        rs = [r for r in rows if r["group"] == g]
        q50 = [r["h_p50"] for r in rs if r.get("h_p50") is not None]
        q90 = [r["h_p90"] for r in rs if r.get("h_p90") is not None]
        groups.append(
            {
                "group": g,
                "open": len(rs),
                "in_train": sum(1 for r in rs if r["queue"] == "in train"),
                "waiting": sum(
                    1
                    for r in rs
                    if r["queue"].startswith("waiting") or r["queue"].startswith("queued")
                ),
                "blocked": sum(1 for r in rs if r["queue"] == "blocked"),
                "not_queued": sum(1 for r in rs if r["queue"] == "not queued"),
                "ci_failing": sum(1 for r in rs if r["ci"] == "failing"),
                "hitl": sum(1 for r in rs if r["hitl"] == "yes"),
                "all_queued_land_p50": iso(now + timedelta(hours=max(q50))) if q50 else None,
                "all_queued_land_p90": iso(now + timedelta(hours=max(q90))) if q90 else None,
                "h_p50": max(q50) if q50 else None,
                "h_p90": max(q90) if q90 else None,
            }
        )

    # ----- ETA bands (queued PRs, sorted by p50) for the stacked-bar band panel
    bands = []
    for r in sorted(
        (r for r in rows if r.get("h_p50") is not None), key=lambda r: (r["h_p50"], r["pr"])
    ):
        lo, mid, hi = (
            r["h_p10"] or 0,
            r["h_p50"],
            r["h_p90"] if r["h_p90"] is not None else r["h_p50"],
        )
        bands.append(
            {
                "label": f"#{r['pr']} {r['group']}",
                "pr": r["pr"],
                "before_p10": lo,
                "p10_to_p50": round(mid - lo, 2),
                "p50_to_p90": round(hi - mid, 2),
                "queue": r["queue"],
            }
        )

    # ----- backtest assets
    bt_rows = []
    for x in bt["rows"]:
        if x["actual"] is None or not math.isfinite(x["p50"]):
            continue
        bt_rows.append(
            {
                "t": iso(x["t"]),
                "variant": x["variant"],
                "headline": x["variant"] == headline,
                "pr": x["pr"],
                "pred_p50_h": round(x["p50"] / 60, 2),
                "pred_p90_h": round(x["p90"] / 60, 2) if math.isfinite(x["p90"]) else None,
                "actual_h": round(x["actual"] / 60, 2),
                "err_h": round((x["p50"] - x["actual"]) / 60, 2),
            }
        )
    bt_summary = [dict(variant=v, headline=(v == headline), **s) for v, s in summ.items()]
    # Today's merges: the first prediction made for each PR vs when it actually landed.
    first = {}
    for x in sorted(bt["rows"], key=lambda r: r["t"]):
        if x["variant"] == headline and x["actual"] is not None and x["pr"] not in first:
            first[x["pr"]] = x
    merged_today = [
        {
            "pr": pr,
            "title": (by_num.get(pr) or {}).get("title", "")[:90],
            "first_predicted_at": iso(x["t"]),
            "pred_p50": (
                iso(x["t"] + timedelta(minutes=x["p50"])) if math.isfinite(x["p50"]) else None
            ),
            "pred_p90": (
                iso(x["t"] + timedelta(minutes=x["p90"])) if math.isfinite(x["p90"]) else None
            ),
            "merged": iso(x["t"] + timedelta(minutes=x["actual"])),
            "err_h": round((x["p50"] - x["actual"]) / 60, 2) if math.isfinite(x["p50"]) else None,
            "within_p90": x["actual"] <= x["p90"],
        }
        for pr, x in sorted(
            first.items(), key=lambda kv: kv[1]["t"] + timedelta(minutes=kv[1]["actual"])
        )
    ]

    par_rows = []
    for v, p in params.items():
        par_rows.append(
            {
                "variant": v,
                "headline": v == headline,
                "trains_fitted": p.n_trains,
                "train_p50_min": r1(model.q(p.dur, 0.5) * p.mult),
                "train_p90_min": r1(model.q(p.dur, 0.9) * p.mult),
                "p_red_pct": round(100 * p.p_red, 1),
                "p_cancel_pct": round(100 * p.p_cancel, 1),
                "red_is_real_pct": round(100 * p.p_culprit_fails, 1),
                "conflicts_per_merge": round(p.conflicts_per_merge, 2),
                "rebase_p50_min": r1(model.q([x for x in p.rebase_min if math.isfinite(x)], 0.5)),
                "K": p.k,
                "queue_depth_now": r1(p.q_now),
                "queue_depth_ref": r1(p.q_ref),
                "b_per_queued": round(p.b_q, 4),
                "r_depth_duration": None if p.r_q is None else round(p.r_q, 2),
                "congestion_mult": round(p.mult, 2),
            }
        )
    meta = {
        "generated_at": iso(now),
        "headline_variant": headline,
        "open_prs": len(rows),
        "queued": sum(1 for r in rows if r["queue"] != "not queued"),
        "in_train": sum(1 for r in rows if r["queue"] == "in train"),
        "blocked": sum(1 for r in rows if r["queue"] == "blocked"),
        "with_eta": sum(1 for r in rows if r.get("h_p50") is not None),
        "backtest_from": iso(bt_start),
        "backtest_mae_h": (
            r1((summ.get(headline) or {}).get("mae_min", 0) / 60) if summ.get(headline) else None
        ),
        "backtest_p90_coverage_pct": (summ.get(headline) or {}).get("p90_coverage_pct"),
        "backtest_p10_p90_coverage_pct": (summ.get(headline) or {}).get("p10_p90_coverage_pct"),
        "fleet_queue_depth": r1(q_now),
    }
    return {
        "landing-prs.json": dumps(rows),
        "landing-groups.json": dumps(groups),
        "landing-bands.json": dumps(bands),
        "landing-rigs.json": dumps(rigs),
        "landing-params.json": dumps(par_rows),
        "landing-backtest.json": dumps(bt_summary),
        "landing-backtest-rows.json": dumps(bt_rows),
        "landing-merged-today.json": dumps(merged_today),
        "landing-meta.json": dumps([meta]),
    }


# ---------------------------------------------------------------------------- planner
def build_planner_assets(args) -> dict[str, bytes]:
    grafana = _grafana(args)
    if grafana is None:
        raise SystemExit("planner: needs GRAFANA_TOKEN (or --grafana-token-file)")
    now = time.time()
    start = now - args.planner_hours * 3600
    modes_raw = grafana.range("max by (host, mode) (hitl_schedule_planner)", start, now, 600)
    since, latest = {}, {}
    for lb, pts in modes_raw:
        h, m = lb.get("host"), lb.get("mode")
        ts = [t / 1000 for t, v in pts if v]
        if not ts:
            continue
        if m in ("shadow", "on"):
            since[h] = min(since.get(h, ts[0]), ts[0])
        if h not in latest or ts[-1] > latest[h][1]:
            latest[h] = (m, ts[-1])
    modes = {h: m for h, (m, _) in latest.items()}
    hosts = sorted(h for h, m in modes.items() if m in ("shadow", "on"))
    if not hosts:
        raise SystemExit("planner: no rig in shadow/on")
    sel = "|".join(hosts)
    series = grafana.chunked(f'hitl_schedule_event{{host=~"{sel}"}}', start, now, 30)
    scr = planner.series_to_scrapes(series)
    # Scarce = a board type with at most two distinct boards seen on that rig.
    seen_units = defaultdict(set)
    for (h, _), units in scr.items():
        for unit, evs in units.items():
            for _, kind, state, _ in evs:
                if kind in ("running", "planned") and state:
                    seen_units[(h, planner._type_of(planner._shape(state)))].add(unit)
    unit_counts = {k: len(v) for k, v in seen_units.items()}
    resv = planner.reservations(scr, unit_counts)
    queued = [r for r in resv if r["planned_start"] is not None and r["actual_start"] is not None]
    immediate = Counter(
        r["host"]
        for r in resv
        if r["planned_start"] is None
        and r["actual_start"] is not None
        and r["first_seen"] >= since.get(r["host"], 0)
    )
    summ = planner.summary(resv, modes)
    for row in summ:
        if row["class"] == "all":
            row["granted_without_queueing"] = immediate.get(row["host"], 0)
    inv = planner.inversions(resv)
    overtaken = Counter()
    for x in inv:
        overtaken[(x["host"], x["plan_first"])] += 1
    inv_sum = []
    for h in hosts:
        qs = [r for r in queued if r["host"] == h]
        ov = {k[1] for k in overtaken if k[0] == h}
        inv_sum.append(
            {
                "host": h,
                "queued_reservations": len(qs),
                "overtaken_by_later_planned": len(ov),
                "overtaken_pct": round(100 * len(ov) / len(qs), 1) if qs else None,
                "inverted_pairs": sum(1 for x in inv if x["host"] == h),
                "placement_differs_pct": round(
                    100
                    * sum(1 for r in qs if r["same_units"] is False)
                    / max(1, sum(1 for r in qs if r["same_units"] is not None)),
                    1,
                ),
            }
        )
    # Hourly planned vs actual wait (p50), per host, for the time series.
    hourly = defaultdict(lambda: defaultdict(list))
    for r in queued:
        hr = int(r["first_seen"] // 3600 * 3600)
        hourly[(r["host"], hr)]["planned"].append(r["planned_wait_min"])
        hourly[(r["host"], hr)]["actual"].append(r["actual_wait_min"])
    ts_rows = []
    for (h, hr), d in sorted(hourly.items(), key=lambda kv: kv[0][1]):
        for k, v in d.items():
            ts_rows.append(
                {
                    "t": iso(hr + 1800),
                    "series": f"{h.replace('hitl-', '')} {k}",
                    "p50_min": planner._q(v, 0.5),
                }
            )
    # Gantt: plan at T0 = now - gantt_hours vs what ran since.
    host_units = defaultdict(set)
    for (h, ts), units in scr.items():
        if ts >= now - 24 * 3600:
            host_units[h].update(units)
    g_rows = planner.gantt(scr, resv, host_units, now - args.gantt_hours * 3600, now, 60)
    # Change points only (state-timeline holds a value until the next point).
    comp, last = [], {}
    for x in sorted(g_rows, key=lambda r: (r["row"], r["t"])):
        if last.get(x["row"]) != x["state"]:
            comp.append({"t": iso(x["t"]), "row": x["row"], "state": x["state"] or "idle"})
            last[x["row"]] = x["state"]
    resv_out = [
        {
            "host": r["host"].replace("hitl-", ""),
            "id": r["id"],
            "owner": r["owner"],
            "shape": r["shape"],
            "gang": r["gang"],
            "scarce": r["scarce"],
            "binding": r["binding"],
            "first_seen": iso(r["first_seen"]),
            "planned_start": iso(r["planned_start"]),
            "actual_start": iso(r["actual_start"]),
            "planned_wait_min": r["planned_wait_min"],
            "actual_wait_min": r["actual_wait_min"],
            "slip_min": r["slip_min"],
            "planned_units": " ".join(r["planned_units"]),
            "actual_units": " ".join(r["actual_units"]),
            "same_units": r["same_units"],
        }
        for r in queued
    ]
    mode_rows = [
        {"host": h.replace("hitl-", ""), "mode": m, "shadow_since": iso(since.get(h))}
        for h, m in sorted(modes.items())
    ]
    meta = {
        "generated_at": iso(now),
        "window_from": iso(start),
        "shadow_hosts": ",".join(h.replace("hitl-", "") for h in hosts),
        "queued_reservations": len(queued),
        "gang_reservations": sum(1 for r in resv if r["gang"] > 1),
    }
    return {
        "planner-meta.json": dumps([meta]),
        "planner-modes.json": dumps(mode_rows),
        "planner-summary.json": dumps(summ),
        "planner-overtakes.json": dumps(inv_sum),
        "planner-inversions.json": dumps(sorted(inv, key=lambda x: -x["actual_gap_min"])[:60]),
        "planner-waits-ts.json": dumps(ts_rows),
        "planner-resv.json": dumps(resv_out),
        "planner-gantt.json": dumps(comp),
    }


# ------------------------------------------------------------------------------- main
def _token(args):
    if args.token_file and os.path.exists(args.token_file):
        return open(args.token_file).read().strip()
    return os.environ.get("GITHUB_TOKEN")


def _grafana(args):
    tok = os.environ.get("GRAFANA_TOKEN")
    if not tok and args.grafana_token_file and os.path.exists(args.grafana_token_file):
        tok = open(args.grafana_token_file).read().strip()
    if not tok:
        return None
    return S.GrafanaProm(os.environ.get("GRAFANA_URL") or "https://splanc.grafana.net", tok)


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("what", choices=["queue", "planner"])
    ap.add_argument("--upload", action="store_true")
    ap.add_argument("--out", help="also write the assets to this directory")
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", "fughilli/splanc"))
    ap.add_argument("--token-file", default=None)
    ap.add_argument("--grafana-token-file", default=None)
    ap.add_argument("--ram", default="/workspace/.claude/ramaudit")
    ap.add_argument("--rd", default="/workspace/.claude/reviewdesk/rd")
    ap.add_argument("--rigs", default=",".join(CI_RIGS))
    ap.add_argument("--runs", type=int, default=400)
    ap.add_argument("--backtest-runs", type=int, default=200)
    ap.add_argument("--backtest-every", type=int, default=30)
    ap.add_argument("--planner-hours", type=float, default=48)
    ap.add_argument("--gantt-hours", type=float, default=6)
    a = ap.parse_args()
    files = build_queue_assets(a) if a.what == "queue" else build_planner_assets(a)
    if a.out:
        os.makedirs(a.out, exist_ok=True)
        for name, b in files.items():
            with open(os.path.join(a.out, name), "wb") as f:
                f.write(b)
    for name, b in files.items():
        S.log(f"{name}: {len(b)} B")
    if a.upload:
        tok = _token(a)
        if not tok:
            raise SystemExit("--upload needs GITHUB_TOKEN or --token-file")
        S.upload_release(
            a.repo,
            tok,
            RELEASE_TAG,
            files,
            "Landing ETA + HITL planner data (dashboard)",
            "Dataset for the hitl-landing Grafana dashboard, rewritten by the agent container "
            "(pi/hitl/observability/landing/local_loop.sh: merge-train queue, ETAs, backtest) and by "
            ".github/workflows/hitl-landing.yaml (planner plan vs actual). Not a release.",
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
