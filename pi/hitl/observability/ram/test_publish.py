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

    def test_daily_rows_pair_memory_with_merges(self):
        st = self.state()
        commit = lambda t, msg: {"commit": {"message": msg, "committer": {"date": t}}}  # noqa: E731
        p.add_merges(
            st,
            [
                commit("2026-12-01T10:00:00Z", "One (#1)\n\nbody (#9)"),
                commit("2026-12-01T11:00:00Z", "Two (fixes #1) (#2)"),
                commit("2026-12-03T01:00:00Z", "One (#1)"),  # seen again later: counted once
                commit("2026-12-01T12:00:00Z", "refresh dataset [skip ci]"),
                commit("2026-11-30T12:00:00Z", "Before the first run (#3)"),
            ],
        )
        for rid, (day, tests, free) in enumerate(
            [("01", 40, 9000), ("01", 50, 11000), ("01", 2, 50), ("02", 3, 60), ("03", 40, 7000)]
        ):
            agg = {"tests": tests, "min_free": free, "min_dma_max": None}
            run = {"id": rid, "head_sha": "a" * 40, "created_at": f"2026-12-{day}T05:00:00Z"}
            p.add_runtime(st, run, {p.DAILY_LANE: {"agg": agg, "tests": {}}})
        rows = p.daily_rows(st)
        self.assertEqual([r["t"][:10] for r in rows], [f"2026-12-0{d}" for d in (1, 2, 3)])
        self.assertEqual([r["merged"] for r in rows], [2, 0, 0])
        self.assertEqual([r["merged_memory"] for r in rows], [0, 0, 0])
        self.assertEqual([r["runs"] for r in rows], [2, 0, 1])
        self.assertEqual([r["min_free"] for r in rows], [10000, None, 7000])
        self.assertIsNone(rows[0]["min_dma_max"])

    def test_memory_titles(self):
        for t in ("player: 12 KB less heap", "OTA: smaller (-176 KB P4 image)", "Image size gate"):
            self.assertTrue(p.MEMORY_TITLE.search(t), t)
        for t in ("mesh: 3-board gangs", "app: program a lamp", "Loop editor (#12)"):
            self.assertFalse(p.MEMORY_TITLE.search(t), t)

    def growth_state(self):
        st = p.empty_state()
        for i, (bss, extra) in enumerate([(5000, 0), (5200, 300), (5100, 300), (5100, 0)]):
            sn = snap("abcd"[i], f"2026-12-0{min(i, 2) + 1}T0{i}:00:00Z", bss, extra_obj=extra)
            sn["image"] = {"bytes": 100000 + bss + extra, "line": 110000}
            p.add_snapshot(st, sn)
        return st

    def test_daily_growth_counts_each_build(self):
        g = p.daily_growth(self.growth_state())
        self.assertEqual(
            g["2026-12-02"],
            {
                "flash_added": 500,
                "flash_freed": 0,
                "ram_added": 500,
                "ram_freed": 0,
                "flash_room": 4500,
                "ram_room": -2164,
            },
        )
        self.assertEqual((g["2026-12-03"]["ram_added"], g["2026-12-03"]["ram_freed"]), (0, -400))
        self.assertEqual(g["2026-12-03"]["flash_room"], 4900)

    def test_growth_rows_per_component(self):
        st = self.growth_state()
        for s in st["static"][p.DAILY_LANE].values():
            s["ram_components"] = None  # as stored before the field existed
        p.prune(st)
        rows = {r["component"]: r for r in p.growth_rows(st) if r["kind"] == "ram"}
        self.assertEqual(
            rows["rust:player"],
            {
                "kind": "ram",
                "component": "rust:player",
                "added": 200,
                "freed": -100,
                "net": 100,
                "now": 5100,
            },
        )
        self.assertEqual((rows["//fw:new"]["net"], rows["//fw:new"]["now"]), (0, 0))

    def test_daily_rows_empty_without_data(self):
        self.assertEqual(p.daily_rows(p.empty_state()), [])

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
        self.assertIsNone(rows[1]["image_headroom"])  # no image in this snapshot

    def test_history_rows_image_headroom(self):
        st = p.empty_state()
        s = snap("a", "2026-12-01T00:00:00Z", 5000)
        s["image"] = {
            "bytes": 3_133_000,
            "slot": 3_145_728,
            "line": 3_137_536,
            "warn_line": 3_129_344,
        }
        p.add_snapshot(st, s)
        row = p.history_rows(st)[0]
        self.assertEqual(row["image_headroom"], 12_728)
        self.assertEqual(row["image_margin_left"], 4_536)
        self.assertEqual(row["image_warn_left"], -3_656)

    def test_flash_compare(self):
        st = p.empty_state()
        main = snap("a", "2026-12-01T00:00:00Z", 5000)
        main["image"] = {"bytes": 2_000_000, "line": 2_293_760}
        p.add_snapshot(st, main)
        assets = {
            "ram-history.json": p.dumps(p.history_rows(st)),
            "ram-esp32c6_netstack.json": p.dumps(p.target_asset(st, "esp32c6_netstack")),
        }
        pr = snap("b", "2026-12-02T00:00:00Z", 5000)
        pr["image"] = {"bytes": 2_290_000, "line": 2_293_760}
        pr["regions"]["flash_text"] += 4096
        pr["objects"].append(
            {"region": "flash_text", "component": "rust:mesh", "object": "mesh", "bytes": 4096}
        )
        real = p.release_asset
        p.release_asset = lambda repo, name: assets.get(name)
        try:
            hist = json.loads(assets["ram-history.json"])
            md = "\n".join(p.flash_compare([pr], hist, "o/r"))
            self.assertIn(
                "| esp32c6_netstack | 2,290,000 | +290,000 | +4,096 | 0 | +3,760 B (low) |", md
            )
            self.assertIn("| +4,096 | `rust:mesh` |", md)
            pr["image"]["bytes"] = 2_300_000
            md = "\n".join(p.flash_compare([pr], hist, "o/r"))
            self.assertIn("-6,240 B **over: the image size gate fails**", md)
            # Two levels: passing, but above the warn line.
            pr["image"] = {"bytes": 2_285_000, "line": 2_293_760, "warn_line": 2_285_568 - 8192}
            md = "\n".join(p.flash_compare([pr], hist, "o/r"))
            self.assertIn("+8,760 B **low: 7,624 B under the gate's warn level**", md)
        finally:
            p.release_asset = real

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
