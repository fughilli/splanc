"""Unit tests for the ciperf pipeline: log parsing, cache families, asset build, dashboard."""

import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gen_dashboard  # noqa: E402
import ingest_ciperf as ing  # noqa: E402
import publish  # noqa: E402

TS = "2026-12-20T10:{:02d}:00.0000000Z "

BUILD_LOG = "\n".join(
    TS.format(i) + l
    for i, l in enumerate(
        [
            "Cache not found for input keys: bazel-disk-test-Linux-" + "a" * 64 + "-20431234567",
            "Cache restored from key: nix-Linux-test-" + "b" * 64,
            "INFO: Analyzed 812 targets (1203 packages loaded, 40000 targets configured).",
            "INFO: Elapsed time: 1674.3s, Critical Path: 410.2s",
            "INFO: 9123 processes: 2100 disk cache hit, 3000 internal, 4023 linux-sandbox.",
        ]
    )
)

HITL_LOG = "\n".join(
    TS.format(i) + l
    for i, l in enumerate(
        [
            "==================== Test output for //pi/hitl/harness:mesh_smoke:",
            "reserved: id=r1 on http://hitl-rig-1:8087 unit=c6-0 class=esp32c6 waited=600s",
            "reserved: id=r2 on http://hitl-rig-1:8087 unit=c6-1 class=esp32c6 waited=640s",
            "==================== Test output for //pi/hitl/harness:ota_gate:",
            "reserved: id=r3 on http://hitl-rig-2:8087 unit=c6-3 class=esp32c6 waited=30s",
            "INFO: Elapsed time: 3000.0s, Critical Path: 2900.0s",
            "//pi/hitl/harness:mesh_smoke                                     PASSED in 1300.5s",
            "//pi/hitl/harness:ota_gate                FLAKY, failed in 1 out of 2 in 1100.0s",
        ]
    )
)


class ParseLogTest(unittest.TestCase):
    def test_bazel_and_caches(self):
        out = ing.parse_log(BUILD_LOG, "test")
        self.assertEqual(out["caches"], {"bazel-disk-test": "miss", "nix-test": "hit"})
        (inv,) = out["bazel"]
        self.assertEqual((inv["elapsed"], inv["critical"], inv["targets"]), (1674.3, 410.2, 812))
        self.assertEqual(
            (inv["processes"], inv["disk_cache_hit"], inv["internal"]), (9123, 2100, 3000)
        )
        self.assertEqual(out["tests"], {})  # only hitl_tests logs carry tests

    def test_hitl_tests_and_waits(self):
        out = ing.parse_log(HITL_LOG, "hitl_tests")
        smoke = out["tests"]["//pi/hitl/harness:mesh_smoke"]
        self.assertEqual((smoke["status"], smoke["secs"], smoke["attempts"]), ("PASSED", 1300.5, 1))
        self.assertEqual((smoke["wait"], smoke["reservations"]), (1240, 2))
        ota = out["tests"]["//pi/hitl/harness:ota_gate"]
        self.assertEqual((ota["status"], ota["attempts"], ota["failed_attempts"]), ("FLAKY", 2, 1))
        self.assertEqual(ota["wait"], 30)
        self.assertEqual(out["waits"][2]["rig"], "hitl-rig-2")


class FamilyTest(unittest.TestCase):
    def test_families(self):
        h = "c" * 64
        self.assertEqual(ing._family(f"bazel-disk-fw-Linux-{h}-20431234567"), "bazel-disk-fw")
        self.assertEqual(ing._family(f"bazel-disk-Linux-{h}"), "bazel-disk")
        self.assertEqual(ing._family(f"nix-Linux-firmware-{h}"), "nix-firmware")


class AssetsTest(unittest.TestCase):
    def test_ci_assets_from_empty_dataset(self):
        a = publish.ci_assets({"runs": [], "prs": [], "generated": "2026-12-21T00:00:00Z"}, [])
        self.assertEqual(a["ciperf-pipelines.json"], [])
        self.assertEqual(a["ciperf-annotations.json"], [])

    def test_annotations_for_merged_optimizations(self):
        data = {
            "runs": [],
            "generated": "2026-12-21T00:00:00Z",
            "prs": [
                {"number": 1245, "merged": "2026-12-21T09:00:00Z", "labels": []},
                {"number": 7, "merged": None, "labels": ["ci-perf"]},
            ],
        }
        a = publish.ci_assets(data, [{"pr": 1245, "title": "cache", "expect": "-14 min"}])
        self.assertEqual(
            a["ciperf-annotations.json"],
            [{"t": "2026-12-21T09:00:00Z", "title": "#1245 cache", "text": "-14 min"}],
        )


class DashboardTest(unittest.TestCase):
    def test_committed_dashboard_is_current(self):
        with open(gen_dashboard.OUT) as f:
            self.assertEqual(
                json.load(f), json.loads(gen_dashboard.render()), "run gen_dashboard.py"
            )


if __name__ == "__main__":
    unittest.main()
