"""Import a HITL test's main module from its own runfiles, without running it (import_check.bzl).

A module the main file imports that the target doesn't ship fails here with
ModuleNotFoundError, on every PR, instead of minutes into a merge train on a rig.
"""

import importlib
import sys


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: import_main.py <module>", file=sys.stderr)
        return 2
    module = argv[1]
    importlib.import_module(module)
    print(f"import {module}: ok")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
