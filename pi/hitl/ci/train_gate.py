#!/usr/bin/env python3
"""Does this push to main need the post-merge HITL suite? (hitl.yaml's train_gate job, D-932)

Skip it when a merge train already ran the suite on this exact tree: the commit's tree equals
the head tree of a `mergetrain/*` PR of this repo whose newest `hitl_tests` check passed. The
github-actions bot's data refreshes (pi/hitl/observability/*/data/) may land under a train while
it runs; no HITL test reads them, so a difference in those files alone is still the same tree.
The run's rig class is not decided here:
every run on main reserves as dev, because no merge waits for it (hitl.yaml's HITL_PRIORITY).
The run still turns main red if it fails.

A train selects its tests against the commit it was built on (train_base.py), so it only covers
its own changes. It vouches for the whole tree only if that commit is covered too: some train that
passed the suite was tested on the commit's tree, and so on for the commit *that* train was built
on, as far back as the list of trains goes. There the chain must have reached main. Commits are
matched by tree, never by sha: a train is built on the runner's own copies of the commits ahead of
it, which land on main as other (squash) commits.

A train can land the trains ahead of it on its own run (mergetrain.py): when the one ahead failed on
rig trouble only, and the later train's green run holds every test that both selected. The runner then
names them in the later train's body, `Covers: #N`, and `Extra-run: #M` if a second train PR on the
same tree ran the tests its own selection lacked. The covered trains need no passing run of their own
here; the later train and the extra run do.

Also skip when main has already moved past the commit and the newer push runs its own gate.

Otherwise the run goes ahead: no matching train, a failed, cancelled, running or missing check, or
any API or git error. Only `run=false` skips (hitl_tests' `if`), so a crash runs it too. It tests
what no train tested: `base` names the newest commit of main that the trains do cover, and the run
selects its tests against it, as a PR does against main. After a `nohitl` train that is often no
test at all. No such commit, or any error on the way to it: no `base`, and every test runs.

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
MAX_CHAIN = 20  # trains to follow back; each landed right before the next
MAIN_COMMITS = 200  # how far back a train's base may have landed
MAX_BACK = 40  # commits of main to look back for one the trains cover
BOT_DATA = re.compile(r"^pi/hitl/observability/[^/]+/data/")  # = mergetrain.py's BENIGN_PATH
COVERS = re.compile(r"^Covers: (#\d+(?:, #\d+)*)[ \t\r]*$", re.M)
EXTRA_RUN = re.compile(r"^Extra-run: #(\d+)[ \t\r]*$", re.M)
SKIP_CI = re.compile(r"\[(skip ci|ci skip|no ci|skip actions|actions skip)\]", re.I)


def covered(body: str | None) -> frozenset[int]:
    """The trains this one landed on its own run."""
    found = COVERS.findall(body or "")
    return frozenset(int(n) for x in found for n in re.findall(r"\d+", x))


def extra_run(body: str | None) -> int | None:
    found = EXTRA_RUN.findall(body or "")
    return int(found[0]) if found else None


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
                    "over": covered(p.get("body")),
                    "extra": extra_run(p.get("body")),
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
        self._passed: dict[int, bool] = {}

    def passed(self, t: dict) -> bool:
        if t["number"] not in self._passed:
            got = self.api(
                f"repos/{self.repo}/commits/{t['sha']}/check-runs"
                "?check_name=hitl_tests&filter=all&per_page=100"
            )
            self._passed[t["number"]] = hitl_passed(got["check_runs"])
        return self._passed[t["number"]]

    def on_tree(self, commit: str) -> list[tuple[dict, int]]:
        """The trains tested on commit's tree, each with how many bot data files differ."""
        out = []
        for t in self.trains:
            try:
                self.git.fetch(t)
                changed = self.git.changed(t["sha"], commit)
            except Exception as e:  # noqa: BLE001 - any doubt runs the suite
                self.note(f"could not check #{t['number']} ({t['ref']}) ({e})")
                continue
            if same_tree(changed):
                out.append((t, len(changed)))
        return out

    def note(self, text: str) -> None:
        if text not in self.notes:
            self.notes.append(text)

    def vouching(self, commit: str) -> tuple[dict, int] | None:
        """(train, bot data files apart) that covers everything up to commit's tree, or None."""
        for t, data in self.on_tree(commit):
            if self.covers(t):
                return t, data
        return None

    def extra_passed(self, t: dict) -> bool:
        """The extra run t names, if any, passed on t's tree."""
        if t["extra"] is None:
            return True
        x = next((x for x in self.trains if x["number"] == t["extra"]), None)
        if x is None or not self.passed(x):
            return False
        self.git.fetch(x)
        self.git.fetch(t)
        return same_tree(self.git.changed(x["sha"], t["sha"]))

    def tested_base(self) -> str | None:
        """The newest commit of main before this one that a train covers, or None."""
        try:
            return next((c for c in self.git.before(self.sha, MAX_BACK) if self.vouching(c)), None)
        except Exception as e:  # noqa: BLE001 - no base: every test runs
            self.note(f"could not look back on main ({e})")
            return None

    def covers(self, t: dict, depth: int = 0, over: frozenset[int] = frozenset()) -> bool:
        """t passed, and so did what it was built on. `over`: trains a later one landed on its
        own run, so theirs doesn't count."""
        name = f"#{t['number']} ({t['ref']})"
        try:
            if t["number"] not in over and not self.passed(t):
                self.note(f"{name} has no passing hitl_tests")
                return False
            if t["over"] and t["number"] not in over:
                if not self.extra_passed(t):
                    self.note(f"{name} names #{t['extra']}, which did not pass on its tree")
                    return False
                over |= t["over"]
            base = t["base"]
            if base is None:
                return True  # it was compared with main, so with everything ahead of it
            if base == t["sha"]:
                self.note(f"{name} names itself as its base")
                return False
            before = [x for x, _ in self.on_tree(base) if x is not t]
            if before and depth < MAX_CHAIN:
                if any(self.covers(x, depth + 1, over) for x in before):
                    return True
            elif (before or depth) and self.git.landed(base):
                return True  # the end of the list, on main: older pushes had their own gate
            self.note(f"{name} was built on {base[:10]}, which no train covers")
        except Exception as e:  # noqa: BLE001 - any doubt runs the suite
            self.note(f"could not check {name} ({e})")
        return False


def decide(sha: str, repo: str, api, git) -> tuple[bool, str, str | None]:
    """(run the suite?, why, the commit to select its tests against or None). api(path) -> parsed JSON; git: see Git.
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
        return False, why, None
    try:
        head = api(f"repos/{repo}/commits/main")
        if head["sha"] != sha:
            status = api(f"repos/{repo}/compare/{sha}...{head['sha']}")["status"]
            if superseded(sha, head, status):
                why = f"Skipped: main moved on to {head['sha']}; that push's run decides."
                return False, why, None
    except Exception as e:  # noqa: BLE001
        notes.append(f"could not read main ({e})")
    seen = len(known.notes)
    base = known.tested_base()
    notes += known.notes[seen:]
    why = "; ".join(notes) or f"no merge train tested it ({len(trains)} compared)"
    what = f"the tests that anything since {base} can affect" if base else "every test"
    return True, f"Running {what} on {sha}: {why}.", base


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
        self.sha = sha
        self.fetched: set[int] = set()
        self._changed: dict[tuple[str, str], list[str]] = {}
        fetch(sha, "--filter=blob:none")

    def fetch(self, pr: dict) -> None:
        if pr["number"] not in self.fetched:
            fetch(f"refs/pull/{pr['number']}/head", "--filter=blob:none")
            got = _run("git", "rev-parse", "FETCH_HEAD").strip()
            if got != pr["sha"]:
                raise RuntimeError(f"fetched {got[:10]}, expected {pr['sha'][:10]}")
            self.fetched.add(pr["number"])

    def changed(self, a: str, b: str) -> list[str]:
        if (a, b) not in self._changed:
            out = _run("git", "diff", "--no-renames", "--name-only", a, b)
            self._changed[a, b] = out.splitlines()
        return self._changed[a, b]

    def before(self, commit: str, n: int) -> list[str]:
        """The n commits of main before this one, newest first."""
        return _run("git", "log", "--first-parent", f"-n{n + 1}", "--format=%H", commit).split()[1:]

    def landed(self, commit: str) -> bool:
        """Main had this tree at some point in its last MAIN_COMMITS commits."""
        log = ("log", "--first-parent", f"-n{MAIN_COMMITS}", "--format=%H")
        return any(same_tree(self.changed(commit, c)) for c in _run("git", *log, self.sha).split())


def main() -> int:
    sha, repo = os.environ["SHA"], os.environ["REPO"]
    try:
        run, why, base = decide(sha, repo, gh_api, Git(sha))
    except Exception as e:  # noqa: BLE001 - any doubt runs the suite
        run, why, base = True, f"Running every test on {sha}: the gate failed ({e}).", None
    print(why)
    with open(os.environ["GITHUB_OUTPUT"], "a") as f:
        f.write(f"run={'true' if run else 'false'}\nbase={base or ''}\n")
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
        f.write(f"### Merge-train gate\n{why}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
