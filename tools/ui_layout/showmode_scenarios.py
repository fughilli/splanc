"""Layout-guard scenarios: Show mode (#/show).

On the app's `?demo=device` seam (a connected "Living Room" lamp with an effect library;
`device,loops` adds keypoints):
the two deck cards, the crossfader and the effect list. On a phone the decks used to sit
side by side at half width, too narrow for a deck's controls: "Cue selected" and the
keypoint strip's Save ran past the card's edge (the guard's "spill" check).
"""

from __future__ import annotations

from layout_guard import Scenario

DEMO = "?demo=device"
# A lamp whose firmware has keypoints (the loops demo adds the feature): the strip shows.
KEYPOINTS = "?demo=device,loops"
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
    # Keypoints on the lamp: each deck's keypoint strip (Keypoints, jump, Save) under its
    # controls.
    Scenario(
        "showmode-decks-keypoints",
        "#/show",
        search=KEYPOINTS,
        steps=[("wait_for", ".show-deck[data-deck='1'] .kp-head", 15000)],
        expect=".show-deck[data-deck='0'] .kp-head",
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
        expect=".show-offline",
    ),
    # Both decks loaded, with the sliders and colours of each open.
    Scenario(
        "showmode-adjust",
        "#/show",
        seed={"splanc.show-adjust.0": "true", "splanc.show-adjust.1": "true"},
        steps=[
            ("wait_for", ".show-row:nth-child(2)", 20000),
            ("click", ".show-row:nth-child(2) .show-cue-a"),
            ("click", ".show-row:nth-child(3) .show-cue-b"),
            ("wait_for", ".show-deck[data-deck='1'] .upanel-range", 20000),
        ],
        expect=".show-deck[data-deck='0'] .upanel-range",
    ),
]
