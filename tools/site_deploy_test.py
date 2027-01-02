"""site_deploy.py against a made-up site and GitHub, and where the workflows call it."""

import json
import os
import re
import unittest

import site_deploy as sd


class World:
    """A site that serves `old` until `builds` deploys started, then `new` after `takes` s."""

    def __init__(self, old, new, part="agent", takes=100, builds=1, status=204):
        self.t, self.starts = 0.0, []
        self.old, self.new, self.part = old, new, part
        self.takes, self.builds, self.status = takes, builds, status

    def request(self, method, url, token=None, body=None):
        if method == "POST":
            assert url == sd.WORKFLOW + "/dispatches" and body == {"ref": "main"}
            assert token == "tok"
            if self.status == 204:
                self.starts.append(self.t)
            return self.status, b"no such thing"
        assert token is None, "the site never gets the token"
        live = len(self.starts) >= self.builds and self.t >= self.starts[-1] + self.takes
        tag = self.new if live else self.old
        if tag is None:
            return 404, b"<html>"
        if self.part == "app":
            assert "/app/deployment.json?" in url
            return 200, json.dumps({"tag": tag}).encode()
        assert "/agent/latest.json?" in url
        return 200, json.dumps({"source": {"release": tag}}).encode()

    def run(self, tag, wait=900, token="tok"):
        def sleep(s):
            self.t += s

        said = []
        sd.deploy(tag, token, wait, self.request, lambda: self.t, sleep, said.append)
        return said


class Deploy(unittest.TestCase):
    def test_a_firmware_release(self):
        w = World("firmware-v1.19.5", "firmware-v1.20.0")
        self.assertIn("serves firmware-v1.20.0", w.run("firmware-v1.20.0")[-1])
        self.assertEqual(len(w.starts), 1)

    def test_an_app_release(self):
        w = World("app-v1.25.0", "app-v1.25.1", part="app")
        self.assertIn("serves app-v1.25.1", w.run("app-v1.25.1")[-1])

    def test_an_agent_release_follows_the_firmware_it_belongs_to(self):
        w = World("firmware-v1.20.0", "agent-v1.20.1")
        self.assertIn("serves agent-v1.20.1", w.run("agent-v1.20.1")[-1])

    def test_something_newer_is_fine_too(self):
        w = World("firmware-v1.19.5", "agent-v1.20.10")
        self.assertIn("agent-v1.20.10", w.run("firmware-v1.20.9")[-1])

    def test_a_deploy_that_missed_the_release_is_started_once_more(self):
        w = World("firmware-v1.19.5", "firmware-v1.20.0", builds=2)
        w.run("firmware-v1.20.0")
        self.assertEqual(len(w.starts), 2)

    def test_a_site_that_keeps_the_old_version_fails(self):
        w = World("firmware-v1.19.5", "firmware-v1.20.0", builds=3)
        with self.assertRaisesRegex(sd.Failed, "still serves firmware-v1.19.5"):
            w.run("firmware-v1.20.0")
        self.assertEqual(len(w.starts), 2)

    def test_a_site_without_the_file_fails(self):
        with self.assertRaisesRegex(sd.Failed, "nothing readable"):
            World(None, None).run("firmware-v1.20.0")

    def test_no_token_fails_before_anything_is_asked(self):
        w = World("firmware-v1.19.5", "firmware-v1.20.0")
        with self.assertRaisesRegex(sd.Failed, "SPLANC_IO_DISPATCH_TOKEN is not set"):
            w.run("firmware-v1.20.0", token="")
        self.assertEqual(w.starts, [])

    def test_a_refused_start_fails(self):
        with self.assertRaisesRegex(sd.Failed, "HTTP 403"):
            World("firmware-v1.19.5", None, status=403).run("firmware-v1.20.0")

    def test_other_tags_are_refused(self):
        for tag in ("pi-v1.0.0", "firmware-v1.20", "firmware-v1.20.0-rc1", "", "app-v1.2.3\n"):
            with self.assertRaises(sd.Failed):
                sd.parse(tag)

    def test_a_pinned_app_names_no_release(self):
        self.assertEqual(sd.served_tag("app", {"tag": None, "revision": "abc"}), "")
        self.assertEqual(sd.served_tag("agent", {"source": None}), "")


class Newest(unittest.TestCase):
    def test_the_highest_open_version_with_a_bundle(self):
        def rel(tag, draft=False, pre=False, files=("splanc-agent-1.tgz",)):
            assets = [{"name": n} for n in files]
            return {"tag_name": tag, "draft": draft, "prerelease": pre, "assets": assets}

        rows = [
            rel("firmware-v1.9.0"),
            rel("agent-v1.10.1"),
            rel("firmware-v1.10.0"),
            rel("app-v9.0.0"),
            rel("agent-v2.0.0", pre=True),
            rel("firmware-v3.0.0", draft=True),
            rel("firmware-v4.0.0", files=("splanc-agent-4.0.0.tgz.sha256",)),
        ]
        self.assertEqual(
            sd.newest("t", lambda *a: (200, json.dumps(rows).encode())), "agent-v1.10.1"
        )
        with self.assertRaises(sd.Failed):
            sd.newest("t", lambda *a: (200, b"[]"))
        with self.assertRaises(sd.Failed):
            sd.newest("t", lambda *a: (502, b""))


class Workflows(unittest.TestCase):
    """The text of the two workflows: each kind of release has its start."""

    def setUp(self):
        d = os.environ.get("WORKFLOWS") or os.path.join(
            os.path.dirname(os.path.abspath(__file__)), "..", ".github", "workflows"
        )
        self.text = {}
        for n in ("release.yaml", "site-deploy.yaml", "open-release.yaml"):
            with open(os.path.join(d, n)) as f:
                self.text[n] = re.sub(r"(?m)^\s*#.*$", "", f.read())

    def test_opening_a_release_starts_it(self):
        t = self.text["site-deploy.yaml"]
        # `released`, not `published`: an agent release is a prerelease until it is opened.
        self.assertRegex(t, r"release:\n\s+types: \[released\]")
        for kind in ("firmware-v", "agent-v"):
            self.assertIn(f"startsWith(github.event.release.tag_name, '{kind}')", t)
        self.assertIn('python3 tools/site_deploy.py "$RELEASE"', t)

    def test_opening_an_agent_release_by_workflow_starts_it(self):
        # GitHub starts no `release` workflow for what a job does with GITHUB_TOKEN.
        name = re.search(r"(?m)^name: (.+)$", self.text["open-release.yaml"])[1]
        t = self.text["site-deploy.yaml"]
        self.assertRegex(t, rf"workflow_run:\n\s+workflows: \[{re.escape(name)}\]\n")
        self.assertIn("github.event.workflow_run.conclusion == 'success'", t)
        self.assertIn("python3 tools/site_deploy.py --newest --if-needed", t)

    def test_an_app_release_starts_it(self):
        job = self.text["release.yaml"].split("\n  splanc_io:\n", 1)[1]
        self.assertIn("startsWith(github.ref, 'refs/tags/app-v')", job)
        self.assertIn('python3 tools/site_deploy.py "$GITHUB_REF_NAME"', job)


if __name__ == "__main__":
    unittest.main()
