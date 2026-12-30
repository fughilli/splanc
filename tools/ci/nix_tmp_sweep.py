"""Clear the ``<out>.tmp`` a killed ``nix-build`` leaves behind, then run nix-build.

@rr(PR-25): CI stays operable when Bazel interrupts a Nix fetch

Why: when Nix (2.24 .. 2.32 at least) registers a fixed-output derivation
(fetchzip/fetchFromGitHub ...), it replaces the output by "a fresh copy of
itself": copyFile(<out>, <out>.tmp, andDelete) then rename(<out>.tmp, <out>).
The output is already canonicalised read-only (0444) at that point, so the copy
is read-only too. If nix-build is SIGKILLed during that copy, the half-written
``<out>.tmp`` stays in the store, and every later build of that output fails
with

    error: filesystem error: cannot copy: Permission denied
      [/nix/store/<hash>-source/X] [/nix/store/<hash>-source.tmp/X]

because fs::copy(overwrite_existing) cannot open the stale read-only copy of X
for writing. Nix never removes ``<out>.tmp`` itself. A ``fetchurl`` output is a
single file, so its stale copy is a FILE ``<out>.tmp`` and the error names the
two files (the riscv32-esp-elf toolchain tarball failed a ``test`` job so).

Bazel 7 kills nix-build exactly like that: a rules_nixpkgs fetch runs in a
repo-fetch worker thread, and under JVM memory pressure Bazel cancels the
worker (killing its subprocess) and restarts the fetch from scratch ("fetch
interrupted due to memory pressure; restarting."). The restarted nix-build
then hits the stale ``.tmp``. On a warm /nix cache nothing is built, so only
cold-cache CI runs can hit this.

What: before exec'ing the real nix-build, remove every ``<store>/*.tmp``
directory or file whose output nobody is building. Nix holds an flock on
``<out>.lock`` for the whole build of <out>; we take the same lock
non-blockingly, so a live build's ``.tmp`` is never touched.

The shim ``tools/ci/nixshim/nix-build`` runs this; CI puts that directory first
on PATH (.github/actions/install-nix), which is where rules_nixpkgs looks up
nix-build.
"""

import errno
import fcntl
import os
import shutil
import stat
import sys

SHIM_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "nixshim")


def _make_writable(path):
    """Add u+w (and u+x on dirs) through a tree so it can be deleted."""
    for root, dirs, _files in os.walk(path):
        for d in dirs:
            p = os.path.join(root, d)
            if not os.path.islink(p):
                os.chmod(p, os.lstat(p).st_mode | stat.S_IRWXU)
    os.chmod(path, os.lstat(path).st_mode | stat.S_IRWXU)


def sweep_stale_tmp(store_dir, log=sys.stderr):
    """Remove the ``*.tmp`` dirs and files in ``store_dir`` that no live build owns.

    Returns the list of removed paths.
    """
    removed = []
    try:
        entries = list(os.scandir(store_dir))
    except OSError:
        return removed
    for entry in entries:
        if not entry.name.endswith(".tmp"):
            continue
        is_dir = entry.is_dir(follow_symlinks=False)
        if not is_dir and not entry.is_file(follow_symlinks=False):
            continue  # a symlink: never a copy of Nix's
        out = entry.path[: -len(".tmp")]
        try:
            fd = os.open(out + ".lock", os.O_RDWR | os.O_CREAT, 0o600)
        except OSError:
            continue
        try:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as e:
                if e.errno in (errno.EWOULDBLOCK, errno.EAGAIN, errno.EACCES):
                    continue  # a live nix-build owns this output: leave it alone
                raise
            if os.fstat(fd).st_size != 0:
                # Nix marks a lock file it is deleting by writing to it; its owner
                # just finished, so there is nothing stale to clean here.
                continue
            if is_dir:
                if not os.path.isdir(entry.path):
                    continue
                _make_writable(entry.path)
                shutil.rmtree(entry.path)
            else:
                if not os.path.isfile(entry.path):
                    continue
                os.unlink(entry.path)  # the store dir is writable: a 0444 file unlinks
            removed.append(entry.path)
            print(
                f"nix-build shim: removed {entry.path}, left by an interrupted nix-build",
                file=log,
            )
        finally:
            os.close(fd)  # releases the flock; the empty lock file is Nix's to reuse
    return removed


def find_real(name, path_env, skip_dir):
    """First executable ``name`` on ``path_env`` that is not in ``skip_dir``."""
    skip = os.path.realpath(skip_dir)
    for d in path_env.split(os.pathsep):
        if not d or os.path.realpath(d) == skip:
            continue
        cand = os.path.join(d, name)
        if os.path.isfile(cand) and os.access(cand, os.X_OK):
            return cand
    return None


def main(argv):
    sweep_stale_tmp(os.environ.get("NIX_STORE_DIR", "/nix/store"))
    real = find_real("nix-build", os.environ.get("PATH", ""), SHIM_DIR)
    if real is None:
        print("nix-build shim: no real nix-build on PATH", file=sys.stderr)
        return 127
    os.execv(real, [real] + argv[1:])
    return 127  # not reached


if __name__ == "__main__":
    sys.exit(main(sys.argv))
