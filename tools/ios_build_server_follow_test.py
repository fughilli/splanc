"""--follow: ios_build_server keeps a dedicated checkout on a branch tip."""

import subprocess
import tempfile
import unittest
from pathlib import Path

import ios_build_server as ibs


def git(cwd, *args):
    return subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()


class FollowTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.up = root / "up"
        self.up.mkdir()
        git(self.up, "init", "-q", "-b", "main")
        (self.up / "tools").mkdir()
        (self.up / "tools" / "ios_build_server.py").write_text("v1\n")
        (self.up / "README").write_text("a\n")
        git(self.up, "add", ".")
        git(self.up, "commit", "-qm", "one")
        self.ws = root / "ws"
        git(root, "clone", "-q", str(self.up), str(self.ws))

    def tearDown(self):
        self.tmp.cleanup()

    def commit_upstream(self, rel, text):
        (self.up / rel).write_text(text)
        git(self.up, "commit", "-qam", f"edit {rel}")
        return git(self.up, "rev-parse", "HEAD")

    def test_up_to_date_is_a_no_op(self):
        self.assertIsNone(ibs.follow_sync(str(self.ws), "origin/main"))

    def test_moves_to_tip_detached(self):
        tip = self.commit_upstream("README", "b\n")
        old, new = ibs.follow_sync(str(self.ws), "origin/main")
        self.assertEqual(new, tip)
        self.assertEqual(git(self.ws, "rev-parse", "HEAD"), tip)
        self.assertNotEqual(old, new)
        self.assertFalse(ibs._self_changed(str(self.ws), old, new))

    def test_detects_server_change(self):
        self.commit_upstream("tools/ios_build_server.py", "v2\n")
        moved = ibs.follow_sync(str(self.ws), "origin/main")
        self.assertTrue(ibs._self_changed(str(self.ws), *moved))

    def test_untracked_files_do_not_block(self):
        (self.ws / "generated.txt").write_text("cap sync output\n")
        tip = self.commit_upstream("README", "c\n")
        self.assertEqual(ibs.follow_sync(str(self.ws), "origin/main")[1], tip)

    def test_tracked_edits_are_never_clobbered(self):
        (self.ws / "README").write_text("local work\n")
        before = git(self.ws, "rev-parse", "HEAD")
        self.commit_upstream("README", "d\n")
        with self.assertRaisesRegex(RuntimeError, "tracked local edits"):
            ibs.follow_sync(str(self.ws), "origin/main")
        self.assertEqual(git(self.ws, "rev-parse", "HEAD"), before)
        self.assertEqual((self.ws / "README").read_text(), "local work\n")

    def test_bad_ref_and_failed_fetch_raise(self):
        with self.assertRaisesRegex(RuntimeError, "REMOTE/BRANCH"):
            ibs.follow_sync(str(self.ws), "main")
        with self.assertRaisesRegex(RuntimeError, "fetch"):
            ibs.follow_sync(str(self.ws), "origin/nope")

    def test_sync_waits_for_runs(self):
        ibs._run_begin()
        try:
            self.assertFalse(ibs._sync_begin())
        finally:
            ibs._run_end()
        self.assertTrue(ibs._sync_begin())
        ibs._sync_end()


if __name__ == "__main__":
    unittest.main()
