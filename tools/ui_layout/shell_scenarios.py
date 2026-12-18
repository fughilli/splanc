"""Layout-guard scenarios: the app shell's navigation rail, open and collapsed.

The rail shows wherever the shell has room for a sidebar (desktop, tablets, a
phone held sideways: run with --size 844x390); on a phone held upright it is the
bottom tab bar instead, and these scenarios check that screen. A swipe opens
and closes the rail (web/src/ui/app/railSwipe.ts); these seed the remembered
state directly.
"""

from __future__ import annotations

from layout_guard import Scenario

RAIL_KEY = "splanc.desktop-nav.collapsed"
LIST = ("wait_for", ".map-row", 15000)

SCENARIOS = [
    Scenario(
        "shell-rail-open",
        "#/effects",
        seed={RAIL_KEY: "false"},
        steps=[LIST],
        settle_ms=600,
        expect=".maps-list",
    ),
    Scenario(
        "shell-rail-collapsed",
        "#/effects",
        seed={RAIL_KEY: "true"},
        steps=[LIST],
        settle_ms=600,
        expect=".maps-list",
    ),
]
