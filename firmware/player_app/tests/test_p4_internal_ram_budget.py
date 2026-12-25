"""Gate: the P4 player image leaves its internal DMA heap to the C6 link and Ethernet.

The P4 has 32 MB of PSRAM, but the LED buffers, the SDIO link to the C6 and the Ethernet
driver all need internal, DMA-capable RAM, and static RAM comes straight out of it. When it
runs short nothing fails at build time: the link logs "out of memory" and the lamp can't be
reached, or Ethernet bring-up ends in emac_init. #924's first version did the former.

    predicted = calibration.dma_heap - (_heap_start - calibration.heap_start)
    headroom  = predicted - the profile's line items (p4_internal_ram_budget.json)

Each gated profile must keep `min_headroom`; a profile with a `known_gap` doesn't fit today
and is only reported. The link's two buffers are computed from the sources, so a bigger MTU
shows here too. The other items are measured on a board.

Re-calibrate after a change to early boot or to an item: flash the image, read `[ram] DMA
heap N B before the LED buffers` and `[ram] DMA heap free= min=` with each consumer on, edit
the items, then

    python3 firmware/player_app/tests/test_p4_internal_ram_budget.py --update <elf> \\
        firmware/player_app/p4_internal_ram_budget.json <N> "<where it was measured>"
"""

import json
import os
import re
import sys
import unittest

import test_boot_heap_budget as bhb

HP_SRAM = (0x4FF00000, 0x4FFC0000)
LP_SRAM = (0x50108000, 0x50110000)
bhb.MIN_SYM = 1024  # reference symbols kept in the manifest


def link_buffers(codec_h, transport_cpp):
    """netstack_setup's DMA buffers: one frame out, kStreamCap in."""

    def enum(name):
        m = re.search(r"\b%s = (\d+)," % name, codec_h)
        assert m, "%s not found in link_codec.h" % name
        return int(m.group(1))

    frame = enum("LK_HEADER") + enum("LK_MTU")
    m = re.search(r"kStreamCap = (\d+) \* \(LK_HEADER \+ LK_MTU\);", transport_cpp)
    assert m, "kStreamCap not found in link_transport.cpp"
    return frame + int(m.group(1)) * frame


def items(profile, manifest, link_bytes):
    """The profile's (name, bytes) line items."""
    leds = str(profile["leds"])
    out = [
        ("LED buffers", manifest["led_buffers"][leds]),
        ("dithering buffers", manifest["dither_bytes_per_led"] * profile["leds"]),
        ("setup", manifest["setup"]["bytes"]),
        ("C6 link buffers", link_bytes),
        ("C6 link driver", manifest["link_driver"]["bytes"]),
        ("running", manifest["running"]["bytes"]),
    ]
    if profile["ethernet"]:
        out.append(("Ethernet bring-up", manifest["ethernet"]["bytes"]))
    return out


def predicted(manifest, heap_start):
    cal = manifest["calibration"]
    return cal["dma_heap"] - (heap_start - int(cal["heap_start"], 16))


class P4InternalRamBudgetTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        def read(var):
            with open(bhb.runfile(os.environ[var])) as f:
                return f.read()

        cls.manifest = json.loads(read("MANIFEST"))
        cls.link = link_buffers(read("LINK_CODEC_H"), read("LINK_TRANSPORT_CPP"))
        cls.heap_start, _, cls.sections, cls.syms = bhb.layout(
            bhb.runfile(os.environ["ELF"]), HP_SRAM, LP_SRAM
        )

    def headroom(self, profile, heap_start):
        return predicted(self.manifest, heap_start) - sum(
            b for _, b in items(profile, self.manifest, self.link)
        )

    def test_profiles_fit(self):
        have = predicted(self.manifest, self.heap_start)
        margin = self.manifest["min_headroom"]
        growth = bhb.growth_report(self.manifest, self.sections, self.syms)
        short = []
        for p in self.manifest["profiles"]:
            left = self.headroom(p, self.heap_start)
            lines = ["%s: DMA heap %d B at boot" % (p["name"], have)]
            lines += ["  %-18s -%6d" % item for item in items(p, self.manifest, self.link)]
            lines.append("  %-18s %+7d (needs %d)" % ("headroom", left, margin))
            if "known_gap" in p:
                lines.append("  not gated: " + p["known_gap"])
            elif left < margin:
                short.append("%s is %d B short" % (p["name"], margin - left))
            print("\n".join(lines))
        print(growth)
        if short:
            self.fail(
                "P4 internal RAM: %s.\nStatic RAM (IRAM, .data, .bss) comes out of this heap. "
                "Shrink the growth below, or put what the hot path doesn't touch in PSRAM "
                "(heap_caps_malloc, MALLOC_CAP_SPIRAM).\n%s" % ("; ".join(short), growth)
            )

    def test_model_matches_what_boards_did(self):
        """Images run on a board: the sign of the headroom is whether it worked there."""
        profiles = {p["name"]: p for p in self.manifest["profiles"]}
        for o in self.manifest["observed"]:
            left = self.headroom(profiles[o["profile"]], int(o["heap_start"], 16))
            self.assertEqual(left >= 0, o["worked"], "%s: headroom %d B" % (o, left))


def update(elf, manifest_path, dma_heap, source):
    heap_start, _, sections, syms = bhb.layout(elf, HP_SRAM, LP_SRAM)
    with open(manifest_path) as f:
        m = json.load(f)
    m["calibration"] = {
        "heap_start": "0x%08x" % heap_start,
        "dma_heap": dma_heap,
        "source": source,
    }
    m["reference"] = {
        "source": "calibration image",
        "sections": dict(sorted(sections.items())),
        "symbols": dict(sorted((k, v) for k, v in syms.items() if v >= bhb.MIN_SYM)),
    }
    with open(manifest_path, "w") as f:
        json.dump(m, f, indent=2)
        f.write("\n")


if __name__ == "__main__" and len(sys.argv) > 1 and sys.argv[1] == "--update":
    update(sys.argv[2], sys.argv[3], int(sys.argv[4]), sys.argv[5])
elif __name__ == "__main__":
    unittest.main()
