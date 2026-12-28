"""Layout-guard scenarios: the "Create a mesh" flow (mesh M7 app UI).

No demo mode: the app boots with four saved fixtures seeded into localStorage (the
known-devices store) and no network (the guard blocks everything off-origin). The steps
that need no fixture are driven for real (intro, pick, name); "Create mesh" then really
runs: the app makes its WebCrypto admin key, tries each fixture over wss, and lands on the
"some fixtures didn't join" step with its retry, which is what a phone off the fixtures'
network sees. The joined states and the device sheet's Mesh section need a live mesh
fixture: they are unit-tested (web/tests/meshAdmin.test.ts) and checked on real lamps.

The mesh map (#/mesh/topology) runs on the app's `?demo=device,meshtopo` seam: a connected
"Living Room" gateway with four others (two placed in the room, one unplaced two hops out,
one on older firmware), its node sheet opened from the fixture list, and the "Hops" link
colouring.
"""

from __future__ import annotations

import json

from connect_scenarios import DEVICE_DETAILS
from layout_guard import Scenario

LAMPS = [
    ("wss://living-room.local:8443/ws", "Living Room"),
    ("wss://desk-lamp.local:8443/ws", "Desk Lamp"),
    ("wss://hall-lamp.local:8443/ws", "Hall Lamp"),
    ("wss://bedroom-lamp.local:8443/ws", "Bedroom Lamp"),
]


def _dev(url: str, label: str) -> dict:
    return {
        "id": "dev-" + "".join(c if c.isalnum() else "-" for c in url).replace("--", "-"),
        "wssUrl": url,
        "label": label,
        "bleMac": "",
        "named": True,
        "lastSeen": "2026-11-21T20:00:00Z",
    }


SEED = {"ledmapper.devices": json.dumps([_dev(u, n) for u, n in LAMPS])}


def title(text: str) -> str:
    return f'.cf-title:has-text("{text}")'


def btn(text: str) -> str:
    return f'button:has-text("{text}")'


TO_PICKED = [("click", btn("Get started")), ("wait_for", title("Which fixtures?"))] + [
    ("check", f".mf-pick-row:has-text('{n}') input") for _, n in LAMPS
]
TO_NAME = TO_PICKED + [("click", btn("Continue")), ("wait_for", title("Name your mesh"))]
TO_UNREACHABLE = TO_NAME + [
    ("click", btn("Create mesh")),
    ("wait_for", title("Some fixtures didn't join"), 90000),
]

SCENARIOS = [
    Scenario("mesh-01-intro", "#/mesh/new", seed=SEED, expect=btn("Get started")),
    Scenario(
        "mesh-02-pick", "#/mesh/new", seed=SEED, steps=TO_PICKED, expect=title("Which fixtures?")
    ),
    Scenario(
        "mesh-03-name", "#/mesh/new", seed=SEED, steps=TO_NAME, expect=title("Name your mesh")
    ),
    Scenario(
        "mesh-04-unreachable",
        "#/mesh/new",
        seed=SEED,
        steps=TO_UNREACHABLE,
        expect=btn("Try the failed ones again"),
    ),
]

# The mesh map (#/mesh/topology) on the demo mesh.
TOPO = [("wait_for", ".mtopo-member", 15000), ("wait", 400)]
SCENARIOS += [
    Scenario(
        "mesh-10-topology",
        "#/mesh/topology",
        search="?demo=device,meshtopo",
        steps=TOPO,
        expect=".mesh-topo-view",
    ),
    Scenario(
        "mesh-11-topology-hops",
        "#/mesh/topology",
        search="?demo=device,meshtopo",
        steps=TOPO + [("click", '.mtopo-seg button[data-colouring="hops"]'), ("wait", 300)],
        expect='.mtopo-seg button.on[data-colouring="hops"]',
    ),
    Scenario(
        "mesh-12-topology-node",
        "#/mesh/topology",
        search="?demo=device,meshtopo",
        steps=TOPO + [("click", '.mtopo-member[data-node="21191"]'), ("wait", 500)],
        root=".k-sheet",
        expect=".mtopo-sheet",
    ),
    # The device sheet's Mesh section with its way into the map.
    Scenario(
        "mesh-13-section-map-entry",
        "#/maps",
        search="?demo=device,meshtopo",
        steps=[
            *DEVICE_DETAILS,
            ("wait_for", 'button:has-text("Show the mesh map")', 15000),
        ],
        root=".device-detail",
        expect='button:has-text("Show the mesh map")',
    ),
]

# A lamp that can't be the mesh's gateway (an ESP32-P4 on 1.19 firmware, `meshp4`): the
# Mesh section says why "Control the whole mesh" isn't offered, and which lamps can.
NO_GW = 'span:has-text("Not from this lamp")'
SCENARIOS += [
    Scenario(
        "mesh-30-p4-no-gateway",
        "#/maps",
        search="?demo=device,meshall,meshp4",
        steps=[*DEVICE_DETAILS, ("wait_for", NO_GW, 15000), ("hover", NO_GW), ("wait", 300)],
        root=".device-detail",
        expect=NO_GW,
    ),
]

# "Create a mesh" on the simulated fixtures (`meshsim`) where Porch Arch has too many LEDs
# to join with room to spare (`meshjoinlow`): the flow stops on it with what may happen and
# "Join anyway" (MeshProvision.force).
SIM_LAMPS = ["Kitchen", "Porch Arch", "Stair Rail"]
ANYWAY = btn("Join anyway")
SCENARIOS += [
    Scenario(
        "mesh-36-join-anyway",
        "#/mesh/new",
        search="?demo=device,meshsim,meshjoinlow",
        steps=[
            ("wait", 1500),
            ("click", btn("Get started")),
            ("wait_for", title("Which fixtures?")),
            *[("check", f".mf-pick-row:has-text('{n}') input") for n in SIM_LAMPS],
            ("click", btn("Continue")),
            ("wait_for", title("Name your mesh")),
            ("click", btn("Create mesh")),
            ("wait_for", ANYWAY, 60000),
            ("wait", 300),
        ],
        expect=".mf-anyway-note",
    ),
]

# A lamp with too many LEDs to join a mesh by itself (`meshleds`, MeshState.listen): the
# Mesh section and Device information say so and what to do.
TOO_MANY = '.mesh-section .mesh-listen-note:has-text("Too many LEDs")'
LOW_MEMORY = '.mesh-section .mesh-listen-note:has-text("Low on memory")'
SCENARIOS += [
    Scenario(
        "mesh-32-too-many-leds",
        "#/maps",
        search="?demo=device,meshleds",
        steps=[*DEVICE_DETAILS, ("wait_for", TOO_MANY, 15000), ("hover", TOO_MANY), ("wait", 300)],
        root=".device-detail",
        expect=TOO_MANY,
    ),
    Scenario(
        "mesh-33-too-many-leds-details",
        "#/maps",
        search="?demo=device,meshleds",
        steps=[
            *DEVICE_DETAILS,
            ("wait_for", TOO_MANY, 15000),
            ("hover", ".sheet-details .mesh-listen-note"),
            ("wait", 300),
        ],
        root=".device-detail",
        expect=".sheet-details .mesh-listen-note",
    ),
    Scenario(
        "mesh-34-member-low-memory",
        "#/maps",
        search="?demo=device,meshlow",
        steps=[
            *DEVICE_DETAILS,
            ("wait_for", LOW_MEMORY, 15000),
            ("hover", LOW_MEMORY),
            ("wait", 300),
        ],
        root=".device-detail",
        expect=LOW_MEMORY,
    ),
    Scenario(
        "mesh-35-member-low-memory-details",
        "#/maps",
        search="?demo=device,meshlow",
        steps=[
            *DEVICE_DETAILS,
            ("wait_for", LOW_MEMORY, 15000),
            ("hover", ".sheet-details .mesh-listen-note"),
            ("wait", 300),
        ],
        root=".device-detail",
        expect=".sheet-details .mesh-listen-note",
    ),
]

# The device panel scrolled to its foot. On desktop only the panel's body scrolls: the
# head with Close stays clear of the rows (it overlapped "Control the whole mesh" and the
# fixture rows once scrolled). The root is the whole panel or bottom sheet, head included:
# on phone too only the sheet's body scrolls (tokens.css), so Close stays clear there.
LAST_IN_PANEL = ":is(.desktop-detail-panel, .k-sheet) button >> nth=-1"
SCENARIOS += [
    Scenario(
        "mesh-31-device-panel-scrolled",
        "#/maps",
        search="?demo=device,meshall,meshp4",
        steps=[
            *DEVICE_DETAILS,
            ("wait_for", NO_GW, 15000),
            ("hover", LAST_IN_PANEL),
            ("wait", 300),
        ],
        root=".desktop-detail-panel, .k-sheet",
        expect=NO_GW,
    ),
]

# "Add bridge to mesh" (desk D-629): `?demo=device,meshjoinbridge` is the admin demo mesh
# (Living Room, Kitchen, Porch Arch) plus a paired Splanc bridge in no mesh; the flow runs
# end to end on the simulated bridge and gateway. `-noradio`: the bridge's software has no
# mesh radio; `-deaf`: no fixture ever hears its join (the 45 s timeout).
TO_SECTION = [
    *DEVICE_DETAILS,
    ("wait_for", btn("Add bridge to mesh"), 15000),
]
TO_BRIDGE_CHECK = TO_SECTION + [
    ("click", btn("Add bridge to mesh")),
    ("wait_for", title("Add bridge to"), 15000),
]
SCENARIOS += [
    Scenario(
        "mesh-20-bridge-entry",
        "#/maps",
        search="?demo=device,meshjoinbridge",
        # Scrolled to the button (the hover brings it into view).
        steps=TO_SECTION + [("hover", btn("Add bridge to mesh")), ("wait", 300)],
        root=".device-detail",
        expect=btn("Add bridge to mesh"),
    ),
    Scenario(
        "mesh-21-bridge-check",
        "#/maps",
        search="?demo=device,meshjoinbridge",
        steps=TO_BRIDGE_CHECK
        + [("wait_for", 'button:has-text("Add bridge"):not([disabled])', 15000)],
        expect=".cf-facts",
    ),
    Scenario(
        "mesh-22-bridge-done",
        "#/maps",
        search="?demo=device,meshjoinbridge",
        steps=TO_BRIDGE_CHECK
        + [
            ("wait_for", 'button:has-text("Add bridge"):not([disabled])', 15000),
            ("click", 'button:has-text("Add bridge"):not([disabled])'),
            ("wait_for", title("Your bridge is in"), 30000),
        ],
        expect=btn("Show the mesh map"),
    ),
    Scenario(
        "mesh-23-bridge-noradio",
        "#/maps",
        search="?demo=device,meshjoinbridge-noradio",
        steps=TO_BRIDGE_CHECK[:-1] + [("wait_for", title("Update your bridge first"), 15000)],
        expect=btn("Try again"),
    ),
    Scenario(
        "mesh-24-bridge-unheard",
        "#/maps",
        search="?demo=device,meshjoinbridge-deaf",
        steps=TO_BRIDGE_CHECK
        + [
            ("wait_for", 'button:has-text("Add bridge"):not([disabled])', 15000),
            ("click", 'button:has-text("Add bridge"):not([disabled])'),
            ("wait_for", title("The bridge didn't join"), 90000),
        ],
        expect=".mf-step--err",
    ),
]

# Nearby fixtures (docs/design/mesh-discovery-invite.md, `meshnearby`): the owner's Mesh
# section lists the fixtures in no mesh the mesh hears, one row and one Join button each
# (one heard over Bluetooth, one that must be power-cycled first), and other meshes in range.
SCENARIOS += [
    Scenario(
        "mesh-40-nearby",
        "#/maps",
        search="?demo=device,meshnearby",
        steps=[
            *DEVICE_DETAILS,
            ("wait_for", '.mesh-nearby button:has-text("Join")', 20000),
            # Scroll the sheet to the list (hover scrolls it into view).
            ("hover", ".mesh-nearby .mesh-nearby-row >> nth=1"),
            ("wait", 400),
        ],
        root=".device-detail",
        expect=".mesh-nearby",
    ),
]

# Joining one of them: the row says how the invite goes (asking, joined, or "didn't join yet"
# with Try again). In the demo the one with the weak signal misses the first invite.
_INVITED = [
    *DEVICE_DETAILS,
    ("wait_for", '.mesh-nearby button:has-text("Join")', 20000),
    ("click", '.mesh-nearby-row:has-text("Weak signal") button:has-text("Join")'),
    ("wait_for", '.mesh-nearby-row button:has-text("Joining")', 10000),
    ("click", '.mesh-nearby-row:has-text("Strong signal") button:has-text("Join")'),
]
SCENARIOS += [
    Scenario(
        "mesh-41-nearby-joining",
        "#/maps",
        search="?demo=device,meshnearby",
        steps=[*_INVITED, ("hover", ".mesh-nearby .mesh-nearby-row >> nth=1"), ("wait", 300)],
        root=".device-detail",
        expect='.mesh-nearby-row button:has-text("Joining")',
    ),
    Scenario(
        "mesh-42-nearby-outcomes",
        "#/maps",
        search="?demo=device,meshnearby",
        steps=[
            *_INVITED,
            ("wait_for", '.mesh-nearby-row button:has-text("Try again")', 20000),
            ("wait_for", '.mesh-nearby-row:has-text("Joined.")', 20000),
            ("hover", ".mesh-nearby .mesh-nearby-row >> nth=1"),
            ("wait", 300),
        ],
        root=".device-detail",
        expect='.mesh-nearby-row:has-text("Joined.")',
    ),
    # A lamp the mesh has not heard lately enough to invite waits; one whose invite came too late
    # is checked again (and then asked once more by itself).
    Scenario(
        "mesh-43-nearby-checking",
        "#/maps",
        search="?demo=device,meshnearby,meshrecheck",
        steps=[
            *DEVICE_DETAILS,
            ("wait_for", '.mesh-nearby button:has-text("Join")', 20000),
            ("click", '.mesh-nearby-row:has-text("Strong signal") button:has-text("Join")'),
            ("wait_for", '.mesh-nearby-row button:has-text("Checking")', 10000),
            ("hover", ".mesh-nearby .mesh-nearby-row >> nth=1"),
            ("wait", 300),
        ],
        root=".device-detail",
        expect='.mesh-nearby-row:has-text("Checking the lamp again")',
    ),
]
