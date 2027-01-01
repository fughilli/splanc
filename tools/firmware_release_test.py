"""firmware_release.py against a stand-in for GitHub's API, and the rule that no job
publishes a firmware release. No network, no token, no signing key."""

import contextlib
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import textwrap
import unittest
import urllib.error

import firmware_release as fr

TAG, SHA = "firmware-v1.20.0", "a" * 40


class FakeGitHub:
    """The release calls the tool may make. Anything else, above all changing or deleting
    something, fails the test."""

    def __init__(self):
        self.rows, self.blobs, self.writes, self.next = [], {}, [], 1
        self.hide = 0  # list calls that don't show the draft yet
        self.late_digest = False
        self.api = fr.GitHub("o/r", "secret", self.open)

    def add(self, tag=TAG, draft=True, files=None, name=None, target=SHA):
        r = {"id": self.next, "tag_name": tag, "name": name or tag, "draft": draft}
        r |= {"target_commitish": target, "assets": []}
        r["upload_url"] = f"https://uploads.test/{self.next}/assets{{?name,label}}"
        self.next += 1
        self.rows.append(r)
        for n, data in (files or {}).items():
            self.asset(r, n, data)
        return r

    def asset(self, r, name, data):
        a = {"id": self.next, "name": name, "state": "uploaded"}
        a["url"] = f"https://api.github.com/repos/o/r/releases/assets/{self.next}"
        a["digest"] = "sha256:" + hashlib.sha256(data).hexdigest()
        self.blobs[a["url"]] = data
        self.next += 1
        r["assets"].append(a)
        return a

    def open(self, req, timeout):
        assert req.unredirected_hdrs["Authorization"] == "Bearer secret"
        assert "Authorization" not in req.headers
        url, m = req.full_url, req.get_method()
        base = "https://api.github.com/repos/o/r/releases"
        if m == "GET" and url.startswith(base + "?"):
            page = int(url.rsplit("=", 1)[1])
            rows = [r for r in self.rows if not (self.hide and r["draft"])]
            self.hide = max(0, self.hide - 1)
            out = rows[(page - 1) * 100 : page * 100]
        elif m == "GET" and url in self.blobs:
            if req.get_header("Accept") == "application/octet-stream":
                return io.BytesIO(self.blobs[url])
            out = next(a for r in self.rows for a in r["assets"] if a["url"] == url)
        elif m == "POST" and url == base:
            f = json.loads(req.data)
            assert f["draft"] is True, "a release must be made as a draft"
            self.writes.append("create")
            out = self.add(f["tag_name"], True, target=f["target_commitish"])
        elif m == "POST" and url.startswith("https://uploads.test/"):
            r = next(r for r in self.rows if f"/{r['id']}/assets" in url)
            assert r["draft"], "upload onto a published release"
            data = req.data.read()
            assert int(req.get_header("Content-length")) == len(data)
            name = url.rsplit("name=", 1)[1]
            self.writes.append(name)
            out = dict(self.asset(r, name, data))
            if self.late_digest:
                out["digest"] = None
        else:
            raise AssertionError(f"the tool must not do this: {m} {url}")
        return io.BytesIO(json.dumps(out).encode())


class Case(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.dir, self.gh, self.waits = d.name, FakeGitHub(), []

    def files(self, **kw):
        out = []
        for n, data in kw.items():
            p = os.path.join(self.dir, n)
            with open(p, "wb") as f:
                f.write(data)
            out.append(p)
        return out

    def stage(self, files, target=SHA):
        with contextlib.redirect_stdout(io.StringIO()):
            return fr.stage(self.gh.api, TAG, files, target, self.waits.append)

    def refused(self, text, fn, *a, **kw):
        before = list(self.gh.writes)
        with self.assertRaisesRegex(fr.Refused, text):
            fn(*a, **kw)
        self.assertEqual(self.gh.writes, before, "a refusal must leave GitHub alone")


class Stage(Case):
    def test_both_jobs_end_on_one_draft(self):
        self.stage(self.files(ota=b"signed", tar=b"bundle"))
        self.stage(self.files(max=b"image"), target=None)
        (r,) = self.gh.rows
        self.assertTrue(r["draft"])
        self.assertEqual(r["target_commitish"], SHA)
        self.assertEqual({a["name"] for a in r["assets"]}, {"ota", "tar", "max"})

    def test_a_rerun_with_the_same_files_changes_nothing(self):
        fs = self.files(ota=b"signed", tar=b"bundle")
        self.stage(fs)
        before = list(self.gh.writes)
        self.stage(fs)
        self.assertEqual(self.gh.writes, before)

    def test_a_rerun_with_one_different_file_uploads_nothing(self):
        self.stage(self.files(ota=b"signed"))
        fs = self.files(new=b"n", ota=b"signed again")
        self.refused("ota on the draft differ", self.stage, fs)

    def test_a_published_release_is_never_touched(self):
        self.gh.add(draft=False, files={"ota": b"signed"})
        self.refused("already published", self.stage, self.files(ota=b"signed"))
        self.refused("already published", self.stage, self.files(max=b"i"), target=None)

    def test_two_drafts_or_a_wrong_one_are_refused(self):
        fs = self.files(ota=b"s")
        self.gh.add(target="main")
        self.refused("set to main", self.stage, fs)
        self.gh.add()
        self.refused("2 releases or drafts", self.stage, fs)
        self.gh.rows = []
        self.gh.add("untagged-0a", name=TAG)
        self.refused("not set to that tag", self.stage, fs)

    def test_an_unfinished_upload_is_refused(self):
        r = self.gh.add(files={"ota": b"half"})
        r["assets"][0]["state"] = "starter"
        self.refused("incomplete", self.stage, self.files(ota=b"signed"))

    def test_the_max_job_waits_for_the_draft_but_never_makes_one(self):
        self.gh.add()
        self.gh.hide = 2
        self.stage(self.files(max=b"image"), target=None)
        self.assertEqual(len(self.waits), 2)
        self.gh.rows = []
        self.refused("no draft", self.stage, self.files(max=b"image"), target=None)

    def test_a_checksum_that_comes_late(self):
        self.gh.late_digest = True
        self.stage(self.files(ota=b"signed"))
        self.assertEqual(len(self.waits), 1)

    def test_the_draft_is_found_behind_a_hundred_releases(self):
        for i in range(120):
            self.gh.add(f"app-v1.0.{i}", draft=False)
        self.gh.add()
        self.stage(self.files(ota=b"s"))
        self.assertNotIn("create", self.gh.writes)

    def test_only_firmware_tags(self):
        self.refused("not a firmware", fr.stage, self.gh.api, "app-v1.0.0", self.files(a=b""), SHA)


class FetchAndCheck(Case):
    def test_the_tested_files_are_the_ones_on_the_release(self):
        r = self.gh.add(files={"a.ota": b"signed", "b.tar": b"bundle"})
        out = os.path.join(self.dir, "out")
        fr.fetch(self.gh.api, TAG, out)
        sums = os.path.join(out, fr.SUMS)
        with open(os.path.join(out, "a.ota"), "rb") as f:
            self.assertEqual(f.read(), b"signed")
        self.assertEqual(fr.check(self.gh.api, TAG, sums), "draft")
        r["draft"] = False
        self.assertEqual(fr.check(self.gh.api, TAG, sums), "published")
        self.gh.asset(r, "c", b"added later")
        self.refused("not the tested files: c", fr.check, self.gh.api, TAG, sums)
        self.refused("not empty", fr.fetch, self.gh.api, TAG, out)

    def test_a_broken_download(self):
        r = self.gh.add(files={"a": b"signed"})
        self.gh.blobs[r["assets"][0]["url"]] = b"sign"
        self.refused("doesn't match", fr.fetch, self.gh.api, TAG, os.path.join(self.dir, "o"))


class NewestPublished(Case):
    def test_drafts_are_passed_over(self):
        self.gh.add("firmware-v1.20.0")
        self.gh.add("firmware-v1.19.5", draft=False)
        tags = ["firmware-v1.20.0", "firmware-v1.19.6", "firmware-v1.19.5"]
        self.assertEqual(fr.newest_published(self.gh.api, tags), "firmware-v1.19.5")
        self.assertEqual(fr.newest_published(self.gh.api, tags[:2]), "")

    def test_an_error_is_not_taken_for_unpublished(self):
        def down(req, timeout):
            raise urllib.error.HTTPError(req.full_url, 503, "down", {}, None)

        with self.assertRaises(urllib.error.HTTPError):
            fr.main(["newest-published", TAG], fr.GitHub("o/r", "t", down))


class CommandLine(Case):
    def test_a_refusal_fails_the_job(self):
        self.gh.add(draft=False)
        args = ["stage", "--tag", TAG, "--existing", *self.files(max=b"i")]
        with contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(fr.main(args, self.gh.api), 1)
        self.assertIn("::error::", err.getvalue())


def jobs(text):
    """Job name -> its lines without comments (GitHub's workflow layout: two spaces)."""
    body = re.sub(r"(?m)^\s*#.*$", "", text.split("\njobs:\n", 1)[1])
    parts = re.split(r"(?m)^  ([\w-]+):\n", body)
    return dict(zip(parts[1::2], parts[2::2]))


class Workflows(unittest.TestCase):
    def setUp(self):
        self.dir = os.environ.get("WORKFLOWS") or os.path.join(
            os.path.dirname(os.path.abspath(__file__)), "..", ".github", "workflows"
        )

    def test_the_firmware_jobs_only_fill_a_draft(self):
        with open(os.path.join(self.dir, "release.yaml")) as f:
            js = jobs(f.read())
        firmware = {n for n, b in js.items() if "refs/tags/firmware-v" in b.split("steps:")[0]}
        self.assertEqual(firmware, {"firmware", "max"})
        for n in firmware:
            self.assertEqual(js[n].count("firmware_release.py stage"), 1, n)
            # The step's pipe must not hide a refusal.
            self.assertRegex(
                js[n],
                r"set -euo pipefail\n\s+shopt -s failglob\n(?:\s+(?:FILES|if ).*\n|\s*\n)*\s+python3 tools/firm",
            )
            for other in ("action-gh-release", "gh release", "gh api", "release_clips"):
                self.assertNotIn(other, js[n], n)

    def upload(self, job, built, in_repo=()):
        """Run the job's upload step as it stands in the workflow, in a directory with the
        files `built` in _assets/. Returns its exit code and the files it passed on."""
        with open(os.path.join(self.dir, "release.yaml")) as f:
            step = jobs(f.read())[job].split("draft release\n", 1)[1]
        script = textwrap.dedent(step.split("run: |\n", 1)[1].split("\n      - ", 1)[0])
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, "bin"))
            for name in [f"_assets/{n}" for n in built] + list(in_repo):
                os.makedirs(os.path.dirname(os.path.join(d, name)), exist_ok=True)
                with open(os.path.join(d, name), "wb") as f:
                    f.write(b"x")
            stub = os.path.join(d, "bin", "python3")  # fails on a missing file, as `stage` does
            with open(stub, "w") as f:
                f.write(
                    "#!/bin/bash\n"
                    'for a in "$@"; do case "$a" in _assets/*)\n'
                    '  [ -f "$a" ] || exit 1; echo "$a" >> passed;; esac; done\n'
                )
            os.chmod(stub, 0o755)
            env = {
                "PATH": os.path.join(d, "bin") + ":" + os.environ.get("PATH", "/usr/bin:/bin"),
                "GITHUB_REF_NAME": TAG,
                "GITHUB_SHA": SHA,
                "GITHUB_STEP_SUMMARY": os.path.join(d, "summary"),
            }
            p = subprocess.run(["bash", "-e", "-c", script], cwd=d, env=env, capture_output=True)
            passed = os.path.join(d, "passed")
            if not os.path.exists(passed):
                return p.returncode, set()
            with open(passed) as f:
                return p.returncode, {os.path.basename(x) for x in f.read().split()}

    def test_the_upload_step_takes_what_the_job_built(self):
        built = {"c6.tar", "c6.ota", "p4.tar", "p4.ota", "agent.tgz", "agent.tgz.sha256"}
        self.assertEqual(self.upload("firmware", built), (0, built))
        # After a key rotation the record has to go along; without it the step fails.
        rotated, record = ["firmware/ota/keys/epoch.bin"], {"key-epoch.bin"}
        self.assertEqual(self.upload("firmware", built | record, rotated), (0, built | record))
        self.assertNotEqual(self.upload("firmware", built, rotated)[0], 0)
        image = {"max-pi3.nixclosure", "max-pi3.manifest"}
        self.assertEqual(self.upload("max", image), (0, image))

    def test_the_upload_step_stops_when_a_kind_of_file_is_missing(self):
        for job, built in (
            ("firmware", {"c6.tar", "c6.ota", "agent.tgz", "agent.tgz.sha256"}),
            ("max", {"max-pi3.nixclosure", "max-pi3.manifest"}),
        ):
            self.assertEqual(self.upload(job, built), (0, built))
            for gone in built:
                code, passed = self.upload(job, built - {gone})
                self.assertNotEqual(code, 0, gone)
                self.assertEqual(passed, set(), "nothing may be uploaded")

    def test_no_workflow_publishes_a_draft(self):
        for n in sorted(os.listdir(self.dir)):
            with open(os.path.join(self.dir, n)) as f:
                text = f.read()
            for w in ("--draft=false", "draft=false", '"draft": false', "draft: false"):
                self.assertNotIn(w, text, n)


if __name__ == "__main__":
    sys.exit(unittest.main())
