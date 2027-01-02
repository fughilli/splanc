#!/usr/bin/env python3
"""What to compare a merge train with when selecting its HITL tests (hitl.yaml, "Changed files").

A train is built on the train ahead of it. Compared with main, its diff takes in the trains ahead
too, so a workflow-only PR ran the whole pool because of its neighbours (2026-12-19: #1009, #1103
and #1542 were rejected for tests they cannot affect). The merge runner names the commit to
compare with in the train PR's body, `Base-commit: <sha>`: the tip of the nearest train ahead that
runs HITL, or the last main commit such a train landed.

Prints that commit, or nothing: then the caller compares with main, as for any other PR, which can
only select more. Nothing is printed unless this is a mergetrain/* head and the commit is a real
ancestor of it that leaves the train something to test. The reason goes to stderr.

Why selecting less is still sound, and what train_gate.py checks, is in README.md ("Merge trains").
stdlib only.
"""
from __future__ import annotations

import os
import re
import subprocess
import sys

DEPTH = 300  # commits of history to fetch: the chain ahead plus a few days of main
BASE = re.compile(r"^Base-commit: ([0-9a-f]{40})[ \t\r]*$", re.M)


def named_base(body: str | None) -> str | None:
    """The one commit the body names; None if it names none, or several."""
    found = set(BASE.findall(body or ""))
    return found.pop() if len(found) == 1 else None


def choose(head_ref: str, body: str | None, tip: str, is_ancestor) -> tuple[str | None, str]:
    """(commit to compare with or None for main, why)."""
    if not head_ref.startswith("mergetrain/"):
        return None, "not a merge train"
    base = named_base(body)
    if not base:
        return None, "the train names no single base commit"
    if base == tip:
        return None, "the named base is the train itself"
    try:
        ok = is_ancestor(base, tip)
    except Exception as e:  # noqa: BLE001 - any doubt compares with main
        return None, f"could not check the named base ({e})"
    if not ok:
        return None, f"{base[:10]} is not an ancestor of the train"
    return base, "the train ahead, or the last main commit HITL covered"


def _git(*args: str, ok=(0,)) -> subprocess.CompletedProcess:
    r = subprocess.run(["git", *args], capture_output=True, text=True, timeout=300)
    if r.returncode not in ok:
        raise RuntimeError(f"git {args[0]}: {r.stderr.strip()[:200]}")
    return r


def fetch(ref: str, *shallow: str) -> None:
    """Fetch ref with DEPTH commits of history. A depth cuts the history of the whole repo off, for
    every worktree of it, so only CI's own shallow checkout gets one. A developer's clone can count
    as shallow too, through a single branch fetched that way: there the fetch is a plain one."""
    ci = os.environ.get("GITHUB_ACTIONS") == "true"
    if ci and _git("rev-parse", "--is-shallow-repository").stdout.strip() == "true":
        shallow = (f"--depth={DEPTH}", *shallow)
    else:
        shallow = ()
    _git("fetch", "-q", "--no-tags", *shallow, "origin", ref)


def fetched_is_ancestor(base: str, tip: str) -> bool:
    fetch(tip)
    if _git("cat-file", "-e", f"{base}^{{commit}}", ok=(0, 1, 128)).returncode:
        return False
    return _git("merge-base", "--is-ancestor", base, tip, ok=(0, 1)).returncode == 0


def main() -> int:
    base, why = choose(
        os.environ.get("HEAD_REF", ""),
        os.environ.get("PR_BODY"),
        os.environ.get("HEAD_SHA", ""),
        fetched_is_ancestor,
    )
    print(f"selection base: {base or 'main'} ({why})", file=sys.stderr)
    if base:
        print(base)
    return 0


if __name__ == "__main__":
    sys.exit(main())
