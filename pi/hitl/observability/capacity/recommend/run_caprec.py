#!/usr/bin/env python3
"""HITL capacity recommender CLI (README.md next to this file).

  # Demand bank: per-day job traces from hitl-reserved journals (one <host>.txt per rig,
  # `journalctl -t hitl-reserved -o short-iso`, or only its reserve/reconcile/release
  # lines). --ssh reads them from the rigs itself (read-only, grep on the rig).
  run_caprec.py bank --journal-dir DIR [--ssh hitl-rig-1,hitl-rig-2] --days 7 \
      [--runs hitl_runs.json | --repo OWNER/NAME] [--labels split.json] --out bank.json.gz

  # What-if replay of every candidate in catalog.json -> recommendations.json
  run_caprec.py evaluate --bank bank.json.gz --schedsim PATH/tools/schedsim \
      [--status-hosts hitl-rig-1,...] --out recommendations.json [--procs 6]

  # Scheduled (.github/workflows/hitl-capacity-recommend.yaml): evaluate, then upload
  # recommendations.json (+ the bank) to the hitl-capacity-data release.
  run_caprec.py publish --repo OWNER/NAME --schedsim PATH [--bank-from-release] ...
"""

from __future__ import annotations

import argparse
import gzip
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request
from collections import Counter, defaultdict
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))

import caprec as cr  # noqa: E402

CATALOG = os.path.join(HERE, "catalog.json")
SNAPSHOT = os.path.join(HERE, "fleet_status_snapshot.json")
RELEASE_TAG = "hitl-capacity-data"
VALUE_SLACK = 0.15  # see pick_recommendations
GROWTH_TOP = 1  # recommendations also replayed at higher demand (the costly part of a run)
STATUS_KEYS = ("host", "units", "max_concurrent_per_class")
DEFAULT_HOSTS = ["hitl-rig-1", "hitl-rig-2", "hitl-rig-4", "hitl-rig-5"]


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def iso(t: float) -> str:
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def read_json(path: str):
    op = gzip.open if path.endswith(".gz") else open
    with op(path, "rt", encoding="utf-8") as f:
        return json.load(f)


def write_json(path: str, obj, indent=None) -> None:
    op = gzip.open if path.endswith(".gz") else open
    with op(path, "wt", encoding="utf-8") as f:
        json.dump(obj, f, indent=indent, separators=None if indent else (",", ":"))


# ------------------------------------------------------------------------ bank

GREP = r"' reserve: | reconcile: .* active | release: '"


def ssh_journals(hosts: list[str], since: str, out_dir: str) -> list[str]:
    ok = []
    for h in hosts:
        cmd = [
            "ssh",
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=10",
            f"root@{h}",
            f"nice -n 19 journalctl -t hitl-reserved --since '{since}' --no-pager -o short-iso | grep -E {GREP}",
        ]
        try:
            with open(os.path.join(out_dir, f"{h}.txt"), "w") as f:
                subprocess.run(cmd, stdout=f, stderr=subprocess.PIPE, check=True, timeout=600)
            ok.append(h)
        except (subprocess.SubprocessError, OSError) as e:
            log(f"journal {h}: {e}")
    return ok


def cmd_bank(a) -> int:
    _, trace = cr.load_schedsim(a.schedsim)
    jdir = a.journal_dir or tempfile.mkdtemp(prefix="caprec-j-")
    if a.ssh:
        since = time.strftime("%Y-%m-%d", time.gmtime(time.time() - (a.days + 1) * 86400))
        got = ssh_journals(a.ssh.split(","), since, jdir)
        if not got:
            log("no journal could be read")
            return 2
    with tempfile.TemporaryDirectory() as td:
        rpath = os.path.join(td, "resv.json")
        subprocess.run(
            [sys.executable, os.path.join(a.schedsim, "journal.py"), jdir, rpath],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        resv = json.load(open(rpath))
    lines = []
    for name in sorted(os.listdir(jdir)):
        if name.endswith(".txt"):
            with open(os.path.join(jdir, name), encoding="utf-8", errors="replace") as f:
                lines += f
    shaped, shaped_ids = cr.shaped_jobs(lines)
    shaped_day = defaultdict(list)
    for j in shaped:
        shaped_day[iso(j["arrival"])[:10]].append(j)
    log(f"{len(shaped)} group reservations, {sum(j['n'] for j in shaped)} boards")
    resv = [r for r in resv if "reserve" in r]
    by_day = defaultdict(list)
    for r in resv:
        by_day[iso(r["reserve"])[:10]].append(r)
    days = sorted(by_day)[-a.days :]
    out_days, counts = {}, {}
    for d in days:
        single = [r for r in by_day[d] if r["id"] not in shaped_ids]
        tr = {"jobs": [], "dropped": {}}
        if any(r.get("wasActive") for r in single):
            tr = trace.build(single)
        jobs = sorted(tr["jobs"] + shaped_day[d], key=lambda j: (j["arrival"], j["id"]))
        if not jobs:
            continue
        tr["jobs"] = jobs
        tr["t0"] = jobs[0]["arrival"]
        tr["t1"] = max(j["obs"]["start"] + j["work"] for j in jobs)
        out_days[d] = {"t0": tr["t0"], "t1": tr["t1"], "jobs": tr["jobs"], "dropped": tr["dropped"]}
        counts[d] = {
            "reservations": len(by_day[d]),
            "jobs": len(tr["jobs"]),
            "hosts": dict(Counter(r["host"] for r in by_day[d])),
        }
        log(f"{d}: {len(by_day[d])} reservations -> {len(tr['jobs'])} jobs")
    runs = []
    if a.runs:
        runs = read_json(a.runs)
    elif a.repo and os.environ.get("GITHUB_TOKEN"):
        runs = fetch_runs(a.repo, os.environ["GITHUB_TOKEN"], days[0])
    labels = {}
    for path in a.labels:
        for row in read_json(path):
            for rid in row.get("ids", []):
                labels[rid] = row["test"]
    bank = {
        "built_at": iso(time.time()),
        "source": "hitl-reserved journals of "
        + ", ".join(sorted({h for c in counts.values() for h in c["hosts"]})),
        "days": out_days,
        "counts": counts,
        "runs": runs,
        "labels": labels,
    }
    write_json(a.out, bank)
    log(
        f"wrote {a.out}: {len(out_days)} days, {sum(len(d['jobs']) for d in out_days.values())} jobs, "
        f"{len(runs)} CI runs, {len(labels)} labels"
    )
    return 0


def runs_with_jobs(repo: str, token: str, since_day: str) -> list[tuple[dict, list[dict]]]:
    """[(run, its jobs)] of every hitl.yaml run since a day. One request per run, so eight
    at a time (one at a time took 5 min for a week's 1000 runs)."""
    from concurrent.futures import ThreadPoolExecutor

    import sources as src

    def jobs(run):
        return src._request(
            f"{src.API}/repos/{repo}/actions/runs/{run['id']}/attempts/{run['run_attempt']}/jobs?per_page=50",
            token=token,
        ).get("jobs", [])

    runs = []
    for page in range(1, 20):
        r = src._request(
            f"{src.API}/repos/{repo}/actions/workflows/hitl.yaml/runs"
            f"?created=%3E%3D{since_day}&per_page=100&page={page}",
            token=token,
        )
        w = r.get("workflow_runs", [])
        runs += w
        if len(w) < 100:
            break
    with ThreadPoolExecutor(8) as ex:
        return list(zip(runs, ex.map(jobs, runs)))


def fetch_runs(repo: str, token: str, since_day: str) -> list[dict]:
    return [
        {k: run[k] for k in ("id", "event", "head_branch", "conclusion")}
        | {
            "jobs": [
                {k: j[k] for k in ("name", "started_at", "completed_at")}
                for j in jobs
                if j["name"] == "hitl_tests"
            ]
        }
        for run, jobs in runs_with_jobs(repo, token, since_day)
    ]


# ---------------------------------------------------------------------- labels


def parse_log_labels(lines) -> list[dict]:
    """Test names for reservation ids from a hitl_tests job log: bazel prints each test's
    output under 'Test output for //target:' and the harness logs 'reserved: id=...'."""
    import re

    out, cur = [], None
    for raw in lines:
        body = raw[29:] if len(raw) > 29 else ""
        m = re.search(r"Test output for (//\S+):$", body.rstrip())
        if m:
            cur = {"test": m.group(1).split(":")[-1], "ids": []}
            out.append(cur)
            continue
        if body.startswith("====") and cur:
            cur = None
            continue
        if cur:
            cur["ids"] += re.findall(r"reserved: id=([0-9a-f]{16})", body)
    return [r for r in out if r["ids"]]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def job_log_lines(repo: str, token: str, job_id: int):
    """Stream one Actions job log (the API answers with a redirect to blob storage, which
    must be fetched without the GitHub token)."""
    import urllib.error

    req = urllib.request.Request(
        f"https://api.github.com/repos/{repo}/actions/jobs/{job_id}/logs",
        headers={"Authorization": f"token {token}"},
    )
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        opener.open(req, timeout=60)
        return
    except urllib.error.HTTPError as e:
        loc = e.headers.get("Location")
        if e.code not in (301, 302, 303, 307) or not loc:
            log(f"log {job_id}: HTTP {e.code}")
            return
    try:
        with urllib.request.urlopen(loc, timeout=300) as r:
            for line in r:
                yield line.decode("utf-8", "replace").rstrip("\n")
    except (urllib.error.URLError, OSError) as e:
        log(f"log {job_id}: {e}")


def cmd_labels(a) -> int:
    from concurrent.futures import ThreadPoolExecutor

    token = os.environ["GITHUB_TOKEN"]
    job_ids = [
        j["id"]
        for _, jobs in runs_with_jobs(a.repo, token, a.since)
        for j in jobs
        if j["name"] == "hitl_tests" and j.get("completed_at")
    ]
    log(f"{len(job_ids)} hitl_tests job logs to read")

    def one(jid):
        got = parse_log_labels(job_log_lines(a.repo, token, jid))
        log(f"job {jid}: {sum(len(x['ids']) for x in got)} ids")
        return got

    rows = []
    with ThreadPoolExecutor(8) as ex:
        for got in ex.map(one, job_ids):
            rows += got
    write_json(a.out, rows)
    log(f"wrote {a.out}: {len(rows)} test blocks from {len(job_ids)} jobs")
    return 0


# ----------------------------------------------------------------------- fleet


def load_fleet(catalog: dict, hosts: list[str] | None, status_dir: str = "") -> tuple[dict, dict]:
    snap = {h["host"]: h for h in read_json(SNAPSHOT)["hosts"]}
    docs, src = [], {}
    for h in hosts or []:
        path = os.path.join(status_dir, f"{h}.json") if status_dir else ""
        if path and os.path.exists(path) and os.path.getsize(path) > 0:
            try:
                d = read_json(path)
                docs.append({k: d[k] for k in STATUS_KEYS if k in d})
                src[h] = "live"
                continue
            except (ValueError, KeyError) as e:
                log(f"{path}: {e}")
        if status_dir:
            if h in snap:
                docs.append(snap[h])
                src[h] = "snapshot"
            continue
        try:
            with urllib.request.urlopen(f"http://{h}:8087/status", timeout=10) as r:
                d = json.loads(r.read())
            docs.append({k: d[k] for k in STATUS_KEYS if k in d})
            src[h] = "live"
        except (OSError, ValueError) as e:
            log(f"/status {h}: {e}; using the committed snapshot")
            if h in snap:
                docs.append(snap[h])
                src[h] = "snapshot"
    if not hosts:
        docs = [snap[h] for h in DEFAULT_HOSTS if h in snap]
        src = {h: "snapshot" for h in DEFAULT_HOSTS if h in snap}
    return cr.fleet_from_status(docs, catalog), src


# -------------------------------------------------------------------- evaluate


def demand_tables(bank: cr.Bank) -> dict:
    """Per-test demand (shape + hold distribution) and the arrival process."""
    rows = defaultdict(lambda: {"holds": [], "classes": Counter()})
    ndays = len(bank.days) or 1
    for d, tr in bank.days.items():
        for j in tr["jobs"]:
            if j.get("copy"):
                continue
            lab = bank.meta[j["id"]]["label"]
            key = (lab, j["n"], j["type"], tuple(j["caps"]), j.get("coloc", "any"), bool(j["pins"]))
            rows[key]["holds"].append(j["work"])
            rows[key]["classes"][j["prio"]] += 1
    tests = []
    for (lab, n, typ, caps, coloc, pinned), v in rows.items():
        h = v["holds"]
        tests.append(
            {
                "test": lab,
                "boards": n,
                "type": typ or "(pinned unit)",
                "caps": " ".join(caps),
                "colocation": "same RF domain" if coloc != "any" and n > 1 else "any",
                "pinned": pinned,
                "per_day": round(len(h) / ndays, 1),
                "hold_mean_min": round(sum(h) / len(h) / 60, 2),
                "hold_p50_min": round(cr.pct(h, 50) / 60, 2),
                "hold_p90_min": round(cr.pct(h, 90) / 60, 2),
                "merge_queue": v["classes"]["merge-queue"],
                "pr_ci": v["classes"]["pr-ci"],
                "dev": v["classes"]["dev"],
            }
        )
    tests.sort(key=lambda r: -r["per_day"] * r["boards"] * r["hold_mean_min"])
    arrivals = []
    for d, tr in sorted(bank.days.items()):
        c = Counter(j["prio"] for j in tr["jobs"] if not j.get("copy"))
        runs = [r for r in bank.runs if iso(r["start"])[:10] == d]
        arrivals.append(
            {
                "day": d,
                "jobs": sum(c.values()),
                "merge_queue": c["merge-queue"],
                "pr_ci": c["pr-ci"],
                "dev": c["dev"],
                "ci_runs_mq": sum(1 for r in runs if r["cls"] == "merge-queue"),
                "ci_runs_pr": sum(1 for r in runs if r["cls"] == "pr-ci"),
                "board_hours": round(
                    sum(j["work"] * j["n"] for j in tr["jobs"] if not j.get("copy")) / 3600, 1
                ),
            }
        )
    return {"tests": tests, "arrivals": arrivals}


def relevant(simmod, cand: dict, days: dict) -> bool:
    """Could any measured job ever use what this candidate adds?"""
    if cand["modify"]:
        return True
    units = [simmod.Unit(i, u) for i, u in enumerate(cand["add_units"])]
    for tr in days.values():
        for j in tr["jobs"]:
            if any(simmod.serves(u, j) for u in units):
                return True
    return False


def cmd_evaluate(a) -> int:
    rec = evaluate(a)
    write_json(a.out, rec, indent=1)
    log(f"wrote {a.out}")
    for s in rec["sentences"]:
        print("-", s)
    return 0


def evaluate(a) -> dict:
    t_start = time.time()
    catalog = read_json(a.catalog)
    policy = catalog["policy"]
    search = catalog.get("search", {})
    simmod, _ = cr.load_schedsim(a.schedsim)
    raw = read_json(a.bank)
    hosts = a.status_hosts.split(",") if a.status_hosts else None
    fleet, fleet_src = load_fleet(catalog, hosts, a.status_dir)
    days = {}
    for d, tr in sorted(raw["days"].items()):
        days[d] = {
            "t0": tr["t0"],
            "t1": tr["t1"],
            "jobs": cr.apply_demand_rules(tr["jobs"], catalog),
        }
    if a.max_days:
        days = dict(sorted(days.items())[-a.max_days :])
    growths = [float(g) for g in search.get("growth", [1.0])]
    if a.demand_scale != 1.0:
        log(f"live demand scale x{a.demand_scale:.2f} applied to the bank")
    # The search must end well inside the workflow's limit however much the demand grows:
    # past time_budget_s no further buying step or growth level starts. The result says so.
    time_budget = float(search.get("time_budget_s", 0)) or float("inf")

    skipped: list[str] = []

    def out_of_time(what: str) -> bool:
        late = time.time() - t_start > time_budget
        if late:
            log(f"time budget of {time_budget:.0f}s used up: {what} skipped")
            skipped.append(what)
        return late

    # Higher demand is replayed on a few typical days only (by job count, the middle ones).
    gdays = middle_days(days, int(search.get("growth_days", 0)))
    banks_raw = {}
    for g in growths:
        m = g * a.demand_scale
        banks_raw[f"x{g:g}"] = {
            d: dict(tr, jobs=cr.scale_jobs(tr["jobs"], m, seed=int(d.replace("-", "")) % 1000))
            for d, tr in days.items()
            if g == 1.0 or d in gdays
        }
    banks = {k: cr.Bank(v, raw.get("labels"), raw.get("runs")) for k, v in banks_raw.items()}
    b1 = banks["x1"]
    cands = cr.expand_candidates(catalog, fleet)
    log(
        f"fleet: {len(fleet['units'])} units on {len({u['host'] for u in fleet['units']})} hosts; "
        f"{len(cands)} candidates; {b1.n_jobs()} jobs over {len(days)} days"
    )

    no_demand = {c["id"] for c in cands if not relevant(simmod, c, banks_raw["x1"])}
    configs = [("baseline", "x1", fleet)] + [
        (c["id"], "x1", cr.apply_candidates(fleet, [c])) for c in cands if c["id"] not in no_demand
    ]
    log(
        f"replaying {len(configs)} fleets x {len(days)} days ({len(no_demand)} candidates have no measured demand)"
    )
    res = cr.run_many(a.schedsim, banks_raw, policy, configs, a.procs, cache=a.cache)
    base = res["baseline"]
    base_sum = cr.summarize(b1, base, fleet)
    nboot = int(search.get("bootstrap", 400))
    rows = []
    by_id = {c["id"]: c for c in cands}
    requested = {cap for tr in days.values() for j in tr["jobs"] for cap in j["caps"]}
    for c in cands:
        f = cr.apply_candidates(fleet, [c])
        if c["id"] in no_demand:
            cmp = {
                "jobs": 0,
                "mean_pct": 0.0,
                "ci90": [0.0, 0.0],
                "p50_pct": 0.0,
                "p90_pct": 0.0,
                "saved_board_wait_h_per_day": 0.0,
                "per_day_pct": {},
                "benefits": [],
            }
            summ = dict(base_sum, new_unit_util={u["name"]: 0.0 for u in c["add_units"]})
        else:
            cmp = cr.compare(b1, base, res[c["id"]], nboot)
            summ = cr.summarize(b1, res[c["id"]], f)
        rows.append(candidate_row(c, cmp, summ, base_sum, c["id"] in no_demand, requested))

    # What the analyzers themselves buy: each analyzer variant vs the same build without.
    by_row = {r["id"]: r for r in rows}
    for r in rows:
        plain = r["id"].replace("c6-la:", "c6:").replace("+la:", ":")
        if plain != r["id"] and plain in by_row and r["mean_pct"] >= min_red_pct(search):
            extra = round(r["mean_pct"] - by_row[plain]["mean_pct"], 1)
            r["analyzer_extra_pct"] = extra
            dollars = cr.money(r["cost_usd"] - by_cost(by_id, plain))
            pts = round(extra)
            r["recommendation"] += (
                f" The analyzers themselves add ~{pts} point{'' if pts == 1 else 's'} over plain boards (+{dollars})."
                if pts >= 1
                else f" The analyzers themselves add nothing measurable over plain boards (+{dollars})."
            )

    # greedy bundle on reduction per dollar, a few steps deep
    min_red = float(search.get("min_reduction_pct", 1.0))
    width = int(search.get("bundle_width", 6))
    steps = []
    chosen: list[dict] = []
    cur_res, cur_sum = base, base_sum
    for step in range(int(search.get("bundle_steps", 3))):
        pool = [
            r
            for r in sorted(rows, key=lambda r: -r["per_100usd"])
            if r["mean_pct"] >= min_red
            and r["id"] not in {c["id"] for c in chosen}
            and not conflicts(by_id[r["id"]], chosen, fleet, catalog)
        ][:width]
        if not pool:
            break
        if step == 0:
            cand_res = {r["id"]: res[r["id"]] for r in pool}
        elif out_of_time(f"buying order from step {step + 1}"):
            break
        else:
            cfgs = [
                (r["id"], "x1", cr.apply_candidates(fleet, chosen + [by_id[r["id"]]])) for r in pool
            ]
            cand_res = cr.run_many(a.schedsim, banks_raw, policy, cfgs, a.procs, cache=a.cache)
        best = None
        for r in pool:
            gain = cr.compare(b1, cur_res, cand_res[r["id"]], 0)["mean_pct"]
            val = gain / max(by_id[r["id"]]["cost_usd"], 1.0)
            if gain >= min_red and (best is None or val > best[0]):
                best = (val, r["id"], gain)
        if best is None:
            break
        c = by_id[best[1]]
        chosen.append(c)
        cur_res = cand_res[best[1]]
        f = cr.apply_candidates(fleet, chosen)
        cur_sum = cr.summarize(b1, cur_res, f)
        cmp = cr.compare(b1, base, cur_res, nboot)
        steps.append(
            {
                "step": step + 1,
                "id": c["id"],
                "describe": c["describe"],
                "cost_usd": c["cost_usd"],
                "marginal_pct": round(best[2], 2),
                "cmp": cmp,
                "summary": cur_sum,
                "res": cur_res,
            }
        )
        log(
            f"bundle step {step + 1}: {c['id']} (+{best[2]:.1f}%, cumulative {cmp['mean_pct']:.1f}%)"
        )

    # demand growth: baseline, the top recommendation and the bundle at higher demand
    rank_by = search.get("rank_by", "value")
    recs = pick_recommendations(rows, rank_by, min_red, int(search.get("recommendations", 5)))
    growth_rows = []
    gconf = []
    no_growth = out_of_time("demand growth forecast")
    if no_growth:
        growths = [1.0]
    for g in growths:
        if g == 1.0:
            continue
        k = f"x{g:g}"
        gconf.append((f"baseline@{k}", k, fleet))
        for r in recs[:GROWTH_TOP]:
            gconf.append((f"{r['id']}@{k}", k, cr.apply_candidates(fleet, [by_id[r["id"]]])))
        if steps:
            gconf.append((f"bundle@{k}", k, cr.apply_candidates(fleet, chosen)))
    gbudget = float(search.get("growth_budget_s", 600))
    gres = (
        cr.run_many(a.schedsim, banks_raw, policy, gconf, a.procs, budget_s=gbudget, cache=a.cache)
        if gconf
        else {}
    )
    # A growth replay that ran over its own limit drops that day from the comparison.
    skipped += growth_days_cut(gres, gbudget)
    for g in growths:
        k = f"x{g:g}"
        bk = banks[k]
        if g == 1.0:
            gb = base
            entries = (
                [("baseline", base, fleet)]
                + [(r["id"], res[r["id"]], None) for r in recs[:GROWTH_TOP]]
                + ([("bundle", steps[-1]["res"], None)] if steps else [])
            )
        else:
            gb = gres[f"baseline@{k}"]
            entries = (
                [("baseline", gb, fleet)]
                + [(r["id"], gres[f"{r['id']}@{k}"], None) for r in recs[:GROWTH_TOP]]
                + ([("bundle", gres[f"bundle@{k}"], None)] if steps else [])
            )
        # Compare on the days every fleet at this demand finished; a day whose replay hit
        # the time budget is an overloaded queue that never drains (unstable).
        ok_days = cr.stable_days(*[rr for _, rr, _ in entries])
        for name, rr, _ in entries:
            unstable = sorted(d for d, x in rr.items() if x.get("timeout"))
            rr = cr.only_days(rr, ok_days & gdays)
            gb_ok = cr.only_days(gb, ok_days & gdays)
            s = cr.summarize(bk, rr, fleet)
            cmpg = (
                cr.compare(bk, gb_ok, rr, 0)
                if name != "baseline"
                else {"mean_pct": 0.0, "p90_pct": 0.0}
            )
            growth_rows.append(
                {
                    "growth": g,
                    "config": name,
                    "mean_min": s["mean_min"],
                    "p90_min": s["p90_min"],
                    "over_1h_per_day": s["over_1h_per_day"],
                    "unserved": s["unserved"],
                    "mean_pct_vs_baseline": cmpg["mean_pct"],
                    "ci_wall_mean_min": s["ci"].get("mean_min"),
                    "days_compared": len(ok_days & gdays),
                    "unstable_days": ", ".join(unstable),
                }
            )

    if no_growth:
        growth_rows.append({"growth": None, "config": NOT_COMPUTED})

    top = recs[0] if recs else None
    bars = []
    top_res = res.get(top["id"]) if top and top["id"] in res else base
    top_sum = cr.summarize(b1, top_res, fleet)
    bun_sum = steps[-1]["summary"] if steps else base_sum
    bars.append(
        {
            "shape": "all jobs",
            "baseline_mean_min": base_sum["mean_min"],
            "top_mean_min": top_sum["mean_min"],
            "bundle_mean_min": bun_sum["mean_min"],
            "baseline_p90_min": base_sum["p90_min"],
            "top_p90_min": top_sum["p90_min"],
            "bundle_p90_min": bun_sum["p90_min"],
        }
    )
    for shp, v in base_sum["by_shape"].items():
        t = top_sum["by_shape"].get(shp, v)
        bb = bun_sum["by_shape"].get(shp, v)
        bars.append(
            {
                "shape": shp,
                "baseline_mean_min": v["mean_min"],
                "top_mean_min": t["mean_min"],
                "bundle_mean_min": bb["mean_min"],
                "baseline_p90_min": v["p90_min"],
                "top_p90_min": t["p90_min"],
                "bundle_p90_min": bb["p90_min"],
            }
        )
    benefits = []
    for i, r in enumerate(recs):
        for b in r["benefits"][:6]:
            benefits.append({"rank": i + 1, "candidate": r["id"], **b})
    sentences = [f"{i + 1}. {r['recommendation']}" for i, r in enumerate(recs)]
    bundle = {
        "steps": [
            {k: v for k, v in s.items() if k not in ("res", "summary", "cmp")}
            | {
                "cumulative_pct": s["cmp"]["mean_pct"],
                "ci_lo": s["cmp"]["ci90"][0],
                "ci_hi": s["cmp"]["ci90"][1],
                "p90_pct": s["cmp"]["p90_pct"],
                "mean_min": s["summary"]["mean_min"],
                "p90_min": s["summary"]["p90_min"],
                "benefits": s["cmp"]["benefits"][:5],
            }
            for s in steps
        ]
        + (
            [{"step": len(steps) + 1, "id": None, "describe": NOT_COMPUTED}]
            if any(x.startswith("buying order") for x in skipped)
            else []
        ),
        "sentence": cr.bundle_sentence(steps),
        "cost_usd": round(sum(s["cost_usd"] for s in steps), 2),
    }
    if bundle["sentence"]:
        sentences.append(bundle["sentence"])
    if skipped:
        sentences.insert(0, incomplete_sentence(skipped, time_budget))
    rows.sort(key=lambda r: (-r["mean_pct"], r["cost_usd"]))
    for i, r in enumerate(rows):
        r["rank_impact"] = i + 1
    for i, r in enumerate(sorted(rows, key=lambda r: -r["per_100usd"])):
        r["rank_value"] = i + 1
    dem = demand_tables(b1)
    window = [min(days), max(days)] if days else []
    out = {
        "generated_at": iso(time.time()),
        "runtime_s": round(time.time() - t_start),
        "policy": policy,
        "window": {
            "days": list(days),
            "start": window[0] if window else None,
            "end": window[-1] if window else None,
            "jobs": b1.n_jobs(),
            "bank_built_at": raw.get("built_at"),
            "bank_source": raw.get("source"),
            "demand_scale": a.demand_scale,
        },
        "fleet": {
            "hosts": fleet_src,
            "units": len(fleet["units"]),
            "by_host": dict(Counter(u["host"] for u in fleet["units"])),
        },
        "baseline": {k: v for k, v in base_sum.items()},
        "recommendations": recs,
        "sentences": sentences,
        "skipped": skipped,
        "bundle": bundle,
        "candidates": rows,
        "bars": bars,
        "benefits": benefits,
        "growth": growth_rows,
        "demand": dem,
        "costs": {
            "currency": catalog.get("currency", "USD"),
            "parts": {k: v for k, v in catalog["parts"].items()},
            "placeholder": any(p.get("placeholder") for p in catalog["parts"].values()),
        },
        "assumptions": ASSUMPTIONS,
    }
    for r in out["candidates"]:
        r.pop("_summary", None)
    return out


ASSUMPTIONS = [
    (
        "Demand = the measured reservations of the replayed days (hitl-reserved journals), one trace "
        "per UTC day, replayed from an empty bench; work spilling past midnight is not carried over."
    ),
    (
        "Each job keeps its measured hold time; a mesh gang's hold is the span all members were "
        "active together. Jobs that never got a board (timed out, cancelled) are not replayed."
    ),
    (
        "Scheduling = the approved design (hitl-reserve PR #24, D-790/D-791): per-daemon plans, quote"
        " routing, scarce capabilities first, guaranteed slot after 30 min. Daemon concurrency caps "
        "and client timeouts are not modelled."
    ),
    (
        "Colocation: a gang must fit in one RF domain (a rig's AP, or a new candidate domain). Pins "
        "to specific boards stay pins, except the CI tests listed in catalog.json generalize_pins."
    ),
    (
        "Capabilities no measured test asks for (programmable attenuator, P4, phones) earn no benefit"
        " unless catalog.json demand_overrides is enabled."
    ),
    (
        "Demand growth is replayed on the few middle days by job count. "
        "It copies whole 30-minute bursts of each class at a random offset within the "
        "next hour."
    ),
    (
        "Confidence: 90% interval from a block bootstrap over (day, arrival hour) blocks of the "
        "paired per-job waits. It covers demand variability, not model error."
    ),
    (
        "CI wall-clock = each hitl_tests job's measured wall time shifted by how much later or "
        "earlier its last HITL job finishes in the replay."
    ),
    "Prices and lead times are placeholders in catalog.json (owner-tunable).",
]


NOT_COMPUTED = "NOT COMPUTED: the time budget ran out"


def incomplete_sentence(skipped: list[str], budget_s: float) -> str:
    return (
        f"INCOMPLETE: a time limit was reached (whole search: {budget_s / 60:.0f} min), so this "
        f"is missing: {'; '.join(skipped)}."
    )


def growth_days_cut(gres: dict, budget_s: float) -> list[str]:
    """What the growth forecast is missing: the days on which a replay hit its own limit."""
    cut = sorted({d for days in gres.values() for d, x in days.items() if x.get("timeout")})
    if not cut:
        return []
    return [
        f"demand growth forecast on {', '.join(cut)} (a replay ran over its "
        f"{budget_s / 60:.0f} min: slow, or a queue that never drains)"
    ]


def middle_days(days: dict, n: int) -> set[str]:
    """The n days in the middle by job count (all of them for n = 0)."""
    order = sorted(days, key=lambda d: (len(days[d]["jobs"]), d))
    if n <= 0 or n >= len(order):
        return set(order)
    lo = (len(order) - n) // 2
    return set(order[lo : lo + n])


def min_red_pct(search: dict) -> float:
    return float(search.get("min_reduction_pct", 1.0))


def by_cost(by_id: dict, cid: str) -> float:
    return by_id[cid]["cost_usd"] if cid in by_id else 0.0


def conflicts(
    c: dict, chosen: list[dict], fleet: dict | None = None, catalog: dict | None = None
) -> bool:
    """Two retrofits of one board, two new hosts with the same name, or more boards than
    the rig has slots for."""
    mods = {u for x in chosen for u in x["modify"]}
    if set(c["modify"]) & mods:
        return True
    if fleet is not None and catalog is not None and c["add_units"]:
        f = cr.apply_candidates(fleet, chosen)
        if c["host"] == cr.NEW_HOST and any(x["host"] == cr.NEW_HOST for x in chosen):
            return True
        n = sum(1 for u in c["add_units"] if u["type"] in cr.DUT_TYPES)
        if n > cr.free_slots(f, c["host"], catalog.get("hosts", {}).get("max_duts", {})):
            return True
    return False


FEATURE_WORDS = {
    "rf-atten": "the attenuator",
    "logic-analyzer-led-strip": "the analyzer",
    "p4": "the P4",
}


def unused_features(c: dict, requested: set) -> list[str]:
    """Features this candidate adds that no measured test asks for."""
    caps = {cap for u in c["add_units"] for cap in u["caps"]} | {
        cap for v in c["modify"].values() for cap in v
    }
    return [w for cap, w in FEATURE_WORDS.items() if cap in caps and cap not in requested]


def candidate_row(
    c: dict, cmp: dict, summ: dict, base_sum: dict, no_demand: bool, requested: set | None = None
) -> dict:
    ci_b, ci_v = base_sum["ci"].get("mean_min"), summ["ci"].get("mean_min")
    unused = unused_features(c, requested or set())
    note = (
        f" No measured test uses {' or '.join(unused)} yet: the gain comes from the extra boards."
        if unused and not no_demand and cmp["mean_pct"] >= 1.0
        else ""
    )
    return {
        "id": c["id"],
        "kind": c["key"],
        "title": c["title"],
        "describe": c["describe"],
        "host": c["host"],
        "domain": c["domain"],
        "cost_usd": c["cost_usd"],
        "lead_days": c["lead_days"],
        "cost_lines": c["cost_lines"],
        "mean_pct": cmp["mean_pct"],
        "ci_lo": cmp["ci90"][0],
        "ci_hi": cmp["ci90"][1],
        "p50_pct": cmp["p50_pct"],
        "p90_pct": cmp["p90_pct"],
        "per_100usd": round(100.0 * cmp["mean_pct"] / max(c["cost_usd"], 1.0), 3),
        "mean_min": summ["mean_min"],
        "p90_min": summ["p90_min"],
        "over_1h_per_day": summ["over_1h_per_day"],
        "unserved": summ["unserved"],
        "ci_wall_mean_min": ci_v,
        "ci_wall_delta_min": (
            round(ci_v - ci_b, 1) if ci_v is not None and ci_b is not None else None
        ),
        "new_unit_util": summ["new_unit_util"],
        "util": summ["util"],
        "per_day_pct": cmp["per_day_pct"],
        "saved_board_wait_h_per_day": cmp["saved_board_wait_h_per_day"],
        "benefits": cmp["benefits"],
        "tests": cr.tests_phrase(cmp["benefits"]) if cmp["benefits"] else "",
        "no_demand": no_demand,
        "recommendation": (
            cr.sentence(c["describe"], c["cost_usd"], c["lead_days"], cmp) + note
            if not no_demand
            else f"Adding {c['describe']} would not change queue time: no measured test can use it "
            f"(est. cost {cr.money(c['cost_usd'])})."
        ),
    }


def pick_recommendations(rows: list[dict], rank_by: str, min_red: float, k: int) -> list[dict]:
    """The top-k candidates worth buying: a mean reduction of at least min_red whose 90%
    interval excludes zero, ranked by value (reduction per $) or impact, at most one per
    kind of addition (its best size and placement), so the list shows different builds;
    the greedy bundle is the complementary buying order."""
    ok = [r for r in rows if r["mean_pct"] >= min_red and r["ci_lo"] > 0]
    key = (lambda r: -r["per_100usd"]) if rank_by == "value" else (lambda r: -r["mean_pct"])
    best: dict[str, dict] = {}
    for kind in {r["kind"] for r in ok}:
        rs = [r for r in ok if r["kind"] == kind]
        if rank_by == "value":
            # Within a kind, the biggest build whose value is within VALUE_SLACK of the best:
            # two boards that make a rig fit 3-board mesh gangs beat one at nearly the same $.
            top = max(r["per_100usd"] for r in rs)
            rs = [r for r in rs if r["per_100usd"] >= (1 - VALUE_SLACK) * top]
            best[kind] = max(rs, key=lambda r: (r["mean_pct"], -r.get("cost_usd", 0)))
        else:
            best[kind] = max(rs, key=lambda r: r["mean_pct"])
    return sorted(best.values(), key=key)[:k]


# --------------------------------------------------------------------- publish


def live_demand_scale(repo: str, bank: dict, stale_days: int = 2) -> float:
    """Demand drift since the bank was read: mean daily demand board-hours of the last 7
    days over the bank's own days, both from the capacity model's capacity.json (live
    Prometheus series). 1.0 when the bank is fresh or the days are not covered."""
    import sources as src

    built = bank.get("built_at", "")[:10]
    if not built:
        return 1.0
    age = (
        time.time() - datetime.fromisoformat(built).replace(tzinfo=timezone.utc).timestamp()
    ) / 86400
    if age < stale_days:
        return 1.0
    cap = src.release_asset_json(repo, None, RELEASE_TAG, "capacity.json") or {}
    daily = {
        r["date"]: r["demand_board_hours"] for r in cap.get("daily", []) if r.get("pool") == "_all"
    }
    bank_days = [daily[d] for d in bank["days"] if d in daily]
    recent = [daily[d] for d in sorted(daily)[-8:-1]]  # last 7 complete days
    if len(bank_days) < 3 or len(recent) < 3 or not sum(bank_days):
        return 1.0
    scale = (sum(recent) / len(recent)) / (sum(bank_days) / len(bank_days))
    scale = min(max(scale, 0.5), 3.0)
    log(
        f"bank is {age:.0f} days old: live demand scale x{scale:.2f} (capacity.json demand board-hours)"
    )
    return round(scale, 3)


def cmd_publish(a) -> int:
    import sources as src

    token = os.environ.get("GITHUB_TOKEN")
    if a.bank_from_release or not a.bank:
        url = f"https://github.com/{a.repo}/releases/download/{RELEASE_TAG}/caprec-bank.json.gz"
        path = os.path.join(tempfile.mkdtemp(), "caprec-bank.json.gz")
        urllib.request.urlretrieve(url, path)
        a.bank = path
        log(f"bank from release: {url}")
    if a.live_scale:
        a.demand_scale = live_demand_scale(a.repo, read_json(a.bank))
    rec = evaluate(a)
    os.makedirs(a.out_dir, exist_ok=True)
    out = os.path.join(a.out_dir, "recommendations.json")
    write_json(out, rec, indent=None)
    for s in rec["sentences"]:
        print("-", s)
    if rec["skipped"]:
        log(f"::warning title=Recommendations incomplete::{rec['sentences'][0]}")
    if a.upload_release:
        files = {"recommendations.json": open(out, "rb").read()}
        if a.upload_bank:
            files["caprec-bank.json.gz"] = open(a.bank, "rb").read()
        src.upload_release_assets(
            a.repo,
            token,
            RELEASE_TAG,
            files,
            title="HITL capacity data",
            body="Datasets behind the HITL capacity dashboards (pi/hitl/observability/capacity).",
        )
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("bank")
    b.add_argument("--journal-dir")
    b.add_argument("--ssh", help="comma-separated rigs to read journals from (read-only)")
    b.add_argument("--days", type=int, default=7)
    b.add_argument("--runs")
    b.add_argument("--repo")
    b.add_argument(
        "--labels",
        action="append",
        default=[],
        help="rows {test, ids} (the labels command, or split.json): test names for reservation ids",
    )
    b.add_argument("--schedsim", default=os.environ.get("SCHEDSIM_DIR", ""))
    b.add_argument("--out", required=True)
    lb = sub.add_parser(
        "labels", help="test names for reservation ids, from the hitl_tests job logs (GITHUB_TOKEN)"
    )
    lb.add_argument("--repo", required=True)
    lb.add_argument("--since", required=True, help="YYYY-MM-DD")
    lb.add_argument("--out", required=True)
    for name in ("evaluate", "publish"):
        e = sub.add_parser(name)
        e.add_argument("--bank")
        e.add_argument("--catalog", default=CATALOG)
        e.add_argument("--schedsim", default=os.environ.get("SCHEDSIM_DIR", ""))
        e.add_argument(
            "--status-hosts",
            default="",
            help="read live /status from these daemons (else the committed snapshot)",
        )
        e.add_argument("--procs", type=int, default=os.cpu_count() or 2)
        e.add_argument("--max-days", type=int, default=0)
        e.add_argument("--cache", default="", help="directory keeping finished replays (resume)")
        e.add_argument("--demand-scale", type=float, default=1.0)
        e.add_argument(
            "--status-dir",
            default="",
            help="saved /status documents (<host>.json) for --status-hosts",
        )
        if name == "evaluate":
            e.add_argument("--out", required=True)
        else:
            e.add_argument("--repo", required=True)
            e.add_argument("--out-dir", required=True)
            e.add_argument("--bank-from-release", action="store_true")
            e.add_argument("--upload-release", action="store_true")
            e.add_argument("--upload-bank", action="store_true")
            e.add_argument(
                "--live-scale",
                action="store_true",
                help="scale a stale bank by the live demand drift (capacity.json)",
            )
    a = ap.parse_args(argv)
    if a.cmd == "labels":
        return cmd_labels(a)
    if not a.schedsim:
        ap.error("--schedsim (or SCHEDSIM_DIR) is required: a hitl-reserve tools/schedsim checkout")
    return {"bank": cmd_bank, "evaluate": cmd_evaluate, "publish": cmd_publish}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
