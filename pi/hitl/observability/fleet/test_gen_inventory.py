#!/usr/bin/env python3
"""Unit tests for the fleet-inventory aggregation (offline: parses the 4 real
catalogs + fleet.json into the flat rows). No network / no bazel:

    python3 test_gen_inventory.py
"""

from __future__ import annotations

import os
import unittest

import gen_inventory as gi

HERE = os.path.dirname(os.path.abspath(__file__))


def _rows():
    fleet = gi.load_json(gi.FLEET_MAP)
    return gi.build_inventory(fleet, gi.RESERVE_DIR)


class TestIdentifier(unittest.TestCase):
    def test_explicit_env_serial(self):
        c = {"env": {"HITL_ADAPTER_SERIAL": "58:E6:C5:11:FC:B0"}}
        self.assertEqual(gi._identifier(c), "58:E6:C5:11:FC:B0")

    def test_suffixed_env_key_matched_by_prefix(self):
        # A rig's 2nd DUT uses HITL_ADAPTER_SERIAL_1 / HITL_TTY_1.
        c = {"env": {"HITL_ADAPTER_SERIAL_1": "58:E6:C5:11:FC:D8", "HITL_TTY_1": "/dev/ttyACM1"}}
        self.assertEqual(gi._identifier(c), "58:E6:C5:11:FC:D8")

    def test_udid_wins_over_other_markers(self):
        c = {"env": {"HITL_IOS_UDID": "00008110-000E5CE10251A01E", "HITL_TTY": "/dev/x"}}
        self.assertEqual(gi._identifier(c), "00008110-000E5CE10251A01E")

    def test_jtag_mac_parsed_from_devices_not_split_on_colon(self):
        # The MAC contains colons and the entry carries a ':/dev/ttyACM0' mount —
        # a naive split(':') would return a fragment.
        c = {
            "devices": [
                "/dev/serial/by-id/usb-Espressif_USB_JTAG_serial_debug_unit_58:E6:C5:F9:83:C8-if00:/dev/ttyACM0"
            ]
        }
        self.assertEqual(gi._identifier(c), "58:E6:C5:F9:83:C8")

    def test_port_keyed_and_serial_pinned(self):
        port = "/dev/serial/by-path/pci-0000:76:00.4-usb-0:1:1.0"
        keyed = {
            "devices": [port + ":/dev/ttyACM0"],
            "env": {"HITL_ADAPTER_SERIAL": "{usb_serial}"},
        }
        self.assertEqual(gi._identifier(keyed), "usb port pci-0000:76:00.4-usb-0:1:1.0")
        self.assertEqual(
            gi._identifier(dict(keyed, match_serial="7C:0C:5F:CB:7D:9C")), "7C:0C:5F:CB:7D:9C"
        )

    def test_darwin_usb_location_identifier(self):
        c = {"usb_location": "0x03110000", "env": {"HITL_ADAPTER_SERIAL": "{usb_serial}"}}
        self.assertEqual(gi._identifier(c), "usb location 0x03110000")

    def test_no_identifier(self):
        self.assertEqual(gi._identifier({}), "")


class TestInventory(unittest.TestCase):
    def setUp(self):
        self.rows = _rows()
        self.by_host: dict[str, list[dict]] = {}
        for r in self.rows:
            self.by_host.setdefault(r["host"], []).append(r)

    def _find(self, host, dut):
        for r in self.rows:
            if r["host"] == host and r["dut"] == dut:
                return r
        return None

    def test_all_hosts_present(self):
        # Every host in the map appears — including the Mac, whose metrics push
        # isn't wired yet (the catalog is static, so it shows regardless).
        self.assertEqual(
            set(self.by_host),
            {
                "hitl-rig-1",
                "hitl-rig-2",
                "hitl-rig-4",
                "hitl-rig-5",
                "amd-rig",
                "mac-mini",
                "hitl-rig-mac-2",
            },
        )

    def test_row_schema_stable(self):
        expected = {
            "host",
            "board",
            "unit",
            "dut",
            "type",
            "kind",
            "capabilities",
            "identifier",
            "discovered",
            "pin_only",
            "source",
        }
        for r in self.rows:
            self.assertEqual(set(r), expected)
            self.assertIsInstance(r["capabilities"], str)  # joined for the table
            self.assertIsInstance(r["discovered"], bool)
            self.assertIsInstance(r["pin_only"], bool)

    def test_sdr_composite_components_are_concrete_and_pinned(self):
        c60 = self._find("amd-rig", "c6-0")
        self.assertIsNotNone(c60)
        self.assertEqual(c60["unit"], "c6-sdr, c6-sdr-0")
        self.assertEqual(c60["kind"], "usb")
        self.assertTrue(c60["pin_only"])
        self.assertFalse(c60["discovered"])
        self.assertEqual(c60["identifier"], "usb port pci-0000:75:00.4-usb-0:1.4:1.0")
        self.assertIn("jtag", c60["capabilities"])
        # The HackRF component of the same composite unit.
        sdr = self._find("amd-rig", "sdr-0")
        self.assertEqual(sdr["type"], "hackrf-one")
        self.assertIn("sdr", sdr["capabilities"])

    def test_every_static_c6_is_a_pool_unit_except_the_rf_coupled_pair(self):
        # Every C6 on the static-catalog hosts is reservable on its own (2026-12-17):
        # the row lists the board's own unit next to the phone unit it also serves.
        for host, dut, units in (
            # c6-a is quarantined (stuck BOOT strap, 2026-12-21): the phone pairs with c6-b.
            ("amd-rig", "c6-b", "android-phone, android-emu, c6-b"),
            ("mac-mini", "c6-c", "ios-phone, c6-c"),
            ("mac-mini", "c6-d", "ios-phone-2, c6-d"),
            ("mac-mini", "c6-e", "c6-e"),
            ("hitl-rig-mac-2", "c6-red", "ios-16e, c6-red"),
            (
                "hitl-rig-mac-2",
                "coil",
                "ios-16e+coil, ios-15+coil, android-qr+coil, android-2m+coil, coil",
            ),
        ):
            row = self._find(host, dut)
            self.assertIsNotNone(row, (host, dut))
            self.assertEqual(row["unit"], units)
            self.assertFalse(row["pin_only"], (host, dut))
            self.assertIn("wss-app", row["capabilities"])
        # A quarantined board keeps its own unit (repair checks by --unit) but no
        # flash/radio caps, so nothing schedules onto it.
        qa = self._find("amd-rig", "c6-a")
        self.assertEqual(qa["unit"], "c6-a")
        self.assertIn("quarantine", qa["capabilities"])
        self.assertNotIn("flash", qa["capabilities"])
        # The SDR-tee'd pair: wired-only, pin-only, no radio caps.
        for dut in ("c6-0", "c6-1"):
            row = self._find("amd-rig", dut)
            self.assertEqual(row["type"], "esp32c6-rf-coupled")
            self.assertTrue(row["pin_only"])
            self.assertIn("rf:sdr-coupled", row["capabilities"])
            for radio in ("improv", "wss-app", "led-strip"):
                self.assertNotIn(radio, row["capabilities"].split(", "))

    def test_amd_rig_covers_both_daemons(self):
        # Both the SDR catalog and the phone catalog contribute rows.
        sources = {r["source"] for r in self.by_host["amd-rig"]}
        self.assertEqual(sources, {"catalog-sdr.json", "catalog-phone.json"})
        # The Android phone (a non-USB-passthrough dev device) shows its adb serial.
        android = self._find("amd-rig", "android-dev")
        self.assertEqual(android["identifier"], "R95N90G5WSB")
        self.assertEqual(android["type"], "android-dev")

    def test_mac_ios_unit_metadata(self):
        ios = self._find("mac-mini", "ios-dev")
        self.assertEqual(ios["unit"], "ios-phone")
        self.assertEqual(ios["identifier"], "00008110-000E5CE10251A01E")
        self.assertIn("real-ble", ios["capabilities"])
        self.assertFalse(ios["discovered"])

    def test_pi_rigs_are_discovery_rows(self):
        for host in ("hitl-rig-1", "hitl-rig-2", "hitl-rig-4", "hitl-rig-5"):
            c6 = self._find(host, "c6-* (auto)")
            self.assertIsNotNone(c6, host)
            self.assertTrue(c6["discovered"])
            self.assertEqual(c6["type"], "esp32c6")
        # rig-3 (the only ESP32-C3 host) is now the bridge DUT: no C3 rows anywhere.
        self.assertFalse([r for r in self.rows if r["type"] == "esp32c3"])

    def test_bridge_dut_is_a_seeded_unit_on_rig1(self):
        # hitl-rig-3 became the bridge DUT pi-bridge-1, seeded on rig-1.
        b = self._find("hitl-rig-1", "pi-bridge-1")
        self.assertIsNotNone(b)
        self.assertEqual(b["type"], "pi-bridge")
        self.assertEqual(b["kind"], "network")
        self.assertEqual(b["source"], "seeded-units.json")
        self.assertTrue(b["pin_only"])
        self.assertFalse(b["discovered"])
        self.assertEqual(b["identifier"], "b8:27:eb:ee:d8:ad")
        self.assertIn("Pi 3B+", b["board"])
        self.assertIn("mesh-radio", b["capabilities"])

    def test_pi_rigs_carry_shared_logic_analyzer(self):
        la = self._find("hitl-rig-1", "logic-analyzer")
        self.assertIsNotNone(la)
        self.assertEqual(la["unit"], "(shared)")
        self.assertEqual(la["identifier"], "fx2lafw")

    def test_committed_inventory_is_up_to_date(self):
        # Guards against a hand-edited catalog without a regenerate.
        out = gi.render(self.rows)
        with open(gi.OUT_FILE) as f:
            self.assertEqual(f.read(), out, "run gen_inventory.py and commit the result")


if __name__ == "__main__":
    unittest.main(verbosity=2)
