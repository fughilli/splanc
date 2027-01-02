#!/usr/bin/env python3
"""Critical-path analysis of the CI dataset (ingest_ciperf.py): report tables + Grafana rows.

  python3 analyze.py ciperf.json[.gz] [--md out.md] [--since 2026-12-07] [--profiles-index I]
  python3 analyze.py ciperf.json --splice REPORT.md     # rewrite the generated section in place

Every duration is wall time on the critical path of its pipeline unless it says otherwise.
publish.py builds the dashboard assets from the same functions, so the report and the
dashboards agree. The pipelines, as DAGs:

* Test workflow (PR boarding gate, and part of every train): lint, test, firmware run in
  parallel; the gate is the last of them to finish (`test` on ~90-96% of runs).
* HITL job (merge-train gate): setup -> test selection (Target Determinator) -> build ->
  pool tests (each test: wait for a DUT, then run on it) -> report-only web lane -> post.
  Phone lanes run beside the pool.
* Merge train: BUILT -> max(Test gate, iOS build, HITL job) -> GREEN/RED -> MERGED.
"""
from __future__ import annotations

import argparse
import gzip
import json
import os
import statistics as st
import sys
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from ingest_ciperf import iso  # noqa: E402

GATING_TEST_JOBS = ("test", "firmware", "lint")  # Test workflow jobs a PR / train waits on
RUN_STEP = "Discover and run the HITL test suite"
SPLICE_BEGIN = "<!-- ciperf:generated:begin -->"
SPLICE_END = "<!-- ciperf:generated:end -->"


def load(path: str) -> dict:
    op = gzip.open if path.endswith(".gz") else open
    with op(path, "rt") as f:
        return json.load(f)


def q(xs, p):
    xs = sorted(x for x in xs if x is not None)
    if not xs:
        return None
    k = (len(xs) - 1) * p
    lo, hi = int(k), min(int(k) + 1, len(xs) - 1)
    return xs[lo] + (xs[hi] - xs[lo]) * (k - lo)


def kind(run: dict) -> str:
    b = run.get("branch") or ""
    if b.startswith("mergetrain/"):
        return "train"
    if run["event"] == "push" and b == "main":
        return "main"
    if run["event"] in ("workflow_dispatch", "schedule"):
        return "periodic"
    return "pr"


def day(ts: str | None) -> str | None:
    return ts[:10] if ts else None


def ran_jobs(run):
    return [j for j in run["jobs"] if j["dur_s"] > 30 and j["conclusion"] not in ("skipped",)]


# ----------------------------------------------------------------- Test workflow
def test_workflow(runs):
    """Per Test run: the gate (run start -> last of lint/test/firmware) and its parts."""
    rows = []
    for r in runs:
        if r["wf"] != "Test":
            continue
        js = {j["name"]: j for j in ran_jobs(r) if j["attempt"] == r["attempt"]}
        if "firmware" not in js or "test" not in js:
            continue
        start = iso(r["started"] or r["created"])
        ends = {
            n: iso(js[n]["completed"]) for n in GATING_TEST_JOBS if n in js and js[n]["completed"]
        }
        if not ends:
            continue
        row = {
            "run": r["id"],
            "kind": kind(r),
            "time": r["created"],
            "conclusion": r["conclusion"],
            "gate_s": max(ends.values()) - start,
            "critical_job": max(ends, key=ends.get),
        }
        for n, j in js.items():
            row[f"{n}_s"] = j["dur_s"]
            row[f"{n}_queue_s"] = j["queue_s"]
            row[f"{n}_steps"] = {s["name"]: s["dur_s"] for s in j["steps"]}
        if "build-site" in js and js["build-site"]["completed"]:
            row["site_s"] = iso(js["build-site"]["completed"]) - start
        rows.append(row)
    return rows


def job_steps(runs, wf, job, min_dur=0):
    """{step: [durations]} for a job across successful runs."""
    out = defaultdict(list)
    for r in runs:
        if r["wf"] != wf:
            continue
        for j in ran_jobs(r):
            if j["name"] == job and j["dur_s"] >= min_dur and j["conclusion"] == "success":
                for s in j["steps"]:
                    out[s["name"]].append(s["dur_s"])
    return out


def bazel_invocations(runs, wf, job):
    rows = []
    for r in runs:
        if r["wf"] != wf:
            continue
        for j in ran_jobs(r):
            if j["name"] != job or "log" not in j:
                continue
            caches = j["log"]["caches"]
            for i, b in enumerate(j["log"]["bazel"]):
                procs = b.get("processes", 0)
                internal = b.get("internal", 0)
                hits = b.get("disk_cache_hit", 0) + b.get("remote_cache_hit", 0)
                rows.append(
                    {
                        "run": r["id"],
                        "kind": kind(r),
                        "time": r["created"],
                        "i": i,
                        "elapsed": b["elapsed"],
                        "critical": b["critical"],
                        "processes": procs,
                        "caches": caches,
                        "executed": max(0, procs - internal - hits),
                        "hits": hits,
                        "hit_rate": hits / (procs - internal) if procs - internal > 0 else None,
                    }
                )
    return rows


def cache_restores(runs):
    out = []
    for r in runs:
        for j in ran_jobs(r):
            for fam, res in (j.get("log") or {}).get("caches", {}).items():
                out.append(
                    {
                        "time": r["created"],
                        "day": day(r["created"]),
                        "job": j["name"],
                        "family": fam,
                        "hit": res == "hit",
                        "kind": kind(r),
                    }
                )
    return out


# ----------------------------------------------------------------- HITL
def _test_waits(log):
    """{test: max reservation wait} - a gang test waits for its units at once, so the
    max (not the sum) is its wait; a lower bound when a retry waited again."""
    w = defaultdict(int)
    for x in log["waits"]:
        if x["test"]:
            w[x["test"]] = max(w[x["test"]], x["wait"])
    return w


def hitl_runs(runs):
    """Per hitl_tests job that ran pool tests: phases + per-test wall / rig wait / active."""
    rows = []
    for r in runs:
        if r["wf"] != "HITL tests":
            continue
        for j in ran_jobs(r):
            if j["name"] != "hitl_tests" or "log" not in j:
                continue
            L = j["log"]
            tests = {t: v for t, v in L["tests"].items() if t.startswith("//pi/hitl/harness")}
            if not tests:
                continue
            steps = {s["name"]: s["dur_s"] for s in j["steps"]}
            has_waits = bool(L["waits"])  # the harness prints waited=Ns since 2026-12-18
            waits = _test_waits(L)
            invs = L["bazel"]
            prebuild = sum(
                b["elapsed"]
                for b in invs
                if b.get("processes", 0) >= 1000 and b["critical"] < 0.6 * b["elapsed"]
            )
            longest_name = max(tests, key=lambda t: tests[t]["secs"])
            longest = tests[longest_name]
            # The pool invocation: the one whose critical path is the longest test.
            pool = min(
                (b for b in invs if abs(b["critical"] - longest["secs"]) < 120),
                key=lambda b: b["elapsed"],
                default=None,
            )
            web = [v for t, v in L["tests"].items() if t.endswith(":web_ota_journey")]
            row = {
                "run": r["id"],
                "job": j["id"],
                "kind": kind(r),
                "branch": r.get("branch"),
                "time": j["started"],
                "conclusion": j["conclusion"],
                "job_s": j["dur_s"],
                "queue_s": j["queue_s"],
                "free_disk_s": steps.get("Free runner disk space", 0)
                + steps.get("Free runner disk space (background)", 0)
                + steps.get("Wait for the disk cleanup", 0),
                "select_s": steps.get("Select affected HITL tests", 0),
                "setup_s": sum(
                    d
                    for n, d in steps.items()
                    if n != RUN_STEP
                    and not n.startswith("Post ")
                    and n != "Complete job"
                    and steps
                    and True
                )
                - 0,
                "run_step_s": steps.get(RUN_STEP, 0),
                "prebuild_s": prebuild,
                "pool_s": pool["elapsed"] if pool else None,
                "build_in_pool_s": max(0.0, pool["elapsed"] - longest["secs"]) if pool else None,
                "web_s": web[0]["secs"] if web else 0.0,
                "n_tests": len(tests),
                "longest_test": longest_name.split(":")[-1],
                "longest_s": longest["secs"],
                "has_waits": has_waits,
                "longest_wait_s": waits.get(longest_name, 0) if has_waits else None,
                "retries": sum(max(0, v["attempts"] - 1) for v in tests.values()),
                "flaky": sum(1 for v in tests.values() if v["status"] == "FLAKY"),
                "failed": sum(1 for v in tests.values() if v["status"] in ("FAILED", "TIMEOUT")),
                "caches": L["caches"],
                "prebuild_hit": L["caches"].get("bazel-disk") == "hit"
                or L["caches"].get("bazel-disk-fw") == "hit",
                "tests": {},
            }
            # setup = everything before the run step that is not the run step / post steps
            pre = 0.0
            for s in j["steps"]:
                if s["name"] == RUN_STEP:
                    break
                pre += s["dur_s"]
            row["setup_s"] = pre
            for t, v in tests.items():
                w = waits.get(t, 0) if has_waits else None
                row["tests"][t.split(":")[-1]] = {
                    "secs": v["secs"],
                    "wait": w,
                    "active": (max(0.0, v["secs"] - w) if w is not None else None),
                    "status": v["status"],
                    "attempts": v["attempts"],
                    "units": max(
                        1, sum(1 for x in L["waits"] if x["test"] == t) // max(1, v["attempts"])
                    ),
                }
            if has_waits:
                row["longest_active_s"] = row["tests"][row["longest_test"]]["active"]
                row["dut_hours"] = (
                    sum((v["active"] or 0) * v["units"] for v in row["tests"].values()) / 3600
                )
            rows.append(row)
    return rows


def hitl_test_table(hr):
    agg = defaultdict(lambda: defaultdict(list))
    for h in hr:
        for t, v in h["tests"].items():
            a = agg[t]
            a["secs"].append(v["secs"])
            if v["wait"] is not None:
                a["wait"].append(v["wait"])
                a["active"].append(v["active"])
                a["dut_h"].append(v["active"] * v["units"] / 3600)
                a["units"].append(v["units"])
            a["flaky"].append(v["status"] == "FLAKY")
            a["failed"].append(v["status"] in ("FAILED", "TIMEOUT"))
            a["attempts"].append(v["attempts"])
        agg[h["longest_test"]]["longest"].append(1)
    rows = []
    for t, a in agg.items():
        rows.append(
            {
                "test": t,
                "runs": len(a["secs"]),
                "wall_p50": q(a["secs"], 0.5),
                "wall_p90": q(a["secs"], 0.9),
                "active_p50": q(a["active"], 0.5),
                "active_p90": q(a["active"], 0.9),
                "wait_p50": q(a["wait"], 0.5),
                "wait_p90": q(a["wait"], 0.9),
                "units": q(a["units"], 0.5) or 1,
                "dut_h_per_run": (sum(a["dut_h"]) / len(a["dut_h"])) if a["dut_h"] else None,
                "flaky": sum(a["flaky"]),
                "failed": sum(a["failed"]),
                "attempts_mean": st.mean(a["attempts"]),
                "critical_count": len(a["longest"]),
            }
        )
    rows.sort(key=lambda r: -((r["active_p50"] or 0) * r["units"]))
    return rows


# ----------------------------------------------------------------- trains (from GitHub)
def trains(data, runs):
    """Merge trains from their draft PRs (`mergetrain <id>: #a #b`) and their CI runs.
    BUILT = PR opened; verdict = the last gating job of the train's runs; MERGED = the
    last member's merged_at when every member merged (else red / cancelled / open)."""
    prs = {p["number"]: p for p in data.get("prs", [])}
    by_branch = defaultdict(list)
    for r in runs:
        if (r.get("branch") or "").startswith("mergetrain/"):
            by_branch[r["branch"].split("/", 1)[1]].append(r)
    out = []
    for p in prs.values():
        if "train" not in p:
            continue
        built = iso(p["created"])
        row = {
            "id": p["train"],
            "pr": p["number"],
            "built": p["created"],
            "members": p["members"],
            "closed": p["closed"],
        }
        mem = [prs.get(m) for m in p["members"]]
        merged = [iso(m["merged"]) for m in mem if m and m.get("merged")]
        closed = iso(p["closed"]) if p["closed"] else None
        if mem and len(merged) == len(mem) and closed and max(merged) <= closed + 600:
            row["outcome"] = "merged"
            row["merged_min"] = (max(merged) - built) / 60
        hitl_jobs, gate_end, red, boards_green, queue = [], None, False, None, 0.0
        for r in by_branch.get(p["train"], []):
            for j in r["jobs"]:
                # The longest a job of the train waited for a runner (created -> started).
                if j["name"] in GATING_TEST_JOBS + ("ios-build", "hitl_tests"):
                    queue = max(queue, j.get("queue_s") or 0)
            for j in ran_jobs(r):
                if (
                    j["name"] in ("test", "firmware", "lint", "ios-build", "hitl_tests")
                    and j["completed"]
                ):
                    end = iso(j["completed"])
                    gate_end = max(gate_end or 0, end)
                    red = red or j["conclusion"] == "failure"
                    if j["name"] == "hitl_tests":
                        hitl_jobs.append(j)
                        if j["conclusion"] == "success":
                            boards_green = max(boards_green or 0, end)
                    if j["name"] == "test":
                        row["test_end_min"] = (end - built) / 60
        if hitl_jobs:
            row["hitl_runs"] = len(hitl_jobs)
            row["hitl_job_min"] = max(j["dur_s"] for j in hitl_jobs) / 60
        if gate_end:
            row["verdict_min"] = (gate_end - built) / 60
        if "outcome" not in row:
            row["outcome"] = "open" if not closed else ("red" if red else "cancelled")
        if row["outcome"] == "merged" and gate_end:
            row["merge_lag_min"] = row["merged_min"] - row["verdict_min"]
        # Boards green -> merged: what the train waited for after its HITL run passed (the
        # Test / lint / firmware / iOS jobs and their runner queues, then the runner's merge).
        if row["outcome"] == "merged" and boards_green:
            row["boards_to_merge_min"] = max(0.0, row["merged_min"] - (boards_green - built) / 60)
        if queue:
            row["runner_queue_max_min"] = queue / 60
        out.append(row)
    out.sort(key=lambda t: t["built"])
    return out


def merged_prs_by_day(data):
    c = Counter()
    for p in data.get("prs", []):
        if p.get("merged") and "train" not in p:
            c[p["merged"][:10]] += 1
    return c


# ----------------------------------------------------------------- local profiles
def local_profiles(index_path):
    if not index_path or not os.path.exists(index_path):
        return []
    with open(index_path) as f:
        return json.load(f)


# ----------------------------------------------------------------- report
def fm(x):
    return "-" if x is None else f"{x / 60:.1f}"


def fp(x):
    return "-" if x is None else f"{x * 100:.0f}%"


def render(data, since=None, index=None) -> str:
    runs = [r for r in data["runs"] if not since or r["created"] >= since]
    L = []
    w = L.append
    w(
        f"_Data: {len(runs)} workflow runs (Test, HITL tests, macOS) created {runs[0]['created'][:10]} .. "
        f"{runs[-1]['created'][:10]}; generated {data['generated'][:16]}Z by `pi/hitl/observability/ciperf` "
        f"(`analyze.py --splice`). Minutes unless marked._\n"
    )

    tw = test_workflow(runs)
    w("### Test workflow: the PR boarding gate\n")
    w(
        "| kind | runs | gate p50 | gate p90 | `test` p50 | `firmware` p50 | site ready p50 | critical job |"
    )
    w("|---|---|---|---|---|---|---|---|")
    for k in ("train", "pr", "main"):
        rr = [r for r in tw if r["kind"] == k and r["conclusion"] in ("success", "failure")]
        if not rr:
            continue
        cj = Counter(r["critical_job"] for r in rr)
        w(
            f"| {k} | {len(rr)} | {fm(q([r['gate_s'] for r in rr], .5))} | {fm(q([r['gate_s'] for r in rr], .9))} | "
            f"{fm(q([r.get('test_s') for r in rr], .5))} | {fm(q([r.get('firmware_s') for r in rr], .5))} | "
            f"{fm(q([r.get('site_s') for r in rr], .5))} | "
            + ", ".join(f"{n} {c * 100 // len(rr)}%" for n, c in cj.most_common(2))
            + " |"
        )
    qs = [r.get("test_queue_s") for r in tw]
    w(
        f"\nRunner queueing before `test` starts: p50 {fm(q(qs, .5))}, p90 {fm(q(qs, .9))} "
        "(GitHub's concurrent-job limit).\n"
    )

    for job, wf in (("test", "Test"), ("firmware", "Test"), ("hitl_tests", "HITL tests")):
        steps = job_steps(runs, wf, job, min_dur=120)
        w(f"`{job}` job, steps by p50 (successful runs):\n")
        w("| step | n | p50 | p90 |")
        w("|---|---|---|---|")
        for n, ds in sorted(steps.items(), key=lambda kv: -(q(kv[1], 0.5) or 0))[:7]:
            w(f"| {n[:70]} | {len(ds)} | {fm(q(ds, .5))} | {fm(q(ds, .9))} |")
        w("")

    w("### Caches\n")
    w(
        "Bazel invocations by whether the job's actions/cache restore hit (an older generation via restore-keys counts as a hit):\n"  # noqa: E501
    )
    w(
        "| job | restore | invocations | Bazel elapsed p50 | executed actions p50 | disk-cache hit rate p50 |"
    )
    w("|---|---|---|---|---|---|")
    for job, wf in (
        ("test", "Test"),
        ("firmware", "Test"),
        ("traceability-report", "Test"),
        ("hitl_tests", "HITL tests"),
    ):
        bi = [b for b in bazel_invocations(runs, wf, job) if b["processes"] > 200]
        for res in ("hit", "miss"):
            bb = [
                b
                for b in bi
                if any(v == res for k, v in b["caches"].items() if k.startswith("bazel-disk"))
            ]
            if bb:
                w(
                    f"| {job} | {res} | {len(bb)} | {fm(q([b['elapsed'] for b in bb], .5))} | "
                    f"{q([b['executed'] for b in bb], .5):.0f} | {fp(q([b['hit_rate'] for b in bb], .5))} |"
                )
    cr = cache_restores(runs)
    fam = defaultdict(lambda: [0, 0])
    for c in cr:
        fam[(c["job"], c["family"])][0] += c["hit"]
        fam[(c["job"], c["family"])][1] += 1
    w(
        "\nactions/cache restore hit rate: "
        + "; ".join(
            f"{jn} `{f}` {h * 100 // n}% of {n}"
            for (jn, f), (h, n) in sorted(fam.items())
            if n >= 20
        )
        + ".\n"
    )

    hr = hitl_runs(runs)
    w("### HITL job: the merge-train gate\n")
    w(
        "| kind | runs | job p50 | job p90 | setup p50 | of which TD select | pre-build (miss / hit) | pool p50 | longest test p50 | its rig wait p50 | web lane p50 | retries/run |"  # noqa: E501
    )
    w("|---|---|---|---|---|---|---|---|---|---|---|---|")
    for k in ("train", "main", "periodic", "pr"):
        rr = [h for h in hr if h["kind"] == k]
        if not rr:
            continue
        pm = [h["prebuild_s"] for h in rr if h["prebuild_s"] and not h["prebuild_hit"]]
        ph = [h["prebuild_s"] for h in rr if h["prebuild_s"] and h["prebuild_hit"]]
        ww = [h["web_s"] for h in rr if h["web_s"]]
        w(
            f"| {k} | {len(rr)} | {fm(q([h['job_s'] for h in rr], .5))} | {fm(q([h['job_s'] for h in rr], .9))} | "
            f"{fm(q([h['setup_s'] for h in rr], .5))} | {fm(q([h['select_s'] for h in rr], .5))} | "
            f"{fm(q(pm, .5))} / {fm(q(ph, .5))} | {fm(q([h['pool_s'] for h in rr], .5))} | "
            f"{fm(q([h['longest_s'] for h in rr], .5))} | {fm(q([h['longest_wait_s'] for h in rr if h['has_waits']], .5))} | "  # noqa: E501
            f"{fm(q(ww, .5))} ({len(ww)}) | {st.mean(h['retries'] for h in rr):.1f} |"
        )
    wr = [h for h in hr if h["has_waits"]]
    if wr:
        dh = defaultdict(lambda: defaultdict(float))
        for h in wr:
            dh[h["time"][:10]][h["kind"]] += h.get("dut_hours", 0)
        w(
            "\nDUT demand (completed runs only; unit-hours of active, on-DUT time) by day and kind: "
            + "; ".join(
                f"{d}: " + ", ".join(f"{k} {v:.0f}" for k, v in sorted(x.items()))
                for d, x in sorted(dh.items())
            )
            + ".\n"
        )
    tt = hitl_test_table(hr)
    w(
        "HITL tests ranked by DUT time per run (active x units; rig wait is measured since 2026-12-18):\n"
    )
    w(
        "| test | runs | units | active p50 | active p90 | wait p50 | wait p90 | wall p50 | longest in run | flaky | attempts/run |"  # noqa: E501
    )
    w("|---|---|---|---|---|---|---|---|---|---|---|")
    for t in tt[:25]:
        w(
            f"| {t['test']} | {t['runs']} | {t['units']:.0f} | {fm(t['active_p50'])} | {fm(t['active_p90'])} | "
            f"{fm(t['wait_p50'])} | {fm(t['wait_p90'])} | {fm(t['wall_p50'])} | {t['critical_count']} | {t['flaky']} | "
            f"{t['attempts_mean']:.2f} |"
        )
    w("")

    tr = trains(data, runs)
    if tr:
        w("### Merge trains (from the train PRs)\n")
        w(
            "| outcome | trains | BUILT->verdict p50 | p90 | BUILT->MERGED p50 | p90 | HITL job p50 | Test job end p50 |"  # noqa: E501
        )
        w("|---|---|---|---|---|---|---|---|")
        for o in ("merged", "red", "cancelled"):
            rr = [t for t in tr if t["outcome"] == o]
            if not rr:
                continue
            w(
                f"| {o} | {len(rr)} | {fs(q([t.get('verdict_min') for t in rr], .5))} | {fs(q([t.get('verdict_min') for t in rr], .9))} | "  # noqa: E501
                f"{fs(q([t.get('merged_min') for t in rr], .5))} | {fs(q([t.get('merged_min') for t in rr], .9))} | "
                f"{fs(q([t.get('hitl_job_min') for t in rr], .5))} | {fs(q([t.get('test_end_min') for t in rr], .5))} |"
            )
        mp = merged_prs_by_day(data)
        w(
            f"\n{len(tr)} trains; PRs merged per day: "
            + ", ".join(f"{d[5:]} {n}" for d, n in sorted(mp.items())[-14:])
            + ".\n"
        )

    lp = local_profiles(index)
    if lp:
        w("### Local (agent) Bazel builds (resgov profiles)\n")
        w(
            "| class | builds | wall p50 (s) | wall p90 (s) | critical path p50 (s) | cache hit p50 | cold |"
        )
        w("|---|---|---|---|---|---|---|")
        by = defaultdict(list)
        for p in lp:
            by[p["class"]].append(p)
        for c, ps in sorted(by.items()):
            ch = [p.get("cache_hit_rate") for p in ps if p.get("cache_hit_rate") is not None]
            w(
                f"| {c} | {len(ps)} | {fs(q([p.get('wall') for p in ps], .5))} | {fs(q([p.get('wall') for p in ps], .9))} | "  # noqa: E501
                f"{fs(q([p.get('critical_path') for p in ps], .5))} | {fp(q(ch, .5))} | {sum(1 for p in ps if p.get('cold'))} |"  # noqa: E501
            )
        w("")
    return "\n".join(L)


def fs(x):
    return "-" if x is None else f"{x:.0f}"


def splice(path: str, md: str) -> None:
    with open(path) as f:
        text = f.read()
    a, b = text.index(SPLICE_BEGIN) + len(SPLICE_BEGIN), text.index(SPLICE_END)
    with open(path, "w") as f:
        f.write(text[:a] + "\n" + md + "\n" + text[b:])


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("data")
    ap.add_argument("--md", default="-")
    ap.add_argument("--splice", help="replace the generated section of this markdown file")
    ap.add_argument("--since")
    ap.add_argument("--profiles-index", default="/home/claude/resgov/profiles/index.json")
    a = ap.parse_args()
    md = render(load(a.data), a.since, a.profiles_index)
    if a.splice:
        splice(a.splice, md)
    elif a.md == "-":
        print(md)
    else:
        with open(a.md, "w") as f:
            f.write(md + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
