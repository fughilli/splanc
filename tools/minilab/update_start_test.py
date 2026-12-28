"""The update tool starts as `bazel run` starts it: through its own launcher, not by import."""

import os
import subprocess
import unittest


class StartTest(unittest.TestCase):
    def run_tool(self, *args):
        env = {k: v for k, v in os.environ.items() if not k.startswith("PYTHON")}
        tool = os.path.join(os.path.dirname(os.path.abspath(__file__)), "update")
        return subprocess.run([tool, *args], capture_output=True, text=True, env=env, timeout=60)

    def test_help(self):
        p = self.run_tool("--help")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("install", p.stdout)

    def test_install_wants_a_package(self):
        p = self.run_tool("install", "--host", "192.0.2.7")
        self.assertEqual(p.returncode, 2)
        self.assertIn("--package", p.stderr)


if __name__ == "__main__":
    unittest.main()
