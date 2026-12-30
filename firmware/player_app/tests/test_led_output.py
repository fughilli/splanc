"""Light data leaves the player through one function of the LED driver (led_output_test.cc runs it).

DEMO ONLY, like the ceiling: with a second way out, the ceiling at 12 V would have a hole."""

import glob
import os
import re
import unittest

APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SENDS = re.compile(
    r"\b(parlio_tx_unit_transmit|rmt_transmit|rmtWrite\w*|neopixelWrite|rgbLedWrite|"
    r"led_strip_refresh|FastLED|spi_device_\w*transmit|i2s_channel_write)\s*[(.]"
)


def code(path: str) -> str:
    with open(path, encoding="utf-8") as f:
        return re.sub(r"//.*", "", f.read())


class LedOutput(unittest.TestCase):
    def test_one_way_out(self):
        files = glob.glob(os.path.join(APP, "*.cpp")) + glob.glob(os.path.join(APP, "*.h"))
        names = {os.path.basename(p) for p in files}
        self.assertTrue(
            {"main.cpp", "mini_board.cpp", "sensor_bus.cpp", "ws2812_parlio.cpp"} <= names
        )
        found = {
            (os.path.basename(p), m[1])
            for p in files
            for m in SENDS.finditer(code(p))
            if os.path.basename(p)
            != "ws2812_rmt.cpp"  # another build's driver: refuses the ceiling
        }
        self.assertEqual(found, {("ws2812_parlio.cpp", "parlio_tx_unit_transmit")})

    def test_the_other_driver_refuses_the_ceiling(self):
        self.assertRegex(
            code(os.path.join(APP, "ws2812_rmt.cpp")),
            r"#if defined\(LM_MINI_12V_CEILING_PCT\)\s*#error",
        )


if __name__ == "__main__":
    unittest.main()
