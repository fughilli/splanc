"""Layout-guard scenarios: "Set up a bridge" (#698, #/bridge/setup).

Every step and failure of the flow, on `?demo=bridge-<variant>`: a scripted bridge
behind the flow's I/O seam (web/src/demo/bridgeSetupDemo.ts) with a stand-in
Bluetooth chooser, so nothing reaches a radio, the LAN or the relay.
"""

from __future__ import annotations

import json

from layout_guard import Scenario

ROUTE = "#/bridge/setup"
START = ("wait_for", ".cf-title", 15000)
PRIMARY = ".cf-actions .k-btn:not(.k-btn--quiet)"
GET_STARTED = [START, ("click", PRIMARY), ("wait_for", ".bs-hint")]
# The done pages run past a phone's fold: bring the action row into view so the
# guard checks it (it only measures what is on screen).
SHOW_ACTIONS = ("hover", ".cf-actions .k-btn--quiet")
SEND_WIFI = [
    *GET_STARTED,
    ("fill", ".cf-field input[type=text]", "Home Wi-Fi"),
    ("fill", ".k-pw input", "correct horse"),
    ("click", PRIMARY),
]

# This app is already paired with the demo bridge (Live via bridge's credential).
PAIRED_SEED = {
    "splanc.bridge.v1": json.dumps(
        {
            "relay": "https://splanc.pages.dev",
            "token": "spl_pt_demo",
            "clientId": "demo",
            "name": "Splanc app (iPhone)",
            "lan": {
                "url": "wss://192.168.1.40:8443/live",
                "page": "https://192.168.1.40:8443/",
                "sha256": "5f3c9a0e7d21b84c6a1e0f9b3d7c2a58e4b1f60d9c8a7e3b2d1f0c9e8a7b6c5d",
            },
        }
    )
}

# ...and has a name for it.
NAMED_SEED = {
    "splanc.bridge.v1": json.dumps(
        {
            "relay": "https://splanc.pages.dev",
            "token": "spl_pt_demo",
            "clientId": "demodemo",
            "name": "Phone",
            "title": "Home bridge",
        }
    )
}


def demo(variant: str) -> str:
    return f"?demo=bridge-{variant}"


def failed(sid: str, variant: str, expect: str = ".bs-stages") -> Scenario:
    return Scenario(
        sid,
        ROUTE,
        search=demo(variant),
        steps=[*SEND_WIFI, ("wait_for", ".cf-hero--warn", 15000)],
        expect=expect,
    )


SCENARIOS = [
    Scenario("bridge-00-intro", ROUTE, search=demo("fresh"), steps=[START], expect=".cf-facts"),
    Scenario(
        "bridge-01-wifi",
        ROUTE,
        search=demo("fresh"),
        steps=GET_STARTED,
        expect=".wifi-cap, .bs-hint",
    ),
    Scenario(
        "bridge-02-joining",
        ROUTE,
        search=demo("joining"),
        steps=[*SEND_WIFI, ("wait_for", ".bs-stage--active[data-stage=wifi]")],
        expect=".bs-status",
    ),
    Scenario(
        "bridge-03-checking",
        ROUTE,
        search=demo("slow"),
        steps=[*SEND_WIFI, ("wait_for", ".bs-stage--active[data-stage=relay]", 15000)],
        expect=".bs-stage--ok[data-stage=agent]",
    ),
    Scenario(
        "bridge-04-pair",
        ROUTE,
        search=demo("fresh"),
        steps=[*SEND_WIFI, ("wait_for", ".cf-code", 15000)],
        expect=".bs-hint",
    ),
    Scenario(
        "bridge-05-paired",
        ROUTE,
        search=demo("fresh"),
        steps=[
            *SEND_WIFI,
            ("wait_for", ".cf-code", 15000),
            ("fill", ".cf-code", "ABCD-EFGH"),
            ("click", PRIMARY),
            ("wait_for", ".bs-players", 15000),
            SHOW_ACTIONS,
        ],
        expect=".bs-players",
    ),
    Scenario(
        "bridge-06-moved",
        ROUTE,
        search=demo("moved"),
        seed=PAIRED_SEED,
        steps=[*SEND_WIFI, ("wait_for", ".bs-players", 15000), SHOW_ACTIONS],
        expect=".bs-players",
    ),
    Scenario(
        "bridge-07-browser-pair",
        ROUTE,
        search=demo("browser"),
        steps=[*SEND_WIFI, ("wait_for", ".cf-code", 15000)],
        expect=".bs-stage--later",
    ),
    Scenario(
        "bridge-08-handoff",
        ROUTE,
        search=demo("handoff"),
        steps=[("wait_for", ".cf-code", 15000)],
        expect=".bs-stage--ok[data-stage=wifi]",
    ),
    failed("bridge-09-fail-wrongpw", "wrongpw"),
    failed("bridge-10-fail-unreachable", "unreachable"),
    failed("bridge-11-fail-relayblocked", "relayblocked"),
    failed("bridge-12-fail-notbridge", "notbridge", expect=".cf-lead"),
    # Live via bridge, not paired: the way into the flow.
    Scenario(
        "bridge-13-live-entry",
        "#/bridge",
        steps=[("wait_for", ".bridge-setup-link", 15000)],
        expect=".bridge-setup-link",
    ),
    # Live via bridge, paired, against a scripted bridge (web/src/demo/bridgeLiveDemo.ts):
    # fixtures connected / seen / unreachable / unknown; sends to the unreachable ones
    # fail quietly into the issues chip (no toasts), which opens the issues sheet.
    Scenario(
        "bridge-14-live-unreachable",
        "#/bridge",
        search="?demo=bridgelive",
        seed=PAIRED_SEED,
        steps=[("wait_for", ".bridge-issues[data-hidden='0']", 15000), ("wait", 600)],
        expect=".bridge-chips .k-chip[data-reach='unreachable']",
    ),
    Scenario(
        "bridge-15-live-issues",
        "#/bridge",
        search="?demo=bridgelive",
        seed=PAIRED_SEED,
        steps=[
            ("wait_for", ".bridge-issues[data-hidden='0']", 15000),
            ("click", ".bridge-issues"),
            ("wait_for", ".bridge-issue"),
        ],
        # The sheet only: the live controls behind its scrim aren't pressable.
        root=".k-sheet",
        expect=".bridge-issue-list",
    ),
    # The bridge in Devices: its row, its fixtures under it, its sheet, and pairing.
    Scenario(
        "bridge-20-devices",
        "#/devices",
        search="?demo=device,bridgelive",
        seed=NAMED_SEED,
        steps=[("wait_for", ".device-bridge-list .device-dot[data-state='reachable']", 15000)],
        expect=".device-bridge",
    ),
    Scenario(
        "bridge-21-devices-old",
        "#/devices",
        search="?demo=bridgelive-old",
        seed=NAMED_SEED,
        steps=[
            ("wait_for", ".device-bridge:has-text('Connected')", 15000),
            ("click", ".device-bridge"),
            ("wait_for", ".bridge-sheet button:has-text('Open Live via bridge')"),
        ],
        root=".bridge-sheet",
        expect=".bridge-sheet",
    ),
    # A fixture behind an older bridge: the page that controls it is one tap away.
    Scenario(
        "bridge-29-fixture-old",
        "#/devices",
        search="?demo=bridgelive-old",
        seed=NAMED_SEED,
        steps=[
            ("wait_for", ".device-library-card:has-text('Kitchen')", 15000),
            ("click", ".device-library-card:has-text('Kitchen')"),
            ("wait_for", ".device-summary button:has-text('Open Live via bridge')"),
        ],
        root=".device-summary",
        expect=".device-summary",
    ),
    Scenario(
        "bridge-22-devices-off",
        "#/devices",
        search="?demo=bridgelive-off",
        seed=NAMED_SEED,
        steps=[("wait_for", ".device-bridge:has-text('reach it')", 15000)],
        expect=".device-bridge",
    ),
    Scenario(
        "bridge-23-sheet",
        "#/devices",
        search="?demo=bridgelive-lan",
        seed=NAMED_SEED,
        steps=[
            ("wait_for", ".device-bridge:has-text('connected')", 15000),
            ("click", ".device-bridge"),
            ("wait_for", ".bridge-sheet .k-btn"),
        ],
        root=".bridge-sheet",
        expect=".bridge-sheet .k-sheet-row",
    ),
    Scenario(
        "bridge-24-fixture",
        "#/devices",
        search="?demo=bridgelive",
        seed=NAMED_SEED,
        steps=[
            ("wait_for", ".device-bridge-list .device-dot[data-state='reachable']", 15000),
            ("click", ".device-mesh-members .device-row:has-text('Kitchen')"),
            ("wait_for", ".device-summary .k-btn"),
        ],
        root=".device-summary",
        expect=".device-summary .k-btn",
    ),
    Scenario(
        "bridge-25-pair",
        "#/devices",
        search="?demo=device",
        steps=[
            (
                "click",
                "[aria-label='Connect a fixture']:visible, button:has-text('Connect a fixture'):visible",
            ),
            ("click", ".connect-footer:has-text('Add a Splanc bridge')"),
            ("wait_for", ".bridge-pair"),
        ],
        root=".bridge-pair",
        expect=".bridge-pair .k-btn",
    ),
    # A lamp the bridge won't use until the user says that it was reset.
    Scenario(
        "bridge-28-reset",
        "#/devices",
        search="?demo=bridgelive-reset",
        seed=NAMED_SEED,
        steps=[
            ("wait_for", ".device-row:has-text('Was it reset?')", 15000),
            ("click", ".device-row:has-text('Was it reset?')"),
            ("wait_for", ".device-summary .k-card .k-btn"),
        ],
        root=".device-summary",
        expect=".device-summary .k-card .k-btn",
    ),
    # Show mode with the bridge's fixtures beside the connected one, and the sheet that
    # picks which of them play.
    Scenario(
        "bridge-26-show",
        "#/show",
        search="?demo=device,bridgelive",
        seed=NAMED_SEED,
        steps=[("wait_for", "[aria-label='Fixtures']", 15000)],
        expect="[aria-label='Fixtures']",
    ),
    Scenario(
        "bridge-27-show-fixtures",
        "#/show",
        search="?demo=device,bridgelive",
        seed=NAMED_SEED,
        steps=[
            ("wait_for", "[aria-label='Fixtures']", 15000),
            ("click", "[aria-label='Fixtures']"),
            ("wait_for", ".show-fixtures-sheet .show-lamp:has-text('Kitchen')", 15000),
        ],
        root=".show-fixtures-sheet",
        expect=".show-fixtures-sheet .show-lamp",
    ),
]
