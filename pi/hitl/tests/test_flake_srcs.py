"""The rig's nix modules read only files that //pi/hitl:flake_srcs stages.

A Bazel rig deploy evaluates the flake in a copy that holds flake_srcs and nothing else,
so a module that reads `../harness/x.py` needs x.py in that list. This test's runfiles are
flake_srcs, so a path that doesn't resolve here doesn't resolve there.
"""

import os
import re
import unittest

from python.runfiles import runfiles

# hitl-darwin.nix: the Macs switch from a checkout, never from the staged tree.
FROM_A_CHECKOUT = {"hitl-darwin.nix"}
REL = re.compile(r"(?<![\w./])(\.\./[\w./-]+)")


def relative_reads(text: str) -> list[str]:
    """The relative paths outside nix/ a module names, comments left out."""
    out = []
    for line in text.splitlines():
        out += REL.findall(re.split(r"(?:^|\s)#", line, maxsplit=1)[0])
    return out


class FlakeSrcs(unittest.TestCase):
    def test_every_relative_read_is_staged(self):
        flake = runfiles.Create().Rlocation("_main/pi/hitl/flake.nix")
        nix = os.path.join(os.path.dirname(flake), "nix")
        seen, missing = 0, []
        for name in sorted(os.listdir(nix)):
            if not name.endswith(".nix") or name in FROM_A_CHECKOUT:
                continue
            with open(os.path.join(nix, name), encoding="utf-8") as f:
                for rel in relative_reads(f.read()):
                    seen += 1
                    if not os.path.exists(os.path.normpath(os.path.join(nix, rel))):
                        missing.append(f"nix/{name} reads {rel}")
        self.assertGreater(seen, 3, "the pattern matches nothing any more")
        self.assertEqual(missing, [], "add them to //pi/hitl:flake_srcs")

    def test_comments_do_not_count(self):
        text = "x = ../a/b.json; # see ../c.nix\n# ../d.py\ncp ${../e/f.py} $out\n"
        self.assertEqual(relative_reads(text), ["../a/b.json", "../e/f.py"])


if __name__ == "__main__":
    unittest.main()
