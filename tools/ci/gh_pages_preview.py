#!/usr/bin/env python3
"""Put a PR's staging preview on the gh-pages-next branch or remove it, safely in parallel.

    gh_pages_preview.py deploy --pr N --site _site [--repo .]
    gh_pages_preview.py remove --pr N [--repo .]

gh_pages_publish.py publishes what collects there, one Pages build at a time.

Each PR's preview lives in pr-preview/pr-N/ and is the only thing a run touches. PR
previews deploy concurrently (each PR has its own concurrency group in test.yaml), so the
push must not lose anyone else's work:

- fetch the branch tip, put our directory in place on top of it (a sparse
  worktree: only pr-preview/pr-N/ is ever on disk), commit, push WITHOUT force;
- a rejected push means someone else pushed first: fetch the new tip, re-apply
  our directory on top of it (a re-apply, not a rebase: the change is "this
  directory is exactly these files", so it never conflicts) and push again,
  backing off exponentially with jitter;
- after a successful push, check (after 20 s, then 40 s more) that our directory
  is still what we pushed. The main-site, release and traceability deploys
  (JamesIves/github-pages-deploy-action, force-push by default) still share their
  own concurrency groups and no longer queue with previews; if one raced us
  and dropped our commit, the directory is re-applied.

Auth comes from the repository at --repo (actions/checkout's credentials), shared
by the temporary worktree. Stdlib only. Tested by gh_pages_preview_test.py
against a scratch bare repository.
"""

from __future__ import annotations

import argparse
import os
import random
import shutil
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable
from dataclasses import dataclass, field

MISSING = "missing"


class PublishError(RuntimeError):
    pass


@dataclass
class Options:
    remote: str = "origin"
    branch: str = "gh-pages-next"
    umbrella: str = "pr-preview"
    attempts: int = 8
    base_delay: float = 2.0
    max_delay: float = 30.0
    verify_delay: float = 20.0
    verify_rounds: int = 2
    message: str = ""
    sleep: Callable[[float], None] = time.sleep
    log: Callable[[str], None] = field(default=lambda s: print(s, flush=True))
    # Test seam: called just before each push (attempt number from 0).
    before_push: Callable[[int], None] | None = None


def _git(cwd: str, *args: str, check: bool = True) -> subprocess.CompletedProcess:
    r = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    if check and r.returncode != 0:
        raise PublishError(f"git {' '.join(args)} failed ({r.returncode}): {r.stderr.strip()}")
    return r


def backoff(attempt: int, opts: Options) -> float:
    """Delay before retry `attempt` (from 0): exponential, capped, plus jitter."""
    return min(opts.max_delay, opts.base_delay * (2**attempt)) + random.uniform(0, opts.base_delay)


class _Tree:
    """A detached, sparse worktree of the gh-pages-next tip holding only our directory."""

    def __init__(self, repo: str, path: str, opts: Options):
        self.repo, self.opts = repo, opts
        self.dir = tempfile.mkdtemp(prefix="gh-pages-preview-")
        self.path = path
        self.ref = f"refs/remotes/{opts.remote}/{opts.branch}"
        _git(repo, "worktree", "add", "--detach", "--no-checkout", self.dir)
        _git(self.dir, "sparse-checkout", "set", "--no-cone", f"/{path}/")

    def fetch(self) -> bool:
        """Fetch the branch tip; False if the branch doesn't exist yet."""
        r = _git(
            self.repo,
            "fetch",
            "--no-tags",
            "--depth=1",
            self.opts.remote,
            f"+refs/heads/{self.opts.branch}:{self.ref}",
            check=False,
        )
        if r.returncode == 0:
            return True
        if "couldn't find remote ref" in r.stderr:
            return False
        raise PublishError(f"fetch {self.opts.branch} failed: {r.stderr.strip()}")

    def reset_to_tip(self, exists: bool) -> None:
        if exists:
            _git(self.dir, "checkout", "-f", "--detach", self.ref)
        else:
            _git(
                self.dir,
                "checkout",
                "-f",
                "--orphan",
                f"preview-{os.getpid()}-{time.monotonic_ns()}",
            )
            # Empty index: `git rm --cached .` would skip paths outside the sparse set.
            _git(self.dir, "read-tree", "--empty")
        _git(self.dir, "clean", "-ffdxq")

    def tree_at(self, ref: str) -> str:
        """Tree id of our directory at `ref`, or MISSING."""
        r = _git(self.dir, "rev-parse", "--verify", "-q", f"{ref}:{self.path}", check=False)
        return r.stdout.strip() if r.returncode == 0 else MISSING

    def close(self) -> None:
        _git(self.repo, "worktree", "remove", "--force", self.dir, check=False)
        shutil.rmtree(self.dir, ignore_errors=True)


def _apply(t: _Tree, site: str | None) -> None:
    """Make our directory exactly `site` (None: remove it)."""
    _git(t.dir, "rm", "-r", "-q", "--ignore-unmatch", "--", t.path)
    target = os.path.join(t.dir, t.path)
    shutil.rmtree(target, ignore_errors=True)
    if site is not None:
        shutil.copytree(site, target, symlinks=False)
        _git(t.dir, "add", "-A", "--", t.path)


def publish(repo: str, pr: int, site: str | None, opts: Options | None = None) -> str:
    """Deploy `site` (or remove, site=None) as pr-preview/pr-N/. Returns the tree id
    of the directory as published (or MISSING after a removal)."""
    opts = opts or Options()
    if site is not None and not os.path.isdir(site):
        raise PublishError(f"no site directory at {site}")
    path = f"{opts.umbrella}/pr-{pr}"
    what = "Deploy" if site is not None else "Remove"
    message = opts.message or f"{what} preview for PR #{pr}"
    t = _Tree(repo, path, opts)
    try:
        verified = 0
        attempt = 0
        while True:
            exists = t.fetch()
            t.reset_to_tip(exists)
            _apply(t, site)
            if _git(t.dir, "diff", "--cached", "--quiet", check=False).returncode == 0:
                want = t.tree_at(t.ref) if exists else MISSING
                opts.log(f"{path}: already up to date on {opts.branch}")
            else:
                _git(
                    t.dir,
                    "-c",
                    "user.name=github-actions[bot]",
                    "-c",
                    "user.email=41898282+github-actions[bot]@users.noreply.github.com",
                    "commit",
                    "-q",
                    "-m",
                    message,
                )
                want = t.tree_at("HEAD")
                if opts.before_push:
                    opts.before_push(attempt)
                r = _git(t.dir, "push", opts.remote, f"HEAD:refs/heads/{opts.branch}", check=False)
                if r.returncode != 0:
                    if attempt + 1 >= opts.attempts:
                        raise PublishError(
                            f"push still rejected after {opts.attempts} attempts: {r.stderr.strip()}"
                        )
                    delay = backoff(attempt, opts)
                    opts.log(
                        f"{path}: push rejected (attempt {attempt + 1}), retrying in {delay:.1f}s"
                    )
                    attempt += 1
                    opts.sleep(delay)
                    continue
                opts.log(f"{path}: pushed {opts.branch} (attempt {attempt + 1})")
            if verified >= opts.verify_rounds:
                return want
            # A force-pushing deploy (main site, release) may have raced us: check
            # our directory survived, and re-apply it if not.
            verified += 1
            opts.sleep(opts.verify_delay * verified)  # 20 s, then 40 s more
            now = t.tree_at(t.ref) if t.fetch() else MISSING
            if now == want:
                return want
            opts.log(
                f"{path}: changed on {opts.branch} after our push (a force-push raced it); re-applying"
            )
            attempt = 0
    finally:
        t.close()


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("action", choices=["deploy", "remove"])
    ap.add_argument("--pr", type=int, required=True)
    ap.add_argument("--site", help="the built site (deploy)")
    ap.add_argument("--repo", default=".", help="a checkout with push access (default: .)")
    ap.add_argument("--branch", default="gh-pages-next")
    ap.add_argument("--umbrella", default="pr-preview")
    ap.add_argument("--remote", default="origin")
    a = ap.parse_args(argv)
    if a.action == "deploy" and not a.site:
        ap.error("deploy needs --site")
    opts = Options(remote=a.remote, branch=a.branch, umbrella=a.umbrella)
    publish(a.repo, a.pr, a.site if a.action == "deploy" else None, opts)
    return 0


if __name__ == "__main__":
    sys.exit(main())
