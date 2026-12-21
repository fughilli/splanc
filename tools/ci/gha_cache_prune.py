#!/usr/bin/env python3
"""Delete superseded GitHub Actions cache entries of one key family.

The repo has a 10 GB Actions cache budget. Each Bazel disk cache is ~0.4-1.3 GB and each
Nix store ~1.3-2 GB, so when every PR saved its own copies (PR-scoped, unusable by any
other PR) they evicted main's within hours: the `test` job restored a disk cache on only
28% of runs and `firmware` on 36%, and missing it cost ~19 min (test) per run
(pi/hitl/observability/ciperf). Now only main saves, one generation per push (key
`<prefix><run_id>`), and this keeps the newest one: every other entry whose key starts
with --prefix is deleted, on main and on any other ref (old PR-scoped copies).

  GITHUB_TOKEN=... python3 tools/ci/gha_cache_prune.py --prefix bazel-disk-test-Linux- --keep KEY

Needs `actions: write`. Never fails the job: a prune that does not happen only costs
cache space, which GitHub's own LRU eviction reclaims later.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request


def _req(method: str, url: str, token: str):
    r = urllib.request.Request(
        url,
        method=method,
        headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"},
    )
    with urllib.request.urlopen(r, timeout=30) as f:
        body = f.read()
        return json.loads(body) if body else {}


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--prefix", required=True, help="key prefix of the family")
    ap.add_argument("--keep", required=True, help="the key just saved (kept)")
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", ""))
    ap.add_argument(
        "--ref",
        default=os.environ.get("GITHUB_REF", "refs/heads/main"),
        help="the ref the kept entry was saved on",
    )
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    token = os.environ.get("GITHUB_TOKEN", "")
    if not token or not a.repo:
        print("gha_cache_prune: GITHUB_TOKEN / repo unset; nothing pruned")
        return 0
    api = f"https://api.github.com/repos/{a.repo}/actions/caches"
    try:
        entries, page = [], 1
        while True:
            q = urllib.parse.urlencode({"key": a.prefix, "per_page": 100, "page": page})
            got = _req("GET", f"{api}?{q}", token).get("actions_caches", [])
            entries += got
            if len(got) < 100:
                break
            page += 1
        kept = lambda e: e["key"] == a.keep and e["ref"] == a.ref  # noqa: E731
        keep = [e for e in entries if kept(e)]
        if not keep:
            # The save did not land (or was skipped): keep everything rather than leave no cache.
            print(f"gha_cache_prune: {a.keep} not found; nothing pruned")
            return 0
        freed = 0
        for e in entries:
            if kept(e) or not e["key"].startswith(a.prefix):
                continue
            print(
                f"delete {e['key']} ({e['ref']}, {e['size_in_bytes'] / 1e9:.2f} GB, last used {e['last_accessed_at']})"
            )
            freed += e["size_in_bytes"]
            if not a.dry_run:
                _req("DELETE", f"{api}/{e['id']}", token)
        print(f"gha_cache_prune: kept {a.keep}; freed {freed / 1e9:.2f} GB")
    except (urllib.error.URLError, TimeoutError, KeyError, ValueError) as e:
        print(f"::warning title=cache prune skipped::{e}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
