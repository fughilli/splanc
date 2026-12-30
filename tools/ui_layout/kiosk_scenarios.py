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


HELP = ".k-sheet:has(.ks-help)"
FORGOT = OPEN[:4] + [
    ("wait_for", btn("Forgot the password?"), 15000),
    ("click", btn("Forgot the password?")),
    ("wait_for", f"{HELP} .ks-help", 5000),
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
    # The way back in by the power switch: its switch, and the warning once it is off...
    sc(
        "kiosk-10-way-back",
        ON + [("hover", f'{SHEET} .ks-switch:has-text("Way back in")')],
        f'{SHEET} .ks-switch:has-text("Way back in")',
    ),
    sc(
        "kiosk-11-way-back-off",
        ON
        + [
            ("click", f'{SHEET} .ks-switch:has-text("Way back in") .k-switch'),
            ("hover", f"{SHEET} .pw-footer"),
        ],
        f'{SHEET} .sc-status:has-text("USB cable")',
    ),
    # ...and the help on a lamp another phone locked: with the rhythm, and without it.
    Scenario(
        "kiosk-12-forgot",
        "#/devices",
        search="?demo=device,loops,kiosk,kiosk-locked",
        steps=FORGOT,
        root=HELP,
        expect=f"{HELP} .ks-help ol",
    ),
    Scenario(
        "kiosk-13-forgot-usb",
        "#/devices",
        search="?demo=device,loops,kiosk,kiosk-old",
        steps=FORGOT,
        root=HELP,
        expect=f'{HELP} .ks-help p:has-text("USB cable")',
    ),
]


# -- the visitor screen (PR 6): `#/kiosk?…` from the QR, web/src/demo/kioskVisitorDemo.ts.
# A 16-byte all-zero demo pass; the screen scrubs it from the address bar on load.
VISITOR = "#/kiosk?v=1&f=Lobby%20Lamp&m=a1b2c3&p=AAAAAAAAAAAAAAAAAAAAAA&g=4&n=Lobby%20lights"
VROOT = ".screen--kiosk"


def visitor(
    id_: str,
    demo: str,
    expect: str,
    steps: list | None = None,
    route: str = VISITOR,
    root: str = VROOT,
) -> Scenario:
    return Scenario(
        id_,
        route,
        search=f"?demo={demo}",
        steps=[("wait_for", VROOT, 15000)] + (steps or []),
        root=root,
        expect=expect,
        settle_ms=600,
    )


MAKE = ".k-sheet:has(.kv-sheet)"

SCENARIOS += [
    visitor("kiosk-v-01-connect", "kiosk-visitor-connect", btn("Tap to connect")),
    visitor("kiosk-v-02-playing", "kiosk-visitor", ".kv-tile"),
    visitor(
        "kiosk-v-03-tiles",
        "kiosk-visitor",
        ".kv-tile",
        steps=[("wait_for", ".kv-tile", 15000), ("hover", f'{VROOT} .kv-tile:has-text("Sunrise")')],
    ),
    visitor("kiosk-v-04-ios", "kiosk-visitor-ios", f'{VROOT} :text("Get the Splanc app")'),
    visitor("kiosk-v-05-desktop", "kiosk-visitor-desktop", f"{VROOT} .kv-qr"),
    visitor("kiosk-v-06-busy", "kiosk-visitor-busy", f'{VROOT} :text("Someone else is playing")'),
    visitor("kiosk-v-07-refused", "kiosk-visitor-refused", f'{VROOT} :text("out of date")'),
    visitor(
        "kiosk-v-08-nopass",
        "kiosk-visitor-nopass",
        f'{VROOT} :text("Scan the QR code at the installation")',
        route="#/kiosk?f=Lobby%20Lamp",
    ),
    visitor(
        "kiosk-v-09-damaged",
        "kiosk-visitor-connect",
        f'{VROOT} :text("Scan the QR code again")',
        route="#/kiosk?v=1&f=Lobby&p=xx&g=1",
    ),
    visitor(
        "kiosk-v-10-make",
        "kiosk-visitor-make",
        f"{MAKE} .kv-ask textarea",
        steps=[
            ("wait_for", ".kv-make", 15000),
            ("click", ".kv-make"),
            ("wait_for", f"{MAKE} .kv-ask textarea", 15000),
        ],
        root=MAKE,
    ),
    # ...and the code, unfolded.
    visitor(
        "kiosk-v-11-make-code",
        "kiosk-visitor-make",
        f"{MAKE} .kv-code",
        steps=[
            ("wait_for", ".kv-make", 15000),
            ("click", ".kv-make"),
            ("click", f"{MAKE} .kv-more summary"),
            ("wait_for", f"{MAKE} .kv-code", 15000),
        ],
        root=MAKE,
    ),
]
