#!/usr/bin/env python3
"""Generate dashboards/hitl-landing.json: outstanding feature work, landing ETAs under
the current HITL congestion (with the estimator's backtest error), and the hitl-reserve
planner's plan vs what actually ran.

Every panel reads an asset of the `landing-data` release (publish.py) through the
Infinity datasource. No plugins: tables, stats, a stacked bar chart for the ETA bands,
time series and a state-timeline Gantt. The repo is a hidden variable holding
__GITHUB_REPOSITORY__, which grafana-dashboards.yaml replaces when it syncs.

  python3 gen_dashboard.py           # rewrite dashboards/hitl-landing.json
  python3 gen_dashboard.py --check   # CI: fail if the committed file is stale
  python3 gen_dashboard.py --push --repo fughilli/splanc   # push to Grafana now
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "dashboards", "hitl-landing.json")
INFINITY = {"type": "yesoreyeram-infinity-datasource", "uid": "grafanacloud-infinity"}
REPO_PLACEHOLDER = "__GITHUB_REPOSITORY__"
BASE = "https://github.com/${repo}/releases/download/landing-data/"
UID = "hitl-landing"


def col(selector, text=None, typ="string"):
    return {"selector": selector, "text": text or selector, "type": typ}


def tgt(asset, columns, root="$", refid="A"):
    return {
        "refId": refid,
        "datasource": INFINITY,
        "type": "json",
        "source": "url",
        "parser": "backend",
        "format": "table",
        "url": BASE + asset,
        "url_options": {"method": "GET", "data": ""},
        "root_selector": f"( $r := {root}; $exists($r) ? $r : [] )",
        "columns": columns,
    }


def text(md, w=24, h=6, title=""):
    return {
        "type": "text",
        "title": title,
        "options": {"mode": "markdown", "content": md},
        "_w": w,
        "_h": h,
    }


def row(t):
    return {"type": "row", "title": t, "collapsed": False, "panels": [], "_w": 24, "_h": 1}


def color_map(field, mapping):
    """Override: colour a text cell by value (exact values)."""
    return {
        "matcher": {"id": "byName", "options": field},
        "properties": [
            {"id": "custom.cellOptions", "value": {"type": "color-background", "mode": "basic"}},
            {
                "id": "mappings",
                "value": [
                    {
                        "type": "value",
                        "options": {
                            k: {"color": c, "index": i} for i, (k, c) in enumerate(mapping.items())
                        },
                    }
                ],
            },
        ],
    }


def width(field, px):
    return {
        "matcher": {"id": "byName", "options": field},
        "properties": [{"id": "custom.width", "value": px}],
    }


def table(title, desc, target, overrides=None, w=24, h=10, sort=None):
    p = {
        "type": "table",
        "title": title,
        "description": desc,
        "datasource": INFINITY,
        "targets": [target],
        # Infinity returns columns alphabetically: put them back in the declared order.
        "transformations": [
            {
                "id": "organize",
                "options": {"indexByName": {c["text"]: i for i, c in enumerate(target["columns"])}},
            }
        ],
        "fieldConfig": {
            "defaults": {
                "custom": {"align": "auto", "filterable": True, "cellOptions": {"type": "auto"}}
            },
            "overrides": overrides or [],
        },
        "options": {"showHeader": True, "cellHeight": "sm", "footer": {"show": False}},
        "_w": w,
        "_h": h,
    }
    if sort:
        p["options"]["sortBy"] = [{"displayName": sort[0], "desc": sort[1]}]
    return p


def stat(title, target, field, unit="none", w=4, h=4, desc="", decimals=None, thresholds=None):
    d = {
        "unit": unit,
        "color": {"mode": "thresholds"},
        "thresholds": thresholds
        or {"mode": "absolute", "steps": [{"color": "text", "value": None}]},
    }
    if decimals is not None:
        d["decimals"] = decimals
    return {
        "type": "stat",
        "title": title,
        "description": desc,
        "datasource": INFINITY,
        "targets": [target],
        "fieldConfig": {"defaults": d, "overrides": []},
        "options": {
            "reduceOptions": {"calcs": ["lastNotNull"], "fields": f"/^{field}$/", "values": False},
            "colorMode": "value",
            "graphMode": "none",
            "textMode": "value",
            "justifyMode": "center",
        },
        "_w": w,
        "_h": h,
    }


META = (
    "landing-meta.json",
    [
        col("generated_at", typ="timestamp"),
        col("headline_variant"),
        col("open_prs", typ="number"),
        col("queued", typ="number"),
        col("in_train", typ="number"),
        col("blocked", typ="number"),
        col("with_eta", typ="number"),
        col("backtest_mae_h", typ="number"),
        col("backtest_p90_coverage_pct", typ="number"),
        col("backtest_p10_p90_coverage_pct", typ="number"),
        col("fleet_queue_depth", typ="number"),
    ],
)

INTRO = """\
**Outstanding feature work, when it lands, and how the HITL scheduler behaves** (owner ask 2026-12-21).

* **Feature work:** every open PR, grouped by feature (from its title and branch), with its desk project, CI
  on its head, whether it needs HITL (`nohitl` in the merge queue = no), and where it is in the merge-train
  queue (`mergeq.txt`, `mergetrain.status`). *Stack* = PRs below it.
* **Landing ETAs:** a Monte Carlo replay of the merge-train runner (K-PR trains, ≤3 HITL trains in the
  speculative chain, only the head merges, red → bisect, cancels cascade, merges push waiting PRs into
  CONFLICT → rebase + CI gate), with every rate **measured from the runner's own log**. Bands are p10–p50–p90
  hours from now. PRs that are blocked (failing / conflicting / stacked on a blocked parent) get no ETA: they
  need their author first. **The backtest re-runs the estimator from snapshots of today's log every 30 min and
  scores it against the merges that actually happened**, so the error you see is the error you get.
* **Planner:** each rig's hitl-reserve exports its plan (`/metrics/schedule`, every 5 s). In `shadow` the plan
  is what `--planner=on` would do at that moment, while placement stays greedy (FIFO by class). Plan vs actual
  is therefore measured on shadow rigs only.
 Data: `pi/hitl/observability/landing` → release `landing-data`. Queue/ETA from the agent container
(`local_loop.sh`, every 10 min); planner from `.github/workflows/hitl-landing.yaml` (every 30 min). Public
data only (PR titles, rig names, reservation ids)."""

PLANNER_NOTE = """\
**Cutover status:** see *Planner mode per rig* (right). `shadow` = plan computed and exported, placement
unchanged; `on` = placement by the plan (owner decision). **How to read it:** *planned wait* = first planned
start − when the request was first seen queued (the ETA the planner would have quoted); *actual wait* = when
greedy actually started it. *Slip* = actual − planned start. *Overtaken* = a request the plan put first was
started after one the plan put later: there `on` and today's FIFO would differ. *Scarce/pinned* = requests
only ≤2 boards can serve (a P4, a pinned `unit=`), the case scarce-first planning protects. *Gang* =
multi-board shapes: none appear until the shaped-reservation client (#885) lands, so gang benefits cannot show
in shadow yet. Note: placement on a *different but identical* C6 is not a policy difference."""


def panels():
    P = [text(INTRO, h=9)]
    m = tgt(*META)
    P.append(row("Outstanding feature work"))
    P += [
        stat("Open PRs", m, "open_prs", w=3),
        stat("In the merge queue", m, "queued", w=3),
        stat("On a train now", m, "in_train", w=3),
        stat(
            "Blocked (needs author)",
            m,
            "blocked",
            w=3,
            thresholds={
                "mode": "absolute",
                "steps": [{"color": "text", "value": None}, {"color": "orange", "value": 10}],
            },
        ),
        stat(
            "Fleet HITL queue depth",
            m,
            "fleet_queue_depth",
            w=3,
            desc="Sum of hitl_queue_depth over rig-1/2/4/5 now (reservations waiting for a board).",
        ),
        stat(
            "Estimator error today (MAE of p50)",
            m,
            "backtest_mae_h",
            unit="h",
            w=3,
            decimals=1,
            desc=(
                "Mean |predicted p50 − actual landing| over every prediction made from today's "
                "30-min snapshots, for PRs that landed."
            ),
        ),
        stat(
            "Landed by its p90 (today)",
            m,
            "backtest_p90_coverage_pct",
            unit="percent",
            w=3,
            decimals=0,
            thresholds={
                "mode": "absolute",
                "steps": [
                    {"color": "red", "value": None},
                    {"color": "orange", "value": 70},
                    {"color": "green", "value": 85},
                ],
            },
        ),
        stat("Updated", m, "generated_at", unit="dateTimeFromNow", w=3),
    ]
    P.append(
        table(
            "Features: open work and when all of its queued PRs land",
            "One row per feature group. 'All queued land' = the latest p50 / p90 ETA among the group's queued "
            "PRs. Blocked and "
            "not-queued PRs have no ETA (they need their author or the queue first).",
            tgt(
                "landing-groups.json",
                [
                    col("group", "feature"),
                    col("open", typ="number"),
                    col("in_train", "on a train", "number"),
                    col("waiting", typ="number"),
                    col("blocked", typ="number"),
                    col("not_queued", "not queued", "number"),
                    col("ci_failing", "CI failing", "number"),
                    col("hitl", "need HITL", "number"),
                    col("all_queued_land_p50", "all queued land (p50)", "timestamp"),
                    col("all_queued_land_p90", "all queued land (p90)", "timestamp"),
                ],
            ),
            h=11,
            sort=("open", True),
        )
    )
    pr_link = {
        "matcher": {"id": "byName", "options": "PR"},
        "properties": [
            {
                "id": "links",
                "value": [
                    {
                        "title": "PR",
                        "url": "https://github.com/${repo}/pull/${__value.raw}",
                        "targetBlank": True,
                    }
                ],
            },
            {"id": "custom.width", "value": 70},
        ],
    }
    P.append(
        table(
            "Open PRs: CI, HITL, queue state and landing ETA",
            "Every open PR (train PRs excluded). Queue position is the rank in mergeq.txt among queued PRs. "
            "Parent = the PR it is "
            "stacked on (mergeq parent= or its GitHub base); stack = how many PRs are below it. ETA columns are "
            "absolute times "
            "(p10/p50/p90); P(24 h) = share of simulated futures in which it lands within a day.",
            tgt(
                "landing-prs.json",
                [
                    col("pr", "PR", "number"),
                    col("title"),
                    col("group", "feature"),
                    col("desk"),
                    col("ci", "CI"),
                    col("ci_detail", "CI detail"),
                    col("hitl", "HITL"),
                    col("queue"),
                    col("queue_detail", "where"),
                    col("position", "pos", "number"),
                    col("parent", typ="number"),
                    col("stack_depth", "stack", "number"),
                    col("eta_p10", "ETA p10", "timestamp"),
                    col("eta_p50", "ETA p50", "timestamp"),
                    col("eta_p90", "ETA p90", "timestamp"),
                    col("p_24h", "P(24 h) %", "number"),
                    col("age_days", "age (d)", "number"),
                    col("draft", typ="boolean"),
                ],
            ),
            overrides=[
                pr_link,
                width("title", 380),
                color_map(
                    "CI",
                    {
                        "green": "green",
                        "failing": "red",
                        "pending": "yellow",
                        "none": "transparent",
                    },
                ),
                color_map(
                    "queue",
                    {
                        "in train": "blue",
                        "waiting": "green",
                        "blocked": "orange",
                        "not queued": "transparent",
                    },
                ),
            ],
            h=18,
        )
    )

    P.append(row("Landing ETAs under current HITL congestion"))
    P.append(
        {
            "type": "barchart",
            "title": "ETA bands: hours from now (p10 → p50 → p90), queued PRs in landing order",
            "description": (
                "Transparent = now → p10; light = p10 → p50; dark = p50 → p90. A missing dark segment means p90 is "
                "beyond "
                "the 72 h horizon (in >10% of simulated futures the PR does not land: a real red takes it out)."
            ),
            "datasource": INFINITY,
            "targets": [
                tgt(
                    "landing-bands.json",
                    [
                        col("label"),
                        col("before_p10", "now → p10", "number"),
                        col("p10_to_p50", "p10 → p50", "number"),
                        col("p50_to_p90", "p50 → p90", "number"),
                    ],
                )
            ],
            "fieldConfig": {
                "defaults": {"unit": "h", "custom": {"fillOpacity": 85, "lineWidth": 0}, "min": 0},
                "overrides": [
                    {
                        "matcher": {"id": "byName", "options": "now → p10"},
                        "properties": [
                            {"id": "color", "value": {"mode": "fixed", "fixedColor": "transparent"}}
                        ],
                    },
                    {
                        "matcher": {"id": "byName", "options": "p10 → p50"},
                        "properties": [
                            {
                                "id": "color",
                                "value": {"mode": "fixed", "fixedColor": "super-light-blue"},
                            }
                        ],
                    },
                    {
                        "matcher": {"id": "byName", "options": "p50 → p90"},
                        "properties": [
                            {"id": "color", "value": {"mode": "fixed", "fixedColor": "blue"}}
                        ],
                    },
                ],
            },
            "options": {
                "orientation": "horizontal",
                "stacking": "normal",
                "xField": "label",
                "showValue": "never",
                "barWidth": 0.8,
                "groupWidth": 0.8,
                "legend": {"showLegend": True, "displayMode": "list", "placement": "bottom"},
                "tooltip": {"mode": "multi"},
                "xTickLabelMaxLength": 40,
            },
            "_w": 14,
            "_h": 22,
        }
    )
    P.append(
        table(
            "Rigs now: queue, planner mode and the planner's quote",
            "Live from each rig's daemon. Quote = the planner's start time for one more 1-board merge-queue "
            "request (POST /quote; "
            "shadow/on rigs only): the HITL wait a train's test would see right now.",
            tgt(
                "landing-rigs.json",
                [
                    col("rig"),
                    col("up", typ="boolean"),
                    col("planner"),
                    col("units", typ="number"),
                    col("busy", typ="number"),
                    col("queue", "queued", "number"),
                    col("quote_start_min", "quote: starts in (min)", "number"),
                    col("quote_estimate_min", "quote: est. hold (min)", "number"),
                ],
            ),
            overrides=[
                color_map("planner", {"on": "green", "shadow": "blue", "off": "transparent"})
            ],
            w=10,
            h=7,
        )
    )
    P.append(
        table(
            "Estimator parameters (measured from the runner log)",
            "pooled = trains of the last 7 days; recent = last 24 h; congestion = pooled × exp(b·(depth now − "
            "depth while past "
            "trains ran)). r = correlation of log train time with the mean HITL queue depth during the train. "
            "The headline "
            "variant is the one with the lowest backtest error.",
            tgt(
                "landing-params.json",
                [
                    col("variant"),
                    col("headline", typ="boolean"),
                    col("trains_fitted", "trains", "number"),
                    col("train_p50_min", "train p50 (min)", "number"),
                    col("train_p90_min", "train p90 (min)", "number"),
                    col("p_red_pct", "red %", "number"),
                    col("p_cancel_pct", "cancel %", "number"),
                    col("red_is_real_pct", "red is real %", "number"),
                    col("conflicts_per_merge", "conflicts/merge", "number"),
                    col("rebase_p50_min", "rebase p50 (min)", "number"),
                    col("K", typ="number"),
                    col("queue_depth_now", "depth now", "number"),
                    col("queue_depth_ref", "depth ref", "number"),
                    col("r_depth_duration", "r(depth, time)", "number"),
                    col("congestion_mult", "× now", "number"),
                ],
            ),
            w=10,
            h=7,
        )
    )
    P.append(
        table(
            "Backtest: how good the estimate was today",
            "Each variant predicted every queued PR's landing from snapshots of the log every 30 min since 00:00 "
            "UTC (only the log "
            "up to the snapshot). Scored against the actual merges: MAE / median / p90 of |p50 − actual|; bias = "
            "mean(p50 − actual) "
            "(negative = optimistic); coverage = landed by its p90, and inside [p10, p90] (ideal 90% / 80%).",
            tgt(
                "landing-backtest.json",
                [
                    col("variant"),
                    col("headline", typ="boolean"),
                    col("n_pred", "predictions", "number"),
                    col("n_scored", "landed (scored)", "number"),
                    col("mae_min", "MAE (min)", "number"),
                    col("median_abs_err_min", "median |err| (min)", "number"),
                    col("p90_abs_err_min", "p90 |err| (min)", "number"),
                    col("bias_min", "bias (min)", "number"),
                    col("p90_coverage_pct", "≤ p90 %", "number"),
                    col("p10_p90_coverage_pct", "in [p10,p90] %", "number"),
                ],
            ),
            w=10,
            h=8,
        )
    )
    P.append(row("Estimator backtest against today's merges"))
    P.append(
        {
            "type": "xychart",
            "title": "Predicted p50 vs actual landing (hours after the snapshot), headline variant",
            "description": (
                "One point per (snapshot, PR) that landed. On the diagonal = exact; below = it landed sooner than "
                "predicted."
            ),
            "datasource": INFINITY,
            "targets": [
                tgt(
                    "landing-backtest-rows.json",
                    [
                        col("actual_h", "actual (h)", "number"),
                        col("pred_p50_h", "predicted p50 (h)", "number"),
                    ],
                    root="$[headline=true]",
                )
            ],
            "fieldConfig": {
                "defaults": {"unit": "h", "custom": {"show": "points", "pointSize": {"fixed": 5}}},
                "overrides": [],
            },
            "options": {
                "mapping": "auto",
                "series": [{"x": "actual (h)", "y": "predicted p50 (h)"}],
                "dims": {"x": "actual (h)"},
                "legend": {"showLegend": False},
                "tooltip": {"mode": "single"},
            },
            "_w": 10,
            "_h": 11,
        }
    )
    P.append(
        table(
            "Landed today: the first prediction vs when it actually merged",
            "For every PR that merged today and was in the queue at a snapshot: the earliest prediction made for "
            "it (headline "
            "variant) and the actual merge. err = p50 − actual (negative = it took longer than predicted).",
            tgt(
                "landing-merged-today.json",
                [
                    col("pr", "PR", "number"),
                    col("title"),
                    col("first_predicted_at", "predicted at", "timestamp"),
                    col("pred_p50", "predicted p50", "timestamp"),
                    col("pred_p90", "predicted p90", "timestamp"),
                    col("merged", typ="timestamp"),
                    col("err_h", "err (h)", "number"),
                    col("within_p90", "≤ p90", "boolean"),
                ],
            ),
            overrides=[pr_link, width("title", 300)],
            w=14,
            h=11,
            sort=("merged", True),
        )
    )

    P.append(row("HITL planner: shadow plan vs what actually ran"))
    P.append(text(PLANNER_NOTE, w=14, h=7))
    P.append(
        table(
            "Planner mode per rig (cutover status)",
            "Latest hitl_schedule_planner per host. shadow since = first shadow/on sample in the window.",
            tgt(
                "planner-modes.json",
                [col("host", "rig"), col("mode"), col("shadow_since", "shadow since", "timestamp")],
            ),
            overrides=[color_map("mode", {"on": "green", "shadow": "blue", "off": "orange"})],
            w=10,
            h=7,
        )
    )
    P.append(
        table(
            "Planned vs actual waits by class (requests that queued; minutes)",
            "Shadow rigs, last 48 h. 'granted without queueing' = requests started at once (no plan needed). "
            "same units = started on "
            "the boards the plan picked.",
            tgt(
                "planner-summary.json",
                [
                    col("host", "rig"),
                    col("class"),
                    col("n", typ="number"),
                    col("planned_wait_p50", "planned p50", "number"),
                    col("actual_wait_p50", "actual p50", "number"),
                    col("planned_wait_p90", "planned p90", "number"),
                    col("actual_wait_p90", "actual p90", "number"),
                    col("slip_p10", "slip p10", "number"),
                    col("slip_p50", "slip p50", "number"),
                    col("slip_p90", "slip p90", "number"),
                    col("same_units_pct", "same units %", "number"),
                    col("granted_without_queueing", "granted without queueing", "number"),
                ],
            ),
            w=14,
            h=11,
        )
    )
    P.append(
        table(
            "Where on and FIFO would differ",
            "Per shadow rig: queued requests the plan put first but greedy started after a request the plan put "
            "later (overtaken), "
            "the number of such inverted pairs, and requests started on other boards than planned.",
            tgt(
                "planner-overtakes.json",
                [
                    col("host", "rig"),
                    col("queued_reservations", "queued", "number"),
                    col("overtaken_by_later_planned", "overtaken", "number"),
                    col("overtaken_pct", "overtaken %", "number"),
                    col("inverted_pairs", "inverted pairs", "number"),
                    col("placement_differs_pct", "other boards %", "number"),
                ],
            ),
            w=10,
            h=11,
        )
    )
    P.append(
        {
            "type": "timeseries",
            "title": "Planned vs actual wait, hourly p50 (requests that queued)",
            "datasource": INFINITY,
            "targets": [
                tgt(
                    "planner-waits-ts.json",
                    [col("t", "time", "timestamp"), col("series"), col("p50_min", typ="number")],
                )
            ],
            "transformations": [
                {
                    "id": "partitionByValues",
                    "options": {
                        "fields": ["series"],
                        "keepFields": False,
                        "naming": {"asLabels": True},
                    },
                }
            ],
            "fieldConfig": {
                "defaults": {
                    "unit": "m",
                    "min": 0,
                    "displayName": "${__field.labels.series}",
                    "custom": {
                        "drawStyle": "line",
                        "showPoints": "always",
                        "pointSize": 4,
                        "lineWidth": 1,
                        "spanNulls": False,
                    },
                },
                "overrides": [
                    {
                        "matcher": {"id": "byRegexp", "options": ".*planned.*"},
                        "properties": [
                            {"id": "custom.lineStyle", "value": {"fill": "dash", "dash": [6, 4]}}
                        ],
                    },
                ],
            },
            "options": {
                "legend": {"displayMode": "table", "placement": "right", "calcs": ["mean"]},
                "tooltip": {"mode": "multi"},
            },
            "_w": 24,
            "_h": 9,
        }
    )
    P.append(
        {
            "type": "state-timeline",
            "title": (
                "Gantt per board: where and when the planner first put each request (· first plan) vs what ran (· "
                "actual)"
            ),
            "description": (
                "First plan = the slot in the first plan that included the request: the ETA and boards it would have "
                "been quoted. Actual = what greedy ran. A first-plan bar left of its actual bar = the request "
                "started later than "
                "planned; on another board's row = different placement (harmless between identical C6s). Blue = the "
                "plan reserved "
                "the boards (binding). Labels: owner #id. Last 6 h."
            ),
            "datasource": INFINITY,
            "targets": [
                tgt("planner-gantt.json", [col("t", "time", "timestamp"), col("row"), col("state")])
            ],
            "transformations": [
                {"id": "sortBy", "options": {"sort": [{"field": "row", "desc": False}]}},
                {
                    "id": "partitionByValues",
                    "options": {
                        "fields": ["row"],
                        "keepFields": False,
                        "naming": {"asLabels": True},
                    },
                },
                {"id": "sortBy", "options": {"sort": [{"field": "time"}]}},
            ],
            "fieldConfig": {
                "defaults": {
                    "custom": {"fillOpacity": 80, "lineWidth": 0},
                    "color": {"mode": "fixed", "fixedColor": "green"},
                    "displayName": "${__field.labels.row}",
                    "mappings": [
                        {
                            "type": "value",
                            "options": {"idle": {"color": "transparent", "text": " ", "index": 0}},
                        },
                        {
                            "type": "regex",
                            "options": {
                                "pattern": r".*\(binding\).*",
                                "result": {"color": "blue", "index": 1},
                            },
                        },
                        {
                            "type": "regex",
                            "options": {
                                "pattern": r"^([2-9]|\d\d)x .*",
                                "result": {"color": "purple", "index": 2},
                            },
                        },
                        {
                            "type": "regex",
                            "options": {"pattern": ".*", "result": {"color": "green", "index": 3}},
                        },
                    ],
                },
                "overrides": [],
            },
            "options": {
                "showValue": "auto",
                "mergeValues": True,
                "rowHeight": 0.8,
                "alignValue": "left",
                "legend": {"showLegend": False},
                "tooltip": {"mode": "single"},
            },
            "timeFrom": "6h",
            "_w": 24,
            "_h": 30,
        }
    )
    P.append(
        table(
            "Largest disagreements: plan put A first, greedy ran B first",
            "Top 60 inverted pairs by how much earlier B actually started. A pinned or scarce request (unit=… / "
            "P4) overtaken by "
            "plain 1-board requests is the starvation the planner's scarce-first rule prevents.",
            tgt(
                "planner-inversions.json",
                [
                    col("host", "rig"),
                    col("plan_first", "plan put first"),
                    col("ran_first", "greedy ran first"),
                    col("plan_gap_min", "plan gap (min)", "number"),
                    col("actual_gap_min", "B ran earlier by (min)", "number"),
                    col("plan_first_binding", "A binding", "boolean"),
                ],
            ),
            h=10,
            sort=("B ran earlier by (min)", True),
        )
    )
    P.append(
        table(
            "Every queued request (shadow rigs, 48 h)",
            "first seen = first scrape that showed it queued; waits in minutes. Owner labels are cut at '@'.",
            tgt(
                "planner-resv.json",
                [
                    col("host", "rig"),
                    col("id"),
                    col("owner"),
                    col("shape"),
                    col("scarce", typ="boolean"),
                    col("binding", typ="boolean"),
                    col("first_seen", "first seen", "timestamp"),
                    col("planned_wait_min", "planned wait", "number"),
                    col("actual_wait_min", "actual wait", "number"),
                    col("slip_min", "slip", "number"),
                    col("planned_units", "planned boards"),
                    col("actual_units", "ran on"),
                ],
            ),
            h=12,
            sort=("first seen", True),
        )
    )
    return P


def layout(ps):
    x = y = rowh = 0
    out = []
    for i, p in enumerate(ps):
        w, h = p.pop("_w"), p.pop("_h")
        if x + w > 24:
            x, y, rowh = 0, y + rowh, 0
        p["gridPos"] = {"x": x, "y": y, "w": w, "h": h}
        p["id"] = i + 1
        x += w
        rowh = max(rowh, h)
        if x >= 24:
            x, y, rowh = 0, y + rowh, 0
        out.append(p)
    return out


def dashboard():
    return {
        "uid": UID,
        "title": "Feature work, landing ETAs & HITL planner",
        "tags": ["hitl", "ci", "splanc", "planner"],
        "timezone": "browser",
        "schemaVersion": 39,
        "editable": True,
        "refresh": "",
        "time": {"from": "now-2d", "to": "now"},
        "templating": {
            "list": [
                {
                    "name": "repo",
                    "type": "constant",
                    "hide": 2,
                    "query": REPO_PLACEHOLDER,
                    "current": {"text": REPO_PLACEHOLDER, "value": REPO_PLACEHOLDER},
                }
            ]
        },
        "links": [
            {
                "title": "pipeline (pi/hitl/observability/landing)",
                "type": "link",
                "targetBlank": True,
                "url": "https://github.com/${repo}/tree/main/pi/hitl/observability/landing",
            },
            {"title": "Live schedule", "type": "link", "url": "/d/hitl-schedule"},
            {"title": "CI critical path", "type": "link", "url": "/d/ciperf"},
        ],
        "panels": layout(panels()),
    }


def render():
    return json.dumps(dashboard(), indent=1, ensure_ascii=False) + "\n"


def push(repo: str, token_file: str, url: str = "https://splanc.grafana.net") -> None:
    body = json.loads(render().replace(REPO_PLACEHOLDER, repo))
    token = open(token_file).read().strip()
    payload = json.dumps(
        {
            "dashboard": dict(body, id=None),
            "overwrite": True,
            "folderUid": "",
            "message": "landing gen_dashboard.py --push",
        }
    ).encode()
    req = urllib.request.Request(
        f"{url}/api/dashboards/db",
        data=payload,
        method="POST",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        print(r.read().decode())


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--push", action="store_true")
    ap.add_argument("--repo", default="fughilli/splanc")
    ap.add_argument("--token-file", default="/workspace/credentials/grafana_local.token")
    a = ap.parse_args()
    out = render()
    if a.check:
        with open(OUT) as f:
            if json.load(f) != json.loads(out):
                print(f"{OUT} is stale: run gen_dashboard.py", file=sys.stderr)
                return 1
        return 0
    with open(OUT, "w") as f:
        f.write(out)
    if a.push:
        push(a.repo, a.token_file)
    return 0


if __name__ == "__main__":
    sys.exit(main())
