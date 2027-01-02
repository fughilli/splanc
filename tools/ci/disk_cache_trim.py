#!/usr/bin/env python3
"""Trim a Bazel --disk_cache directory to a size limit, least recently used first.

CI restores the disk cache from actions/cache, builds, and saves it again. Bazel never drops
old entries, so the cache grows with every save. The old answer was a complete wipe above a
limit, which made the next build cold (main's firmware job went from ~10 to 34 min on the
push that hit it). This keeps the most recently used entries instead.

"Last use" is the file's mtime: Bazel (7.0 and later) touches an entry's mtime on every
cache hit, and actions/cache's tar keeps mtimes across save and restore.

It refuses to run while a Bazel server is alive, so it never deletes under a running build.
Stdlib only. Usage: disk_cache_trim.py DIR --max-gib 5
"""

import argparse
import os
import sys

GIB = 1024**3


def bazel_running(proc="/proc"):
    """True when any process looks like a Bazel server or client (A-server.jar, bazel, bazelisk)."""
    try:
        pids = [p for p in os.listdir(proc) if p.isdigit()]
    except OSError:
        return False
    me = str(os.getpid())
    for pid in pids:
        if pid == me:
            continue
        try:
            with open(os.path.join(proc, pid, "cmdline"), "rb") as f:
                argv = f.read().split(b"\0")
        except OSError:
            continue
        if not argv or not argv[0]:
            continue
        exe = os.path.basename(argv[0]).decode("utf-8", "replace")
        if exe in ("bazel", "bazelisk", "bazel-real") or any(b"A-server.jar" in a for a in argv):
            return True
    return False


def entries(root):
    """[(mtime, size, path)] of every file under root."""
    out = []
    for d, _, files in os.walk(root):
        for name in files:
            p = os.path.join(d, name)
            try:
                st = os.lstat(p)
            except OSError:
                continue
            out.append((st.st_mtime, st.st_blocks * 512 if st.st_blocks else st.st_size, p))
    return out


def plan(files, limit):
    """Oldest files to delete so that the rest fits in `limit` bytes."""
    total = sum(s for _, s, _ in files)
    doomed = []
    for m, s, p in sorted(files):
        if total <= limit:
            break
        doomed.append(p)
        total -= s
    return doomed, total


def trim(root, limit, proc="/proc", out=sys.stdout):
    """Returns (bytes before, bytes after, files deleted). Raises RuntimeError if Bazel runs."""
    if not os.path.isdir(root):
        print(f"disk_cache_trim: {root} does not exist; nothing to do", file=out)
        return 0, 0, 0
    if bazel_running(proc):
        raise RuntimeError("a Bazel process is running; not trimming under a live build")
    files = entries(root)
    before = sum(s for _, s, _ in files)
    doomed, after = plan(files, limit)
    for p in doomed:
        try:
            os.remove(p)
        except FileNotFoundError:
            pass
    print(
        f"disk_cache_trim: {root}: {before / GIB:.2f} GiB in {len(files)} files; limit {limit / GIB:.2f} GiB; "
        f"deleted {len(doomed)} least recently used; now {after / GIB:.2f} GiB",
        file=out,
    )
    return before, after, len(doomed)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("dir")
    ap.add_argument("--max-gib", type=float, required=True)
    a = ap.parse_args(argv)
    try:
        trim(a.dir, int(a.max_gib * GIB))
    except RuntimeError as e:
        print(f"disk_cache_trim: {e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
