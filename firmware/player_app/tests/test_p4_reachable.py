"""No permitted setting takes the memory a P4 lamp is reached with.

A P4 lamp reaches Wi-Fi and Bluetooth only through its C6. The link's buffers and its drivers'
reserve are static (net_arena.h), so test_p4_internal_ram_budget covers the link itself. This
walks what the settings share: every combination of LED counts (one and two outputs, network
LEDs), Ethernet (stored, so its reserve comes before the LED buffers, or switched on later) and
the tracker, in every order, through the firmware's own sizing rules (main.cpp led_store_begin,
eth_p4.cpp, tracker_service.cpp) and the measured costs (p4_internal_ram_budget.json). At the
lowest point the shared internal heap must still hold what a running lamp takes from it at the
same time (running_needs). Saving needs none of it: its task is static. A feature that doesn't
fit is the one that stays off; the combinations where that is the tracker are listed.
"""

import itertools
import json
import os
import re
import unittest

import test_boot_heap_budget as bhb
import test_p4_internal_ram_budget as ram

MAX_LEDS = 2048
DEFAULT_LEDS = 512


def counts():
    some = [0, 1, 60, 256, 343, 511, 512, 513, 640, 810, 900, 1000, 1023, 1024]
    for a, b in itertools.product(some, some):
        for net in (0, 1, 340, 680, 1024, 1277, MAX_LEDS - a - b):
            if net >= 0 and a + b + net <= MAX_LEDS:
                yield a, b, net


class Lamp:
    """The shared internal DMA heap of one start, by the firmware's rules."""

    def __init__(self, t, a, b, net, eth_stored):
        self.t, m = t, t.manifest
        self.free = self.low = ram.predicted(m, t.heap_start)
        self.on = set()
        if eth_stored:
            self.take(t.eth_block)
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
        self.take(self.need(cap, wire if c0 and c1 else cap))
        self.take(m["setup"]["bytes"] + m["running"]["bytes"])
        if eth_stored:
            self.on.add("ethernet")
            self.take(m["eth_shared"]["bytes"])

    def need(self, leds, wire):
        """led_need_bytes: linear in both, from the two measured sizes (balanced outputs)."""
        m = self.t.manifest
        per_led = (m["led_buffers"]["2048"] - m["led_buffers"]["1024"]) / 1024
        fixed = m["led_buffers"]["1024"] - 1024 * per_led
        # leds[] is 3 B per LED; the rest of the measured cost is the transmit buffer's.
        return int(3 * leds + (per_led - 3) * wire + fixed + m["dither_bytes_per_led"] * leds)

    def take(self, n):
        self.free -= n
        self.low = min(self.low, self.free)

    def ethernet(self):
        # eth_p4_apply: nothing is taken unless the floor stays free beside lwIP's start and the
        # reserve's block, or "not started" (tried again; the next restart takes it first).
        shared = self.t.manifest["eth_shared"]["bytes"]
        if self.free >= self.t.eth_block + self.t.floor + self.t.eth_first:
            self.on.add("ethernet")
            self.take(shared + self.t.eth_block)

    def tracker(self):
        if self.free >= self.t.tracker_needs:
            self.on.add("tracker")
            self.take(self.t.tracker_takes)

    def mesh(self):
        if self.free >= self.t.load_free:
            self.on.add("mesh")  # its stack only while a share is staged
            self.low = min(self.low, self.free - self.t.load_stack)


class P4ReachableTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        def read(var):
            with open(bhb.runfile(os.environ[var])) as f:
                return f.read()

        def kb(name, text):
            m = re.search(r"\b%s = (\d+) \* 1024[,;]" % name, text)
            assert m, "%s not found" % name
            return int(m.group(1)) * 1024

        cls.manifest = json.loads(read("MANIFEST"))
        main_cpp, trk, link = read("MAIN_CPP"), read("TRACKER_CPP"), read("LINK_TRANSPORT_CPP")
        cls.heap_start, _, _, _ = bhb.layout(
            bhb.runfile(os.environ["ELF"]), ram.HP_SRAM, ram.LP_SRAM
        )
        cls.led_reserve = bhb.main_cpp_const(main_cpp, "kP4DmaReserve")
        cls.arena_h = read("NET_ARENA_H")
        cls.floor = ram.arena_const(cls.arena_h, "kSharedHeapFloor")
        cls.eth_block = ram.arena_const(cls.arena_h, "kNetArenaEthBytes") + ram.LINE
        stack = kb("kTaskStack", trk)
        cls.eth_first = ram.arena_const(cls.arena_h, "kEthSharedBytes")
        usb = int(re.search(r"kUsbTaskStack = (\d+);", read("USB_TRACKER_H")).group(1))
        cls.usb_rest = kb("kUsbHostRest", trk)
        cls.leave = kb("kLeaveFree", trk)
        cls.tracker_needs = stack + 2 * usb + cls.usb_rest + cls.leave
        need = cls.manifest["running_needs"]
        cls.running_needs = sum(i["bytes"] for i in need["items"]) + need["margin"]
        # Started, plus a connected tracker's transfers.
        cls.tracker_takes = cls.manifest["tracker"]["bytes"] + 4608
        cls.load_free = kb("kLoadStackFree", link)
        cls.load_stack = ram.load_stack(link) + cls.manifest["mesh_load"]["overhead"]

    def test_what_is_left_free_covers_what_a_running_lamp_takes(self):
        self.assertGreaterEqual(self.leave, self.running_needs)
        self.assertGreaterEqual(self.floor, self.running_needs)
        self.assertGreaterEqual(self.eth_first, self.manifest["eth_shared"]["bytes"])
        self.assertLessEqual(self.tracker_takes, self.tracker_needs - self.leave)

    def test_every_combination_leaves_what_a_running_lamp_takes(self):
        worst, n, short = None, 0, {}
        later = ("ethernet", "tracker", "mesh")
        orders = [o for k in range(4) for o in itertools.permutations(later, k)]
        for a, b, net in counts():
            for stored in (False, True):
                for order in orders:
                    if stored and "ethernet" in order:
                        continue
                    lamp = Lamp(self, a, b, net, stored)
                    for feature in order:
                        if feature == "tracker" and lamp.free < self.tracker_needs:
                            key = (a, b, net, "stored" if stored else " then ".join(order))
                            short[key] = max(short.get(key, 0), self.tracker_needs - lamp.free)
                        getattr(lamp, feature)()
                    n += 1
                    what = (
                        "%d + %d + %d network LEDs, Ethernet %s, then %s: on %s, %d LEDs driven"
                        % (
                            a,
                            b,
                            net,
                            "stored" if stored else "not stored",
                            ", ".join(order) or "nothing",
                            sorted(lamp.on),
                            lamp.cap,
                        )
                    )
                    worst = min(worst or (lamp.low, what), (lamp.low, what))
        print("%d combinations; the tightest leaves %d B (%s)" % (n, *worst))
        print("%d where the tracker does not start:" % len(short))
        for key, missing in sorted(short.items(), key=lambda kv: -kv[1])[:40]:
            print("  %s: %d B missing" % (key, missing))
        self.assertGreaterEqual(worst[0], self.running_needs, worst[1])


if __name__ == "__main__":
    unittest.main()
