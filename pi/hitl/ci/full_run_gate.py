#!/usr/bin/env python3
"""Has another full HITL run already tested this commit? (hitl.yaml's full_run_gate job)

The scheduled full run on main books every board test again even if the run after a merge is
testing the same commit (2026-12-29: two full runs of 5e236772 side by side). This gate looks
for that other run before anything is booked, and names it in the `covered` output. The
scheduled run then leaves out the tests that run has selected (hitl_select.py --covered-by). What
only a scheduled run does stays in: the quarantined and [scheduled] tests, and the phone lanes.

Another run counts only if it is on main at exactly this commit and
- its selection shows it runs the whole pool, apart from the quarantined and [scheduled] tests;
- its hitl_tests job passed within the last WITHIN_H hours, or is still running.

A running one is waited for: the next merge often cancels it, and a cancelled or failed run has
tested nothing. If it is still running after WAIT_H, it counts. No boards are held meanwhile.

Any error, and any doubt, lets the full run go ahead. Uses the workflow's GITHUB_TOKEN through
`gh`. stdlib only.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import sys
import tempfile
import time

from train_gate import _run, gh_api

WITHIN_H = 6.0  # the schedule's interval (pi/hitl/nix/hitl-darwin.nix)
WAIT_H = 2.0
POLL_S = 120.0
ARTIFACT = "hitl-test-selection"
# Stages of the selection that leave out a test only a scheduled run may do.
SCHEDULED_RUN_ONLY = {"quarantine", "scheduled-only"}


def is_full(selection: dict) -> bool:
    """The run tests the whole pool, but for what only a scheduled run does."""
    pool = [t for t in selection["tests"].values() if t["lane"] == "pool"]
    left_out = [t for t in pool if not t["kept"]]
    return any(t["kept"] for t in pool) and all(
        any(w["stage"] in SCHEDULED_RUN_ONLY for w in t["why"]) for t in left_out
    )


def job_state(jobs: list[dict], now: dt.datetime) -> str:
    """'passed' (recently), 'running' or 'no' for a run's hitl_tests job."""
    job = next((j for j in jobs if j["name"] == "hitl_tests"), None)
    if job is None:
        return "no"
    if job["status"] != "completed":
        return "running"
    if job["conclusion"] != "success":
        return "no"
    done = dt.datetime.fromisoformat(job["completed_at"].replace("Z", "+00:00"))
    return "passed" if now - done <= dt.timedelta(hours=WITHIN_H) else "no"


def look(sha: str, repo: str, me: int, api, selection, now: dt.datetime) -> dict | None:
    """The run that covers this commit: a passed one, else a running one, else None."""
    runs = api(
        f"repos/{repo}/actions/workflows/hitl.yaml/runs?branch=main&head_sha={sha}&per_page=50"
    )["workflow_runs"]
    running = None
    for r in runs:
        if r["id"] == me or r["head_sha"] != sha or r["event"] not in ("push", "workflow_dispatch"):
            continue
        jobs = api(f"repos/{repo}/actions/runs/{r['id']}/jobs?per_page=50")["jobs"]
        state = job_state(jobs, now)
        if state == "no":
            continue
        sel = selection(r["id"])
        if sel is None or not is_full(sel):
            continue
        found = {"id": r["id"], "url": r["html_url"], "state": state}
        if state == "passed":
            return found
        running = running or found
    return running


def decide(sha: str, repo: str, me: int, api, selection, clock, sleep) -> tuple[int | None, str]:
    """(run that covers this commit or None, why)."""
    start, waited_for = clock(), None
    while True:
        try:
            got = look(sha, repo, me, api, selection, clock())
        except Exception as e:  # noqa: BLE001 - any doubt runs everything
            return None, f"Full run: could not check for another run of this commit ({e})."
        if got is None:
            if waited_for:
                return None, f"Full run: {waited_for} was testing this commit but did not pass."
            return None, "Full run: no other full run of this commit is running or passed lately."
        if got["state"] == "passed":
            return got["id"], f"Already tested: {got['url']} passed the full suite on this commit."
        if clock() - start >= dt.timedelta(hours=WAIT_H):
            return (
                got["id"],
                f"Already being tested: {got['url']} runs the full suite on this commit.",
            )
        if waited_for != got["url"]:
            waited_for = got["url"]
            print(f"{waited_for} is testing this commit: waiting for its result", flush=True)
        sleep(POLL_S)


def download_selection(run: int) -> dict | None:
    """The run's test selection, or None if it has none (yet)."""
    repo = os.environ["REPO"]
    listed = gh_api(f"repos/{repo}/actions/runs/{run}/artifacts?name={ARTIFACT}")["artifacts"]
    if not listed:
        return None
    with tempfile.TemporaryDirectory() as d:
        _run("gh", "run", "download", str(run), "-R", repo, "-n", ARTIFACT, "-D", d)
        with open(os.path.join(d, "hitl-selection.json")) as f:
            return json.load(f)


def main() -> int:
    covered, why = decide(
        os.environ["SHA"],
        os.environ["REPO"],
        int(os.environ["GITHUB_RUN_ID"]),
        gh_api,
        download_selection,
        lambda: dt.datetime.now(dt.timezone.utc),
        time.sleep,
    )
    if covered:
        why += " This run does only what that one leaves out."
    print(why)
    with open(os.environ["GITHUB_OUTPUT"], "a") as f:
        f.write(f"covered={covered or ''}\n")
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
        f.write(f"### Full-run gate\n{why}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
