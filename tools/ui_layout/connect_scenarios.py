"""Layout-guard scenarios: the connect flow (D-72) and its way forward (D-219).

The welcome screen and Devices library, connected and offline, with fixtures
heard on the network and a known one that isn't (docs/ux/oobe-review.md,
requests for #577). Everything runs on the app's `?demo=` seams (a fake
connected "Living Room", `discovered` mDNS adverts, a `stale` known fixture),
so nothing reaches the network.
"""

from __future__ import annotations

from layout_guard import Scenario

DEVICES = [
    # The first route's chrome is applied (set on every tab view, phone or wide).
    # Before that the shell shows its default phone tab bar even at desktop width,
    # and a click resolved to that tab then waits on it after the rail takes over.
    ("wait_for", ".shell--desktop-nav", 15000),
    ("click", '.tab[data-tab=device]:visible, .desktop-rail a[href="#/devices"]:visible'),
    ("wait_for", ".screen--devices-lib"),
]
DEVICE_SUMMARY = [
    *DEVICES,
    ("click", '.device-library-card:has-text("Living Room")'),
]
DEVICE_DETAILS = [*DEVICE_SUMMARY, ("click", 'button:has-text("Open device details")')]
INACTIVE = ("click", ".device-inactive .device-collapse-head")

SCENARIOS = [
    # Fresh install, nothing connected: Connect a fixture leads.
    Scenario("connect-0-welcome", "#/onboard", steps=[("wait_for", ".onboard-cta button", 15000)]),
    # Welcome once a fixture is connected: the CTA reads "Choose an effect".
    Scenario(
        "connect-1-welcome-connected",
        "#/onboard",
        search="?demo=device",
        steps=[("wait_for", ".onboard-cta button", 15000)],
        expect=".onboard-cta .k-btn",
    ),
    # The library: a connected fixture, a known one at a new
    # address, and two new ones on the network.
    Scenario(
        "connect-2-drawer",
        "#/maps",
        search="?demo=device,discovered",
        steps=DEVICES,
        root=".screen--devices-lib",
        expect=".device-library-card",
    ),
    # ...plus a known fixture that isn't on this network: what to do about it.
    Scenario(
        "connect-3-drawer-stale",
        "#/devices",
        search="?demo=device,discovered,stale",
        steps=[INACTIVE],
        root=".screen--devices-lib",
        expect=".device-stale",
    ),
    # Nothing connected: the library shows discovered and saved fixtures.
    Scenario(
        "connect-4-drawer-offline",
        "#/devices",
        search="?demo=discovered,stale",
        steps=[INACTIVE],
        root=".screen--devices-lib",
        expect=".device-stale",
    ),
    # The picker itself.
    Scenario(
        "connect-5-picker",
        "#/onboard",
        steps=[
            ("wait_for", ".connect-primary", 15000),
            ("click", ".connect-primary"),
            ("wait", 600),
        ],
        root=".k-sheet",
        expect=".connect-modes",
    ),
]

# How full the lamp's storage is (D-731, feature "storage"): one plain fact line in Device
# information, and a note only when saving is about to stop working.
STORAGE_FACT = '.device-detail details:has-text("Storage")'
STORAGE_NOTE = '.device-detail .mesh-listen-note:has-text("Storage")'
SCENARIOS += [
    Scenario(
        "connect-40-storage-ok",
        "#/maps",
        search="?demo=device,storage-ok",
        steps=[
            *DEVICE_DETAILS,
            ("click", '.device-detail summary:has-text("Device information")'),
            ("wait_for", STORAGE_FACT, 15000),
        ],
        root=".device-detail",
        expect=STORAGE_FACT,
    ),
    Scenario(
        "connect-41-storage-low",
        "#/maps",
        search="?demo=device,storage-low",
        steps=[*DEVICE_DETAILS, ("wait_for", STORAGE_NOTE, 15000)],
        root=".device-detail",
        expect=STORAGE_NOTE,
    ),
    Scenario(
        "connect-42-storage-full",
        "#/maps",
        search="?demo=device,storage-full",
        steps=[*DEVICE_DETAILS, ("wait_for", STORAGE_NOTE, 15000)],
        root=".device-detail",
        expect=STORAGE_NOTE,
    ),
]

# A lamp that couldn't start with its saved settings (`safestart`, Welcome.safe_start): the
# device list and its page say so, with the way to the setting.
SAFE_START = ".safe-start-card"
SCENARIOS += [
    Scenario(
        "connect-50-safe-start-list",
        "#/devices",
        search="?demo=device,safestart",
        steps=[("wait_for", SAFE_START, 15000)],
        expect=SAFE_START,
    ),
    Scenario(
        "connect-51-safe-start-lamp",
        "#/maps",
        search="?demo=device,safestart",
        steps=[*DEVICE_DETAILS, ("wait_for", ".device-detail " + SAFE_START, 15000)],
        root=".device-detail",
        expect=".device-detail " + SAFE_START,
    ),
]

# A P4 lamp that left its tracker off (`trackeroff`, feature "tracker_off"): the same two places.
TRACKER_OFF = ".tracker-off-card"
SCENARIOS += [
    Scenario(
        "connect-52-tracker-off-list",
        "#/devices",
        search="?demo=device,trackeroff",
        steps=[("wait_for", TRACKER_OFF, 15000)],
        expect=TRACKER_OFF,
    ),
    Scenario(
        "connect-53-tracker-off-lamp",
        "#/maps",
        search="?demo=device,trackeroff",
        steps=[*DEVICE_DETAILS, ("wait_for", ".device-detail " + TRACKER_OFF, 15000)],
        root=".device-detail",
        expect=".device-detail " + TRACKER_OFF,
    ),
]

# A P4 lamp of 1024 + 1024 LEDs and firmware that can't start with Ethernet on as well
# (net/oldFirmware.ts): switching it on leads to the update; a lamp that has both already says
# so before it restarts; and going back to such firmware turns Ethernet off first,
# or over USB deletes the lamp's settings.
RISK = ".restart-risk-card"
SCENARIOS += [
    Scenario(
        "connect-54-old-p4-update-first",
        "#/settings/hardware",
        search="?demo=device,oldp4",
        steps=[
            ("check", '.hw-row:has-text("The wired port") input[type=checkbox]'),
            ("click", 'button:has-text("Apply"):not([disabled])'),
            ("wait_for", '.k-sheet button:has-text("Update")', 15000),
        ],
        root=".k-sheet",
        expect='.k-sheet button:has-text("Not now")',
    ),
    Scenario(
        "connect-55-old-p4-before-restart",
        "#/devices",
        search="?demo=device,oldp4-risk",
        steps=[("wait_for", RISK + ' button:has-text("Update")', 15000)],
        expect=RISK,
    ),
    Scenario(
        "connect-56-p4-going-back",
        "#/maps",
        search="?demo=device,newp4",
        steps=[
            *DEVICE_DETAILS,
            ("click", '.device-detail button:has-text("Firmware")'),
            ("click", '.k-sheet button:has-text("over Wi-Fi")'),
            ("wait_for", 'button:has-text("Turn Ethernet off and install")', 15000),
        ],
        root=".k-sheet",
        expect='button:has-text("Turn Ethernet off and install")',
    ),
    Scenario(
        "connect-57-p4-going-back-usb",
        "#/maps",
        search="?demo=device,newp4",
        steps=[
            *DEVICE_DETAILS,
            ("click", '.device-detail button:has-text("Firmware")'),
            ("click", '.k-sheet button:has-text("(USB)"):has-text("Connect a board")'),
            ("wait_for", 'button:has-text("Delete them and install 1.19.5")', 15000),
        ],
        root=".k-sheet",
        expect='button:has-text("Delete them and install 1.19.5")',
    ),
    Scenario(
        "connect-58-p4-going-back-usb-newer",
        "#/maps",
        search="?demo=device,newp4-both",
        steps=[
            *DEVICE_DETAILS,
            ("click", '.device-detail button:has-text("Firmware")'),
            ("select", '.k-sheet select:has(option:has-text("1.19.5"))', "1.19.5"),
            ("click", '.k-sheet button:has-text("(USB)"):has-text("Connect a board")'),
            ("wait_for", 'button:has-text("Delete them and install 1.19.5")', 15000),
        ],
        root=".k-sheet",
        expect='button:has-text("Install 1.19.6 instead")',
    ),
]
