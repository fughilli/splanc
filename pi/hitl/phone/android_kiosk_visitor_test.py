"""Hardware-free checks for the Android kiosk visitor journey's pure parts."""

from __future__ import annotations

import base64
import os
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs

from android_ble_perf_phone import BenchPhone
from android_ble_provision import Node, parse_nodes
from android_kiosk_visitor import (
    KioskPhone,
    find_labelled,
    kiosk_url,
    page_bottom,
    pick_page,
    web_to_screen,
    webview_bounds,
)

PASS = bytes(range(16))


def node(text: str = "", desc: str = "", clickable: bool = True, size: int = 100) -> Node:
    return Node(
        text=text,
        desc=desc,
        cls="android.view.View",
        clickable=clickable,
        password=False,
        bounds=(0, 0, size, size),
    )


class KioskUrlTest(unittest.TestCase):
    def test_link_matches_the_app_format(self) -> None:
        url = kiosk_url(
            8765,
            "Lobby Lamp",
            "58:E6:C5:A1:B2:C3",
            base64.b64encode(PASS).decode(),
            3,
            "HITL kiosk",
        )
        self.assertTrue(
            url.startswith("http://localhost:8765/#/kiosk?v=1&f=Lobby%20Lamp&m=a1b2c3&p=")
        )
        q = parse_qs(url.split("?", 1)[1])
        p = q["p"][0]
        self.assertNotIn("=", p)
        self.assertEqual(base64.urlsafe_b64decode(p + "=" * (-len(p) % 4)), PASS)
        self.assertEqual(q["g"], ["3"])
        self.assertEqual(q["n"], ["HITL kiosk"])

    def test_bad_pass_is_refused(self) -> None:
        with self.assertRaises(ValueError):
            kiosk_url(8765, "X", "", base64.b64encode(b"short").decode(), 1)

    def test_no_mac_no_m(self) -> None:
        self.assertNotIn("&m=", kiosk_url(1, "Lobby", "", base64.b64encode(PASS).decode(), 1))


class FindLabelledTest(unittest.TestCase):
    def test_exact_label_beats_a_containing_one(self) -> None:
        nodes = [node("Back to the show in 1:40", size=300), node("Back to the show", size=80)]
        self.assertEqual(find_labelled(nodes, "back to the show").text, "Back to the show")

    def test_clickable_first_then_larger(self) -> None:
        nodes = [node("__warm", clickable=False, size=500), node(desc="__warm", size=50)]
        self.assertTrue(find_labelled(nodes, "__warm").clickable)

    def test_missing(self) -> None:
        self.assertIsNone(find_labelled([node("Aurora")], "Embers"))


def _n(text="", desc="", cls="android.view.View", bounds=(0, 0, 10, 10)) -> Node:
    return Node(text=text, desc=desc, cls=cls, clickable=False, password=False, bounds=bounds)


class DevtoolsFallbackTests(unittest.TestCase):
    """Chrome 158 keeps web content out of the uiautomator dump: the label is found in
    the page over DevTools and mapped into the WebView's screen bounds."""

    def test_css_rect_maps_into_the_page_under_the_toolbar(self) -> None:
        # moto-qr (measured): the "Web View" node is (0,80)-(720,1600) and includes
        # Chrome's toolbar; the page is 360x710 CSS px at dpr 2, so it starts at y=180.
        # "Tap to connect" sat at y 418-530 in the screenshot.
        view = (0, 80, 720, 1600)
        hit = {"x1": 28.5, "y1": 119, "x2": 331.5, "y2": 175, "w": 360, "h": 710, "dpr": 2}
        self.assertEqual(web_to_screen(view, hit), (57, 418, 663, 530))

    def test_a_bottom_toolbar_moves_the_page_up(self) -> None:
        # moto-qr run 9: Chrome showed its bottom bar (y 1460-1600); the page was
        # 180-1460 (640 CSS px at dpr 2) and "Tap to connect" sat at y 418-530 again.
        view = (0, 80, 720, 1600)
        nodes = [
            _n(desc="Web View", bounds=view),
            _n(desc="Go back", bounds=(0, 90, 84, 170)),
            _n(text="localhost:51499/#/kiosk", bounds=(84, 94, 636, 164)),
            _n(desc="Home", bounds=(30, 1470, 150, 1550)),
            _n(desc="See 1 tab", bounds=(570, 1470, 690, 1550)),
        ]
        self.assertEqual(page_bottom(nodes, view), 1470)
        hit = {"x1": 28.5, "y1": 119, "x2": 331.5, "y2": 175, "w": 360, "h": 645, "dpr": 2}
        self.assertEqual(web_to_screen(view, hit, page_bottom(nodes, view)), (57, 418, 663, 530))
        # No bottom bar (runs 6-8): the page runs to the view's bottom.
        self.assertEqual(page_bottom(nodes[:3], view), 1600)

    def test_the_localhost_app_page_is_picked(self) -> None:
        tabs = [
            {
                "type": "service_worker",
                "url": "http://localhost:1/sw.js",
                "webSocketDebuggerUrl": "a",
            },
            {"type": "page", "url": "chrome://newtab/", "webSocketDebuggerUrl": "b"},
            {
                "type": "page",
                "url": "http://localhost:63767/#/kiosk?v=1",
                "webSocketDebuggerUrl": "c",
            },
        ]
        self.assertEqual(pick_page(tabs)["webSocketDebuggerUrl"], "c")
        self.assertEqual(pick_page(tabs[:2])["webSocketDebuggerUrl"], "b")
        self.assertIsNone(pick_page([]))

    def test_the_webview_is_the_largest_web_view_node(self) -> None:
        nodes = [
            _n(text="localhost:8765/#/kiosk", bounds=(80, 90, 460, 170)),
            _n(desc="Web View", cls="android.webkit.WebView", bounds=(0, 180, 720, 1600)),
            _n(cls="android.webkit.WebView", bounds=(0, 0, 10, 10)),
        ]
        self.assertEqual(webview_bounds(nodes), (0, 180, 720, 1600))
        self.assertIsNone(webview_bounds([_n(text="Chrome")]))

    def test_wait_text_taps_through_devtools_when_the_dump_has_no_page(self) -> None:
        phone = KioskPhone.__new__(KioskPhone)
        phone.serial = ""
        phone.dump = lambda: [_n(desc="Web View", bounds=(0, 80, 720, 1600))]  # type: ignore[method-assign]
        hit = {
            "text": "tap to connect",
            "clickable": True,
            "dpr": 2,
            "x1": 30,
            "y1": 120,
            "x2": 330,
            "y2": 170,
            "w": 360,
            "h": 710,
        }
        phone._devtools = (  # type: ignore[method-assign]
            lambda expr, prefer=(): hit if "Tap to connect" in expr else None
        )
        from unittest import mock

        with mock.patch("android_kiosk_visitor.time.sleep"):
            n = phone.wait_text("Tap to connect", 5)
        self.assertIsNotNone(n)
        self.assertEqual(n.center, (360, 470))
        self.assertTrue(n.clickable)

    def test_a_dump_hit_never_asks_devtools(self) -> None:
        phone = KioskPhone.__new__(KioskPhone)
        phone.dump = lambda: [_n(text="Tap to connect", bounds=(0, 0, 100, 50))]  # type: ignore[method-assign]

        def boom(expr, prefer=()):
            raise AssertionError("devtools used although the dump had the label")

        phone._devtools = boom  # type: ignore[method-assign]
        self.assertEqual(phone.wait_text("Tap to connect", 5).center, (50, 25))


def _chooser_xml(pair_enabled: bool) -> str:
    path = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "testdata", "chooser_pair_disabled.xml"
    )
    with open(path) as f:
        xml = f.read()
    if pair_enabled:
        xml = "\n".join(
            line.replace('enabled="false"', 'enabled="true"') if 'text="Pair"' in line else line
            for line in xml.splitlines()
        )
    return xml


def chooser_phone(base: type, selects_after: int | None):
    """`base` (KioskPhone / BenchPhone) on the recorded #1450 chooser: the start button
    is found, and Pair enables after `selects_after` taps on our row (never if None)."""

    class Fake(base):  # type: ignore[misc, valid-type]
        def __init__(self) -> None:
            self.taps: list[str] = []

        def wait_text(self, text: str, timeout: float):
            return node(text)

        def visible_text(self, limit: int = 30) -> list[str]:
            return []

        def dump(self):
            rows = sum(1 for t in self.taps if "CBB8D3" in t)
            on = selects_after is not None and rows >= selects_after
            return parse_nodes(_chooser_xml(on))

        def tap_node(self, n: Node) -> None:
            self.taps.append(n.text.strip())

    return Fake()


class ChooserPairTests(unittest.TestCase):
    """#1450: both phone journeys used to tap a greyed-out Pair and report success."""

    def _run(self, phone, call):
        clock = [0.0]

        def sleep(s: float) -> None:
            clock[0] += s

        with patch("time.sleep", sleep), patch("time.monotonic", lambda: clock[0]), patch(
            "time.time", lambda: clock[0]
        ):
            return call(phone)

    def test_kiosk_connect_fails_clearly_when_pair_stays_disabled(self) -> None:
        phone = chooser_phone(KioskPhone, None)
        why = self._run(phone, lambda p: p.connect("Led Widget CBB8D3", 60))
        self.assertIn("'Pair' stayed disabled", why)
        self.assertNotIn("Pair", phone.taps)

    def test_kiosk_connect_taps_pair_once_it_enables(self) -> None:
        phone = chooser_phone(KioskPhone, 2)
        why = self._run(phone, lambda p: p.connect("Led Widget CBB8D3", 60))
        self.assertEqual(why, "")
        self.assertEqual(phone.taps[-1], "Pair")
        self.assertEqual(phone.taps.count("Pair"), 1)

    def test_ble_perf_start_fails_clearly_when_pair_stays_disabled(self) -> None:
        phone = chooser_phone(BenchPhone, None)
        why = self._run(phone, lambda p: p.start("Led Widget CBB8D3", 60))
        self.assertIn("'Pair' stayed disabled", why)
        self.assertNotIn("Pair", phone.taps)

    def test_ble_perf_start_taps_pair_once_it_enables(self) -> None:
        phone = chooser_phone(BenchPhone, 1)
        why = self._run(phone, lambda p: p.start("Led Widget CBB8D3", 60))
        self.assertEqual(why, "")
        self.assertEqual(phone.taps[-1], "Pair")


if __name__ == "__main__":
    unittest.main()
