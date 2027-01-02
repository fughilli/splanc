#!/usr/bin/env python3
"""Open a tested agent or bridge release to users (docs/agent-bridge-release.md).

  show --tag agent-vX.Y.Z | pi-bridge-vX.Y.Z             what is on it, and its fingerprint
  open --tag ... --fingerprint F [--dry-run]             (workflow "Open a release")

The tag's workflow builds the files and puts them on a PRERELEASE. Anyone with the address
can download it, so it can be installed on a test bridge, but nothing offers it: splanc.io
and the flasher skip prereleases, and bridges read only the channel (`pi-bridge-ota`).
After the tests and the owner's yes, `open` makes the same files the current release:

  agent-v*      clears the prerelease mark. splanc.io then offers the bundle within a few
                minutes (site-deploy.yaml).
  pi-bridge-v*  clears the prerelease mark (the flasher offers the image), then points the
                update channel of every board at this version's signed system.

`open` builds and replaces no release file. It refuses when the files aren't the ones whose
fingerprint was written down at the test. Opening an older bridge version again points the
channel back at it. Firmware releases are published by hand only; this tool refuses them.

Needs GH_TOKEN; `show` and `--dry-run` only read. Stdlib only.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import time
from typing import Callable, Optional

if __name__ == "__main__":  # run from a checkout (the workflow); Bazel sets the path itself
    sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../pi/bridge/image"))

from firmware_release import GitHub, Refused, assets
from splanc_image import nixcache as nc

TAG_RE = re.compile(r"(agent|pi-bridge)-v(\d+\.\d+\.\d+)")
BUNDLE_RE = re.compile(r"splanc-agent-(\d+\.\d+\.\d+)\.tgz")
BOARDS = ("pi3", "pi4", "pi5", "zero2w")
CHANNEL = "pi-bridge-ota"
TRIES, TRY_WAIT_S = 5, 15


def number(version: str) -> tuple[int, ...]:
    return tuple(int(x) for x in version.split("."))


def the_release(rows: list[dict], tag: str) -> dict:
    found = [r for r in rows if r.get("tag_name") == tag]
    if len(found) != 1:
        raise Refused(f"{len(found)} releases for {tag}, want one")
    if found[0].get("draft"):
        raise Refused(f"{tag} is a draft; the workflow makes a prerelease")
    return found[0]


def read(gh: GitHub, release: dict, name: str) -> bytes:
    """A (small) file of the release, checked against GitHub's checksum."""
    asset = next(a for a in release["assets"] if a["name"] == name)
    with gh.request("GET", asset["url"], accept="application/octet-stream") as r:
        data = r.read()
    if hashlib.sha256(data).hexdigest() != assets(release)[name]:
        raise Refused(f"{name}: the download doesn't match GitHub's checksum")
    return data


def need(have: dict[str, str], names: list[str], tag: str) -> None:
    missing = [n for n in names if n not in have]
    if missing:
        raise Refused(f"{tag} lacks {', '.join(missing)}")


def fingerprint(releases: list[dict]) -> str:
    """One checksum over every file name and content: what was tested is what is opened."""
    lines = [f"{h}  {r['tag_name']}/{n}\n" for r in releases for n, h in assets(r).items()]
    return hashlib.sha256("".join(sorted(lines)).encode()).hexdigest()


def check_agent(gh: GitHub, rows: list[dict], release: dict, version: str) -> None:
    bundle = f"splanc-agent-{version}.tgz"
    have = assets(release)
    need(have, [bundle, bundle + ".sha256"], release["tag_name"])
    said = read(gh, release, bundle + ".sha256").decode().split()
    if not said or said[0] != have[bundle]:
        raise Refused(f"{bundle}.sha256 doesn't match {bundle}")
    # splanc.io offers the newest bundle of either kind; an older one would change nothing.
    for r in rows:
        if r is release or r.get("draft") or r.get("prerelease"):
            continue
        if not re.match(r"(firmware|agent)-v", r["tag_name"]):
            continue
        for a in r.get("assets", []):
            m = BUNDLE_RE.fullmatch(a["name"])
            if m and number(m[1]) >= number(version):
                raise Refused(f"{r['tag_name']} already offers bundle {m[1]}, not older")


def check_bridge(
    gh: GitHub, release: dict, system: dict, version: str, keys: list[str]
) -> dict[str, bytes]:
    """Every board's image and signed system are complete. Returns the channel's files."""
    tag, have = system["tag_name"], assets(system)
    images = [f"splanc-bridge-{b}-{version}.img.zst" for b in BOARDS]
    need(assets(release), images + [i + ".sha256" for i in images], release["tag_name"])
    need(have, [f"bridge-system-{b}-{version}.json" for b in BOARDS], tag)
    sizes = {a["name"]: a.get("size") for a in system["assets"]}
    base = f"https://github.com/{gh.repo}/releases/download/{tag}"
    out = {}
    for board in BOARDS:
        name = f"bridge-system-{board}-{version}.json"
        data = read(gh, system, name)
        man = nc.parse_manifest(data)
        if (man.board, man.version, man.nar_base_url) != (board, version, base):
            raise Refused(f"{name} is for {man.board} {man.version} at {man.nar_base_url}")
        for ni in man.closure():
            if not any(ni.signed_by(k) for k in keys):
                raise Refused(f"{name}: {ni.store_path} has no release signature")
            if sizes.get(ni.nar_file) != ni.file_size:
                raise Refused(f"{name}: {ni.nar_file} is missing or has the wrong size")
        out[f"bridge-system-{board}.json"] = nc.render_pointer(man, data, f"{base}/{name}")
    return out


def replace(gh: GitHub, channel: dict, name: str, data: bytes, wait: Callable) -> None:
    """Put `data` on the channel as `name`. GitHub can't overwrite a file, so the old one is
    deleted first; a bridge that asks in between tries again later."""
    want = f"sha256:{hashlib.sha256(data).hexdigest()}"
    last: Optional[Exception] = None
    for attempt in range(TRIES + 1):
        try:
            now = gh.json("GET", f"/releases/{channel['id']}")
            old = next((a for a in now.get("assets", []) if a["name"] == name), None)
            if old and old.get("digest") == want:
                return
            if attempt == TRIES:
                break
            if attempt:
                wait(TRY_WAIT_S * attempt)
            if old:
                gh.request("DELETE", f"/releases/assets/{old['id']}").close()
            url = now["upload_url"].split("{", 1)[0]
            with gh.request(
                "POST", f"{url}?name={name}", data, Content_Type="application/json"
            ) as r:
                if json.loads(r.read()).get("digest") == want:
                    return
        except OSError as e:  # HTTPError, a dropped connection
            last = e
    raise Refused(f"{name} may be MISSING from the channel; run this again now ({last})")


def trusted_keys(path: str) -> list[str]:
    with open(path) as f:
        names = [nc.key_name(k) for k in nc.parse_public_keys(f.read())]
    return [n for n in names if n]


def plan(gh: GitHub, tag: str, keys_file: str) -> tuple[dict, str, Optional[dict], dict]:
    """Check the release. Returns (release, fingerprint, channel, channel files)."""
    m = TAG_RE.fullmatch(tag)
    if not m:
        raise Refused(f"{tag} is not an agent-vX.Y.Z or pi-bridge-vX.Y.Z tag")
    kind, version = m.groups()
    rows = gh.releases()
    release = the_release(rows, tag)
    if kind == "agent":
        check_agent(gh, rows, release, version)
        return release, fingerprint([release]), None, {}
    system = the_release(rows, f"pi-bridge-ota-v{version}")
    keys = trusted_keys(keys_file)
    try:
        files = check_bridge(gh, release, system, version, keys)
    except nc.CacheError as e:
        raise Refused(str(e)) from e
    return release, fingerprint([release, system]), the_release(rows, CHANNEL), files


def open_release(
    gh: GitHub,
    tag: str,
    want: str,
    keys_file: str,
    dry_run: bool = False,
    wait: Callable[[float], None] = time.sleep,
) -> None:
    release, got, channel, files = plan(gh, tag, keys_file)
    if got != want:
        raise Refused(f"these are not the tested files: fingerprint {got}, tested {want}")
    would = "would " if dry_run else ""
    if release.get("prerelease"):
        print(f"{would}clear the prerelease mark of {tag}")
        if not dry_run:
            r = gh.json(
                "PATCH",
                f"/releases/{release['id']}",
                # Never "latest": that is the firmware release (update_firmware asks for it).
                {"prerelease": False, "make_latest": "false"},
            )
            if r.get("prerelease") is not False:
                raise Refused(f"GitHub still marks {tag} as a prerelease")
    else:
        print(f"{tag} is already open")
    for name, data in files.items():
        print(f"{would}point {CHANNEL}/{name} at {json.loads(data)['version']}")
        if not dry_run:
            replace(gh, channel, name, data, wait)


def main(argv: Optional[list[str]] = None, gh: Optional[GitHub] = None) -> int:
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("show", help="check the release and print its fingerprint")
    o = sub.add_parser("open", help="offer the release to users")
    o.add_argument("--fingerprint", required=True, help="what `show` said at the test")
    o.add_argument("--dry-run", action="store_true", help="check, change nothing")
    for p in (s, o):
        p.add_argument("--tag", required=True)
        p.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY") or "fughilli/splanc")
        p.add_argument(
            "--keys", default=os.path.join(here, "../pi/bridge/image/ota-public-keys.txt")
        )
    a = ap.parse_args(argv)
    if gh is None:
        token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
        if not token:
            print("release_open: set GH_TOKEN", file=sys.stderr)
            return 2
        gh = GitHub(a.repo, token)
    try:
        if a.cmd == "show":
            release, got, _, _ = plan(gh, a.tag, a.keys)
            state = "prerelease, not offered" if release.get("prerelease") else "open"
            print(f"{a.tag}: {state}\nfingerprint {got}")
        else:
            open_release(gh, a.tag, a.fingerprint, a.keys, a.dry_run)
    except Refused as e:
        print(f"::error::release_open: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
