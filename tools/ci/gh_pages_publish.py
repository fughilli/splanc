#!/usr/bin/env python3
"""Publish what has collected on gh-pages-next, one GitHub Pages build at a time.

    gh_pages_publish.py

GitHub starts a Pages build for every push to gh-pages and cancels the one before it. A build
takes 10 to 12 minutes and CI pushed every one or two, so hardly any build finished (#2066:
469 of 500 cancelled). Everything that changes the site (PR previews, the traceability report,
the main site, the upkeep sweep) therefore pushes to gh-pages-next and starts this publisher:

- wait until no Pages build is running;
- move gh-pages to the tip of gh-pages-next, never forced, so one build carries everything
  collected so far;
- wait for that build and fail if it fails.

gh-pages-publish.yaml runs one publisher at a time and keeps one waiting, which picks up what
came in meanwhile. Nothing is skipped: a change is on gh-pages-next before its publisher starts.

A workflow run from before this change still pushes to gh-pages itself. Such commits are merged
into gh-pages-next first, directory by directory. All of it goes through the API, without a clone
of several GB. Needs GH_TOKEN and GITHUB_REPOSITORY. Stdlib only.
"""

from __future__ import annotations

import sys
import time

from gh_pages_upkeep import LIVE, NEXT, UMBRELLA, Api, ApiError, entry, github

POLL = 15.0
# A running build is waited for this long (it takes 10 to 12 min), and a new one must show up
# this soon after the push.
BUILD_LIMIT = 30 * 60.0
START_LIMIT = 3 * 60.0


class PublishError(RuntimeError):
    pass


def _builds(api: Api, query: str = "") -> list[dict]:
    path = f"/actions/runs?branch={LIVE}&per_page=20{query}"
    return api("GET", path)["workflow_runs"]


def _wait(what: str, limit: float, done, sleep) -> object:
    """Poll `done` until it returns something other than None."""
    waited = 0.0
    while (r := done()) is None:
        if waited >= limit:
            raise PublishError(f"{what}: gave up after {limit / 60:.0f} min")
        sleep(POLL)
        waited += POLL
    return r


def _entries(api: Api, sha: str) -> dict[str, dict]:
    t = api("GET", f"/git/trees/{sha}")
    if t.get("truncated"):
        raise PublishError(f"tree {sha} is too large to list")
    return {e["path"]: entry(e) for e in t["tree"]}


def _merge_dir(api: Api, base: str | None, ours: str, theirs: str, deep: bool) -> str:
    """The tree of `ours` with what `theirs` changed since `base`. Entry by entry; where both
    changed the same one, ours stays. pr-preview/ is merged one level deeper."""
    b = _entries(api, base) if base else {}
    o, t = _entries(api, ours), _entries(api, theirs)
    out = dict(o)
    for name in b.keys() | t.keys():
        if t.get(name) == b.get(name) or t.get(name) == o.get(name):
            continue  # they didn't change it, or both have the same
        if deep and name == UMBRELLA and name in o and name in t:
            below = b[name]["sha"] if name in b else None
            out[name] = {
                **o[name],
                "sha": _merge_dir(api, below, o[name]["sha"], t[name]["sha"], False),
            }
        elif o.get(name) != b.get(name):
            continue
        elif name in t:
            out[name] = t[name]
        else:
            del out[name]
    return api("POST", "/git/trees", {"tree": list(out.values())})["sha"]


def _move(api: Api, branch: str, sha: str) -> bool:
    """Fast-forward `branch`; False when someone pushed to it in between."""
    try:
        api("PATCH", f"/git/refs/heads/{branch}", {"sha": sha, "force": False})
    except ApiError as e:
        if e.status in (409, 422):
            return False
        raise
    return True


def _tip(api: Api, branch: str) -> str:
    return api("GET", f"/git/ref/heads/{branch}")["object"]["sha"]


def _take_over(api: Api, live: str, nxt: str, base: str, log) -> None:
    """Merge commits pushed straight to gh-pages into gh-pages-next."""
    tree = _merge_dir(api, base, nxt, live, True)
    message = f"Merge pushes made directly to {LIVE}"
    body = {"message": message, "tree": tree, "parents": [nxt, live]}
    merged = _move(api, NEXT, api("POST", "/git/commits", body)["sha"])
    log(f"{message}: {live[:8]}" + ("" if merged else f" ({NEXT} moved, starting again)"))


def publish(api: Api, sleep=time.sleep, log=print, rounds: int = 10) -> str | None:
    """Publish the tip of gh-pages-next. Returns the published commit, None if nothing is new."""
    for _ in range(rounds):
        _wait(
            "the running Pages build",
            BUILD_LIMIT,
            lambda: None if any(r["status"] != "completed" for r in _builds(api)) else True,
            sleep,
        )
        live, tip = _tip(api, LIVE), _tip(api, NEXT)
        cmp = api("GET", f"/compare/{live}...{tip}")
        if cmp["status"] == "diverged":
            _take_over(api, live, tip, cmp["merge_base_commit"]["sha"], log)
            continue
        if cmp["status"] == "behind":  # only direct pushes: nothing collected, but keep up
            _move(api, NEXT, live)
        if cmp["status"] in ("identical", "behind"):
            done = _builds(api, f"&head_sha={live}")
            if not done or done[0]["conclusion"] == "success":
                log("nothing new to publish")
                return None
            # Its build was cancelled or failed, and no other push will start one.
            log(f"{live[:8]} has no finished build yet; building it")
            tip, before = live, done[0]["id"]
            api("POST", "/pages/builds")
        else:
            before = None
            if not _move(api, LIVE, tip):
                continue
            log(f"{LIVE} -> {tip[:8]}, {cmp['ahead_by']} commits in one build")

        def result():
            runs = _builds(api, f"&head_sha={tip}")
            if not runs or runs[0]["id"] == before:
                return "none"
            return runs[0]["conclusion"] if runs[0]["status"] == "completed" else None

        started = lambda: None if result() == "none" else True  # noqa: E731
        try:
            _wait("the start of the Pages build", START_LIMIT, started, sleep)
        except PublishError:
            log("the push started no build; asking for one")
            api("POST", "/pages/builds")
            _wait("the start of the Pages build", START_LIMIT, started, sleep)
        got = _wait("the Pages build", BUILD_LIMIT, result, sleep)
        if got == "success":
            log(f"published {tip[:8]}")
            return tip
        if got != "cancelled":
            raise PublishError(f"the Pages build of {tip[:8]} ended with {got}")
        log(f"the build of {tip[:8]} was cancelled by a direct push to {LIVE}; again")
    raise PublishError(f"no build finished in {rounds} rounds: something else keeps pushing {LIVE}")


if __name__ == "__main__":
    try:
        publish(github)
    except PublishError as e:
        print(f"::error::{e}")
        sys.exit(1)
