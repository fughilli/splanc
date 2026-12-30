"""Dry-run tests for android_ble_provision.py — the pure view-tree parse + the
chooser-row disambiguation, exercised on captured uiautomator XML, no hardware."""

from __future__ import annotations

import os
import unittest
from unittest.mock import patch

from android_ble_provision import (
    CHOOSER_SELECT_TRIES,
    AndroidBleProvisioner,
    find_chooser_confirm,
    find_chooser_row,
    find_first_run_button,
    find_network_row,
    parse_connectivity_ssid,
    parse_keyguard_locked,
    parse_nodes,
    parse_wifi_ssid,
    update_screen_later,
)


class UpdateScreenTests(unittest.TestCase):
    # The labels as seen on a Moto g play 2024 (Android 14).
    UPDATE = (
        '<node text="Security update" bounds="[28,100][300,160]" />'
        '<node text="Please restart now" bounds="[28,580][330,620]" />'
        '<node text="Later" clickable="true" bounds="[320,1470][430,1530]" />'
        '<node text="Restart now" clickable="true" bounds="[453,1465][692,1534]" />'
    )
    APP = '<node text="Connect" clickable="true" bounds="[10,10][200,80]" />'

    def _dump(self, *screens: str):
        phone = AndroidBleProvisioner(serial="x", step_pause=0)
        left, taps = list(screens), []

        def shell(*args, **kwargs):
            if args[0] == "cat":
                return left.pop(0) if len(left) > 1 else left[0]
            if args[:2] == ("input", "tap"):
                taps.append(args[2:])
            return ""

        phone._shell = shell  # type: ignore[method-assign]
        with patch("android_ble_provision.time.sleep"):
            return phone.dump(), taps

    def test_the_update_screen_is_put_off_and_the_app_returned(self) -> None:
        nodes, taps = self._dump(self.UPDATE, self.APP)
        self.assertEqual([n.text for n in nodes], ["Connect"])
        self.assertEqual(taps, [("375", "1500")])

    def test_an_update_screen_that_stays_never_gets_restart_now(self) -> None:
        nodes, taps = self._dump(self.UPDATE)
        self.assertIn("Restart now", [n.text for n in nodes])
        self.assertEqual(set(taps), {("375", "1500")})

    def test_later_on_another_screen_is_left_alone(self) -> None:
        other = '<node text="Later" clickable="true" bounds="[0,0][9,9]" />'
        self.assertIsNone(update_screen_later(parse_nodes(other)))
        self.assertEqual(self._dump(other)[1], [])


class CertificateTests(unittest.TestCase):
    def _provisioner(self, advances):
        warning = parse_nodes(
            '<node text="Proceed to 192.168.60.1 (unsafe)" bounds="[10,10][200,80]" />'
        )
        accepted = parse_nodes('<node text="Certificate accepted ✓" bounds="[10,10][200,80]" />')

        class Fake(AndroidBleProvisioner):
            def __init__(self):
                self.taps = 0

            def _shell(self, *args, **kwargs):
                return ""

            def dump(self):
                return accepted if advances and self.taps else warning

            def _devtools(self, expression, prefer=()):
                return None  # an older Chrome: the dump carries the page

            def tap_node(self, node):
                self.taps += 1

        return Fake()

    def test_tapping_proceed_without_leaving_warning_is_not_success(self):
        with patch("android_ble_provision.time.sleep"):
            self.assertFalse(self._provisioner(False).accept_cert("192.168.60.1"))

    def test_acceptance_requires_observed_landing_page(self):
        phone = self._provisioner(True)
        with patch("android_ble_provision.time.sleep"):
            self.assertTrue(phone.accept_cert("192.168.60.1"))
        self.assertEqual(phone.taps, 1)

    def test_production_player_page_past_the_warning_counts_as_accepted(self):
        # A real player (the COIL) serves its own page, not the netstack test firmware's
        # "Certificate accepted"; Chrome's address-bar chip is what uiautomator sees.
        past = parse_nodes(
            '<node text="192.168.100.184. Connection is not secure" bounds="[10,10][400,80]" />'
        )
        self.assertTrue(AndroidBleProvisioner._cert_accepted("192.168.100.184", past))

    def test_the_interstitial_itself_is_not_accepted(self):
        warning = parse_nodes(
            '<hierarchy><node text="192.168.100.184. Connection is not secure" bounds="[10,10][400,80]" />'
            '<node text="Your connection is not private" bounds="[10,90][400,160]" />'
            '<node text="Advanced" bounds="[10,170][200,240]" /></hierarchy>'
        )
        self.assertFalse(AndroidBleProvisioner._cert_accepted("192.168.100.184", warning))

    def test_another_hosts_chip_is_not_accepted(self):
        other = parse_nodes(
            '<node text="10.0.0.9. Connection is not secure" bounds="[10,10][400,80]" />'
        )
        self.assertFalse(AndroidBleProvisioner._cert_accepted("192.168.100.184", other))


# A trimmed real dump of the app's in-app BLE form (SSID + password + scan button).
FORM_XML = """<hierarchy rotation="0">
<node text="Add device over Bluetooth" class="android.widget.TextView" clickable="false" bounds="[28,373][409,423]" />
<node content-desc="Add device (Bluetooth)" class="android.widget.Button" clickable="true" bounds="[56,563][141,651]" />
<node text="" class="android.widget.EditText" clickable="true" password="false" bounds="[28,541][693,618]" />
<node text="" class="android.widget.EditText" clickable="true" password="true" bounds="[28,651][693,728]" />
<node text="Scan for device" class="android.widget.Button" clickable="true" bounds="[28,761][693,791]" />
</hierarchy>"""

# A crowded OS chooser: several Improv nodes, ours is "E2F5EF".
CHOOSER_XML = """<hierarchy>
<node text="Led Widget CDFD25" class="android.widget.TextView" clickable="true" bounds="[40,300][680,360]" />
<node text="Led Widget E2F5EF" class="android.widget.TextView" clickable="true" bounds="[40,380][680,440]" />
<node text="ledmapper" class="android.widget.TextView" clickable="true" bounds="[40,460][680,520]" />
<node text="Pair" class="android.widget.Button" clickable="true" bounds="[500,600][680,660]" />
</hierarchy>"""


class ParseTests(unittest.TestCase):
    def test_parses_fields_and_button(self) -> None:
        nodes = parse_nodes(FORM_XML)
        edits = [n for n in nodes if "EditText" in n.cls]
        self.assertEqual(len(edits), 2)
        self.assertFalse(edits[0].password)
        self.assertTrue(edits[1].password)
        # SSID field center is the box midpoint
        self.assertEqual(edits[0].center, (360, 579))
        scan = next(n for n in nodes if n.text == "Scan for device")
        self.assertTrue(scan.clickable)
        self.assertEqual(scan.center, (360, 776))

    def test_ble_button_by_desc(self) -> None:
        nodes = parse_nodes(FORM_XML)
        btn = next(n for n in nodes if n.desc == "Add device (Bluetooth)")
        self.assertTrue(btn.clickable)


class ChooserTests(unittest.TestCase):
    def test_picks_matching_row_out_of_crowd(self) -> None:
        row = find_chooser_row(parse_nodes(CHOOSER_XML), "E2F5EF")
        self.assertIsNotNone(row)
        assert row is not None
        self.assertEqual(row.text, "Led Widget E2F5EF")

    def test_no_match_returns_none(self) -> None:
        self.assertIsNone(find_chooser_row(parse_nodes(CHOOSER_XML), "ZZZZZZ"))

    def test_match_is_case_insensitive(self) -> None:
        row = find_chooser_row(parse_nodes(CHOOSER_XML), "e2f5ef")
        assert row is not None
        self.assertEqual(row.text, "Led Widget E2F5EF")


def load_testdata(name: str) -> str:
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "testdata", name)) as f:
        return f.read()


# Merge train 1222-266's chooser: our DUT listed, nothing selected, Pair greyed out.
PAIR_DISABLED_XML = load_testdata("chooser_pair_disabled.xml")
PAIR_ENABLED_XML = "\n".join(
    line.replace('enabled="false"', 'enabled="true"') if 'text="Pair"' in line else line
    for line in PAIR_DISABLED_XML.splitlines()
)
assert PAIR_ENABLED_XML != PAIR_DISABLED_XML


class FakeChooserPhone(AndroidBleProvisioner):
    """The chooser above: Pair enables once the row has been tapped `selects_after`
    times (never, if None). Records every tap by the label it hit."""

    def __init__(self, selects_after: int | None, xml_disabled: str = PAIR_DISABLED_XML):
        self.selects_after = selects_after
        self.xml_disabled = xml_disabled
        self.taps: list[str] = []

    def _row_taps(self) -> int:
        return sum(1 for t in self.taps if "CBB8D3" in t)

    def dump(self):
        on = self.selects_after is not None and self._row_taps() >= self.selects_after
        return parse_nodes(PAIR_ENABLED_XML if on else self.xml_disabled)

    def tap_node(self, n) -> None:
        self.taps.append(n.text.strip())


class FakeClock:
    """time.sleep advances time.monotonic, so the bounded polls run instantly."""

    def __init__(self) -> None:
        self.now = 0.0

    def sleep(self, s: float) -> None:
        self.now += s

    def monotonic(self) -> float:
        return self.now


def run_select(phone: FakeChooserPhone, **kw):
    clock = FakeClock()
    with patch("android_ble_provision.time.sleep", clock.sleep), patch(
        "android_ble_provision.time.monotonic", clock.monotonic
    ):
        return phone.select_in_chooser("Led Widget CBB8D3", **kw)


class ChooserSelectTests(unittest.TestCase):
    def test_recorded_dump_parses_pair_as_clickable_but_disabled(self) -> None:
        nodes = parse_nodes(PAIR_DISABLED_XML)
        pair = find_chooser_confirm(nodes)
        assert pair is not None
        self.assertEqual(pair.text, "Pair")
        self.assertTrue(pair.clickable)
        self.assertFalse(pair.enabled)
        # the title "... wants to pair" is never the confirm button
        self.assertNotIn("wants", pair.text)
        row = find_chooser_row(nodes, "Led Widget CBB8D3")
        assert row is not None
        self.assertTrue(row.enabled)

    def test_nodes_without_the_attribute_default_to_enabled(self) -> None:
        self.assertTrue(parse_nodes(CHOOSER_XML)[0].enabled)

    def test_never_taps_a_disabled_pair_and_fails_clearly(self) -> None:
        phone = FakeChooserPhone(selects_after=None)
        confirm, why = run_select(phone)
        self.assertIsNone(confirm)
        self.assertIn("didn't select", why)
        self.assertIn("'Pair' stayed disabled", why)
        self.assertNotIn("Pair", phone.taps)
        self.assertEqual(len(phone.taps), CHOOSER_SELECT_TRIES)  # bounded re-taps

    def test_retaps_the_row_until_pair_enables(self) -> None:
        phone = FakeChooserPhone(selects_after=2)
        confirm, why = run_select(phone)
        self.assertEqual(why, "")
        assert confirm is not None
        self.assertTrue(confirm.enabled)
        self.assertEqual(confirm.text, "Pair")
        self.assertEqual(len(phone.taps), 2)  # two row taps; Pair is the caller's

    def test_first_tap_selects(self) -> None:
        phone = FakeChooserPhone(selects_after=1)
        confirm, why = run_select(phone)
        self.assertEqual((why, len(phone.taps)), ("", 1))
        assert confirm is not None

    def test_no_confirm_button(self) -> None:
        no_pair = "\n".join(
            line for line in PAIR_DISABLED_XML.splitlines() if 'text="Pair"' not in line
        )
        confirm, why = run_select(FakeChooserPhone(selects_after=None, xml_disabled=no_pair))
        self.assertIsNone(confirm)
        self.assertIn("no Pair/Connect button", why)

    def test_row_gone(self) -> None:
        phone = FakeChooserPhone(selects_after=None)
        clock = FakeClock()
        with patch("android_ble_provision.time.sleep", clock.sleep), patch(
            "android_ble_provision.time.monotonic", clock.monotonic
        ):
            confirm, why = phone.select_in_chooser("Led Widget ZZZZZZ")
        self.assertIsNone(confirm)
        self.assertIn("no longer in the Bluetooth chooser", why)


# A Chrome first-run / sign-in wall (ToS accept, then decline sign-in).
TOS_XML = """<hierarchy>
<node text="Welcome to Chrome" class="android.widget.TextView" clickable="false" bounds="[40,200][680,260]" />
<node text="Accept &amp; continue" class="android.widget.Button" clickable="true" bounds="[40,1300][680,1380]" />
</hierarchy>"""

SIGNIN_XML = """<hierarchy>
<node text="Turn on sync?" class="android.widget.TextView" clickable="false" bounds="[40,200][680,260]" />
<node text="Yes, I'm in" class="android.widget.Button" clickable="true" bounds="[360,1300][680,1380]" />
<node text="No thanks" class="android.widget.Button" clickable="true" bounds="[40,1300][340,1380]" />
</hierarchy>"""

# The app's own onboarding — must NOT be mistaken for a first-run wall.
APP_XML = """<hierarchy>
<node content-desc="Add device (Bluetooth)" class="android.widget.Button" clickable="true" bounds="[56,563][141,651]" />
<node text="Scan for device" class="android.widget.Button" clickable="true" bounds="[28,761][693,791]" />
</hierarchy>"""

# OneUI Wi-Fi settings: our AP is below the fold and carries the SSID in content-desc.
WIFI_LIST_XML = """<hierarchy>
<node text="CoolerKids" class="android.widget.TextView" clickable="false" bounds="[40,300][680,360]" />
<node text="" content-desc="amd-rig-ap, Secured" class="LinearLayout" clickable="true" bounds="[40,380][680,460]" />
<node text="NeighborNet" class="android.widget.TextView" clickable="false" bounds="[40,480][680,540]" />
</hierarchy>"""


class FirstRunTests(unittest.TestCase):
    def test_accepts_tos_first(self) -> None:
        btn = find_first_run_button(parse_nodes(TOS_XML))
        assert btn is not None
        self.assertTrue(btn.text.lower().startswith("accept"))
        self.assertTrue(btn.clickable)

    def test_declines_signin_not_optin(self) -> None:
        # Must pick "No thanks", never "Yes, I'm in".
        btn = find_first_run_button(parse_nodes(SIGNIN_XML))
        assert btn is not None
        self.assertEqual(btn.text.strip().lower(), "no thanks")

    def test_app_screen_has_no_first_run_button(self) -> None:
        self.assertIsNone(find_first_run_button(parse_nodes(APP_XML)))

    def test_modern_combined_welcome_stays_signed_out(self) -> None:
        # Chrome's combined "Make Chrome your own" welcome: the proceed action is
        # "Stay signed out" (also accepts the ToS); must NOT pick "Add account to device".
        xml = """<hierarchy>
<node text="Make Chrome your own" class="android.widget.TextView" clickable="false" bounds="[40,200][680,260]" />
<node text="By continuing you agree to the ToS" class="TextView" clickable="false" bounds="[40,300][680,360]" />
<node text="Add account to device" class="android.widget.Button" clickable="true" bounds="[40,1300][680,1380]" />
<node text="Stay signed out" class="android.widget.Button" clickable="true" bounds="[40,1400][680,1480]" />
</hierarchy>"""
        btn = find_first_run_button(parse_nodes(xml))
        assert btn is not None
        self.assertEqual(btn.text.strip().lower(), "stay signed out")


class WifiTests(unittest.TestCase):
    def test_network_row_matches_content_desc_below_fold(self) -> None:
        row = find_network_row(parse_nodes(WIFI_LIST_XML), "amd-rig-ap")
        assert row is not None
        self.assertTrue(row.clickable)
        self.assertIn("amd-rig-ap", row.desc)

    def test_network_row_absent(self) -> None:
        self.assertIsNone(find_network_row(parse_nodes(WIFI_LIST_XML), "amd-rig-ap-5g"))

    def test_network_row_prefers_exact_ssid_over_longer_name(self) -> None:
        xml = (
            '<node text="CoolerKids_Guest" bounds="[98,89][385,138]" />'
            '<node text="CoolerKids" bounds="[98,300][300,350]" />'
        )
        row = find_network_row(parse_nodes(xml), "CoolerKids")
        assert row is not None
        self.assertEqual(row.text, "CoolerKids")

    def test_parse_wifi_ssid_connected(self) -> None:
        dump = (
            "mWifiInfo SSID: amd-rig-ap, BSSID: 02:11:22:33:44:55, MAC: 02:00:00:00:00:00, "
            "Supplicant state: COMPLETED, RSSI: -47, Link speed: 72Mbps"
        )
        self.assertEqual(parse_wifi_ssid(dump), "amd-rig-ap")

    def test_parse_wifi_ssid_quoted(self) -> None:
        dump = 'mWifiInfo SSID: "amd-rig-ap", BSSID: 02:11:22:33:44:55, Supplicant state: COMPLETED'
        self.assertEqual(parse_wifi_ssid(dump), "amd-rig-ap")

    def test_parse_wifi_ssid_disconnected(self) -> None:
        dump = "mWifiInfo SSID: <unknown ssid>, BSSID: <none>, Supplicant state: DISCONNECTED"
        self.assertEqual(parse_wifi_ssid(dump), "")

    def test_parse_connectivity_ssid(self) -> None:
        conn = 'NetworkAgentInfo{network{101} WIFI CONNECTED/VALIDATED extra: "amd-rig-ap"}'
        self.assertEqual(parse_connectivity_ssid(conn), "amd-rig-ap")

    def test_parse_connectivity_ssid_none(self) -> None:
        self.assertEqual(
            parse_connectivity_ssid("NetworkAgentInfo{network{5} MOBILE CONNECTED}"), ""
        )


class _PhoneFake(AndroidBleProvisioner):
    """A phone that is locked until the PIN is typed + submitted, and on `ssid_now`
    until the Settings-UI join runs (which only works once unlocked)."""

    def __init__(self, locked: bool, ssid_now: str, pin_unlocks: str = "1234"):
        self.serial = ""
        self.step_pause = 0
        self.locked = locked
        self.ssid_now = ssid_now
        self.pin_unlocks = pin_unlocks
        self.typed = ""
        self.ui_join_locked: list[bool] = []

    def _shell(self, *args, **kwargs):
        if args[:2] == ("dumpsys", "window"):
            return f"    mShowingDream=false mDreamingLockscreen={str(self.locked).lower()}"
        if args[:2] == ("dumpsys", "wifi"):
            return (
                f"mWifiInfo SSID: {self.ssid_now}, BSSID: 02:11:22:33:44:55, "
                "Supplicant state: COMPLETED"
            )
        if args[:2] == ("input", "text"):
            self.typed = args[2]
        if args[:3] == ("input", "keyevent", "66") and self.typed == self.pin_unlocks:
            self.locked = False
        return ""

    def _join_wifi_ui(self, ssid, psk):
        self.ui_join_locked.append(self.locked)
        if not self.locked:
            self.ssid_now = ssid


class UnlockTests(unittest.TestCase):
    def test_parse_keyguard_locked(self) -> None:
        self.assertTrue(parse_keyguard_locked("mDreamingLockscreen=true"))
        self.assertFalse(
            parse_keyguard_locked("mShowingLockscreen=false mDreamingLockscreen=false")
        )
        self.assertIsNone(parse_keyguard_locked("nothing relevant"))

    def test_unlock_types_the_pin(self) -> None:
        phone = _PhoneFake(locked=True, ssid_now="CoolerKids")
        with patch("android_ble_provision.time.sleep"), patch.dict(
            "os.environ", {"HITL_ANDROID_PIN": "1234"}
        ):
            self.assertTrue(phone.unlock(timeout=0.05))
        self.assertFalse(phone.locked)

    def test_unlock_wakes_a_dozing_phone_with_no_lock_screen(self) -> None:
        # hitl-rig-mac-2's Motorolas have no lock screen: after phone_target's teardown
        # sleeps them, the keyguard reads "down" while the display is off, and a step
        # that skipped the wake dumped a dark screen (no 'Tap to connect').
        phone = _PhoneFake(locked=False, ssid_now="hitl-rig-mac-2")
        sent: list[tuple[str, ...]] = []
        real = phone._shell

        def shell(*args, **kwargs):
            sent.append(args)
            return real(*args, **kwargs)

        phone._shell = shell  # type: ignore[method-assign]
        with patch("android_ble_provision.time.sleep"):
            self.assertTrue(phone.unlock(timeout=0.05))
        self.assertEqual(sent[0], ("input", "keyevent", "KEYCODE_WAKEUP"))
        self.assertNotIn(("input", "text"), [a[:2] for a in sent])  # nothing typed

    def test_unlock_without_pin_reports_failure(self) -> None:
        phone = _PhoneFake(locked=True, ssid_now="CoolerKids")
        with patch("android_ble_provision.time.sleep"), patch.dict(
            "os.environ", {"HITL_ANDROID_PIN": ""}
        ):
            self.assertFalse(phone.unlock(timeout=0.05))

    def test_join_after_ap_outage_unlocks_before_the_settings_ui(self) -> None:
        # The rig's AP vanished (power loss), the locked phone fell back to the home
        # network; the join must unlock first or the Settings UI sees the lock screen.
        phone = _PhoneFake(locked=True, ssid_now="CoolerKids")
        with patch("android_ble_provision.time.sleep"), patch(
            "android_ble_provision.time.time", side_effect=_clock()
        ), patch.dict("os.environ", {"HITL_ANDROID_PIN": "1234"}):
            self.assertTrue(phone.join_wifi("amd-rig-ap", "pw", verify_timeout=5))
        self.assertEqual(phone.ui_join_locked, [False])
        self.assertEqual(phone.ssid_now, "amd-rig-ap")

    def test_join_fails_cleanly_when_the_phone_stays_locked(self) -> None:
        phone = _PhoneFake(locked=True, ssid_now="CoolerKids")
        with patch("android_ble_provision.time.sleep"), patch(
            "android_ble_provision.time.time", side_effect=_clock()
        ), patch.dict("os.environ", {"HITL_ANDROID_PIN": ""}):
            self.assertFalse(phone.join_wifi("amd-rig-ap", "pw", verify_timeout=5))
        self.assertEqual(phone.ui_join_locked, [])  # never drove the UI blind

    def test_already_associated_needs_no_unlock(self) -> None:
        phone = _PhoneFake(locked=True, ssid_now="amd-rig-ap")
        with patch("android_ble_provision.time.sleep"):
            self.assertTrue(phone.join_wifi("amd-rig-ap", "pw"))
        self.assertTrue(phone.locked)


class CertPageTests(unittest.TestCase):
    """Chrome 158 keeps the interstitial out of the dump; the cert tab is read over
    DevTools instead (hitl-rig-mac-2's moto-qr, 2026-12-20)."""

    def test_the_landing_page_or_the_hosts_own_document_is_accepted(self) -> None:
        from android_ble_provision import cert_page_accepted

        self.assertTrue(
            cert_page_accepted("192.168.2.12", "https://192.168.2.12/", "Certificate accepted ✓")
        )
        self.assertTrue(
            cert_page_accepted("192.168.2.12", "https://192.168.2.12/", "Splanc player")
        )

    def test_the_interstitial_is_not_accepted(self) -> None:
        from android_ble_provision import cert_page_accepted

        self.assertFalse(
            cert_page_accepted(
                "192.168.2.12", "chrome-error://chromewebdata/", "Your connection is not private"
            )
        )
        self.assertFalse(
            cert_page_accepted(
                "192.168.2.12", "https://192.168.2.12/", "Your connection is not private"
            )
        )
        self.assertFalse(cert_page_accepted("192.168.2.12", "http://localhost:8765/#/", ""))

    def test_the_cert_tab_is_picked_over_the_app(self) -> None:
        from android_ble_provision import pick_page

        tabs = [
            {
                "type": "page",
                "url": "http://localhost:8765/#/devices",
                "webSocketDebuggerUrl": "app",
            },
            {
                "type": "page",
                "url": "chrome-error://chromewebdata/",
                "webSocketDebuggerUrl": "cert",
            },
        ]
        self.assertEqual(
            pick_page(tabs, ("https://192.168.2.12", "chrome-error://"))["webSocketDebuggerUrl"],
            "cert",
        )
        self.assertEqual(pick_page(tabs)["webSocketDebuggerUrl"], "app")


def _clock():
    """A fake time.time that advances 1 s per call (bounded loops end quickly)."""
    t = [1000.0]

    def tick():
        t[0] += 1.0
        return t[0]

    return tick


if __name__ == "__main__":
    unittest.main()
