#!/usr/bin/env python3
"""CI critical-path ingest: GitHub Actions runs/jobs/steps + parsed job logs + merge trains.

Treats CI as a DAG and records, per workflow run, everything needed to find the
critical path and rank what sits on it:

* run / job / step wall times and queueing (job created -> started),
* per job log: Bazel invocations (Elapsed, Critical Path, process counts, disk-cache
  hits), actions/cache restore hit|miss per cache family,
* per hitl_tests job: per-test wall time, attempts, status and the rig wait inside
  it (the harness prints `reserved: ... waited=Ns` per reservation),
* merge trains (BUILT -> GREEN/RED -> MERGED) from the merge runner's log, when
  given one (--trains-log); trains are local-only today.

Output: a compact JSON dataset (default data/ciperf.json) consumed by
`report.py` (REPORT.md tables) and `gen_dashboard.py` (Grafana via Infinity, served
from the `ciperf-data` release like fxbench-data / ram-data).

stdlib only. Idempotent: every completed run's jobs + parsed log summaries are cached
under --cache (one JSON per run), so re-runs only fetch new runs.

Env: GITHUB_TOKEN (or --token-file).
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import gzip
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

REPO = "fughilli/splanc"
API = "https://api.github.com"
HERE = os.path.dirname(os.path.abspath(__file__))

# Workflows on the merge critical path (+ macOS, which gates main pushes).
WORKFLOWS = {"test.yaml": "Test", "hitl.yaml": "HITL tests", "macos.yaml": "macOS"}
# Jobs whose logs we parse (the heavy Bazel ones).
MIN_RUN_S = 120
LOG_JOBS = {"test", "firmware", "build-site", "traceability-report", "hitl_tests"}

_TS = r"^(?P<ts>\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) "
_ANSI = re.compile(r"\x1b\[[0-9;]*m")
_ELAPSED = re.compile(r"Elapsed time: (?P<el>[\d.]+)s, Critical Path: (?P<cp>[\d.]+)s")
_PROCS = re.compile(r"INFO: (?P<n>\d+) process(?:es)?: (?P<rest>.*)$")
_PROC_PART = re.compile(r"(?P<n>\d+) (?P<kind>[a-z][a-z \-]*[a-z])")
_ANALYZED = re.compile(
    r"Analyzed (?P<n>\d+) targets? \((?P<pk>\d+) packages loaded, (?P<cfg>\d+) targets configured\)"
)
_CACHE_MISS = re.compile(r"Cache not found for input keys: (?P<k>[^,\s]+)")
_CACHE_HIT = re.compile(r"Cache restored from key: (?P<k>\S+)")
_CACHE_SIZE = re.compile(r"Cache Size: ~(?P<mb>\d+) MB")
_HEADER = re.compile(r"=+ Test output for (?P<t>//[^\s:]+:[^\s:]+):")
_RESERVED = re.compile(
    r"reserved: id=\S+ on (?P<srv>\S+) unit=(?P<unit>\S+) class=(?P<cls>\S+) waited=(?P<w>\d+)s"
)
_SUMMARY = re.compile(
    r"^(?P<t>//\S+)\s+(?:\(cached\) )?(?P<st>PASSED|FAILED|FLAKY|TIMEOUT|NO STATUS|INCOMPLETE)"
    r"(?:, failed in (?P<f>\d+) out of (?P<a>\d+))?(?: in (?:(?P<b>\d+) out of (?P<c>\d+) in )?(?P<s>[\d.]+)s)?"
)
_STEP = re.compile(r"##\[group\]Run (?P<name>.*)$")


def log(msg: str) -> None:
    print(f"[ciperf] {msg}", file=sys.stderr, flush=True)


def iso(s: str | None) -> float | None:
    if not s:
        return None
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):  # noqa: D401 - urllib hook
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


class GH:
    def __init__(self, token: str):
        self.token = token

    def get(self, path: str, retries: int = 6):
        url = path if path.startswith("http") else f"{API}/repos/{REPO}{path}"
        for i in range(retries):
            req = urllib.request.Request(
                url,
                headers={
                    "Authorization": f"token {self.token}",
                    "Accept": "application/vnd.github+json",
                },
            )
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    return json.loads(r.read() or b"{}")
            except urllib.error.HTTPError as e:
                if (
                    e.code in (403, 429)
                    and "rate limit" in e.read().decode(errors="replace").lower()
                ):
                    time.sleep(60)
                    continue
                if e.code >= 500 and i < retries - 1:
                    time.sleep(5 * (i + 1))
                    continue
                raise
            except (urllib.error.URLError, TimeoutError, ConnectionError):
                if i == retries - 1:
                    raise
                time.sleep(5 * (i + 1))

    def job_log(self, job_id: int) -> str | None:
        """Logs 302 to a signed blob URL that 403s if the auth header follows: fetch bare."""
        req = urllib.request.Request(
            f"{API}/repos/{REPO}/actions/jobs/{job_id}/logs",
            headers={"Authorization": f"token {self.token}"},
        )
        for i in range(4):
            try:
                with _OPENER.open(req, timeout=60) as r:
                    return r.read().decode("utf-8", "replace")
            except urllib.error.HTTPError as e:
                if e.code in (301, 302, 303, 307):
                    try:
                        with urllib.request.urlopen(e.headers["Location"], timeout=180) as r:
                            return r.read().decode("utf-8", "replace")
                    except urllib.error.HTTPError as e2:
                        if e2.code in (403, 404, 410):
                            return None
                elif e.code in (404, 410):
                    return None
            except (urllib.error.URLError, TimeoutError, ConnectionError):
                pass
            time.sleep(5 * (i + 1))
        return None


# ---------------------------------------------------------------- log parsing
def parse_log(text: str, job_name: str) -> dict:
    """Bazel invocations, cache restores and (hitl_tests) per-test timings from a job log."""
    out: dict = {"bazel": [], "caches": {}, "tests": {}, "waits": []}
    cur_test = None
    pending_analyzed = None
    for raw in text.splitlines():
        line = _ANSI.sub("", raw)
        m = re.match(_TS, line)
        ts = m.group("ts") if m else None
        body = line[m.end() :] if m else line
        if a := _ANALYZED.search(body):
            pending_analyzed = {
                "targets": int(a["n"]),
                "pkgs": int(a["pk"]),
                "configured": int(a["cfg"]),
                "ts": ts,
            }
            continue
        if e := _ELAPSED.search(body):
            inv = {"elapsed": float(e["el"]), "critical": float(e["cp"]), "end": ts}
            if pending_analyzed:
                inv["analyzed_ts"] = pending_analyzed["ts"]
                inv["targets"] = pending_analyzed["targets"]
                inv["pkgs_loaded"] = pending_analyzed["pkgs"]
                pending_analyzed = None
            out["bazel"].append(inv)
            continue
        if (p := _PROCS.search(body)) and out["bazel"] and "processes" not in out["bazel"][-1]:
            inv = out["bazel"][-1]
            inv["processes"] = int(p["n"])
            for part in _PROC_PART.finditer(p["rest"]):
                inv[part["kind"].replace(" ", "_").replace("-", "_")] = int(part["n"])
            continue
        if c := _CACHE_MISS.search(body):
            out["caches"][_family(c["k"])] = "miss"
            continue
        if c := _CACHE_HIT.search(body):
            fam = _family(c["k"])
            # a restore-key (prefix) hit is a partial hit: an older cache
            out["caches"][fam] = "hit"
            continue
        if job_name != "hitl_tests":
            continue
        if h := _HEADER.search(body):
            cur_test = h["t"]
            continue
        if r := _RESERVED.search(body):
            w = int(r["w"])
            out["waits"].append(
                {
                    "test": cur_test,
                    "wait": w,
                    "unit": r["unit"],
                    "rig": r["srv"].split("//")[-1].split(":")[0],
                    "cls": r["cls"],
                    "ts": ts,
                }
            )
            continue
        if (s := _SUMMARY.match(body)) and s["s"]:
            t = s["t"]
            attempts = int(s["a"] or s["c"] or 1)
            failed = int(s["f"] or s["b"] or 0) if s["st"] != "PASSED" else 0
            out["tests"][t] = {
                "status": s["st"],
                "secs": float(s["s"]),
                "attempts": attempts,
                "failed_attempts": failed,
                "end": ts,
            }
    for w in out["waits"]:
        t = out["tests"].get(w["test"])
        if t is not None:
            t["wait"] = t.get("wait", 0) + w["wait"]
            t["reservations"] = t.get("reservations", 0) + 1
    return out


def _family(key: str) -> str:
    """bazel-disk-test-Linux-<hash>[-<run id>] -> bazel-disk-test; nix-Linux-firmware-<hash> -> nix-firmware."""
    k = re.sub(r"(-[0-9a-f]{16,})?(-\d{6,})?$", "", key.rstrip("-"))
    k = k.replace("-Linux", "").replace("-linux", "")
    return k


# ---------------------------------------------------------------- collection
def list_runs(gh: GH, wf: str, day: str) -> list[dict]:
    runs, page = [], 1
    while True:
        r = gh.get(f"/actions/workflows/{wf}/runs?created={day}&per_page=100&page={page}")
        batch = r.get("workflow_runs", [])
        runs += batch
        if len(batch) < 100:
            return runs
        page += 1


def _slim_run(r: dict) -> dict:
    return {
        "id": r["id"],
        "wf": r["name"],
        "event": r["event"],
        "branch": r["head_branch"],
        "sha": r["head_sha"][:10],
        "created": r["created_at"],
        "started": r.get("run_started_at"),
        "updated": r["updated_at"],
        "conclusion": r["conclusion"],
        "attempt": r["run_attempt"],
        "pr": (r.get("pull_requests") or [{}])[0].get("number"),
    }


def collect_run(gh: GH, r: dict, cache: str, keep_logs: str | None) -> dict:
    path = os.path.join(cache, f"run-{r['id']}-{r['run_attempt']}.json")
    if os.path.exists(path):
        with open(path) as f:
            return json.load(f)
    jobs = []
    page = 1
    while True:
        js = gh.get(f"/actions/runs/{r['id']}/jobs?filter=all&per_page=100&page={page}").get(
            "jobs", []
        )
        jobs += js
        if len(js) < 100:
            break
        page += 1
    out = _slim_run(r)
    out["jobs"] = []
    for j in jobs:
        st, en, cr = iso(j.get("started_at")), iso(j.get("completed_at")), iso(j.get("created_at"))
        dur = (en - st) if st and en else 0
        jj = {
            "id": j["id"],
            "name": j["name"],
            "conclusion": j["conclusion"],
            "attempt": j.get("run_attempt", 1),
            "created": j.get("created_at"),
            "started": j.get("started_at"),
            "completed": j.get("completed_at"),
            "queue_s": round(st - cr, 1) if st and cr and st >= cr else 0,
            "dur_s": round(dur, 1),
            "runner": j.get("runner_name"),
            "steps": [],
        }
        for s in j.get("steps") or []:
            ss, se = iso(s.get("started_at")), iso(s.get("completed_at"))
            if ss and se and s.get("conclusion") not in ("skipped", None):
                jj["steps"].append(
                    {"name": s["name"], "dur_s": round(se - ss, 1), "start": s["started_at"]}
                )
        if j["name"] in LOG_JOBS and dur > 90:
            text = gh.job_log(j["id"])
            if text:
                jj["log"] = parse_log(text, j["name"])
                if keep_logs:
                    with gzip.open(os.path.join(keep_logs, f"{j['id']}.log.gz"), "wt") as f:
                        f.write(text)
        out["jobs"].append(jj)
    if r["status"] == "completed":
        tmp = path + ".tmp"
        with open(tmp, "w") as f:
            json.dump(out, f)
        os.replace(tmp, path)
    return out


# ---------------------------------------------------------------- PRs (merged, trains)
_TRAIN_TITLE = re.compile(r"^mergetrain (?P<tid>[\w-]+): (?P<members>(?:#\d+\s*)+)")


def collect_prs(gh: GH, since: str) -> list[dict]:
    """PRs updated since `since`: merged PRs per day, and the merge-train PRs (draft PRs
    titled `mergetrain <id>: #a #b ...`, one CI run per batch; mergetrain.py)."""
    out, page = [], 1
    while True:
        batch = gh.get(f"/pulls?state=all&sort=updated&direction=desc&per_page=100&page={page}")
        if not isinstance(batch, list) or not batch:
            break
        for p in batch:
            if p["updated_at"] < since:
                continue
            row = {
                "number": p["number"],
                "created": p["created_at"],
                "closed": p["closed_at"],
                "merged": p["merged_at"],
                "draft": p["draft"],
                "ref": p["head"]["ref"],
                "labels": [lb["name"] for lb in p.get("labels", [])],
            }
            m = _TRAIN_TITLE.match(p["title"] or "")
            if m:
                row["train"] = m["tid"]
                row["members"] = [int(x) for x in re.findall(r"#(\d+)", m["members"])]
            out.append(row)
        if batch[-1]["updated_at"] < since or len(batch) < 100:
            break
        page += 1
    return out


# ---------------------------------------------------------------- merge trains
_TRAIN = re.compile(
    r"^(?P<hms>\d\d:\d\d:\d\d) TRAIN (?P<tid>\d{4}-\d+) #(?P<pr>\d+) (?P<ev>BUILT|GREEN|RED|MERGED|cancelled)(?P<rest>.*)$"  # noqa: E501
)
_TRAIN_ANY = re.compile(r"^(?P<hms>\d\d:\d\d:\d\d) TRAIN (?P<tid>\d{4}-\d+) ")


def parse_trains(path: str, year: int) -> list[dict]:
    """Merge-train lifecycle from mergetrain.py's log. Lines carry only HH:MM:SS; the
    date comes from the train id (MMDD-seq), carried forward across midnight."""
    trains: dict[str, dict] = {}
    with open(path, errors="replace") as f:
        lines = f.read().splitlines()
    day = None
    last_hms = None
    for ln in lines:
        m = _TRAIN_ANY.match(ln)
        hms = ln[:8] if re.match(r"\d\d:\d\d:\d\d", ln) else None
        if m:
            mmdd = m["tid"][:4]
            cand = datetime(year, int(mmdd[:2]), int(mmdd[2:]), tzinfo=timezone.utc)
            if day is None or cand > day:
                day = cand
        elif hms and day is not None and last_hms and hms < last_hms:
            day = day + timedelta(days=1)  # midnight wrap on a non-train line
        if hms:
            last_hms = hms
        t = _TRAIN.match(ln)
        if not t or day is None:
            continue
        h, mi, s = map(int, t["hms"].split(":"))
        ts = day.replace(hour=h, minute=mi, second=s)
        if ts.strftime("%m%d") < t["tid"][:4]:
            ts = ts.replace(month=int(t["tid"][:2]), day=int(t["tid"][2:4]))
        tr = trains.setdefault(t["tid"], {"id": t["tid"], "pr": int(t["pr"])})
        ev = t["ev"].lower()
        tr.setdefault(ev, ts.isoformat().replace("+00:00", "Z"))
        if ev == "built":
            mm = re.search(r"members \[([\d, ]*)\] (\w+)", t["rest"])
            if mm:
                tr["members"] = [int(x) for x in mm[1].split(",") if x.strip()]
                tr["hitl"] = mm[2] == "hitl"
            tr["bisect"] = False
        if ev == "red":
            tr["bisect"] = "bisect" in t["rest"] or "suspect" in t["rest"]
    out = []
    for tr in trains.values():
        b = iso(tr.get("built"))
        for k in ("green", "red", "merged", "cancelled"):
            if tr.get(k) and b:
                tr[f"{k}_min"] = round((iso(tr[k]) - b) / 60, 1)
        tr["outcome"] = (
            "merged"
            if "merged" in tr
            else (
                "red"
                if "red" in tr
                else "cancelled" if "cancelled" in tr else "green" if "green" in tr else "open"
            )
        )
        out.append(tr)
    out.sort(key=lambda x: x.get("built") or "")
    return out


def seed_cache(src: str, cache: str) -> None:
    """Write each run of a previous dataset into the cache (what collect_run reads first)."""
    try:
        if src.startswith("http"):
            with urllib.request.urlopen(src, timeout=120) as r:
                blob = r.read()
        else:
            with open(src, "rb") as f:
                blob = f.read()
        if blob[:2] == b"\x1f\x8b":
            blob = gzip.decompress(blob)
        data = json.loads(blob)
    except (OSError, ValueError, urllib.error.URLError) as e:
        log(f"seed {src}: {e} (starting cold)")
        return
    n = 0
    for r in data.get("runs", []):
        p = os.path.join(cache, f"run-{r['id']}-{r['attempt']}.json")
        if not os.path.exists(p):
            with open(p, "w") as f:
                json.dump(r, f)
            n += 1
    log(f"seeded {n} runs from {src}")


# ---------------------------------------------------------------- main
def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--days", type=int, default=14, help="list runs created in the last N days")
    ap.add_argument(
        "--keep-days",
        type=int,
        default=60,
        help="the dataset keeps every cached run of the last N days (seeded ones too)",
    )
    ap.add_argument("--cache", default=os.path.join(HERE, "cache"))
    ap.add_argument(
        "--keep-logs", default=None, help="dir to keep raw job logs (gz) in, for re-parsing"
    )
    ap.add_argument("--out", default=os.path.join(HERE, "data", "ciperf.json"))
    ap.add_argument("--trains-log", default=None, help="merge runner log (mergeq.runner.out)")
    ap.add_argument("--token-file", default=None)
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--reparse", action="store_true", help="re-parse kept logs into cached runs")
    ap.add_argument(
        "--seed",
        default=None,
        help="a previous dataset (path or URL, .json[.gz]) whose completed runs seed --cache, "
        "so only new runs are fetched (CI: the ciperf-data release)",
    )
    args = ap.parse_args()
    token = os.environ.get("GITHUB_TOKEN") or (
        open(args.token_file).read().strip() if args.token_file else ""
    )
    if not token:
        log("need GITHUB_TOKEN or --token-file")
        return 2
    gh = GH(token)
    os.makedirs(args.cache, exist_ok=True)
    if args.seed:
        seed_cache(args.seed, args.cache)
    if args.keep_logs:
        os.makedirs(args.keep_logs, exist_ok=True)

    now = datetime.now(timezone.utc)
    days = [(now - timedelta(days=d)).strftime("%Y-%m-%d") for d in range(args.days, -1, -1)]
    runs = []
    for wf in WORKFLOWS:
        for d in days:
            got = list_runs(gh, wf, d)
            log(f"{wf} {d}: {len(got)} runs")
            runs += got
    log(f"{len(runs)} runs listed")
    # Skip no-op runs (every PR push starts a "HITL not requested" run that ends in
    # seconds): nothing on any critical path, and fetching their jobs burns the API.
    runs = [
        r
        for r in runs
        if r["status"] != "completed"
        or (iso(r["updated_at"]) or 0) - (iso(r.get("run_started_at")) or 0) >= MIN_RUN_S
    ]
    log(f"{len(runs)} runs ran >= {MIN_RUN_S}s")
    collected = []
    with cf.ThreadPoolExecutor(args.threads) as ex:
        futs = {ex.submit(collect_run, gh, r, args.cache, args.keep_logs): r for r in runs}
        for i, fu in enumerate(cf.as_completed(futs)):
            try:
                collected.append(fu.result())
            except Exception as e:  # noqa: BLE001 - one bad run must not kill the ingest
                log(f"run {futs[fu]['id']}: {e}")
            if i % 200 == 0:
                log(f"  {i}/{len(runs)}")
    if args.reparse and args.keep_logs:
        for r in collected:
            for j in r["jobs"]:
                p = os.path.join(args.keep_logs, f"{j['id']}.log.gz")
                if os.path.exists(p):
                    with gzip.open(p, "rt") as f:
                        j["log"] = parse_log(f.read(), j["name"])
    have = {(r["id"], r["attempt"]) for r in collected}
    cutoff = (now - timedelta(days=args.keep_days)).isoformat()[:19]
    for name in os.listdir(args.cache):
        if not name.startswith("run-"):
            continue
        with open(os.path.join(args.cache, name)) as f:
            r = json.load(f)
        if (r["id"], r["attempt"]) not in have and r["created"] >= cutoff:
            collected.append(r)
            have.add((r["id"], r["attempt"]))
    collected = [r for r in collected if r["created"] >= cutoff]
    collected.sort(key=lambda r: r["created"])
    data = {
        "generated": now.isoformat().replace("+00:00", "Z"),
        "days": args.days,
        "runs": collected,
    }
    data["prs"] = collect_prs(gh, cutoff[:10])
    log(f"{len(data['prs'])} PRs updated in the window")
    if args.trains_log and os.path.exists(args.trains_log):
        data["trains"] = parse_trains(args.trains_log, now.year)
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    op = gzip.open if args.out.endswith(".gz") else open
    with op(args.out, "wt") as f:
        json.dump(data, f, separators=(",", ":"))
    log(f"wrote {args.out}: {len(collected)} runs, {len(data.get('trains', []))} trains")
    return 0


if __name__ == "__main__":
    sys.exit(main())
