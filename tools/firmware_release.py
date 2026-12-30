#!/usr/bin/env python3
"""The firmware release as a draft: put files on it, fetch them for testing, check them.

  stage --tag firmware-vX.Y.Z --target <sha> FILE...   (Release workflow, job `firmware`)
  stage --tag firmware-vX.Y.Z --existing FILE...       (Release workflow, job `max`)
  fetch --tag firmware-vX.Y.Z --out DIR                (whoever tests the signed files)
  check --tag firmware-vX.Y.Z --sums DIR/SHA256SUMS    (before publishing)
  newest-published TAG...                              (Release workflow, job `agent`)

The workflow builds and signs the files and puts them on a DRAFT release, which only
people with write access see. The files are then tested on boards exactly as they lie
there, and a person publishes the draft (docs/firmware-release.md).

This tool never publishes: it has no code that turns a draft into a release, and
`stage` refuses a tag whose release is already published. It never replaces or deletes
a file either: a file of the same name must be byte-identical (then it is left alone),
else nothing at all is uploaded. A re-run of the workflow therefore can't change files
that have been tested.

Drafts are looked up in the list of releases: GitHub's lookup by tag doesn't return
them. Needs GH_TOKEN with write access (`fetch` and `check` only read, but GitHub shows
drafts to nobody else). Stdlib only.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Callable, Optional

TAG_RE = re.compile(r"firmware-v\d+\.\d+\.\d+")
SUMS = "SHA256SUMS"
# The `max` job starts after the `firmware` job made the draft; the list can lag a little.
LOOKUPS, LOOKUP_WAIT_S = 6, 10


class Refused(Exception):
    """Nothing was changed (or nothing more will be)."""


def sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while block := f.read(1 << 20):
            h.update(block)
    return h.hexdigest()


class GitHub:
    def __init__(self, repo: str, token: str, opener: Optional[Callable] = None) -> None:
        self.repo, self.token = repo, token
        self.open = opener or urllib.request.urlopen

    def request(
        self, method: str, url: str, data=None, accept="application/vnd.github+json", **hdr
    ):
        if not url.startswith("https://"):
            url = f"https://api.github.com/repos/{self.repo}{url}"
        req = urllib.request.Request(url, data=data, method=method)
        # Unredirected: an asset download is redirected to storage that must not get it.
        req.add_unredirected_header("Authorization", f"Bearer {self.token}")
        req.add_header("Accept", accept)
        req.add_header("User-Agent", "splanc-firmware-release")
        for k, v in hdr.items():
            req.add_header(k.replace("_", "-"), v)
        return self.open(req, timeout=600)

    def json(self, method: str, url: str, fields: Optional[dict] = None):
        data = None if fields is None else json.dumps(fields).encode()
        with self.request(method, url, data, Content_Type="application/json") as r:
            return json.loads(r.read())

    def releases(self) -> list[dict]:
        out: list[dict] = []
        page = 1
        while True:
            rows = self.json("GET", f"/releases?per_page=100&page={page}")
            out += rows
            if len(rows) < 100:
                return out
            page += 1

    def upload(self, release: dict, path: str) -> dict:
        url = release["upload_url"].split("{", 1)[0]
        name = urllib.parse.quote(os.path.basename(path))
        size = str(os.path.getsize(path))  # streamed: a MAX image is about 500 MB
        with open(path, "rb") as f:
            with self.request(
                "POST",
                f"{url}?name={name}",
                f,
                Content_Type="application/octet-stream",
                Content_Length=size,
            ) as r:
                return json.loads(r.read())

    def download(self, asset: dict, path: str) -> None:
        with self.request("GET", asset["url"], accept="application/octet-stream") as r:
            with open(path, "wb") as f:
                while block := r.read(1 << 20):
                    f.write(block)


def find(gh: GitHub, tag: str) -> Optional[dict]:
    """The one release (draft or published) of `tag`. More than one, or a draft that is
    only named after the tag, is a mix-up a person has to look at."""
    if not TAG_RE.fullmatch(tag):
        raise Refused(f"{tag} is not a firmware-vX.Y.Z tag")
    rows = [r for r in gh.releases() if tag in (r.get("tag_name"), r.get("name"))]
    if len(rows) > 1:
        raise Refused(f"{len(rows)} releases or drafts claim {tag}; keep one")
    if rows and rows[0].get("tag_name") != tag:
        raise Refused(f"the draft named {tag} is not set to that tag ({rows[0].get('tag_name')})")
    return rows[0] if rows else None


def assets(release: dict) -> dict[str, str]:
    """name -> sha256 as GitHub computed it when the file was uploaded."""
    out = {}
    for a in release.get("assets", []):
        digest = a.get("digest") or ""
        if a.get("state") != "uploaded" or not digest.startswith("sha256:"):
            raise Refused(
                f"{a['name']} on {release['tag_name']} is incomplete or has no checksum. If its"
                " upload broke off, delete that one file on the draft by hand and run the job again"
            )
        out[a["name"]] = digest.removeprefix("sha256:")
    return out


def draft_for(gh: GitHub, tag: str, target: Optional[str], wait: Callable[[float], None]) -> dict:
    """The tag's draft; made here if there is none and `target` names the tagged commit."""
    release = find(gh, tag)
    for _ in range(LOOKUPS - 1):
        if release is not None or target:
            break
        wait(LOOKUP_WAIT_S)
        release = find(gh, tag)
    if release is None:
        if not target:
            raise Refused(f"no draft for {tag}")
        release = gh.json(
            "POST",
            "/releases",
            {
                "tag_name": tag,
                "name": tag,
                "target_commitish": target,  # the app links the commit it names
                "draft": True,
                "generate_release_notes": True,
            },
        )
        print(f"made the draft for {tag}")
    if release.get("draft") is not True:
        raise Refused(f"{tag} is already published; its files don't change any more")
    if target and release.get("target_commitish") != target:
        raise Refused(
            f"the draft for {tag} is set to {release.get('target_commitish')}, not to {target}"
        )
    return release


def stage(
    gh: GitHub,
    tag: str,
    files: list[str],
    target: Optional[str] = None,
    wait: Callable[[float], None] = time.sleep,
) -> dict[str, str]:
    """Put `files` on the tag's draft. Returns their checksums."""
    if not files:
        raise Refused("no files")
    want = {os.path.basename(p): sha256(p) for p in files}
    if len(want) != len(files):
        raise Refused("two files have the same name")
    release = draft_for(gh, tag, target, wait)
    have = assets(release)
    differ = [n for n in want if n in have and have[n] != want[n]]
    if differ:
        raise Refused(
            f"{', '.join(sorted(differ))} on the draft differ from this build. Nothing was"
            " uploaded. If the draft's files were never tested, delete the draft by hand and"
            " run the job again; if they were, publish them or take a new version."
        )
    for path in files:
        name = os.path.basename(path)
        if name in have:
            print(f"unchanged  {want[name]}  {name}")
            continue
        asset = gh.upload(release, path)
        for _ in range(LOOKUPS - 1):  # GitHub may still be working out the checksum
            if asset.get("digest"):
                break
            wait(LOOKUP_WAIT_S)
            asset = gh.json("GET", f"/releases/assets/{asset['id']}")
        got = asset.get("digest")
        if got != f"sha256:{want[name]}":
            raise Refused(f"{name}: GitHub received {got}, sent sha256:{want[name]}")
        print(f"uploaded   {want[name]}  {name}")
    return want


def fetch(gh: GitHub, tag: str, out: str) -> dict[str, str]:
    """Every file on the release into an empty directory, plus their checksums."""
    release = find(gh, tag)
    if release is None:
        raise Refused(f"no draft or release for {tag}")
    sums = assets(release)
    os.makedirs(out, exist_ok=True)
    if os.listdir(out):
        raise Refused(f"{out} is not empty")
    for a in release["assets"]:
        if os.path.basename(a["name"]) != a["name"]:
            raise Refused(f"unexpected file name {a['name']!r}")
        path = os.path.join(out, a["name"])
        gh.download(a, path)
        if sha256(path) != sums[a["name"]]:
            raise Refused(f"{a['name']}: the download doesn't match GitHub's checksum")
    with open(os.path.join(out, SUMS), "w") as f:
        f.writelines(f"{h}  {n}\n" for n, h in sorted(sums.items()))
    return sums


def check(gh: GitHub, tag: str, sums_path: str) -> str:
    """The release still holds exactly the files that were tested. Returns its state."""
    with open(sums_path) as f:
        tested = {n: h for h, n in (line.split(maxsplit=1) for line in f.read().splitlines())}
    release = find(gh, tag)
    if release is None:
        raise Refused(f"no draft or release for {tag}")
    have = assets(release)
    if have != tested:
        names = sorted(n for n in have.keys() | tested.keys() if have.get(n) != tested.get(n))
        raise Refused(f"not the tested files: {', '.join(names)}")
    return "draft" if release.get("draft") else "published"


def newest_published(gh: GitHub, tags: list[str]) -> str:
    """The first of `tags` whose release is out, "" if none is. Raises if GitHub fails."""
    out = {r["tag_name"] for r in gh.releases() if r.get("draft") is False}
    return next((t for t in tags if t in out), "")


def main(argv: Optional[list[str]] = None, gh: Optional[GitHub] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("stage", help="put files on the tag's draft, made if missing")
    p.add_argument("files", nargs="+")
    how = p.add_mutually_exclusive_group(required=True)
    how.add_argument("--target", help="the tagged commit")
    how.add_argument("--existing", action="store_true", help="the draft must be there")
    f = sub.add_parser("fetch", help="download the release's files, with SHA256SUMS")
    f.add_argument("--out", required=True, help="a new or empty directory")
    c = sub.add_parser("check", help="compare the release's files with the tested ones")
    c.add_argument("--sums", required=True)
    n = sub.add_parser("newest-published", help="the first of these tags that is published")
    n.add_argument("tags", nargs="*")
    for s in (p, f, c, n):
        if s is not n:
            s.add_argument("--tag", required=True)
        s.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY") or "fughilli/splanc")
    a = ap.parse_args(argv)
    if gh is None:
        token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
        if not token:
            print("firmware_release: set GH_TOKEN", file=sys.stderr)
            return 2
        gh = GitHub(a.repo, token)
    try:
        if a.cmd == "stage":
            stage(gh, a.tag, a.files, a.target)
            print(f"{a.tag} is a draft. A person publishes it after the board tests.")
        elif a.cmd == "newest-published":
            print(newest_published(gh, a.tags))
        elif a.cmd == "fetch":
            for name, h in sorted(fetch(gh, a.tag, a.out).items()):
                print(f"{h}  {name}")
        else:
            print(f"{a.tag} ({check(gh, a.tag, a.sums)}) holds exactly the tested files")
    except Refused as e:
        print(f"::error::firmware_release: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
