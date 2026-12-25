#!/usr/bin/env python3
"""Does this push to main need the post-merge HITL suite? (hitl.yaml's train_gate job, D-932)

Skip it when a merge train already ran the suite on this exact tree: the commit's tree equals
the head tree of a `mergetrain/*` PR of this repo whose newest `hitl_tests` check passed. The
github-actions bot's data refreshes (pi/hitl/observability/*/data/) may land under a train while
it runs; no HITL test reads them, so a difference in those files alone is still the same tree.
A `nohitl` train ran no suite, so its merge runs it here, but in the rigs' pr-ci class
(`class=pr-ci`): nothing waits for that run, and in the top class it slowed the trains that do gate
merges. Any other run, and any doubt, keeps the top class. The run still turns main red if it fails.

A train selects its tests against the commit it was built on (train_base.py), so it only covers
its own changes. It vouches for the whole tree only if that commit is covered too: the commit's
tree must be one a train that passed the suite was tested on, and unless that commit has landed on
main, the same must hold for the commit *that* train was built on, and so on.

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

from train_base import fetch, named_base

MAX_TRAINS = 30  # newest train PRs to compare; the one that just merged is at the top
TOP_CLASS = "merge-queue"
MAX_CHAIN = 10  # trains built on trains; the runner never has more than 5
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
            out.append(
                {
                    "number": p["number"],
                    "sha": head["sha"],
                    "ref": head["ref"],
                    "base": named_base(p.get("body")),
                    "nohitl": "hitl" not in {x["name"] for x in p.get("labels") or []},
                }
            )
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


class Trains:
    """The train PRs, and which trees they can vouch for."""

    def __init__(self, repo: str, sha: str, trains: list[dict], api, git):
        self.repo, self.sha, self.trains, self.api, self.git = repo, sha, trains, api, git
        self.notes: list[str] = []
        self.same: list[dict] = []  # trains whose tree is main's
        self.unsure = False  # a train could not be checked
        self._passed: dict[int, bool] = {}

    def passed(self, t: dict) -> bool:
        if t["number"] not in self._passed:
            got = self.api(
                f"repos/{self.repo}/commits/{t['sha']}/check-runs"
                "?check_name=hitl_tests&filter=all&per_page=100"
            )
            self._passed[t["number"]] = hitl_passed(got["check_runs"])
        return self._passed[t["number"]]

    def vouching(self, commit: str, depth: int = 0) -> tuple[dict, int] | None:
        """(train, bot data files apart) that covers everything up to commit's tree, or None."""
        for t in self.trains:
            name = f"#{t['number']} ({t['ref']})"
            try:
                self.git.fetch(t)
                changed = self.git.changed(t["sha"], commit)
                if not same_tree(changed):
                    continue
                if depth == 0:
                    self.same.append(t)
                if not self.passed(t):
                    self.notes.append(
                        f"{name} has the tree of {commit[:10]} but no passing hitl_tests"
                    )
                    continue
                if self.base_covered(t, depth):
                    return t, len(changed)
                self.notes.append(f"{name} was built on {t['base'][:10]}, which no train covers")
            except Exception as e:  # noqa: BLE001 - any doubt runs the suite
                self.unsure = True
                self.notes.append(f"could not check {name} ({e})")
        return None

    def rig_class(self) -> str:
        """The class for main's own run: pr-ci if only nohitl trains tested this tree."""
        spare = self.same and not self.unsure and all(t["nohitl"] for t in self.same)
        return "pr-ci" if spare else TOP_CLASS

    def base_covered(self, t: dict, depth: int) -> bool:
        base = t["base"]
        if base is None:
            return True  # it was compared with main, so with everything ahead of it
        if depth >= MAX_CHAIN or base == t["sha"]:
            return False
        if self.git.is_ancestor(base, self.sha):  # landed: its own push had its own gate
            return any(
                same_tree(self.git.changed(x["sha"], base)) and self.passed(x)
                for x in self.trains
                if x is not t and self.git.fetch(x)
            )
        return self.vouching(base, depth + 1) is not None


def decide(sha: str, repo: str, api, git) -> tuple[bool, str, str]:
    """(run the suite?, why, the rigs' class for that run). api(path) -> parsed JSON; git: see Git.
    Both may raise: that counts against skipping."""
    notes, trains = [], []
    try:
        trains = train_prs(
            api(f"repos/{repo}/pulls?state=all&sort=updated&direction=desc&per_page=100"), repo
        )
    except Exception as e:  # noqa: BLE001 - any doubt runs the suite
        notes.append(f"could not list the train PRs ({e})")
    known = Trains(repo, sha, trains, api, git)
    got = known.vouching(sha)
    notes += known.notes
    if got:
        t, data = got
        apart = f", apart from {data} bot data file(s)" if data else ""
        on = f", on top of {t['base'][:10]}, which is covered too" if t["base"] else ""
        name = f"#{t['number']} ({t['ref']})"
        why = f"Skipped: merge train {name} passed the HITL tests for this tree{apart}{on}."
        return False, why, TOP_CLASS
    try:
        head = api(f"repos/{repo}/commits/main")
        if head["sha"] != sha:
            status = api(f"repos/{repo}/compare/{sha}...{head['sha']}")["status"]
            if superseded(sha, head, status):
                why = f"Skipped: main moved on to {head['sha']}; that push's run decides."
                return False, why, TOP_CLASS
    except Exception as e:  # noqa: BLE001
        notes.append(f"could not read main ({e})")
    why = "; ".join(notes) or f"no merge train tested it ({len(trains)} compared)"
    cls = known.rig_class()
    return True, f"Running the suite on {sha} in the {cls} class: {why}.", cls


def _run(*cmd: str) -> str:
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if r.returncode:
        raise RuntimeError(f"{' '.join(cmd[:3])}: {r.stderr.strip()[:200]}")
    return r.stdout


def gh_api(path: str):
    return json.loads(_run("gh", "api", path))


class Git:
    """The checkout. Only commits and trees are fetched: names of changed files need no blobs."""

    def __init__(self, sha: str):
        self.fetched: set[int] = set()
        fetch(sha, "--filter=blob:none")

    def fetch(self, pr: dict) -> bool:
        if pr["number"] not in self.fetched:
            fetch(f"refs/pull/{pr['number']}/head", "--filter=blob:none")
            got = _run("git", "rev-parse", "FETCH_HEAD").strip()
            if got != pr["sha"]:
                raise RuntimeError(f"fetched {got[:10]}, expected {pr['sha'][:10]}")
            self.fetched.add(pr["number"])
        return True

    def changed(self, a: str, b: str) -> list[str]:
        return _run("git", "diff", "--no-renames", "--name-only", a, b).splitlines()

    def is_ancestor(self, a: str, b: str) -> bool:
        r = subprocess.run(
            ["git", "merge-base", "--is-ancestor", a, b], capture_output=True, text=True
        )
        if r.returncode not in (0, 1):
            raise RuntimeError(f"git merge-base: {r.stderr.strip()[:200]}")
        return r.returncode == 0


def main() -> int:
    sha, repo = os.environ["SHA"], os.environ["REPO"]
    try:
        run, why, cls = decide(sha, repo, gh_api, Git(sha))
    except Exception as e:  # noqa: BLE001 - any doubt runs the suite
        run, why, cls = True, f"Running the suite on {sha}: the gate failed ({e}).", TOP_CLASS
    print(why)
    with open(os.environ["GITHUB_OUTPUT"], "a") as f:
        f.write(f"run={'true' if run else 'false'}\nclass={cls}\n")
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
        f.write(f"### Merge-train gate\n{why}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
