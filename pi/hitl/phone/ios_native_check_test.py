"""Tests for ios_native_check.py: made-up checkouts on disk, no Mac, no phone."""

from __future__ import annotations

import http.server
import json
import os
import subprocess
import tempfile
import threading
import unittest

import ios_native_check as nc
import ios_reservation


def checkout(
    root: str, plugins: tuple[str, ...] = ("wss-bridge",), swift: str = "let a = 1"
) -> str:
    """A minimal checkout: web/ with package.json, the plugins (installed), ios-config."""
    web = os.path.join(root, "web")
    deps = {"@capacitor/ios": "8.5.0", "unrelated": "1.0.0"}
    for p in plugins:
        src = os.path.join(web, "native-plugins", p, "ios", "Sources", "X")
        os.makedirs(src)
        for path, text in (
            (os.path.join(src, "Plugin.swift"), swift),
            (os.path.join(web, "native-plugins", p, "Package.swift"), "// package"),
            (os.path.join(web, "native-plugins", p, "package.json"), "{}"),
        ):
            with open(path, "w") as f:
                f.write(text)
        deps[f"@splanc/{p}"] = f"link:./native-plugins/{p}"
        os.makedirs(os.path.join(web, "node_modules", "@splanc", p))
    os.makedirs(os.path.join(web, "ios-config"))
    with open(os.path.join(web, "ios-config", "apply.sh"), "w") as f:
        f.write("true\n")
    with open(os.path.join(web, "package.json"), "w") as f:
        json.dump({"dependencies": deps}, f)
    return root


class NativeCheckTests(unittest.TestCase):
    def setUp(self) -> None:
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        self.dir = td.name

    def make(self, name: str, **kw) -> str:
        return checkout(os.path.join(self.dir, name), **kw)

    def verdict(self, want: str, have: str) -> str:
        return nc.verdict("aaa111", nc.checkout_report(want)["native"], nc.checkout_report(have))

    def test_same_native_files_pass(self) -> None:
        self.assertEqual(self.verdict(self.make("a"), self.make("b")), "")

    def test_changed_swift_file_is_named_and_the_app_is_not_blamed(self) -> None:
        msg = self.verdict(self.make("a", swift="let a = 2"), self.make("b"))
        self.assertIn("web/native-plugins/wss-bridge/ios/Sources/X/Plugin.swift", msg)
        self.assertIn("web part is aaa111", msg)
        self.assertIn("This says nothing about the app", msg)

    def test_plugin_missing_in_the_checkout(self) -> None:
        msg = self.verdict(self.make("a", plugins=("midi-bridge", "wss-bridge")), self.make("b"))
        self.assertIn("package @splanc/midi-bridge (missing in the build machine's checkout)", msg)

    def test_file_only_in_the_checkout(self) -> None:
        a, b = self.make("a"), self.make("b")
        extra = os.path.join(b, "web/native-plugins/wss-bridge/ios/Sources/X/Old.swift")
        with open(extra, "w") as f:
            f.write("// removed upstream")
        self.assertIn("Old.swift (only in the build machine's checkout)", self.verdict(a, b))

    def test_plugin_not_installed(self) -> None:
        a, b = self.make("a"), self.make("b")
        os.rmdir(os.path.join(b, "web/node_modules/@splanc/wss-bridge"))
        self.assertIn("@splanc/wss-bridge (in the checkout, but not installed)", self.verdict(a, b))

    def test_files_that_do_not_reach_the_app_do_not_count(self) -> None:
        a, b = self.make("a"), self.make("b")
        os.makedirs(os.path.join(b, "web/native-plugins/wss-bridge/ios/Tests"))
        for rel in ("native-plugins/wss-bridge/ios/Tests/T.swift", "ios-config/README.md"):
            with open(os.path.join(b, "web", rel), "w") as f:
                f.write("x")
        self.assertEqual(self.verdict(a, b), "")

    def test_the_lane_brings_every_plugin(self) -> None:
        with open(ios_reservation._native_source("package.json") or "") as f:
            dirs = list(nc.plugins(json.load(f)).values())
        self.assertGreater(len(dirs), 0)
        want = nc.native_part(ios_reservation._native_source)
        for rel in nc._CONFIG_FILES:
            self.assertIn(f"web/{rel}", want)
        for d in dirs:
            swift = [k for k in want if k.startswith(f"web/native-plugins/{d}/ios/Sources/")]
            self.assertTrue(swift, f"{d}: add it to //web:ios_native_src")

    def test_long_lists_are_cut(self) -> None:
        want = {f"web/f{i}": "1" for i in range(30)}
        msg = nc.verdict("a", want, {"commit": "b", "native": {}, "not_installed": []})
        self.assertIn("and 10 more", msg)

    def test_the_report_names_the_checkouts_commit(self) -> None:
        a = self.make("a")
        self.assertEqual(nc.checkout_report(a)["commit"], "unknown")  # not a git checkout
        git = ["git", "-C", a, "-c", "user.name=t", "-c", "user.email=t@example.com"]
        try:
            subprocess.run([*git, "init", "-q"], check=True)
        except FileNotFoundError:
            self.skipTest("no git here")
        subprocess.run([*git, "commit", "-q", "--allow-empty", "-m", "x"], check=True)
        self.assertRegex(nc.checkout_report(a)["commit"], r"^[0-9a-f]{40}$")

    def test_the_build_server_says_where_the_checkout_is(self) -> None:
        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"usage\nworkspace : /somewhere/with space\ntasks     : a\n")

            def log_message(self, *_a) -> None:
                pass

        srv = http.server.HTTPServer(("127.0.0.1", 0), H)
        self.addCleanup(srv.server_close)
        t = threading.Thread(target=srv.handle_request, daemon=True)
        t.start()
        self.assertEqual(
            nc.workspace_of(f"http://127.0.0.1:{srv.server_port}"), "/somewhere/with space"
        )


if __name__ == "__main__":
    unittest.main()
