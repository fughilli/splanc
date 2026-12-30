import unittest

from dut_ble_name import dut_ble_name, name_from_serial


class DutBleNameTest(unittest.TestCase):
    def test_known_boards(self):
        # amd-rig's old c6-a (its catalog pinned "Led Widget CE0824", seen on the air).
        self.assertEqual(name_from_serial("8C:FD:49:11:32:18"), "Led Widget CE0824")
        # The bench C6 #0 advertised "Led Widget E334E7"; c6-b "Led Widget 43C7C4".
        self.assertEqual(name_from_serial("58:E6:C5:11:FC:B0"), "Led Widget E334E7")
        self.assertEqual(name_from_serial("58e6c5f983c8"), "Led Widget 43C7C4")

    def test_bt_mac_carry(self):
        # base + 2 carries into the next byte.
        self.assertEqual(
            name_from_serial("00:00:00:00:00:FF"),
            name_from_serial("00:00:00:00:00:FF".replace(":", "-")),
        )
        self.assertNotEqual(
            name_from_serial("00:00:00:00:00:FF"), name_from_serial("00:00:00:00:00:01")
        )

    def test_not_a_mac(self):
        self.assertEqual(name_from_serial("R95N90G5WSB"), "")
        self.assertEqual(name_from_serial(""), "")

    def test_pinned_name_wins_placeholder_ignored(self):
        env = {"HITL_DUT_BLE_NAME": "Led Widget ABCDEF", "HITL_ADAPTER_SERIAL": "8C:FD:49:11:32:18"}
        self.assertEqual(dut_ble_name(env), "Led Widget ABCDEF")
        env = {"HITL_DUT_BLE_NAME": "{usb_serial}", "HITL_ADAPTER_SERIAL": "8C:FD:49:11:32:18"}
        self.assertEqual(dut_ble_name(env), "Led Widget CE0824")
        self.assertEqual(
            dut_ble_name({"HITL_ADAPTER_SERIAL": "8C:FD:49:11:32:18"}), "Led Widget CE0824"
        )
        self.assertEqual(dut_ble_name({}), "")


if __name__ == "__main__":
    unittest.main()
