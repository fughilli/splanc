#!/usr/bin/env python3
"""Generate dashboards/ciperf.json: CI and build critical-path performance over time.

Every panel reads an asset of the `ciperf-data` release (publish.py) through the
Infinity datasource, filtered server-side by a JSONata root selector. The repo is a
hidden variable holding __GITHUB_REPOSITORY__, which grafana-dashboards.yaml replaces
when it syncs. Merges of optimization PRs (optimizations.json, or the `ci-perf` label)
are annotations, so every panel shows before / after.

  python3 gen_dashboard.py           # rewrite dashboards/ciperf.json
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
OUT = os.path.join(HERE, "..", "dashboards", "ciperf.json")
INFINITY = {"type": "yesoreyeram-infinity-datasource", "uid": "grafanacloud-infinity"}
REPO_PLACEHOLDER = "__GITHUB_REPOSITORY__"
BASE = "https://github.com/${repo}/releases/download/ciperf-data/"
UID = "ciperf"


def col(selector, text, typ="string"):
    return {"selector": selector, "text": text, "type": typ}


def tgt(asset, root, columns, refid="A", fmt="table"):
    return {
        "refId": refid,
        "datasource": INFINITY,
        "type": "json",
        "source": "url",
        "parser": "backend",
        "format": fmt,
        "url": BASE + asset,
        "url_options": {"method": "GET", "data": ""},
        "root_selector": f"( $r := {root}; $exists($r) ? $r : [] )",
        "columns": columns,
    }


def partition(field):
    return {
        "id": "partitionByValues",
        "options": {"fields": [field], "keepFields": False, "naming": {"asLabels": True}},
    }


def ts_panel(
    title,
    desc,
    targets,
    unit="m",
    label_field="metric",
    draw="line",
    stack=False,
    points="auto",
    w=12,
    h=9,
    extra_overrides=None,
    transform=True,
):
    custom = {
        "drawStyle": draw,
        "showPoints": points,
        "pointSize": 5,
        "lineWidth": 2,
        "spanNulls": True,
        "fillOpacity": 60 if draw == "bars" else 0,
    }
    if stack:
        custom["stacking"] = {"mode": "normal", "group": "A"}
    p = {
        "type": "timeseries",
        "title": title,
        "description": desc,
        "datasource": INFINITY,
        "targets": targets,
        "fieldConfig": {
            "defaults": {
                "custom": custom,
                "unit": unit,
                "min": 0,
                "displayName": "${__field.labels." + label_field + "}",
            },
            "overrides": extra_overrides or [],
        },
        "options": {
            "legend": {
                "displayMode": "table",
                "placement": "bottom",
                "calcs": ["lastNotNull", "mean"],
            },
            "tooltip": {"mode": "multi", "sort": "desc"},
        },
        "_w": w,
        "_h": h,
    }
    if transform:
        p["transformations"] = [partition(label_field)]
    return p


def daily(kind, cond, value="p50", unit="m"):
    return tgt(
        "ciperf-daily.json",
        f"$[kind='{kind}'{' and ' + cond if cond else ''}]",
        [col("t", "time", "timestamp"), col("metric", "metric"), col(value, value, "number")],
    )


INTRO = """\
**Where CI and build time goes, over time** (owner ask 2026-12-21: treat the build as a critical-path problem).
Durations are **wall time on the critical path** of each pipeline, daily p50 unless marked. Vertical markers
are merges of optimization PRs (`pi/hitl/observability/ciperf/optimizations.json`, or the `ci-perf` label), so
each panel shows before / after.

* **Merge-train gate:** BUILT → max(Test gate, iOS build, **HITL job**) → verdict → MERGED. The HITL job is
  setup (disk cleanup, Nix, Target Determinator test selection) → pre-build → **pool tests** (each test waits
  for a DUT, then runs on it; the longest one sets the pool's end) → web-OTA lane → post.
* **PR boarding gate:** the Test workflow (lint, `test`, `firmware` in parallel; `test` is critical on ~90%).
* **Local builds:** every agent Bazel build that resgov governs (`/home/claude/resgov/profiles`), by class.

Data: `pi/hitl/observability/ciperf` (ingest_ciperf.py → analyze.py → publish.py, `.github/workflows/ciperf.yaml`
every 3 h; local builds from the agent container). The written analysis is REPORT.md next to it."""


def panels():
    P = []

    def row(t):
        P.append({"type": "row", "title": t, "collapsed": False, "panels": [], "_w": 24, "_h": 1})

    P.append(
        {
            "type": "text",
            "title": "",
            "options": {"mode": "markdown", "content": INTRO},
            "_w": 24,
            "_h": 6,
        }
    )

    row("Critical path per pipeline")
    P.append(
        ts_panel(
            "Merge-train gate: BUILT → verdict → MERGED, and the HITL job (daily p50)",
            "Per merge train (draft PR `mergetrain <id>`): BUILT = PR opened; verdict = the last gating job of its "
            "runs; MERGED = the last member merged. The HITL job is that train's `hitl_tests` job wall time. "
            "Boards green → MERGED = from the train's passing `hitl_tests` to its merge: the other checks, their "
            "runner queues and the runner's merge.",
            [
                daily(
                    "pipeline",
                    "(metric='Train BUILT→MERGED' or metric='Train BUILT→verdict' or metric='HITL job (train)' "
                    "or metric='Train boards green→MERGED')",
                )
            ],
        )
    )
    P.append(
        ts_panel(
            "PR boarding gate: Test workflow (daily p50)",
            "Run start → the last of lint / test / firmware. A PR boards a train once this is green on its head.",
            [daily("pipeline", "$contains(metric, 'Test gate')")],
        )
    )
    P.append(
        ts_panel(
            "Each run: HITL job (train), Train BUILT→MERGED, boards green→MERGED, Test gate (PR)",
            "One point per run, to see the spread behind the daily p50.",
            [
                tgt(
                    "ciperf-pipelines.json",
                    "$[pipeline='HITL job (train)' or pipeline='Train BUILT→MERGED' or pipeline='Test gate (pr)' "
                    "or pipeline='Train boards green→MERGED']",
                    [
                        col("t", "time", "timestamp"),
                        col("pipeline", "pipeline"),
                        col("min", "min", "number"),
                    ],
                )
            ],
            label_field="pipeline",
            draw="points",
            points="always",
            w=24,
        )
    )
    P.append(
        ts_panel(
            "p90: merge-train gate and HITL job",
            "Daily p90 of the same series (the tail a PR author feels).",
            [
                daily(
                    "pipeline",
                    "(metric='Train BUILT→MERGED' or metric='HITL job (train)' or metric='Test gate (pr)' "
                    "or metric='Train boards green→MERGED')",
                    value="p90",
                )
            ],
        )
    )
    P.append(
        ts_panel(
            "HITL job by kind (daily p50)",
            "train = merge-train gate; main = post-merge run on main; periodic = the 6-hourly scheduled full runs; "
            "pr = a PR labelled `hitl`. All compete for the same DUTs.",
            [daily("pipeline", "$contains(metric, 'HITL job')")],
        )
    )

    row("Where the time goes: critical-path items")
    P.append(
        ts_panel(
            "HITL job (trains): items on its critical path (daily p50)",
            "setup = everything before the suite starts (includes disk cleanup and TD selection); pre-build = the "
            "separate build before side lanes; pool tests = the pool's bazel test; longest test (wall) = its rig wait "
            "+ time on the DUT; web-OTA lane = the report-only lane (after the pool until #1246).",
            [
                tgt(
                    "ciperf-items.json",
                    "$[$contains(item, 'HITL')]",
                    [
                        col("t", "time", "timestamp"),
                        col("item", "item"),
                        col("p50", "p50", "number"),
                    ],
                )
            ],
            label_field="item",
        )
    )
    P.append(
        ts_panel(
            "Test workflow: items on its critical path (daily p50)",
            "`bazel test //...` (the test job's Test step), the disk cleanup, and the firmware job (parallel, rarely critical).",  # noqa: E501
            [
                tgt(
                    "ciperf-items.json",
                    "$[$contains(item, 'Test ·')]",
                    [
                        col("t", "time", "timestamp"),
                        col("item", "item"),
                        col("p50", "p50", "number"),
                    ],
                )
            ],
            label_field="item",
        )
    )

    row("Queues and rig wait")
    P.append(
        ts_panel(
            "Queueing: rig wait of the longest HITL test, runner queues (daily p50)",
            "Rig wait = the `waited=Ns` of the longest pool test's reservation (measured since 2026-12-18). Runner "
            "queue = job created → started (GitHub's concurrent-job limit).",
            [daily("queue", "")],
        )
    )
    P.append(
        {
            "type": "barchart",
            "title": "HITL tests, last 7 days: time on a DUT vs waiting for one (p50, min)",
            "description": "Per pool test over the trailing 7 days of HITL runs (all kinds). Sorted by DUT time per "
            "run (active × units). A gang test holds `units` DUTs at once.",
            "datasource": INFINITY,
            "targets": [
                tgt(
                    "ciperf-tests-window.json",
                    "$[[0..24]]",
                    [
                        col("test", "test"),
                        col("active_p50", "on DUT", "number"),
                        col("wait_p50", "rig wait", "number"),
                        col("units", "units", "number"),
                        col("dut_h_per_run", "DUT-h / run", "number"),
                    ],
                )
            ],
            "fieldConfig": {
                "defaults": {"unit": "m", "custom": {"fillOpacity": 80}},
                "overrides": [
                    {
                        "matcher": {"id": "byName", "options": "units"},
                        "properties": [
                            {
                                "id": "custom.hideFrom",
                                "value": {"viz": True, "legend": True, "tooltip": False},
                            }
                        ],
                    },
                    {
                        "matcher": {"id": "byName", "options": "DUT-h / run"},
                        "properties": [
                            {
                                "id": "custom.hideFrom",
                                "value": {"viz": True, "legend": True, "tooltip": False},
                            }
                        ],
                    },
                ],
            },
            "options": {
                "orientation": "horizontal",
                "stacking": "normal",
                "xField": "test",
                "showValue": "never",
                "legend": {"displayMode": "list", "placement": "bottom"},
                "tooltip": {"mode": "multi"},
            },
            "_w": 12,
            "_h": 14,
        }
    )
    P.append(
        ts_panel(
            "HITL tests: time on the DUT per test (daily p50, top 20)",
            "The top 20 by DUT time over the last 7 days. Rig wait is excluded (see the bar chart).",
            [
                tgt(
                    "ciperf-tests-daily.json",
                    "$[active_p50 != null]",
                    [
                        col("t", "time", "timestamp"),
                        col("test", "test"),
                        col("active_p50", "active", "number"),
                    ],
                )
            ],
            label_field="test",
            h=14,
        )
    )

    row("Caches")
    P.append(
        ts_panel(
            "Cache hit rates (daily)",
            "actions/cache restores that found a cache (an older generation via restore-keys counts), per job and "
            "family; and the Bazel action hit rate (disk-cache hits / non-internal actions) per job.",
            [daily("cache", "", value="value")],
            unit="percent",
            w=24,
            h=10,
        )
    )

    row("Throughput and reliability")
    P.append(
        ts_panel(
            "PRs merged and trains per day",
            "PRs merged (excluding the train PRs themselves) and trains by outcome on the day they were built.",
            [daily("count", "(metric='PRs merged' or $contains(metric, 'trains'))", value="value")],
            unit="short",
            draw="bars",
        )
    )
    P.append(
        ts_panel(
            "Retries, flakes, bisects, HITL re-runs per day",
            "HITL test retries and FLAKY tests in train runs; bisects = red trains with more than one member (split "
            "or bisected); HITL re-runs = extra HITL runs of one train (infra re-queues).",
            [
                daily(
                    "count",
                    "(metric='HITL test retries (train runs)' or metric='HITL flaky tests (train runs)' or "
                    "metric='bisects (red multi-PR trains)' or metric='HITL re-runs of a train')",
                    value="value",
                )
            ],
            unit="short",
            draw="bars",
        )
    )
    P.append(
        ts_panel(
            "DUT demand of train HITL runs (unit-hours per day)",
            "Σ over completed train runs of (time on the DUT × units). Measured since 2026-12-18.",
            [daily("count", "metric='DUT-hours (train runs)'", value="value")],
            unit="short",
            draw="bars",
            w=24,
            h=7,
        )
    )

    row("Local (agent) Bazel builds")
    P.append(
        ts_panel(
            "Local builds: wall time per build class",
            "Every resgov-governed agent build (`resgov run -- bazel ...`). One point per build.",
            [
                tgt(
                    "ciperf-local.json",
                    "$[wall_s != null]",
                    [
                        col("t", "time", "timestamp"),
                        col("class", "class"),
                        col("wall_s", "wall", "number"),
                    ],
                )
            ],
            unit="s",
            label_field="class",
            draw="points",
            points="always",
        )
    )
    P.append(
        ts_panel(
            "Local builds: critical path per build class",
            "Bazel's critical path of each build: the floor no amount of parallelism removes.",
            [
                tgt(
                    "ciperf-local.json",
                    "$[critical_path_s != null]",
                    [
                        col("t", "time", "timestamp"),
                        col("class", "class"),
                        col("critical_path_s", "critical path", "number"),
                    ],
                )
            ],
            unit="s",
            label_field="class",
            draw="points",
            points="always",
        )
    )
    P.append(
        {
            "type": "table",
            "title": "Local builds: the longest critical-path items of each class's latest build",
            "datasource": INFINITY,
            "targets": [
                tgt(
                    "ciperf-local-items.json",
                    "$",
                    [
                        col("class", "class"),
                        col("item", "critical-path item"),
                        col("s", "seconds", "number"),
                        col("profile", "profile"),
                    ],
                )
            ],
            "fieldConfig": {
                "defaults": {},
                "overrides": [
                    {
                        "matcher": {"id": "byName", "options": "seconds"},
                        "properties": [{"id": "unit", "value": "s"}],
                    }
                ],
            },
            "options": {"showHeader": True},
            "_w": 24,
            "_h": 9,
        }
    )
    return P


def layout(ps):
    x = y = rowh = 0
    out = []
    for i, p in enumerate(ps):
        w, h = p.pop("_w"), p.pop("_h")
        if x + w > 24:
            x, y = 0, y + rowh
            rowh = 0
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
        "title": "CI & build critical path",
        "tags": ["ci", "build", "splanc", "perf"],
        "timezone": "browser",
        "schemaVersion": 39,
        "editable": True,
        "refresh": "",
        "time": {"from": "now-30d", "to": "now"},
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
        "annotations": {
            "list": [
                {
                    "builtIn": 1,
                    "datasource": {"type": "grafana", "uid": "-- Grafana --"},
                    "enable": True,
                    "hide": True,
                    "iconColor": "rgba(0, 211, 255, 1)",
                    "name": "Annotations & Alerts",
                    "type": "dashboard",
                },
                {
                    "datasource": INFINITY,
                    "enable": True,
                    "iconColor": "orange",
                    "name": "optimization PRs merged",
                    "target": tgt(
                        "ciperf-annotations.json",
                        "$",
                        [col("t", "time", "timestamp"), col("title", "title"), col("text", "text")],
                        refid="Anno",
                    ),
                },
            ]
        },
        "links": [
            {
                "title": "REPORT.md + pipeline",
                "type": "link",
                "targetBlank": True,
                "url": "https://github.com/${repo}/tree/main/pi/hitl/observability/ciperf",
            }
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
            "message": "ciperf gen_dashboard.py --push",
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
    text = render()
    if a.check:
        # Compare the JSON, not the bytes: the repo's prettier hook re-wraps the file.
        with open(OUT) as f:
            if json.load(f) != json.loads(text):
                print(f"{OUT} is stale: run gen_dashboard.py", file=sys.stderr)
                return 1
        return 0
    with open(OUT, "w") as f:
        f.write(text)
    if a.push:
        push(a.repo, a.token_file)
    return 0


if __name__ == "__main__":
    sys.exit(main())
