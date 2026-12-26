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
49358346951 [stack] free loopTask=7888 render=4884 xmit=1160 logdrain=0 esp_timer=1640 wifi=0 \
ble_ll=1616 tmrsvc=1276 internal=21768 dma_max=9020
garbled [stack] free loopTask=7000=1 render=4000
[heap] alloc FAILED: 4096 B caps=0x800 in foo  (free=100 max=50)
23:12:18.230Z [heap] steps 2:159816 3:159816 4:158564 5:158564 6:158456 7:113004 8:98144 9:97820 \
10:96040 11:95864 12:95864 13:95864 14:95648 15:71512 16:69932 17:42652 18:42656
garbled [heap] steps 2:1 3:
[log] ring hwm=2100/8192 drops=0
[log] ring hwm=6100/8192 drops=12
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
            s["stack_free"],
            {
                "loopTask": 7888,
                "render": 4884,
                "xmit": 1160,
                "logdrain": 1140,
                "esp_timer": 1640,
                "ble_ll": 1616,
                "tmrsvc": 1276,
            },
        )
        self.assertEqual(s["tls_peak"], 7752)
        self.assertEqual(s["alloc_failed"], 1)
        self.assertEqual(s["setup_free"], 159816)
        self.assertEqual(s["step_led"], 158456 - 98144)
        self.assertEqual(s["step_ble"], 95648 - 71512)
        self.assertEqual(s["step_tls"], 71512 - 69932)
        self.assertEqual(s["step_wifi"], 69932 - 42652)
        self.assertEqual(s["log_hwm"], 6100)
        self.assertEqual(s["log_drops"], 12)

    def test_mesh_tick_stack(self):
        # The [stack] line carries meshtick= while the mesh is on (D-966 step 1): its minimum
        # over a run is the tick stack's measured peak (docs/design/mesh-ram-plan.md step 3).
        log = (
            "[stack] free loopTask=8528 render=4884 internal=31768 dma_max=12020\n"
            "[stack] free loopTask=8528 render=4884 internal=31768 dma_max=12020 meshtick=8856\n"
            "[stack] free loopTask=8528 render=4884 internal=30768 dma_max=12020 meshtick=3564\n"
        )
        self.assertEqual(rt.summarize(rt.parse_log(log))["stack_free"]["meshtick"], 3564)

    def test_steps_missing_phase(self):
        s = rt.summarize(rt.parse_log("[heap] steps 2:1000 14:900 15:800\n"))
        self.assertEqual(s["setup_free"], 1000)
        self.assertEqual(s["step_ble"], 100)
        self.assertIsNone(s["step_wifi"])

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
