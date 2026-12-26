#!/usr/bin/env python3
"""Say so when the simulator lane suddenly fails many more tests than on main's run before.

The lane is informational, so nothing turns red: on 2026-12-26 a change of ours broke 17 of
its 40 tests and nobody noticed for hours. This compares a main run's `hitl-sim-compare`
with the one before it. If DROP or more tests that passed there fail here, it opens one
issue (label `hitl-sim`) naming them and the commits in between. The issue closes itself
once most of them pass again. It gates nothing and always exits 0.

    sim_trend.py --now hitl-sim-compare.json --run $GITHUB_RUN_ID --sha $GITHUB_SHA

Uses the runner's `gh` (GH_TOKEN, GITHUB_REPOSITORY). Stdlib only.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import tempfile

DROP = 5  # from one full run on main to the next; ordinary noise there is 0 to 3
LABEL = "hitl-sim"
_KEY = re.compile(r"<!-- hitl-sim-broken: ([^>]*) -->")


def results(rows: list[dict]) -> dict[str, bool]:
    """test -> passed. A test that should have run and has no result did not pass."""
    return {
        r["label"].rsplit(":", 1)[-1]: r["sim"] in ("PASS", "FLAKY")
        for r in rows
        if r.get("mark") != "not-run"
    }


def newly_failing(before: list[dict], now: list[dict]) -> list[str]:
    was, is_ = results(before), results(now)
    return sorted(t for t, ok in is_.items() if not ok and was.get(t))


def still_broken(body: str, now: list[dict]) -> list[str]:
    """Of the tests an open issue names, the ones that still fail."""
    m = _KEY.search(body)
    ok = results(now)
    return [t for t in (m.group(1).split() if m else []) if not ok.get(t, True)]


def issue(broken: list[str], n: int, prev: dict, run: str, sha: str, url: str) -> tuple[str, str]:
    a, b = prev["headSha"], sha
    title = f"HITL simulator: {len(broken)} tests fail that passed on main's run before"
    body = "\n".join(
        [
            f"{len(broken)} of the {n} tests of the simulator lane passed at {a[:10]} and fail at "
            f"{b[:10]}. So many at once is usually one cause: a change to the harness or the "
            "firmware that the simulator backend does not know, or a new simulator version.",
            "",
            f"- [failing run]({url}/actions/runs/{run}), "
            f"[the run before]({url}/actions/runs/{prev['databaseId']})",
            f"- [commits in between]({url}/compare/{a}...{b})",
            "",
            *(f"- `{t}`" for t in broken),
            "",
            "The lane is informational and holds nothing up. This issue closes itself once most "
            "of these pass again.",
            "",
            f"<!-- hitl-sim-broken: {' '.join(broken)} -->",
        ]
    )
    return title, body


def _gh(*args: str) -> str:
    p = subprocess.run(["gh", *args], capture_output=True, text=True)
    if p.returncode:
        raise RuntimeError(f"gh {' '.join(args[:3])}: {p.stderr.strip()[-300:]}")
    return p.stdout


def previous(run: str, gh=_gh) -> tuple[dict, list[dict]] | None:
    """Main's newest finished full run before `run`, and its comparison."""
    find = ("run", "list", "-w", "hitl-sim.yaml", "-b", "main", "-e", "push", "-s", "success")
    runs = json.loads(gh(*find, "-L", "50", "--json", "databaseId,headSha"))
    for r in sorted(runs, key=lambda r: -r["databaseId"]):
        if r["databaseId"] >= int(run):
            continue
        with tempfile.TemporaryDirectory() as d:
            try:
                gh("run", "download", str(r["databaseId"]), "-n", "hitl-sim-compare", "-D", d)
                with open(os.path.join(d, "hitl-sim-compare.json")) as f:
                    return r, json.load(f)
            except (RuntimeError, OSError, ValueError):
                continue  # expired, or that run's report did not finish
    return None


def main(argv=None, gh=_gh) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--now", required=True)
    p.add_argument("--run", required=True)
    p.add_argument("--sha", required=True)
    a = p.parse_args(argv)
    url = "https://github.com/" + os.environ.get("GITHUB_REPOSITORY", "")
    with open(a.now) as f:
        now = json.load(f)
    open_ = json.loads(gh("issue", "list", "-l", LABEL, "--json", "number,body"))
    if open_:
        n, bad = str(open_[0]["number"]), still_broken(open_[0]["body"], now)
        print(f"#{n} is open; {len(bad)} of its tests still fail")
        if len(bad) < DROP:
            rest = f" Still failing: {', '.join(bad)}." if bad else ""
            said = f"Back to normal at {a.sha[:10]} ([run]({url}/actions/runs/{a.run})).{rest}"
            gh("issue", "close", n, "-c", said)
        return 0
    prev = previous(a.run, gh)
    if prev is None:
        print("no earlier main run to compare with")
        return 0
    broken = newly_failing(prev[1], now)
    print(f"{len(broken)} newly failing since run {prev[0]['databaseId']}: {' '.join(broken)}")
    if len(broken) >= DROP:
        title, body = issue(broken, len(results(now)), prev[0], a.run, a.sha, url)
        print(f"::warning title={title}::{' '.join(broken)}")
        gh("label", "create", LABEL, "--force", "-d", "The informational simulator lane")
        print(gh("issue", "create", "-l", LABEL, "-t", title, "-b", body).strip())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
