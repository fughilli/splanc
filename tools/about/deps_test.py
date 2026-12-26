"""Every direct dependency Splanc ships is on the About page, with its license."""

import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RUST = ROOT / "third_party/rust"


def listed() -> dict[str, str]:
    """Name -> license, from the `gh(name, license, repo)` and `{ name, license, url }` rows."""
    text = (ROOT / "web/src/ui/screens/aboutDeps.ts").read_text()
    rows = re.findall(r'gh\("([^"]+)", "([^"]+)",', text)
    rows += re.findall(r'\{ name: "([^"]+)", license: "([^"]+)"', text)
    return dict(rows)


class AboutDepsTest(unittest.TestCase):
    def test_npm_dependencies_are_listed(self):
        for manifest in ("web/package.json", "agent/package.json"):
            for name, version in json.loads((ROOT / manifest).read_text())["dependencies"].items():
                if not version.startswith(("workspace:", "link:")):  # our own packages
                    self.assertIn(name, listed(), f"{manifest}: add it to aboutDeps.ts")

    def test_rust_crates_are_listed_with_their_license(self):
        for lock in ("crates", "player_crates"):
            data = json.loads((RUST / f"{lock}.cargo-bazel-lock.json").read_text())
            self.assertTrue(data["direct_deps"])
            for crate in data["direct_deps"]:
                name = crate.split()[0]
                license_ = data["crates"][crate]["license"].replace("/", " OR ")
                self.assertEqual(listed().get(name), license_, f"{lock}: {name} in aboutDeps.ts")


if __name__ == "__main__":
    unittest.main()
