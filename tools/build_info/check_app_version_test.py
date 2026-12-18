"""Tests for check_app_version.py (unittest; runs under `bazel test` or plain python)."""

import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import check_app_version as c  # noqa: E402

SHA = "688d793240c7b48ca31fcee437b403e330709338"


def info(version, commit=SHA, dirty=False):
    return {
        "gitCommit": commit,
        "gitCommitShort": commit[:8],
        "gitDirty": dirty,
        "version": version,
    }


class CheckAppVersionTest(unittest.TestCase):
    def test_stamped_builds_pass(self):
        for v in ("1.20.0", "1.20.0-3-g688d7932", "0.1.0-120-gabcdef0"):
            self.assertIsNone(c.problem(info(v), None), v)

    def test_unstamped_builds_fail(self):
        for v in ("0.0.0-dev", "", "1.20", "1.20.0-dirty", "1.20.0-dev+688d7932"):
            self.assertIn("not stamped", c.problem(info(v), None), v)
        self.assertIn("no git commit", c.problem(info("1.20.0", commit=""), None))

    def test_release_must_match_exactly_and_be_clean(self):
        self.assertIsNone(c.problem(info("1.20.0"), "1.20.0"))
        self.assertIn("reports", c.problem(info("1.20.0-3-g688d7932"), "1.20.0"))
        self.assertIn("reports", c.problem(info("1.19.0"), "1.20.0"))
        self.assertIn("dirty", c.problem(info("1.20.0", dirty=True), "1.20.0"))

    def test_main_exit_codes(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
            json.dump(info("0.0.0-dev"), f)
        try:
            self.assertEqual(c.main([f.name]), 1)
            with open(f.name, "w") as g:
                json.dump(info("1.20.0"), g)
            self.assertEqual(c.main([f.name, "--release", "1.20.0"]), 0)
        finally:
            os.unlink(f.name)


if __name__ == "__main__":
    unittest.main()
