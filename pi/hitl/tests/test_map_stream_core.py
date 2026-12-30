"""map_stream_core: windows, map identity, and the verdict from the stamped serial log."""

from __future__ import annotations

import unittest

import map_stream_core as core
import pytest

T0 = 1_700_000_000 - (1_700_000_000 % 86400)  # a UTC midnight


def net(s: int, gap_us: int) -> str:
    return f"10:00:{s:02d}.000Z [net] t={s * 1000} segs=1 ring_full=0 loop_gap_max={gap_us}us\n"


class FakeLed:
    def __init__(self, i: int, xyz: list[float]) -> None:
        self.id = i
        self.xyz = xyz


class FakeMap:
    def __init__(self, flat: dict) -> None:
        m = flat["map"]
        self.map_id = m["map_id"]
        self.led_count = m["led_count"]
        self.leds = [FakeLed(x["id"], list(x["xyz"])) for x in m["leds"]]


def upload(leds: int, a: int, b: int, rtt: list[float], unanswered: int = 0) -> core.Upload:
    return core.Upload(
        leds=leds,
        t0=T0 + 36000 + a,
        t1=T0 + 36000 + b,
        rtt_ms=rtt,
        unanswered=unanswered,
        windows=7,
    )


@pytest.mark.requirements("PR-56")
class MapStreamTest(unittest.TestCase):
    def test_windows(self) -> None:
        self.assertEqual([len(w) for w in core.windows(b"x" * 9000)], [4096, 4096, 808])
        self.assertEqual(core.windows(b""), [b""])

    def test_maps_differ_by_phase(self) -> None:
        a = core.test_map(580, "a")
        b = core.test_map(580, "a", phase=1.0)
        self.assertEqual(a["map"]["led_count"], 580)
        self.assertNotEqual(a["map"]["leds"][3]["xyz"], b["map"]["leds"][3]["xyz"])

    def test_map_matches(self) -> None:
        want = core.test_map(20, "k", phase=2.0)
        self.assertEqual(core.map_matches(FakeMap(want), want), (True, ""))
        other = FakeMap(core.test_map(20, "k", phase=3.0))
        ok, why = core.map_matches(other, want)
        self.assertFalse(ok)
        self.assertIn("xyz", why)
        ok, why = core.map_matches(FakeMap(core.test_map(19, "k", phase=2.0)), want)
        self.assertIn("led_count", why)
        ok, why = core.map_matches(FakeMap(core.test_map(20, "j", phase=2.0)), want)
        self.assertIn("map_id", why)
        f = FakeMap(want)
        f.leds[5].xyz[1] += 2e-5  # F24 storage rounding is no difference
        self.assertTrue(core.map_matches(f, want)[0])
        # The board keeps positions for its store's LEDs only: the first `kept` compare.
        k = FakeMap(want)
        k.leds = k.leds[:12]
        self.assertTrue(core.map_matches(k, want, kept=12)[0])
        self.assertIn("led_count", core.map_matches(k, want, kept=15)[1])

    def test_gaps_only_in_upload_spans(self) -> None:
        log = net(5, 50_000) + net(10, 900_000) + net(15, 60_000) + net(20, 700_000)
        ups = [upload(580, 6, 9, [50.0])]
        g = core.gaps_in(log, ups)
        # The window 5..10 s overlaps 6..9; 15..20 does not.
        self.assertEqual([x["gap_us"] for x in g], [900_000])
        self.assertEqual(g[0]["leds"], 580)

    def test_late_in_span(self) -> None:
        log = "10:00:10.000Z [late] n=1 max=30000 ago_ms=2000\n10:00:30.000Z [late] n=1 max=20000 ago_ms=100\n"
        self.assertEqual(
            [x["max_us"] for x in core.late_in(log, [upload(1024, 7, 9, [])])], [30000]
        )

    def test_verdict_pass(self) -> None:
        ups = [upload(580, 6, 9, [40.0, 90.0]), upload(1024, 11, 14, [60.0])]
        gaps = [{"a": 0, "b": 0, "gap_us": 120_000, "leds": 580}]
        cuts = [core.Cut("after window 1", "old"), core.Cut("with the last window", "new")]
        v, why = core.verdict(ups, gaps, (True, "new"), cuts)
        self.assertEqual(v, "PASS", why)
        self.assertIn("worst loop gap 120 ms", why)

    def test_verdict_fails_each_clause(self) -> None:
        ok_gaps = [{"a": 0, "b": 0, "gap_us": 100_000, "leds": 580}]
        ups = [upload(580, 6, 9, [40.0])]
        cuts = [core.Cut("x", "old")]
        cases = [
            (
                [upload(580, 6, 9, [40.0])],
                [{"a": 0, "b": 0, "gap_us": 201_000, "leds": 580}],
                (True, ""),
                cuts,
                "loop gap 201 ms",
            ),
            (
                [upload(580, 6, 9, [40.0], unanswered=2)],
                ok_gaps,
                (True, ""),
                cuts,
                "2 control probe(s) unanswered",
            ),
            (
                [upload(580, 6, 9, [40.0, 401.0])],
                ok_gaps,
                (True, ""),
                cuts,
                "control round trip 401 ms",
            ),
            (ups, ok_gaps, (False, "other: no stored map"), cuts, "map after restart"),
            (ups, ok_gaps, (True, ""), [core.Cut("x", "other: torn")], "reset x: other: torn"),
            (ups, ok_gaps, (True, ""), [core.Cut("x", "unreachable: timeout")], "unreachable"),
            (ups, [], (True, ""), cuts, "no [net] status window"),
            ([], [], (True, ""), cuts, "no upload ran"),
        ]
        for u, g, restart, c, want in cases:
            v, why = core.verdict(u, g, restart, c)
            self.assertEqual(v, "FAIL", want)
            self.assertIn(want, why)

    def test_large_map_must_go_as_windows(self) -> None:
        u = upload(1024, 6, 9, [40.0])
        u.windows = 1
        v, why = core.verdict([u], [{"a": 0, "b": 0, "gap_us": 1, "leds": 1024}], (True, ""), [])
        self.assertIn("did not go as windows", why)


if __name__ == "__main__":
    unittest.main()
