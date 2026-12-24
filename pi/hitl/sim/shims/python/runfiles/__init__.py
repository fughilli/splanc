"""Stand-in for rules_python's `python.runfiles` so the harness imports outside bazel: `_main/<path>` resolves
against this checkout, anything absent (the flash bundles) is None, so pass --bundle explicitly."""

import os


class runfiles:
    class Create:
        def Rlocation(self, path):
            root = os.path.abspath(os.path.join(os.path.dirname(__file__), *[".."] * 6))
            p = os.path.join(root, path[len("_main/") :]) if path.startswith("_main/") else None
            return p if p and os.path.exists(p) else None
