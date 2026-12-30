#!/usr/bin/env python3
"""Refuse a site whose app isn't version-stamped (2026-12-17: a CI build from a
shallow checkout said "0.0.0-dev", and that build reached splanc.io/app).

    check_app_version.py <site>/build-info.json            # any stamped build
    check_app_version.py <site>/build-info.json --release 1.20.0   # exactly this

A stamped build reports the nearest app-v* tag from `git describe`: "1.20.0" on
the tag, "1.20.0-3-g688d7932" between releases. tools/build_info/status.sh falls
back to "0.0.0-dev" when no tag is reachable (a shallow checkout, a fork without
tags); that is fine on a laptop and never fine in CI.
"""

from __future__ import annotations

import argparse
import json
import re
import sys

STAMPED = re.compile(r"^\d+\.\d+\.\d+(-\d+-g[0-9a-f]+)?$")


def problem(info: dict, release: str | None) -> str | None:
    """Why `info` must not ship, or None when it may."""
    version = info.get("version") or ""
    if not re.fullmatch(r"[0-9a-f]{40}", info.get("gitCommit") or ""):
        return "no git commit stamped (built without --stamp?)"
    if not STAMPED.match(version):
        return (
            f'version "{version}" is not stamped from an app-v* tag: check out with '
            "fetch-depth: 0 so tools/build_info/status.sh can `git describe`"
        )
    if release is not None and version != release:
        return f'release {release} built an app that reports "{version}"'
    if release is not None and info.get("gitDirty"):
        return f"release {release} was built from a dirty tree"
    return None


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("build_info")
    ap.add_argument("--release", help="the exact X.Y.Z this build must report")
    a = ap.parse_args(argv)
    with open(a.build_info, encoding="utf-8") as f:
        info = json.load(f)
    why = problem(info, a.release)
    if why:
        print(f"::error::App version check failed: {why}", file=sys.stderr)
        return 1
    print(f"App version {info['version']} ({info['gitCommit'][:8]}) OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
