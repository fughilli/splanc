"""The release tool refuses images without the version floor or with a test key."""

import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import unittest

import ota_release

RELEASE = b"\x04" + bytes(range(64))
TEST = b"\x04" + bytes(range(100, 164))
TEST_BACKUP = b"\x04" + bytes(range(180, 244))
BARE = b"splanc-floor:\0\0\0"  # in every image: the mark alone (manifest.rs FLOOR_MARK)
FLOOR = BARE + b"xx splanc-floor:1.20.0\0 yy"


def check(loader=FLOOR + RELEASE, app=FLOOR, version="1.20.0"):
    images = {"loader.bin": loader, "app.bin": app, "bootloader.bin": b"boot"}
    return ota_release.check_images(images, "app.bin", version, RELEASE, TEST, TEST_BACKUP)


# Enough of ota_sign for the tool: the key, the floor and a manifest.
SIGNER = f"""#!{sys.executable}
import sys
a = sys.argv[1:]
if a[0] == "pubkey":
    print("{RELEASE.hex()}")
elif a[0] == "floor" and a[2].startswith("1.19"):
    sys.exit("too old")
elif a[0] == "sign":
    open(a[a.index("--out") + 1], "wb").write(bytes(108))
"""


class CheckImages(unittest.TestCase):
    def test_a_good_release(self):
        self.assertEqual(check(), [])

    def test_the_floor_is_missing(self):
        self.assertIn("app.bin does not refuse", check(app=b"app" + BARE)[0])
        self.assertIn("loader.bin does not refuse", check(loader=RELEASE + BARE)[0])

    def test_built_as_another_version(self):
        for other in (b"1.20.0-5-g1a2b3c4d", b"0.0.0-dev", b"1.19.5"):
            wrong = check(app=BARE + b"splanc-floor:" + other + b"\0")
            self.assertEqual(wrong, [f"app.bin was built as version {other.decode()}, not 1.20.0"])

    def test_a_test_key(self):
        self.assertEqual(check(loader=FLOOR + RELEASE + TEST), [])  # the self-test's copy
        for ring in (TEST + TEST_BACKUP, TEST + b"ring" + TEST, TEST_BACKUP):
            self.assertIn("trusts a test key", check(loader=FLOOR + RELEASE + ring)[0])
            self.assertIn("trusts a test key", check(app=FLOOR + ring)[0])
        self.assertIn("no image holds the release key", check(loader=FLOOR + TEST)[0])
        images = {"app.bin": FLOOR + TEST}
        wrong = ota_release.check_images(images, "app.bin", "1.20.0", TEST, TEST, TEST_BACKUP)
        self.assertEqual(wrong, ["the release key is a test key"])


class Tool(unittest.TestCase):
    def run_tool(self, app, version="1.20.0", signed="release", extra=()):
        with tempfile.TemporaryDirectory() as d:
            for name, key in (("release", RELEASE), ("test", TEST), ("test_backup", TEST_BACKUP)):
                with open(os.path.join(d, name + ".pub"), "w") as f:
                    f.write("# a key\n" + key.hex() + "\n")
            signer = os.path.join(d, "signer")
            with open(signer, "w") as f:
                f.write(
                    SIGNER.replace(RELEASE.hex(), {"release": RELEASE, "test": TEST}[signed].hex())
                )
            os.chmod(signer, 0o755)
            flash = {
                "chip": "esp32p4",
                "images": [{"file": "app.bin", "offset": "0x10000"}],
            }
            files = {
                "flash.json": json.dumps(flash).encode(),
                "app.bin": app + RELEASE,
            }
            bundle = os.path.join(d, "bundle.tar")
            with tarfile.open(bundle, "w") as t:
                for name, data in files.items():
                    info = tarfile.TarInfo(name)
                    info.size = len(data)
                    t.addfile(info, io.BytesIO(data))
            out = os.path.join(d, "out")
            tool = [
                sys.executable,
                ota_release.__file__,
                "--target",
                "p4",
                "--bundle",
                bundle,
                "--version",
                version,
            ]
            tool += [
                "--signer",
                signer,
                "--pubkey",
                os.path.join(d, signed + ".pub"),
                "--out-dir",
                out,
                *extra,
            ]
            env = dict(os.environ, OTA_SIGNING_KEY="00")
            r = subprocess.run(tool, capture_output=True, text=True, env=env)
            return r.returncode, r.stderr, os.path.isdir(out) and len(os.listdir(out))

    def test_packages_a_good_release(self):
        self.assertEqual(self.run_tool(FLOOR), (0, "", 2))

    def test_writes_nothing_for_a_bad_one(self):
        code, err, files = self.run_tool(b"app")
        self.assertNotEqual(code, 0)
        self.assertIn("does not refuse firmware older", err)
        self.assertFalse(files)
        code, _, files = self.run_tool(FLOOR.replace(b"1.20.0", b"1.19.7"), "1.19.7")
        self.assertNotEqual(code, 0)
        self.assertFalse(files)

    def test_packages_for_a_check_take_the_test_key_only(self):
        flag = ["--test-packages"]
        self.assertEqual(self.run_tool(b"app", "0.0.1", "test", flag), (0, "", 2))
        self.assertNotEqual(self.run_tool(b"app", "0.0.1", "test")[0], 0)
        code, err, files = self.run_tool(FLOOR, extra=flag)
        self.assertNotEqual(code, 0)
        self.assertIn("for the test key only", err)
        self.assertFalse(files)


if __name__ == "__main__":
    unittest.main()
