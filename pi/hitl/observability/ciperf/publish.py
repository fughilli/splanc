#!/usr/bin/env python3
"""Build the ciperf Grafana assets and (optionally) upload them to the `ciperf-data` release.

  publish.py ci    --data ciperf.json.gz [--upload]   # CI pipelines, from ingest_ciperf.py
  publish.py local [--index I] [--upload]            # agent Bazel builds (resgov profiles)

Assets are flat JSON row lists that the Infinity datasource reads by URL (the
fxbench-data / ram-data pattern). `ci` also uploads the dataset itself as
ciperf-state.json.gz, which the next ingest seeds from. `local` runs in the agent
container, where /home/claude/resgov/profiles lives.

Env: GITHUB_TOKEN (upload), GITHUB_REPOSITORY (default fughilli/splanc).
"""
from __future__ import annotations

import argparse
import gzip
import json
import os
import sys
import urllib.error
import urllib.request
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import analyze as A  # noqa: E402

RELEASE_TAG = "ciperf-data"
TESTS_TOP = 20


def log(msg):
    print(f"[ciperf-publish] {msg}", file=sys.stderr, flush=True)


def noon(d: str) -> str:
    return f"{d}T12:00:00Z"


def r1(x):
    return None if x is None else round(x, 1)


# ----------------------------------------------------------------- CI assets
def ci_assets(data: dict, optimizations: list[dict]) -> dict[str, object]:
    runs = data["runs"]
    pipelines, daily, items = [], [], []
    by_day = defaultdict(lambda: defaultdict(list))  # day -> metric -> values

    for r in A.test_workflow(runs):
        if r["conclusion"] not in ("success", "failure"):
            continue
        m = r["gate_s"] / 60
        pipelines.append({"t": r["time"], "pipeline": f"Test gate ({r['kind']})", "min": r1(m)})
        d = r["time"][:10]
        by_day[d][f"Test gate ({r['kind']})"].append(m)
        by_day[d]["item:Test · bazel test //..."].append(
            r.get("test_steps", {}).get("Test", 0) / 60
        )
        fd = r.get("test_steps", {})
        by_day[d]["item:Test · disk cleanup"].append(
            (
                fd.get("Free runner disk space", 0)
                + fd.get("Free runner disk space (background)", 0)
                + fd.get("Wait for the disk cleanup", 0)
            )
            / 60
        )
        by_day[d]["item:Test · firmware job"].append((r.get("firmware_s") or 0) / 60)
        by_day[d]["queue:runner queue before test (Test)"].append((r.get("test_queue_s") or 0) / 60)

    hr = A.hitl_runs(runs)
    for h in hr:
        d = h["time"][:10]
        pipelines.append(
            {"t": h["time"], "pipeline": f"HITL job ({h['kind']})", "min": r1(h["job_s"] / 60)}
        )
        by_day[d][f"HITL job ({h['kind']})"].append(h["job_s"] / 60)
        if h["kind"] != "train":
            continue
        by_day[d]["item:HITL · setup (until the suite starts)"].append(h["setup_s"] / 60)
        by_day[d]["item:HITL · test selection (TD)"].append(h["select_s"] / 60)
        by_day[d]["item:HITL · disk cleanup"].append(h["free_disk_s"] / 60)
        if h["prebuild_s"]:
            by_day[d]["item:HITL · pre-build"].append(h["prebuild_s"] / 60)
        if h["pool_s"]:
            by_day[d]["item:HITL · pool tests"].append(h["pool_s"] / 60)
        by_day[d]["item:HITL · longest test (wall)"].append(h["longest_s"] / 60)
        if h["has_waits"]:
            by_day[d]["queue:rig wait of the longest test (train)"].append(h["longest_wait_s"] / 60)
            by_day[d]["item:HITL · longest test (on DUT)"].append(h["longest_active_s"] / 60)
            by_day[d]["count:DUT-hours (train runs)"].append(h["dut_hours"])
        if h["web_s"]:
            by_day[d]["item:HITL · web-OTA lane"].append(h["web_s"] / 60)
        by_day[d]["count:HITL test retries (train runs)"].append(h["retries"])
        by_day[d]["count:HITL flaky tests (train runs)"].append(h["flaky"])
        by_day[d]["queue:runner queue before hitl_tests (train)"].append(h["queue_s"] / 60)

    for tr in A.trains(data, runs):
        d = tr["built"][:10]
        by_day[d]["count:trains built"].append(1)
        by_day[d][f"count:trains {tr['outcome']}"].append(1)
        if tr["outcome"] == "red" and len(tr["members"]) > 1:
            by_day[d]["count:bisects (red multi-PR trains)"].append(1)
        if tr.get("hitl_runs", 0) > 1:
            by_day[d]["count:HITL re-runs of a train"].append(tr["hitl_runs"] - 1)
        if tr.get("merged_min") is not None:
            pipelines.append(
                {"t": tr["built"], "pipeline": "Train BUILT→MERGED", "min": r1(tr["merged_min"])}
            )
            by_day[d]["Train BUILT→MERGED"].append(tr["merged_min"])
        if tr.get("verdict_min") is not None:
            by_day[d]["Train BUILT→verdict"].append(tr["verdict_min"])
        if tr.get("boards_to_merge_min") is not None:
            pipelines.append(
                {
                    "t": tr["built"],
                    "pipeline": "Train boards green→MERGED",
                    "min": r1(tr["boards_to_merge_min"]),
                }
            )
            by_day[d]["Train boards green→MERGED"].append(tr["boards_to_merge_min"])
        if tr.get("runner_queue_max_min") is not None:
            by_day[d]["queue:runner queue, longest job of a train"].append(
                tr["runner_queue_max_min"]
            )
    for d, n in A.merged_prs_by_day(data).items():
        by_day[d]["count:PRs merged"].append(n)

    for c in A.cache_restores(runs):
        by_day[c["day"]][f"cache:{c['job']} · {c['family']}"].append(1.0 if c["hit"] else 0.0)
    for job, wf in (("test", "Test"), ("firmware", "Test"), ("hitl_tests", "HITL tests")):
        for b in A.bazel_invocations(runs, wf, job):
            if b["processes"] > 200 and b["hit_rate"] is not None:
                by_day[b["time"][:10]][f"cache:Bazel action hit rate · {job}"].append(b["hit_rate"])

    for d, metrics in sorted(by_day.items()):
        for metric, vals in metrics.items():
            kind_, _, name = metric.partition(":") if ":" in metric else ("pipeline", "", metric)
            if kind_ == "count":
                daily.append(
                    {"t": noon(d), "kind": "count", "metric": name, "value": r1(sum(vals))}
                )
            elif kind_ == "cache":
                daily.append(
                    {
                        "t": noon(d),
                        "kind": "cache",
                        "metric": name,
                        "value": round(sum(vals) / len(vals) * 100, 1),
                        "n": len(vals),
                    }
                )
            else:
                kk = {"item": "item", "queue": "queue"}.get(kind_, "pipeline")
                daily.append(
                    {
                        "t": noon(d),
                        "kind": kk,
                        "metric": name,
                        "p50": r1(A.q(vals, 0.5)),
                        "p90": r1(A.q(vals, 0.9)),
                        "n": len(vals),
                    }
                )
                if kk == "item":
                    items.append({"t": noon(d), "item": name, "p50": r1(A.q(vals, 0.5))})

    # HITL tests: per day (train + main + periodic runs) and a trailing-7-day ranking
    per_day = defaultdict(lambda: defaultdict(lambda: defaultdict(list)))
    for h in hr:
        for t, v in h["tests"].items():
            dd = per_day[h["time"][:10]][t]
            dd["wall"].append(v["secs"] / 60)
            if v["active"] is not None:
                dd["active"].append(v["active"] / 60)
                dd["wait"].append(v["wait"] / 60)
    gen = data.get("generated", "")[:10]
    recent = [h for h in hr if h["time"] >= _days_before(gen, 7)]
    window = A.hitl_test_table(recent)
    top = [t["test"] for t in window[:TESTS_TOP]]
    tests_daily = []
    for d, tests in sorted(per_day.items()):
        for t, v in tests.items():
            if t in top:
                tests_daily.append(
                    {
                        "t": noon(d),
                        "test": t,
                        "wall_p50": r1(A.q(v["wall"], 0.5)),
                        "active_p50": r1(A.q(v["active"], 0.5)),
                        "wait_p50": r1(A.q(v["wait"], 0.5)),
                        "n": len(v["wall"]),
                    }
                )
    tests_window = [
        {
            "test": t["test"],
            "units": t["units"],
            "runs": t["runs"],
            "active_p50": r1((t["active_p50"] or 0) / 60),
            "wait_p50": r1((t["wait_p50"] or 0) / 60),
            "wall_p50": r1(t["wall_p50"] / 60),
            "dut_h_per_run": r1(t["dut_h_per_run"]),
            "longest_in_run": t["critical_count"],
            "flaky": t["flaky"],
            "attempts_per_run": round(t["attempts_mean"], 2),
        }
        for t in window
    ]

    prs = {p["number"]: p for p in data.get("prs", [])}
    ann = []
    for o in optimizations:
        p = prs.get(o["pr"])
        if p and p.get("merged"):
            ann.append(
                {"t": p["merged"], "title": f"#{o['pr']} {o['title']}", "text": o.get("expect", "")}
            )
    for p in prs.values():
        if (
            p.get("merged")
            and "ci-perf" in p.get("labels", [])
            and p["number"] not in {o["pr"] for o in optimizations}
        ):
            ann.append({"t": p["merged"], "title": f"#{p['number']} (ci-perf)", "text": ""})
    ann.sort(key=lambda a: a["t"])

    return {
        "ciperf-pipelines.json": pipelines,
        "ciperf-daily.json": daily,
        "ciperf-items.json": items,
        "ciperf-tests-daily.json": tests_daily,
        "ciperf-tests-window.json": tests_window,
        "ciperf-annotations.json": ann,
        "ciperf-meta.json": {
            "generated": data.get("generated"),
            "runs": len(runs),
            "days": data.get("days"),
        },
    }


def _days_before(day: str, n: int) -> str:
    from datetime import date, timedelta

    try:
        return (date.fromisoformat(day) - timedelta(days=n)).isoformat()
    except ValueError:
        return ""


# ----------------------------------------------------------------- local assets
def local_assets(index_path: str, top: int = 8) -> dict[str, object]:
    from profile_summary import summarise

    idx = A.local_profiles(index_path)
    rows = []
    latest = {}
    for p in idx:
        rows.append(
            {
                "t": p["ts"],
                "class": p["class"],
                "wall_s": p.get("wall"),
                "critical_path_s": p.get("critical_path"),
                "cache_hit_pct": (
                    None if p.get("cache_hit_rate") is None else round(p["cache_hit_rate"] * 100, 1)
                ),
                "cold": bool(p.get("cold")),
                "processes": p.get("processes"),
                "targets": " ".join(p.get("targets", []))[:120],
            }
        )
        if p.get("profile") and os.path.exists(p["profile"]) and (p.get("wall") or 0) > 20:
            latest[p["class"]] = p
    items = []
    for c, p in sorted(latest.items()):
        try:
            s = summarise(p["profile"], c)
        except (OSError, ValueError, KeyError) as e:
            log(f"profile {p['profile']}: {e}")
            continue
        for name, sec in sorted(s["critical_path"], key=lambda x: -x[1])[:top]:
            items.append(
                {"class": c, "profile": p["id"], "t": p["ts"], "item": name[:100], "s": sec}
            )
    return {"ciperf-local.json": rows, "ciperf-local-items.json": items}


# ----------------------------------------------------------------- release upload
def _gh(url, token, method="GET", data=None, ctype="application/json"):
    req = urllib.request.Request(
        url,
        method=method,
        data=data,
        headers={
            "Authorization": f"token {token}",
            "Accept": "application/vnd.github+json",
            "Content-Type": ctype,
        },
    )
    with urllib.request.urlopen(req, timeout=120) as r:
        b = r.read()
        return json.loads(b) if b else {}


def upload(repo: str, token: str, files: dict[str, bytes]) -> None:
    api = f"https://api.github.com/repos/{repo}"
    try:
        rel = _gh(f"{api}/releases/tags/{RELEASE_TAG}", token)
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
        rel = _gh(
            f"{api}/releases",
            token,
            "POST",
            json.dumps(
                {
                    "tag_name": RELEASE_TAG,
                    "name": "CI critical-path data (dashboard)",
                    "prerelease": True,
                    "body": "Dataset for the ciperf Grafana dashboards, rewritten by .github/workflows/ciperf.yaml "
                    "(pi/hitl/observability/ciperf) and by the agent container (local builds). Not a release.",
                }
            ).encode(),
        )
        log(f"created release {RELEASE_TAG}")
    existing = {a["name"]: a["id"] for a in rel.get("assets", [])}
    for name, payload in files.items():
        if name in existing:
            _gh(f"{api}/releases/assets/{existing[name]}", token, "DELETE")
        ctype = "application/gzip" if name.endswith(".gz") else "application/json"
        _gh(
            f"https://uploads.github.com/repos/{repo}/releases/{rel['id']}/assets?name={name}",
            token,
            "POST",
            payload,
            ctype,
        )
        log(f"uploaded {name} ({len(payload)} B)")


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("mode", choices=("ci", "local"))
    ap.add_argument("--data", help="(ci) the ingest_ciperf.py dataset")
    ap.add_argument(
        "--index",
        default="/home/claude/resgov/profiles/index.json",
        help="(local) resgov profile index",
    )
    ap.add_argument("--optimizations", default=os.path.join(HERE, "optimizations.json"))
    ap.add_argument("--out-dir", default=None, help="also write the assets here")
    ap.add_argument("--upload", action="store_true")
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", "fughilli/splanc"))
    ap.add_argument("--token-file")
    a = ap.parse_args()
    if a.mode == "ci":
        data = A.load(a.data)
        with open(a.optimizations) as f:
            opts = json.load(f)
        assets = ci_assets(data, opts)
    else:
        assets = local_assets(a.index)
    blobs = {n: json.dumps(v, separators=(",", ":")).encode() for n, v in assets.items()}
    if a.mode == "ci":
        with open(a.data, "rb") as f:
            raw = f.read()
        blobs["ciperf-state.json.gz"] = raw if raw[:2] == b"\x1f\x8b" else gzip.compress(raw)
    for n, b in blobs.items():
        log(
            f"{n}: {len(b)} B"
            + (f", {len(assets[n])} rows" if isinstance(assets.get(n), list) else "")
        )
    if a.out_dir:
        os.makedirs(a.out_dir, exist_ok=True)
        for n, b in blobs.items():
            with open(os.path.join(a.out_dir, n), "wb") as f:
                f.write(b)
    if a.upload:
        token = os.environ.get("GITHUB_TOKEN") or (
            open(a.token_file).read().strip() if a.token_file else ""
        )
        if not token:
            log("no token: not uploading")
            return 1
        upload(a.repo, token, blobs)
    return 0


if __name__ == "__main__":
    sys.exit(main())
