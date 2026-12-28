"""Dry-run tests for ios_reservation.py — the reservation-driven iOS runner's pure
planning surface (payload manifest + tar staging + remote command), no reservation,
no hardware, no ssh."""

from __future__ import annotations

import os
import tarfile
import tempfile
import unittest

import ios_reservation as ir


class ManifestTests(unittest.TestCase):
    def test_manifest_ships_the_harness_app_and_firmware(self) -> None:
        arcs = [arc for _, arc in ir.payload_manifest()]
        # The harness the Mac runs, the app the station serves, and the C6 bundle.
        self.assertIn("phone_e2e.py", arcs)
        self.assertIn("driver_server.py", arcs)
        self.assertIn("serial_discovery.py", arcs)
        self.assertIn("web/dist", arcs)
        self.assertIn("solver", arcs)
        self.assertIn("journeys", arcs)
        self.assertTrue(any("flashbundle" in a for a in arcs))

    def test_no_device_identifiers_in_source(self) -> None:
        # Device IDs (UDID / MAC / serial) must NOT be hardcoded — they come from the
        # reservation env. Guard against a regression that bakes one in.
        src = open(os.path.join(os.path.dirname(__file__), "ios_reservation.py")).read()
        self.assertNotIn("00008110", src)  # the iPhone UDID prefix
        self.assertNotIn("8C:FD:49", src)  # the C6 BT MAC prefix


class StageTests(unittest.TestCase):
    def test_stage_skips_missing_and_tars_present(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            # Fake sources: a file and a dir present, plus one that's absent.
            f = os.path.join(td, "a.py")
            open(f, "w").write("print(1)\n")
            d = os.path.join(td, "web_dist")
            os.makedirs(os.path.join(d, "sub"))
            open(os.path.join(d, "index.html"), "w").write("<html>")

            def resolve(rel):
                return {"present.py": f, "web/dist": d}.get(rel)

            manifest = [
                ("present.py", "present.py"),
                ("web/dist", "web/dist"),
                ("missing.tar", "firmware/x.tar"),  # resolve() returns None -> skipped
            ]
            tarpath = os.path.join(td, "out.tar")
            included = ir.stage_payload(tarpath, resolve=resolve, manifest=manifest)
            self.assertEqual(included, ["present.py", "web/dist"])
            with tarfile.open(tarpath) as t:
                names = t.getnames()
            self.assertIn("present.py", names)
            self.assertIn("web/dist/index.html", names)
            self.assertNotIn("firmware/x.tar", names)

    def test_stage_payload_fails_on_missing_required(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            manifest = [("pi/hitl/phone/ios_serial_diag.py", "ios_serial_diag.py")]
            with self.assertRaises(SystemExit) as cm:
                ir.stage_payload(
                    os.path.join(td, "out.tar"), resolve=lambda _rel: None, manifest=manifest
                )
            self.assertIn("ios_serial_diag.py", str(cm.exception))


class RemoteCmdTests(unittest.TestCase):
    def test_remote_run_cmd_has_env_and_flags(self) -> None:
        cmd = ir.remote_run_cmd(
            ir.STATION_IP_EXPR,
            journeys="smoke",
            ble_mode="virtual",
            build_port=8099,
            ready_timeout=120.0,
        )
        # Runs from the shipped root, resolves the Mac's own LAN IP, points at the
        # loopback build server, and passes the shipped app dirs via env.
        self.assertIn(f"cd {ir.REMOTE_ROOT}", cmd)
        # nix pyEnv python (with websockets) must win over the system /usr/bin/python3.
        self.assertIn("PATH=/run/current-system/sw/bin:$PATH", cmd)
        # The station IP prefers the Internet Sharing bridge (intra-subnet with the
        # phone, so it survives the NAT-isolation pf rules), then falls back to en*.
        self.assertIn('HITL_STATION_IP="$(ifconfig bridge100', cmd)
        self.assertIn("ipconfig getifaddr en0", cmd)
        self.assertIn("IOS_BUILD_SERVER=http://127.0.0.1:8099", cmd)
        self.assertIn(f"HITL_WEB_DIST={ir.REMOTE_ROOT}/web/dist", cmd)
        self.assertIn(f"PYTHONPATH={ir.REMOTE_ROOT}", cmd)
        self.assertIn("phone_e2e.py", cmd)
        self.assertIn("--phone-target ios-phone", cmd)
        self.assertIn("--journeys smoke", cmd)
        self.assertIn("--ble-mode virtual", cmd)
        # UDID is NOT injected here — it rides in from the reservation env.
        self.assertNotIn("HITL_IOS_UDID", cmd)

    def test_remote_run_cmd_device_ws_for_connect(self) -> None:
        cmd = ir.remote_run_cmd(
            ir.STATION_IP_EXPR,
            journeys="connect,config",
            ble_mode="real",
            build_port=8099,
            ready_timeout=120.0,
            device_ws="wss://192.0.2.5:8443/ws",
        )
        self.assertIn("--device-ws wss://192.0.2.5:8443/ws", cmd)
        self.assertIn("--journeys connect,config", cmd)

    def test_remote_run_cmd_forwards_wifi_creds(self) -> None:
        cmd = ir.remote_run_cmd(
            ir.STATION_IP_EXPR,
            journeys="connect",
            ble_mode="real",
            build_port=8099,
            ready_timeout=120.0,
            wifi_ssid="MacBench",
            wifi_pass="s3cret-pass",
        )
        self.assertIn("--wifi-ssid MacBench", cmd)
        self.assertIn("--wifi-pass", cmd)
        self.assertIn("s3cret-pass", cmd)

    def test_wifi_join_cmd_joins_for_the_test_with_the_private_address_off(self) -> None:
        cmd = ir.wifi_join_cmd("/tmp/r/ios", 8099)
        self.assertIn("IOS_BUILD_SERVER=http://127.0.0.1:8099", cmd)
        self.assertIn("/tmp/r/ios/ios_ui.py wifi-join --private-address-off", cmd)
        # The network comes from the session env; with none, nothing is joined.
        self.assertIn('if [ -z "$HITL_WIFI_SSID" ]', cmd)
        self.assertNotIn("HITL_WIFI_PASS", cmd)  # the PSK never rides the command
        pinned = ir.wifi_join_cmd("/tmp/r/ios", 8099, ssid="Mac Bench")
        self.assertIn("wifi-join --ssid 'Mac Bench' --private-address-off", pinned)
        self.assertNotIn("HITL_WIFI_SSID", pinned)

    def test_remote_run_cmd_pins_improv_name(self) -> None:
        cmd = ir.remote_run_cmd(
            ir.STATION_IP_EXPR,
            journeys="connect",
            ble_mode="real",
            build_port=8099,
            ready_timeout=120.0,
            improv_name="Led Widget ED4555",
        )
        self.assertIn("--improv-name", cmd)
        self.assertIn("Led Widget ED4555", cmd)
        # No pin -> the flag is omitted (strongest-RSSI pick).
        nopin = ir.remote_run_cmd(
            ir.STATION_IP_EXPR,
            journeys="connect",
            ble_mode="real",
            build_port=8099,
            ready_timeout=120.0,
        )
        self.assertNotIn("--improv-name", nopin)

    def _run_txatten(self, value, reply: bytes):
        """Run txatten_cmd against a fake pyserial whose port answers `reply`."""
        import subprocess

        d = tempfile.mkdtemp()
        f = os.path.join(d, "txatten-db")
        if value is not None:
            with open(f, "w") as fh:
                fh.write(value)
        with open(os.path.join(d, "serial.py"), "w") as fh:
            fh.write(
                "import os\n"
                "class Serial:\n"
                "    def __init__(self, port, baud, timeout=0): self.sent = b''\n"
                "    def write(self, b):\n"
                "        self.sent += b\n"
                "        open(os.environ['SENT_LOG'], 'ab').write(b)\n"
                "    def read(self, n): return %r if self.sent else b''\n"
                "    def close(self): pass\n" % reply
            )
        sent = os.path.join(d, "sent")
        env = dict(os.environ, PYTHONPATH=d, SENT_LOG=sent)
        p = subprocess.run(
            ["sh", "-c", ir.txatten_cmd("/dev/cu.usbmodem1", file=f)],
            capture_output=True,
            text=True,
            env=env,
            timeout=60,
        )
        if not os.path.exists(sent):
            return p, b""
        with open(sent, "rb") as fh:
            return p, fh.read()

    def test_txatten_applies_the_host_value(self) -> None:
        p, sent = self._run_txatten("20\n", b"[wifi] TXATTEN 20 dB\r\n")
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertIn(b"WIFI TXATTEN 20\n", sent)
        self.assertIn("applied", p.stdout)

    def test_txatten_clamps_to_25(self) -> None:
        p, sent = self._run_txatten("40", b"[wifi] TXATTEN 25 dB\r\n")
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertIn(b"WIFI TXATTEN 25\n", sent)

    def test_txatten_unset_or_zero_is_a_noop(self) -> None:
        for v in (None, "", "0"):
            p, sent = self._run_txatten(v, b"")
            self.assertEqual(p.returncode, 0)
            self.assertEqual(sent, b"")
            self.assertIn("no DUT TX attenuation", p.stdout)

    def test_txatten_link_build_is_reported(self) -> None:
        p, _ = self._run_txatten(
            "20", b"[wifi] TXATTEN unsupported (the radio is the link's C6)\r\n"
        )
        self.assertEqual(p.returncode, 2)
        self.assertIn("unsupported", p.stdout)

    def test_txatten_old_firmware_is_reported(self) -> None:
        p, _ = self._run_txatten("20", b"  WIFI SCANMISS <n>\r\n")
        self.assertEqual(p.returncode, 2)
        self.assertIn("no WIFI TXATTEN", p.stdout)

    def test_flash_c6_cmd(self) -> None:
        cmd = ir.flash_c6_cmd("/dev/cu.usbmodem21101")
        self.assertIn("esptool.py --chip esp32c6", cmd)
        self.assertIn("--port /dev/cu.usbmodem21101", cmd)
        # native USB-JTAG C6: never left to esptool's port auto-detection
        self.assertIn("--before usb_reset --after hard_reset", cmd)
        self.assertIn("write_flash", cmd)
        # the four fixed images at their offsets
        self.assertIn("0x0 x/esp32c6_bootloader.bin", cmd)
        self.assertIn("0x10000 x/esp32c6_netstack.bin", cmd)
        self.assertIn("tar xf esp32c6_netstack_flashbundle.tar", cmd)

    def test_discover_c6_cmd_uses_adapter_serial_and_fallback(self) -> None:
        cmd = ir.discover_c6_cmd()
        self.assertIn("serial_discovery.py", cmd)
        self.assertIn("--serial $HITL_ADAPTER_SERIAL", cmd)
        self.assertIn('--fallback "$HITL_ESP_PORT"', cmd)


class ResolveImprovNameTests(unittest.TestCase):
    """resolve_improv_name reads the board's LIVE name — it must force a boot (so the
    banner prints) and never trust a stale/first match."""

    class _FakeResult:
        def __init__(self, stdout: str) -> None:
            self.stdout = stdout
            self.stderr = ""

    class _FakeRes:
        def __init__(self, stdout: str) -> None:
            self._stdout = stdout
            self.last_cmd = ""

        def ssh(self, cmd, capture=False, timeout=None):  # noqa: ANN001
            self.last_cmd = cmd
            return ResolveImprovNameTests._FakeResult(self._stdout)

    def test_forces_an_app_reset_not_a_download_reset(self) -> None:
        res = self._FakeRes('[ble] advertising "HITL Test 96804" as C0:DE:...\n')
        ir.resolve_improv_name(res)
        # The app-reset (boot high) is what makes the banner print inside the window;
        # the esptool-style --reset can land the board in download mode (no advertising).
        self.assertIn("--app-reset", res.last_cmd)
        self.assertNotIn(" --reset", res.last_cmd)

    def test_returns_the_last_banner_when_the_name_churned(self) -> None:
        # If the board rebooted more than once in the window, the CURRENT NVS name is
        # the most recent banner — never the first (stale) one.
        res = self._FakeRes(
            '[ble] advertising "Led Widget ED4555" as C0:DE:11\n'
            '[ble] advertising "HITL Test 96804" as C0:DE:11\n'
        )
        self.assertEqual(ir.resolve_improv_name(res), "HITL Test 96804")

    def test_returns_empty_when_no_banner(self) -> None:
        self.assertEqual(ir.resolve_improv_name(self._FakeRes("no boot output\n")), "")


if __name__ == "__main__":
    unittest.main()
