"""Layout-guard scenarios: Show mode (#/show).

On the app's `?demo=device` seam (a connected "Living Room" lamp with an effect library;
`device,loops` adds keypoints):
the two deck cards side by side, the crossfader and the effect list. A deck's adjustments
and keypoints open in a pane that scrolls, below its card.
"""

from __future__ import annotations

from layout_guard import Scenario

DEMO = "?demo=device"
# A lamp whose firmware has keypoints (the loops demo adds the feature) and that says what
# was cued on it (the mesh demo's does): the strip shows.
KEYPOINTS = "?demo=device,loops,meshall"
# A lamp in a mesh with two others, all controlled from here.
MESH = "?demo=device,meshall"
# The crossfader starts on Deck A, so cueing there asks first.
CUE_ANYWAY = ".k-confirm button:has-text('Cue to A')"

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
        seed={"splanc.show-adjust": "true"},
        steps=[
            ("wait_for", ".show-row:nth-child(2)", 20000),
            ("click", ".show-row:nth-child(2) .show-cue-a"),
            ("click", CUE_ANYWAY),
            # Both decks: on a phone each strip has half the width.
            ("click", ".show-row:nth-child(3) .show-cue-b"),
            ("wait_for", "#show-adjust-1 .kp-head", 15000),
            # It may be below the fold of its pane.
            ("hover", "#show-adjust-1 .kp-head .k-btn"),
        ],
        expect="#show-adjust-1 .kp-head .k-btn",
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
            ("click", CUE_ANYWAY),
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
            ("click", CUE_ANYWAY),
            ("wait_for", ".show-deck[data-deck='0'] .show-preview canvas", 20000),
        ],
        expect=".show-fixture canvas",
    ),
    # Both decks loaded, with the sliders and colours open side by side,
    # and the effect list still in view below them.
    Scenario(
        "showmode-adjust",
        "#/show",
        seed={"splanc.show-adjust": "true"},
        steps=[
            ("wait_for", ".show-row:nth-child(2)", 20000),
            ("click", ".show-row:nth-child(2) .show-cue-a"),
            ("click", CUE_ANYWAY),
            ("click", ".show-row:nth-child(3) .show-cue-b"),
            ("wait_for", "#show-adjust-0 .upanel-range", 20000),
        ],
        expect=".show-list",
    ),
    # The question itself.
    Scenario(
        "showmode-live-cue",
        "#/show",
        steps=[
            ("wait_for", ".show-row:nth-child(2)", 20000),
            ("click", ".show-row:nth-child(2) .show-cue-a"),
        ],
        expect=".k-confirm",
    ),
    # Effects as tiles in the little room Adjust leaves them, the highlighted one with its cue buttons.
    Scenario(
        "showmode-tiles",
        "#/show",
        seed={"splanc.library-view.show": "tiles", "splanc.show-adjust": "true"},
        steps=[
            ("wait_for", ".show-tile:nth-child(3)", 20000),
            ("click", ".show-tile:nth-child(3)"),
            ("click", ".show-tile:nth-child(3) .show-cue-b"),
            ("wait_for", ".show-deck[data-deck='1'] .show-preview canvas", 20000),
        ],
        expect=".show-tile.show-row--focus .show-cue-a",
    ),
    # Outside Show mode, with the lights still faded to its black: why they are dark.
    Scenario(
        "showmode-left-dark",
        "#/devices",
        search=DEMO,
        seed={
            "splanc.show-dark": '{"dev-wss-living-room-local-8443-ws":{"deck":1,"members":"all"}}',
        },
        steps=[("wait_for", ".show-dark-notice:not([hidden])", 15000)],
        expect=".show-dark-notice button",
        root=".show-dark-notice",
    ),
]
