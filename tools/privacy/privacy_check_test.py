"""privacy_check against scratch repositories. Every value here is invented, and put together
at run time so that this file passes the check itself."""

import io
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

import privacy_check

MAC = ":".join(["f4", "00", "a1", "b2", "c3", "d4"])
FINGERPRINT = "9f3a51c07be2d846" * 4
CONVERSATION = "conv_" + "0A1b2C3d4E5f6G7h8"
TOKEN = "ghp" + "_" + "a1B2c3D4e5" * 4
EMAIL = "somebody" + "@" + "mail-host.net"
AUTHOR = "author" + "@" + "mail-host.net"
LAN = ".".join(["10", "23", "45", "67"])
HOME = "/" + "Users/" + "somebody" + "/project"


class PrivacyCheckTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        env |= {"GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_SYSTEM": "/dev/null"}
        env |= {"HOME": tmp.name}
        patch = mock.patch.dict(os.environ, env, clear=True)
        patch.start()
        self.addCleanup(patch.stop)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(tmp.name)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "A")
        self.git("config", "user.email", AUTHOR)
        self.commit("README", "hello\n")
        self.git("branch", "base")
        self.allow = self.root / ".git" / "allow.txt"
        self.allow.write_text("# nothing\n")

    def git(self, *args):
        p = subprocess.run(["git", *args], check=True, capture_output=True, text=True)
        return p.stdout.strip()

    def commit(self, path, text, message="change"):
        f = self.root / path
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(text)
        self.git("add", path)
        self.git("commit", "-q", "-m", message)
        return self.git("rev-parse", "HEAD")

    def run_check(self, *args, stdin=""):
        out = io.StringIO()
        with redirect_stdout(out), redirect_stderr(out), mock.patch(
            "sys.stdin", io.StringIO(stdin)
        ):
            rc = privacy_check.main(["--base", "base", "--allowlist", str(self.allow), *args])
        return rc, out.getvalue()

    def assert_finds(self, kind, value, path="notes.md", text=None):
        self.commit(path, (text or f"x {value} y") + "\n")
        rc, out = self.run_check()
        self.assertEqual(rc, 1, out)
        self.assertIn(f"{path}: {kind}", out)
        self.assertNotIn(value, out, "a finding must not repeat the value")

    def test_clean(self):
        self.commit("a.py", "x = 1\n")
        self.assertEqual(self.run_check(), (0, ""))

    def test_mac(self):
        self.assert_finds("MAC address", MAC)

    def test_group_address_is_no_device(self):
        self.commit("a.md", ":".join(["01", "00", "5e", "00", "00", "fb"]) + "\n")
        self.assertEqual(self.run_check()[0], 0)

    def test_fingerprint(self):
        self.assert_finds("certificate fingerprint", FINGERPRINT, text=f"cert sha256={FINGERPRINT}")

    def test_colon_fingerprint(self):
        fp = ":".join(FINGERPRINT[i : i + 2] for i in range(0, 64, 2)).upper()
        self.assert_finds("certificate fingerprint", fp, text=f"SHA256 Fingerprint={fp}")

    def test_other_hash_is_fine(self):
        self.commit("a.bzl", f'sha256 = "{FINGERPRINT}"\n')
        self.assertEqual(self.run_check()[0], 0)

    def test_conversation_token_email_home(self):
        self.assert_finds("conversation id", CONVERSATION)
        self.assert_finds("key or token", TOKEN, path="t.md")
        self.assert_finds("email address", EMAIL, path="e.md")
        self.assert_finds("home path", HOME, path="h.md")

    def test_decodes_hex(self):
        record = f"wifi: joined ssid=SomeHome bssid={MAC}".encode().hex()
        self.commit("shared/testdata/vectors.txt", f"LOG|4b00{record}|x\n")
        rc, out = self.run_check()
        self.assertEqual(rc, 1)
        self.assertIn("MAC address", out)
        self.assertIn("Wi-Fi name", out)

    def test_network_data_only_in_recordings(self):
        self.commit("a.py", f'ssid = "SomeHome"  # {LAN}\n')
        self.assertEqual(self.run_check()[0], 0)
        self.assert_finds("LAN address", LAN, path="web/tests/x.fixture.ts")

    def test_later_cleanup_does_not_hide_it(self):
        self.commit("a.md", MAC + "\n")
        self.commit("a.md", "gone\n")
        rc, out = self.run_check()
        self.assertEqual(rc, 1, out)

    def test_removing_is_fine(self):
        self.commit("a.md", MAC + "\n")
        self.git("branch", "-f", "base")
        self.commit("a.md", "gone\n")
        self.assertEqual(self.run_check()[0], 0)

    def test_already_on_base(self):
        self.commit("a.md", MAC + "\n")
        self.git("branch", "-f", "base")
        self.commit("b.md", f"moved: {MAC.upper()}\n")
        self.assertEqual(self.run_check(), (0, ""))

    def test_message(self):
        self.commit("a.md", "x\n", message=f"fix\n\nseen on {MAC}")
        rc, out = self.run_check()
        self.assertEqual(rc, 1)
        self.assertIn("(commit message): MAC address", out)

    def test_new_committer_address(self):
        self.git("config", "user.email", EMAIL)
        self.commit("a.md", "x\n")
        rc, out = self.run_check()
        self.assertEqual(rc, 1)
        self.assertIn("(commit author): email address", out)
        self.assertNotIn(EMAIL, out)

    def test_word_list(self):
        words = self.root / ".git" / "privacy-words.txt"
        words.write_text("# mine\nSomebody Special\n")
        self.assert_finds("word from your list", "somebody special")

    def test_allowlist(self):
        self.allow.write_text(f"MAC address | docs/.* | {MAC}\n")
        self.commit("docs/a.md", MAC + "\n")
        self.assertEqual(self.run_check()[0], 0)
        self.assert_finds("MAC address", MAC, path="src/a.md")

    def test_allowlist_may_spell_out_its_values(self):
        rule = f"MAC address | docs/.* | {MAC}\n"
        self.allow.write_text(rule)
        self.commit("tools/privacy/allowlist.txt", rule)
        self.assertEqual(self.run_check(), (0, ""))

    def test_line_that_looks_like_a_header(self):
        self.commit("a.md", f"++ b/other {MAC}\n")
        rc, out = self.run_check()
        self.assertEqual(rc, 1)
        self.assertIn("a.md: MAC address", out)

    def test_warn_never_fails(self):
        self.commit("a.md", MAC + "\n")
        rc, out = self.run_check("--warn")
        self.assertEqual(rc, 0)
        self.assertIn("::warning title=Private data?::a.md: MAC address", out)
        self.assertEqual(self.run_check("--warn", "no-such-revision")[0], 0)

    def test_pre_push(self):
        zero = "0" * 40
        clean = self.commit("a.md", "x\n")
        bad = self.commit("a.md", MAC + "\n")
        ref = "refs/heads/x"
        self.assertEqual(self.run_check("--pre-push", stdin=f"{ref} {clean} {ref} {zero}\n")[0], 0)
        self.assertEqual(self.run_check("--pre-push", stdin=f"{ref} {bad} {ref} {zero}\n")[0], 1)
        self.assertEqual(self.run_check("--pre-push", stdin=f"(delete) {zero} {ref} {bad}\n")[0], 0)
        self.assertEqual(self.run_check("--pre-push", stdin="")[0], 0)

    def test_pre_push_blocks_if_it_cannot_run(self):
        rc, out = self.run_check("--pre-push", stdin=f"r {'1' * 40} r {'0' * 40}\n")
        self.assertEqual(rc, 2, out)

    def test_broken_allowlist_blocks(self):
        for line in ("MAC address | ( | x", "no such kind | a | b", "MAC address"):
            self.allow.write_text(line + "\n")
            self.assertEqual(self.run_check()[0], 2, line)

    def test_repository_allowlist_loads(self):
        text = Path(privacy_check.__file__).with_name("allowlist.txt").read_text()
        self.assertTrue(privacy_check.load_allowlist(text))


if __name__ == "__main__":
    sys.exit(unittest.main())
