#!/usr/bin/env python3
"""File a HITL run's flakes as GitHub issues (D-647): one issue per flaky test,
re-used on repeats. The policy is flake_issues_core (pure, unit-tested); this is the
GitHub API side.

    file_flakes.py --flakes hitl-flakes.json [--dry-run]

Reads GITHUB_TOKEN (issues: write), GITHUB_REPOSITORY, GITHUB_SERVER_URL,
GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_SHA and
HITL_SERIAL_LOGS_URL (the hitl-serial-logs artifact's URL, optional). Stdlib only.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

import flake_issues_core as fic

API = os.environ.get("GITHUB_API_URL", "https://api.github.com")


class GitHub:
    def __init__(self, repo: str, token: str):
        self.repo, self.token = repo, token

    def call(self, method: str, path: str, data=None):
        req = urllib.request.Request(
            f"{API}/repos/{self.repo}{path}",
            method=method,
            data=json.dumps(data).encode() if data is not None else None,
            headers={
                "Authorization": f"Bearer {self.token}",
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": "hitl-file-flakes",
            },
        )
        with urllib.request.urlopen(req, timeout=30) as r:
            body = r.read()
        return json.loads(body) if body else None

    def label_issues(self, label: str) -> list[dict]:
        out, page = [], 1
        while True:
            q = urllib.parse.urlencode(
                {"labels": label, "state": "all", "per_page": 100, "page": page}
            )
            batch = self.call("GET", f"/issues?{q}") or []
            out += batch
            if len(batch) < 100:
                return out
            page += 1

    def ensure_label(self) -> None:
        try:
            self.call("GET", f"/labels/{urllib.parse.quote(fic.LABEL)}")
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
            try:
                self.call(
                    "POST",
                    "/labels",
                    {
                        "name": fic.LABEL,
                        "color": fic.LABEL_COLOR,
                        "description": fic.LABEL_DESCRIPTION,
                    },
                )
            except urllib.error.HTTPError as e2:
                if e2.code != 422:  # created concurrently
                    raise


def context_from_env(env=os.environ) -> fic.RunContext:
    server = env.get("GITHUB_SERVER_URL", "https://github.com")
    run = f"{server}/{env.get('GITHUB_REPOSITORY', '')}/actions/runs/{env.get('GITHUB_RUN_ID', '')}"
    if env.get("GITHUB_RUN_ATTEMPT", "1") != "1":
        run += f"/attempts/{env['GITHUB_RUN_ATTEMPT']}"
    return fic.RunContext(
        run_url=run,
        event=env.get("GITHUB_EVENT_NAME", ""),
        ref=env.get("GITHUB_REF", ""),
        sha=env.get("GITHUB_SHA", ""),
        serial_logs_url=env.get("HITL_SERIAL_LOGS_URL", ""),
    )


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--flakes", required=True, help="hitl-flakes.json from hitl_verdict.py")
    p.add_argument("--dry-run", action="store_true", help="print the plan, file nothing")
    a = p.parse_args(argv)

    ctx = context_from_env()
    ok, why = fic.should_file(ctx.event, ctx.ref)
    try:
        with open(a.flakes) as f:
            records = json.load(f)
    except FileNotFoundError:
        print(f"no {a.flakes}: the run produced no verdict, nothing to file")
        return 0
    if not records:
        print("no flakes in this run")
        return 0
    print(f"{len(records)} flake(s): " + ", ".join(r["test"] for r in records))
    if not ok and not a.dry_run:
        print(f"not filing: {why}")
        return 0
    print(f"filing: {why}" if ok else f"(dry run; a real run would not file: {why})")

    gh = GitHub(os.environ.get("GITHUB_REPOSITORY", ""), os.environ.get("GITHUB_TOKEN", ""))
    issues = gh.label_issues(fic.LABEL) if os.environ.get("GITHUB_TOKEN") else []
    actions = fic.plan(records, issues, ctx)
    if a.dry_run:
        for act in actions:
            print(f"--- {act.kind} {act.issue or act.title}\n{act.body}")
        return 0
    gh.ensure_label()
    for act in actions:
        if act.kind == "comment":
            gh.call("POST", f"/issues/{act.issue}/comments", {"body": act.body})
            print(f"{act.test}: commented on #{act.issue}")
        else:
            new = gh.call(
                "POST", "/issues", {"title": act.title, "body": act.body, "labels": [fic.LABEL]}
            )
            print(f"{act.test}: opened #{new['number']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
