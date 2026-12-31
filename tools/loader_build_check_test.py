"""loader_build_check: header, link options, SDK configuration (#1989)."""

import json
import os
import tempfile
import unittest

import loader_build_check as b


def image(entry=0x40800000, segs=4, flash=0x20, idf=b"v5.5.4", chip=0x0D):
    h = bytearray(24)
    h[0] = 0xE9
    h[1] = segs
    h[2] = 0x02
    h[3] = flash
    h[4:8] = entry.to_bytes(4, "little")
    h[12:14] = chip.to_bytes(2, "little")
    body = bytearray(8 + 256)
    body[8 + 0x70 : 8 + 0x70 + len(idf)] = idf
    return bytes(h + body)


class Check(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory()
        self.addCleanup(self.d.cleanup)

    def file(self, name, data):
        p = os.path.join(self.d.name, name)
        with open(p, "wb" if isinstance(data, bytes) else "w") as f:
            f.write(data)
        return p

    def run_check(self, loader, app, lflags, aflags, sdk=None):
        sdk = sdk or self.file("sdkconfig", b"x")
        b.PINNED["sdkconfig"] = b.sha(sdk)
        return b.main(
            [
                "--loader",
                self.file("l.bin", loader),
                "--app",
                self.file("a.bin", app),
                "--loader-link",
                self.file("l.txt", lflags),
                "--app-link",
                self.file("a.txt", aflags),
                "--sdkconfig",
                sdk,
            ]
        )

    APP = "-Wl,--gc-sections -Wl,-Map=x"
    LOADER = (
        APP + " -Wl,--wrap=esp_perip_clk_init -Wl,--wrap=app_main -Wl,-u,g_marker"
        " -Wl,--allow-multiple-definition"
    )

    def test_segment_count_and_entry_may_differ(self):
        self.assertEqual(
            self.run_check(image(entry=0x40801234, segs=6), image(), self.LOADER, self.APP), 0
        )

    def test_flash_settings_must_match(self):
        self.assertEqual(self.run_check(image(flash=0x2F), image(), self.LOADER, self.APP), 1)

    def test_chip_must_match(self):
        self.assertEqual(self.run_check(image(chip=0x05), image(), self.LOADER, self.APP), 1)

    def test_idf_version_must_match(self):
        self.assertEqual(self.run_check(image(idf=b"v5.5.3"), image(), self.LOADER, self.APP), 1)

    def test_only_the_allowlist_may_differ_in_the_link(self):
        self.assertEqual(
            self.run_check(image(), image(), self.LOADER + " -Wl,--defsym=x=1", self.APP), 1
        )
        self.assertEqual(
            self.run_check(image(), image(), self.LOADER.replace("-Wl,-Map=x", ""), self.APP), 1
        )

    def test_sdkconfig_pinned(self):
        sdk = self.file("sdkconfig", b"x")
        pin = b.sha(sdk)
        try:
            b.PINNED["sdkconfig"] = "0" * 64
            rc = b.main(
                [
                    "--loader",
                    self.file("l.bin", image()),
                    "--app",
                    self.file("a.bin", image()),
                    "--loader-link",
                    self.file("l.txt", self.LOADER),
                    "--app-link",
                    self.file("a.txt", self.APP),
                    "--sdkconfig",
                    sdk,
                ]
            )
        finally:
            b.PINNED["sdkconfig"] = pin
        self.assertEqual(rc, 1)

    def query(self, flags, links=1):
        """`bazel aquery --output=jsonproto`: options on the command line and in its file."""
        first, *rest = flags.split()
        link = {
            "mnemonic": "CppLink",
            "arguments": ["g++", first, "@x.params"],
            "paramFiles": [{"execPath": "x.params", "arguments": ["-o", "x", *rest]}],
        }
        return json.dumps(
            {"actions": [{"mnemonic": "CppCompile", "arguments": []}] + [link] * links}
        )

    def test_reads_a_bazel_query(self):
        image_, app = image(), self.query(self.APP)
        self.assertEqual(self.run_check(image_, image_, self.query(self.LOADER), app), 0)
        more = self.query(self.LOADER + " -Wl,--defsym=x=1")
        self.assertEqual(self.run_check(image_, image_, more, app), 1)

    def test_the_apps_own_options_may_be_missing(self):
        app = self.APP + " -Wl,-u,ns_mesh_rx -Wl,--wrap=panicHandler -Wl,--wrap=lfs_rename"
        self.assertEqual(self.run_check(image(), image(), self.LOADER, app), 0)
        for more in (
            " -Wl,--wrap=new_one",
            " -Wl,--wrap=lfs_new",
            " -Wl,--defsym=x=1",
            " -Wl,-T,x.ld",
        ):
            with self.subTest(more):
                self.assertEqual(self.run_check(image(), image(), self.LOADER, app + more), 1)

    def test_the_linker_scripts_must_match(self):
        same, other = " @external/sdk/flags/ld_scripts", " @external/sdk2/flags/ld_scripts"
        app = self.query(self.APP + same)
        self.assertEqual(self.run_check(image(), image(), self.query(self.LOADER + same), app), 0)
        for wrong in ("", other):
            loader = self.query(self.LOADER + wrong)
            self.assertEqual(self.run_check(image(), image(), loader, app), 1)

    def test_a_query_that_found_nothing_is_an_error(self):
        for bad in (self.query(self.APP, links=0), self.query(self.APP, links=2), "{}", ""):
            with self.subTest(bad[:40]), self.assertRaises(ValueError):
                self.run_check(image(), image(), bad, bad)

    def test_not_an_image(self):
        with self.assertRaises(ValueError):
            b.header_key(b"\0" * 400)


if __name__ == "__main__":
    unittest.main()
