#!/usr/bin/env python3
"""mesh_invite T3, the daily pooled check (gate v2's companion; hitl-t3-pool.yaml).

One run's T3 (3,000 pings per condition) passes small worsenings of the control link while
discovery is busy: nothing large, but up to about 0.75 points more late pings are not ruled
out. This pools every main and merge-train mesh_invite attempt of a day per rig (each run's
paired windows, from its results.json in the hitl-test-outputs artifact) and runs a one-sided
Fisher test on the late pings, busy vs quiet (mesh_invite_core.pooled_check, p < 0.001).

Output, on the `t3pool-data` release (read by dashboards/hitl-t3pool.json):
  t3pool-history.json   one row per rig per day: runs, late %, p, fail
A failing rig is also an ::error annotation and a red run (the dashboard shows it; the run
blocks nothing).

  python3 pool_t3.py --day 2026-12-27 [--upload]       # needs GITHUB_TOKEN (artifacts)
  python3 pool_t3.py --from-dir DIR                     # local results.json files, no upload
"""

from __future__ import annotations

import argparse
import glob
import hashlib
import io
import json
import os
import sys
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "harness"))
sys.path.insert(0, os.path.join(HERE, "..", "landing"))
import mesh_invite_core as core  # noqa: E402

REPO = os.environ.get("GITHUB_REPOSITORY", "fughilli/splanc")
TAG = "t3pool-data"
HISTORY = "t3pool-history.json"


def rows_from_results(results: list[dict]) -> dict[str, list[tuple[int, int, int, int]]]:
    """{rig: [run_late_counts per attempt]} from mesh_invite results.json dicts (gate v2
    runs only: those with t3.windows)."""
    out: dict[str, list[tuple[int, int, int, int]]] = {}
    for r in results:
        t3 = (r.get("phases") or {}).get("t3") or {}
        w, v2 = t3.get("windows"), t3.get("v2") or {}
        if not w or not v2.get("rig"):
            continue
        out.setdefault(v2["rig"], []).append(core.run_late_counts(w["quiet"], w["busy"]))
    return out


def day_rows(day: str, results: list[dict]) -> list[dict]:
    rows = []
    for rig, runs in sorted(rows_from_results(results).items()):
        c = core.pooled_check(runs)
        rows.append(
            {
                "day": day,
                "rig": rig,
                "runs": c["runs"],
                "late_quiet_pct": (c.get("late_pct") or [None, None])[0],
                "late_busy_pct": (c.get("late_pct") or [None, None])[1],
                "pings_quiet": c["late_quiet"][1],
                "pings_busy": c["late_busy"][1],
                "p": c.get("p"),
                "fail": c["fail"] or "",
            }
        )
    return rows


# ---- GitHub: the day's main + merge-train runs, their mesh_invite results.json --------------
class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def _get(url: str, token: str) -> bytes:
    req = urllib.request.Request(url, headers={"Authorization": f"token {token}"})
    try:
        return urllib.request.build_opener(_NoRedirect).open(req, timeout=300).read()
    except urllib.error.HTTPError as e:
        loc = e.headers.get("Location")
        if e.code in (301, 302, 303, 307) and loc:
            return urllib.request.urlopen(loc, timeout=600).read()  # signed: no token
        raise


def fetch_day(day: str, token: str) -> list[dict]:
    api = f"https://api.github.com/repos/{REPO}"
    d0 = datetime.fromisoformat(day).replace(tzinfo=timezone.utc)
    rng = f"{d0:%Y-%m-%d}..{d0 + timedelta(days=1):%Y-%m-%d}"
    results, page = [], 1
    while True:
        runs = json.loads(
            _get(
                f"{api}/actions/workflows/hitl.yaml/runs?created={rng}&per_page=100&page={page}",
                token,
            )
        )["workflow_runs"]
        if not runs:
            break
        for run in runs:
            br = run.get("head_branch") or ""
            if not (br == "main" or br.startswith("gh-readonly-queue/main/")):
                continue
            if not run.get("created_at", "").startswith(day):
                continue
            arts = json.loads(_get(f"{api}/actions/runs/{run['id']}/artifacts?per_page=100", token))
            for a in arts.get("artifacts", []):
                if a["name"] != "hitl-test-outputs" or a.get("expired"):
                    continue
                z = zipfile.ZipFile(io.BytesIO(_get(a["archive_download_url"], token)))
                seen = set()
                for n in z.namelist():
                    if "mesh_invite" in n and n.endswith("results.json"):
                        raw = z.read(n)
                        # test.outputs/ may repeat the last attempt_N's file: count it once
                        if hashlib.sha256(raw).hexdigest() not in seen:
                            seen.add(hashlib.sha256(raw).hexdigest())
                            results.append(json.loads(raw))
        page += 1
    return results


def merge_history(old: list[dict], new: list[dict]) -> list[dict]:
    keep = {(r["day"], r["rig"]): r for r in old}
    for r in new:
        keep[(r["day"], r["rig"])] = r
    return [keep[k] for k in sorted(keep)][-2000:]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument(
        "--day", default=(datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%d")
    )
    ap.add_argument("--from-dir", help="pool local results.json files instead of fetching")
    ap.add_argument("--upload", action="store_true")
    ap.add_argument("--summary", default=os.environ.get("GITHUB_STEP_SUMMARY"))
    args = ap.parse_args()
    token = os.environ.get("GITHUB_TOKEN", "")
    if args.from_dir:
        results = [
            json.load(open(f))
            for f in glob.glob(f"{args.from_dir}/**/results.json", recursive=True)
        ]
    else:
        results = fetch_day(args.day, token)
    rows = day_rows(args.day, results)
    lines = [
        f"## mesh_invite T3 pooled check, {args.day}",
        "",
        "| rig | runs | late quiet % | late busy % | p | |",
        "|---|---|---|---|---|---|",
    ]
    for r in rows:
        lines.append(
            f"| {r['rig']} | {r['runs']} | {r['late_quiet_pct']} | {r['late_busy_pct']} | "
            f"{r['p']:.2g} | {'**FAIL**' if r['fail'] else 'ok'} |"
            if r["p"] is not None
            else f"| {r['rig']} | {r['runs']} | | | | {r['fail']} |"
        )
    if not rows:
        lines.append("no gate-v2 mesh_invite attempts that day")
    text = "\n".join(lines) + "\n"
    print(text)
    if args.summary:
        with open(args.summary, "a") as f:
            f.write(text)
    if args.upload:
        import sources as S

        try:
            rel = S._request(
                f"https://api.github.com/repos/{REPO}/releases/tags/{TAG}", token=token
            )
            url = next(
                (a["browser_download_url"] for a in rel.get("assets", []) if a["name"] == HISTORY),
                None,
            )
            old = json.loads(urllib.request.urlopen(url, timeout=120).read()) if url else []
        except urllib.error.HTTPError:
            old = []
        hist = merge_history(old, rows)
        S.upload_release(
            REPO,
            token,
            TAG,
            {HISTORY: json.dumps(hist, indent=0).encode()},
            "t3pool data",
            "Data for the mesh_invite T3 pooled-check dashboard (.github/workflows/hitl-t3-pool.yaml). Not a release.",
        )
    bad = [r for r in rows if r["fail"] == "late"]
    for r in bad:
        print(
            f"::error title=mesh_invite T3 pooled check {r['rig']}::{args.day}: busy {r['late_busy_pct']} % late "
            f"vs quiet {r['late_quiet_pct']} % over {r['runs']} runs (p={r['p']:.2g})"
        )
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
