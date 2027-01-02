/**
 * Finishing an interrupted update over Bluetooth: what the page (ui/screens/bluetoothRescue.ts)
 * decides and says. The updater of firmware 1.20.0 and later speaks the same protocol over
 * Bluetooth as over Wi-Fi (docs/design/ota.md), so the transfer itself is net/otaUpdate.ts.
 * Older updaters have no Bluetooth: such a lamp isn't in the list at all.
 */

import { compareVersionsDesc } from "../flash/githubReleaseRepo";
import type { FirmwareEntry } from "../flash/manifest";
import { OtaError } from "./otaUpdate";

/** Which firmware to send, best first: the one that was under way (the lamp keeps the part
 * it has), else the newest. Then what this phone has stored, for when it is offline, but
 * nothing older than what was under way. `entries` are the lamp's board's, newest first. */
export function rescueEntries(
  entries: readonly FirmwareEntry[],
  wanted: string,
  stored: ReadonlySet<string>,
): FirmwareEntry[] {
  const same = wanted ? entries.filter((e) => e.version === wanted) : [];
  const kept = entries.filter(
    (e) => stored.has(e.id) && (!wanted || (!!e.version && compareVersionsDesc(e.version, wanted) <= 0)),
  );
  return [...new Set([...same, ...entries.slice(0, 1), ...kept])];
}

/** Whether the updater takes new Wi-Fi details: not while the installed firmware can start and
 * the lamp is there only for an update or because somebody asked. (A kiosk never does; it
 * says so when asked.) */
export function takesNewWifi(reason: string): boolean {
  return reason !== "update" && reason !== "requested";
}

/** Why the lamp waits, and what the button does. */
export function rescueIntro(name: string, reason: string): string {
  const takes = "That takes a few minutes with the lamp nearby; its settings are kept.";
  switch (reason) {
    case "update":
    case "requested":
      return `${name} is waiting in its updater. You can update it over Bluetooth, or start the firmware it has. An update takes a few minutes with the lamp nearby.`;
    case "crash_loop":
      return `${name} is in its updater because its firmware kept crashing right after it started. Update it over Bluetooth, or start the firmware it has once more. An update takes a few minutes with the lamp nearby.`;
    case "rolled_back":
      return `${name} is in its updater because its new firmware didn't start correctly. Install firmware over Bluetooth to bring it back. ${takes}`;
    case "incomplete":
      return `The last update of ${name} stopped halfway. It can finish over Bluetooth now. ${takes}`;
    default:
      return `${name} is in its updater. Install firmware over Bluetooth to bring it back. ${takes}`;
  }
}

/** What went wrong, for somebody next to the lamp with a phone. */
export function rescueErrorText(e: unknown): string {
  const code = e instanceof OtaError ? e.code : "";
  switch (code) {
    case "resume_timeout":
    case "link":
      return "The Bluetooth connection didn't come back. Move closer to the lamp, check that it is switched on, and try again. It keeps what it has received.";
    case "reboot_timeout":
      return "The lamp restarted, but this device lost the Bluetooth connection to it. Give it a minute, then connect to it as usual to see whether it runs.";
    case "timeout":
      return "The firmware is installed, but the lamp hasn't confirmed yet that it runs well. Give it a minute, then connect to it as usual.";
    case "rolled_back":
      return "The new firmware didn't start correctly, and the lamp is back in its updater. Try again; if it happens again, please report it.";
    case "back_in_updater":
      return "The firmware didn't stay up: the lamp is back in its updater. Update it over Bluetooth to bring it back.";
    case "no_app":
      return "The lamp has no firmware it can start. Update it over Bluetooth; its settings are kept.";
    case "downgrade":
      return "The lamp had a newer version than the one this app offers, and it doesn't go back to an older one. Go online, so that the app finds the newest version, and try again.";
    case "security_floor":
      return "This app offers a version that is too old for the lamp. Go online, so that the app finds the newest version, and try again. An older one needs a USB cable.";
    case "bad_signature":
    case "verify_failed":
      return "The lamp couldn't confirm that the firmware is genuine and complete, so it didn't install it. Try again.";
    default:
      return e instanceof Error ? e.message : String(e);
  }
}

/** Under the progress bar while it runs. */
export const RESCUE_KEEP_TEXT =
  "Keep the lamp switched on, stay near it, and keep this page open. It takes a few minutes.";

/** While the connection is gone: what the user does, and what happens by itself. */
export const RESCUE_LOST_TEXT =
  "The Bluetooth connection dropped. Stay near the lamp and keep it switched on: the app connects again by itself, " +
  "and the update goes on where it stopped.";

/** After it came back, for the rest of the transfer. */
export function rescueResumedText(times: number): string {
  return `The connection dropped ${times === 1 ? "once" : `${times} times`}; the update went on where it had stopped. ${RESCUE_KEEP_TEXT}`;
}
