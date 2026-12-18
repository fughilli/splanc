"""Layout-guard scenarios: loop mode in the app (loop/kiosk spec PR 4).

Every screen runs on the app's `?demo=device,loops` seam (web/src/demo/loopDemo.ts): the
connected "Living Room" lamp keeps a 19:00-23:30 "Evening" loop block in its schedule,
plays that loop, and stores 11 of its 16 effects. `loops-group` adds a mesh with
"Control the whole mesh" on, so the schedule is the group schedule (writes go to every
fixture) and the result sheet lists each fixture's answer.

The schedule's "Play a loop" steps, the loop builder's steps and its per-effect sheet, the
library picker, the loops screen and the device sheet's loop card.
"""

from __future__ import annotations

from layout_guard import Scenario

DEMO = "?demo=device,loops"
GROUP = "?demo=device,loops-group"


def btn(text: str) -> str:
    return f'button:has-text("{text}")'


def tile(text: str) -> str:
    return f'.pw-tile:has-text("{text}")'


NEXT = '.pw-footer button:has-text("Next")'
H1 = ".screen-headline"


def head(text: str) -> str:
    return f'{H1}:has-text("{text}")'


# The schedule: Add a rule -> (when, time, days) -> action.
TO_ACTION = [
    ("wait_for", ".sc-block", 15000),
    ("click", btn("Add a rule")),
    ("wait_for", head("When should it run?")),
    ("click", NEXT),
    ("fill", "input.sc-time-input", "19:00"),
    ("click", NEXT),
    ("click", NEXT),
    ("wait_for", head("What should the lamp do?")),
]
TO_LOOP = TO_ACTION + [
    ("click", tile("Play a loop")),
    ("click", NEXT),
    ("wait_for", head("Which loop?")),
]
TO_UNTIL = TO_LOOP + [
    ("click", tile("Evening")),
    ("click", NEXT),
    ("wait_for", head("Until when?")),
]
TO_POWER = TO_UNTIL + [("click", NEXT), ("wait_for", head("Lamp power"))]
TO_REVIEW = TO_POWER + [("click", NEXT), ("wait_for", head("Check and save"))]

SCENARIOS = [
    Scenario(
        "loop-01-schedule-list",
        "#/device/schedule",
        search=DEMO,
        steps=[("wait_for", ".sc-block", 15000)],
        expect=".sc-block",
    ),
    Scenario(
        "loop-02-action",
        "#/device/schedule",
        search=DEMO,
        steps=TO_ACTION,
        expect=tile("Play a loop"),
    ),
    Scenario(
        "loop-03-which-loop",
        "#/device/schedule",
        search=DEMO,
        steps=TO_LOOP,
        expect=tile("New loop"),
    ),
    Scenario(
        "loop-04-until",
        "#/device/schedule",
        search=DEMO,
        steps=TO_UNTIL,
        expect="input.sc-time-input",
    ),
    Scenario(
        "loop-05-power",
        "#/device/schedule",
        search=DEMO,
        steps=TO_POWER,
        expect=tile("Leave the power alone"),
    ),
    Scenario(
        "loop-06-review", "#/device/schedule", search=DEMO, steps=TO_REVIEW, expect=btn("Save")
    ),
    # "New loop..." opens the builder in its own sheet over the schedule flow.
    Scenario(
        "loop-07-new-loop-sheet",
        "#/device/schedule",
        search=DEMO,
        steps=TO_LOOP
        + [("click", tile("New loop")), ("wait_for", ".k-sheet .lp-store", 15000), ("wait", 400)],
        root=".k-sheet",
        expect=".k-sheet .lp-store",
    ),
    # The loops screen and the builder (editing "Evening").
    Scenario(
        "loop-10-loops",
        "#/device/loops",
        search=DEMO,
        steps=[("wait_for", ".lp-loop-row", 15000)],
        expect=".lp-loop-row",
    ),
    Scenario(
        "loop-11-builder-effects",
        "#/device/loops/1",
        search=DEMO,
        steps=[("wait_for", ".lp-entry", 15000)],
        expect=".lp-store",
    ),
    Scenario(
        "loop-12-builder-entry",
        "#/device/loops/1",
        search=DEMO,
        steps=[
            ("wait_for", ".lp-entry", 15000),
            ("click", '.lp-entry:has-text("Candlelight")'),
            ("wait_for", ".lp-entry-sheet"),
            ("wait", 500),
        ],
        root=".k-sheet",
        expect=".lp-entry-sheet",
    ),
    Scenario(
        "loop-13-builder-library",
        "#/device/loops/1",
        search=DEMO,
        steps=[
            ("wait_for", ".lp-entry", 15000),
            ("click", btn("Add from your library")),
            ("wait_for", ".k-sheet .pw-tile"),
            ("wait", 400),
        ],
        root=".k-sheet",
        expect=".k-sheet .pw-tile",
    ),
    Scenario(
        "loop-14-builder-timing",
        "#/device/loops/1",
        search=DEMO,
        steps=[("wait_for", ".lp-entry", 15000), ("click", NEXT), ("wait_for", head("How long"))],
        expect=".k-slider, input",
    ),
    Scenario(
        "loop-15-builder-order",
        "#/device/loops/1",
        search=DEMO,
        steps=[
            ("wait_for", ".lp-entry", 15000),
            ("click", NEXT),
            ("click", NEXT),
            ("wait_for", head("In order")),
        ],
        expect=tile("Shuffle"),
    ),
    Scenario(
        "loop-16-builder-review",
        "#/device/loops/1",
        search=DEMO,
        steps=[
            ("wait_for", ".lp-entry", 15000),
            ("click", NEXT),
            ("click", NEXT),
            ("click", NEXT),
            ("wait_for", ".lp-timeline"),
        ],
        expect=btn("Save loop"),
    ),
    # The device sheet: the running loop with Skip / Pause.
    Scenario(
        "loop-20-device-card",
        "#/devices",
        search=DEMO,
        steps=[
            # The shell's device details (#877): a sheet on phones, the panel on desktop.
            ("wait_for", ".screen--devices-lib button.device-row", 15000),
            ("click", ".screen--devices-lib button.device-row"),
            ("click", 'button:has-text("Open device details")'),
            ("wait_for", ".lp-card:not([hidden])", 15000),
        ],
        root=":is(.k-sheet, .desktop-detail-panel):has(.lp-card)",
        expect=".lp-card",
    ),
    # The group schedule: the banner, then a block saved to every fixture.
    Scenario(
        "loop-30-group-list",
        "#/device/schedule",
        search=GROUP,
        steps=[("wait_for", ".lp-group", 15000)],
        expect=".lp-group",
    ),
    Scenario(
        "loop-31-group-result",
        "#/device/schedule",
        search=GROUP,
        steps=TO_REVIEW
        + [
            ("click", '.pw-footer button:has-text("Save")'),
            ("wait_for", ".k-sheet .lp-member", 15000),
            ("wait", 400),
        ],
        root=".k-sheet",
        expect=".k-sheet .lp-member",
    ),
]
