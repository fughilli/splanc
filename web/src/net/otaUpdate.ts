/**
 * Firmware update over Wi-Fi (docs/design/ota.md) — the client side, shared by the
 * web app's Flash screen and the agent's `update_firmware` tool.
 *
 * The image always goes to the device's update LOADER, never the running app:
 *   1. the app checks the signed manifest (ota_begin) and restarts into the loader;
 *   2. we wait for the loader's welcome (welcome.ota.mode == MODE_LOADER), send
 *      ota_begin again, then stream the image stop-and-wait in ota_chunks;
 *      a dropped link or a device reset resumes from the offset the loader reports;
 *   3. ota_finish: the loader re-hashes the slot against the signed digest and
 *      boots the new app;
 *   4. the new app must prove healthy (≈20 s) before it marks itself valid; if it
 *      crashes or stays unhealthy the device rolls back to the loader, which says
 *      so (last_result "rolled_back").
 *
 * `.ota` package = the 108-byte signed manifest followed by the image. Pure logic
 * against the `OtaDevice` seam (LedMapperClient implements it), unit-tested with a
 * simulated device in web/tests/otaUpdate.test.ts; the Python HITL client
 * (pi/hitl/harness/ota_core.py) is the same state machine.
 *
 * An ESP32-P4 player (docs/design/p4-c6-split.md §5.1; welcome feature "ota_inapp")
 * takes the image in the app itself, through its C6 front end: no handoff, the same
 * transfer, then it restarts into the new image, which reflashes the C6 with the front
 * end it carries (one package updates both chips) and proves healthy, or the device goes
 * back to the previous pair (last_result "rolled_back", still in MODE_APP).
 *
 * A Splanc MAX (Raspberry Pi, docs/design/max-ota.md; welcome feature "ota_pull")
 * PULLS its image: the client sends only the manifest (`max-<board>-<ver>.manifest`,
 * 108 bytes — a full package works too, its image is ignored) and follows the
 * device's own download, verify, reboot into the new system once, and health check
 * by polling get_ota_status (pullUpdate below). `updateFirmware` dispatches on the
 * device, so every caller (Flash screen, agent, bridge) handles both.
 */

import type { WifiLink } from "./wifiPolicy";
import type { WelcomeMessage } from "@ledmapper/protocol";
import type { OtaStatusFlat } from "./proto";
import { BLE_UPLOAD_CHUNK_BYTES } from "./bleFrame";
import { waitsForUpdate } from "./safeStart";

export const MANIFEST_LEN = 108;

/** What the updater needs from a connection (LedMapperClient has all of it). */
export interface OtaDevice {
  readonly welcome: WelcomeMessage | null;
  /** Its connection is up; absent: as long as there is a welcome. */
  readonly isConnected?: boolean;
  getOtaStatus(): Promise<OtaStatusFlat>;
  /** The connection runs over Bluetooth: small chunks, one at a time. */
  readonly overBluetooth?: boolean;
  /** How the device is reached, and whether it is on its own Wi-Fi (updateWifiProblem). */
  updateLink(): Promise<UpdateLink>;
  otaBegin(manifest: Uint8Array, allowDowngrade?: boolean, keyEpoch?: Uint8Array, sourceUrl?: string): Promise<OtaStatusFlat>;
  /** `inflatedLen` > 0: `data` is raw deflate of that many image bytes (a device whose
   * welcome lists "ota_deflate"). */
  otaChunk(offset: number, data: Uint8Array, inflatedLen?: number): Promise<OtaStatusFlat>;
  /** otaChunk may be called again before the previous one is answered (replies are
   * matched in order): the driver then keeps OtaOptions.window chunks in flight. */
  readonly otaPipelined?: boolean;
  otaFinish(): Promise<OtaStatusFlat>;
  /** Drop a transfer that nobody finishes. */
  otaAbort?(): Promise<OtaStatusFlat>;
  /** Restart into the installed firmware, or into the updater. */
  otaReboot?(target: "TARGET_APP" | "TARGET_LOADER"): Promise<OtaStatusFlat>;
  /** One round trip (ms); rejects without an answer within `timeoutMs`. */
  ping?(timeoutMs: number): Promise<number>;
  /** Resolve on the next connection handshake whose welcome satisfies `pred`; the
   * connection must keep reconnecting while this is pending (LedMapperClient does,
   * past its cert-trust give-up). Rejects after `timeoutMs`. */
  waitForWelcome(pred: (w: WelcomeMessage) => boolean, timeoutMs: number): Promise<WelcomeMessage>;
  /** The device is restarting (or the link stopped answering): drop the current
   * socket so the reconnect starts now instead of when TCP keepalive notices the
   * half-open connection. Optional (a transport that sees the drop itself). */
  expectRestart?(): void;
}

/** What decides whether a device with an update loader may start an update. */
export interface UpdateLink {
  /** This connection runs over Bluetooth. */
  bluetooth: boolean;
  /** The device's own report: "joined" = it has an address on its stored network.
   * null: older firmware that doesn't report it. */
  wifi: WifiLink | null;
  /** The name of its stored network, when it reports one. */
  ssid?: string;
}

export interface OtaManifest {
  version: number;
  size: number;
  sha256: Uint8Array;
  flags: number;
}

export interface OtaPackage {
  manifest: Uint8Array;
  image: Uint8Array;
  info: OtaManifest;
}

export class OtaError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "OtaError";
  }
}

export type OtaPhase =
  | "handoff" // the app is restarting into the loader
  | "wait" // waiting for the device to come back on Wi-Fi (message has the seconds)
  | "transfer" // streaming the image
  | "download" // a pull device (Splanc MAX) is fetching the image itself
  | "resume" // the link dropped; resuming
  | "verify" // the loader is checking the image
  | "reboot" // booting the new app
  | "health" // waiting for it to prove healthy
  | "done"
  | "rolled_back";

export interface OtaProgress {
  phase: OtaPhase;
  sent: number;
  total: number;
  version: number;
  message?: string;
}

export interface OtaOptions {
  /** Unlocks a lamp in kiosk mode with its owner password, which this app may know. False: it
   * doesn't. Asked whenever the lamp says that it is locked: that is per connection. */
  unlock?: () => Promise<boolean>;
  /** The lamp is about to be sent to its separate updater (never called for a device that
   * updates in its app): `ssid` is the network it needs until it is done, "" if unknown. */
  onLeavingApp?: (ssid: string) => void;
  allowDowngrade?: boolean;
  onProgress?: (p: OtaProgress) => void;
  /** How long to wait for the device to come back after each restart (the app ->
   * loader handoff: a reboot, a Wi-Fi join and the TLS identity load; then the
   * loader -> new app boot). Default 180 s. */
  reconnectMs?: number;
  /** After the device answers a restart (REBOOTING / INSTALLED) it restarts ~0.4 s
   * later without closing the socket; wait this long, then drop the socket and
   * reconnect. Default 1500 ms. */
  restartSettleMs?: number;
  /** How long the new app gets to prove healthy (its own deadline is 120 s). */
  healthMs?: number;
  maxResumes?: number;
  /** How long to wait for the device after the transfer stopped (default: reconnectMs). Its
   * updater keeps what arrived and rejoins its network by itself, however long that takes. */
  resumeWaitMs?: number;
  /** Asked while waiting for the device: false ends the update with OtaError "stopped"
   * (the app has turned to another lamp). */
  stillWanted?: () => boolean;
  /** Override the chunk size (≤ the device's max_chunk). */
  chunkBytes?: number;
  /** Chunks in flight on a device that takes them pipelined (OtaDevice.otaPipelined;
   * default 4): the next chunk crosses the network while the device writes this one,
   * instead of one round trip per chunk. The device answers in order; an out_of_order
   * reply (one went missing) drains the rest and resumes from where it says. */
  window?: number;
  /** Raw-deflate `data` (default: CompressionStream("deflate-raw") where the runtime has
   * it). Used only with a device whose welcome lists "ota_deflate"; `null` sends plain. */
  deflateRaw?: ((data: Uint8Array) => Promise<Uint8Array>) | null;
  /** The newest signed key-epoch record (80 B, docs/design/ota.md "Key rotation") —
   * how a key revocation reaches devices. Sent with every ota_begin. */
  keyEpoch?: Uint8Array;
  /** Return once the outcome is known instead of throwing on a rollback. */
  expectHealthy?: boolean;
  /** Pull devices: fetch the image from this URL instead of the release (dev / LAN). */
  sourceUrl?: string;
  /** Pull devices: the whole update — download, import, reboot, health (default 30 min). */
  pullMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface OtaResult {
  version: number;
  outcome: "ok" | "rolled_back" | "timeout";
  resumes: number;
  final: OtaStatusFlat | null;
  transferMs: number;
}

function u32(b: Uint8Array, off: number): number {
  return (b[off]! | (b[off + 1]! << 8) | (b[off + 2]! << 16) | (b[off + 3]! << 24)) >>> 0;
}

/** The manifest's fields (the signature is the device's to check). */
export function parseManifest(m: Uint8Array): OtaManifest {
  if (m.length !== MANIFEST_LEN) throw new OtaError("bad_package", `manifest is ${m.length} bytes`);
  return { version: u32(m, 0), size: u32(m, 4), sha256: m.slice(8, 40), flags: u32(m, 40) };
}

/** A release version string as the manifest's number (1.9.0 -> 1009000). */
export function versionNumber(v: string): number | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  if (!m) return null;
  const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (min > 999 || pat > 999) return null;
  return maj * 1_000_000 + min * 1_000 + pat;
}

/** Split an `.ota` package; checks the image length against the manifest (the
 * digest and signature are verified by the device). */
export function splitPackage(pkg: Uint8Array): OtaPackage {
  if (pkg.length <= MANIFEST_LEN) throw new OtaError("bad_package", "package too short");
  const manifest = pkg.slice(0, MANIFEST_LEN);
  const image = pkg.subarray(MANIFEST_LEN);
  const info = parseManifest(manifest);
  if (info.size !== image.length) throw new OtaError("bad_package", "image length doesn't match the manifest");
  return { manifest, image, info };
}

export function inLoader(w: WelcomeMessage | null): boolean {
  const ota = (w as unknown as { ota?: { mode?: string } } | null)?.ota;
  return ota?.mode === "MODE_LOADER";
}

/** It answers only the update protocol: in its updater, or a P4 that couldn't start normally. */
export function onlyUpdates(w: WelcomeMessage | null): boolean {
  return inLoader(w) || waitsForUpdate(w);
}

/** Why the lamp is in its updater (firmware/ota boot.rs Reason::code), "" when it isn't. */
export function loaderReason(w: WelcomeMessage | null): string {
  const ota = (w as unknown as { ota?: { mode?: string; loaderReason?: string } } | null)?.ota;
  return ota?.mode === "MODE_LOADER" ? (ota.loaderReason ?? "") : "";
}

/** The updater holds a whole firmware it can start: nothing of an update has been written
 * over it, and it wasn't rolled back (the updater refuses to start one that was). */
export function canStartInstalled(w: WelcomeMessage | null): boolean {
  return ["update", "requested", "crash_loop"].includes(loaderReason(w));
}

/** The version of the installed firmware, "" when the lamp doesn't say. A lamp in its updater
 * runs the updater: its fwVersion is that one's, and ota.app_version is the firmware's. */
export function installedVersion(w: WelcomeMessage | null): string {
  if (!inLoader(w)) return w?.fwVersion ?? "";
  const v = (w as unknown as { ota?: { appVersion?: number } } | null)?.ota?.appVersion ?? 0;
  return v > 0 ? `${Math.floor(v / 1_000_000)}.${Math.floor(v / 1000) % 1000}.${v % 1000}` : "";
}

/** Why the lamp is in its updater, and what gets it out, for the update sheet. `newest`: the
 * firmware installed on it is the newest version there is. */
export function updaterText(name: string, w: WelcomeMessage | null, newest = false): string {
  const install = "Install firmware over Wi-Fi to bring it back; its settings are kept.";
  switch (loaderReason(w)) {
    case "crash_loop":
      return (
        `${name} is in its updater because its firmware kept crashing right after it started. ` +
        (newest
          ? "It already has the newest version: start it once more, or install it again over Wi-Fi."
          : "Install the newest version over Wi-Fi, or start the installed firmware once more.")
      );
    case "update":
    case "requested":
      return `${name} is waiting in its updater. Update it over Wi-Fi, or start the installed firmware again.`;
    case "incomplete":
      return `${name} is in its updater: its last update stopped halfway. Update it over Wi-Fi to finish; its settings are kept.`;
    case "rolled_back":
      return `${name} is in its updater because its new firmware didn't start correctly. ${install}`;
    default:
      return `${name} is in its updater. ${install}`;
  }
}

/** How long the started firmware must stay up: it counts itself healthy after 20 s, and a
 * restart before that sends the lamp back to its updater (firmware/ota boot.rs). */
const START_WATCH_MS = 30_000;

/** From the updater: start the firmware that is installed, without an update, and watch that
 * it stays up. Throws OtaError "no_app" (nothing it can start) or "back_in_updater". */
export async function startInstalled(
  dev: OtaDevice,
  opts: Pick<OtaOptions, "reconnectMs" | "restartSettleMs" | "stillWanted" | "sleep"> & { onStatus?: (text: string) => void } = {},
): Promise<void> {
  const reconnectMs = opts.reconnectMs ?? 180_000;
  const sleep = opts.sleep ?? defaultSleep;
  const say = (what: string) => (sec: number) => opts.onStatus?.(`${what} (${sec} s)`);
  const backInUpdater = (): never => {
    throw new OtaError("back_in_updater", "The firmware didn't stay up: the lamp is back in its updater. Install firmware over Wi-Fi to bring it back.");
  };
  const lost = "The lamp didn't come back on Wi-Fi. Make sure it is switched on and its Wi-Fi network works, then connect to it again.";
  if (!dev.otaReboot) throw new OtaError("unsupported", "This connection can't start the lamp's firmware.");
  opts.onStatus?.("Starting the firmware…");
  const back = dev.waitForWelcome(() => true, reconnectMs);
  try {
    const st = await dev.otaReboot("TARGET_APP");
    if (failed(st)) {
      throw new OtaError(st.error, "The lamp has no firmware it can start. Install one over Wi-Fi; its settings are kept.");
    }
  } catch (e) {
    if (e instanceof OtaError) {
      back.catch(() => undefined);
      throw e;
    }
    // The answer was lost: the lamp may be restarting already. What comes back tells.
  }
  if (dev.expectRestart) {
    await sleep(opts.restartSettleMs ?? 1500);
    dev.expectRestart();
  }
  let w = await awaitDevice(dev, () => true, reconnectMs, say("Waiting for the lamp"), "reboot_timeout", lost, back, opts.stillWanted);
  if (inLoader(w)) backInUpdater();
  for (let up = 0; up < START_WATCH_MS; up += 1000) {
    opts.onStatus?.(`Checking that it keeps running (${Math.round(up / 1000)} s)`);
    await sleep(1000);
    if (dev.welcome) w = dev.welcome;
    else w = await awaitDevice(dev, () => true, reconnectMs, say("Waiting for the lamp"), "reboot_timeout", lost, undefined, opts.stillWanted);
    if (inLoader(w)) backInUpdater();
  }
}

/** What a look at the lamp's Wi-Fi before an update found (checkWifi). */
export interface WifiCheck {
  asked: number;
  /** Questions without an answer in time. */
  missed: number;
  /** The connection broke off, or the lamp left its network. */
  dropped: boolean;
}

export const WIFI_CHECK_MS = 30_000;
/** An answer later than this counts as missing. */
export const WIFI_ANSWER_MS = 3000;

/** Ask the lamp once a second for WIFI_CHECK_MS. The update takes about two minutes over the
 * same Wi-Fi, and its updater has nothing else. Stops early when `skip` says so (null). */
export async function checkWifi(
  dev: OtaDevice,
  opts: { ms?: number; skip?: () => boolean; onTick?: (msLeft: number) => void; now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<WifiCheck | null> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? defaultSleep;
  const end = now() + (opts.ms ?? WIFI_CHECK_MS);
  const r: WifiCheck = { asked: 0, missed: 0, dropped: false };
  const session = dev.welcome;
  while (now() < end) {
    if (opts.skip?.()) return null;
    opts.onTick?.(end - now());
    const t0 = now();
    r.asked++;
    try {
      await dev.ping!(WIFI_ANSWER_MS);
    } catch {
      r.missed++;
    }
    if (dev.welcome !== session) {
      r.dropped = true; // no need to ask on
      break;
    }
    await sleep(Math.max(0, 1000 - (now() - t0)));
  }
  if (opts.skip?.()) return null;
  if (!r.dropped) {
    const link = await dev.updateLink().catch(() => null);
    if (link?.wifi && link.wifi !== "joined") r.dropped = true;
  }
  return r;
}

/** What to tell the user when the lamp's Wi-Fi isn't steady, or null when it is. */
export function unsteadyWifiText(r: WifiCheck, ssid: string): string | null {
  if (!r.dropped && r.missed === 0) return null;
  const found = r.dropped ? "The connection to the lamp broke off" : `The lamp didn't answer in time in ${r.missed} of ${r.asked} checks`;
  return (
    `${found}. An update needs about two minutes of good Wi-Fi. ` +
    `If it stops halfway, the lamp stays dark until ${ssid ? `it is back on “${ssid}”` : "it is back on its network"} and the update has finished.`
  );
}

export const IMPROVE_WIFI_TEXT =
  "What helps: move the lamp and this device closer to the router, away from metal and thick walls, " +
  "and wait until nobody else is streaming or downloading a lot.";

/** Shown wherever an update can be started, and while it runs. */
export function keepPoweredText(board: DeviceBoard): string {
  const takes = board === "max" ? "5 to 15 minutes" : "about 2 minutes";
  return `Keep the lamp switched on until the update is done. It usually takes ${takes}.`;
}

/** The button on the page of a lamp with an unfinished update (deviceSheet.ts). */
export const BRING_BACK_LABEL = "How to bring it back";

/** Before the update: what to do if the lamp doesn't come back, and where. */
export const IF_LOST_TEXT =
  `If the lamp doesn't come back, open it under Devices and choose “${BRING_BACK_LABEL}”. Have the name and password ` +
  "of its Wi-Fi network at hand: without them, a lamp whose Wi-Fi is gone may need a USB cable.";

/** A lamp that works on this version or a newer one takes nothing older over the air. */
const ONE_WAY_SINCE = 1_020_000;

/** Before the update: it can't be undone over the air (null: it can, or the lamp is past that). */
export function oneWayText(installed: string, offered: string): string | null {
  const from = versionNumber(installed);
  if (from === null || from >= ONE_WAY_SINCE || (versionNumber(offered) ?? 0) < ONE_WAY_SINCE) return null;
  return `There is no way back to ${installed} over Wi-Fi or Bluetooth afterwards, only with a USB cable.`;
}

/**
 * Why an update must not start on this link, or null when it may.
 *
 * Once the update has started, the C6's update loader can be reached over the stored Wi-Fi
 * only (it has no Bluetooth), and its app slot is partly rewritten. If that Wi-Fi doesn't
 * work, an interrupted update leaves a lamp nobody can reach without a cable. So the lamp
 * has to be on that Wi-Fi now, and this connection has to run over it.
 *
 * `waiting`: a P4 that only waits for an update (safeStart.ts waitsForUpdate). It takes the
 * update where it is and has nothing to lose, so Bluetooth will do, slow as it is.
 */
export function updateWifiProblem(link: UpdateLink, waiting = false): string | null {
  if (waiting && link.bluetooth) return null;
  if (link.wifi === "unprovisioned") {
    return (
      "This lamp has no Wi-Fi network set up, and an update needs one. Set up its Wi-Fi over Bluetooth, connect to it " +
      "over Wi-Fi, then start the update."
    );
  }
  // Before the Bluetooth text: a lamp whose network is gone can only be reached over Bluetooth,
  // so "connect to it over Wi-Fi" alone wouldn't get anyone further.
  if (link.wifi !== null && link.wifi !== "joined") {
    return (
      `The lamp isn't connected to its Wi-Fi network${link.ssid ? ` "${link.ssid}"` : ""}, and an update needs that. ` +
      "Switch that network on, or set the lamp up with another one. Then connect to the lamp over Wi-Fi and start the update."
    );
  }
  if (link.bluetooth) {
    return (
      "You're connected over Bluetooth. An update needs Wi-Fi: connect to the lamp over Wi-Fi, " +
      "then start the update."
    );
  }
  return null;
}

/** The offer of a version, to a lamp that may be locked. */
async function unlockedBegin(dev: OtaDevice, manifest: Uint8Array, opts: OtaOptions, sourceUrl?: string): Promise<OtaStatusFlat> {
  const begin = (): Promise<OtaStatusFlat> => dev.otaBegin(manifest, opts.allowDowngrade ?? false, opts.keyEpoch, sourceUrl);
  try {
    return await begin();
  } catch (e) {
    if ((e as { code?: string } | null)?.code !== "kiosk_locked") throw e;
    if (!(await opts.unlock?.())) {
      throw new OtaError("kiosk_locked", "This lamp is in kiosk mode, and this app doesn't have its password. Start the update on the phone or computer that set up kiosk mode, or unlock the lamp first: its details show how. Nothing was changed.");
    }
    return begin();
  }
}

function failed(st: OtaStatusFlat): boolean {
  return st.state === "STATE_FAILED";
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** What a user can do when the device doesn't come back — shown with every timeout. */
export const RECOVERY_TEXT =
  "If it is in its updater (recovery mode), reload this page and reconnect to it, then press " +
  "Update over Wi-Fi again — that works from the updater.";

/** …and, when the stored network itself is gone, what lets an updater without Bluetooth
 * finish (measured on 1.19.5: it joins within about a minute and resumes). */
export const SAME_NETWORK_TEXT =
  "If its Wi-Fi network is gone, set up a 2.4 GHz network (WPA2) with exactly the same name and password: " +
  "the lamp joins it, usually within a minute or two, and the update can continue.";

/** …and when the update never started (the handoff): the updater gives the device
 * back by itself (loader idle timeout for reason "update", firmware/ota boot.rs). */
const HANDOFF_RECOVERY_TEXT =
  `${RECOVERY_TEXT} If you leave it, an updater that was never sent the update returns to ` +
  "the current firmware by itself within 5 minutes.";

/** …and mid-transfer: a started update keeps the device in its updater (the app slot
 * is partly rewritten) until an update completes. */
const TRANSFER_RECOVERY_TEXT =
  `${RECOVERY_TEXT} It stays in its updater until an update completes; its settings are kept.`;

/** The same over Bluetooth, on a lamp that takes the update where it is. */
const BLE_RECOVERY_TEXT =
  "Stay near the lamp, connect to it over Bluetooth again and start the update again. Its settings are kept.";

/** How long the rest takes at the speed measured so far, once there is enough to go by. */
export function timeLeftText(sent: number, left: number, ms: number): string {
  if (ms < 10_000 || sent <= 0 || left <= 0) return "";
  const min = Math.ceil((left / sent) * (ms / 60_000));
  return min <= 1 ? "less than a minute left" : `about ${min} minutes left`;
}

/** Wait for the device's next handshake (`pred`), reporting the elapsed seconds once
 * a second so the UI never shows a silent spinner. A timeout becomes an OtaError
 * with `code` and the user-facing `text`. */
async function awaitDevice(
  dev: OtaDevice,
  pred: (w: WelcomeMessage) => boolean,
  timeoutMs: number,
  tick: (seconds: number) => void,
  code: string,
  text: string,
  pending?: Promise<WelcomeMessage>,
  stillWanted?: () => boolean,
): Promise<WelcomeMessage> {
  const t0 = Date.now();
  let stop: (e: Error) => void = () => undefined;
  const stopped = new Promise<never>((_, reject) => (stop = reject));
  const iv = setInterval(() => {
    if (stillWanted && !stillWanted()) return stop(new OtaError("stopped", "The app turned to another lamp, so it stopped waiting for this one."));
    tick(Math.round((Date.now() - t0) / 1000));
  }, 1000);
  try {
    return await Promise.race([pending ?? dev.waitForWelcome(pred, timeoutMs), stopped]);
  } catch (e) {
    if (e instanceof OtaError) throw e;
    throw new OtaError(code, `${text} (waited ${Math.round(timeoutMs / 1000)} s)`);
  } finally {
    clearInterval(iv);
  }
}

const connected = (dev: OtaDevice): boolean => dev.welcome !== null && dev.isConnected !== false;

/** The device, connected: at once, or when its connection is back (it reconnects by itself). For
 * the time before an update starts, when a drop must not end it. */
export async function awaitConnected(
  dev: OtaDevice,
  opts: { timeoutMs?: number; onWait?: (text: string) => void; stillWanted?: () => boolean } = {},
): Promise<WelcomeMessage> {
  if (dev.welcome && connected(dev)) return dev.welcome;
  opts.onWait?.("Waiting for the lamp to reconnect…");
  return awaitDevice(dev, () => true, opts.timeoutMs ?? 180_000,
    (sec) => opts.onWait?.(`Waiting for the lamp to reconnect (${sec} s)`),
    "not_connected", "The lamp's connection didn't come back, so the update didn't start. Nothing was changed.", undefined, opts.stillWanted);
}

/** How often a question before the update is asked while the connection keeps dropping, and how
 * often one that gets no answer over a connection that looks open. */
const MAX_ASKS = 5;
const MAX_UNANSWERED = 2;

/** A request that got no reply in time (the link stalled; the socket may still
 * look open) — as opposed to one that failed because the socket closed. */
export function timedOut(e: unknown): boolean {
  return e instanceof Error && (e.name === "RequestTimeoutError" || /timed out/i.test(e.message));
}

/** Refusal "loader_unproven": no usable updater is in place (net/loaderWrite.ts puts one there). */
export const LOADER_UNPROVEN_TEXT =
  "Finish preparing this lamp first. Its updater, which installs new firmware, isn't ready yet. The lamp keeps running meanwhile.";
/** The lamp starts a newly written updater once before it relies on it: 8.0 s without light, measured on four C6 boards. */
export const PROVING_TEXT = "Checking the lamp's new updater. The light goes off for about 8 seconds.";

/** What the user reads for a lamp's refusal (OtaStatus.error); refusalText has a
 * sentence for every other code. */
export const OTA_REFUSALS: Readonly<Record<string, string>> = {
  loader_unproven: LOADER_UNPROVEN_TEXT,
  downgrade:
    "The lamp didn't take this version because it's older than the one it has. Its firmware is unchanged. " +
    "Choose another version, or install this one with a USB cable.",
  // An ESP32-P4 lamp (firmware 1.20.0+) offered firmware that can't update its radio chip.
  radio_layout: "This lamp can't go back to a version before 1.19.4.",
  security_floor:
    "This version is too old for the lamp. Once a lamp works on 1.20.0 or newer, it takes nothing older than 1.20.0 " +
    "over Wi-Fi or Bluetooth. Its firmware is unchanged. Pick 1.20.0 or newer, or install this version with a USB cable.",
};

/** The lamp didn't take the version. Newer firmware may refuse with a code this app doesn't
 * know yet: the user still learns what to do, and the code is there to report. */
export function refusalText(error: string): string {
  return OTA_REFUSALS[error] ?? `The lamp refused this version${codeNote(error)}. Pick a newer one, or tell us the code.`;
}

/** It took the version, but the update ended on the way. */
function brokenOffText(error: string): string {
  return OTA_REFUSALS[error] ?? `The lamp stopped the update${codeNote(error)}. Try again. If it happens again, tell us the code.`;
}

function codeNote(error: string): string {
  return ` (code ${error || "unknown"})`;
}

/** How many times the app is asked to restart into the updater before giving up
 * (it can come back as the app: a restart that didn't take, or the updater's idle
 * return). */
const MAX_HANDOFFS = 3;

/** A device that downloads its own image (Splanc MAX: welcome feature "ota_pull"). */
export function pullsImage(w: WelcomeMessage | null): boolean {
  return ((w?.features as string[] | undefined) ?? []).includes("ota_pull");
}

/** A device that takes its image in the app, without a loader (the ESP32-P4 player:
 * welcome feature "ota_inapp"). */
export function updatesInApp(w: WelcomeMessage | null): boolean {
  return ((w?.features as string[] | undefined) ?? []).includes("ota_inapp");
}

/** The kind of player, as far as firmware packages are concerned (the board its
 * signed manifest must name: firmware/ota/src/manifest.rs). */
export type DeviceBoard = "esp32c6" | "esp32p4" | "max";

/** Manifest board ids (flags bits 24..31). */
export const MANIFEST_BOARD_C6 = 0;
export const MANIFEST_BOARD_P4 = 16;

const BOARD_LABEL: Record<DeviceBoard, string> = { esp32c6: "ESP32-C6", esp32p4: "ESP32-P4", max: "Splanc MAX" };

export function boardLabel(b: DeviceBoard): string {
  return BOARD_LABEL[b];
}

/** The connected device's board, from its welcome: "ota_pull" = a Splanc MAX,
 * "ota_inapp" = an ESP32-P4 player, otherwise an ESP32-C6 player. */
export function deviceBoard(w: WelcomeMessage | null | undefined): DeviceBoard {
  if (pullsImage(w ?? null)) return "max";
  if (updatesInApp(w ?? null)) return "esp32p4";
  return "esp32c6";
}

/** The board id signed into a manifest's flags (bits 24..31). */
export function manifestBoard(flags: number): number {
  return (flags >>> 24) & 0xff;
}

/** Why a package whose manifest has `flags` can't go to a device of `board`, or
 * null when it fits (0 = C6/C3, 16 = P4, 1..4 = MAX). */
export function packageBoardMismatch(flags: number, board: DeviceBoard): string | null {
  const b = manifestBoard(flags);
  const fits = board === "esp32p4" ? b === MANIFEST_BOARD_P4 : board === "esp32c6" ? b === MANIFEST_BOARD_C6 : b >= 1 && b <= 4;
  if (fits) return null;
  const pkgBoard =
    b === MANIFEST_BOARD_P4 ? "ESP32-P4" : b === MANIFEST_BOARD_C6 ? "ESP32-C6" : b <= 4 ? "Splanc MAX" : `board ${b}`;
  return `This firmware is for the ${pkgBoard}, but the connected device is the ${boardLabel(board)}: nothing was sent.`;
}

/** The release asset holding a pull device's manifest (`board` from ota_status.board). */
export function maxManifestAsset(board: string, version: string): string {
  const v = version.replace(/^v/, "");
  return `max-${board}-${v}.manifest`;
}

/** Install `pkg` on `dev`. Throws OtaError with the device's refusal code. A pull
 * device takes just the manifest (the first 108 bytes of `pkg`). */
export async function updateFirmware(dev: OtaDevice, pkg: Uint8Array, opts: OtaOptions = {}): Promise<OtaResult> {
  // Never send a package built for another board (the device would refuse it
  // too — the board is signed into the manifest — but only after the transfer).
  if (pkg.length >= MANIFEST_LEN) {
    const wrong = packageBoardMismatch(parseManifest(pkg.slice(0, MANIFEST_LEN)).flags, deviceBoard(dev.welcome));
    if (wrong) throw new OtaError("wrong_board", wrong);
  }
  if (pullsImage(dev.welcome)) {
    if (pkg.length < MANIFEST_LEN) throw new OtaError("bad_package", "package too short");
    return pullUpdate(dev, pkg.slice(0, MANIFEST_LEN), opts);
  }
  const { manifest, image, info } = splitPackage(pkg);
  const sleep = opts.sleep ?? defaultSleep;
  const reconnectMs = opts.reconnectMs ?? 180_000;
  const resumeWaitMs = opts.resumeWaitMs ?? reconnectMs;
  const settleMs = opts.restartSettleMs ?? 1500;
  const total = info.size;
  const report = (phase: OtaPhase, sent: number, message?: string): void =>
    opts.onProgress?.({ phase, sent, total, version: info.version, ...(message ? { message } : {}) });
  const waiting = (what: string, sent: number) => (sec: number) =>
    report("wait", sent, `${what} (${sec} s)`);
  /** The device answered a restart: let the reply land, then drop the (about to be
   * half-open) socket so the reconnect starts now. */
  const restarting = async (): Promise<void> => {
    if (!dev.expectRestart) return;
    await sleep(settleMs);
    dev.expectRestart();
  };
  let handoffs = 0;
  const inApp = updatesInApp(dev.welcome);
  const lostText = dev.overBluetooth ? BLE_RECOVERY_TEXT : inApp ? TRANSFER_RECOVERY_TEXT : `${TRANSFER_RECOVERY_TEXT} ${SAME_NETWORK_TEXT}`;

  /** From the app: ask it to restart into the loader and wait for the loader. An
   * in-app device takes the image where it is. */
  const handoff = async (): Promise<void> => {
    let unanswered = 0;
    /** Asked again when the connection drops meanwhile: the update hasn't started yet. */
    const ask = async <T>(question: () => Promise<T>): Promise<T> => {
      for (let n = 1; ; n++) {
        await awaitConnected(dev, {
          timeoutMs: reconnectMs,
          onWait: (text) => report("wait", 0, text),
          ...(opts.stillWanted ? { stillWanted: opts.stillWanted } : {}),
        });
        try {
          return await question();
        } catch (e) {
          if (n >= MAX_ASKS) throw e;
          if (timedOut(e) && dev.expectRestart && ++unanswered < MAX_UNANSWERED) dev.expectRestart();
          else if (connected(dev)) throw e;
        }
      }
    };
    if (inLoader(dev.welcome)) return;
    const st = await ask(() => dev.getOtaStatus());
    if (inLoader(dev.welcome)) return; // it came back there
    if (st.error === "legacy_layout") {
      throw new OtaError("legacy_layout", "This device needs a one-time USB update before it can update over Wi-Fi.");
    }
    // A device that updates in its app keeps running it until the image is complete, whatever the
    // network does; but in normal operation Bluetooth is far too slow for it.
    if (inApp && (!dev.overBluetooth || waitsForUpdate(dev.welcome))) return;
    // Here, so that no way to start an update can skip it (the app, the agent, the bridge).
    let link: UpdateLink;
    try {
      link = await ask(() => dev.updateLink());
    } catch (e) {
      if (e instanceof OtaError) throw e;
      throw new OtaError("needs_wifi", `The lamp didn't say whether its Wi-Fi works, so the update didn't start. Try again. (${String(e)})`);
    }
    const problem = updateWifiProblem(link);
    if (problem) throw new OtaError("needs_wifi", `${problem} Nothing was changed.`);
    opts.onLeavingApp?.(link.ssid ?? "");
    for (;;) {
      if (++handoffs > MAX_HANDOFFS) {
        throw new OtaError(
          "back_in_app",
          "The device keeps coming back running its current firmware instead of its updater, so the " +
            "update didn't start. Nothing was changed; try again.",
        );
      }
      report("handoff", 0, "Restarting into the updater…");
      // Registered BEFORE the offer: from here the connection keeps reconnecting.
      const back = dev.waitForWelcome(() => true, reconnectMs);
      let r: OtaStatusFlat;
      try {
        r = await unlockedBegin(dev, manifest, opts);
      } catch (e) {
        if (e instanceof OtaError) {
          back.catch(() => undefined);
          throw e;
        }
        // The reply was lost (the app may already be restarting): find out from
        // whatever comes back.
        report("handoff", 0, `No answer to the update offer (${String(e)}); waiting for the device…`);
        if (timedOut(e)) dev.expectRestart?.();
        const w = await awaitDevice(dev, () => true, reconnectMs, waiting("Waiting for the device", 0),
          "handoff_timeout", `The device didn't come back on Wi-Fi. ${HANDOFF_RECOVERY_TEXT}`, back);
        if (inLoader(w)) return;
        continue;
      }
      if (failed(r)) {
        back.catch(() => undefined);
        throw new OtaError(r.error, refusalText(r.error));
      }
      if (r.error === "proving_loader") {
        // It visits its new updater and comes back to the app by itself; then the same offer
        // again. Its updater may answer during the visit: that isn't the moment to send.
        back.catch(() => undefined);
        const inFirmware = dev.waitForWelcome((w) => !inLoader(w), reconnectMs);
        report("handoff", 0, PROVING_TEXT);
        await restarting();
        await awaitDevice(dev, () => true, reconnectMs, waiting("Checking the lamp's updater", 0),
          "handoff_timeout", `The device didn't come back from checking its updater. ${HANDOFF_RECOVERY_TEXT}`, inFirmware);
        continue;
      }
      await restarting();
      const w = await awaitDevice(dev, () => true, reconnectMs, waiting("Waiting for the updater", 0),
        "handoff_timeout", `The device didn't come back in its updater. ${HANDOFF_RECOVERY_TEXT}`, back);
      if (inLoader(w)) return;
      report("handoff", 0, "The device came back running its current firmware; asking it again…");
    }
  };

  await handoff();

  const t0 = Date.now();
  let resumes = 0;
  /** Resumes since a byte last arrived: only these count against maxResumes. */
  let stuck = 0;
  let furthest = 0;
  let offset = -1;
  let chunk = 4096;
  for (;;) {
    try {
      if (offset < 0) {
        const st = await unlockedBegin(dev, manifest, opts);
        if (failed(st)) throw new OtaError(st.error, refusalText(st.error));
        offset = st.offset;
        chunk = Math.min(opts.chunkBytes ?? st.maxChunk ?? 4096, st.maxChunk || 4096);
        // Older lamps report 4096 over Bluetooth too, and drop a frame that big unanswered.
        if (dev.overBluetooth) chunk = Math.min(chunk, BLE_UPLOAD_CHUNK_BYTES);
        report("transfer", offset);
      }
      // Pipelined by default only where it pays: a device whose welcome says so
      // ("ota_pipeline": a P4 behind its front end's big TCP windows; 4 in flight there:
      // 105 s -> 77 s for a P4 package). Into a standalone C6's 4 KB receive window,
      // chunks in flight just queue (measured: no faster, replies up to 6 s late).
      // ...and only where the lamp takes big TLS records ("tls_rx16k"). Chunks in flight
      // are queued bytes, and a browser whose socket backs up (a slow or lossy link)
      // merges queued messages into one TLS record of up to 16 KB. A C6 drops a record
      // over 6 KB: four 4 KB chunks in one record wedged the session (the ota_status
      // timeout) and two or three closed it ("socket closed"), on the P4's front end.
      const deflt = !dev.overBluetooth && hasFeature(dev.welcome, "ota_pipeline") && hasFeature(dev.welcome, "tls_rx16k") ? 4 : 1;
      const window = dev.otaPipelined ? Math.max(1, Math.floor(opts.window ?? deflt)) : 1;
      const flight: Promise<OtaStatusFlat>[] = [];
      let next = offset;
      const cut = chunker(image, chunk, hasFeature(dev.welcome, "ota_deflate") ? (opts.deflateRaw ?? defaultDeflateRaw()) : null);
      try {
        while (offset < total) {
          while (next < total && flight.length < window) {
            const c = await cut(next);
            const end = next + c.len;
            const p = c.inflatedLen ? dev.otaChunk(next, c.data, c.inflatedLen) : dev.otaChunk(next, c.data);
            p.catch(() => undefined); // awaited in order below; a later one may fail first
            flight.push(p);
            next = end;
          }
          const st = await flight.shift()!;
          if (failed(st) && st.error !== "out_of_order") throw new OtaError(st.error, brokenOffText(st.error));
          if (failed(st)) {
            // The device wants st.offset: what's still in flight follows the gap and is
            // refused too. Let it drain, then go on from there.
            await Promise.allSettled(flight.splice(0));
            next = st.offset;
          }
          offset = st.offset;
          report("transfer", offset);
        }
      } finally {
        // On a throw (a dropped link: the resume below), don't leave replies hanging.
        flight.splice(0);
      }
      break;
    } catch (e) {
      if (e instanceof OtaError) throw e;
      resumes++;
      stuck = offset > furthest ? 1 : stuck + 1;
      furthest = Math.max(furthest, offset);
      if (stuck > (opts.maxResumes ?? 8)) throw new OtaError("link", `Gave up after ${stuck - 1} resumes: ${String(e)}`);
      const at = furthest;
      report("resume", at, String(e));
      // Failing again and again with nothing sent: don't hammer the lamp.
      if (stuck > 1) await sleep(Math.min(10_000, 1000 * stuck));
      // A link that stopped answering (a timed-out chunk, socket still open — or
      // half-open under a device that reset): drop it and resume on a FRESH
      // connection; a late reply on the old one would otherwise be taken as the
      // answer to the next request. A socket that closed reconnects by itself.
      let w = dev.welcome;
      if (timedOut(e) && dev.expectRestart) {
        const back = dev.waitForWelcome(() => true, resumeWaitMs);
        dev.expectRestart();
        w = await awaitDevice(dev, () => true, resumeWaitMs, waiting("Reconnecting to the updater", at),
          "resume_timeout", `Lost the connection to the updater mid-transfer. ${lostText}`, back, opts.stillWanted);
      } else if (!w) {
        w = await awaitDevice(dev, () => true, resumeWaitMs, waiting("Reconnecting to the updater", at),
          "resume_timeout", `Lost the connection to the updater mid-transfer. ${lostText}`, undefined, opts.stillWanted);
      }
      // The updater gave the device back to its app (nothing was left installed):
      // hand it over again and start the transfer over. (An in-app device resumes
      // from the offset its ota_begin reports.)
      if (!inApp && !inLoader(w)) await handoff();
      offset = -1;
    }
  }
  const transferMs = Date.now() - t0;

  report("verify", total, "Verifying…");
  // A P4 whose new Wi-Fi chip firmware doesn't start puts the previous one back by itself, a
  // few minutes without a network (docs/design/c6-sdio-dfu.md §2.4): wait well past that.
  const restartMs = opts.reconnectMs ?? (inApp ? 360_000 : 180_000);
  const backAfterInstall = dev.waitForWelcome(() => true, restartMs);
  let installed = true;
  try {
    const fin = await dev.otaFinish();
    if (fin.state !== "STATE_INSTALLED") {
      backAfterInstall.catch(() => undefined);
      throw new OtaError(fin.error || "not_installed", refusalText(fin.error));
    }
  } catch (e) {
    if (e instanceof OtaError) throw e;
    // The verify reply was lost: the health check below finds out what happened.
    installed = false;
    dev.expectRestart?.();
  }
  report("reboot", total, "Starting the new firmware…");
  if (installed) await restarting();
  await awaitDevice(dev, () => true, restartMs, waiting("Waiting for the new firmware", total),
    "reboot_timeout",
    `The image was sent and verified, but the device didn't come back ${dev.overBluetooth ? "over Bluetooth" : "on Wi-Fi"} after restarting into it. ` +
      (inApp ? "It keeps trying and may still come back by itself: leave it switched on. " : "") +
      "Reload this page and reconnect to check which version it runs.",
    backAfterInstall);

  // The new app boots pending verify and proves itself healthy, or rolls back.
  report("health", total, "Checking the new firmware is healthy…");
  const tHealth = Date.now();
  const deadline = tHealth + (opts.healthMs ?? 240_000);
  let final: OtaStatusFlat | null = null;
  let outcome: OtaResult["outcome"] = "timeout";
  while (Date.now() < deadline) {
    try {
      if (!dev.welcome) {
        await awaitDevice(dev, () => true, Math.max(1000, deadline - Date.now()),
          waiting("Waiting for the new firmware", total), "health_timeout", "", undefined);
      }
      const st = await dev.getOtaStatus();
      // An in-app updater (a P4) is judged on its own replies only. While it reboots,
      // reflashes its C6 or brings the link up, its C6 front end answers get_ota_status
      // with the C6's own status (relay_main.cpp), whose last_result is the C6's history,
      // not this install's: a stale "rolled_back" there once failed good P4 updates.
      if (inApp && !fromInAppUpdater(st)) {
        report("health", total, `Checking the new firmware is healthy (${Math.round((Date.now() - tHealth) / 1000)} s)…`);
        await sleep(3000);
        continue;
      }
      final = st;
      // A loader device rolls back into its loader; an in-app one into the previous
      // image, which says so.
      if ((final.mode === "MODE_LOADER" || inApp) && final.lastResult === "rolled_back") {
        outcome = "rolled_back";
        break;
      }
      if (final.mode === "MODE_APP" && final.lastResult === "ok" && final.appVersion === info.version) {
        outcome = "ok";
        break;
      }
      report("health", total, `Checking the new firmware is healthy (${Math.round((Date.now() - tHealth) / 1000)} s)…`);
    } catch {
      // Rebooting (a rollback restarts it) or the link stopped answering: reconnect.
      if (dev.welcome) dev.expectRestart?.();
    }
    await sleep(3000);
  }
  // The window ended without a verdict, but the updater itself answered with another
  // version than the one installed: it runs the previous image.
  if (outcome === "timeout" && inApp && final && final.appVersion !== 0 && final.appVersion !== info.version) {
    outcome = "rolled_back";
  }
  report(outcome === "ok" ? "done" : "rolled_back", total, outcome);
  if ((opts.expectHealthy ?? true) && outcome !== "ok") {
    throw new OtaError(
      outcome,
      outcome === "rolled_back"
        ? rollbackMessage(inApp, final?.mode === "MODE_APP" ? final.loaderReason : "")
        : final?.mode === "MODE_APP" && final.appVersion === info.version && final.lastResult === "installed"
          ? "The new firmware is running, but the lamp hasn't confirmed it. Switch the lamp off and on once, then leave it on for a minute."
          : "The device didn't confirm the new firmware in time. Reload this page and reconnect to check which version it runs.",
    );
  }
  return { version: info.version, outcome, resumes, final, transferMs };
}

/** Why an in-app updater (the P4) rolled an install back: ota_status.loader_reason after
 * it (firmware/player_app/p4_health.h). Older firmware leaves it empty. */
const ROLLBACK_REASONS: Record<string, string> = {
  render: "it stopped rendering frames",
  c6_link: "its Wi-Fi chip (the C6 front end) never answered on the internal link",
  c6_quiet: "its Wi-Fi chip (the C6 front end) stopped answering on the internal link",
  unhealthy: "it didn't pass its health check in time",
  panic: "it crashed (panic)",
  task_wdt: "a task hung (task watchdog)",
  int_wdt: "an interrupt hung (interrupt watchdog)",
  watchdog: "it hung past its health deadline (watchdog)",
  brownout: "the power supply browned out",
  reset: "it was reset or unplugged before it proved healthy",
};

/** The error for a rolled-back install: what the device says went wrong, when it says,
 * and what to send us. `reason` is ota_status.loader_reason read in the app after the
 * rollback ("" when the device doesn't report one). */
export function rollbackMessage(inApp: boolean, reason: string): string {
  const where = inApp ? "the device went back to its previous version" : "the device rolled back to its updater";
  const why = reason ? ROLLBACK_REASONS[reason] ?? `reason: ${reason}` : "";
  return (
    `The new firmware didn't start correctly${why ? `: ${why}` : ""}; ${where}, which keeps working. ` +
    `Please send us ${why ? "this message and " : ""}the device log (its USB serial console) from an update attempt, so we can fix it.`
  );
}

/** Whether a get_ota_status reply is an in-app updater's own (a P4's), not its C6 front
 * end's stand-in. The P4 always reports its A/B slot (slot_size > 0, ota_p4.cpp). The
 * front end answers for it while the P4 is down (relay_main.cpp) with the C6's own status:
 * the legacy single-app layout (slot_size 0, error "legacy_layout"), or, from firmware
 * 1.19.1 on, error "player_unavailable". */
export function fromInAppUpdater(st: OtaStatusFlat): boolean {
  return st.slotSize > 0 && st.error !== "legacy_layout" && st.error !== "player_unavailable";
}

/**
 * A pull device (Splanc MAX): offer the manifest, then follow the device's own
 * download -> import -> reboot into the new system ONCE -> health check, by polling
 * get_ota_status. The link may drop at any time (the Pi reboots; a phone sleeps):
 * the device carries on by itself, and this just reconnects and keeps reading.
 * Outcome "ok" = the new system proved healthy and is now the default;
 * "rolled_back" = it didn't, and the Pi is back on its old system.
 */
export async function pullUpdate(dev: OtaDevice, manifest: Uint8Array, opts: OtaOptions = {}): Promise<OtaResult> {
  const info = parseManifest(manifest);
  const sleep = opts.sleep ?? defaultSleep;
  const reconnectMs = opts.reconnectMs ?? 180_000;
  const total = info.size;
  const report = (phase: OtaPhase, sent: number, message?: string): void =>
    opts.onProgress?.({ phase, sent, total, version: info.version, ...(message ? { message } : {}) });

  const t0 = Date.now();
  const begun = await unlockedBegin(dev, manifest, opts, opts.sourceUrl);
  if (failed(begun)) throw new OtaError(begun.error, refusalText(begun.error));
  report("download", begun.offset, "The device is downloading the firmware…");

  const deadline = t0 + (opts.pullMs ?? 30 * 60_000);
  let installed = false;
  let transferMs = 0;
  let resumes = 0;
  let final: OtaStatusFlat | null = begun;
  let outcome: OtaResult["outcome"] = "timeout";
  let st: OtaStatusFlat | null = begun;
  for (;;) {
    if (st) {
      final = st;
      const mine = st.version === info.version;
      if (st.state === "STATE_FAILED" && !installed) {
        throw new OtaError(st.error || "failed", brokenOffText(st.error));
      } else if (st.state === "STATE_DOWNLOADING") {
        report("download", st.offset);
      } else if (st.state === "STATE_VERIFYING") {
        transferMs ||= Date.now() - t0;
        report("verify", total, "Verifying and installing…");
      } else if (st.state === "STATE_INSTALLED") {
        transferMs ||= Date.now() - t0;
        if (!installed) report("reboot", total, "Starting the new firmware…");
        installed = true;
      } else if (st.state === "STATE_IDLE") {
        if (st.lastResult === "ok" && st.appVersion === info.version) {
          outcome = "ok";
          break;
        }
        if (st.lastResult === "rolled_back" && (installed || mine)) {
          outcome = "rolled_back";
          break;
        }
        if (st.lastResult === "installed") {
          if (!installed) report("reboot", total);
          installed = true;
          report("health", total, "Checking the new firmware is healthy…");
        } else if (st.lastResult === "aborted") {
          throw new OtaError("aborted", "The update was cancelled on the device.");
        }
      }
    }
    if (Date.now() >= deadline) break;
    await sleep(2000);
    try {
      if (!dev.welcome) await dev.waitForWelcome(() => true, Math.max(1000, Math.min(reconnectMs, deadline - Date.now())));
      st = await dev.getOtaStatus();
    } catch {
      // rebooting (into the new system, or back to the old one) — keep reading
      resumes++;
      st = null;
    }
  }
  report(outcome === "ok" ? "done" : "rolled_back", total, outcome);
  if ((opts.expectHealthy ?? true) && outcome !== "ok") {
    throw new OtaError(
      outcome,
      outcome === "rolled_back"
        ? `The new firmware didn't start correctly; the device went back to its previous version${final?.error ? ` (${final.error})` : ""}.`
        : "The device didn't confirm the new firmware in time.",
    );
  }
  return { version: info.version, outcome, resumes, final, transferMs };
}

/** Whether a welcome lists `feature`. */
function hasFeature(w: WelcomeMessage | null, feature: string): boolean {
  return ((w as unknown as { features?: string[] } | null)?.features ?? []).includes(feature);
}

/** The image bytes a chunk at an offset carries: `data` on the wire, `len` image bytes. */
interface Cut {
  data: Uint8Array;
  len: number;
  inflatedLen?: number;
}

/** Slices to compress, largest first: as much of the image as fits one wire chunk
 * compressed. On a P4 image (its first MB barely compresses) this sends ~22% fewer bytes,
 * and the transfer is bound by bytes. 16 KB = the device's inflate buffer. */
const DEFLATE_SLICES = [16384, 12288, 8192, 4096];

/** Chunks from `offset` on (any offset: a resume can land inside a slice). With
 * `deflate`: the largest slice whose raw deflate fits `wire` bytes (and is smaller than
 * the slice), else the plain `wire`-byte chunk. */
export function chunker(
  image: Uint8Array,
  wire: number,
  deflate: ((d: Uint8Array) => Promise<Uint8Array>) | null,
): (offset: number) => Promise<Cut> {
  return async (offset: number) => {
    const plain = (): Cut => {
      const end = Math.min(offset + wire, image.length);
      return { data: image.subarray(offset, end), len: end - offset };
    };
    if (!deflate) return plain();
    for (const size of DEFLATE_SLICES) {
      const end = Math.min(offset + size, image.length);
      const slice = image.subarray(offset, end);
      if (size > slice.length && size !== DEFLATE_SLICES[DEFLATE_SLICES.length - 1]) continue;
      const z = await deflate(slice);
      if (z.length <= wire && z.length < slice.length) return { data: z, len: slice.length, inflatedLen: slice.length };
    }
    return plain();
  };
}

/** CompressionStream("deflate-raw") (browsers, Node 18+), or null where it's missing. */
function defaultDeflateRaw(): ((d: Uint8Array) => Promise<Uint8Array>) | null {
  const CS = (globalThis as unknown as { CompressionStream?: new (f: string) => GenericTransformStream }).CompressionStream;
  if (!CS) return null;
  return async (d: Uint8Array) => {
    const cs = new CS("deflate-raw") as unknown as { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> };
    const w = cs.writable.getWriter();
    void w.write(d);
    void w.close();
    return new Uint8Array(await new Response(cs.readable).arrayBuffer());
  };
}
