#!/usr/bin/env python3
"""Does this push to main need the post-merge HITL suite? (hitl.yaml's train_gate job, D-932)

Skip it when a merge train already ran the suite on this exact tree: the commit's tree equals
the head tree of a `mergetrain/*` PR of this repo whose newest `hitl_tests` check passed. The
github-actions bot's data refreshes (pi/hitl/observability/*/data/) may land under a train while
it runs; no HITL test reads them, so a difference in those files alone is still the same tree.
A `nohitl` train ran no suite, so its merge runs it here.

Also skip when main has already moved past the commit and the newer push runs its own gate.

Everything else runs the suite: no matching train, a failed, cancelled, running or missing
check, or any API or git error. Only `run=false` skips (hitl_tests' `if`), so a crash runs it too.

Uses the workflow's own GITHUB_TOKEN through `gh`, and git in the checkout. stdlib only.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys

MAX_TRAINS = 20  # newest train PRs to compare; the one that just merged is at the top
BOT_DATA = re.compile(r"^pi/hitl/observability/[^/]+/data/")  # = mergetrain.py's BENIGN_PATH
SKIP_CI = re.compile(r"\[(skip ci|ci skip|no ci|skip actions|actions skip)\]", re.I)


def train_prs(pulls: list[dict], repo: str) -> list[dict]:
    """This repo's own train PRs, newest first as listed. A fork can name its branch anything."""
    out = []
    for p in pulls:
        head = p.get("head") or {}
        if (head.get("repo") or {}).get("full_name") == repo and head.get("ref", "").startswith(
            "mergetrain/"
        ):
            out.append({"number": p["number"], "sha": head["sha"], "ref": head["ref"]})
    return out[:MAX_TRAINS]


def hitl_passed(check_runs: list[dict]) -> bool:
    """The newest hitl_tests run that wasn't skipped completed with success."""
    real = [
        c
        for c in check_runs
        if c.get("name") == "hitl_tests" and c.get("conclusion") not in ("skipped", "neutral")
    ]
    if not real:
        return False
    newest = max(real, key=lambda c: c["id"])
    return newest.get("status") == "completed" and newest.get("conclusion") == "success"


def same_tree(changed: list[str]) -> bool:
    return all(BOT_DATA.match(f) for f in changed)


def superseded(sha: str, head: dict, compare_status: str) -> bool:
    """main moved past sha to a commit whose push starts this workflow ([skip ci] ones don't)."""
    return (
        head["sha"] != sha
        and compare_status == "ahead"
        and not SKIP_CI.search(head["commit"]["message"])
    )


def decide(sha: str, repo: str, api, changed_files) -> tuple[bool, str]:
    """(run the suite?, why). api(path) -> parsed JSON; changed_files(pr) -> the paths that
    differ between the train's head and sha. Either may raise: that counts against skipping."""
    notes = []
    try:
        trains = train_prs(
            api(f"repos/{repo}/pulls?state=all&sort=updated&direction=desc&per_page=100"), repo
        )
    except Exception as e:  # noqa: BLE001 - any doubt runs the suite
        trains = []
        notes.append(f"could not list the train PRs ({e})")
    for t in trains:
        name = f"#{t['number']} ({t['ref']})"
        try:
            changed = changed_files(t)
            if not same_tree(changed):
                continue
            checks = api(
                f"repos/{repo}/commits/{t['sha']}/check-runs"
                "?check_name=hitl_tests&filter=all&per_page=100"
            )["check_runs"]
        except Exception as e:  # noqa: BLE001
            notes.append(f"could not check {name} ({e})")
            continue
        if hitl_passed(checks):
            data = f", apart from {len(changed)} bot data file(s)" if changed else ""
            return False, f"Skipped: merge train {name} passed the HITL suite on this tree{data}."
        notes.append(f"{name} has this tree but no passing hitl_tests")
    try:
        head = api(f"repos/{repo}/commits/main")
        if head["sha"] != sha:
            status = api(f"repos/{repo}/compare/{sha}...{head['sha']}")["status"]
            if superseded(sha, head, status):
                return False, f"Skipped: main moved on to {head['sha']}; that push's run decides."
    except Exception as e:  # noqa: BLE001
        notes.append(f"could not read main ({e})")
    why = "; ".join(notes) or f"no merge train tested it ({len(trains)} compared)"
    return True, f"Running the suite on {sha}: {why}."


def _run(*cmd: str) -> str:
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if r.returncode:
        raise RuntimeError(f"{' '.join(cmd[:3])}: {r.stderr.strip()[:200]}")
    return r.stdout


def gh_api(path: str):
    return json.loads(_run("gh", "api", path))


def git_changed_files(sha: str):
    def changed(pr: dict) -> list[str]:
        _run(
            "git",
            "fetch",
            "-q",
            "--no-tags",
            "--depth=1",
            "origin",
            f"refs/pull/{pr['number']}/head",
        )
        got = _run("git", "rev-parse", "FETCH_HEAD").strip()
        if got != pr["sha"]:
            raise RuntimeError(f"fetched {got[:10]}, expected {pr['sha'][:10]}")
        return _run("git", "diff", "--no-renames", "--name-only", got, sha).splitlines()

    return changed


def main() -> int:
    sha, repo = os.environ["SHA"], os.environ["REPO"]
    run, why = decide(sha, repo, gh_api, git_changed_files(sha))
    print(why)
    with open(os.environ["GITHUB_OUTPUT"], "a") as f:
        f.write(f"run={'true' if run else 'false'}\n")
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
        f.write(f"### Merge-train gate\n{why}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
