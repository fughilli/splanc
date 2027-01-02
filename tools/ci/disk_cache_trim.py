#!/usr/bin/env python3
"""Trim a Bazel --disk_cache directory to a size limit, least recently used first.

CI restores the disk cache from actions/cache, builds, and saves it again. Bazel never drops
old entries, so the cache grows with every save. The old answer was a complete wipe above a
limit, which made the next build cold (main's firmware job went from ~10 to 34 min on the
push that hit it). This keeps the most recently used entries instead.

"Last use" is the file's mtime: Bazel (7.0 and later) touches an entry's mtime on every
cache hit, and actions/cache's tar keeps mtimes across save and restore. Bazel touches the
action-cache (ac/) entry of a hit, but not the outputs (cas/) it never downloads (build
without the bytes), so an output counts as used as recently as the newest ac/ entry that
names it (its digest appears in the ActionResult; a Tree blob's digests one level further).
Without this the trim deleted the outputs of the hits it had just seen (rehearsal
2027-01-02: 1,395 hits of 4,369 after trimming a cache the build had just used).

It refuses to run while a Bazel server is alive, so it never deletes under a running build.
Stdlib only. Usage: disk_cache_trim.py DIR --max-gib 5
"""

import argparse
import os
import re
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


_DIGEST = re.compile(rb"[0-9a-f]{64}")
_TREE_MAX = 1 << 20  # referenced cas/ blobs up to this size are read for the digests they name


def _read(p, limit=None):
    try:
        with open(p, "rb") as f:
            return f.read() if limit is None else f.read(limit)
    except OSError:
        return b""


def effective_times(root, files):
    """{path: last use}: a cas/ blob is as recent as the newest ac/ entry naming it (directly,
    or through a small referenced blob such as a Tree)."""
    eff = {p: m for m, _, p in files}
    cas = {}
    for m, s, p in files:
        parts = os.path.relpath(p, root).split(os.sep)
        if len(parts) == 3 and parts[0] == "cas":
            cas[parts[2]] = (p, s)
    for m, _, p in files:
        parts = os.path.relpath(p, root).split(os.sep)
        if len(parts) != 3 or parts[0] != "ac":
            continue
        seen = set()
        todo = [d.decode() for d in _DIGEST.findall(_read(p))]
        depth = {d: 1 for d in todo}
        while todo:
            d = todo.pop()
            if d in seen or d not in cas:
                continue
            seen.add(d)
            cp, cs = cas[d]
            if eff[cp] < m:
                eff[cp] = m
            if depth[d] < 2 and cs <= _TREE_MAX:
                for sub in _DIGEST.findall(_read(cp, _TREE_MAX)):
                    sub = sub.decode()
                    if sub not in depth:
                        depth[sub] = depth[d] + 1
                        todo.append(sub)
    return eff


def plan(files, limit, eff=None):
    """Least recently used files to delete so that the rest fits in `limit` bytes."""
    eff = eff or {p: m for m, _, p in files}
    total = sum(s for _, s, _ in files)
    doomed = []
    for _, s, p in sorted(files, key=lambda f: (eff[f[2]], f[2])):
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
    doomed, after = plan(files, limit, effective_times(root, files))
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
