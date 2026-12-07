"""ios_build_server: the HITL app variant (its own app id, next to the real app)."""

import json
import os
import shutil
import subprocess
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

import ios_build_server as ibs

HITL_CHAIN = ["cap-sync", "hitl-driver", "device-build", "device-install", "device-launch"]

# The App target's two build configs, as `cap add ios` + ios-config write them (with
# the opt-in entitlements line), plus a package-ish config that must stay untouched.
PBXPROJ = """\
    504EC3171FED79650016851F /* Debug */ = {
      buildSettings = {
        CODE_SIGN_ENTITLEMENTS = App/App.entitlements;
        CODE_SIGN_STYLE = Automatic;
        DEVELOPMENT_TEAM = TEAMID1234;
        PRODUCT_BUNDLE_IDENTIFIER = dev.splanc.app;
        PRODUCT_NAME = "$(TARGET_NAME)";
      };
      name = Debug;
    };
    504EC3181FED79650016851F /* Release */ = {
      buildSettings = {
        CODE_SIGN_ENTITLEMENTS = App/App.entitlements;
        CODE_SIGN_STYLE = Automatic;
        PRODUCT_BUNDLE_IDENTIFIER = dev.splanc.app;
      };
      name = Release;
    };
    AAAA /* Other */ = {
      buildSettings = {
        PRODUCT_BUNDLE_IDENTIFIER = dev.splanc.app.widget;
      };
    };
"""
PLIST = "<plist><dict><key>CFBundleDisplayName</key><string>Splanc</string></dict></plist>\n"


def q(**kw):
    return {k: [v] for k, v in kw.items()}


class VariantParamsTest(unittest.TestCase):
    def resolve(self, seq, **kw):
        query = q(**kw)
        params, env = ibs._params(query), {}
        return ibs._apply_variant(query, seq, params, env), params, env

    def test_no_variant_is_the_real_app_unchanged(self):
        name, params, env = self.resolve(["cap-sync", "device-build", "device-install"])
        self.assertIsNone(name)
        self.assertEqual(params["bundle"], "dev.splanc.app")
        self.assertEqual(params["derived"], "build")
        self.assertEqual(env, {})

    def test_hitl_variant_targets_its_own_app_everywhere(self):
        name, params, env = self.resolve(HITL_CHAIN, variant="hitl", driver_query="driver=x")
        self.assertEqual(name, "hitl")
        self.assertEqual(params["bundle"], "dev.splanc.app.hitl")
        self.assertEqual(env["SPLANC_APP_VARIANT_ID"], "dev.splanc.app.hitl")
        self.assertEqual(env["SPLANC_APP_VARIANT_NAME"], "Splanc HITL")
        self.assertEqual(env["SPLANC_APP_BASE_ID"], "dev.splanc.app")
        tasks = ibs._tasks()
        build = ibs._fill(tasks["device-build"]["argv"], params)[-1]
        self.assertIn("-derivedDataPath build-hitl ", build)
        self.assertIn("products in build-hitl/", build)
        install = ibs._fill(tasks["device-install"]["argv"], params)
        self.assertEqual(install[-1], "build-hitl/Build/Products/Debug-iphoneos/App.app")
        for t in ("device-launch", "device-terminate", "device-log"):
            argv = ibs._fill(tasks[t]["argv"], params)
            self.assertIn("dev.splanc.app.hitl", argv, t)
            self.assertNotIn("dev.splanc.app", argv, t)

    def test_matching_bundle_is_accepted_a_different_one_is_not(self):
        self.resolve(["device-terminate"], variant="hitl", bundle="dev.splanc.app.hitl")
        with self.assertRaisesRegex(ValueError, "not bundle=dev.splanc.app"):
            self.resolve(["device-launch"], variant="hitl", bundle="dev.splanc.app")

    def test_unknown_variant(self):
        with self.assertRaisesRegex(ValueError, "unknown variant"):
            self.resolve(["device-build"], variant="beta")

    def test_real_app_tasks_refuse_a_variant(self):
        for chain in (
            ["tf-archive"],
            ibs.CHAINS["testflight-prebuilt"],
            ["ios-run"],
            ["ios-build"],
        ):
            with self.assertRaisesRegex(ValueError, "real-app tasks only"):
                self.resolve(chain, variant="hitl")

    def test_driver_bake_into_the_real_app_is_refused(self):
        with self.assertRaisesRegex(ValueError, "must pass variant=hitl"):
            self.resolve(HITL_CHAIN, driver_query="driver=ws://x/")
        with self.assertRaisesRegex(ValueError, "must pass variant=hitl"):
            self.resolve(["cap-sync", "device-build"], server_url="http://192.168.2.1:8000/")
        # The simulator lane (cap run, no device-build) keeps its server_url.
        self.assertIsNone(self.resolve(["cap-sync", "ios-run"], server_url="http://x/")[0])

    def test_real_app_paths_keep_the_real_project(self):
        params = ibs._params({})
        tasks = ibs._tasks()
        build = ibs._fill(tasks["device-build"]["argv"], params)[-1]
        self.assertIn("-derivedDataPath build ", build)
        install = ibs._fill(tasks["device-install"]["argv"], params)[-1]
        self.assertEqual(install, "build/Build/Products/Debug-iphoneos/App.app")
        # Every project build first undoes a variant build that was killed mid-way.
        for t in ("device-build", "ios-build", "tf-archive"):
            self.assertIn(ibs._RESTORE_VARIANT_SH, tasks[t]["argv"][-1], t)


@unittest.skipUnless(shutil.which("perl") and shutil.which("bash"), "needs perl + bash")
class VariantProjectEditTest(unittest.TestCase):
    """Runs the device-build variant preamble on a fake native project (PlistBuddy
    stubbed: it is macOS-only) and checks the edit + the restore."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.app = Path(self.tmp.name) / "App"
        (self.app / "App.xcodeproj").mkdir(parents=True)
        (self.app / "App").mkdir()
        self.pbx = self.app / "App.xcodeproj" / "project.pbxproj"
        self.plist = self.app / "App" / "Info.plist"
        self.pbx.write_text(PBXPROJ)
        self.plist.write_text(PLIST)
        self.log = Path(self.tmp.name) / "plistbuddy.log"
        stub = Path(self.tmp.name) / "PlistBuddy"
        stub.write_text(f'#!/bin/sh\nprintf "%s|" "$@" >> {self.log}\necho >> {self.log}\n')
        stub.chmod(0o755)
        self.stub = str(stub)

    def tearDown(self):
        self.tmp.cleanup()

    def run_build(self, body, variant=True):
        script = (ibs._RESTORE_VARIANT_SH + ibs._APPLY_VARIANT_SH).replace(
            "/usr/libexec/PlistBuddy", self.stub
        )
        script = ibs._fill([script], {"derived": "build-hitl"})[0]
        env = dict(os.environ)
        if variant:
            env.update(
                SPLANC_APP_BASE_ID="dev.splanc.app",
                SPLANC_APP_VARIANT_ID="dev.splanc.app.hitl",
                SPLANC_APP_VARIANT_NAME="Splanc HITL",
            )
        return subprocess.run(
            ["bash", "-c", "set -e; " + script + body],
            cwd=self.app,
            env=env,
            capture_output=True,
            text=True,
        )

    def test_edits_only_during_the_build_then_restores(self):
        # "xcodebuild" here snapshots the project it would build, then fails.
        r = self.run_build("cp App.xcodeproj/project.pbxproj seen.pbxproj; exit 65")
        self.assertEqual(r.returncode, 65, r.stderr)
        seen = (self.app / "seen.pbxproj").read_text()
        self.assertEqual(seen.count("PRODUCT_BUNDLE_IDENTIFIER = dev.splanc.app.hitl;"), 2)
        self.assertIn("PRODUCT_BUNDLE_IDENTIFIER = dev.splanc.app.widget;", seen)
        self.assertNotIn("CODE_SIGN_ENTITLEMENTS", seen)
        self.assertIn("Set :CFBundleDisplayName Splanc HITL", self.log.read_text())
        # Restored on exit, backup gone.
        self.assertEqual(self.pbx.read_text(), PBXPROJ)
        self.assertEqual(self.plist.read_text(), PLIST)
        self.assertFalse((self.app / ibs._VARIANT_BACKUP).exists())

    def test_without_a_variant_nothing_is_touched(self):
        r = self.run_build("cp App.xcodeproj/project.pbxproj seen.pbxproj", variant=False)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual((self.app / "seen.pbxproj").read_text(), PBXPROJ)
        self.assertFalse(self.log.exists())

    def test_a_killed_variant_build_is_undone_by_the_next_build(self):
        bak = self.app / ibs._VARIANT_BACKUP
        bak.mkdir(parents=True)
        (bak / "project.pbxproj").write_text(PBXPROJ)
        (bak / "Info.plist").write_text(PLIST)
        self.pbx.write_text(PBXPROJ.replace("dev.splanc.app;", "dev.splanc.app.hitl;"))
        self.plist.write_text("hitl name")
        r = self.run_build("cp App.xcodeproj/project.pbxproj seen.pbxproj", variant=False)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual((self.app / "seen.pbxproj").read_text(), PBXPROJ)
        self.assertEqual(self.plist.read_text(), PLIST)
        self.assertFalse(bak.exists())

    def test_a_project_without_the_real_app_id_fails_loudly(self):
        self.pbx.write_text(PBXPROJ.replace("dev.splanc.app;", "com.example.other;"))
        r = self.run_build("echo built")
        self.assertEqual(r.returncode, 1)
        self.assertIn("no App config has PRODUCT_BUNDLE_IDENTIFIER", r.stderr)
        self.assertNotIn("built", r.stdout)
        self.assertIn("com.example.other", self.pbx.read_text())


@unittest.skipUnless(shutil.which("node"), "needs node")
class HitlDriverScriptTest(unittest.TestCase):
    def test_restores_the_query_and_shows_a_badge(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "index.html").write_text("<html><head><title>x</title></head></html>")
            env = dict(os.environ, CAP_HITL_QUERY="driver=ws://h:9000/&ble=real")
            subprocess.run(["python3", "-c", ibs._HITL_DRIVER_PY], cwd=d, env=env, check=True)
            self.assertIn(
                '<head><script src="/hitl-driver.js"></script>', Path(d, "index.html").read_text()
            )
            js = Path(d, "hitl-driver.js").read_text()
        # Run it against a minimal DOM: the page loads before <body> exists.
        harness = (
            "let appended=null,ready=null,url=null;"
            "global.location={search:'',hash:''};"
            "global.history={state:null,replaceState:(s,t,u)=>{url=u}};"
            "global.document={body:null,createElement:()=>({style:{}}),"
            "addEventListener:(e,f)=>{ready=f}};"
            + js
            + "document.body={appendChild:(n)=>{appended=n}};ready();"
            "console.log(JSON.stringify({url,text:appended.textContent,"
            "pe:appended.style.cssText.includes('pointer-events:none')}));"
        )
        out = subprocess.run(["node", "-e", harness], capture_output=True, text=True, check=True)
        got = json.loads(out.stdout)
        self.assertEqual(got["url"], "/?driver=ws://h:9000/&ble=real")
        self.assertEqual(got["text"], "HITL test build")
        self.assertTrue(got["pe"])


class TasksEndpointTest(unittest.TestCase):
    """The HITL client checks /tasks for the variant before it builds anything, and a
    refused request is a 400 before any task runs."""

    @classmethod
    def setUpClass(cls):
        ibs.CFG.update(workspace=tempfile.mkdtemp(), token=None)
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), ibs.Handler)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        shutil.rmtree(ibs.CFG["workspace"], ignore_errors=True)

    def test_tasks_lists_the_hitl_variant(self):
        with urllib.request.urlopen(self.base + "/tasks") as r:
            v = json.load(r)["variants"]["hitl"]
        self.assertEqual(v["bundle"], "dev.splanc.app.hitl")

    def test_refused_requests_are_400(self):
        for query in (
            {"task": ",".join(HITL_CHAIN), "driver_query": "driver=x"},
            {"task": "testflight-prebuilt", "variant": "hitl"},
            {"task": "device-terminate", "variant": "nope"},
        ):
            url = f"{self.base}/run?{urllib.parse.urlencode(query)}"
            with self.assertRaises(urllib.error.HTTPError) as cm:
                urllib.request.urlopen(urllib.request.Request(url, method="POST"))
            self.assertEqual(cm.exception.code, 400, query)


if __name__ == "__main__":
    unittest.main()
