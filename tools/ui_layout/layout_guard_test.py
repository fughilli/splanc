"""Unit tests for the layout guard's geometry (no browser)."""

import unittest

from layout_guard import find_violations


def el(i, x, y, w, h, **kw):
    return {
        "id": str(i),
        "x": x,
        "y": y,
        "w": w,
        "h": h,
        "label": f"e{i}",
        "ancestors": [],
        "joined": None,
        **kw,
    }


class FindViolations(unittest.TestCase):
    def test_spaced_row_passes(self):
        self.assertEqual(find_violations([el(1, 0, 0, 100, 40), el(2, 112, 0, 100, 40)], 390), [])

    def test_exactly_min_gap_passes(self):
        self.assertEqual(find_violations([el(1, 0, 0, 100, 40), el(2, 108, 0, 100, 40)]), [])

    def test_crammed_row_fails(self):
        v = find_violations([el(1, 0, 0, 100, 40), el(2, 104, 0, 100, 40)])
        self.assertEqual([x.kind for x in v], ["gap"])

    def test_touching_buttons_fail(self):
        v = find_violations([el(1, 0, 0, 100, 40), el(2, 100, 0, 100, 40)])
        self.assertEqual([x.kind for x in v], ["gap"])

    def test_stacked_too_close_fails(self):
        v = find_violations([el(1, 0, 0, 300, 40), el(2, 0, 44, 300, 40)])
        self.assertEqual([x.kind for x in v], ["gap"])

    def test_overlap_fails(self):
        v = find_violations([el(1, 0, 0, 100, 40), el(2, 50, 10, 100, 40)])
        self.assertEqual([x.kind for x in v], ["overlap"])

    def test_diagonal_neighbours_far_enough_pass(self):
        self.assertEqual(find_violations([el(1, 0, 0, 100, 40), el(2, 104, 52, 100, 40)]), [])

    def test_joined_control_is_exempt(self):
        a, b = el(1, 0, 0, 60, 30, joined="g1"), el(2, 60, 0, 60, 30, joined="g1")
        self.assertEqual(find_violations([a, b]), [])
        # ...but not from a control outside the group.
        c = el(3, 122, 0, 60, 30)
        self.assertEqual([x.kind for x in find_violations([a, b, c])], ["gap"])

    def test_nested_control_is_exempt(self):
        card = el(1, 0, 0, 300, 120)
        inner = el(2, 10, 10, 40, 30, ancestors=["1"])
        self.assertEqual(find_violations([card, inner]), [])

    def test_offscreen_fails(self):
        v = find_violations([el(1, 300, 0, 120, 40)], 390)
        self.assertEqual([x.kind for x in v], ["offscreen"])

    def test_joined_control_offscreen_still_fails(self):
        v = find_violations(
            [el(1, 0, 0, 200, 30, joined="g"), el(2, 200, 0, 260, 30, joined="g")], 390
        )
        self.assertEqual([x.kind for x in v], ["offscreen"])

    def test_subpixel_slack(self):
        self.assertEqual(find_violations([el(1, 0, 0, 100, 40), el(2, 107.6, 0, 100, 40)]), [])

    def test_control_inside_its_card_passes(self):
        card = {"x": 16, "y": 0, "w": 173, "h": 300, "label": "show-deck"}
        self.assertEqual(find_violations([el(1, 28, 100, 140, 44, box=card)], 390), [])

    def test_control_spilling_past_its_card_fails(self):
        # Show mode on a phone: "Cue selected" wider than its half-width deck card.
        card = {"x": 16, "y": 0, "w": 173, "h": 300, "label": "show-deck"}
        v = find_violations([el(1, 80, 100, 137, 66, box=card)], 390)
        self.assertEqual([x.kind for x in v], ["spill"])
        self.assertIn("28px", v[0].detail)

    def test_spill_within_subpixel_slack_passes(self):
        card = {"x": 0, "y": 0, "w": 100, "h": 50, "label": "c"}
        self.assertEqual(find_violations([el(1, 0, 0, 100.4, 50, box=card)]), [])


class FakeTimeout(Exception):
    """Stands in for Playwright's TimeoutError (matched by name)."""


FakeTimeout.__name__ = "TimeoutError"


class FakeLocator:
    def __init__(self, page, sel):
        self.page, self.sel = page, sel

    @property
    def first(self):
        return self

    def _act(self, op, timeout):
        self.page.calls.append((op, self.sel, timeout))
        if self.sel in self.page.never:
            raise FakeTimeout(f"Timeout {timeout}ms exceeded.")

    def click(self, timeout):
        self._act("click", timeout)

    def wait_for(self, timeout, state="visible"):
        self._act("wait_for", timeout)


class FakePage:
    def __init__(self, never=()):
        self.calls, self.never = [], set(never)

    def locator(self, sel):
        return FakeLocator(self, sel)

    def wait_for_timeout(self, ms):
        self.calls.append(("sleep", None, ms))

    def wait_for_load_state(self, state, timeout):
        self.calls.append(("load_state", state, timeout))


class ReadinessTest(unittest.TestCase):
    """Waits are readiness waits with one generous ceiling, not fixed per-action caps
    (a busy build host overran 8 s and failed correct screens)."""

    def test_actions_and_waits_use_the_ceiling(self):
        import layout_guard as lg

        page = FakePage()
        lg.run_step(page, ("click", "button.go"))
        lg.run_step(page, ("wait_for", ".shell", 15000))
        lg.wait_app_mounted(page)
        timeouts = [c[2] for c in page.calls]
        self.assertTrue(all(t == lg.READY_TIMEOUT_MS for t in timeouts), page.calls)
        self.assertGreaterEqual(lg.READY_TIMEOUT_MS, 60000)
        self.assertNotIn("sleep", [c[0] for c in page.calls], "no fixed sleep after load")

    def test_a_wait_that_never_ends_names_what_it_waited_for(self):
        import layout_guard as lg

        with self.assertRaises(lg.NotReady) as cm:
            lg.run_step(FakePage(never={"button.go"}), ("click", "button.go"))
        self.assertIn("click 'button.go'", str(cm.exception))
        self.assertIn("not ready after", str(cm.exception))

    def test_other_errors_are_not_relabelled(self):
        import layout_guard as lg

        class Boom(FakePage):
            def locator(self, sel):
                raise ValueError("bad selector")

        with self.assertRaises(ValueError):
            lg.run_step(Boom(), ("click", "button.go"))


if __name__ == "__main__":
    unittest.main()
