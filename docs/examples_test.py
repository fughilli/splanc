"""//docs:examples_test: every fx program the docs show compiles, without warnings.

Two sources: the files in docs/examples/ (pages show them with `literalinclude`), and
complete programs written inline in a page under docs/_sphinx/ (a fenced block that
defines `shade(` or `poll(`). usb_to_osc.py runs against a local UDP socket.
"""

import os
import re
import socket
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(os.environ.get("TEST_SRCDIR", ".")) / os.environ.get("TEST_WORKSPACE", "_main")
FENCE = re.compile(r"^```(?:glsl|c|fx)\n(.*?)^```", re.M | re.S)
PROGRAM = re.compile(r"\bvec3 shade\s*\(|\bvoid poll\s*\(")
INCLUDE = re.compile(r"^```\{literalinclude\} (\S+)", re.M)


def pages() -> list[Path]:
    return sorted((ROOT / "docs/_sphinx").rglob("*.md"))


class ExamplesTest(unittest.TestCase):
    def compile(self, name: str, src: str) -> None:
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "example.fx"
            f.write_text(src)
            r = subprocess.run([ROOT / os.environ["FX_COMPILE"], f], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, f"{name}: {r.stderr}")
        self.assertNotIn("warning", r.stderr.lower(), name)

    def test_example_files_compile(self):
        files = sorted((ROOT / "docs/examples").glob("*.fx"))
        self.assertTrue(files, "no docs/examples/*.fx")
        for f in files:
            with self.subTest(f.name):
                self.compile(f.name, f.read_text())

    def test_inline_programs_compile(self):
        self.assertTrue(pages(), "no docs/_sphinx pages")
        for page in pages():
            for i, src in enumerate(FENCE.findall(page.read_text())):
                if PROGRAM.search(src):
                    with self.subTest(f"{page.name} block {i}"):
                        self.compile(f"{page.name} block {i}", src)

    def test_every_example_is_shown(self):
        shown = {Path(p).name for page in pages() for p in INCLUDE.findall(page.read_text())}
        have = {f.name for f in (ROOT / "docs/examples").iterdir() if f.suffix in {".fx", ".py"}}
        self.assertEqual(have - shown, set(), "examples no page shows")

    def test_usb_to_osc_sends_each_number(self):
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as lamp:
            lamp.bind(("127.0.0.1", 0))
            lamp.settimeout(10)
            script = (ROOT / "docs/examples/usb_to_osc.py").read_text()
            port = lamp.getsockname()[1]
            script = script.replace("OSC_PORT = 9000", f"OSC_PORT = {port}")
            subprocess.run(
                [sys.executable, "-c", script, "-", "127.0.0.1", "level"],
                input="light: 0.25\nno reading\nt=3 light=-1.5\n",
                text=True,
                check=True,
                timeout=30,
            )
            for want in (0.25, -1.5):
                got = lamp.recv(256)
                self.assertEqual(got[:12], b"/level\0\0,f\0\0")
                self.assertEqual(struct.unpack(">f", got[12:]), (want,))


if __name__ == "__main__":
    unittest.main()
