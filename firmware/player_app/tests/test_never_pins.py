"""The pins a setting may never take: one list in three places, and never a board's default."""

import os
import re
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)


def read(path: str) -> str:
    with open(os.path.join(APP, path), encoding="utf-8") as f:
        return f.read()


def numbers(text: str) -> set[int]:
    return {int(n) for n in re.findall(r"\d+", re.sub(r"//.*", "", text))}


def header(name: str) -> set[int]:
    m = re.search(name + r"\[\] = \{(.*?)\};", read("never_pins.h"), re.S)
    assert m, name
    return numbers(m[1])


def board(path: str) -> dict[int, str]:
    pins = re.findall(r"gpio:\s*(\d+)\s+safety:\s*PIN_SAFETY_(\w+)", read(path))
    return {int(g): s for g, s in pins}


class NeverPins(unittest.TestCase):
    def test_p4_header_board_list_and_ethernet_agree(self):
        never = header("kNeverP4")
        avoid = {g for g, s in board("board_caps_p4.textproto").items() if s == "AVOID"}
        self.assertEqual(never, avoid)
        m = re.search(
            r"NEVER_GPIOS: \[i32; (\d+)\] = \[(.*?)\]",
            read(os.path.join("..", "netout", "src", "config.rs")),
        )
        self.assertEqual(never, numbers(m[2]))
        self.assertEqual(int(m[1]), len(never))
        self.assertTrue({14, 15, 16, 17, 18, 19, 54} <= never, "the wires to the C6")

    def test_c6_usb_and_flash(self):
        never = header("kNeverC6")
        self.assertEqual(never, {12, 13} | set(range(24, 31)))

    def test_mini_supply_pin(self):
        self.assertEqual(header("kNeverMini"), header("kNeverC6") | {5, 15})
        self.assertIn("kMiniSupplyGpio = 15;", read("never_pins.h"))
        self.assertIn("kGpioRail12V = 15;", read("mini_power.h"))
        self.assertIn("kMiniPortResetGpio = 5;", read("never_pins.h"))
        self.assertIn("kGpioExpReset = 5", read("mini_power.h"))
        # A driver's input would do too: the pull-up beats the board's pull-down.
        self.assertIn("!lm_pins::mini_power(pin)", read("sensor_bus.cpp"))

    def test_only_the_user_sets_the_strips_voltage(self):
        src = read("mini_board.cpp")
        self.assertEqual(
            re.findall(r'(?:nvs_put\(|putUChar\()"mini_rail".*', src),
            ['putUChar("mini_rail", v12 ? 1 : 0);'],
        )
        self.assertEqual(
            re.findall(r"g_want_12v = .*", src),
            [
                "g_want_12v = false, g_sel_12v = false;",
                'g_want_12v = p.getUChar("mini_rail", 0) != 0;',
                "g_want_12v = rail_12v != 0;",
            ],
        )

    def test_a_rail_fault_reaches_the_ports_first(self):
        # From the rail's decision to the write that switches the ports off nothing may wait,
        # apart from the way up to 12 V, which starts with the ports off.
        task = read("mini_board.cpp")
        start = task.index("rail.step(now, ports_off")
        write = task.index("wr8(kAddrExpander, kExpRegOut1, o)", start)
        between = re.sub(r"//.*", "", task[start:write])
        self.assertNotRegex(between, r"vTaskDelay|delay\w*\(|while \(|trace_print")
        self.assertEqual(between.count("rail_soft_ramp("), 1)
        self.assertRegex(between, r"if \(ro\.sel_12v\) \{[^}]*rail_soft_ramp\(")
        self.assertGreater(task.index("while (tracing)"), write)

    def test_no_recommended_pin_is_taken_away(self):
        for name, caps in (
            ("kNeverC6", "board_caps.textproto"),
            ("kNeverMini", "board_caps.textproto"),
            ("kNeverP4", "board_caps_p4.textproto"),
        ):
            good = {g for g, s in board(caps).items() if s == "RECOMMENDED"}
            self.assertTrue(good)
            self.assertFalse(good & header(name))


if __name__ == "__main__":
    unittest.main()
