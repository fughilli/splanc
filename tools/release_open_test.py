"""release_open.py against a stand-in for GitHub's API, and the workflows' own publishing
steps with a stand-in for `gh`: a tag offers nothing to users. No network, no token."""

import contextlib
import hashlib
import io
import json
import os
import re
import subprocess
import tempfile
import textwrap
import unittest
import urllib.error

import release_open as ro
from splanc_image import nixcache as nc

KEY = "k-1:" + "A" * 43 + "="
HASH = "0" * 31 + "{}"
API = "https://api.github.com/repos/o/r/releases"


class FakeGitHub:
    """Only the calls the tool may make; anything else fails the test."""

    def __init__(self):
        self.rows, self.blobs, self.writes, self.next = [], {}, [], 1
        self.failures = 0  # uploads that fail first
        self.api = ro.GitHub("o/r", "secret", self.open)

    def add(self, tag, files, prerelease=True, draft=False):
        r = {"id": self.next, "tag_name": tag, "prerelease": prerelease, "draft": draft}
        r |= {"assets": [], "upload_url": f"https://uploads.test/{self.next}/assets{{?name}}"}
        self.next += 1
        self.rows.append(r)
        for n, data in files.items():
            self.asset(r, n, data)
        return r

    def asset(self, r, name, data):
        assert name not in [a["name"] for a in r["assets"]], "GitHub refuses a second one"
        url = f"{API}/assets/{self.next}"
        digest = "sha256:" + hashlib.sha256(data).hexdigest()
        a = {"id": self.next, "name": name, "state": "uploaded", "url": url}
        r["assets"].append(a | {"digest": digest, "size": len(data)})
        self.blobs[url] = data
        self.next += 1

    def text(self, tag, name):
        r = next(r for r in self.rows if r["tag_name"] == tag)
        return next((self.blobs[a["url"]] for a in r["assets"] if a["name"] == name), None)

    def open(self, req, timeout):
        url, m, out = req.full_url, req.get_method(), None
        by_id = next((r for r in self.rows if url == f"{API}/{r['id']}"), None)
        if m == "GET" and url.startswith(API + "?"):
            out = self.rows
        elif m == "GET" and by_id:
            out = by_id
        elif m == "GET" and url in self.blobs:
            return io.BytesIO(self.blobs[url])
        elif m == "PATCH" and by_id:
            change = json.loads(req.data)
            assert change == {"prerelease": False, "make_latest": "false"}, change
            by_id["prerelease"] = False
            self.writes.append(f"open {by_id['tag_name']}")
            out = by_id
        elif m == "DELETE" and url in self.blobs:
            r = next(r for r in self.rows if any(a["url"] == url for a in r["assets"]))
            assert r["tag_name"] == ro.CHANNEL, "only the channel's files may be replaced"
            r["assets"] = [a for a in r["assets"] if a["url"] != url]
            return io.BytesIO(b"")
        elif m == "POST" and url.startswith("https://uploads.test/"):
            r = next(r for r in self.rows if f"/{r['id']}/assets" in url)
            assert r["tag_name"] == ro.CHANNEL, "only the channel gets files"
            if self.failures:
                self.failures -= 1
                raise urllib.error.HTTPError(url, 502, "bad gateway", {}, None)
            name = url.rsplit("name=", 1)[1]
            self.asset(r, name, req.data)
            self.writes.append(f"channel {name}")
            out = r["assets"][-1]
        else:
            raise AssertionError(f"the tool must not do this: {m} {url}")
        return io.BytesIO(json.dumps(out).encode())


def narinfo(i, key="k-1"):
    store = f"/nix/store/{HASH.format(i)}-nixos-system"
    return nc.parse_narinfo(
        f"StorePath: {store}\nURL: nar/{'1' * 51}{i}.nar.zst\nCompression: zstd\n"
        f"FileHash: sha256:{'1' * 52}\nFileSize: 3\nNarHash: sha256:{'1' * 52}\nNarSize: 9\n"
        f"References: \nSig: {key}:{'A' * 86}==\n"
    )


class Case(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.dir, self.gh = d.name, FakeGitHub()
        self.keys = os.path.join(d.name, "keys")
        with open(self.keys, "w") as f:
            f.write(KEY + "\n")

    def agent(self, version, **kw):
        name, data = f"splanc-agent-{version}.tgz", version.encode()
        sums = f"{hashlib.sha256(data).hexdigest()}  {name}\n".encode()
        return self.gh.add(f"agent-v{version}", {name: data, name + ".sha256": sums}, **kw)

    def bridge(self, version, key="k-1", without=(), **kw):
        images = [f"splanc-bridge-{b}-{version}.img.zst" for b in ro.BOARDS]
        files = {n: b"i" for i in images for n in (i, i + ".sha256")}
        self.gh.add(f"pi-bridge-v{version}", files, **kw)
        tag, system = f"pi-bridge-ota-v{version}", {}
        for i, b in enumerate(ro.BOARDS, 1):
            ni = narinfo(i, key)
            system[ni.nar_file] = b"nar"
            system[f"bridge-system-{b}-{version}.json"] = nc.render_manifest(
                b, version, ni.store_path, f"https://github.com/o/r/releases/download/{tag}", [ni]
            )
        self.gh.add(tag, {n: d for n, d in system.items() if n not in without})

    def channel(self):
        return self.gh.add(
            ro.CHANNEL, {f"bridge-system-{b}.json": b'{"version": "1.4.0"}' for b in ro.BOARDS}
        )

    def versions(self):
        names = [f"bridge-system-{b}.json" for b in ro.BOARDS]
        return {json.loads(self.gh.text(ro.CHANNEL, n))["version"] for n in names}

    def run_tool(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = ro.main([*args, "--repo", "o/r", "--keys", self.keys], self.gh.api)
        return code, out.getvalue() + err.getvalue()

    def shown(self, tag):
        code, out = self.run_tool("show", "--tag", tag)
        self.assertEqual(code, 0, out)
        self.assertEqual(self.gh.writes, [], "show only reads")
        return re.search(r"fingerprint (\w{64})", out)[1]

    def refused(self, text, *args):
        before = list(self.gh.writes)
        code, out = self.run_tool(*args)
        self.assertEqual(code, 1, out)
        self.assertRegex(out, text)
        self.assertEqual(self.gh.writes, before, "a refusal must leave GitHub alone")


class Agent(Case):
    def test_opens_the_tested_files(self):
        self.agent("1.19.5", prerelease=False)
        self.agent("1.20.1")
        args = ["open", "--tag", "agent-v1.20.1", "--fingerprint", self.shown("agent-v1.20.1")]
        self.assertIn("would clear", self.run_tool(*args, "--dry-run")[1])
        self.assertEqual(self.gh.writes, [])
        self.assertEqual(self.run_tool(*args)[0], 0)
        self.assertEqual(self.gh.writes, ["open agent-v1.20.1"])
        self.assertEqual(self.run_tool(*args)[0], 0)  # again: nothing left to do
        self.assertEqual(self.gh.writes, ["open agent-v1.20.1"])

    def test_refuses(self):
        r = self.agent("1.20.1")
        tag = ["--tag", "agent-v1.20.1"]
        self.refused("not the tested files", "open", *tag, "--fingerprint", "0" * 64)
        newer = self.agent("1.20.2", prerelease=False)
        self.refused("already offers", "show", *tag)
        self.gh.rows.remove(newer)
        r["draft"] = True
        self.refused("is a draft", "show", *tag)
        r["draft"] = False
        r["assets"].pop()
        self.refused("lacks", "show", *tag)
        for other in ("firmware-v1.20.0", "agent-v1.20", "pi-bridge-ota-v1.5.0"):
            self.refused("is not an", "show", "--tag", other)


class Bridge(Case):
    TAG = ["--tag", "pi-bridge-v1.5.0"]

    def test_opens_image_and_channel_and_goes_back(self):
        self.bridge("1.4.0", prerelease=False)
        self.bridge("1.5.0")
        self.channel()
        want = self.shown("pi-bridge-v1.5.0")
        args = ["open", *self.TAG, "--fingerprint", want]
        self.assertIn("would point", self.run_tool(*args, "--dry-run")[1])
        self.assertEqual((self.gh.writes, self.versions()), ([], {"1.4.0"}))
        self.assertEqual(self.run_tool(*args)[0], 0)
        self.assertEqual(self.gh.writes[0], "open pi-bridge-v1.5.0")
        self.assertEqual((len(self.gh.writes), self.versions()), (5, {"1.5.0"}))
        self.assertEqual(self.run_tool(*args)[0], 0)
        self.assertEqual(len(self.gh.writes), 5, "the same files aren't put there twice")
        old = re.search(r"\w{64}", self.run_tool("show", "--tag", "pi-bridge-v1.4.0")[1])[0]
        back = self.run_tool("open", "--tag", "pi-bridge-v1.4.0", "--fingerprint", old)
        self.assertEqual((back[0], self.versions()), (0, {"1.4.0"}))

    def test_the_channel_file_is_what_a_bridge_reads(self):
        self.bridge("1.5.0")
        self.channel()
        self.run_tool("open", *self.TAG, "--fingerprint", self.shown("pi-bridge-v1.5.0"))
        ptr = nc.parse_pointer(self.gh.text(ro.CHANNEL, "bridge-system-pi3.json"))
        name = ptr.manifest_url.removeprefix(
            "https://github.com/o/r/releases/download/pi-bridge-ota-v1.5.0/"
        )
        manifest = self.gh.text("pi-bridge-ota-v1.5.0", name)
        self.assertEqual(ptr.manifest_sha256, hashlib.sha256(manifest).hexdigest())
        self.assertEqual(nc.parse_manifest(manifest).toplevel, ptr.toplevel)

    def test_an_upload_that_fails_is_tried_again_and_else_reported(self):
        self.bridge("1.5.0")
        self.channel()
        want, waits = self.shown("pi-bridge-v1.5.0"), []
        args = (self.gh.api, "pi-bridge-v1.5.0", want, self.keys, False, waits.append)
        with contextlib.redirect_stdout(io.StringIO()):
            self.gh.failures = 2
            ro.open_release(*args)
            self.assertEqual((self.versions(), len(waits)), ({"1.5.0"}, 2))
            self.gh.rows.pop()
            self.channel()
            self.gh.failures = 99
            with self.assertRaisesRegex(ro.Refused, "MISSING from the channel"):
                ro.open_release(*args)

    def test_refuses(self):
        for kw, text in (
            ({"key": "other-1"}, "no release signature"),
            ({"without": ["1" * 51 + "2.nar.zst"]}, "missing or has the wrong size"),
            ({"without": ["bridge-system-pi5-1.5.0.json"]}, "lacks bridge-system-pi5"),
        ):
            with self.subTest(text):
                self.gh.rows = []
                self.channel()
                self.bridge("1.5.0", **kw)
                self.refused(text, "show", *self.TAG)


WORKFLOWS = os.environ.get("WORKFLOWS") or os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", ".github", "workflows"
)


def step(workflow, name):
    """The step's lines, as they stand in the workflow."""
    with open(os.path.join(WORKFLOWS, workflow)) as f:
        text = f.read()
    assert text.count(f"- name: {name}\n") == 1, name
    return re.split(r"\n(?:      - |  \S)", text.split(f"- name: {name}\n", 1)[1], maxsplit=1)[0]


class Workflows(unittest.TestCase):
    """The shell of the publishing steps, run with a `gh` that writes down its calls."""

    def sh(self, workflow, name, files=(), there=(), **env):
        script = textwrap.dedent(step(workflow, name).split("run: |\n", 1)[1])
        with tempfile.TemporaryDirectory() as d:
            for n in files:
                os.makedirs(os.path.dirname(os.path.join(d, n)), exist_ok=True)
                with open(os.path.join(d, n), "w") as f:
                    f.write("x")
            os.makedirs(os.path.join(d, "bin"))
            gh = os.path.join(d, "bin", "gh")
            with open(gh, "w") as f:
                f.write(
                    '#!/bin/bash\necho "$*" >> "$LOG"\n'
                    'case "$1 $2" in\n'
                    '  "release view") grep -qxF "$3" <<<"$THERE" ;;\n'
                    '  "api --paginate") echo "$THERE" ;;\n'
                    "esac\n"
                )
            os.chmod(gh, 0o755)
            log = os.path.join(d, "log")
            env |= {"LOG": log, "THERE": "\n".join(there), "GITHUB_REPOSITORY": "o/r"}
            env |= {"PATH": f"{d}/bin:" + os.environ.get("PATH", "/usr/bin:/bin"), "REPO": "o/r"}
            env |= {"GITHUB_STEP_SUMMARY": os.path.join(d, "summary"), "GITHUB_SHA": "a" * 40}
            p = subprocess.run(
                ["bash", "-e", "-c", script], cwd=d, env=env, capture_output=True, text=True
            )
            calls = []
            if os.path.exists(log):
                with open(log) as f:
                    calls = f.read().splitlines()
            return p.returncode, calls, p.stdout + p.stderr

    def test_an_agent_tag_makes_a_prerelease_once(self):
        publish = step("release.yaml", "Publish the prerelease")
        self.assertRegex(publish, r"\n\s+prerelease: true\n")
        self.assertRegex(publish, r"\n\s+make_latest: false\n")
        for there, code in ((["agent-v1.20.10"], 0), (["agent-v1.20.10", "agent-v1.20.1"], 1)):
            name = "Refuse a tag that already has a release"
            got = self.sh("release.yaml", name, there=there, GITHUB_REF_NAME="agent-v1.20.1")
            self.assertEqual(got[0], code, got)

    def test_a_bridge_tag_makes_prereleases_and_leaves_the_channel_alone(self):
        name = "Create the release (if needed) and upload, with retries"
        env = {"TAG": "pi-bridge-v1.5.0", "VERSION": "1.5.0"}
        code, calls, out = self.sh("pi-bridge-image.yml", name, ["assets/a.img.zst"], **env)
        self.assertEqual(code, 0, out)
        made = [c for c in calls if c.startswith("release create")]
        self.assertEqual(len(made), 1)
        self.assertIn("release create pi-bridge-v1.5.0 ", made[0])
        self.assertIn(" --prerelease --latest=false ", made[0])

        name = "Publish the OTA release (not on the channel yet)"
        files = ["ota/1.nar.zst"] + [f"ota/bridge-system-{b}-1.5.0.json" for b in ro.BOARDS]
        code, calls, out = self.sh("pi-bridge-image.yml", name, files, VERSION="1.5.0")
        self.assertEqual(code, 0, out)
        self.assertEqual({c.split()[2] for c in calls}, {"pi-bridge-ota-v1.5.0"})
        self.assertIn(" --prerelease ", next(c for c in calls if "release create" in c))
        sent = " ".join(c for c in calls if "release upload" in c)
        for f in files:
            self.assertIn(f, sent)

    def test_opening_is_started_by_hand_only(self):
        with open(os.path.join(WORKFLOWS, "open-release.yaml")) as f:
            text = f.read()
        on = text.split("\non:\n", 1)[1].split("\npermissions:", 1)[0]
        self.assertEqual(re.findall(r"(?m)^  (\w+):", on), ["workflow_dispatch"])
        for name in os.listdir(WORKFLOWS):
            with open(os.path.join(WORKFLOWS, name)) as f:
                body = f.read()
            if name != "open-release.yaml":
                self.assertNotIn("release_open.py", body, name)
                self.assertNotRegex(body, r"workflow run.*(open-release|Open a release)", name)

    def test_the_open_step(self):
        script = textwrap.dedent(
            step("open-release.yaml", "Check the release, then open it").split("run: |\n", 1)[1]
        )
        with tempfile.TemporaryDirectory() as d:
            stub = os.path.join(d, "python3")
            with open(stub, "w") as f:
                f.write('#!/bin/bash\nprintf "%s\\n" "$@"; exit "$CODE"\n')
            os.chmod(stub, 0o755)
            for dry, code in (("true", 0), ("", 0), ("false", 0), ("false", 1)):
                env = {"PATH": f"{d}:" + os.environ.get("PATH", "/usr/bin:/bin"), "CODE": str(code)}
                env |= {"TAG": "agent-v1.2.3;x", "FINGERPRINT": "f", "DRY_RUN": dry}
                env |= {"GITHUB_STEP_SUMMARY": os.path.join(d, "s")}
                p = subprocess.run(
                    ["bash", "-e", "-c", script], cwd=d, env=env, capture_output=True, text=True
                )
                self.assertEqual(p.returncode, code)
                want = ["open", "--tag", "agent-v1.2.3;x", "--fingerprint", "f"]
                want += [] if dry == "false" else ["--dry-run"]
                self.assertEqual(p.stdout.splitlines()[1:], want)


if __name__ == "__main__":
    unittest.main()
