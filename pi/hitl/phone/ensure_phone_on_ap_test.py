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


class FakeAdb:
    """Answers the adb shell commands ensure_phone_on_ap issues."""

    def __init__(self, on: str = "", joins: bool = True):
        self.on = on
        self.joins = joins
        self.calls: list[list[str]] = []

    def __call__(self, cmd, timeout=30):
        shell = cmd[cmd.index("shell") + 1 :] if "shell" in cmd else cmd
        self.calls.append(shell)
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
