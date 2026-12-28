"""Layout-guard scenarios: Show mode (#/show).

On the app's `?demo=device` seam (a connected "Living Room" lamp with an effect library;
`device,loops` adds keypoints):
the two deck cards side by side, the crossfader and the effect list. A deck's adjustments
and keypoints open in a pane that scrolls: below its card, or across the full width on a phone.
"""

from __future__ import annotations

from layout_guard import Scenario

DEMO = "?demo=device"
# A lamp whose firmware has keypoints (the loops demo adds the feature) and that says what
# was cued on it (the mesh demo's does): the strip shows.
KEYPOINTS = "?demo=device,loops,meshall"
# A lamp in a mesh with two others, all controlled from here.
MESH = "?demo=device,meshall"

SCENARIOS = [
    Scenario(
        "showmode-decks",
        "#/show",
        search=DEMO,
        steps=[("wait_for", ".show-deck[data-deck='1']", 15000)],
        expect=".show-decks",
    ),
    # Keypoints on the lamp: the deck's keypoint strip (Keypoints, jump, Save) in its pane.
    Scenario(
        "showmode-decks-keypoints",
        "#/show",
        search=KEYPOINTS,
        seed={"splanc.show-adjust.0": "true"},
        steps=[
            ("wait_for", ".show-row:nth-child(2)", 20000),
            ("click", ".show-row:nth-child(2) .show-cue-a"),
            ("wait_for", "#show-adjust-0 .kp-head", 15000),
        ],
        expect="#show-adjust-0 .kp-head",
    ),
    # An effect moved to a folder from the list: the folder tabs, with that folder open.
    Scenario(
        "showmode-folder",
        "#/show",
        search=DEMO,
        steps=[
            ("wait_for", ".show-row", 15000),
            ("click", ".show-move-btn"),
            ("fill", ".folder-new input", "Friday set"),
            ("click", ".folder-new button"),
            ("click", ".show-folders .k-chip:has-text('Friday set')"),
        ],
        expect=".show-folders .k-chip--on:has-text('Friday set')",
    ),
    # Every mesh fixture in the show, with both decks previewed on each.
    Scenario(
        "showmode-mesh",
        "#/show",
        search=MESH,
        steps=[
            ("wait_for", ".show-fixture:nth-child(3)[aria-pressed='true']", 20000),
            ("click", ".show-row:nth-child(2) .show-cue-a"),
            ("click", ".show-row:nth-child(3) .show-cue-b"),
            ("wait_for", ".show-deck[data-deck='1'] .show-preview:nth-child(3) canvas", 20000),
        ],
        expect=".show-fixture:nth-child(3) canvas",
    ),
    # Nothing connected: an example fixture stands in, and the decks play on it.
    Scenario(
        "showmode-offline",
        "#/show",
        steps=[
            ("wait_for", ".show-row:nth-child(2)", 20000),
            ("click", ".show-row:nth-child(2) .show-cue-a"),
            ("wait_for", ".show-deck[data-deck='0'] .show-preview canvas", 20000),
        ],
        expect=".show-fixture canvas",
    ),
    # Both decks loaded, with the sliders and colours open (one deck's at a time on a phone)
    # and the effect list still in view below them.
    Scenario(
        "showmode-adjust",
        "#/show",
        seed={"splanc.show-adjust.0": "true", "splanc.show-adjust.1": "true"},
        steps=[
            ("wait_for", ".show-row:nth-child(2)", 20000),
            ("click", ".show-row:nth-child(2) .show-cue-a"),
            ("click", ".show-row:nth-child(3) .show-cue-b"),
            ("wait_for", "#show-adjust-0 .upanel-range", 20000),
        ],
        expect=".show-list",
    ),
]
