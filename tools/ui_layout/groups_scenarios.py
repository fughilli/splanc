"""Layout-guard scenarios: the LED groups editor (docs/design/led-groups.md §7).

`?demo=groups` gives the "Resting Deer" sample map nested LED groups (height bands,
topology edges with a third-level tip, an overlapping accent) and opens its Groups
panel; `?demo=device,groups-device` adds a connected fixture that stores groups and
holds the same map with different ones. The six states of the spec's screenshot
matrix: the tree, one group focused, a lasso in progress, the name sheet with a
name error, the delete confirmation and the device-mismatch banner.
"""

from __future__ import annotations

from layout_guard import Scenario

DEMO = "?demo=groups"
TREE = [("wait_for", '.grp-row[data-path="edges.edge1.tip"]', 20000), ("wait", 600)]
NEW_GROUP = TREE + [
    ("click", '.grp-footer button:has-text("New group")'),
    ("wait_for", ".gsel-bar"),
    ("wait", 500),
]
# A box over the middle of the view, released: some LEDs selected.
BOXED = NEW_GROUP + [
    ("click", '.gsel-tool[data-tool="box"]'),
    ("drag", ".detail-canvas", [(0.3, 0.3), (0.5, 0.45), (0.7, 0.6)], True),
    ("wait", 300),
]

SCENARIOS = [
    Scenario(
        "groups-01-tree",
        "#/maps",
        search=DEMO,
        steps=TREE,
        expect='.grp-row[data-path="edges.edge1.tip"]',
    ),
    Scenario(
        "groups-02-focus",
        "#/maps",
        search=DEMO,
        steps=TREE + [("click", '.grp-row[data-path="edges"] .grp-main'), ("wait", 300)],
        expect='.grp-row--focus[data-path="edges"]',
    ),
    Scenario(
        "groups-03-lasso",
        "#/maps",
        search=DEMO,
        steps=NEW_GROUP
        + [
            (
                "drag",
                ".detail-canvas",
                [(0.3, 0.3), (0.55, 0.22), (0.72, 0.4), (0.66, 0.62), (0.4, 0.66), (0.28, 0.5)],
                False,
            ),
        ],
        root=".gsel",
        expect=".gsel-bar",
    ),
    Scenario(
        "groups-04-name-error",
        "#/maps",
        search=DEMO,
        steps=BOXED
        + [
            ("click", ".gsel-next"),
            ("wait_for", ".gsheet--name"),
            ("fill", ".gsheet--name input[type=text]", "Accent"),
            ("wait", 300),
        ],
        root=".k-sheet",
        expect='.gsheet-err:has-text("already")',
    ),
    Scenario(
        "groups-05-delete",
        "#/maps",
        search=DEMO,
        steps=TREE
        + [
            ("click", '.grp-row[data-path="edges"] .grp-more'),
            ("wait_for", '.gmenu-item:has-text("Delete")'),
            ("click", '.gmenu-item:has-text("Delete")'),
            ("wait_for", ".gsheet--delete"),
        ],
        root=".k-sheet",
        expect=".gsheet--delete",
    ),
    Scenario(
        "groups-06-device-mismatch",
        "#/maps",
        search="?demo=device,groups-device",
        steps=TREE + [("wait_for", ".grp-banner:visible", 15000)],
        expect='.grp-banner:has-text("Device has different groups")',
    ),
]
