"""The built app stores what a lamp rescue needs ahead of time.

`offline-effects.json` (web/vite.config.ts) is what the service worker fetches in the
background. The firmware screen, the "Bring the lamp back" page and the add-a-lamp sheet it
leads to must be in it: they are needed on a phone hotspot, where there is no internet.
"""

import json
import os
import re
import unittest
from pathlib import Path

DIST = Path(os.environ["TEST_SRCDIR"]) / os.environ["TEST_WORKSPACE"] / "web" / "dist"


class OfflineList(unittest.TestCase):
    def setUp(self):
        self.files = json.loads((DIST / "offline-effects.json").read_text())

    def test_rescue_screens_are_listed(self):
        for screen in ("flashSheet", "recoverLamp", "addDevice"):
            self.assertTrue(
                any(re.fullmatch(rf"assets/{screen}-[\w-]+\.js", f) for f in self.files),
                f"{screen} is not stored for offline use",
            )

    def test_everything_listed_exists_with_its_static_imports(self):
        listed = set(self.files)
        for f in self.files:
            self.assertTrue((DIST / f).is_file(), f)
            if f.endswith(".js"):
                for dep in re.findall(r'\bfrom"\./([\w.-]+\.js)"', (DIST / f).read_text()):
                    self.assertIn(f"assets/{dep}", listed, f"{f} needs it")


if __name__ == "__main__":
    unittest.main()
