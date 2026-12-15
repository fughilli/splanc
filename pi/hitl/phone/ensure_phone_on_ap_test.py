"""Unit tests for ensure_phone_on_ap: parsing, plans and the join flow (fake adb)."""

import io
import unittest
from contextlib import redirect_stdout
from unittest import mock

import ensure_phone_on_ap as ep

STATUS_ON = """Wifi is enabled
==== Primary ClientModeManager instance ====
Wifi is connected to "bench-ap"
WifiInfo: SSID: "bench-ap", BSSID: 02:00:00:00:00:01
"""
STATUS_OFF = "Wifi is enabled\nWifi is not connected\n"
NETWORKS = """Network Id      SSID                         Security type
0            HomeNet                         wpa2-psk
3            Other Net                       open
"""
# Samsung SM-A115U (Android 12, shell uid): `cmd wifi` is denied.
DENIED = (
    "Exception occurred while executing 'status':\n"
    "java.lang.SecurityException: Uid 2000 does not have access to wifi commands\n"
    "\tat com.android.server.wifi.WifiShellCommand.checkRootPermission(WifiShellCommand.java:2005)\n"
)
DUMPSYS_WIFI_ON = """Wi-Fi is enabled
WifiStateMachine:
mWifiInfo: [SSID: amd-rig-ap, BSSID: 2a:11:22:33:44:55, MAC: 02:00:00:00:00:00, Security type: 2, \
Supplicant state: COMPLETED, Wi-Fi standard: 4, RSSI: -19, Link speed: 72Mbps, Frequency: 2412MHz]
mWifiInfo SSID of a saved config: SSID: "HomeNet", BSSID: any
"""
DUMPSYS_WIFI_ASSOCIATING = (
    "mWifiInfo: [SSID: amd-rig-ap, BSSID: 2a:11:22:33:44:55, "
    "Supplicant state: ASSOCIATING, RSSI: -40]\n"
)
DUMPSYS_WIFI_NONE = (
    "mWifiInfo: [SSID: <unknown ssid>, BSSID: <none>, Supplicant state: DISCONNECTED]\n"
)
DUMPSYS_CONN_ON = (
    'NetworkAgentInfo{network{101}  handle{4}  ni{WIFI CONNECTED extra: "amd-rig-ap"} '
    "score{60} lp{...}}\n"
)
HELP_14 = "  add-suggestion <ssid> open|owe|wpa2|wpa3 [<passphrase>]\n  remove-suggestion <ssid>\n"


class ParseTests(unittest.TestCase):
    def test_status_ssid(self):
        self.assertEqual(ep.parse_status_ssid(STATUS_ON), "bench-ap")
        self.assertEqual(ep.parse_status_ssid(STATUS_OFF), "")
        self.assertEqual(ep.parse_status_ssid(""), "")

    def test_networks_and_forget_ids(self):
        self.assertEqual(ep.parse_networks(NETWORKS), [("0", "HomeNet"), ("3", "Other Net")])
        self.assertEqual(ep.forget_ids(NETWORKS, ["HomeNet"]), ["0"])
        self.assertEqual(ep.forget_ids(NETWORKS, ["Absent"]), [])

    def test_join_plan_android14_resets_suggestion_first(self):
        plans = ep.join_plan(HELP_14, "bench-ap", "secretpsk")
        self.assertEqual(
            plans,
            [
                ["cmd", "wifi", "remove-suggestion", "bench-ap"],
                ["cmd", "wifi", "add-suggestion", "bench-ap", "wpa2", "secretpsk"],
            ],
        )

    def test_join_plan_prefers_connect_network(self):
        plans = ep.join_plan("connect-network\nadd-suggestion\n", "ap", "")
        self.assertEqual(plans[0], ["cmd", "wifi", "connect-network", "ap", "open"])

    def test_phone_kind(self):
        self.assertEqual(ep.phone_kind({"HITL_ANDROID_SERIAL": "x"}), "android")
        self.assertEqual(ep.phone_kind({"HITL_IOS_UDID": "u"}), "ios")
        self.assertEqual(ep.phone_kind({}), "")


class DumpsysParseTests(unittest.TestCase):
    def test_denied_cmd_wifi_is_recognised(self):
        self.assertTrue(ep.wifi_cmd_denied(DENIED))
        # The SM-A115U's exact text (adb shell cmd wifi status, 2026-12-15).
        self.assertTrue(
            ep.wifi_cmd_denied("Security exception: Uid 2000 does not have access to wifi commands")
        )
        self.assertFalse(ep.wifi_cmd_denied(STATUS_ON))
        # A denied status never reads as "not connected" by itself.
        self.assertEqual(ep.parse_status_ssid(DENIED), "")

    def test_dumpsys_wifi_ssid_needs_completed(self):
        self.assertEqual(ep.parse_dumpsys_wifi_ssid(DUMPSYS_WIFI_ON), "amd-rig-ap")
        self.assertEqual(ep.parse_dumpsys_wifi_ssid(DUMPSYS_WIFI_ASSOCIATING), "")
        self.assertEqual(ep.parse_dumpsys_wifi_ssid(DUMPSYS_WIFI_NONE), "")
        self.assertEqual(ep.parse_dumpsys_wifi_ssid(""), "")

    def test_connectivity_ssid(self):
        self.assertEqual(ep.parse_connectivity_ssid(DUMPSYS_CONN_ON), "amd-rig-ap")
        self.assertEqual(ep.parse_connectivity_ssid("ni{WIFI DISCONNECTED}"), "")


class FakeAdb:
    """Answers the adb shell commands ensure_phone_on_ap issues."""

    def __init__(self, on: str = "", joins: bool = True, denied: bool = False):
        self.on = on
        self.joins = joins
        self.denied = denied  # Samsung: every `cmd wifi` is a SecurityException
        self.calls: list[list[str]] = []

    def __call__(self, cmd, timeout=30):
        shell = cmd[cmd.index("shell") + 1 :] if "shell" in cmd else cmd
        self.calls.append(shell)
        if self.denied and shell[:2] == ["cmd", "wifi"]:
            return DENIED
        if shell[:2] == ["dumpsys", "wifi"]:
            return DUMPSYS_WIFI_ON.replace("amd-rig-ap", self.on) if self.on else DUMPSYS_WIFI_NONE
        if shell[:2] == ["dumpsys", "connectivity"]:
            return ""
        if shell[:3] == ["cmd", "wifi", "status"]:
            return f'Wifi is connected to "{self.on}"\n' if self.on else STATUS_OFF
        if shell[:3] == ["cmd", "wifi", "list-networks"]:
            return NETWORKS
        if shell[:3] == ["cmd", "wifi", "help"]:
            return HELP_14
        if shell[:3] == ["cmd", "wifi", "add-suggestion"] and self.joins:
            self.on = shell[3]
        return ""


class EnsureTests(unittest.TestCase):
    def run_ensure(self, fake, **kw):
        out = io.StringIO()
        with mock.patch.object(ep, "_sh", fake), mock.patch.object(
            ep.os.path, "exists", return_value=False
        ), mock.patch.object(ep.time, "sleep"), redirect_stdout(out):
            rc = ep.android_ensure("bench-ap", "secretpsk", kw.get("forget", []), 0.01)
        return rc, out.getvalue()

    def test_already_on_is_a_noop_join(self):
        fake = FakeAdb(on="bench-ap")
        rc, out = self.run_ensure(fake)
        self.assertEqual(rc, 0)
        self.assertIn("already on it", out)
        self.assertFalse(any(c[:3] == ["cmd", "wifi", "add-suggestion"] for c in fake.calls))
        # Validation is turned off even when already joined (the drop comes later).
        self.assertIn(ep.NO_VALIDATION, fake.calls)

    def test_joins_and_forgets_home(self):
        fake = FakeAdb(on="HomeNet")
        rc, out = self.run_ensure(fake, forget=["HomeNet"])
        self.assertEqual(rc, 0)
        self.assertIn(["cmd", "wifi", "forget-network", "0"], fake.calls)
        self.assertIn("after: ssid=bench-ap", out)

    def test_psk_never_printed(self):
        _, out = self.run_ensure(FakeAdb(on="HomeNet"))
        self.assertNotIn("secretpsk", out)

    def test_failure_is_nonzero(self):
        rc, out = self.run_ensure(FakeAdb(joins=False))
        self.assertEqual(rc, 1)
        self.assertIn("could not join", out)

    def test_samsung_denied_cmd_reads_ssid_from_dumpsys(self):
        fake = FakeAdb(on="bench-ap", denied=True)
        rc, out = self.run_ensure(fake)
        self.assertEqual(rc, 0)
        self.assertIn("before: ssid=bench-ap", out)
        self.assertIn("already on it", out)

    def test_unknown_ssid_trusts_the_ui_join(self):
        # cmd wifi denied AND dumpsys shows nothing: unknown, never "not connected".
        fake = FakeAdb(on="", denied=True)
        with mock.patch.object(ep, "android_ssid", return_value=None):
            out = io.StringIO()
            ui = "[wifi] already associated to 'bench-ap'\n[wifi] JOIN OK\n"

            def sh(cmd, timeout=30):
                return ui if "join-wifi" in cmd else fake(cmd, timeout)

            with mock.patch.object(ep, "_sh", sh), mock.patch.object(
                ep.os.path, "exists", return_value=True
            ), mock.patch.object(ep.time, "sleep"), redirect_stdout(out):
                rc = ep.android_ensure("bench-ap", "secretpsk", [], 0.01)
        self.assertEqual(rc, 0)
        self.assertIn("before: ssid=unknown", out.getvalue())
        self.assertIn("after: ssid=bench-ap (confirmed by the Settings-UI join)", out.getvalue())
        self.assertNotIn("secretpsk", out.getvalue())

    def test_ui_join_on_a_different_network_still_fails(self):
        with mock.patch.object(ep, "android_ssid", return_value="HomeNet"), mock.patch.object(
            ep, "_sh", lambda cmd, timeout=30: "JOIN OK\n" if "join-wifi" in cmd else DENIED
        ), mock.patch.object(ep.os.path, "exists", return_value=True), mock.patch.object(
            ep.time, "sleep"
        ), redirect_stdout(
            io.StringIO()
        ):
            self.assertEqual(ep.android_ensure("bench-ap", "pw", [], 0.01), 1)


class MainTests(unittest.TestCase):
    def test_ios_ensure_reports_unsupported(self):
        with mock.patch.dict(ep.os.environ, {"HITL_IOS_UDID": "u"}, clear=True), redirect_stdout(
            io.StringIO()
        ):
            self.assertEqual(ep.main(["--ensure", "--ssid", "ap"]), 3)

    def test_no_phone_is_usage_error(self):
        with mock.patch.dict(ep.os.environ, {}, clear=True), mock.patch(
            "sys.stderr", io.StringIO()
        ):
            self.assertEqual(ep.main(["--check"]), 2)


if __name__ == "__main__":
    unittest.main()
