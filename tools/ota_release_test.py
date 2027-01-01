"""ota_release.py with the real signer: a C6 bundle carries both loader packages, or fails."""

import hashlib
import io
import json
import os
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import unittest

import ota_release as rel

SIGNER = os.path.abspath(os.environ["OTA_SIGN"])


def loader(seed, version=1020000, features=0b111, magic=b"SPLD", blocks=3, tail=100):
    """An image of `blocks` full blocks and a short one, with a marker."""
    body = bytearray((seed * 7 + i * 31 + i // 251) & 0xFF for i in range(blocks * 4096 + tail))
    struct.pack_into("<4sHBBII", body, rel.MARKER_OFFSET, magic, 1, 0, 0, version, features)
    return bytes(body)


def bundle(path, files, manifest):
    with tarfile.open(path, "w") as t:
        for name, data in {"flash.json": json.dumps(manifest).encode(), **files}.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            t.addfile(info, io.BytesIO(data))


# A release key of its own: the tool refuses images that trust the test key.
RELEASE_KEY = "11" * 32


C6 = {
    "chip": "esp32c6",
    "images": [
        {"offset": "0x10000", "file": "esp32c6_loader.bin"},
        {"offset": "0x1c0000", "file": "esp32c6_netstack.bin"},
    ],
    "ota": {"app_offset": "0x1c0000"},
}


class OtaRelease(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.dir = d.name
        keys = os.path.dirname(os.environ["TEST_PUB"])
        for name in ("test.pub", "test_backup.pub"):
            shutil.copy(os.path.join(keys, name), self.path(name))
        env = {**os.environ, "OTA_SIGNING_KEY": RELEASE_KEY}
        argv = [SIGNER, "pubkey", "--key-env", "OTA_SIGNING_KEY"]
        pub = subprocess.run(argv, env=env, capture_output=True, text=True, check=True).stdout
        with open(self.path("release.pub"), "w") as f:
            f.write(pub)
        # The app holds the key and the version floor, as a P4's does.
        mark = b"splanc-floor:1.20.0\0"
        self.app = bytes(range(256)) * 40 + bytes.fromhex(pub.strip()) + mark
        self.new, self.old = loader(1), loader(2, magic=b"\0\0\0\0", tail=4096)
        self.back = self.path("published.tar")
        self.publish(self.old)

    def path(self, name):
        return os.path.join(self.dir, name)

    def publish(self, image):
        bundle(self.back, {"esp32c6_loader.bin": image, "esp32c6_netstack.bin": b"app"}, C6)
        with open(self.back, "rb") as f:
            digest = hashlib.sha256(f.read()).hexdigest()
        with open(self.path("pin.json"), "w") as f:
            json.dump({"version": "1.19.5", "bundle": "published.tar", "sha256": digest}, f)

    def run_tool(self, *extra, new=None, back=True, target="c6", manifest=C6, files=None):
        files = files or {
            "esp32c6_loader.bin": new or self.new,
            "esp32c6_netstack.bin": self.app,
        }
        bundle(self.path("in.tar"), files, manifest)
        argv = [sys.executable, rel.__file__, "--target", target, "--version", "1.20.0"]
        argv += ["--bundle", self.path("in.tar"), "--signer", SIGNER]
        argv += ["--pubkey", self.path("release.pub"), "--out-dir", self.path("out")]
        argv += ["--loader-return-pin", self.path("pin.json")]
        argv += ["--loader-return-bundle", self.back] if back else []
        env = {**os.environ, "OTA_SIGNING_KEY": RELEASE_KEY}
        return subprocess.run([*argv, *extra], env=env, capture_output=True, text=True)

    def refused(self, r, why):
        self.assertNotEqual(r.returncode, 0, r.stdout)
        self.assertIn(why, r.stderr)

    def test_both_packages_are_in_the_bundle(self):
        r = self.run_tool()
        self.assertEqual(r.returncode, 0, r.stderr)
        members, manifest = rel.read_bundle(self.path("out/esp32c6-ota-1.20.0.tar"))
        ota = manifest["ota"]
        self.assertEqual(ota["package"], "esp32c6-netstack.ota")
        self.assertEqual(members[ota["package"]][rel.MANIFEST_LEN :], self.app)
        for key, version, image in (
            ("loader_package", 1020000, self.new),
            ("loader_return_package", 1019005, self.old),
        ):
            _, got_version, got = rel.unpack_loader(members[ota[key]])
            self.assertEqual((got_version, got == image), (version, True), key)
        # A reader that doesn't know the names takes the first package: the app's.
        first = next(n for n in members if n.endswith(".ota"))
        self.assertEqual(first, ota["package"])
        # The loader packages are for the app alone: not files of the release.
        self.assertEqual(
            sorted(os.listdir(self.path("out"))),
            ["esp32c6-netstack-1.20.0.ota", "esp32c6-ota-1.20.0.tar"],
        )

    def test_no_way_back_no_release(self):
        self.refused(self.run_tool(back=False), "--loader-return-bundle")

    def test_a_rebuilt_way_back_is_refused(self):
        other = bytearray(self.old)
        other[5000] ^= 1
        with open(self.path("pin.json")) as f:
            pin = f.read()
        self.publish(bytes(other))
        with open(self.path("pin.json"), "w") as f:
            f.write(pin)
        self.refused(self.run_tool(), "is not the published published.tar")

    def test_a_loader_no_lamp_takes_is_refused(self):
        self.refused(self.run_tool(new=loader(1, magic=b"\0\0\0\0")), "no marker")
        self.refused(self.run_tool(new=loader(1, features=0b101)), "no marker")
        self.refused(self.run_tool(new=loader(1, version=1019005)), "says version 1019005")

    def test_the_read_back_finds_what_is_wrong(self):
        self.assertEqual(self.run_tool().returncode, 0)
        path = self.path("out/esp32c6-ota-1.20.0.tar")
        members, manifest = rel.read_bundle(path)
        wanted = {
            "loader_package": ("1.20.0", self.new),
            "loader_return_package": ("1.19.5", self.old),
        }
        seen = []
        rel.check_bundle(path, wanted, lambda man, image: seen.append(image))
        self.assertEqual(seen, [self.new, self.old])

        def broken(why, change):
            m, files = json.loads(json.dumps(manifest)), dict(members)
            del files["flash.json"]
            change(m["ota"], files)
            bundle(self.path("bad.tar"), files, m)
            with self.assertRaises(SystemExit) as e:
                rel.check_bundle(self.path("bad.tar"), wanted, lambda man, image: None)
            self.assertIn(why, str(e.exception))

        for key in wanted:
            name = manifest["ota"][key]
            with self.subTest(key):
                broken(f"has no {key}", lambda ota, files: ota.pop(key))
                broken(f"has no {key}", lambda ota, files: files.pop(name))
                for at in (rel.MANIFEST_LEN, len(members[name]) - 33):
                    data = bytearray(members[name])
                    data[at] ^= 1
                    broken("match its hash", lambda ota, files: files.update({name: bytes(data)}))
                broken(
                    "end with its last block",
                    lambda ota, files: files.update({name: members[name] + b"\0"}),
                )
        a, b = (manifest["ota"][k] for k in wanted)
        broken("not the loader", lambda ota, files: files.update({a: members[b]}))

    def test_only_the_way_back_is_signed_as_published(self):
        self.assertEqual(self.run_tool().returncode, 0)
        path = self.path("out/esp32c6-ota-1.20.0.tar")
        members, manifest = rel.read_bundle(path)
        back = manifest["ota"]["loader_return_package"]
        for name in (n for n in members if n.endswith(".ota")):
            flagged = bool(rel.manifest_flags(members[name]) & rel.FLAG_PUBLISHED)
            self.assertEqual(flagged, name == back, name)
            # The check on the written bundle finds the flag turned round on any package.
            data = bytearray(members[name])
            data[40] ^= rel.FLAG_PUBLISHED
            with self.subTest(name), self.assertRaises(SystemExit) as e:
                rel.check_published_flag(path, {**members, name: bytes(data)}, manifest)
            self.assertIn(f"{name} is", str(e.exception))

    def test_the_signer_verifies_a_loader_package(self):
        self.assertEqual(self.run_tool().returncode, 0)
        members, manifest = rel.read_bundle(self.path("out/esp32c6-ota-1.20.0.tar"))
        man, _, image = rel.unpack_loader(members[manifest["ota"]["loader_package"]])
        bad_sig = man[:-1] + bytes([man[-1] ^ 1])
        for m, data, ok in ((man, image, 0), (bad_sig, image, 1), (man, image[:-1] + b"?", 1)):
            for name, content in (("m", m), ("i", data)):
                with open(self.path(name), "wb") as f:
                    f.write(content)
            argv = [SIGNER, "verify", "--pubkey-file", self.path("release.pub")]
            argv += ["--manifest", self.path("m"), "--in", self.path("i")]
            self.assertEqual(subprocess.run(argv, capture_output=True).returncode != 0, bool(ok))

    def test_a_p4_release_has_no_loader(self):
        manifest = {"chip": "esp32p4", "images": [{"offset": "0x10000", "file": "p4.bin"}]}
        r = self.run_tool(target="p4", back=False, manifest=manifest, files={"p4.bin": self.app})
        self.assertEqual(r.returncode, 0, r.stderr)
        members, got = rel.read_bundle(self.path("out/esp32p4-player-1.20.0.tar"))
        self.assertEqual(
            (sorted(members), got), (["esp32p4-player.ota", "flash.json", "p4.bin"], manifest)
        )

    def test_the_workflow_hands_over_the_pinned_bundle(self):
        with open(os.environ["PIN"]) as f:
            pin = json.load(f)
        self.assertEqual(pin["bundle"], f"esp32c6-ota-{pin['version']}.tar")
        self.assertRegex(pin["sha256"], r"^[0-9a-f]{64}$")
        with open(os.path.join(os.environ["WORKFLOWS"], "release.yaml")) as f:
            text = f.read()
        self.assertIn("--loader-return-bundle _return/", text)

    def test_only_the_pull_request_check_makes_test_packages(self):
        """No workflow names the option; the one step that passes it (tools/ci/
        updater_release_check.sh package) is run by test.yaml alone."""
        users = []
        for name in sorted(os.listdir(os.environ["WORKFLOWS"])):
            with open(os.path.join(os.environ["WORKFLOWS"], name)) as f:
                text = f.read()
            self.assertNotIn("--test-packages", text, name)
            if "updater_release_check.sh package" in text:
                users.append(name)
        self.assertEqual(users, ["test.yaml"])


if __name__ == "__main__":
    unittest.main()
