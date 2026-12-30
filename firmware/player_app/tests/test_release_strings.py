"""Gate: the dev console's test-frame commands are not in any release image (#1793).

`WIFI SPOOF` (netstack_transport.cpp, under LM_MESH_DEVKEY) sends a deauth / disassoc as if
from the lamp's AP, for the HITL ap_drop test. It must exist only in the dev mesh image. This
reads the ELFs' bytes: every release image must hold none of its strings, and the dev image
must hold them all (so a renamed string can't make the check pass by finding nothing)."""

import os
import unittest

from python.runfiles import runfiles

DEV_ONLY = (
    b"console: spoofed %s",
    b"SPOOF refused",
    b"SPOOF deauth|disassoc",
)


def _read(rel: str) -> bytes:
    p = runfiles.Create().Rlocation(rel)
    assert p and os.path.exists(p), rel
    with open(p, "rb") as f:
        return f.read()


class ReleaseStrings(unittest.TestCase):
    def test_dev_image_has_them(self):
        dev = _read(os.environ["DEV_ELF"])
        for s in DEV_ONLY:
            self.assertIn(s, dev, s)

    def test_release_images_do_not(self):
        rels = os.environ["RELEASE_ELFS"].split()
        self.assertTrue(rels)
        for rel in rels:
            img = _read(rel)
            for s in DEV_ONLY:
                self.assertNotIn(s, img, "%s in %s" % (s, rel))


if __name__ == "__main__":
    unittest.main()
