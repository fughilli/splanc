"""nix_tmp_sweep: stale <out>.tmp removal under Nix's per-output flock."""

import fcntl
import io
import os
import stat
import tempfile
import unittest

import nix_tmp_sweep as S


def _readonly_tree(root):
    """A tree shaped like a half-done Nix fresh-copy: 0444 files, 0555 dirs."""
    os.makedirs(os.path.join(root, "sub"))
    for rel in ("README.md", "sub/x.c"):
        p = os.path.join(root, rel)
        with open(p, "w") as f:
            f.write("stale\n")
        os.chmod(p, 0o444)
    os.chmod(os.path.join(root, "sub"), 0o555)
    os.chmod(root, 0o555)


class SweepTest(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory()
        self.store = self._td.name

    def tearDown(self):
        for root, dirs, _ in os.walk(self.store):
            for d in dirs:
                os.chmod(os.path.join(root, d), stat.S_IRWXU)
        self._td.cleanup()

    def p(self, name):
        return os.path.join(self.store, name)

    def test_removes_unowned_readonly_tmp(self):
        _readonly_tree(self.p("aaa-source.tmp"))
        os.mkdir(self.p("aaa-source"))  # the (invalid) output itself is Nix's business
        removed = S.sweep_stale_tmp(self.store, log=io.StringIO())
        self.assertEqual(removed, [self.p("aaa-source.tmp")])
        self.assertFalse(os.path.exists(self.p("aaa-source.tmp")))
        self.assertTrue(os.path.isdir(self.p("aaa-source")))

    def test_keeps_tmp_of_a_live_build(self):
        _readonly_tree(self.p("bbb-source.tmp"))
        fd = os.open(self.p("bbb-source.lock"), os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)  # what nix-build holds while building
            self.assertEqual(S.sweep_stale_tmp(self.store, log=io.StringIO()), [])
            self.assertTrue(os.path.isdir(self.p("bbb-source.tmp")))
        finally:
            os.close(fd)
        # Once the owner is gone, the next sweep clears it.
        self.assertEqual(
            S.sweep_stale_tmp(self.store, log=io.StringIO()), [self.p("bbb-source.tmp")]
        )

    def test_removes_unowned_readonly_tmp_file(self):
        # A fetchurl output is one file: its fresh copy is <out>.tmp, a 0444 FILE. Left by a
        # killed nix-build, every later build failed with "cannot copy: Permission denied
        # [/nix/store/<hash>-x.tar.gz] [/nix/store/<hash>-x.tar.gz.tmp]" (#1173's test job,
        # the riscv32-esp-elf toolchain tarball).
        tmp = self.p("fff-riscv32-esp-elf.tar.gz.tmp")
        with open(tmp, "w") as f:
            f.write("half a tarball")
        os.chmod(tmp, 0o444)
        removed = S.sweep_stale_tmp(self.store, log=io.StringIO())
        self.assertEqual(removed, [tmp])
        self.assertFalse(os.path.lexists(tmp))

    def test_keeps_tmp_file_of_a_live_build(self):
        tmp = self.p("ggg-x.tar.gz.tmp")
        with open(tmp, "w") as f:
            f.write("copying")
        fd = os.open(self.p("ggg-x.tar.gz.lock"), os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            self.assertEqual(S.sweep_stale_tmp(self.store, log=io.StringIO()), [])
            self.assertTrue(os.path.exists(tmp))
        finally:
            os.close(fd)

    def test_ignores_other_entries(self):
        os.mkdir(self.p("ccc-pkg"))
        os.symlink(self.p("ccc-pkg"), self.p("eee-link.tmp"))  # a link: never Nix's copy
        self.assertEqual(S.sweep_stale_tmp(self.store, log=io.StringIO()), [])
        for name in ("ccc-pkg", "eee-link.tmp"):
            self.assertTrue(os.path.lexists(self.p(name)), name)

    def test_missing_store_is_a_noop(self):
        self.assertEqual(S.sweep_stale_tmp(self.p("nope"), log=io.StringIO()), [])

    def test_find_real_skips_the_shim_dir(self):
        shim, real = self.p("shim"), self.p("real")
        for d in (shim, real):
            os.mkdir(d)
            exe = os.path.join(d, "nix-build")
            with open(exe, "w") as f:
                f.write("#!/bin/sh\n")
            os.chmod(exe, 0o755)
        path = os.pathsep.join([shim, self.p("empty"), real])
        self.assertEqual(S.find_real("nix-build", path, shim), os.path.join(real, "nix-build"))
        self.assertIsNone(S.find_real("nix-build", shim, shim))


if __name__ == "__main__":
    unittest.main()
