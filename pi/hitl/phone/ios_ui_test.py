"""ios_ui: the permission-prompt allowlist and the watcher's decisions (no phone)."""

from __future__ import annotations

import os
import tempfile
import unittest

import ios_ui
from ios_ui import Alert, AlertWatcher, classify

LOCAL_NET_27 = (
    "Allow “Splanc” to find devices on local networks?\n"
    "Splanc talks to your Splanc device directly on your local network."
)


class FakeWda:
    """Scripted alerts: each press removes the current alert."""

    url = "http://fake:8100"

    def __init__(self, alerts: list[Alert]):
        self.alerts = list(alerts)
        self.pressed: list[str] = []
        self.shots = 0

    def alert(self):
        return self.alerts[0] if self.alerts else None

    def press_alert(self, button: str) -> None:
        self.pressed.append(button)
        self.alerts.pop(0)

    def screenshot(self) -> bytes:
        self.shots += 1
        return b"\x89PNG fake"


class ClassifyTest(unittest.TestCase):
    def test_local_network_ios27(self):
        rule, btn = classify(Alert(LOCAL_NET_27, ["Don’t Allow", "Allow"]))
        self.assertEqual((rule.id, btn), ("local-network", "Allow"))

    def test_local_network_older_wording(self):
        a = Alert(
            "“Splanc” Would Like to Find and Connect to Devices on Your Local Network\nx",
            ["Don’t Allow", "OK"],
        )
        rule, btn = classify(a)
        self.assertEqual((rule.id, btn), ("local-network", "OK"))

    def test_bluetooth_and_notifications(self):
        self.assertEqual(
            classify(Alert("“Splanc” Would Like to Use Bluetooth", ["Don’t Allow", "Allow"]))[0].id,
            "bluetooth",
        )
        self.assertEqual(
            classify(Alert("“Splanc” Would Like to Send You Notifications", ["Allow"]))[0].id,
            "notifications",
        )

    def test_location_prefers_while_using(self):
        a = Alert(
            "Allow “Splanc” to use your location?",
            ["Allow Once", "Allow While Using App", "Don’t Allow"],
        )
        self.assertEqual(classify(a)[1], "Allow While Using App")

    def test_other_app_is_unknown(self):
        # Same wording, different app: never auto-accepted.
        self.assertEqual(
            classify(Alert("“Safari” Would Like to Use Bluetooth", ["Allow"])), (None, None)
        )

    def test_system_prompt_is_unknown(self):
        self.assertEqual(
            classify(Alert("Trust This Computer?", ["Trust", "Don’t Trust"])), (None, None)
        )

    def test_known_without_allowed_button(self):
        rule, btn = classify(Alert(LOCAL_NET_27, ["Settings"]))
        self.assertEqual((rule.id, btn), ("local-network", None))

    def test_message_line_does_not_match(self):
        # Only the title is matched, so a body mentioning Splanc can't sneak through.
        a = Alert("Software Update\n“Splanc” Would Like to Use Bluetooth", ["Later"])
        self.assertEqual(classify(a), (None, None))


class WatcherTest(unittest.TestCase):
    def setUp(self):
        self.shots = tempfile.mkdtemp()

    def test_known_pressed_once_and_logged(self):
        wda = FakeWda(
            [
                Alert(LOCAL_NET_27, ["Don’t Allow", "Allow"]),
                Alert("“Splanc” Would Like to Use Bluetooth", ["Don’t Allow", "Allow"]),
            ]
        )
        w = AlertWatcher(wda, self.shots)
        w.poll_once()
        w.poll_once()
        self.assertIsNone(w.poll_once())
        self.assertEqual(wda.pressed, ["Allow", "Allow"])
        self.assertEqual([e.rule for e in w.events], ["local-network", "bluetooth"])
        self.assertFalse(w.failed)
        self.assertIn("2 alert(s)", w.summary())

    def test_unknown_not_touched_screenshot_once(self):
        wda = FakeWda([Alert("Trust This Computer?", ["Trust", "Don’t Trust"])])
        w = AlertWatcher(wda, self.shots)
        ev = w.poll_once()
        self.assertIsNone(w.poll_once())  # same alert again: reported once
        self.assertEqual(wda.pressed, [])
        self.assertEqual(ev.action, "UNKNOWN")
        self.assertTrue(os.path.exists(ev.screenshot))
        self.assertEqual(wda.shots, 1)
        self.assertTrue(w.failed)

    def test_no_alerts(self):
        w = AlertWatcher(FakeWda([]), self.shots)
        self.assertIsNone(w.poll_once())
        self.assertIn("no alerts", w.summary())


class UrlTest(unittest.TestCase):
    def test_ipv6_brackets(self):
        self.assertEqual(ios_ui.wda_url_for("fde6:34e6:fc2::1"), "http://[fde6:34e6:fc2::1]:8100")

    def test_udid_shape(self):
        self.assertTrue(ios_ui.UDID_RE.match("00008110-001A7C6A2144801E"))
        self.assertFalse(ios_ui.UDID_RE.match("iPhone 17; rm -rf /"))


class RunnerViaServerTest(unittest.TestCase):
    """runner_url_via_server against a stub ios-build-server."""

    def _serve(self, code, body):
        import http.server
        import threading

        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                data = body.encode()
                self.send_response(code)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *a):
                pass

        srv = http.server.HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)
        return f"http://127.0.0.1:{srv.server_address[1]}"

    def test_url_parsed(self):
        url = self._serve(200, "[ui-runner] url=http://[fde6::1]:8100\n")
        self.assertEqual(ios_ui.runner_url_via_server(url, "U"), "http://[fde6::1]:8100")

    def test_old_server_without_task_says_update(self):
        url = self._serve(400, "error: unknown task 'ui-runner' (see /tasks)\n")
        with self.assertRaisesRegex(RuntimeError, "predates the ui-runner task"):
            ios_ui.runner_url_via_server(url, "U")

    def test_other_http_error_keeps_body(self):
        url = self._serve(500, "boom")
        with self.assertRaisesRegex(RuntimeError, "HTTP 500: boom"):
            ios_ui.runner_url_via_server(url, "U")


class FakeClock:
    """ios_ui's `time` for the Settings fakes: sleep advances a counter, so the UI
    waits run instantly and a timeout still expires."""

    def __init__(self):
        self.t = 0.0

    def monotonic(self) -> float:
        return self.t

    def sleep(self, s: float) -> None:
        self.t += s


class FakeSettings:
    """Settings > Wi-Fi as WDA sees it: the network list (cells, each with a More Info
    button), a network's info page (Forget This Network, Private Wi-Fi Address as an
    iOS 17 switch or an iOS 18+ Off/Fixed/Rotating page) and the confirmation alerts."""

    def __init__(self, networks, joined="", saved=(), private_style="page", private="Rotating"):
        self.networks = list(networks)  # in range, listed
        self.joined = joined
        self.saved = set(saved) | ({joined} if joined else set())
        self.private_style = private_style
        self.private = {n: private for n in self.saved}
        self.screen = "home"
        self.info_for = ""
        self.alert_ = None  # (text, buttons, on_press)
        self.pressed = []

    # app lifecycle
    def terminate(self, bundle):
        self.screen = "home"
        return True

    def launch(self, bundle):
        self.screen = "root"

    # elements: ids are strings naming what they are
    def _labels(self):
        if self.screen == "root":
            return ["Wi-Fi"]
        if self.screen == "wifi":
            return ["Wi-Fi"] + self.networks
        if self.screen == "info":
            out = [self.info_for]
            if self.info_for in self.saved:
                out.append("Forget This Network")
            if self.private_style == "page" and self.info_for in self.saved:
                out.append("Private Wi-Fi Address")
            return out
        if self.screen == "private":
            return ["Off", "Fixed", "Rotating"]
        return []

    def find_label(self, label, exact=True):
        return ["label:" + x for x in self._labels() if (x == label if exact else label in x)]

    def wait_label(self, label, timeout=10.0, exact=True):
        els = self.find_label(label, exact)
        return els[0] if els else None

    def find(self, using, value):
        if self.screen == "wifi" and value == "**/XCUIElementTypeCell":
            return ["cell:" + n for n in self.networks]
        if self.screen == "wifi" and "More Info" in value and "BEGINSWITH" in value:
            name = value.split('BEGINSWITH "', 1)[1].split('"', 1)[0]
            return ["more:" + n for n in self.networks if n.startswith(name)]
        if self.screen == "info" and "XCUIElementTypeSwitch" in value:
            if self.private_style == "switch" and self.info_for in self.saved:
                return ["switch:private"]
        return []

    def attr(self, el, name):
        kind, _, what = el.partition(":")
        if kind == "cell":
            if name == "label":
                return what + (", Secure network" if what != self.joined else "")
            return "Connected" if what == self.joined else ""
        if kind == "switch":
            return "0" if self.private[self.info_for] == "Off" else "1"
        if el == "label:Private Wi-Fi Address" and name == "value":
            return self.private[self.info_for]
        return ""

    def click(self, el):
        kind, _, what = el.partition(":")
        if self.screen == "root" and what == "Wi-Fi":
            self.screen = "wifi"
        elif kind == "more":
            self.screen, self.info_for = "info", what
        elif what == "Forget This Network":
            n = self.info_for

            def forget():
                self.saved.discard(n)
                if self.joined == n:
                    self.joined = ""
                self.screen = "wifi"

            self.alert_ = (f"Forget Wi-Fi Network “{n}”?", ["Cancel", "Forget"], forget)
        elif kind == "switch":
            n = self.info_for

            def off():
                self.private[n] = "Off"

            self.alert_ = ("Turning off private address", ["Cancel", "Continue"], off)
        elif what == "Private Wi-Fi Address":
            self.screen = "private"
        elif self.screen == "private" and what == "Off":
            self.private[self.info_for] = "Off"
            self.screen = "info"

    def alert(self):
        return Alert(self.alert_[0], self.alert_[1]) if self.alert_ else None

    def press_alert(self, button):
        self.pressed.append(button)
        _, buttons, action = self.alert_
        self.alert_ = None
        if button != "Cancel":
            action()


class WifiSettingsTest(unittest.TestCase):
    def setUp(self):
        self._time = ios_ui.time
        ios_ui.time = FakeClock()

    def tearDown(self):
        ios_ui.time = self._time

    def test_forget_the_joined_bench_network(self):
        s = FakeSettings(["BenchAP", "Home"], joined="BenchAP")
        self.assertEqual(ios_ui.wifi_forget(s, "BenchAP"), "forgot")
        self.assertEqual(s.joined, "")
        self.assertNotIn("BenchAP", s.saved)
        self.assertEqual(s.pressed, ["Forget"])

    def test_forget_picks_the_named_network_among_several(self):
        s = FakeSettings(["Home", "BenchAP"], joined="Home", saved=["BenchAP"])
        self.assertEqual(ios_ui.wifi_forget(s, "BenchAP"), "forgot")
        self.assertEqual(s.joined, "Home")
        self.assertEqual(s.saved, {"Home"})

    def test_forget_an_unsaved_or_absent_network_is_a_no_op(self):
        s = FakeSettings(["BenchAP"])  # listed, never joined
        self.assertEqual(ios_ui.wifi_forget(s, "BenchAP"), "not saved")
        s = FakeSettings(["Home"], joined="Home")  # out of range
        self.assertEqual(ios_ui.wifi_forget(s, "BenchAP"), "not saved")
        self.assertEqual(s.pressed, [])

    def test_private_address_off_ios18_page(self):
        s = FakeSettings(["BenchAP"], joined="BenchAP")
        self.assertEqual(ios_ui.wifi_private_address_off(s, "BenchAP"), "off")
        self.assertEqual(s.private["BenchAP"], "Off")
        self.assertEqual(ios_ui.wifi_private_address_off(s, "BenchAP"), "already off")

    def test_private_address_off_ios17_switch_confirms(self):
        s = FakeSettings(["BenchAP"], joined="BenchAP", private_style="switch", private="On")
        self.assertEqual(ios_ui.wifi_private_address_off(s, "BenchAP"), "off")
        self.assertEqual(s.private["BenchAP"], "Off")
        self.assertEqual(s.pressed, ["Continue"])

    def test_private_address_unavailable_when_not_listed(self):
        s = FakeSettings([], private_style="none")
        self.assertEqual(ios_ui.wifi_private_address_off(s, "BenchAP"), "unavailable")

    def test_join_leaves_an_already_joined_phone_alone(self):
        s = FakeSettings(["BenchAP"], joined="BenchAP")
        self.assertEqual(ios_ui.wifi_join(s, "BenchAP", "unused"), "BenchAP")
        self.assertEqual(s.pressed, [])


if __name__ == "__main__":
    unittest.main()
