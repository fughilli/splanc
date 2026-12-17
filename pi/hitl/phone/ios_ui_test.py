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


if __name__ == "__main__":
    unittest.main()
