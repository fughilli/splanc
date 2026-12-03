"""Snapshot navigation and the scenarios behind each screen family."""

import json
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

import connect_scenarios
import credits_scenarios
import editor_scenarios
import mesh_scenarios
import newfixture_scenarios
import oobe_scenarios
from first_run import SECTIONS as FIRST_RUN
from first_run import Shot, existing
from layout_guard import Scenario

Section = tuple[str, str, list[Shot]]


@dataclass(frozen=True)
class Page:
    slug: str
    title: str
    description: str
    sections: tuple[Section, ...]

    @property
    def filename(self):
        return f"{self.slug}.html"

    @property
    def shots(self):
        return [shot for _, _, shots in self.sections for shot in shots]


def page(slug, title, description, *sections):
    return Page(slug, title, description, sections)


def section(slug, title, *shots):
    return slug, title, list(shots)


def reuse(module, key, title, caption, kind="", **changes):
    scenario = next(scenario for scenario in module.SCENARIOS if scenario.id == key)
    return existing(scenario, title, caption, kind, **changes)


def capture(key, title, caption, route, expect, *, demo="", steps=(), kind="", **options):
    return Shot(
        Scenario(
            key,
            f"#{route}",
            search=f"?demo={demo}" if demo else "",
            steps=list(steps),
            expect=expect,
            settle_ms=350,
            **options,
        ),
        title,
        caption,
        kind,
    )


def click(selector):
    return ("click", selector)


def button(label):
    return f'button:has-text("{label}")'


def fill(selector, value):
    return ("fill", selector, value)


welcome, connect, wifi, direct, address, bridge_setup, flash = FIRST_RUN
devices = tuple(connect_scenarios.DEVICES)
maps_demo = "devmap-unsaved"
mesh_demo = "device,meshtopo"
editor_route = "/effects/edit/builtin-rainbow-sweep"
map_open = (click(".library-card.map-row"), click(button("Open map details")))
device_summary = tuple(connect_scenarios.DEVICE_SUMMARY)
device_detail = tuple(connect_scenarios.DEVICE_DETAILS)
mesh_create_demo = (
    *device_detail,
    click(".mesh-section button:has-text('Create a mesh')"),
    click(".cf-actions button:has-text('Get started')"),
    click(".mf-pick-row:has-text('Kitchen')"),
    click(".cf-actions button:has-text('Continue')"),
    click(".cf-actions button:has-text('Create mesh')"),
)


def editor(title):
    return click(f'.fxlayout-tablist button:has-text("{title}")')


kit_route = "/kit/coil"
kit_start = click(button("Start"))
native_midi_off = "delete Navigator.prototype.requestMIDIAccess;"
capture_camera_denied = """
navigator.mediaDevices.getUserMedia = () =>
    Promise.reject(new DOMException("Camera permission denied", "NotAllowedError"));
"""


def fixture_script(filename, setup, **options):
    source = Path(__file__).with_name(filename).read_text(encoding="utf-8")
    return f"{source}\nvoid {setup}({json.dumps(options)});"


def fixture_states(**options):
    source = Path(__file__).with_name("fixture-states.js").read_text(encoding="utf-8")
    setup = f"{source}\ninstallFixtureStates(appState, {json.dumps(options)});"

    def handle(route, request):
        url = urlsplit(request.url)
        if url.path != "/src/demo/init.ts":
            return False
        page_url = urlsplit(request.frame.url)
        if (url.scheme, url.netloc) != (page_url.scheme, page_url.netloc):
            return False

        # Reuse the demo module's binding so Vite's timestamped imports after
        # hot reload cannot create a second, disconnected appState singleton.
        response = route.fetch(max_redirects=0)
        route.fulfill(response=response, body=f"{response.text()}\n{setup}")
        return True

    return lambda: handle


def headline(title):
    return f'.screen-headline:has-text("{title}")'


def tile(title):
    return f'.pw-tile:has(.pw-tile-name:text-is("{title}"))'


debug_seed = {"ledmapper.debugSettings": "1"}
debug_tab = click(".settings-tab:text-is('Debugging')")
bridge_seed = {
    "splanc.bridge.v1": json.dumps(
        {
            "relay": "https://snapshot-bridge.test",
            "token": "snapshot-fixture",
            "clientId": "snapshot",
            "name": "Snapshot review",
        }
    )
}

next_step = click(button("Next"))
kit_touch = (kit_start, next_step)
kit_fades = (*kit_touch, click(button("Set up the lid")))
kit_test = (*kit_fades, click(button("Use these fades")))
transition_style = (click(button("Change how it turns on")),)
transition_fade = (*transition_style, click(tile("Fade")), next_step)
schedule_when = (click(button("Add a rule")),)
schedule_time = (*schedule_when, next_step)
schedule_days = (*schedule_time, next_step)
schedule_action = (*schedule_days, click(tile("Weekdays")), next_step)
schedule_detail = (*schedule_action, click(tile("Turn on")), next_step)


NEW_FIXTURE = [
    (
        "name",
        "Name the fixture",
        "The app opens setup when it finds a fixture without a stored map.",
    ),
    ("leds", "Set LED count", "Enter how many LEDs the output should drive."),
    ("order", "Choose color order", "Pick the channel order that matches the strip."),
    ("confirm", "Review setup", "Confirm the name, count and order before saving."),
    ("done", "Fixture ready", "The fixture has settings and can now play effects."),
]

GROUPS = (
    (
        "first-run",
        "First run",
        (
            page(
                "getting-started",
                "Getting started",
                "The welcome screen and the paths from a fresh install to a first effect.",
                welcome,
            ),
            page(
                "connect-a-fixture",
                "Connect a fixture",
                "Choose a connection method and recover when a fixture does not appear.",
                connect,
                wifi,
                direct,
                address,
            ),
            page(
                "bridge-setup",
                "Bridge setup",
                "Pair a Splanc bridge and verify it is online.",
                bridge_setup,
            ),
            page(
                "flash-and-configure",
                "Flash & configure",
                "Install firmware on a board, then give the new fixture its basic settings.",
                flash,
                section(
                    "name-and-configure",
                    "New fixture wizard",
                    *(
                        reuse(newfixture_scenarios, f"newfixture-{i}-{key}", title, caption)
                        for i, (key, title, caption) in enumerate(NEW_FIXTURE, 1)
                    ),
                ),
            ),
            page(
                "kit-setup",
                "Kit setup",
                "The booklet QR flow for a Coil lamp, including touch and power transitions.",
                section(
                    "qr-and-connection",
                    "QR & connection",
                    capture(
                        "kit-welcome",
                        "QR welcome",
                        "The booklet link opens the guide for this kit.",
                        kit_route,
                        ".pw-steps",
                    ),
                    capture(
                        "kit-connect",
                        "Connect the lamp",
                        "Choose Bluetooth or enter the lamp address before continuing.",
                        kit_route,
                        'h1:text-is("Connect the lamp")',
                        demo="bluetooth",
                        steps=(kit_start,),
                    ),
                    capture(
                        "kit-firmware",
                        "Firmware update needed",
                        "The connected lamp needs a firmware update before continuing.",
                        kit_route,
                        '.pw-summary-title:has-text("needs an update")',
                        demo="device",
                        steps=(kit_start,),
                        kind="Caveat",
                    ),
                    capture(
                        "kit-connected",
                        "Lamp connected",
                        "The kit checks for the power feature before continuing.",
                        kit_route,
                        '.pw-summary-title:has-text("Connected to Living Room")',
                        demo="device",
                        network=fixture_states(),
                        steps=(kit_start,),
                    ),
                    capture(
                        "kit-unknown",
                        "Unknown kit",
                        "An unrecognized QR link lands on the kit recovery screen.",
                        "/kit/unknown",
                        ".screen--pw .screen-headline",
                        kind="Error",
                    ),
                ),
                section(
                    "kit-lid-and-fades",
                    "Lid, fades & test",
                    capture(
                        "kit-touch",
                        "Touch lid",
                        "The kit explains the factory wiring and the checks for a DIY lamp.",
                        kit_route,
                        headline("Turn on the touch lid"),
                        demo="device,fxstub",
                        network=fixture_states(),
                        steps=kit_touch,
                    ),
                    capture(
                        "kit-fades",
                        "Default transitions",
                        "The wizard proposes fade-in and fade-out settings for the lamp.",
                        kit_route,
                        headline("Fade in and out"),
                        demo="device,fxstub",
                        network=fixture_states(),
                        steps=kit_fades,
                    ),
                    capture(
                        "kit-tap-wait",
                        "Waiting for a tap",
                        "The app gives testing instructions and a way to move on.",
                        kit_route,
                        ".sn-flash[data-on=false]",
                        demo="device,fxstub",
                        network=fixture_states(),
                        steps=kit_test,
                    ),
                    capture(
                        "kit-tap-ok",
                        "Touch detected",
                        "A simulated trigger toggles power and confirms the touch.",
                        kit_route,
                        ".sn-flash[data-on=true]",
                        demo="device,fxstub",
                        network=fixture_states(tap=True),
                        steps=kit_test,
                    ),
                    capture(
                        "kit-done",
                        "Lamp ready",
                        "Finish setup and continue to Effects.",
                        kit_route,
                        headline("is ready"),
                        demo="device,fxstub",
                        network=fixture_states(),
                        steps=(*kit_test, click(button("Skip the test"))),
                    ),
                ),
            ),
        ),
    ),
    (
        "effects",
        "Effects",
        (
            page(
                "effects-library",
                "Effects library",
                "Browse the library, filter presets and manage saved effects.",
                section(
                    "browse",
                    "Browse",
                    reuse(
                        oobe_scenarios,
                        "oobe-1-effects-offline",
                        "Offline library",
                        "The library and local previews are available without a connected fixture.",
                    ),
                    reuse(
                        oobe_scenarios,
                        "oobe-2-effects-connected",
                        "Connected library",
                        "With a fixture connected, effects can be sent directly from the list.",
                    ),
                    reuse(
                        oobe_scenarios,
                        "oobe-4-home",
                        "Returning to Effects",
                        "The home route restores the current fixture and its controls.",
                    ),
                    capture(
                        "effects-search-empty",
                        "No search matches",
                        "An unmatched query leaves a clear empty result.",
                        "/effects",
                        "text=/No (effects|matches)/i",
                        steps=(fill('input[type="search"]', "unmatched-effect"),),
                    ),
                ),
                section(
                    "manage",
                    "Manage saved effects",
                    capture(
                        "effects-manage",
                        "Effect actions",
                        "Open an effect card to find its rename, move and duplicate actions.",
                        "/effects",
                        'button[aria-label="Duplicate effect"]',
                        steps=(click(".library-card.fxhome-row--builtin"),),
                    ),
                ),
            ),
            page(
                "play-and-tune",
                "Play & tune",
                "Send an effect to the fixture or adjust its parameters with a local preview.",
                section(
                    "tune",
                    "Tune sheet",
                    reuse(
                        oobe_scenarios,
                        "oobe-3-tune",
                        "Tune a running effect",
                        "The sheet shows an effect preview and editable parameters.",
                    ),
                    reuse(
                        oobe_scenarios,
                        "oobe-3b-tune-offline",
                        "Tune offline",
                        "Preview and adjust even when the fixture is unavailable.",
                        "Caveat",
                        expect=".k-sheet:visible",
                    ),
                ),
            ),
        ),
    ),
    (
        "effect-editor",
        "Effect editor",
        (
            page(
                "editor-workspace",
                "Editor workspace",
                "Create or open an effect and inspect code, parameters and its live preview.",
                section(
                    "code",
                    "Code & workspace",
                    reuse(
                        editor_scenarios,
                        "editor-01-pane-controls",
                        "New effect",
                        "A new effect opens the code workspace with docked panes.",
                    ),
                    capture(
                        "editor-existing",
                        "Open an existing effect",
                        "The source and preview load for a library effect.",
                        editor_route,
                        "textarea.fxedit-code",
                        demo="effect",
                    ),
                    capture(
                        "editor-missing",
                        "Effect not found",
                        "An outdated editor link can return to the library.",
                        "/effects/edit/not-in-library",
                        button("Back to effects"),
                        kind="Error",
                    ),
                    reuse(
                        editor_scenarios,
                        "editor-04-code-error",
                        "Compiler error",
                        "A diagnostic underlines the bad source and explains the problem.",
                        "Error",
                        init_js=fixture_script(
                            "editor-diagnostics.js", "installEditorDiagnostics", warning=False
                        ),
                    ),
                    reuse(
                        editor_scenarios,
                        "editor-05-code-warning",
                        "Compiler warning",
                        "A warning appears alongside code that can still compile.",
                        "Caveat",
                        init_js=fixture_script(
                            "editor-diagnostics.js", "installEditorDiagnostics", warning=True
                        ),
                    ),
                    capture(
                        "editor-actions",
                        "Workspace menu",
                        "Open setup, documentation, formatting and pane visibility controls.",
                        editor_route,
                        ".fxedit-menu-item",
                        demo="effect",
                        steps=(click(".fxedit-menuwrap > button"),),
                    ),
                ),
                section(
                    "uniforms-and-preview",
                    "Uniforms & preview",
                    capture(
                        "editor-uniforms",
                        "Uniforms pane",
                        "See effect parameters alongside code and preview.",
                        editor_route,
                        ".uniform-panel:visible",
                        demo="effect",
                        steps=(editor("Uniforms"),),
                    ),
                ),
            ),
            page(
                "editor-device-tools",
                "Device & tools",
                "Inspect generated code and fixture status, and work with auxiliary inputs.",
                section(
                    "device-and-disassembly",
                    "Device & disassembly",
                    capture(
                        "editor-disassembly",
                        "Disassembly",
                        "Inspect instructions and compiler output for the example effect.",
                        editor_route,
                        ".fxedit-disasmbody:visible",
                        demo="effect",
                        steps=(editor("Disassembly"),),
                    ),
                    capture(
                        "editor-device",
                        "Device pane",
                        "See fixture connection and upload status from the editor.",
                        editor_route,
                        ".fxedit-devtiles:visible",
                        demo="effect",
                        steps=(editor("Device"),),
                    ),
                ),
                section(
                    "chat-midi-and-video",
                    "Chat, MIDI & video",
                    capture(
                        "editor-midi",
                        "MIDI pane",
                        "Map named controls to effect uniforms.",
                        editor_route,
                        ".midimap:visible",
                        demo="effect",
                        steps=(editor("MIDI"),),
                    ),
                    capture(
                        "editor-video",
                        "Video pane",
                        "Choose the source used as a texture in the effect.",
                        editor_route,
                        ".fxvid:visible",
                        demo="effect",
                        steps=(editor("Video"),),
                    ),
                    capture(
                        "editor-chat",
                        "AI chat",
                        "The assistant pane is part of the effect workspace.",
                        editor_route,
                        ".fxedit-chatbody:visible",
                        demo="effect",
                        steps=(editor("AI Chat"),),
                    ),
                ),
            ),
        ),
    ),
    (
        "maps",
        "Maps & capture",
        (
            page(
                "maps-library",
                "Maps library",
                "Browse maps and see which map is stored on the current fixture.",
                section(
                    "map-library",
                    "Library",
                    reuse(
                        oobe_scenarios,
                        "oobe-6-maps",
                        "Saved maps",
                        "Sample maps and locally saved maps appear in the library.",
                        expect=".maps-list",
                    ),
                ),
                section(
                    "on-the-fixture",
                    "On the fixture",
                    capture(
                        "maps-device-none",
                        "No map stored",
                        "A connected fixture with no stored map can be mapped from scratch.",
                        "/maps",
                        "text=/No map (on|stored)/i",
                        demo="devmap-none",
                        kind="Caveat",
                    ),
                    capture(
                        "maps-device-saved",
                        "Already in the library",
                        "The fixture’s map matches an existing library entry.",
                        "/maps",
                        'text="On Living Room"',
                        demo="devmap-saved",
                    ),
                    capture(
                        "maps-device-unsaved",
                        "Map on the fixture",
                        "A fixture map can be previewed and saved to this phone.",
                        "/maps",
                        ".detail-preview-note",
                        demo=maps_demo,
                        steps=(click(button("Preview")),),
                    ),
                ),
            ),
            page(
                "map-workspace",
                "3D map workspace",
                "Inspect LED positions, topology and the tools for cleaning or exporting a map.",
                section(
                    "geometry",
                    "Geometry & actions",
                    capture(
                        "maps-workspace",
                        "3D workspace",
                        "Open a map to inspect LED geometry and map actions.",
                        "/maps",
                        ".detail-stage",
                        steps=map_open,
                    ),
                    capture(
                        "maps-topology",
                        "Topology panel",
                        "Inspect the logical order of points and strips.",
                        "/maps",
                        "#map-panel-topo.detail-panel--show",
                        steps=(*map_open, click("#map-tool-topo")),
                    ),
                    capture(
                        "maps-transform",
                        "Transform panel",
                        "Control the map’s orientation, position and scale.",
                        "/maps",
                        "#map-panel-xform.detail-panel--show",
                        steps=(*map_open, click("#map-tool-xform")),
                    ),
                ),
            ),
            page(
                "camera-capture",
                "Camera capture",
                "Use the camera for a map or calibrate the fixture’s inertial sensor.",
                section(
                    "capture-start",
                    "Camera & start",
                    capture(
                        "maps-capture-name",
                        "Name a new map",
                        "Start from Maps and name the scan before opening the camera.",
                        "/maps",
                        '.k-sheet:has-text("Start mapping")',
                        demo="device",
                        steps=(click("[aria-label='New map']"),),
                    ),
                    capture(
                        "maps-capture-ready",
                        "Capture running",
                        "A simulated camera shows the scene alongside active capture controls.",
                        "/capture",
                        'button:has-text("Stop & finish")',
                        demo="device,camera,imu",
                    ),
                    capture(
                        "maps-capture-denied",
                        "Camera permission denied",
                        "The app shows why capture could not open the camera.",
                        "/capture",
                        '.k-toast:has-text("Camera access failed")',
                        demo="device",
                        init_js=capture_camera_denied,
                        kind="Error",
                    ),
                    capture(
                        "maps-capture-unavailable",
                        "No fixture for capture",
                        "Starting without a fixture returns to Maps with a connection message.",
                        "/capture",
                        'text="Connect a device to capture"',
                        kind="Caveat",
                    ),
                ),
                section(
                    "imu",
                    "IMU calibration",
                    capture(
                        "maps-imu-start",
                        "Start calibration",
                        "The capture workspace explains how to align the camera with the fixture.",
                        "/capture?calibrate=__demo__",
                        ".capture-cal-prompt:visible",
                        demo="device,camera,imu",
                    ),
                ),
            ),
        ),
    ),
    (
        "fixtures",
        "Fixtures",
        (
            page(
                "device-drawer",
                "Devices library",
                "Discover fixtures, choose an active fixture and inspect its connection.",
                section(
                    "discovery",
                    "Discovery & connection",
                    capture(
                        "fixtures-drawer-empty",
                        "No fixtures",
                        "The library explains how to connect when it has no fixtures.",
                        "/maps",
                        ".device-browser-empty",
                        steps=devices,
                    ),
                    reuse(
                        connect_scenarios,
                        "connect-2-drawer",
                        "Connected and discovered",
                        "The active fixture appears above new fixtures heard on Wi-Fi.",
                    ),
                    reuse(
                        connect_scenarios,
                        "connect-3-drawer-stale",
                        "Known but unreachable",
                        "Expand Inactive to see recovery instructions for saved fixtures.",
                        "Caveat",
                    ),
                    reuse(
                        connect_scenarios,
                        "connect-4-drawer-offline",
                        "Offline with choices",
                        "Discovered and saved fixtures remain accessible with none connected.",
                        expect='.screen--devices-lib :text-is("On this network")',
                    ),
                ),
                section(
                    "fixture-details",
                    "Fixture details",
                    capture(
                        "fixtures-rename",
                        "Rename a fixture",
                        "Open Rename device from the fixture summary to edit its display name.",
                        "/maps",
                        '.k-sheet:has-text("Rename device") input',
                        demo="device",
                        steps=(
                            *devices,
                            click('.device-library-card:has-text("Living Room")'),
                            click('button[aria-label="Rename device"]'),
                        ),
                    ),
                    capture(
                        "fixtures-detail",
                        "Connected fixture details",
                        "Inspect its address, name and available configuration actions.",
                        "/maps",
                        ".device-detail",
                        demo="device",
                        steps=device_detail,
                    ),
                ),
            ),
            page(
                "fixture-hardware",
                "Hardware & updates",
                "Board configuration, firmware upgrades and the disconnected fallback.",
                section(
                    "hardware-setup",
                    "Hardware Setup",
                    capture(
                        "fixtures-hardware-outputs",
                        "Configured LED outputs",
                        "Review output pin, type, color order and LED count per channel.",
                        "/settings/hardware",
                        '.hw-row:has-text("Color order")',
                        demo="device",
                        network=fixture_states(),
                    ),
                    capture(
                        "fixtures-hardware-offline",
                        "Connect before configuring",
                        "Hardware settings are gated on a fixture connection.",
                        "/settings/hardware",
                        ".screen-headline",
                        kind="Caveat",
                    ),
                    capture(
                        "fixtures-hardware-legacy",
                        "Connected hardware",
                        "Open hardware settings for the connected demo controller.",
                        "/settings/hardware",
                        '.hw-hint:has-text("didn’t report"), .hw-hint:has-text("didn\'t report")',
                        demo="device",
                        kind="Caveat",
                    ),
                ),
            ),
            page(
                "fixture-power",
                "Power & schedules",
                "Lamp power, fade-in and fade-out behavior, clock and scheduled actions.",
                section(
                    "power-transitions",
                    "Power transitions",
                    capture(
                        "fixtures-power-overview",
                        "Transitions & boot",
                        "See the lamp’s on and off transitions and boot behavior.",
                        "/device/transitions",
                        '.pw-summary-val:has-text("Fade")',
                        demo="device,fxstub",
                        network=fixture_states(),
                    ),
                    capture(
                        "fixtures-power-off",
                        "Try turning the lamp off",
                        "The lamp turns off and the try control offers to turn it on.",
                        "/device/transitions",
                        button("Try it: turn on"),
                        demo="device,fxstub",
                        network=fixture_states(),
                        steps=(click(button("Try it: turn off")),),
                    ),
                    capture(
                        "fixtures-power-style",
                        "Pick a transition",
                        "Choose a fade, instant cut or effect for one direction.",
                        "/device/transitions",
                        headline("How should it turn on?"),
                        demo="device,fxstub",
                        network=fixture_states(),
                        steps=transition_style,
                    ),
                    capture(
                        "fixtures-power-fade",
                        "Set fade duration",
                        "Review the selected style and set its duration.",
                        "/device/transitions",
                        headline("How long?"),
                        demo="device,fxstub",
                        network=fixture_states(),
                        steps=transition_fade,
                    ),
                    capture(
                        "fixtures-power-effect",
                        "Choose an effect",
                        "Select a transition preset or an effect from the library.",
                        "/device/transitions",
                        headline("Pick the effect"),
                        demo="device,fxstub",
                        network=fixture_states(),
                        steps=(*transition_style, click(tile("Play an effect")), next_step),
                    ),
                    capture(
                        "fixtures-transitions-unavailable",
                        "Transitions unavailable",
                        "Power transitions depend on the firmware’s lamp power feature.",
                        "/device/transitions",
                        ".screen-headline",
                        demo="device",
                        kind="Caveat",
                    ),
                ),
                section(
                    "schedules",
                    "Schedule",
                    capture(
                        "fixtures-schedule-empty",
                        "No rules yet",
                        "The lamp is ready to take its first rule.",
                        "/device/schedule",
                        button("Add a rule"),
                        demo="device",
                        network=fixture_states(),
                    ),
                    capture(
                        "fixtures-schedule-rules",
                        "Scheduled rules",
                        "Review enabled and disabled rules by time and action.",
                        "/device/schedule",
                        ".sc-rule",
                        demo="device",
                        network=fixture_states(rules=True),
                    ),
                    capture(
                        "fixtures-schedule-clock",
                        "Clock needs sync",
                        "Rules are stored but the lamp’s clock needs a time source.",
                        "/device/schedule",
                        ".sc-status[data-warn=true]",
                        demo="device",
                        network=fixture_states(rules=True, clockValid=False),
                        kind="Caveat",
                    ),
                    capture(
                        "fixtures-schedule-when",
                        "Choose when",
                        "A rule can use a fixed time, sunrise or sunset.",
                        "/device/schedule",
                        headline("When should it run?"),
                        demo="device",
                        network=fixture_states(),
                        steps=schedule_when,
                    ),
                    capture(
                        "fixtures-schedule-time",
                        "Choose the time",
                        "Set a fixed time in the lamp’s local time zone.",
                        "/device/schedule",
                        headline("What time?"),
                        demo="device",
                        network=fixture_states(),
                        steps=schedule_time,
                    ),
                    capture(
                        "fixtures-schedule-sunset",
                        "Offset from sunset",
                        "The offset can run a rule before or after sunset.",
                        "/device/schedule",
                        headline("Exactly at sunset"),
                        demo="device",
                        network=fixture_states(),
                        steps=(*schedule_when, click(tile("At sunset")), next_step),
                    ),
                    capture(
                        "fixtures-schedule-days",
                        "Select days",
                        "Choose a preset or select individual days.",
                        "/device/schedule",
                        ".sc-days",
                        demo="device",
                        network=fixture_states(),
                        steps=(*schedule_days, click(tile("Pick days"))),
                    ),
                    capture(
                        "fixtures-schedule-action",
                        "Choose an action",
                        "A rule can control power, brightness, an effect or a trigger.",
                        "/device/schedule",
                        headline("What should the lamp do?"),
                        demo="device",
                        network=fixture_states(),
                        steps=schedule_action,
                    ),
                    capture(
                        "fixtures-schedule-detail",
                        "Adjust turn-on behavior",
                        "Use the lamp’s usual transition or set a fade for the rule.",
                        "/device/schedule",
                        headline("How should it turn on?"),
                        demo="device",
                        network=fixture_states(),
                        steps=schedule_detail,
                    ),
                    capture(
                        "fixtures-schedule-review",
                        "Review before saving",
                        "Check the rule in one line and give it an optional name.",
                        "/device/schedule",
                        headline("Check and save"),
                        demo="device",
                        network=fixture_states(),
                        steps=(*schedule_detail, next_step),
                    ),
                    capture(
                        "fixtures-schedule-edit",
                        "Edit a scheduled rule",
                        "Open a stored rule to change or delete it.",
                        "/device/schedule",
                        headline("Edit the rule"),
                        demo="device",
                        network=fixture_states(rules=True),
                        steps=(click(".sc-rule-open"),),
                    ),
                    capture(
                        "fixtures-schedule-unavailable",
                        "Schedules unavailable",
                        "The app explains when a fixture cannot run schedule rules.",
                        "/device/schedule",
                        ".screen-headline",
                        demo="device",
                        kind="Caveat",
                    ),
                ),
            ),
            page(
                "fixture-sensors",
                "Sensors & color",
                "Configure a touch sensor or correct the fixture’s color output.",
                section(
                    "touch",
                    "Touch sensors",
                    capture(
                        "fixtures-sensors-ready",
                        "Touch sensor options",
                        "Choose the setup assistant or the manual TTP223 setup.",
                        "/sensors",
                        '.pw-summary-title:has-text("TTP223")',
                        demo="device,fxstub",
                        network=fixture_states(),
                    ),
                    capture(
                        "fixtures-sensors",
                        "Unsupported sensor setup",
                        "The sensor screen explains what firmware is needed.",
                        "/sensors",
                        "text=/doesn.t support|needs.*firmware|firmware.*update/i",
                        demo="device",
                        kind="Caveat",
                    ),
                ),
                section(
                    "color-correction",
                    "Color correction",
                    capture(
                        "fixtures-color",
                        "Output correction",
                        "Inspect the output color controls and fixture-dependent availability.",
                        "/settings/color-correction",
                        ".screen--cc",
                        demo="device",
                    ),
                ),
            ),
        ),
    ),
    (
        "mesh",
        "Mesh & bridge",
        (
            page(
                "mesh-members",
                "Create & manage a mesh",
                "Select and name fixtures, then inspect the group from fixture details.",
                section(
                    "create",
                    "Create a mesh",
                    reuse(
                        mesh_scenarios,
                        "mesh-01-intro",
                        "Get started",
                        "The wizard explains what a mesh does.",
                    ),
                    reuse(
                        mesh_scenarios,
                        "mesh-02-pick",
                        "Pick fixtures",
                        "Choose the fixtures that should join the group.",
                    ),
                    reuse(
                        mesh_scenarios,
                        "mesh-03-name",
                        "Name your mesh",
                        "Give the new group a name before creating it.",
                    ),
                    reuse(
                        mesh_scenarios,
                        "mesh-04-unreachable",
                        "Fixtures unreachable",
                        "The wizard offers a retry when selected fixtures cannot be reached.",
                        "Error",
                    ),
                    capture(
                        "mesh-create-provisioned",
                        "Fixtures set up",
                        "The app confirms each chosen fixture is provisioned.",
                        "/maps",
                        ".cf-title:has-text('All set up')",
                        demo="device,meshsim",
                        steps=mesh_create_demo,
                    ),
                    capture(
                        "mesh-create-ready",
                        "Mesh ready",
                        "The fixtures have joined and are ready to control together.",
                        "/maps",
                        ".cf-title:has-text('Your mesh is ready')",
                        demo="device,meshsim",
                        steps=(*mesh_create_demo, click(".cf-actions button:has-text('Continue')")),
                    ),
                ),
                section(
                    "manage-members",
                    "Members",
                    capture(
                        "mesh-admin-pending",
                        "Pending admission",
                        "The mesh owner can review fixtures waiting to join.",
                        "/maps",
                        ".mesh-pending-row button:has-text('Admit')",
                        demo="device,meshadmin",
                        steps=(("wait", 950), *device_detail),
                    ),
                    capture(
                        "mesh-admin-member",
                        "Manage a member",
                        "A member sheet offers removal and blocking controls.",
                        "/maps",
                        ".mesh-sheet button:has-text('Block it for good')",
                        demo="device,meshadmin",
                        steps=(*device_detail, click(".mesh-member:has-text('Kitchen')")),
                    ),
                    reuse(
                        mesh_scenarios,
                        "mesh-13-section-map-entry",
                        "Mesh in fixture details",
                        "The current mesh exposes member information and a link to its map.",
                    ),
                ),
            ),
            page(
                "mesh-map",
                "Mesh map & localization",
                "Explore the mesh’s links and place fixtures in a shared room coordinate system.",
                section(
                    "topology",
                    "Mesh map",
                    reuse(
                        mesh_scenarios,
                        "mesh-10-topology",
                        "Mesh topology",
                        "See placed and unplaced fixtures, with link health.",
                    ),
                    reuse(
                        mesh_scenarios,
                        "mesh-11-topology-hops",
                        "Routing hops",
                        "Switch the map from link view to the hop breakdown.",
                    ),
                    reuse(
                        mesh_scenarios,
                        "mesh-12-topology-node",
                        "Inspect a fixture",
                        "Select a member to inspect its pose and links.",
                    ),
                ),
                section(
                    "localize",
                    "Localize room",
                    capture(
                        "mesh-room",
                        "Room setup",
                        "Start a room localization session with a mesh member connected.",
                        "/room",
                        ".room-screen",
                        demo=mesh_demo,
                    ),
                ),
            ),
            page(
                "mesh-access",
                "Sharing & access",
                "Share access to a fixture or a mesh and recover from invalid links.",
                section(
                    "share-links",
                    "Share links",
                    capture(
                        "mesh-share-fixture",
                        "Share a fixture",
                        "Review what the generated link will grant before creating it.",
                        "/maps",
                        '.k-sheet:has-text("Share “Living Room”")',
                        demo="device",
                        steps=(*device_summary, click('[aria-label="Share device"]')),
                    ),
                    capture(
                        "mesh-share-invalid",
                        "Invalid share link",
                        "Missing link data shows a recoverable share screen.",
                        "/share",
                        button("Done"),
                        kind="Error",
                    ),
                ),
            ),
            page(
                "live-via-bridge",
                "Live via bridge",
                "Open a session to render effects through a paired bridge.",
                section(
                    "bridge-session",
                    "Bridge session",
                    capture(
                        "mesh-live-connected",
                        "Bridge connected",
                        "Select fixtures, see connection status and adjust live controls.",
                        "/bridge",
                        '.bridge-fixtures:has-text("Coil lamp")',
                        seed=bridge_seed,
                        init_js=fixture_script(
                            "bridge-live-fixture.js", "installBridgeLiveFixture"
                        ),
                    ),
                    capture(
                        "mesh-live-offline",
                        "Bridge unreachable",
                        "The paired workspace reports a lost connection.",
                        "/bridge",
                        '.bridge-head:has-text("Offline")',
                        seed=bridge_seed,
                        init_js=fixture_script(
                            "bridge-live-fixture.js", "installBridgeLiveFixture", offline=True
                        ),
                        kind="Error",
                    ),
                    capture(
                        "mesh-live-no-bridge",
                        "No bridge connected",
                        "The live workspace explains how to pair or choose a bridge.",
                        "/bridge",
                        button("Set up a new bridge"),
                        kind="Caveat",
                    ),
                ),
            ),
        ),
    ),
    (
        "live",
        "Live & guest modes",
        (
            page(
                "show-mode",
                "Show mode",
                "Cue two decks, crossfade and map performance controls.",
                section(
                    "decks",
                    "Decks & crossfade",
                    capture(
                        "live-show-connected",
                        "Show workspace",
                        "The effect list and two decks share a crossfade control.",
                        "/show",
                        ".show-xfader",
                        demo="device,fxstub",
                    ),
                    capture(
                        "live-show-offline",
                        "No fixture",
                        "The workspace explains that a connected fixture is needed to perform.",
                        "/show",
                        ".show-offline:visible",
                        kind="Caveat",
                    ),
                    capture(
                        "live-show-midi",
                        "Show MIDI mappings",
                        "Open the performance actions and learn controls.",
                        "/show",
                        '.k-sheet:has-text("MIDI mapping")',
                        demo="device,fxstub",
                        steps=(click(button("MIDI map")),),
                    ),
                ),
            ),
            page(
                "midi-controllers",
                "MIDI controllers",
                "Enable Web MIDI, learn controls and configure an endless encoder.",
                section(
                    "connect-and-learn",
                    "Connection & learn",
                    capture(
                        "live-midi",
                        "MIDI settings",
                        "Find connection, Twister setup and named controls.",
                        "/settings/midi",
                        ".screen--midi",
                    ),
                    capture(
                        "live-midi-unsupported",
                        "Web MIDI unavailable",
                        "The app explains that this browser cannot provide MIDI access.",
                        "/settings/midi",
                        ".midi-warn",
                        init_js=native_midi_off,
                        kind="Caveat",
                    ),
                    capture(
                        "live-midi-twister",
                        "Twister setup",
                        "Open the dedicated Midi Fighter Twister setup flow.",
                        "/settings/midi",
                        ".k-sheet",
                        steps=(click(button("Set up Midi Fighter Twister")),),
                    ),
                ),
            ),
            page(
                "guest-modes",
                "Play, kiosk & Acid",
                "Explore the guest picker, kiosk fallback states and prompt-driven Acid Mode.",
                section(
                    "play",
                    "Guest Play",
                    capture(
                        "live-play",
                        "Play with a connected fixture",
                        "Guest presets and controls are available on the kiosk screen.",
                        "/play",
                        ".play-tile",
                        demo="play",
                    ),
                    capture(
                        "live-play-revert",
                        "Back to the show",
                        "The guest screen acknowledges the kiosk’s automatic reset.",
                        "/play",
                        ".play-revert:visible",
                        demo="play-revert",
                    ),
                    capture(
                        "live-play-no-map",
                        "No preview map",
                        "Presets remain available when the fixture has no map to preview.",
                        "/play",
                        ".play-hint:visible",
                        demo="play-nomap",
                        kind="Caveat",
                    ),
                    capture(
                        "live-play-off",
                        "Couldn’t connect",
                        "The guest connection card gives a path back to setup.",
                        "/play",
                        ".play-connect-card:visible",
                        demo="play-off",
                        kind="Caveat",
                    ),
                ),
                section(
                    "acid",
                    "Acid Mode",
                    capture(
                        "live-acid",
                        "Prompt an effect",
                        "The owner workspace offers a prompt, examples and microphone input.",
                        "/acid",
                        ".acid-mic",
                        demo="fxstub",
                    ),
                    capture(
                        "live-acid-play",
                        "Acid from Play",
                        "The guest version has its own entry and credit messaging.",
                        "/acid?play=1",
                        ".acid--play",
                        demo="play",
                    ),
                ),
            ),
        ),
    ),
    (
        "settings",
        "Settings",
        (
            page(
                "appearance-and-behavior",
                "Appearance & behavior",
                "Theme, accessibility, camera preferences, backup and other app-level settings.",
                section(
                    "appearance",
                    "Appearance",
                    capture(
                        "settings-appearance",
                        "Appearance settings",
                        "Adjust theme, accent, UI scale and preview rendering.",
                        "/settings",
                        ".settings-swatches",
                    ),
                ),
                section(
                    "behavior",
                    "Behavior & camera",
                    capture(
                        "settings-behavior",
                        "Behavior settings",
                        "Review camera settings, tutorial and support preferences.",
                        "/settings",
                        '.settings-tab.on:text-is("Behavior")',
                        steps=(click(".settings-tab:text-is('Behavior')"),),
                    ),
                ),
                section(
                    "backup",
                    "Backup & restore",
                    capture(
                        "settings-backup",
                        "Export or import a backup",
                        "Review which data travels in app backups and start an export or import.",
                        "/settings",
                        'text="Export everything"',
                        steps=(
                            click(".settings-tab:text-is('Behavior')"),
                            ("hover", button("Export")),
                        ),
                    ),
                ),
            ),
            page(
                "saved-wifi",
                "Saved Wi-Fi",
                "Manage the Wi-Fi credentials the app offers during setup.",
                section(
                    "networks",
                    "Networks",
                    capture(
                        "settings-wifi-empty",
                        "No saved Wi-Fi",
                        "The empty state offers an Add a network action.",
                        "/settings/wifi",
                        ".wifi-net-empty",
                    ),
                    capture(
                        "settings-wifi-add",
                        "Add a network",
                        "Enter an SSID and password in the add-network sheet.",
                        "/settings/wifi",
                        ".wifi-sheet",
                        steps=(click(button("Add a network")),),
                    ),
                    capture(
                        "settings-wifi-saved",
                        "Saved network",
                        "The app lists the newly saved network and its default status.",
                        "/settings/wifi",
                        '.wifi-net-ssid:text-is("Studio Wi-Fi")',
                        steps=(
                            click(button("Add a network")),
                            fill(".wifi-sheet input >> nth=0", "Studio Wi-Fi"),
                            fill(".wifi-sheet input >> nth=1", "snapshot-demo-password"),
                            click(button("Save")),
                        ),
                    ),
                ),
            ),
        ),
    ),
)


def credits_section(slug, title, entries):
    return section(
        slug,
        title,
        *(
            reuse(credits_scenarios, key, heading, caption, kind[0] if kind else "")
            for key, heading, caption, *kind in entries
        ),
    )


GROUPS += (
    (
        "ai",
        "AI & credits",
        (
            page(
                "ai-model-and-account",
                "Models & account",
                "Choose an AI provider, then inspect credits and account status.",
                credits_section(
                    "model-setup",
                    "Model setup",
                    [
                        (
                            "ai-tab-no-account",
                            "AI settings",
                            "Choose a provider or start a Splanc AI credits account.",
                        ),
                        (
                            "ai-tier-sheet",
                            "Model setup choices",
                            "Choose Splanc credits, OpenRouter or your own key.",
                        ),
                        (
                            "ios-ai-tier-sheet",
                            "Model setup on iOS",
                            "The native app offers its own purchase path.",
                        ),
                    ],
                ),
                credits_section(
                    "credit-account",
                    "Account status",
                    [
                        (
                            "ai-tab-account",
                            "Balance & usage",
                            "Review the current balance, account email and transaction statement.",
                        ),
                        (
                            "ai-tab-low-anonymous",
                            "Low anonymous balance",
                            "The account prompts for more credits and a way to recover them.",
                            "Caveat",
                        ),
                        (
                            "ai-tab-signed-out",
                            "Account needs restoring",
                            "Recover access with an existing sign-in method.",
                            "Caveat",
                        ),
                        (
                            "ios-ai-tab-account",
                            "Account on iOS",
                            "The native account screen reflects App Store purchases.",
                        ),
                    ],
                ),
            ),
            page(
                "credits-checkout",
                "Buy credits on the web",
                "Account creation, packs and each result when returning from checkout.",
                credits_section(
                    "account-start",
                    "Start & secure an account",
                    [
                        (
                            "flow-01-intro",
                            "Credits introduction",
                            "Start a credits account from the dedicated purchase flow.",
                        ),
                        (
                            "flow-02-account",
                            "Create an account",
                            "Choose how to keep access to the balance.",
                        ),
                        (
                            "flow-03-email-choice",
                            "Email choice",
                            "Add a recovery email or review the anonymous option.",
                        ),
                        (
                            "flow-04-anonymous-confirm",
                            "Continue without email",
                            "Confirm the limits of an anonymous account.",
                            "Caveat",
                        ),
                        (
                            "flow-05-email-entry",
                            "Enter an email",
                            "Request a one-time code for the address.",
                        ),
                        ("flow-06-email-code", "Verify the email", "Enter the one-time code."),
                        (
                            "flow-07-email-code-wrong",
                            "Incorrect code",
                            "A wrong code leaves verification open for retry.",
                            "Error",
                        ),
                        (
                            "flow-08-email-in-use",
                            "Email already in use",
                            "The flow directs someone with an existing account to recovery.",
                            "Error",
                        ),
                        (
                            "flow-20-unavailable",
                            "Credits unavailable",
                            "The app explains that the credits flow is unavailable in this build.",
                            "Caveat",
                        ),
                    ],
                ),
                credits_section(
                    "checkout-return",
                    "Pack & checkout return",
                    [
                        (
                            "flow-09-packs",
                            "Choose a credit pack",
                            "Review pack prices and select an amount.",
                        ),
                        (
                            "flow-10-handoff",
                            "Checkout handoff",
                            "Splanc hands payment off to hosted Checkout.",
                        ),
                        (
                            "flow-11-return-success",
                            "Credits added",
                            "The balance reflects the successful payment.",
                        ),
                        (
                            "flow-12-return-pending",
                            "Payment pending",
                            "The balance has yet to refresh after the payment.",
                            "Caveat",
                        ),
                        (
                            "flow-13-return-cancelled",
                            "Checkout canceled",
                            "Return to Splanc after leaving without buying.",
                            "Caveat",
                        ),
                        (
                            "flow-14-return-failed",
                            "Couldn’t check payment",
                            "The return screen provides a way forward when the check fails.",
                            "Error",
                        ),
                    ],
                ),
            ),
            page(
                "credits-ios",
                "Buy credits on iOS",
                "StoreKit consent, localized packs and in-app purchase outcomes.",
                credits_section(
                    "consent",
                    "Consent & packs",
                    [
                        (
                            "ios-flow-01-consent",
                            "Age consent",
                            "Make a consent choice before purchases are available.",
                        ),
                        (
                            "ios-flow-02-consent-chosen",
                            "Consent selected",
                            "Continue with the selected consent response.",
                        ),
                        (
                            "ios-flow-03-packs",
                            "App Store packs",
                            "See the localized catalog returned by StoreKit.",
                        ),
                        (
                            "ios-flow-08-returning-buyer",
                            "Returning buyer",
                            "A returning account can go directly to packs.",
                        ),
                        (
                            "ios-flow-09-old-build",
                            "In-app purchase unavailable",
                            "The app handles a native build without the store plugin.",
                            "Caveat",
                        ),
                    ],
                ),
                credits_section(
                    "purchase-result",
                    "Purchase outcomes",
                    [
                        (
                            "ios-flow-04-purchasing",
                            "Purchase in progress",
                            "Splanc waits while the native purchase is processed.",
                        ),
                        (
                            "ios-flow-05-success",
                            "Credits added",
                            "The successful result reflects credits added to the account.",
                        ),
                        (
                            "ios-flow-06-ask-to-buy",
                            "Ask to Buy pending",
                            "The app explains that approval is still required.",
                            "Caveat",
                        ),
                        (
                            "ios-flow-07-paid-not-credited",
                            "Paid, credits pending",
                            "Payment completed and the balance still needs to reconcile.",
                            "Caveat",
                        ),
                    ],
                ),
            ),
            page(
                "credits-recovery",
                "Restore & manage access",
                "Email recovery, Apple or Google sign-in and account removal.",
                credits_section(
                    "email-recovery",
                    "Email recovery & removal",
                    [
                        (
                            "flow-15-restore-email",
                            "Restore by email",
                            "Request a code for an existing account.",
                        ),
                        (
                            "flow-16-restore-code",
                            "Enter recovery code",
                            "Use the one-time code to regain access.",
                        ),
                        (
                            "flow-17-restored",
                            "Account restored",
                            "Confirm access and the recovered balance.",
                        ),
                        (
                            "flow-18-remove-email",
                            "Remove recovery email",
                            "Review the consequences of removing an email.",
                            "Caveat",
                        ),
                        (
                            "flow-19-delete-confirm",
                            "Approve account deletion",
                            "Review what deletion removes before confirming.",
                            "Caveat",
                        ),
                    ],
                ),
                credits_section(
                    "sign-in",
                    "Apple & Google sign-in",
                    [
                        (
                            "signin-01-buy-keep-safe",
                            "Protect a new balance",
                            "Choose a sign-in provider when buying credits.",
                        ),
                        (
                            "signin-02-buy-linked-packs",
                            "Linked account packs",
                            "Proceed to packs after linking a sign-in.",
                        ),
                        (
                            "signin-03-conflict",
                            "Sign-in already linked",
                            "Recover an existing account when the identity is in use.",
                            "Error",
                        ),
                        (
                            "signin-04-restore",
                            "Sign-in recovery",
                            "Choose the provider used to protect the account.",
                        ),
                        (
                            "signin-05-restore-no-account",
                            "No account found",
                            "The account lookup did not find credits for this sign-in.",
                            "Error",
                        ),
                        (
                            "signin-06-restored",
                            "Sign-in restored",
                            "The provider restores access to the balance.",
                        ),
                        (
                            "signin-07-linked-done",
                            "Sign-in linked",
                            "The new sign-in method can recover the account.",
                        ),
                        (
                            "signin-08-settings-signed-in",
                            "Linked sign-in settings",
                            "Review connected providers and available account actions.",
                        ),
                        (
                            "signin-09-settings-not-signed-in",
                            "Sign-in options",
                            "See provider choices on a credits account.",
                        ),
                        (
                            "signin-10-sign-out",
                            "Sign out confirmation",
                            "Confirm removal of this device’s session.",
                        ),
                        (
                            "signin-11-unlink-last",
                            "Unlink final sign-in",
                            "The app checks that the account has a recovery path.",
                            "Caveat",
                        ),
                        (
                            "signin-12-delete-with-signin",
                            "Delete linked account",
                            "Review deletion of an account with a linked sign-in.",
                            "Caveat",
                        ),
                    ],
                ),
            ),
        ),
    ),
    (
        "help",
        "Help & diagnostics",
        (
            page(
                "help-and-docs",
                "Tutorial, about & docs",
                "Tutorial entry points, product information and in-app documentation.",
                section(
                    "tutorial",
                    "Tutorial",
                    capture(
                        "help-tutorial",
                        "Interactive tutorial",
                        "Start a guided introduction from the Behavior tab.",
                        "/settings",
                        ".tour-bubble",
                        steps=(
                            click(".settings-tab:text-is('Behavior')"),
                            click(button("Start tutorial")),
                        ),
                    ),
                ),
                section(
                    "about-and-docs",
                    "About & docs",
                    capture(
                        "help-about",
                        "About Splanc",
                        "Review version, links and acknowledgments.",
                        "/about",
                        ".screen--about .about-heading",
                    ),
                    capture(
                        "help-docs",
                        "Docs library",
                        "Open the in-app docs tab and find guides.",
                        "/about?tab=docs",
                        ".about-doc-title",
                    ),
                ),
            ),
            page(
                "performance",
                "Performance & calibration",
                "Inspect runtime performance and device calibration profiles.",
                section(
                    "timing",
                    "Performance",
                    capture(
                        "help-perf-offline",
                        "Performance without a device",
                        "The panel describes its available readings without a live device.",
                        "/perf",
                        ".perf-graph",
                    ),
                    capture(
                        "help-perf-connected",
                        "Performance panel",
                        "Review frame rate and timing with a connected demo fixture.",
                        "/perf",
                        ".perf-graph",
                        demo="device",
                    ),
                ),
                section(
                    "profiles",
                    "Calibration & profiles",
                    capture(
                        "help-calibrate",
                        "Calibrate a device",
                        "Set up the calibration run or return to performance.",
                        "/perf/calibrate",
                        'text="Calibrate device"',
                    ),
                    capture(
                        "help-profiles",
                        "Performance profiles",
                        "Browse profiles and import measurements.",
                        "/perf/profiles",
                        button("Import profile"),
                    ),
                ),
            ),
            page(
                "diagnostics",
                "Diagnostics & support",
                "Gather diagnostics and inspect the local debug connection flow.",
                section(
                    "debugging",
                    "Debug connection",
                    capture(
                        "help-debug",
                        "Support settings",
                        "The Debugging tab collects local debugging and support controls.",
                        "/settings",
                        ".dbg-connect-btn",
                        seed=debug_seed,
                        steps=(debug_tab,),
                    ),
                    capture(
                        "help-debug-connect",
                        "Connect to a debug server",
                        "Inspect the local debug session connection sheet.",
                        "/settings",
                        ".qrscan:visible",
                        seed=debug_seed,
                        steps=(debug_tab, click(".dbg-connect-btn")),
                    ),
                ),
            ),
        ),
    ),
)
