#!/usr/bin/env python3
"""Start the deploy of splanc.io for a release, and wait until the site serves it.

splanc.io serves the app of the newest app-v* release at /app and the agent bundle of
the newest firmware-v* or agent-v* release at /agent. It changes only when the workflow
"Deploy GitHub Pages" (pages.yml) of its own repository runs. That workflow's schedule is
best effort: GitHub has started it hours late (#2724). So a release starts it:

  app-v*                 release.yaml, job `splanc_io`
  firmware-v*, agent-v*  site-deploy.yaml, when the release is opened to everyone

Usage: site_deploy.py TAG [--wait SECONDS]
       site_deploy.py --newest [--if-needed]   the newest open firmware or agent release

Exits 0 once the site serves TAG or something newer. Everything else is an error: no
token, a refused request, or a site that still serves the old version at the end.

TOKEN: SPLANC_IO_DISPATCH_TOKEN, a fine-grained token on the site's repository with
Actions: read and write. `--newest` reads this repository's releases with GH_TOKEN, if set.
Stdlib only.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

WORKFLOW = "https://api.github.com/repos/Studio-Fug/splanc.io/actions/workflows/pages.yml"
RUNS_PAGE = "https://github.com/Studio-Fug/splanc.io/actions/workflows/pages.yml"
SITE = "https://splanc.io"
RELEASES = "https://api.github.com/repos/fughilli/splanc/releases?per_page=100"
TAG_RE = re.compile(r"(app|firmware|agent)-v(\d+)\.(\d+)\.(\d+)")
POLL_S = 15
# A deploy takes about 2 minutes. One that began before the release was open missed it,
# so a site that still serves the old version after this long gets a second start.
AGAIN_S = 360


class Failed(Exception):
    """The deploy didn't start, or the site doesn't serve the release."""


def parse(tag: str) -> tuple[str, tuple[int, int, int]]:
    """("app" or "agent", version): the part of the site the release changes."""
    m = TAG_RE.fullmatch(tag)
    if not m:
        raise Failed(f"{tag!r} is not an app-v, firmware-v or agent-v release")
    part = "app" if m[1] == "app" else "agent"
    return part, (int(m[2]), int(m[3]), int(m[4]))


def served_tag(part: str, doc: object) -> str:
    """The release tag in the file that says what the site serves; "" if it names none."""
    if not isinstance(doc, dict):
        return ""
    source = doc if part == "app" else doc.get("source")
    tag = source.get("tag" if part == "app" else "release") if isinstance(source, dict) else None
    return tag if isinstance(tag, str) else ""


def http(method: str, url: str, token: str | None = None, body: object = None) -> tuple[int, bytes]:
    headers = {"User-Agent": "splanc-site-deploy"}
    if token:
        headers |= {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"}
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            return res.status, res.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def serves(part: str, want: tuple[int, int, int], request=http, now=time.time) -> tuple[bool, str]:
    """Whether the site serves `want` or newer, and the tag it names."""
    path = "app/deployment.json" if part == "app" else "agent/latest.json"
    try:
        status, body = request("GET", f"{SITE}/{path}?t={int(now())}")
        tag = served_tag(part, json.loads(body)) if status == 200 else ""
    except (OSError, ValueError):
        return False, ""
    return bool(TAG_RE.fullmatch(tag)) and parse(tag)[1] >= want, tag


def newest(token: str | None, request=http) -> str:
    """The release whose agent bundle the site picks: the highest version that is open."""
    status, body = request("GET", RELEASES, token)
    if status != 200:
        raise Failed(f"reading the releases failed (HTTP {status})")
    tags = [
        r["tag_name"]
        for r in json.loads(body)
        if re.fullmatch(r"(firmware|agent)-v[0-9.]+", r["tag_name"])
        and TAG_RE.fullmatch(r["tag_name"])
        and not r["draft"]
        and not r["prerelease"]
        and any(re.fullmatch(r"splanc-agent-.*\.tgz", a["name"]) for a in r["assets"])
    ]
    if not tags:
        raise Failed("no open release with an agent bundle found")
    return max(tags, key=lambda t: parse(t)[1])


def start(token: str, request=http) -> None:
    status, body = request("POST", f"{WORKFLOW}/dispatches", token, {"ref": "main"})
    if status != 204:
        raise Failed(
            f"starting the site's deploy failed (HTTP {status}): {body[:200].decode(errors='replace')}. "
            "Check SPLANC_IO_DISPATCH_TOKEN (Actions: read and write on the site's repository)."
        )


def deploy(tag, token, wait_s, request=http, clock=time.monotonic, sleep=time.sleep, say=print):
    part, want = parse(tag)
    if not token:
        raise Failed("SPLANC_IO_DISPATCH_TOKEN is not set, so the site's deploy can't be started")
    start(token, request)
    say(f"started the site's deploy for {tag}: {RUNS_PAGE}")
    began, again = clock(), False
    while True:
        ok, tag_now = serves(part, want, request)
        if ok:
            say(f"splanc.io/{part} serves {tag_now} after {clock() - began:.0f} s")
            return
        waited = clock() - began
        if waited >= wait_s:
            raise Failed(
                f"splanc.io/{part} still serves {tag_now or 'nothing readable'} after "
                f"{waited:.0f} s, not {tag}. See {RUNS_PAGE}, then run this job again."
            )
        if not again and waited >= AGAIN_S:
            start(token, request)
            say("still the old version: started the deploy once more")
            again = True
        sleep(POLL_S)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    ap.add_argument("tag", nargs="?")
    ap.add_argument("--newest", action="store_true", help="instead of TAG")
    ap.add_argument("--if-needed", action="store_true", help="do nothing if it is served already")
    ap.add_argument("--wait", type=float, default=900, help="seconds (default 900)")
    args = ap.parse_args(argv)
    if bool(args.tag) == args.newest:
        ap.error("give a tag or --newest")
    try:
        tag = args.tag or newest(os.environ.get("GH_TOKEN"))
        if args.if_needed and serves(*parse(tag))[0]:
            print(f"the site serves {tag} already")
            return 0
        deploy(tag, os.environ.get("TOKEN", ""), args.wait)
    except (Failed, OSError) as e:
        print(f"::error::{e}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
