"""Layout-guard scenarios: Show mode's deck previews (#906).

`?demo=device,showdecks` (demo/showDecksDemo.ts): a simulated player with both
decks loaded (A Rainbow sweep, B Breathing pulse), so show mode draws its live
deck previews and the incoming-deck setup without hardware.
"""

from __future__ import annotations

from layout_guard import Scenario

DECKS = "?demo=device,showdecks,fxstub"

SCENARIOS = [
    Scenario(
        "show-1-decks",
        "#/show",
        search=DECKS,
        steps=[("wait_for", ".show-previews .show-preview", 15000), ("wait", 1200)],
        settle_ms=800,
        expect=".show-previews",
    ),
]
