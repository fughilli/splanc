"""Gate: the P4 player image leaves its internal DMA heap to the C6 link and Ethernet.

The P4 has 32 MB of PSRAM, but the LED buffers, the SDIO link to the C6 and the Ethernet
driver all need internal, DMA-capable RAM, and static RAM comes straight out of it. When it
runs short nothing fails at build time: the lamp starts with fewer LEDs than configured, or
Ethernet reports no_memory. (Before the link's buffers were taken first, the link logged "out
of memory" and the lamp couldn't be reached; #924's first version did that.)

    predicted = calibration.dma_heap - (_heap_start - calibration.heap_start)
    headroom  = predicted - the profile's line items (p4_internal_ram_budget.json)

Each gated profile must keep `min_headroom`; a profile with a `known_gap` doesn't fit today
and must keep its own `known_floor` instead (what it has now less about 2 KB of slack, like
the other profiles have, so a real regression fails it but a few hundred bytes elsewhere do not).
The other items are measured on a board.

Reserves (net_arena.h): in an image that has them, the link's DMA buffers and its drivers'
reserve are static, so they are in the image's static RAM (the heap start) and not items, and
Ethernet's item is its reserve, taken before the LED buffers. Each reserve must hold its
measured peak plus a margin. Images from before them (the `observed` list) are modelled as
they ran: the link's two buffers computed from the sources, its driver and Ethernet measured.

Re-calibrate after a change to early boot or to an item: flash the image, read `[ram] DMA
heap N B before the LED buffers` (add the link's buffers, taken just before) and `[ram] DMA
heap free= min=` with each consumer on, edit the items, then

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


def arena_const(net_arena_h, name):
    m = re.search(r"constexpr size_t %s = (\d+) \* 1024;" % name, net_arena_h)
    assert m, "%s not found in net_arena.h" % name
    return int(m.group(1)) * 1024


# The reserves' own symbols: present in an image that has them.
LINK_RESERVE_SYM = "_ZN12_GLOBAL__N_110s_link_memE"
LINE = 64  # net_arena_core.h kLine: Ethernet's reserve is an aligned block


def led_bytes(table, leds):
    """The LED buffers for `leds`: the table's entry, or the line through its two points."""
    if str(leds) in table:
        return table[str(leds)]
    (n0, b0), (n1, b1) = sorted((int(k), v) for k, v in table.items())[:2]
    return b0 + (b1 - b0) * (leds - n0) // (n1 - n0)


def load_stack(transport_cpp):
    """link_transport.cpp's mesh load stack (kLoadStack)."""
    m = re.search(r"constexpr size_t kLoadStack = (\d+);", transport_cpp)
    assert m, "kLoadStack not found in link_transport.cpp"
    return int(m.group(1))


def items(
    profile, manifest, link_bytes, led_buffers=None, eth_reserve=None, mesh_load=0, dither=None
):
    """The profile's (name, bytes) line items. `eth_reserve`: the image has reserves, and
    Ethernet's is that many bytes; None: an image from before them. `mesh_load`: the mesh
    load stack, for a profile in a mesh."""
    out = [
        ("LED buffers", led_bytes(led_buffers or manifest["led_buffers"], profile["leds"])),
        ("dithering buffers", (dither or manifest["dither_bytes_per_led"]) * profile["leds"]),
        ("setup", manifest["setup"]["bytes"]),
    ]
    if eth_reserve is None:
        out += [
            ("C6 link buffers", link_bytes),
            ("C6 link driver", manifest["link_driver"]["bytes"]),
        ]
    out.append(("running", manifest["running"]["bytes"]))
    if profile["ethernet"]:
        if eth_reserve is None:
            out.append(("Ethernet bring-up", manifest["ethernet"]["bytes"]))
        else:
            out.append(("Ethernet reserve", eth_reserve + LINE))
            out.append(("Ethernet outside its reserve", manifest["eth_shared"]["bytes"]))
    if profile.get("tracker"):
        out.append(("Vive tracker", manifest["tracker"]["bytes"]))
    if profile.get("mesh") and mesh_load:
        out.append(("mesh load stack", mesh_load + manifest["mesh_load"]["overhead"]))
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
        cls.main_cpp, cls.arena_h = read("MAIN_CPP"), read("NET_ARENA_H")
        transport = read("LINK_TRANSPORT_CPP")
        cls.link = link_buffers(read("LINK_CODEC_H"), transport)
        cls.mesh_load = load_stack(transport)
        cls.heap_start, _, cls.sections, cls.syms = bhb.layout(
            bhb.runfile(os.environ["ELF"]), HP_SRAM, LP_SRAM
        )
        cls.eth_reserve = arena_const(cls.arena_h, "kNetArenaEthBytes")
        cls.link_reserve = arena_const(cls.arena_h, "kNetArenaLinkBytes")

    def headroom(self, profile, heap_start, led_buffers=None, eth_reserve=None, dither=None):
        mesh_load = self.mesh_load if eth_reserve is not None else 0
        return predicted(self.manifest, heap_start) - sum(
            b
            for _, b in items(
                profile, self.manifest, self.link, led_buffers, eth_reserve, mesh_load, dither
            )
        )

    def test_image_has_the_reserves(self):
        """The link's buffers and reserve are static: in the image, at their sizes."""
        self.assertEqual(self.syms.get(LINK_RESERVE_SYM), self.link_reserve, "the link's reserve")
        static = sum(v for k, v in self.syms.items() if "g_tx_wire" in k or "g_rx_wire" in k)
        self.assertEqual(static, self.link, "the link's two DMA buffers are static")

    def test_profiles_fit(self):
        have = predicted(self.manifest, self.heap_start)
        margin = self.manifest["min_headroom"]
        growth = bhb.growth_report(self.manifest, self.sections, self.syms)
        short = []
        for p in self.manifest["profiles"]:
            left = self.headroom(p, self.heap_start, eth_reserve=self.eth_reserve)
            lines = ["%s: DMA heap %d B at boot" % (p["name"], have)]
            lines += [
                "  %-18s -%6d" % item
                for item in items(
                    p,
                    self.manifest,
                    self.link,
                    eth_reserve=self.eth_reserve,
                    mesh_load=self.mesh_load,
                )
            ]
            need = p["known_floor"] if "known_gap" in p else margin
            lines.append("  %-18s %+7d (needs %d)" % ("headroom", left, need))
            if "known_gap" in p:
                lines.append("  known gap: " + p["known_gap"])
            if left < need:
                short.append("%s is %d B short" % (p["name"], need - left))
            print("\n".join(lines))
        print(growth)
        if short:
            self.fail(
                "P4 internal RAM: %s.\nStatic RAM (IRAM, .data, .bss) comes out of this heap. "
                "Shrink the growth below, or put what the hot path doesn't touch in PSRAM "
                "(heap_caps_malloc, MALLOC_CAP_SPIRAM).\n%s" % ("; ".join(short), growth)
            )

    def test_firmware_reserves_follow_the_measurements(self):
        """main.cpp keeps enough back from the LED buffers; each reserve holds its measured
        peak at full load plus its margin."""
        m = self.manifest
        reserve = bhb.main_cpp_const(self.main_cpp, "kP4DmaReserve")
        rest = m["setup"]["bytes"] + m["running"]["bytes"]
        self.assertGreaterEqual(reserve, rest + 8 * 1024, "kP4DmaReserve")
        for name, size in (("link_reserve", self.link_reserve), ("eth_reserve", self.eth_reserve)):
            r = m[name]
            need = r["peak"] + max(r["margin_min"], r["peak"] * r["margin_pct"] // 100)
            self.assertGreaterEqual(
                size,
                need,
                "%s: %d B, peak %d B + margin (%s)" % (name, size, r["peak"], r["source"]),
            )

    def test_model_matches_what_boards_did(self):
        """Images run on a board: the sign of the headroom is whether it worked there."""
        profiles = {p["name"]: p for p in self.manifest["profiles"]}
        for o in self.manifest["observed"]:
            start, dither = int(o["heap_start"], 16), o["dither_bytes_per_led"]
            left = self.headroom(profiles[o["profile"]], start, o["led_buffers"], dither=dither)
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
