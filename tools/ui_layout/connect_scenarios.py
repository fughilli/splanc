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
