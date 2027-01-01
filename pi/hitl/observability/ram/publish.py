#!/usr/bin/env python3
"""Build the RAM dashboard's dataset and publish it on the `ram-data` GitHub release.

Sources, all from GitHub Actions on main:
  * static:  the `ram-attribution` artifact of each Test run (test.yaml's firmware job runs
             snapshot.py for every shipping image): one snapshot per commit and target.
  * runtime: the `hitl-serial-logs` artifact of each HITL run (runtime.py parses the DUT
             logs the player already writes).

State (every ingested snapshot and run, pruned to a window) lives on the release as
ram-state.json.gz, so a run needs no checkout history. The Grafana-facing assets are
rewritten from it each time:

  ram-history.json        one row per (target, commit): region totals, static RAM, boot-heap
                          budget (C6 player)
  ram-runtime.json        one row per (HITL run, lane): boot heap, min free heap, largest
                          block, stack high-water marks, ...
  ram-runtime-tests.json  per test of the newest runs: which test drives the heap lowest
  ram-daily.json          one row per UTC day (C6 player): PRs merged, lowest free memory on HITL,
                          flash and static RAM added, freed and left
  ram-growth.json         per component: flash and static RAM added and freed in the last week
  ram-<target>.json       per-object and per-symbol bytes over the newest commits (dense
                          arrays aligned with `commits`, newest first, so the dashboard's
                          JSONata can diff any two commits)
  ram-<target>-flame.json flame-graph rows of the newest commits

  publish.py --repo OWNER/NAME [--seed-from-release] [--upload-release] [--out-dir DIR]
  publish.py --state s.json.gz --add-snapshots DIR --out-dir DIR    # local / backfill
"""

from __future__ import annotations

import argparse
import datetime as dt
import gzip
import io
import json
import os
import re
import statistics
import sys
import time
import urllib.error
import urllib.request
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import runtime as rt  # noqa: E402
from elfattr import RAM_REGIONS, REGIONS  # noqa: E402

# What the app image is made of: code and read-only data in flash, plus what the
# loader copies into IRAM and .data at boot.
IMAGE_REGIONS = ("flash_text", "flash_rodata", "iram", "dram_data")

API = "https://api.github.com"
RELEASE_TAG = "ram-data"
STATE_ASSET = "ram-state.json.gz"
TEST_WORKFLOW = "test.yaml"
HITL_WORKFLOW = "hitl.yaml"
STATIC_ARTIFACT = "ram-attribution"
SERIAL_ARTIFACT = "hitl-serial-logs"

OBJECT_WINDOW = 150  # commits per target with per-object bytes
SYMBOL_WINDOW = 40  # ... with per-symbol bytes
FLAME_WINDOW = 10  # ... with flame-graph rows
RUNTIME_DAYS = 180
DAILY_LANE = "esp32c6_netstack"
DAILY_MIN_TESTS = 35  # a run with fewer tests skips the ones that drive the heap lowest
GROWTH_DAYS = 7  # the window of the growth rate and the per-component growth
RUNTIME_TEST_RUNS = 6  # newest runs per lane kept per test
MIN_OBJECT = 64  # objects / symbols below this (in every commit of the window) are folded
MIN_SYMBOL = 32


def log(msg):
    print(msg, file=sys.stderr, flush=True)


# --------------------------------------------------------------------- GitHub


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def gh(path, token, *, method="GET", data=None, headers=None, raw=False, retries=4):
    url = path if path.startswith("http") else API + path
    h = {"Accept": "application/vnd.github+json", **(headers or {})}
    if token:
        h["Authorization"] = f"token {token}"
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, data=data, method=method, headers=h)
            with urllib.request.urlopen(req, timeout=180) as r:
                body = r.read()
                return body if raw else (json.loads(body) if body else {})
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt + 1 < retries:
                time.sleep(3 * 2**attempt)
                continue
            raise
        except urllib.error.URLError:
            if attempt + 1 < retries:
                time.sleep(3 * 2**attempt)
                continue
            raise


def download_artifact(repo, token, artifact_id) -> bytes | None:
    """An artifact's zip. The API 302s to a signed blob URL that rejects the GitHub auth
    header, so follow the redirect by hand, bare."""
    opener = urllib.request.build_opener(_NoRedirect)
    req = urllib.request.Request(
        f"{API}/repos/{repo}/actions/artifacts/{artifact_id}/zip",
        headers={"Authorization": f"token {token}", "Accept": "application/vnd.github+json"},
    )
    try:
        with opener.open(req, timeout=120) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        if e.code in (301, 302, 303, 307, 308):
            with urllib.request.urlopen(e.headers["Location"], timeout=300) as r:
                return r.read()
        if e.code in (404, 410):
            return None
        raise


def runs(repo, token, workflow, max_pages, **params):
    q = "&".join(f"{k}={v}" for k, v in params.items())
    for page in range(1, max_pages + 1):
        res = gh(
            f"/repos/{repo}/actions/workflows/{workflow}/runs?per_page=100&page={page}&{q}", token
        )
        items = res.get("workflow_runs", [])
        yield from items
        if len(items) < 100:
            return


def artifact_id(repo, token, run_id, name):
    res = gh(f"/repos/{repo}/actions/runs/{run_id}/artifacts?per_page=100", token)
    for a in res.get("artifacts", []):
        if a["name"] == name and not a.get("expired"):
            return a["id"]
    return None


def release(repo, token):
    try:
        return gh(f"/repos/{repo}/releases/tags/{RELEASE_TAG}", token)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def release_asset(repo, name) -> bytes | None:
    try:
        with urllib.request.urlopen(
            f"https://github.com/{repo}/releases/download/{RELEASE_TAG}/{name}", timeout=180
        ) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def upload_assets(repo, token, files: dict[str, bytes]):
    rel = release(repo, token)
    if rel is None:
        rel = gh(
            f"/repos/{repo}/releases",
            token,
            method="POST",
            data=json.dumps(
                {
                    "tag_name": RELEASE_TAG,
                    "name": "RAM attribution data (dashboard)",
                    "body": "Dataset for the RAM attribution Grafana dashboard, rewritten by "
                    ".github/workflows/ram-dashboard.yaml (pi/hitl/observability/ram). Not a release.",
                    "prerelease": True,
                }
            ).encode(),
            headers={"Content-Type": "application/json"},
        )
        log(f"created release {RELEASE_TAG}")
    existing = {a["name"]: a["id"] for a in rel.get("assets", [])}
    for name, payload in files.items():
        if name in existing:
            gh(f"/repos/{repo}/releases/assets/{existing[name]}", token, method="DELETE")
        ctype = "application/gzip" if name.endswith(".gz") else "application/json"
        gh(
            f"https://uploads.github.com/repos/{repo}/releases/{rel['id']}/assets?name={name}",
            token,
            method="POST",
            data=payload,
            headers={"Content-Type": ctype},
        )
        log(f"uploaded {name} ({len(payload)} B)")


def tags(repo, token):
    """{sha: [tag, ...]} of the release tags (firmware-v*, app-v*, ...)."""
    out = {}
    try:
        for page in range(1, 4):
            res = gh(f"/repos/{repo}/tags?per_page=100&page={page}", token)
            for t in res:
                out.setdefault(t["commit"]["sha"], []).append(t["name"])
            if len(res) < 100:
                break
    except urllib.error.HTTPError as e:
        log(f"tags: {e}")
    return out


# ---------------------------------------------------------------------- state


def empty_state():
    return {
        "schema": 1,
        "commits": {},
        "static": {},
        "runtime": {},
        "ingested": {"test": [], "hitl": []},
        "tags": {},
        "titles": {},
        "merged": {},
        "memory_prs": [],
    }


def add_snapshot(state, snap):
    c = snap["commit"]
    state["commits"][c["sha"]] = c
    state["titles"][snap["target"]] = snap.get("title", snap["target"])
    ram = lambda rows: [r for r in rows if r["region"] in RAM_REGIONS]  # noqa: E731
    state["static"].setdefault(snap["target"], {})[c["sha"]] = {
        "regions": snap["regions"],
        "static_ram": snap["static_ram"],
        "sram_bytes": snap["sram_bytes"],
        "budget": snap.get("budget"),
        "coverage": snap.get("coverage"),
        "image": snap.get("image"),
        "image_components": components(snap["objects"], IMAGE_REGIONS),
        "ram_components": components(snap["objects"], RAM_REGIONS),
        "objects": ram(snap["objects"]),
        "symbols": [
            r
            for r in ram(snap["symbols"])
            if r["bytes"] >= MIN_SYMBOL or r["symbol"] == "<small symbols>"
        ],
    }


def components(objects, regions):
    """component -> the bytes it puts in `regions`."""
    out = {}
    for r in objects:
        if r["region"] in regions:
            out[r["component"]] = out.get(r["component"], 0) + r["bytes"]
    return out


def add_runtime(state, run, lanes):
    state["runtime"][str(run["id"])] = {
        "sha": run["head_sha"],
        "time": run.get("run_started_at") or run["created_at"],
        "event": run.get("event"),
        "conclusion": run.get("conclusion"),
        "lanes": lanes,
    }


def ordered(state, target):
    """The target's commits, newest first."""
    shas = list(state["static"].get(target, {}))
    return sorted(shas, key=lambda s: state["commits"].get(s, {}).get("time", ""), reverse=True)


def prune(state):
    for target, snaps in state["static"].items():
        for i, sha in enumerate(ordered(state, target)):
            # Kept for every commit: the per-component growth outlives the per-object bytes.
            if snaps[sha]["objects"] and not snaps[sha].get("ram_components"):
                snaps[sha]["ram_components"] = components(snaps[sha]["objects"], RAM_REGIONS)
            if i >= SYMBOL_WINDOW:
                snaps[sha]["symbols"] = []
            if i >= OBJECT_WINDOW:
                snaps[sha]["objects"] = []
    cutoff = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=RUNTIME_DAYS)).strftime(
        "%Y-%m-%dT%H:%M:%SZ"
    )
    state["runtime"] = {k: v for k, v in state["runtime"].items() if v["time"] >= cutoff}
    for k in ("test", "hitl"):
        state["ingested"][k] = state["ingested"][k][-3000:]


# ------------------------------------------------------------------ ingestion


def ingest_static(state, repo, token, max_pages):
    done = set(state["ingested"]["test"])
    n = 0
    for run in runs(
        repo, token, TEST_WORKFLOW, max_pages, branch="main", event="push", status="completed"
    ):
        rid = run["id"]
        if rid in done:
            continue
        try:
            aid = artifact_id(repo, token, rid, STATIC_ARTIFACT)
            blob = download_artifact(repo, token, aid) if aid else None
            if blob:
                with zipfile.ZipFile(io.BytesIO(blob)) as z:
                    for name in z.namelist():
                        if name.endswith(".json"):
                            add_snapshot(state, json.loads(z.read(name)))
                            n += 1
        except Exception as ex:  # noqa: BLE001
            log(f"static: Test run {rid} skipped: {ex!r}")
            continue
        state["ingested"]["test"].append(rid)
    log(f"static: {n} snapshots ingested")


def ingest_runtime(state, repo, token, max_pages):
    done = set(state["ingested"]["hitl"])
    n = 0
    for run in runs(repo, token, HITL_WORKFLOW, max_pages, branch="main", status="completed"):
        rid = run["id"]
        if rid in done or run.get("event") == "pull_request":
            continue
        try:
            aid = artifact_id(repo, token, rid, SERIAL_ARTIFACT)
            blob = download_artifact(repo, token, aid) if aid else None
            if blob:
                files = {}
                with zipfile.ZipFile(io.BytesIO(blob)) as z:
                    for name in z.namelist():
                        if name.endswith(".log"):
                            files[name] = z.read(name).decode("utf-8", errors="replace")
                lanes = rt.parse_run(files)
                if lanes:
                    add_runtime(state, run, lanes)
                    n += 1
        except (
            Exception
        ) as ex:  # noqa: BLE001 - one bad run must not stop the rest; retried next time
            log(f"runtime: HITL run {rid} skipped: {ex!r}")
            continue
        state["ingested"]["hitl"].append(rid)
    log(f"runtime: {n} HITL runs ingested")


# A PR whose title is about memory or image space: it names one, or a saving in bytes.
MEMORY_TITLE = re.compile(
    r"\b(RAM|heap|memory|DRAM|IRAM|image size|app image|flash (space|room|size|gate|margin|headroom)"
    r"|stacks? (size|headroom|high)|for size)\b|[-\u2212] ?\d[\d,.]* ?(B|KB|KiB)\b",
    re.I,
)


def add_merges(state, commits):
    """{PR number: when it first landed} from main's commits. A squash merge's subject ends in
    (#N); the dataset refreshes a bot pushes don't, and aren't merges."""
    for c in commits:
        title = c["commit"]["message"].split("\n", 1)[0].strip()
        m = re.search(r"\(#(\d+)\)$", title)
        if m:
            if MEMORY_TITLE.search(title) and m[1] not in state["memory_prs"]:
                state["memory_prs"].append(m[1])
            t = c["commit"]["committer"]["date"]
            state["merged"][m[1]] = min(t, state["merged"].get(m[1], t))


def ingest_merges(state, repo, token):
    """Main's commits since the newest known merge, or since the first HITL run on record."""
    known = state["merged"].values() or [r["time"] for r in state["runtime"].values()]
    if not known:
        return
    since = (max if state["merged"] else min)(known)[:10] + "T00:00:00Z"
    before = len(state["merged"])
    try:
        for page in range(1, 51):
            res = gh(
                f"/repos/{repo}/commits?sha=main&since={since}&per_page=100&page={page}", token
            )
            add_merges(state, res)
            if len(res) < 100:
                break
    except urllib.error.HTTPError as e:
        log(f"merges: {e}")
    log(f"merges: {len(state['merged']) - before} PRs added")


# --------------------------------------------------------------------- assets


def _meta_row(state, sha):
    c = state["commits"].get(sha, {})
    return {
        "t": c.get("time", ""),
        "sha": sha,
        "short": sha[:9],
        "pr": c.get("pr"),
        "subject": c.get("subject", ""),
        "tags": " ".join(state["tags"].get(sha, [])),
    }


def _less(a, b):
    return a - b if a is not None and b is not None else None


def history_rows(state):
    rows = []
    for target, snaps in sorted(state["static"].items()):
        for sha, s in snaps.items():
            b = s.get("budget") or {}
            img = s.get("image") or {}
            row = {"target": target, **_meta_row(state, sha)}
            row.update({r: s["regions"].get(r, 0) for r in REGIONS})
            row.update(
                {
                    "static_ram": s["static_ram"],
                    "sram": s["sram_bytes"],
                    "sram_left": s["sram_bytes"] - s["static_ram"] + s["regions"].get("rtc", 0),
                    "predicted_boot_heap": b.get("predicted_boot_heap"),
                    "need_1024x2": b.get("need_1024x2"),
                    "headroom": b.get("headroom"),
                    "image_bytes": (s.get("image") or {}).get("bytes"),
                    "image_line": (s.get("image") or {}).get("line"),
                    # The image's room in its slot, and what is left above the gate's fail and warn levels.
                    "image_headroom": _less(img.get("slot"), img.get("bytes")),
                    "image_margin_left": _less(img.get("line"), img.get("bytes")),
                    "image_warn_left": _less(img.get("warn_line"), img.get("bytes")),
                }
            )
            rows.append(row)
    rows.sort(key=lambda r: (r["target"], r["t"]))
    return rows


def runtime_rows(state):
    rows, tests = [], []
    per_lane = {}
    for rid, r in state["runtime"].items():
        meta = _meta_row(state, r["sha"])
        for lane, v in r["lanes"].items():
            a = v["agg"]
            row = {
                "t": r["time"],
                "commit_t": meta["t"],
                "run": int(rid),
                "lane": lane,
                "sha": r["sha"],
                "short": r["sha"][:9],
                "pr": meta["pr"],
                "conclusion": r.get("conclusion"),
            }
            row.update(
                {
                    k: a.get(k)
                    for k in (
                        "tests",
                        "boot_heap",
                        "boot_heap_min",
                        "boot_free",
                        "boot_largest",
                        "min_free",
                        "min_largest",
                        "min_internal",
                        "min_dma_max",
                        "tls_peak",
                        "max_leds",
                        "alloc_failed",
                        "log_hwm",
                        "log_drops",
                    )
                    + rt.STEP_KEYS
                }
            )
            for task in rt.STACK_TASKS:
                row["stack_" + task] = a["stack_free"].get(task)
            rows.append(row)
            per_lane.setdefault(lane, []).append((r["time"], rid, r, v))
    for lane, items in per_lane.items():
        for t, rid, r, v in sorted(items, reverse=True)[:RUNTIME_TEST_RUNS]:
            for test, s in v["tests"].items():
                row = {
                    "t": t,
                    "run": int(rid),
                    "lane": lane,
                    "short": r["sha"][:9],
                    "test": test,
                    "dut": s.get("dut"),
                }
                row.update(
                    {
                        k: s.get(k)
                        for k in (
                            "boot_heap",
                            "boot_free",
                            "boot_largest",
                            "min_free",
                            "min_largest",
                            "min_internal",
                            "tls_peak",
                            "alloc_failed",
                            "log_hwm",
                            "log_drops",
                        )
                        + rt.STEP_KEYS
                    }
                )
                for task in rt.STACK_TASKS:
                    row["stack_" + task] = s["stack_free"].get(task)
                tests.append(row)
    rows.sort(key=lambda r: (r["lane"], r["t"]))
    return rows, tests


def _steps(state):
    """(day, the snapshot before, the snapshot) for each of the C6 player's commits, oldest first."""
    snaps = state["static"].get(DAILY_LANE, {})
    order = ordered(state, DAILY_LANE)[::-1]
    for a, b in zip(order, order[1:]):
        yield state["commits"][b]["time"][:10], snaps[a], snaps[b]


def _flash_bytes(s):
    return (s.get("image") or {}).get("bytes")


def daily_growth(state):
    """{day: bytes the day's commits added and freed, and the room left after the last one}.

    Each commit counts as a whole: one that grows the image adds to `added`, one that shrinks it
    to `freed` (negative). Room is what is left before a gate fails the next PR."""
    out = {}
    for day, a, b in _steps(state):
        r = out.setdefault(day, {})
        for kind, old, new in (
            ("flash", _flash_bytes(a), _flash_bytes(b)),
            ("ram", a["static_ram"], b["static_ram"]),
        ):
            if old is not None and new is not None:
                r.setdefault(kind + "_added", 0)
                r.setdefault(kind + "_freed", 0)
                r[kind + ("_added" if new > old else "_freed")] += new - old
        r["flash_room"] = _less((b.get("image") or {}).get("line"), _flash_bytes(b))
        r["ram_room"] = (b.get("budget") or {}).get("headroom")
    return out


def growth_rows(state):
    """Per component: what the commits of the last GROWTH_DAYS added and freed, and its size now."""
    steps = list(_steps(state))
    if not steps:
        return []
    since = (dt.date.fromisoformat(steps[-1][0]) - dt.timedelta(days=GROWTH_DAYS - 1)).isoformat()
    rows = {}
    for day, a, b in steps:
        if day < since:
            continue
        for kind, key in (("flash", "image_components"), ("ram", "ram_components")):
            old, new = a.get(key), b.get(key)
            if not old or not new:
                continue
            for c in set(old) | set(new):
                d = new.get(c, 0) - old.get(c, 0)
                if d:
                    r = rows.setdefault((kind, c), {"added": 0, "freed": 0})
                    r["added" if d > 0 else "freed"] += d
    last = steps[-1][2]
    now = {"flash": last.get("image_components") or {}, "ram": last.get("ram_components") or {}}
    out = [
        {"kind": k, "component": c, **r, "net": r["added"] + r["freed"], "now": now[k].get(c, 0)}
        for (k, c), r in rows.items()
    ]
    return sorted(out, key=lambda r: (r["kind"], -r["added"], r["component"]))


def daily_rows(state):
    """One row per UTC day from the first HITL run on, stamped noon so it reads as that day in
    most time zones: the PRs merged that day and the C6 player's lowest free memory, as the
    median over the day's runs (None without a full one)."""
    low, first = {}, None
    for r in state["runtime"].values():
        lane = r["lanes"].get(DAILY_LANE)
        if not lane:
            continue
        day = r["time"][:10]
        first = min(first or day, day)
        if (lane["agg"].get("tests") or 0) >= DAILY_MIN_TESTS:
            low.setdefault(day, []).append(lane["agg"])
    if first is None or not state["merged"]:
        return []
    growth = daily_growth(state)
    merged, memory = {}, {}
    for n, t in state["merged"].items():
        merged[t[:10]] = merged.get(t[:10], 0) + 1
        memory[t[:10]] = memory.get(t[:10], 0) + (n in state["memory_prs"])
    rows, day = [], dt.date.fromisoformat(first)
    last = dt.date.fromisoformat(max([*low, *merged, first]))
    while day <= last:
        d = day.isoformat()
        row = {"t": d + "T12:00:00Z", "merged": merged.get(d, 0), "runs": len(low.get(d, []))}
        row["merged_memory"] = memory.get(d, 0)
        row["merged_other"] = row["merged"] - row["merged_memory"]
        for k in ("min_free", "min_dma_max"):
            v = [a[k] for a in low.get(d, []) if a.get(k) is not None]
            row[k] = round(statistics.median(v)) if v else None
        row.update(growth.get(d, {}))
        for kind in ("flash", "ram"):
            # How long the room lasts if the last week's additions go on and nobody frees any.
            week = [(day - dt.timedelta(days=i)).isoformat() for i in range(GROWTH_DAYS)]
            added = [growth.get(x, {}).get(kind + "_added") for x in week]
            added = [x for x in added if x is not None]
            room = row.get(kind + "_room")
            full = len(added) >= GROWTH_DAYS - 1 and sum(added) > 0 and room is not None
            row[kind + "_days"] = (
                round(max(room, 0) / (sum(added) / len(added)), 1) if full else None
            )
        rows.append(row)
        day += dt.timedelta(days=1)
    return rows


def _series(snaps, order, key_fn, rows_key, min_bytes, fold_label):
    """{key: [bytes per commit, newest first, + one trailing 0]} for rows >= min_bytes somewhere."""
    out = {}
    for i, sha in enumerate(order):
        for r in snaps[sha][rows_key]:
            k = key_fn(r)
            out.setdefault(k, [0] * (len(order) + 1))[i] += r["bytes"]
    keep, folded = {}, {}
    for k, v in out.items():
        if max(v) >= min_bytes:
            keep[k] = v
        else:  # fold small ones into one row per component
            fk = (k[0], fold_label) + tuple(fold_label if i == 0 else "" for i in range(len(k) - 2))
            acc = folded.setdefault(fk, [0] * (len(order) + 1))
            for i, x in enumerate(v):
                acc[i] += x
    keep.update(folded)
    return keep


def flame_rows(s, n):
    """Nested-set rows (DFS order) for Grafana's flame graph: static RAM -> region ->
    component -> object -> symbol."""
    tree = {}
    for r in s["symbols"]:
        tree.setdefault(r["region"], {}).setdefault(r["component"], {}).setdefault(r["object"], {})
        d = tree[r["region"]][r["component"]][r["object"]]
        d[r["symbol"]] = d.get(r["symbol"], 0) + r["bytes"]
    objs = {}
    for r in s["objects"]:
        objs.setdefault(r["region"], {}).setdefault(r["component"], {})
        objs[r["region"]][r["component"]][r["object"]] = (
            objs[r["region"]][r["component"]].get(r["object"], 0) + r["bytes"]
        )
    rows = []
    total = sum(b for reg in objs.values() for comp in reg.values() for b in comp.values())
    rows.append({"c": n, "level": 0, "value": total, "self": 0, "label": "static RAM"})
    for region in sorted(objs, key=lambda k: -sum(sum(c.values()) for c in objs[k].values())):
        comps = objs[region]
        rv = sum(sum(c.values()) for c in comps.values())
        rows.append({"c": n, "level": 1, "value": rv, "self": 0, "label": region})
        for comp in sorted(comps, key=lambda k: -sum(comps[k].values())):
            cv = sum(comps[comp].values())
            rows.append({"c": n, "level": 2, "value": cv, "self": 0, "label": comp})
            for obj in sorted(comps[comp], key=lambda k: -comps[comp][k]):
                ov = comps[comp][obj]
                syms = tree.get(region, {}).get(comp, {}).get(obj, {})
                sv = sum(syms.values())
                rows.append(
                    {"c": n, "level": 3, "value": ov, "self": max(ov - sv, 0), "label": obj}
                )
                for sym in sorted(syms, key=lambda k: -syms[k]):
                    rows.append(
                        {"c": n, "level": 4, "value": syms[sym], "self": syms[sym], "label": sym}
                    )
    return rows


def target_asset(state, target):
    snaps = state["static"][target]
    order_all = ordered(state, target)
    order = [s for s in order_all if snaps[s]["objects"]][:OBJECT_WINDOW]
    sym_order = [s for s in order if snaps[s]["symbols"]][:SYMBOL_WINDOW]
    commits = []
    for i, sha in enumerate(order):
        m = _meta_row(state, sha)
        commits.append(
            {
                "n": i,
                "s": m["short"],
                "sha": sha,
                "t": m["t"],
                "pr": m["pr"],
                "g": m["tags"],
                "subj": m["subject"][:120],
                "sym": sha in sym_order,
            }
        )
    objs = _series(
        snaps,
        order,
        lambda r: (r["component"], r["object"]),
        "objects",
        MIN_OBJECT,
        "<objects < %d B>" % MIN_OBJECT,
    )
    comps = {}
    for (k, _o), v in objs.items():
        acc = comps.setdefault(k, [0] * len(v))
        for i, x in enumerate(v):
            acc[i] += x
    # Symbol arrays are aligned with `commits` too (n = index), cut after the oldest commit
    # that still has symbols.
    sym_span = order[: max([order.index(x) for x in sym_order] or [-1]) + 1]
    syms = _series(
        snaps,
        sym_span,
        lambda r: (r["component"], r["object"], r["symbol"], r["region"]),
        "symbols",
        MIN_SYMBOL,
        "<symbols < %d B>" % MIN_SYMBOL,
    )
    regions_of = {}
    for sha in order[:1]:
        for r in snaps[sha]["objects"]:
            regions_of.setdefault((r["component"], r["object"]), set()).add(r["region"])
    flames = []
    for i, sha in enumerate(order[:FLAME_WINDOW]):
        if snaps[sha]["symbols"]:
            flames.extend(flame_rows(snaps[sha], i))
    return {
        "target": target,
        "title": state["titles"].get(target, target),
        "commits": commits,
        "objects": [
            {"k": k[0], "o": k[1], "r": "+".join(sorted(regions_of.get(k, ()))), "v": v}
            for k, v in sorted(objs.items(), key=lambda kv: -kv[1][0])
        ],
        "components": [
            {"k": k, "v": v} for k, v in sorted(comps.items(), key=lambda kv: -kv[1][0])
        ],
        "symbols": [
            {"k": k[0], "o": k[1], "s": k[2], "r": k[3], "v": v}
            for k, v in sorted(syms.items(), key=lambda kv: -kv[1][0])
        ],
        "flame": flames,
        # The newest commit's image bytes per component, for a PR's flash comparison.
        "image_components": snaps[order_all[0]].get("image_components") if order_all else None,
    }


def dumps(obj):
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode()


def assets(state):
    rows, tests = runtime_rows(state)
    out = {
        "ram-history.json": dumps(history_rows(state)),
        "ram-runtime.json": dumps(rows),
        "ram-runtime-tests.json": dumps(tests),
        "ram-daily.json": dumps(daily_rows(state)),
        "ram-growth.json": dumps(growth_rows(state)),
        "ram-targets.json": dumps(
            [{"target": t, "title": state["titles"].get(t, t)} for t in sorted(state["static"])]
        ),
    }
    for target in state["static"]:
        a = target_asset(state, target)
        # The flame rows are most of the bytes and only one panel reads them.
        out[f"ram-{target}-flame.json"] = dumps({"commits": a["commits"], "flame": a.pop("flame")})
        out[f"ram-{target}.json"] = dumps(a)
    return out


def _fmt(d):
    return f"{d:+,d}" if d else "0"


def compare(snap_dir, repo, top=12):
    """Markdown: each snapshot in snap_dir against the newest main build on the dashboard."""
    hist = json.loads(release_asset(repo, "ram-history.json") or b"[]")
    out = ["### RAM attribution vs main", ""]
    snaps = []
    for name in sorted(os.listdir(snap_dir)) if os.path.isdir(snap_dir) else []:
        if name.endswith(".json"):
            with open(os.path.join(snap_dir, name)) as f:
                snaps.append(json.load(f))
    if not snaps:
        return "### RAM attribution\n\nno snapshots (a snapshot step failed?)\n"
    out.append(
        "| image | static RAM | Δ vs main | IRAM | .data | .bss | LP/RTC | C6 1024+1024 headroom |"
    )
    out.append("|---|---:|---:|---:|---:|---:|---:|---:|")
    details = []
    for sn in snaps:
        t = sn["target"]
        rows = sorted((r for r in hist if r["target"] == t), key=lambda r: r["t"])
        base = rows[-1] if rows else None
        reg = sn["regions"]
        d = lambda k: _fmt(reg.get(k, 0) - base[k]) if base else "n/a"  # noqa: E731
        b = sn.get("budget") or {}
        head = f"{b['headroom']:+,d} B" if b else ""
        if b and base and base.get("headroom") is not None:
            head += f" ({_fmt(b['headroom'] - base['headroom'])})"
        out.append(
            f"| {t} | {sn['static_ram']:,} | {_fmt(sn['static_ram'] - base['static_ram']) if base else 'n/a'} "
            f"| {d('iram')} | {d('dram_data')} | {d('dram_bss')} | {d('rtc')} | {head} |"
        )
        asset = json.loads(release_asset(repo, f"ram-{t}.json") or b"{}")
        if not asset.get("commits"):
            continue
        cur = {}
        for r in sn["objects"]:
            if r["region"] in RAM_REGIONS:
                cur[(r["component"], r["object"])] = (
                    cur.get((r["component"], r["object"]), 0) + r["bytes"]
                )
        old = {(o["k"], o["o"]): o["v"][0] for o in asset.get("objects", [])}
        deltas = [
            (cur.get(k, 0) - old.get(k, 0), k)
            for k in set(cur) | set(old)
            if max(cur.get(k, 0), old.get(k, 0)) >= MIN_OBJECT and "<" not in k[1]
        ]
        deltas = sorted((x for x in deltas if x[0]), key=lambda x: -abs(x[0]))[:top]
        if deltas:
            details.append(
                f"<details><summary>{t}: objects that changed vs main "
                f"{asset['commits'][0]['s']}</summary>\n"
            )
            details.append("| Δ bytes | object | component |\n|---:|---|---|")
            details += [f"| {_fmt(dd)} | `{k[1]}` | `{k[0]}` |" for dd, k in deltas]
            details.append("\n</details>\n")
    return "\n".join(out + [""] + details + flash_compare(snaps, hist, repo, top)) + "\n"


def flash_compare(snaps, hist, repo, top=12, warn_below=16 * 1024):
    """Markdown: each image's flash size against the newest main build, the room left under
        its line in the image size gate (//tools/image_size:release_image_size_test: the slot less
    its margin) and the components that moved."""
    out = [
        "",
        "### Flash (app image) vs main",
        "",
        "| image | app image | Δ vs main | flash code | flash rodata | room to the size gate |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    details = []
    for sn in snaps:
        t = sn["target"]
        rows = sorted((r for r in hist if r["target"] == t), key=lambda r: r["t"])
        base = rows[-1] if rows else None
        reg = sn["regions"]
        img = sn.get("image") or {}
        n = img.get("bytes")
        d = lambda k: _fmt(reg.get(k, 0) - base[k]) if base else "n/a"  # noqa: E731
        dimg = _fmt(n - base["image_bytes"]) if n and base and base.get("image_bytes") else "n/a"
        room = ""
        if n and img.get("line"):
            left = img["line"] - n
            room = f"{left:+,d} B"
            if left < 0:
                room += " **over: the image size gate fails**"
            elif img.get("warn_line") and n > img["warn_line"]:
                room += f" **low: {n - img['warn_line']:,} B under the gate's warn level**"
            elif not img.get("warn_line") and left < warn_below:
                room += " (low)"
        out.append(
            f"| {t} | {f'{n:,}' if n else 'n/a'} | {dimg} | {d('flash_text')} "
            f"| {d('flash_rodata')} | {room} |"
        )
        asset = json.loads(release_asset(repo, f"ram-{t}.json") or b"{}") if base else {}
        old = asset.get("image_components")
        if not old or not asset.get("commits"):
            continue
        cur = {}
        for r in sn["objects"]:
            if r["region"] in IMAGE_REGIONS:
                cur[r["component"]] = cur.get(r["component"], 0) + r["bytes"]
        deltas = [(cur.get(k, 0) - old.get(k, 0), k) for k in set(cur) | set(old)]
        deltas = sorted((x for x in deltas if x[0]), key=lambda x: -abs(x[0]))[:top]
        if deltas:
            details.append(
                f"<details><summary>{t}: components whose image bytes changed vs main "
                f"{asset['commits'][0]['s']}</summary>\n"
            )
            details.append("| Δ bytes | component |\n|---:|---|")
            details += [f"| {_fmt(dd)} | `{k}` |" for dd, k in deltas]
            details.append("\n</details>\n")
    return out + [""] + details


def load_state(blob):
    if not blob:
        return empty_state()
    st = json.loads(gzip.decompress(blob))
    base = empty_state()
    base.update(st)
    return base


def save_state(state):
    return gzip.compress(dumps(state), 9)


def main(argv=None):
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY"))
    ap.add_argument("--state", help="local state file (instead of / as well as the release)")
    ap.add_argument("--seed-from-release", action="store_true")
    ap.add_argument("--upload-release", action="store_true")
    ap.add_argument("--no-github", action="store_true", help="don't read Actions runs")
    ap.add_argument("--add-snapshots", action="append", default=[], help="dir of snapshot.py JSONs")
    ap.add_argument("--max-pages", type=int, default=2)
    ap.add_argument("--out-dir")
    ap.add_argument(
        "--compare", metavar="DIR", help="print a markdown diff of DIR's snapshots vs main; exit"
    )
    a = ap.parse_args(argv)
    if a.compare:
        print(compare(a.compare, a.repo))
        return 0
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")

    blob = None
    if a.state and os.path.exists(a.state):
        with open(a.state, "rb") as f:
            blob = f.read()
    elif a.seed_from_release:
        blob = release_asset(a.repo, STATE_ASSET)
    state = load_state(blob)

    for d in a.add_snapshots:
        for name in sorted(os.listdir(d)):
            if name.endswith(".json"):
                with open(os.path.join(d, name)) as f:
                    add_snapshot(state, json.load(f))
    if not a.no_github and a.repo and token:
        ingest_static(state, a.repo, token, a.max_pages)
        ingest_runtime(state, a.repo, token, a.max_pages)
        ingest_merges(state, a.repo, token)
        state["tags"] = tags(a.repo, token)
    prune(state)

    files = assets(state)
    files[STATE_ASSET] = save_state(state)
    if a.state:
        with open(a.state, "wb") as f:
            f.write(files[STATE_ASSET])
    if a.out_dir:
        os.makedirs(a.out_dir, exist_ok=True)
        for name, payload in files.items():
            with open(os.path.join(a.out_dir, name), "wb") as f:
                f.write(payload)
    for name, payload in sorted(files.items()):
        log(f"{name}: {len(payload)} B")
    if a.upload_release:
        if not token:
            raise SystemExit("--upload-release needs GITHUB_TOKEN")
        upload_assets(a.repo, token, files)
    return 0


if __name__ == "__main__":
    sys.exit(main())
