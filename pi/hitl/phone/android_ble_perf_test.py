"""Unit tests for android_ble_perf's pure bits (no hardware)."""

import unittest

import android_ble_perf as bp


def _r(name, kbps, probes=None, ms=100):
    r = {
        "name": name,
        "bytes": 1000,
        "ms": ms,
        "kBps": kbps,
        "writes": 5,
        "writeMs": 1,
        "notifies": 1,
    }
    if probes is not None:
        r["probeMs"] = probes
    return r


class CheckTest(unittest.TestCase):
    def test_pass(self):
        st = {"results": [_r("map512", 40, [30, 60]), _r("effect#0", 20)]}
        # An effect's kB/s doesn't matter (its time is round trips), only its time.
        st["results"].append(_r("effect#1", 0.5, ms=900))
        self.assertEqual(bp.check(st, 15, 1500, 1500), [])

    def test_slow_map_and_starved_control(self):
        st = {"results": [_r("map2048", 2.0, [30, 4000, -1]), _r("effect#0", 1.0, ms=2400)]}
        fails = bp.check(st, 15, 1500, 1500)
        self.assertEqual(len(fails), 3, fails)
        self.assertIn("map2048", fails[0])
        self.assertIn("[4000, -1]", fails[1])
        self.assertIn("effect#0", fails[2])

    def test_missing_results(self):
        self.assertEqual(len(bp.check({"results": []}, 1, 1, 1)), 2)

    def test_device_lines(self):
        serial = "\n".join(
            [
                "[t=1] [ble] link interval 7.50 ms supervision 6000 ms mtu 247 dle tx 251 rx 251 "
                "phy tx 2 rx 2 ring drops 0",
                "[t=2] [player] heap=1",
                "[t=3] [upload] kind 0 id 4 done: 31 windows 120000 B in 1900 ms (device 300 ms, last window 40 ms)",
            ]
        )
        lines = bp.device_lines(serial)
        self.assertEqual(len(lines), 2)
        self.assertTrue(lines[0].startswith("[t=1] [ble] link"))


if __name__ == "__main__":
    unittest.main()
