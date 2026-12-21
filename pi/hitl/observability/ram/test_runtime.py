"""runtime: parsing the DUT serial logs' memory lines."""

import unittest

import runtime as rt

LOG = """\
#reset [led] capacity 512 LEDs (configured 0+0, tx buffer 512) = 15992 B; heap 152228 before, max 2048 LEDs
02:50:14.830Z [heap] boot done: internal free 33132, largest block 14324; PSRAM free 0
49348334270 [player-netstack] map=0 leds heap=31768 max=14324 min=30940 rekeys=0 tls=4752/10240 slots=0/2 \
slots_peak=0 big=944 fb=0 mode=0x00/0/0/0
49348336213 [stack] free loopTask=8528 render=4884 xmit=1160 logdrain=1140 internal=31768 dma_max=12020
49358344755 [player-netstack] map=0 leds heap=21768 max=9324 min=20940 rekeys=0 tls=7752/10240 slots=1/2 \
slots_peak=2 big=6485 fb=0 mode=0x02/2/0/0
49358346951 [stack] free loopTask=7888 render=4884 xmit=1160 logdrain=0 internal=21768 dma_max=9020
garbled [stack] free loopTask=7000=1 render=4000
[heap] alloc FAILED: 4096 B caps=0x800 in foo  (free=100 max=50)
"""


class RuntimeTest(unittest.TestCase):
    def test_parse_and_summarize(self):
        s = rt.summarize(rt.parse_log(LOG))
        self.assertEqual(s["boot_heap"], 152228)
        self.assertEqual(s["max_leds"], 2048)
        self.assertEqual(s["boot_free"], 33132)
        self.assertEqual(s["boot_largest"], 14324)
        self.assertEqual(s["min_free"], 20940)
        self.assertEqual(s["min_largest"], 9324)
        self.assertEqual(s["min_internal"], 21768)
        self.assertEqual(
            s["stack_free"], {"loopTask": 7888, "render": 4884, "xmit": 1160, "logdrain": 1140}
        )
        self.assertEqual(s["tls_peak"], 7752)
        self.assertEqual(s["alloc_failed"], 1)

    def test_no_memory_lines(self):
        self.assertIsNone(rt.summarize(rt.parse_log("hello\nworld\n")))

    def test_test_names_and_lanes(self):
        self.assertEqual(
            rt.test_of(
                "x/pi_hitl_harness_loaded_tls_netstack--c6-70c6bc--1840c4facca05b5a--dut0.log"
            ),
            ("loaded_tls_netstack", "c6-70c6bc"),
        )
        self.assertEqual(
            rt.test_of("pi_hitl_harness__mesh_gateway__serial-a-c6-877188-8dd6d0b9e6e93c3a.log"),
            ("mesh_gateway", "c6-877188"),
        )
        self.assertEqual(rt.lane_of("mesh_gateway"), "esp32c6_netstack_meshdev")
        self.assertEqual(rt.lane_of("frontend_relay"), "esp32c6_frontend")
        self.assertEqual(rt.lane_of("loaded_tls_netstack"), "esp32c6_netstack")

    def test_parse_run_aggregates_worst_case(self):
        other = LOG.replace("min=20940", "min=10000").replace("heap 152228", "heap 151788")
        run = rt.parse_run(
            {
                "pi_hitl_harness_a--c6-1--0123456789abcdef--dut0.log": LOG,
                "pi_hitl_harness_b--c6-2--0123456789abcdef--dut0.log": other,
                "pi_hitl_harness__mesh_x__serial-a-c6-3-0123456789abcdef.log": LOG,
            }
        )
        agg = run["esp32c6_netstack"]["agg"]
        self.assertEqual(agg["tests"], 2)
        self.assertEqual(agg["min_free"], 10000)
        self.assertEqual(agg["boot_heap_min"], 151788)
        self.assertEqual(agg["alloc_failed"], 2)
        self.assertIn("esp32c6_netstack_meshdev", run)


if __name__ == "__main__":
    unittest.main()
