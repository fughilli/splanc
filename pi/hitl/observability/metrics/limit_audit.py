#!/usr/bin/env python3
"""Watch how far each requirement limit is from what the rigs measure, and propose
tighter ones (owner, D-965). The limits are in limits.toml; README.md "Tightening limits"
has the rule and why it is this one.

  limit_audit.py report                    the summary, from the published HITL metrics
  limit_audit.py propose --id mesh-rejoin  write the tighter limit into this checkout
  limit_audit.py propose --open-prs        one branch + PR per limit that is ready
  limit_audit.py backtest                  how often limits set by the rule would have failed

The rule, on main and merge-train runs of the last WINDOW_DAYS:
  a limit on a value   new = 2 x the worst value measured, and at least 1.25 x the worst of
                       the last LONG_DAYS, rounded to the loose side
  a limit on a share   new = the share that a run misses by chance less than once in 1,000,
                       and at least twice the worst run's misses
It is ready when no run failed the present limit, the limit did not change in the window,
there are enough runs, boards and days, and a new value would be at least 20% tighter.
Nothing here ever loosens a limit: a value worse than the limit only shows as "failing".
Stdlib only.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import subprocess
import sys
import tomllib
import urllib.request
from datetime import datetime, timedelta, timezone

import ingest_hitl_metrics as ing

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../.."))
LIMITS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "limits.toml")
HISTORY_URL = f"https://github.com/{ing.fxb.REPO}/releases/download/fxbench-data/"
AUDIT_ASSET, MARGIN_ASSET = "hitl-limits.json", "hitl-limits-margin.json"
FAILURES = os.path.join(os.path.dirname(LIMITS), "limit_failures.toml")
FAILURES_ASSET = "hitl-limits-failures.json"
CAUSES = ("main", "bad PR", "measurement", "rig")

WINDOW_DAYS, MIN_DAYS, MIN_RUNS, MIN_BOARDS = 30, 28, 100, 4
WORST_FACTOR = 2.0  # new limit / worst value; see `backtest`
LONG_DAYS, LONG_FACTOR = 90, 1.25  # a rare outlier older than the window still counts
MIN_GAIN = 0.2  # a proposal is at least this much tighter
MISS_RISK, CONFIDENCE = 0.001, 0.95  # shares: chance of a run failing, bound on the miss rate


def load_limits(path: str = LIMITS) -> list[dict]:
    with open(path, "rb") as f:
        return tomllib.load(f)["limit"]


gating = ing._gates  # main and merge-train runs: a PR's own runs measure unfinished work


def load_failures(path: str = FAILURES) -> dict[tuple[str, int], dict]:
    """limit_failures.toml by (limit id, run id)."""
    with open(path, "rb") as f:
        entries = tomllib.load(f)["failure"]
    out: dict[tuple[str, int], dict] = {}
    for e in entries:
        if e["cause"] not in CAUSES or not e["why"].strip():
            raise ValueError(f"{e['limit']}: needs a why and a cause of {CAUSES}: {e}")
        for run in e["runs"]:
            if (e["limit"], run) in out:
                raise ValueError(f"{e['limit']}: run {run} is listed twice")
            out[e["limit"], run] = e
    return out


def set_aside(r: dict, limit: dict, failures: dict) -> bool:
    """Whether the run's failure was not main's, so its values say nothing about main. A
    "bad PR" can only be one on a merge train: main's own runs carry none."""
    cause = failures.get((limit["id"], r["run_id"]), {}).get("cause", "main")
    return cause in ("measurement", "rig") or (cause == "bad PR" and r["lane"] != "main")


def rows_of(rows: list[dict], limit: dict) -> list[dict]:
    return sorted(
        (r for r in rows if ing.series_key(r) in limit["series"] and gating(r)),
        key=lambda r: r["time"],
    )


def failed_runs(rows: list[dict], limit: dict, now: datetime, failures: dict) -> list[dict]:
    """Every run of the window that failed the limit, newest first, with its reason: the
    dashboard's list, set aside or not."""
    end = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    start = (now - timedelta(days=WINDOW_DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ")
    pick = min if "per_run" in limit else max
    out: dict[int, dict] = {}
    for r in rows_of(rows, limit):
        if r.get("ok") is not False or not start <= r["time"] < end:
            continue
        seen = out.get(r["run_id"])
        e = failures.get((limit["id"], r["run_id"]))
        out[r["run_id"]] = {
            "t": r["time"],
            "id": limit["id"],
            "run": r["run_id"],
            "branch": r["branch"],
            "rig": r.get("rig", ""),
            "worst": pick(r["value"], seen["worst"]) if seen else r["value"],
            "unit": r["unit"],
            "cause": e["cause"] if e else "not explained",
            "counts": "no" if set_aside(r, limit, failures) else "yes",
            "why": e["why"] if e else "",
        }
    return sorted(out.values(), key=lambda x: x["t"], reverse=True)


def _tail(n: int, p: float, k: int) -> float:
    """P(more than k misses in n tries at miss rate p)."""
    return 1.0 - sum(math.comb(n, i) * p**i * (1 - p) ** (n - i) for i in range(k + 1))


def _miss_rate(tries: int, misses: int) -> float:
    """The highest miss rate still consistent with the data (one-sided CONFIDENCE)."""
    lo, hi = 0.0, 1.0
    for _ in range(40):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if _tail(tries, mid, misses) < CONFIDENCE else (lo, mid)
    return hi


def share_limit(rs: list[dict], per_run: int, step: float) -> float:
    tries = sum(r.get("n") or 1 for r in rs)
    misses = sum(round((1 - r["value"]) * (r.get("n") or 1)) for r in rs)
    p = _miss_rate(min(tries, 5000), math.ceil(misses * min(tries, 5000) / tries))
    allowed = next(k for k in range(per_run + 1) if _tail(per_run, p, k) <= MISS_RISK)
    worst = max(1 - r["value"] for r in rs)
    allowed = max(allowed, math.ceil(2 * worst * per_run - 1e-9))
    return max(0.0, math.floor((1 - allowed / per_run) / step + 1e-9) * step)


def value_limit(rs: list[dict], older: list[dict], step: float, factor=WORST_FACTOR) -> float:
    worst, long_worst = (max(r["value"] for r in x) for x in (rs, [*rs, *older]))
    new = max(factor * worst, LONG_FACTOR * long_worst)
    return math.ceil(new / step - 1e-9) * step if step else new


def audit(rows: list[dict], limit: dict, now: datetime, failures: dict | None = None) -> dict:
    """One limit's state: measured, margin, and whether (and to what) it can be tightened."""
    end = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    start, long_start = (
        (now - timedelta(days=d)).strftime("%Y-%m-%dT%H:%M:%SZ") for d in (WINDOW_DAYS, LONG_DAYS)
    )
    every = [r for r in rows_of(rows, limit) if long_start <= r["time"] < end]
    mine = [r for r in every if not set_aside(r, limit, failures or {})]
    aside = len({r["run_id"] for r in every if r["time"] >= start})
    aside -= len({r["run_id"] for r in mine if r["time"] >= start})
    rs = [r for r in mine if r["time"] >= start]
    # an older run that failed its limit then says nothing about noise
    older = [r for r in mine if r["time"] < start and r.get("ok") is not False]
    share = "per_run" in limit
    out = {"id": limit["id"], "requirement": limit["requirement"], "what": limit["what"]}
    if not rs:
        return (
            out
            | {"status": "no data", "why": f"no value in {WINDOW_DAYS} days", "n": 0}
            | {"set_aside": aside}
        )
    now_limit, values = rs[-1]["limit"], [r["value"] for r in rs]
    runs, boards = len({r["run_id"] for r in rs}), len({r.get("dut") for r in rs})
    days = (ing._parse_time(rs[-1]["time"]) - ing._parse_time(rs[0]["time"])).days
    failed = len({r["run_id"] for r in rs if r.get("ok") is False})
    changed = len({r["limit"] for r in rs}) > 1
    worst = min(values) if share else max(values)
    room = (1 - now_limit) if share else now_limit
    used = (1 - worst) if share else worst
    if share:
        new = share_limit(rs, limit["per_run"], limit["step"])
    else:
        new = value_limit(rs, older, limit["step"])
    new = round(new, 6)
    gain = (new - now_limit) / room if share and room else (now_limit - new) / room if room else 0.0
    why = [
        f"{failed} of {runs} runs failed it" if failed else "",
        "it changed in the window" if changed else "",
        f"only {runs} runs" if runs < MIN_RUNS else "",
        f"only {boards} boards" if boards < MIN_BOARDS else "",
        f"only {days} days" if days < MIN_DAYS else "",
    ]
    why = [w for w in why if w]
    if failed:
        status = "failing"
    elif not room:
        status, why = "at its best", ["nothing left to tighten"]
    elif why:
        status = "collecting"
    elif gain < MIN_GAIN - 1e-9:
        status, why = "tight enough", [f"the rule gives {new:g}"]
    else:
        status = "ready"
    return out | {
        "status": status,
        "why": "; ".join(why),
        "limit": now_limit,
        "unit": rs[-1]["unit"],
        "worst": round(worst, 4),
        "typical": round(ing.quantile(values, 0.5), 4),
        "used_pct": round(100 * used / room, 1) if room else None,
        "proposed": new if status == "ready" else None,
        "n": len(rs),
        "runs": runs,
        "boards": boards,
        "failed": failed,
        "set_aside": aside,
        "first": rs[0]["time"],
        "last": rs[-1]["time"],
    }


def margins(rows: list[dict], limit: dict, failures: dict | None = None) -> list[dict]:
    """The worst share of the limit used, per week, for the margin-over-time panel."""
    weeks: dict[str, float] = {}
    for r in rows_of(rows, limit):
        if set_aside(r, limit, failures or {}):
            continue
        room = 1 - r["limit"] if "per_run" in limit else r["limit"]
        if room:
            t = ing._parse_time(r["time"])
            week = (t - timedelta(days=t.weekday())).strftime("%Y-%m-%dT00:00:00Z")
            used = 100 * ((1 - r["value"]) if "per_run" in limit else r["value"]) / room
            weeks[week] = max(weeks.get(week, 0.0), used)
    return [{"t": w, "id": limit["id"], "used_pct": round(v, 1)} for w, v in sorted(weeks.items())]


def assets(rows: list[dict], now: datetime) -> dict[str, list[dict]]:
    """The dashboard's data, published by ingest_hitl_metrics.py with the rest."""
    limits, why = load_limits(), load_failures()
    return {
        AUDIT_ASSET: [audit(rows, x, now, why) for x in limits],
        MARGIN_ASSET: [p for x in limits for p in margins(rows, x, why)],
        FAILURES_ASSET: [f for x in limits for f in failed_runs(rows, x, now, why)],
    }


def report(states: list[dict], failed: list[dict] = ()) -> str:
    ready = [s for s in states if s["status"] == "ready"]
    lines = [
        "## Requirement limits against what the rigs measure",
        "",
        f"{len(ready)} of {len(states)} limits can be tightened. "
        f"Main and merge-train runs, last {WINDOW_DAYS} days.",
        "",
        "| limit | requirement | now | worst | typical | runs | state | proposed |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for s in sorted(states, key=lambda s: s["status"] != "ready"):
        if not s["n"]:
            lines.append(f"| {s['what']} | {s['requirement']} | | | | 0 | {s['status']} | |")
            continue
        new = fmt(s["proposed"], s["unit"]) if s["proposed"] is not None else ""
        state = s["status"] + (f": {s['why']}" if s["why"] else "")
        cells = [
            s["what"],
            s["requirement"],
            *(fmt(s[k], s["unit"]) for k in ("limit", "worst", "typical")),
        ]
        lines.append("| " + " | ".join([*cells, str(s["runs"]), state, new]) + " |")
    if failed:
        lines += ["", "Runs that failed a limit, with why (`limit_failures.toml`):", ""]
        groups: dict[tuple, list[dict]] = {}
        for f in failed:
            groups.setdefault((f["id"], f["cause"], f["counts"], f["why"]), []).append(f)
        for (id_, cause, counts, why), fs in groups.items():
            aside = "" if counts == "yes" else ", set aside"
            lines.append(f"- {id_}: {len(fs)} runs, {cause}{aside}. {why}".rstrip())
    return "\n".join(lines) + "\n"


def fmt(v: float, unit: str) -> str:
    return (
        f"{100 * v:.4g}%" if unit == "pct" else f"{v:g}" if unit == "count" else f"{v:.4g} {unit}"
    )


# ---- writing a proposal ----------------------------------------------------------


def written(limit: dict, edit: dict, root: str = REPO) -> tuple[str, re.Match]:
    """(the file's text, the one match of the edit's pattern in it)."""
    with open(os.path.join(root, edit["file"])) as f:
        text = f.read()
    found = list(re.finditer(edit["pattern"].replace(" ", r"\s+"), text, re.M))
    if len(found) != 1:
        raise ValueError(f"{limit['id']}: {len(found)} matches in {edit['file']}, want 1")
    return text, found[0]


def apply(limit: dict, value: float, root: str = REPO) -> list[str]:
    """Write `value` everywhere the limit is written. Refuses to loosen it."""
    texts = {}
    for edit in limit["edits"]:
        text, m = written(limit, edit, root)
        old, new = float(m[1].replace("_", "")), value * edit.get("scale", 1)
        if (new <= old) if "per_run" in limit else (new >= old):
            raise ValueError(
                f"{limit['id']}: {new:g} is not tighter than {old:g} in {edit['file']}"
            )
        num = f"{new:.1f}" if "." in m[1] and new == int(new) else f"{new:g}"
        texts[edit["file"]] = text[: m.start(1)] + num + text[m.end(1) :]
    for file, text in texts.items():
        with open(os.path.join(root, file), "w") as f:
            f.write(text)
    return list(texts)


def pr_text(s: dict) -> tuple[str, str]:
    now, new = fmt(s["limit"], s["unit"]), fmt(s["proposed"], s["unit"])
    data = (
        f"{s['n']} values from {s['runs']} main and merge-train runs on {s['boards']} boards, "
        f"{s['first'][:10]} to {s['last'][:10]}"
    )
    title = f"tighten {s['requirement']}: {s['what']}, {now} to {new}"
    body = f"""User need: UN-8, for {s['requirement']}. Proposed by `limit_audit.py`.
**This changes a requirement limit, so it needs the owner's approval before it is queued.**

| | |
| --- | --- |
| Limit now | {now} |
| Proposed | **{new}** |
| Worst measured | {fmt(s['worst'], s['unit'])} |
| Typical (median) | {fmt(s['typical'], s['unit'])} |
| Data | {data} |
| Runs that failed the present limit | {s['failed']} |

The rule and its backtest are in pi/hitl/observability/metrics/README.md ("Tightening limits").
History: https://splanc.grafana.net/d/hitl-performance

🤖 Generated with [Claude Code](https://claude.com/claude-code)"""
    return title, body


def _git(*a: str) -> str:
    return subprocess.run(["git", *a], cwd=REPO, check=True, capture_output=True, text=True).stdout


def open_pr(limit: dict, state: dict, token: str) -> str:
    """Branch limits/<id> off origin/main and open its PR; a limit has one at a time."""
    branch = f"limits/{limit['id']}"
    if _git("ls-remote", "--heads", "origin", branch).strip():
        return f"{limit['id']}: {branch} exists already"
    if _git("status", "--porcelain", "--untracked-files=no").strip():
        raise SystemExit("the checkout has changes; commit or stash them first")
    _git("fetch", "-q", "origin", "main")
    _git("checkout", "-q", "-B", branch, "origin/main")
    files = apply(limit, state["proposed"])
    title, body = pr_text(state)
    _git("add", *files)
    _git(
        "commit", "-q", "-m", f"{title}\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
    )
    _git("push", "-q", "-u", "origin", branch)
    req = urllib.request.Request(
        f"{ing.fxb.API}/repos/{ing.fxb.REPO}/pulls",
        json.dumps({"head": branch, "base": "main", "title": title, "body": body}).encode(),
        {"Authorization": f"token {token}", "User-Agent": "splanc-limit-audit"},
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)["html_url"]


# ---- the rule's evidence ---------------------------------------------------------


def backtest(rows: list[dict], factors=(1.0, 1.25, 1.5, 2.0, 3.0), days: int = 14) -> list[dict]:
    """For every series with an upper limit: set a limit by the rule each week, then count the
    runs of the next `days` days that would have failed it (and passed the real one)."""
    series: dict[str, list[tuple[datetime, dict]]] = {}
    for r in rows:
        if r.get("limit") and (r.get("cmp") or "<=").startswith("<") and gating(r):
            series.setdefault(ing.series_key(r), []).append((ing._parse_time(r["time"]), r))
    out = []
    for factor in factors:
        set_, runs, failed = 0, 0, 0
        for trs in series.values():
            t, end = min(t for t, _ in trs) + timedelta(days=WINDOW_DAYS), max(t for t, _ in trs)
            while t + timedelta(days=days) <= end:
                a = [r for u, r in trs if t - timedelta(days=WINDOW_DAYS) <= u < t]
                b = [r for u, r in trs if t <= u < t + timedelta(days=days)]
                t += timedelta(days=7)
                if len({r["run_id"] for r in a}) < MIN_RUNS or any(r.get("ok") is False for r in a):
                    continue
                old = [
                    r
                    for u, r in trs
                    if u < t - timedelta(days=WINDOW_DAYS) and r.get("ok") is not False
                ]
                new = value_limit(a, old, 0, factor)
                if not 0 < new <= (1 - MIN_GAIN) * a[-1]["limit"] or not b:
                    continue
                set_ += 1
                runs += len({r["run_id"] for r in b})
                failed += len({r["run_id"] for r in b if new < r["value"] <= r["limit"]})
        out.append({"factor": factor, "limits_set": set_, "runs": runs, "failed": failed})
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("cmd", choices=("report", "propose", "backtest"))
    ap.add_argument("--history", help="hitl-metrics.jsonl (default: the published one)")
    ap.add_argument("--summary", help="also append the report here ($GITHUB_STEP_SUMMARY)")
    ap.add_argument("--id", action="append", help="propose: only these limits")
    ap.add_argument("--open-prs", action="store_true", help="propose: push a branch + PR for each")
    ap.add_argument("--token-file", default="/workspace/credentials/github_api_token.txt")
    a = ap.parse_args()
    if a.history:
        rows = ing.load_jsonl(a.history)
    else:
        with urllib.request.urlopen(HISTORY_URL + ing.HISTORY_ASSET, timeout=600) as r:
            rows = [json.loads(line) for line in r]
    if a.cmd == "backtest":
        for b in backtest(rows):
            rate = 100 * b["failed"] / max(b["runs"], 1)
            print(
                f"{b['factor']:.2f} x worst: {b['limits_set']} limits set, {b['failed']} of "
                f"{b['runs']} later runs would have failed ({rate:.3f}%)"
            )
        return 0
    limits, now = load_limits(), datetime.now(timezone.utc)
    why = load_failures()
    states = [audit(rows, x, now, why) for x in limits]
    text = report(states, [f for x in limits for f in failed_runs(rows, x, now, why)])
    print(text)
    if a.summary:
        with open(a.summary, "a") as f:
            f.write(text)
    if a.cmd == "propose":
        for x, s in zip(limits, states):
            if s["status"] == "ready" and x["edits"] and (not a.id or x["id"] in a.id):
                print(open_pr(x, s, ing.fxb._token(a)) if a.open_prs else apply(x, s["proposed"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
