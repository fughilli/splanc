"""No permitted setting leaves a P4 lamp without room for its radio.

A P4 lamp reaches Wi-Fi and Bluetooth through its C6, over SDIO. This walks every combination
of LED counts (one and two outputs, network LEDs), Ethernet and the tracker, in both orders of
switching them on, through the firmware's own sizing rules (main.cpp led_store_begin, eth_p4.cpp,
tracker_service.cpp) and the measured costs (p4_internal_ram_budget.json). After each, what a
reconnect of the link needs must still be free, at the lowest point too. A feature that doesn't
fit has to be the one that stays off.
"""

import itertools
import json
import os
import re
import unittest

import test_boot_heap_budget as bhb
import test_p4_internal_ram_budget as ram

MAX_LEDS = 2048
PER_OUTPUT = 1024
DEFAULT_LEDS = 512
# A reconnect: the link driver's memory (link_driver 1,480 B, 1,876 B at its peak, #1791), its
# 512 B card buffer, and as much again for fragmentation.
LINK_NEEDS = 5 * 1024
ETH_TASK = 6 * 1024


def counts():
    some = [0, 1, 60, 256, 343, 511, 512, 513, 640, 810, 900, 1000, 1023, 1024]
    for a, b in itertools.product(some, some):
        for net in (0, 1, 340, 680, 1024, 1277, MAX_LEDS - a - b):
            if net >= 0 and a + b + net <= MAX_LEDS:
                yield a, b, net


class Lamp:
    """The internal DMA heap of one start, by the firmware's rules."""

    def __init__(self, t, a, b, net, safe=False):
        self.t, m = t, t.manifest
        self.free = self.low = ram.predicted(m, t.heap_start) - t.link  # the link's buffers first
        spare = max(0, self.free - t.led_reserve)
        cap = a + b + net or DEFAULT_LEDS
        while True:
            c0 = min(a, cap)
            c1 = min(b, cap - c0)
            wire = min(max(cap, 2 * max(c0, c1)), MAX_LEDS)
            if cap <= DEFAULT_LEDS or self.need(cap, wire) <= spare:
                break
            cap = max(cap - 16, DEFAULT_LEDS)
        self.cap = cap
        self.take(self.need(cap, max(cap, 2 * max(c0, c1)) if c0 and c1 else cap))
        self.take(m["setup"]["bytes"] + m["link_driver"]["bytes"] + m["running"]["bytes"])
        self.on = set()

    @staticmethod
    def need(leds, wire):
        return 3 * leds + 9 * wire + 8 + 9 * leds + 4 * 16

    def take(self, n):
        self.free -= n
        self.low = min(self.low, self.free)

    def ethernet(self):
        eth = self.t.manifest["ethernet"]["bytes"]
        if self.free - ETH_TASK < self.t.eth_needs:
            return
        self.on.add("ethernet")
        self.take(eth)
        self.free += ETH_TASK  # its bring-up task ends

    def tracker(self):
        if self.free < self.t.tracker_needs:
            return
        self.on.add("tracker")
        self.take(self.t.manifest["tracker"]["bytes"])


class P4ReachableTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        def read(var):
            with open(bhb.runfile(os.environ[var])) as f:
                return f.read()

        cls.manifest = json.loads(read("MANIFEST"))
        main_cpp, eth, trk = read("MAIN_CPP"), read("ETH_P4_CPP"), read("TRACKER_CPP")
        cls.link = ram.link_buffers(read("LINK_CODEC_H"), read("LINK_TRANSPORT_CPP"))
        cls.heap_start, _, _, _ = bhb.layout(
            bhb.runfile(os.environ["ELF"]), ram.HP_SRAM, ram.LP_SRAM
        )
        cls.led_reserve = bhb.main_cpp_const(main_cpp, "kP4DmaReserve")
        keep = re.search(r"kDmaKeep = (\d+) \* 1024;", eth)
        need = re.search(r"kDmaNeed = (\d+) \* 1024 \+ kDmaKeep;", eth)
        cls.eth_needs = (int(need[1]) + int(keep[1])) * 1024
        t = re.search(r"kTakes = (\d+) \* 1024, kKeep = (\d+) \* 1024;", trk)
        cls.tracker_needs = (int(t[1]) + int(t[2])) * 1024

    def test_every_combination_keeps_the_link(self):
        worst, n = None, 0
        for a, b, net in counts():
            for order in ((), ("ethernet",), ("tracker",), ("ethernet", "tracker"), ("tracker", "ethernet")):
                lamp = Lamp(self, a, b, net)
                for feature in order:
                    getattr(lamp, feature)()
                n += 1
                case = (lamp.low, "%d + %d + %d network LEDs, %s" % (a, b, net, " then ".join(order) or "nothing else"))
                worst = min(worst or case, case)
                self.assertGreaterEqual(lamp.low, LINK_NEEDS, "%s: on %s, %d LEDs driven" % (case[1], lamp.on, lamp.cap))
        print("%d combinations; the tightest leaves %d B (%s)" % (n, *worst))

    def test_what_ran_before_still_runs(self):
        """The margins don't switch off what 1.19.5 lamps have on (#1703's shapes)."""
        for a, b, net in ((343, 0, 1277), (810, 810, 0), (1024, 1024, 0)):
            lamp = Lamp(self, a, b, net)
            lamp.ethernet()
            self.assertEqual((lamp.on, lamp.cap), ({"ethernet"}, a + b + net))


if __name__ == "__main__":
    unittest.main()
