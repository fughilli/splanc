"""The first-run paths shown in Snapshot, in the order a reviewer reads them."""

import json
from dataclasses import dataclass, replace
from pathlib import Path
from urllib.parse import urlsplit

import bridge_scenarios
import connect_scenarios
from layout_guard import Scenario

HERE = Path(__file__).parent
FIXTURES = (HERE / "browser-fixtures.js").read_text(encoding="utf-8")
FLASHER = (HERE / "flash-fixture.js").read_text(encoding="utf-8")

ONBOARD = "#/onboard"
OPEN = ("wait_for", ".screen--onboard")
PICKER = [OPEN, ("click", ".connect-primary"), ("wait_for", ".connect-modes")]
SETUP = [*PICKER, ("click", '[data-mode="setup"]')]
DIRECT = [*PICKER, ("click", '[data-mode="ble"]')]
ADDRESS = [*PICKER, ("click", '[data-mode="address"]')]
JOIN = [
    *SETUP,
    ("fill", 'input[aria-label="Wi-Fi network (SSID)"]', "Home Wi-Fi"),
    ("fill", 'input[aria-label="Wi-Fi password"]', "demo-passphrase"),
    ("click", '.wifi-sheet button:has-text("Connect")'),
]
DIAL = [
    *ADDRESS,
    ("fill", 'input[aria-label="Fixture address"]', "192.168.1.50"),
    ("click", '.wifi-sheet button:has-text("Connect")'),
]
FLASH = [OPEN, ("click", ".connect-flash")]
USB = [*FLASH, ("click", 'button:has-text("Connect a board & flash (USB)")')]
CHOOSE = '.onboard-cta button:has-text("Choose an effect")'


@dataclass(frozen=True)
class Shot:
    scenario: Scenario
    title: str
    caption: str
    kind: str = ""


def init_js(**options):
    return f"({FIXTURES})({json.dumps(options)});"


def shot(
    key, title, caption, *, steps, expect, kind="", route=ONBOARD, demo="", network=None, **options
):
    return Shot(
        Scenario(
            key,
            route,
            search=f"?demo={demo}" if demo else "",
            steps=steps,
            expect=expect,
            init_js=init_js(**options),
            network=network,
            settle_ms=300,
        ),
        title,
        caption,
        kind,
    )


def existing(scenario, title, caption, kind="", **changes):
    return Shot(replace(scenario, **changes), title, caption, kind)


def bridge(scenario_id, title, caption, kind=""):
    scenario = next(s for s in bridge_scenarios.SCENARIOS if s.id == scenario_id)
    return existing(
        scenario,
        title,
        caption,
        kind,
        route=ONBOARD,
        steps=[
            *PICKER,
            ("click", 'button:has-text("Add a Splanc bridge")'),
            ("click", 'button:has-text("Set up a new bridge")'),
            *scenario.steps,
        ],
        init_js=init_js(),
    )


def firmware(variant):
    """An example index, one inert image, and the flasher's hardware boundary."""

    def handler(route, request):
        path = urlsplit(request.url).path
        if path == "/firmware/manifest.json":
            if variant == "missing":
                route.fulfill(status=404)
            else:
                route.fulfill(
                    json={
                        "revision": "snapshot",
                        "entries": [
                            {
                                "id": "esp32c6",
                                "label": "Splanc ESP32-C6",
                                "chip": "esp32c6",
                                "family": "esp",
                                "version": "1.17.0",
                            }
                        ],
                    }
                )
        elif path == "/firmware/esp32c6/flash.json":
            route.fulfill(json={"chip": "esp32c6", "images": [{"offset": 0, "file": "app.bin"}]})
        elif path == "/firmware/esp32c6/app.bin":
            route.fulfill(content_type="application/octet-stream", body=bytes(1024))
        elif path == "/src/flash/espFlasher.ts":
            route.fulfill(
                content_type="text/javascript",
                body=FLASHER.replace("__SNAPSHOT_VARIANT__", variant),
            )
        else:
            return False
        return True

    return lambda: handler


SECTIONS = [
    (
        "welcome",
        "Set up your device",
        [
            shot(
                "welcome-splash",
                "Startup splash",
                "The Splanc mark appears briefly while the app starts.",
                route="",
                steps=[],
                expect=".splash-word",
                splash=True,
            ),
            shot(
                "welcome-fresh",
                "First launch",
                "A fresh browser opens setup with three ways forward.",
                route="",
                steps=[],
                expect=".screen--onboard .connect-actions",
            ),
            shot(
                "welcome-discovered",
                "Fixture found on the network",
                "Discovered fixtures appear above the setup buttons and offer a one-tap connection.",
                demo="discovered",
                steps=[],
                expect=".screen--onboard .connect-found-row",
            ),
            shot(
                "welcome-offline",
                "Skip and work offline",
                "Skip takes you to the Effects library. You can connect a fixture later.",
                steps=[OPEN, ("click", ".onboard-cta button")],
                expect=".fxhome-card",
            ),
            existing(
                connect_scenarios.SCENARIOS[1],
                "Fixture connected",
                "After connecting, Choose an effect becomes the main action.",
                expect=CHOOSE,
            ),
            shot(
                "welcome-effects",
                "Choose an effect",
                "The Effects library shows the connected fixture and the list of available effects.",
                demo="device,fxstub",
                steps=[OPEN, ("click", CHOOSE)],
                expect='.fxhome-card:has-text("Living Room")',
            ),
        ],
    ),
    (
        "connect",
        "Connection methods",
        [
            existing(
                connect_scenarios.SCENARIOS[-1],
                "Connection picker",
                "Choose Wi-Fi setup, direct Bluetooth, a network address, bridge setup, or saved networks.",
                init_js=init_js(bluetooth="cancel"),
            ),
            shot(
                "connect-no-bluetooth",
                "Bluetooth unavailable",
                "Bluetooth options list supported browsers and apps. You can still connect by network address.",
                steps=PICKER,
                expect='[data-mode="setup"]:disabled',
                kind="Caveat",
            ),
            shot(
                "connect-saved-wifi",
                "Saved Wi-Fi networks",
                "Saved networks opens Settings, where you can add a network ahead of time.",
                steps=[*PICKER, ("click", 'button:has-text("Saved Wi-Fi networks")')],
                expect=".wifi-net-empty",
            ),
        ],
    ),
    (
        "wifi",
        "Set up a new fixture",
        [
            shot(
                "wifi-details",
                "Enter Wi-Fi details",
                "Enter the network the fixture should join. A fixture name is optional.",
                steps=SETUP,
                expect='input[aria-label="Wi-Fi network (SSID)"]',
                bluetooth="joining",
            ),
            shot(
                "wifi-joining",
                "Waiting for the fixture",
                "The fixture receives credentials over Bluetooth. Edit Wi-Fi details stops the wait.",
                steps=JOIN,
                expect='.wifi-status:has-text("Waiting for the device")',
                bluetooth="joining",
            ),
            shot(
                "wifi-password",
                "Wrong Wi-Fi password",
                "The form keeps the selected fixture and focuses the password so you can try again.",
                steps=JOIN,
                expect='.wifi-status--error:has-text("Wrong Wi-Fi password")',
                bluetooth="wrong",
                kind="Error",
            ),
            shot(
                "wifi-not-found",
                "Wi-Fi network not found",
                "The fixture reports that it cannot see the network. The form focuses the network name.",
                steps=JOIN,
                expect='.wifi-status--error:has-text("can\'t find")',
                bluetooth="missing",
                kind="Error",
            ),
            shot(
                "wifi-stop",
                "Stop waiting and edit",
                "Edit Wi-Fi details returns to the form with the existing values available to change.",
                steps=[
                    *JOIN,
                    ("wait_for", '.wifi-status:has-text("Waiting for the device")'),
                    ("click", 'button:has-text("Edit Wi-Fi details")'),
                ],
                expect='.wifi-status:has-text("Stopped waiting")',
                bluetooth="joining",
            ),
            shot(
                "wifi-connected",
                "Wi-Fi setup complete",
                "After the fixture reports its address, Splanc connects and offers Choose an effect.",
                steps=JOIN,
                expect=CHOOSE,
                bluetooth="join",
                lan="connected",
            ),
        ],
    ),
    (
        "direct",
        "Connect directly over Bluetooth",
        [
            shot(
                "direct-connected",
                "Direct Bluetooth connection",
                "After the Bluetooth chooser, the fixture connects and Splanc offers Choose an effect.",
                steps=DIRECT,
                expect=CHOOSE,
                bluetooth="player",
            ),
            shot(
                "direct-error",
                "Bluetooth turned off",
                "A chooser error surfaces as a toast. The user stays on setup and can try another connection mode.",
                steps=DIRECT,
                expect="text=Bluetooth: Bluetooth is turned off.",
                bluetooth="error",
                kind="Error",
            ),
        ],
    ),
    (
        "address",
        "Connect by network address",
        [
            shot(
                "address-entry",
                "Enter the fixture address",
                "A fixture already on Wi-Fi can be added by IP address or hostname.",
                steps=ADDRESS,
                expect='input[aria-label="Fixture address"]',
            ),
            shot(
                "address-invalid",
                "Invalid address",
                "Splanc keeps the form open and explains what a valid address looks like.",
                steps=[
                    *ADDRESS,
                    ("fill", 'input[aria-label="Fixture address"]', "not an address"),
                    ("click", '.wifi-sheet button:has-text("Connect")'),
                ],
                expect=".wifi-status--error",
                kind="Error",
            ),
            shot(
                "address-certificate",
                "Certificate approval",
                "The device drawer offers Trust & connect. Chrome then opens its certificate prompt.",
                steps=[*DIAL, ("click", 'button:has-text("trust needed")')],
                expect='button:has-text("Trust & connect")',
                lan="cert",
                kind="Caveat",
            ),
            shot(
                "address-connected",
                "Connected by address",
                "After the fixture answers, the setup screen offers Choose an effect.",
                steps=DIAL,
                expect=CHOOSE,
                lan="connected",
            ),
        ],
    ),
    (
        "bridge",
        "Set up a Splanc bridge",
        [
            bridge(
                "bridge-00-intro",
                "Bridge setup introduction",
                "The picker opens the bridge setup wizard and explains what to have ready.",
            ),
            bridge(
                "bridge-01-wifi",
                "Bridge Wi-Fi details",
                "The simulated Bluetooth chooser selects a bridge, then the wizard asks which Wi-Fi it should join.",
            ),
            bridge(
                "bridge-02-joining",
                "Bridge joining Wi-Fi",
                "The progress screen tracks the Wi-Fi join, the bridge service, and the relay.",
            ),
            bridge(
                "bridge-03-checking",
                "Checking the relay",
                "Once Wi-Fi and the bridge service are up, setup waits for the relay.",
            ),
            bridge(
                "bridge-04-pair",
                "Enter the pairing code",
                "When the relay is ready, use the bridge’s one-time code to pair.",
            ),
            bridge(
                "bridge-05-paired",
                "Bridge paired",
                "The success screen lists fixtures the bridge found.",
            ),
            bridge(
                "bridge-07-browser-pair",
                "Browser verification deferred",
                "A browser that can’t verify the bridge locally can continue to pairing.",
                "Caveat",
            ),
            bridge(
                "bridge-09-fail-wrongpw",
                "Bridge rejected Wi-Fi details",
                "Setup points back to the Wi-Fi credentials so you can correct and retry.",
                "Error",
            ),
            bridge(
                "bridge-10-fail-unreachable",
                "Bridge unreachable on Wi-Fi",
                "The Wi-Fi join succeeded, but the bridge service did not answer.",
                "Error",
            ),
            bridge(
                "bridge-11-fail-relayblocked",
                "Bridge relay blocked",
                "The bridge is up locally, but it can’t reach the relay.",
                "Error",
            ),
            bridge(
                "bridge-12-fail-notbridge",
                "A fixture was selected instead",
                "The wizard identifies that it reached a fixture rather than a bridge.",
                "Error",
            ),
        ],
    ),
    (
        "flash",
        "Flash a new device",
        [
            shot(
                "flash-picker",
                "Choose firmware and connect USB",
                "Review a sample bundled build and select a board over USB.",
                steps=FLASH,
                expect=".flash-summary",
                serial="ready",
                network=firmware("ready"),
            ),
            shot(
                "flash-android",
                "Android USB instructions",
                "Android Chrome explains USB permissions and how to pick a board from duplicate entries.",
                steps=FLASH,
                expect="text=On this device flashing runs over WebUSB",
                android=True,
                network=firmware("ready"),
                kind="Caveat",
            ),
            shot(
                "flash-iphone",
                "USB flashing on iPhone or iPad",
                "The app points to a laptop or Android phone with a USB data cable.",
                steps=FLASH,
                expect='.connect-flash-lead:has-text("iPhone and iPad")',
                iphone=True,
                kind="Caveat",
            ),
            shot(
                "flash-no-firmware",
                "No firmware available",
                "If neither releases nor this build supplies firmware, the flasher explains the source requirements.",
                steps=FLASH,
                expect="text=No firmware available from this source.",
                serial="ready",
                network=firmware("missing"),
                kind="Error",
            ),
            shot(
                "flash-no-board",
                "No USB board selected",
                "Closing the chooser or finding no board offers diagnostics and a retry without the vendor filter.",
                steps=USB,
                expect='button:has-text("Try without vendor filter")',
                serial="no-board",
                network=firmware("ready"),
                kind="Caveat",
            ),
            shot(
                "flash-writing",
                "Firmware write in progress",
                "The real progress UI shows the phase, byte count, and log from a simulated flasher.",
                steps=USB,
                expect='.flash-status:has-text("Writing firmware")',
                serial="ready",
                network=firmware("writing"),
            ),
            shot(
                "flash-unsupported",
                "Board unsupported",
                "The firmware compatibility check rejects the detected chip before writing begins.",
                steps=USB,
                expect='.flash-status--err:has-text("board isn\'t supported")',
                serial="ready",
                network=firmware("unsupported"),
                kind="Error",
            ),
            shot(
                "flash-failed",
                "USB dropped during flashing",
                "A failed write shows the error log and offers Try again.",
                steps=USB,
                expect='.flash-status--err:has-text("Flashing failed")',
                serial="ready",
                network=firmware("failed"),
                kind="Error",
            ),
            shot(
                "flash-done",
                "Flashed successfully",
                "Name the fixture, set up Wi-Fi, flash another board, or return to setup.",
                steps=USB,
                expect=".flash-name",
                serial="ready",
                network=firmware("ready"),
            ),
            shot(
                "flash-handoff",
                "Set up Wi-Fi after flashing",
                "The name entered after flashing carries into the Wi-Fi form.",
                steps=[
                    *USB,
                    ("fill", ".flash-name", "Desk Lamp"),
                    ("click", 'button:has-text("Set up Wi-Fi")'),
                ],
                expect='input[aria-label="Fixture name (optional)"]',
                serial="ready",
                network=firmware("ready"),
                bluetooth="join",
            ),
        ],
    ),
]
