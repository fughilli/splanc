"""Gate: the ESP32-C3 image contains no atomic (A extension) instruction (#2292).

The C3 is RV32IMC: an `lr.w`, `sc.w` or `amo*.w` is an illegal instruction there, a panic at
the first pass through it. The C6 has them, so nothing that runs on a C6 shows the mistake.
//firmware/c3/rust compiles the C3's Rust without them; this is the proof on the linked image.

Read by encoding, not by name: objdump knows the C3's ELF has no A extension and prints one as
`.insn 4, 0x64c5a5af`.
"""

import os
import re
import subprocess
import unittest

FUNC = re.compile(r"^[0-9a-f]+ <(.+)>:$")
WORD = re.compile(r"^\s*([0-9a-f]+):\s+([0-9a-f]{8})\s")


def is_atomic(word):
    """lr.w, sc.w or amo*.w: opcode AMO, width .w."""
    return word & 0x707F == 0x202F


def atomics(lines):
    """{function: [address, ...]} of the atomic instructions in an `objdump -d` listing."""
    out, func = {}, "?"
    for line in lines:
        m = FUNC.match(line.rstrip())
        if m:
            func = m.group(1)
            continue
        m = WORD.match(line)
        if m and is_atomic(int(m.group(2), 16)):
            out.setdefault(func, []).append(m.group(1))
    return out


def runfile(rel):
    from python.runfiles import runfiles

    p = runfiles.Create().Rlocation(rel)
    assert p and os.path.exists(p), rel
    return p


class NoAtomics(unittest.TestCase):
    def test_finds_them(self):
        # From the C3 image that crashed (#2292), and an lr.w / sc.w pair as a C6 ELF shows it.
        listing = """
42025a44 <ns_mac_ap_heard>:
42025a5c:	fff64613          	not	a2,a2
42025a60:	64c5a5af          	.insn	4, 0x64c5a5af
42025a70:	8082                	ret

42025e00 <take_lock>:
42025e00:	1005a6af          	lr.w	a3,(a1)
42025e04:	18c5a6af          	sc.w	a3,a2,(a1)
42025e0c:	4188                	lw	a0,0(a1)
42025e10:	0230000f          	fence	r,rw
""".splitlines()
        self.assertEqual(
            atomics(listing),
            {"ns_mac_ap_heard": ["42025a60"], "take_lock": ["42025e00", "42025e04"]},
        )

    def test_c3_image_has_none(self):
        p = subprocess.run(
            [
                runfile(os.environ["OBJDUMP"]),
                "-d",
                runfile(os.environ["ELF"]),
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        lines = p.stdout.splitlines()
        self.assertGreater(len(lines), 100_000, "the listing is not a whole image")
        found = atomics(lines)
        self.assertEqual(
            found,
            {},
            "the ESP32-C3 has no atomic instructions: is this code compiled by a toolchain "
            "other than //firmware/c3/rust?",
        )


if __name__ == "__main__":
    unittest.main()
