"""Hardware-free checks for the Android kiosk visitor journey's pure parts."""

from __future__ import annotations

import base64
import unittest
from urllib.parse import parse_qs

from android_ble_provision import Node
from android_kiosk_visitor import find_labelled, kiosk_url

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


if __name__ == "__main__":
    unittest.main()
