"""publish: the state and the Grafana assets built from it."""

import json
import unittest

import publish as p


def snap(sha, t, bss, extra_obj=0):
    objects = [
        {"region": "dram_bss", "component": "rust:player", "object": "player::fx", "bytes": bss},
        {"region": "iram", "component": "sdk:libpp.a", "object": "pp.o", "bytes": 1000},
        {"region": "flash_text", "component": "sdk:libpp.a", "object": "pp.o", "bytes": 9999},
    ]
    symbols = [
        {
            "region": "dram_bss",
            "component": "rust:player",
            "object": "player::fx",
            "symbol": "player::fx::ARENA",
            "raw": "",
            "bytes": bss,
        }
    ]
    if extra_obj:
        objects.append(
            {"region": "dram_bss", "component": "//fw:new", "object": "new.o", "bytes": extra_obj}
        )
        symbols.append(
            {
                "region": "dram_bss",
                "component": "//fw:new",
                "object": "new.o",
                "symbol": "g_new",
                "raw": "g_new",
                "bytes": extra_obj,
            }
        )
    return {
        "target": "esp32c6_netstack",
        "title": "C6",
        "commit": {
            "sha": sha * 40,
            "short": sha * 9,
            "time": t,
            "subject": f"change ({sha})",
            "pr": 7,
        },
        "regions": {
            "iram": 1000,
            "dram_data": 0,
            "dram_bss": bss + extra_obj,
            "rtc": 0,
            "psram": 0,
            "flash_text": 9999,
            "flash_rodata": 0,
        },
        "static_ram": 1000 + bss + extra_obj,
        "sram_bytes": 512 * 1024,
        "budget": {
            "predicted_boot_heap": 150000 - extra_obj,
            "need_1024x2": 151864,
            "headroom": -1864 - extra_obj,
        },
        "objects": objects,
        "symbols": symbols,
        "coverage": {},
    }


class PublishTest(unittest.TestCase):
    def state(self):
        st = p.empty_state()
        p.add_snapshot(st, snap("a", "2026-12-01T00:00:00Z", 5000))
        p.add_snapshot(st, snap("b", "2026-12-02T00:00:00Z", 5200, extra_obj=300))
        p.prune(st)
        return st

    def test_target_asset_dense_and_aligned(self):
        a = p.target_asset(self.state(), "esp32c6_netstack")
        self.assertEqual([c["s"] for c in a["commits"]], ["b" * 9, "a" * 9])  # newest first
        objs = {(o["k"], o["o"]): o["v"] for o in a["objects"]}
        self.assertEqual(objs[("rust:player", "player::fx")], [5200, 5000, 0])  # + trailing 0
        self.assertEqual(objs[("//fw:new", "new.o")], [300, 0, 0])
        self.assertNotIn(("sdk:libpp.a", "pp.o", "flash"), objs)  # flash is not in object rows
        self.assertEqual(objs[("sdk:libpp.a", "pp.o")], [1000, 1000, 0])
        syms = {o["s"]: o["v"] for o in a["symbols"]}
        self.assertEqual(syms["g_new"], [300, 0, 0])
        comps = {c["k"]: c["v"] for c in a["components"]}
        self.assertEqual(comps["rust:player"], [5200, 5000, 0])

    def test_flame_rows_nest(self):
        a = p.target_asset(self.state(), "esp32c6_netstack")
        rows = [r for r in a["flame"] if r["c"] == 0]
        self.assertEqual(rows[0]["label"], "static RAM")
        self.assertEqual(rows[0]["value"], 1000 + 5200 + 300)
        # Every node's value = its children's values + self.
        for i, r in enumerate(rows):
            kids = 0
            for c in rows[i + 1 :]:
                if c["level"] <= r["level"]:
                    break
                if c["level"] == r["level"] + 1:
                    kids += c["value"]
            if kids:
                self.assertEqual(r["value"], kids + r["self"], r)

    def test_history_rows(self):
        rows = p.history_rows(self.state())
        self.assertEqual([r["short"] for r in rows], ["a" * 9, "b" * 9])
        self.assertEqual(rows[1]["headroom"], -2164)
        self.assertEqual(rows[1]["static_ram"], 6500)

    def test_state_roundtrip(self):
        st = self.state()
        st2 = p.load_state(p.save_state(st))
        self.assertEqual(json.loads(p.dumps(st)), json.loads(p.dumps(st2)))

    def test_prune_windows(self):
        st = p.empty_state()
        for i in range(p.SYMBOL_WINDOW + 3):
            p.add_snapshot(
                st,
                snap(
                    chr(ord("a") + i % 26) + str(i),
                    "2026-11-%02dT00:00:00Z" % (i % 28 + 1),
                    100 + i,
                ),
            )
        p.prune(st)
        with_syms = [s for s in st["static"]["esp32c6_netstack"].values() if s["symbols"]]
        self.assertLessEqual(len(with_syms), p.SYMBOL_WINDOW)


if __name__ == "__main__":
    unittest.main()
