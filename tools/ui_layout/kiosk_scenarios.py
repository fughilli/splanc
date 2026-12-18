"""Layout-guard scenarios: the owner's kiosk setup and QR (loop/kiosk spec PR 5).

`?demo=device,loops-group,kiosk` (web/src/demo/loopDemo.ts): the connected "Living Room"
lamp is a mesh gateway (3 fixtures) with kiosk v2 firmware, kiosk mode off. Device sheet
-> Kiosk -> "Set up kiosk mode" opens the setup sheet: on + return time, idle target,
kiosk effects, visitors (guest code, AI, whole group), check, and the QR with its
download / print / share / new-code actions. `loops,kiosk` is the same on a lone lamp
(no group switch).
"""

from __future__ import annotations

from layout_guard import Scenario

GROUP = "?demo=device,loops-group,kiosk"
SOLO = "?demo=device,loops,kiosk"
DOWN = "?demo=device,loops-group,kiosk,kiosk-down"


def btn(text: str) -> str:
    return f'button:has-text("{text}")'


SHEET = ".k-sheet:has(.ks-setup)"
NEXT = f'{SHEET} .pw-footer button:has-text("Next")'


def head(text: str) -> str:
    return f'{SHEET} .screen-headline:has-text("{text}")'


# The shell's device details (#877): Devices -> the fixture -> Open device details
# (a sheet on phones, the details panel on desktop).
OPEN = [
    ("wait_for", ".screen--devices-lib button.device-row", 15000),
    ("click", ".screen--devices-lib button.device-row"),
    ("click", 'button:has-text("Open device details")'),
    ("wait_for", ".device-detail", 15000),
    ("wait_for", btn("Set up kiosk mode"), 15000),
    ("click", btn("Set up kiosk mode")),
    ("wait_for", head("Kiosk mode"), 15000),
]
ON = OPEN + [("click", f"{SHEET} .ks-switch .k-switch"), ("wait", 200)]
TO_IDLE = ON + [("click", NEXT), ("wait_for", head("When nobody"))]
TO_EFFECTS = TO_IDLE + [("click", NEXT), ("wait_for", head("Effects visitors"))]
PICK = [
    ("click", f'{SHEET} .pw-tile:has-text("Aurora")'),
    ("click", f'{SHEET} .pw-tile:has-text("Embers")'),
    ("click", f'{SHEET} .pw-tile:has-text("Candlelight")'),
]
TO_VISITORS = TO_EFFECTS + PICK + [("click", NEXT), ("wait_for", head("Visitors"))]
TO_REVIEW = TO_VISITORS + [("click", NEXT), ("wait_for", head("Check and save"))]
TO_QR = TO_REVIEW + [
    ("click", f'{SHEET} button:has-text("Save and make the QR code")'),
    ("wait_for", f"{SHEET} .ks-qr .qr-svg", 15000),
    ("wait", 300),
]


def sc(id_: str, steps: list, expect: str, search: str = GROUP) -> Scenario:
    return Scenario(id_, "#/devices", search=search, steps=steps, root=SHEET, expect=expect)


SCENARIOS = [
    sc("kiosk-01-power", ON, f"{SHEET} .pw-tile"),
    sc("kiosk-02-idle", TO_IDLE, f'{SHEET} .pw-tile:has-text("The running loop")'),
    sc("kiosk-03-effects", TO_EFFECTS + PICK, f'{SHEET} button:has-text("Add from your library")'),
    sc("kiosk-04-visitors", TO_VISITORS, f"{SHEET} .ks-group"),
    sc("kiosk-04b-visitors-solo", TO_VISITORS, f"{SHEET} .ks-switch", search=SOLO),
    # Scrolled to the Save button (the sheet scrolls; the guard checks what's on screen).
    sc(
        "kiosk-05-review",
        TO_REVIEW + [("hover", f'{SHEET} button:has-text("Save and make")')],
        btn("Save and make the QR code"),
    ),
    sc("kiosk-06-qr", TO_QR, f"{SHEET} .ks-actions"),
    # ...and its actions: print, PNG, SVG, open as a visitor, make a new code.
    sc(
        "kiosk-07-qr-actions",
        TO_QR + [("hover", f'{SHEET} button:has-text("Make a new code")')],
        f"{SHEET} .ks-rotate",
    ),
    # D-742: every lamp in the group gets kiosk mode; each lamp's answer (all saved)...
    sc(
        "kiosk-08-group-result",
        TO_QR + [("hover", f'{SHEET} button:has-text("Print the sign")')],
        f"{SHEET} .ks-group-result .lp-member",
    ),
    # ...and with one lamp that missed it: the answers and "Try those lamps again".
    sc(
        "kiosk-09-group-retry",
        TO_QR + [("hover", f'{SHEET} button:has-text("Try those lamps again")')],
        btn("Try those lamps again"),
        search=DOWN,
    ),
]
