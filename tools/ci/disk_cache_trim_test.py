"""disk_cache_trim: least recently used entries go first, never a complete wipe, never under Bazel."""

import io
import os
import tempfile
import unittest

import disk_cache_trim as T


def _file(root, rel, size, mtime):
    p = os.path.join(root, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "wb") as f:
        f.write(b"x" * size)
    os.utime(p, (mtime, mtime))
    return p


def _fake_proc(root, cmdlines):
    for pid, argv in cmdlines.items():
        d = os.path.join(root, str(pid))
        os.makedirs(d)
        with open(os.path.join(d, "cmdline"), "wb") as f:
            f.write(b"\0".join(a.encode() for a in argv) + b"\0")


class TrimTest(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory()
        self.root = os.path.join(self._td.name, "dc")
        self.proc = os.path.join(self._td.name, "proc")
        os.makedirs(self.proc)
        _fake_proc(self.proc, {1: ["/sbin/init"], 2: ["bash", "-c", "echo"]})

    def tearDown(self):
        self._td.cleanup()

    def sizes(self):
        return sorted(
            os.path.relpath(os.path.join(d, n), self.root)
            for d, _, fs in os.walk(self.root)
            for n in fs
        )

    def test_keeps_the_most_recently_used(self):
        blk = 64 * 1024
        _file(self.root, "cas/aa/old", blk, 1000)
        _file(self.root, "ac/bb/older", blk, 500)
        _file(self.root, "cas/cc/new", blk, 3000)
        _file(self.root, "ac/dd/newest", blk, 4000)
        total = sum(s for _, s, _ in T.entries(self.root))
        before, after, n = T.trim(self.root, total // 2, proc=self.proc, out=io.StringIO())
        self.assertEqual(n, 2)
        self.assertEqual(self.sizes(), ["ac/dd/newest", "cas/cc/new"])
        self.assertLessEqual(after, total // 2)
        self.assertEqual(before, total)

    def test_under_the_limit_deletes_nothing(self):
        _file(self.root, "cas/aa/x", 4096, 1000)
        _, _, n = T.trim(self.root, 10 * T.GIB, proc=self.proc, out=io.StringIO())
        self.assertEqual(n, 0)
        self.assertEqual(self.sizes(), ["cas/aa/x"])

    def test_never_a_complete_wipe_when_the_newest_fits(self):
        _file(self.root, "cas/aa/a", 64 * 1024, 1000)
        _file(self.root, "cas/aa/b", 64 * 1024, 2000)
        T.trim(self.root, 64 * 1024 + 1, proc=self.proc, out=io.StringIO())
        self.assertEqual(self.sizes(), ["cas/aa/b"])

    def test_refuses_while_bazel_runs(self):
        _file(self.root, "cas/aa/a", 4096, 1000)
        _fake_proc(
            self.proc,
            {77: ["/usr/lib/jvm/java", "-jar", "/x/install/A-server.jar", "--output_base=/o"]},
        )
        with self.assertRaises(RuntimeError):
            T.trim(self.root, 0, proc=self.proc, out=io.StringIO())
        self.assertEqual(self.sizes(), ["cas/aa/a"])

    def test_refuses_while_the_client_runs(self):
        _fake_proc(self.proc, {78: ["/usr/local/bin/bazelisk", "build", "//..."]})
        self.assertTrue(T.bazel_running(self.proc))

    def test_missing_dir_is_fine(self):
        self.assertEqual(
            T.trim(os.path.join(self._td.name, "nope"), 0, proc=self.proc, out=io.StringIO()),
            (0, 0, 0),
        )

    def test_main_exit_code_when_bazel_runs(self):
        # main() uses the real /proc; only check argument handling here.
        self.assertEqual(T.main([os.path.join(self._td.name, "nope"), "--max-gib", "5"]), 0)

    def test_an_output_is_as_recent_as_the_action_that_names_it(self):
        # Bazel touches only the ac/ entry of a hit; its outputs (cas/) keep their old mtime.
        blk = 64 * 1024
        out_digest = "a" * 64
        tree_digest = "b" * 64
        leaf_digest = "c" * 64
        _file(self.root, "cas/aa/" + out_digest, blk, 100)  # output of a fresh hit
        _file(self.root, "cas/cc/" + leaf_digest, blk, 100)  # a file inside a Tree output
        tree = _file(self.root, "cas/bb/" + tree_digest, 0, 100)
        with open(tree, "wb") as f:
            f.write(b"\x0a\x44" + leaf_digest.encode())
        os.utime(tree, (100, 100))
        ac = _file(self.root, "ac/dd/" + "d" * 64, 0, 5000)
        with open(ac, "wb") as f:
            f.write(b"\x12\x44" + out_digest.encode() + b"\x1a\x44" + tree_digest.encode())
        os.utime(ac, (5000, 5000))
        _file(self.root, "cas/ee/" + "e" * 64, blk, 2000)  # stale, though newer by its own mtime
        total = sum(s for _, s, _ in T.entries(self.root))
        T.trim(self.root, total - blk, proc=self.proc, out=io.StringIO())
        self.assertNotIn("cas/ee/" + "e" * 64, self.sizes())
        for d in ("cas/aa/" + out_digest, "cas/cc/" + leaf_digest, "cas/bb/" + tree_digest):
            self.assertIn(d, self.sizes())


if __name__ == "__main__":
    unittest.main()
