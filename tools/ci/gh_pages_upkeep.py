#!/usr/bin/env python3
"""Keep the published site small enough to publish, and say so when publishing stops.

    gh_pages_upkeep.py sweep    remove the previews of every closed PR
    gh_pages_upkeep.py check    open an issue when nothing was published for hours

Why a sweep and not only "remove on close" (#2066: 610 of 716 previews belonged to closed
PRs, GitHub's Pages build ran out of disk, and the public docs stood still for 11 days):
a deploy that was still building when its PR closed publishes the preview again, and some
closed PRs (merge trains) never start a workflow run at all. The sweep compares the branch
with the PRs themselves, so it catches both.

Only directories named pr-preview/pr-N are ever removed, and only when GitHub says that PR
N is closed. It is one ordinary commit on the branch tip, made through the API (no clone of
several GB) and never forced: when someone pushed in between, it starts again.

Needs GH_TOKEN and GITHUB_REPOSITORY. Stdlib only.
"""

from __future__ import annotations

import datetime
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from collections.abc import Callable

# GitHub serves LIVE; changes collect on NEXT until gh_pages_publish.py publishes them.
LIVE = "gh-pages"
NEXT = "gh-pages-next"
UMBRELLA = "pr-preview"
ALERT_TITLE = "GitHub Pages: nothing published for hours"
ALERT_HOURS = 4.0

# (method, path under /repos/<repo>, body) -> parsed answer; raises on any HTTP error.
Api = Callable[..., object]


class ApiError(RuntimeError):
    def __init__(self, status: int, text: str):
        super().__init__(f"HTTP {status}: {text}")
        self.status = status


def github(method: str, path: str, body: dict | None = None):
    req = urllib.request.Request(
        f"https://api.github.com/repos/{os.environ['GITHUB_REPOSITORY']}{path}",
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={
            "Authorization": f"Bearer {os.environ['GH_TOKEN']}",
            "Accept": "application/vnd.github+json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise ApiError(e.code, e.read().decode(errors="replace")[:300]) from e


def open_prs(api: Api) -> set[int]:
    out: set[int] = set()
    page = 1
    while True:
        prs = api("GET", f"/pulls?state=open&per_page=100&page={page}")
        out |= {p["number"] for p in prs}
        if len(prs) < 100:
            return out
        page += 1


def sweep(api: Api, attempts: int = 8, sleep=time.sleep, log=print) -> list[int]:
    """Remove the previews of closed PRs. Returns their numbers."""
    for attempt in range(attempts):
        tip = api("GET", f"/git/ref/heads/{NEXT}")["object"]["sha"]
        root = api("GET", f"/git/trees/{tip}")["tree"]
        umbrella = next((e for e in root if e["path"] == UMBRELLA and e["type"] == "tree"), None)
        if umbrella is None:
            return []
        listing = api("GET", f"/git/trees/{umbrella['sha']}")
        if listing.get("truncated"):
            raise RuntimeError(f"{UMBRELLA}/ is too large to list; nothing removed")
        is_open = open_prs(api)
        gone = []
        for e in listing["tree"]:
            m = re.fullmatch(r"pr-(\d+)", e["path"])
            if not m or e["type"] != "tree" or int(m[1]) in is_open:
                continue
            # The list of open PRs is paged and can miss one that moved: ask about each.
            if api("GET", f"/pulls/{m[1]}")["state"] == "closed":
                gone.append(int(m[1]))
        if not gone:
            log("no preview of a closed PR")
            return []
        names = {f"pr-{n}" for n in gone}
        kept = [entry(e) for e in listing["tree"] if e["path"] not in names]
        tree = [entry(e) for e in root if e["path"] != UMBRELLA]
        if kept:
            sub = api("POST", "/git/trees", {"tree": kept})["sha"]
            tree.append({"path": UMBRELLA, "mode": "040000", "type": "tree", "sha": sub})
        commit = api(
            "POST",
            "/git/commits",
            {
                "message": "Remove previews of closed PRs: " + ", ".join(f"#{n}" for n in gone),
                "tree": api("POST", "/git/trees", {"tree": tree})["sha"],
                "parents": [tip],
            },
        )["sha"]
        try:
            api("PATCH", f"/git/refs/heads/{NEXT}", {"sha": commit, "force": False})
        except ApiError as e:
            if e.status not in (409, 422):  # not a fast-forward any more: someone pushed
                raise
            log(f"{NEXT} moved (attempt {attempt + 1}), starting again")
            sleep(min(30, 2 * 2**attempt))
            continue
        log(f"removed {len(gone)} previews: {sorted(gone)}")
        return gone
    raise RuntimeError(f"{NEXT} kept moving; gave up after {attempts} attempts")


def entry(e: dict) -> dict:
    return {k: e[k] for k in ("path", "mode", "type", "sha")}


def _time(s: str) -> datetime.datetime:
    return datetime.datetime.fromisoformat(s.replace("Z", "+00:00"))


def waiting_hours(api: Api, now: datetime.datetime) -> float:
    """How long the oldest unpublished commit has been waiting (0: all published)."""
    ok = api("GET", f"/actions/runs?branch={LIVE}&status=success&per_page=1")["workflow_runs"]
    live = ok[0]["head_sha"] if ok else None
    waiting = None
    for page in range(1, 11):  # a busy day has 100 commits in a few hours
        commits = api("GET", f"/commits?sha={NEXT}&per_page=100&page={page}")  # newest first
        for c in commits:
            if c["sha"] == live:
                break
            waiting = _time(c["commit"]["committer"]["date"])
        else:
            if len(commits) == 100:
                continue
        break
    return 0.0 if waiting is None else (now - waiting).total_seconds() / 3600


def check(api: Api, now: datetime.datetime, log=print) -> bool:
    """True when publishing works. Opens one issue when it doesn't, closes it when it does."""
    hours = waiting_hours(api, now)
    issues = api("GET", "/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100")
    alert = next((i for i in issues if i["title"] == ALERT_TITLE), None)
    if hours < ALERT_HOURS:
        log(f"publishing works (oldest unpublished commit: {hours:.1f} h)")
        if alert and hours == 0:
            api("POST", f"/issues/{alert['number']}/comments", {"body": "Published again."})
            api("PATCH", f"/issues/{alert['number']}", {"state": "closed"})
        return True
    log(f"::error::nothing published to GitHub Pages for {hours:.1f} h")
    if not alert:
        api(
            "POST",
            "/issues",
            {
                "title": ALERT_TITLE,
                "body": f"A commit on `{NEXT}` has been waiting for {hours:.0f} hours. The public "
                "docs, the traceability report and the PR previews are out of date.\n\n"
                f"See the [Pages builds](https://github.com/{os.environ.get('GITHUB_REPOSITORY', '')}"
                f"/actions?query=branch%3A{LIVE}): failed ones ran out of disk space in #2066; "
                "cancelled ones were overtaken by another push. Only `gh-pages-publish.yaml` should "
                f"push to `{LIVE}`.\n\n"
                "This issue closes by itself once everything is published.",
            },
        )
    return False


def main(argv: list[str]) -> int:
    if argv == ["sweep"]:
        sweep(github)
        return 0
    if argv == ["check"]:
        return 0 if check(github, datetime.datetime.now(datetime.timezone.utc)) else 1
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
