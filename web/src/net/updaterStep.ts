/**
 * The last part of an update to firmware 1.20.0 (#2615): the newer updater goes onto the lamp.
 * An update over the air replaces only the firmware, so the lamp keeps the updater it was made
 * with. The new firmware can replace that one (loaderWrite.ts); this drives it as one flow:
 *
 *   restarts  the lamp takes a new updater only after a few good starts in a row, and it counts
 *             them itself: asked again after each one, never assumed
 *   write     about 20 s over Wi-Fi, while the lamp goes on running
 *   check     the lamp starts the new updater once and comes back by itself
 *
 * Only within an update the user started, or when they choose it on the lamp's page. Wherever it
 * ends early, the lamp runs its firmware, and the same flow goes on from what the lamp has.
 */

import { prepareText, prepareUpdater, splitLoaderPackage, type LoaderPackages } from "./loaderWrite";
import {
  awaitConnected,
  deviceBoard,
  inLoader,
  OtaError,
  parseManifest,
  PROVING_TEXT,
  startInstalled,
  timedOut,
  updateWifiProblem,
  versionNumber,
  type OtaDevice,
} from "./otaUpdate";
import type { WelcomeMessage } from "@ledmapper/protocol";
import type { OtaStatusFlat } from "./proto";

/** The first firmware that can replace its updater, and the first updater worth it. */
export const UPDATER_SINCE = 1_020_000;
/** From the first good start, two more make the three the firmware asks for. */
const MAX_RESTARTS = 2;
const MAX_VISITS = 3;
/** The lamp counts a start, and takes a write, once it has run for 20 s. */
const SETTLE_TRIES = 12;
const SETTLE_MS = 5000;

/** The lamp has the newer firmware and still its older updater. 0 is a lamp that was never in
 * its updater since a cable install: that one put both on it. Boards that update in their
 * firmware (ESP32-P4) or as a whole (Splanc MAX) have no such updater. */
export function updaterDue(w: WelcomeMessage | null, st: OtaStatusFlat): boolean {
  if (!w || inLoader(w) || deviceBoard(w) !== "esp32c6") return false;
  if (st.mode !== "MODE_APP" || st.error === "legacy_layout" || !st.slotSize) return false;
  return (versionNumber(w.fwVersion ?? "") ?? 0) >= UPDATER_SINCE && st.loaderVersion > 0 && st.loaderVersion < UPDATER_SINCE;
}

/** "switch": the user has to do something. */
export type UpdaterPart = "restart" | "switch" | "write" | "check";

export interface UpdaterStepOptions {
  onStatus?: (part: UpdaterPart, text: string, fraction?: number) => void;
  /** Asked only while the lamp runs its firmware and nothing is half done: true ends the flow
   * with OtaError "stopped". */
  stopAsked?: () => boolean;
  /** False: the app has turned to another lamp. */
  stillWanted?: () => boolean;
  /** Restart the lamp once and return when it is back. */
  restart?: typeof restartOnce;
  reconnectMs?: number;
  restartSettleMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export const RESTART_TEXT = "Restarting the lamp. The light goes off for a moment.";
export const switchText = (n: number): string => `Switch the lamp off, then on again (${n} of ${MAX_RESTARTS}).`;
export const leaveOnText = (n: number, s: number): string => `Now leave the lamp on (${n} of ${MAX_RESTARTS}): ${s} s`;
/** It runs with safe settings after failed starts: no time to replace its updater. */
const SAFE_START_TEXT = "The lamp had trouble starting and runs with safe settings now. Sort that out first (its page says how), then finish the update.";
/** Once, for a lamp that runs its new firmware but hasn't confirmed it: rare, and it doesn't get
 * over it while it runs (#792). A start of its own does it. */
const CONFIRM_TEXTS = [() => "Switch the lamp off, then on again.", (s: number) => `Now leave the lamp on: ${s} s`] as const;
/** The lamp still counts too few starts: nothing more to switch now. */
export const LATER_TEXT = "The lamp isn't ready for this yet. Leave it on; you can finish the update later on its page.";
/** A start counts after 20 s. Off and on faster than 10 s is another thing altogether (the
 * power rhythm, power_rhythm_core.h), and leaving it on this long is far from it. */
const LEAVE_ON_S = 30;
/** How long the user has for each time. */
const SWITCH_WAIT_MS = 5 * 60_000;

const NOT_BACK_TEXT =
  "The lamp didn't come back in time. Leave it switched on: it starts by itself.";

/**
 * Restart the lamp once, and see it run again. Only a plain restart: false when its firmware has
 * none (it answers without restarting). Never through its old updater, a detour with risks of
 * its own.
 */
export async function restartOnce(dev: OtaDevice, opts: UpdaterStepOptions): Promise<boolean> {
  if (!dev.otaReboot) return false;
  let back: Promise<WelcomeMessage>;
  for (let tries = 0; ; tries++) {
    back = dev.waitForWelcome(() => true, opts.reconnectMs ?? 180_000);
    back.catch(() => undefined);
    try {
      const st = await dev.otaReboot("TARGET_APP");
      if (st.state === "STATE_REBOOTING") break;
      if (st.error === "safe_start") throw new OtaError("safe_start", SAFE_START_TEXT);
      // A write that somebody began and left stays open until it is dropped: waiting won't end it.
      // Nothing of it is in place yet, or the lamp wouldn't ask for more starts.
      if (st.error === "loader_writing") await dev.otaAbort?.();
      // It could, but not just now (this start hasn't counted yet, ...): asked again.
      if (!["not_settled", "not_proven", "loader_writing"].includes(st.error) || tries >= SETTLE_TRIES) return false;
      await (opts.sleep ?? pause)(SETTLE_MS);
    } catch (e) {
      if (e instanceof OtaError) throw e;
      break; // The answer was lost: the lamp may be restarting already. What comes back tells.
    }
  }
  await dropped(dev, opts);
  await comeBack(back);
  return true;
}

/** The user switches the lamp off and on and leaves it on long enough. The
 * lamp's own uptime says that it did start again; a connection that only dropped doesn't count. */
export async function switchedOnce(
  dev: OtaDevice,
  [ask, leaveOn]: readonly [() => string, (s: number) => string],
  opts: UpdaterStepOptions,
  mayStop: () => void,
): Promise<void> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? pause;
  const t0 = now();
  let seen: WelcomeMessage | null = dev.welcome;
  let startedAt: number | null = null;
  while (now() - t0 < SWITCH_WAIT_MS) {
    mayStop();
    const w = dev.welcome;
    if (w && w !== seen) {
      seen = w;
      const up = ((w as { uptimeS?: number }).uptimeS ?? 0) * 1000;
      if (up <= now() - t0) startedAt = now() - up;
    }
    const on = startedAt === null || !w ? null : Math.floor((now() - startedAt) / 1000);
    if (on !== null && on >= LEAVE_ON_S) return;
    opts.onStatus?.("switch", on === null ? ask() : leaveOn(LEAVE_ON_S - on));
    // A lamp without power doesn't close its connection: ask, so that it is noticed.
    if (w) await dev.getOtaStatus().catch((e: unknown) => (timedOut(e) ? dev.expectRestart?.() : undefined));
    await sleep(1000);
  }
  throw new OtaError("not_switched", "Nothing happened for a while. You can finish the update later on the lamp's page.");
}

async function dropped(dev: OtaDevice, opts: UpdaterStepOptions): Promise<void> {
  if (!dev.expectRestart) return;
  await (opts.sleep ?? pause)(opts.restartSettleMs ?? 1500);
  dev.expectRestart();
}

async function comeBack(back: Promise<WelcomeMessage>): Promise<void> {
  try {
    await back;
  } catch {
    throw new OtaError("not_back", NOT_BACK_TEXT);
  }
}

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** What the flow needs from a release: both updaters, the way back included, and the firmware
 * package's manifest. Throws before anything is sent if a part is missing or damaged. */
export function checkedPackages(pkgs: LoaderPackages, app: Uint8Array): Required<LoaderPackages> {
  const { loader, back } = pkgs;
  if (!loader || !back) throw new OtaError("no_package", "This firmware file can't finish the update. Pick the newest firmware version.");
  splitLoaderPackage(back);
  if (parseManifest(splitLoaderPackage(loader).manifest).version < UPDATER_SINCE || parseManifest(app).version < UPDATER_SINCE) {
    throw new OtaError("no_package", "This firmware file is too old to finish the update. Pick the newest firmware version.");
  }
  return { loader, back };
}

const isLocked = (e: unknown): boolean => (e as { code?: string } | null)?.code === "kiosk_locked";

/** A lamp in kiosk mode is unlocked per connection, and this flow has several: `unlock` is asked
 * again whenever the lamp says that it is locked. False: this app doesn't know its password. */
export function unlocking(dev: OtaDevice, unlock: () => Promise<boolean>): OtaDevice {
  const open = async <T>(question: () => Promise<T>): Promise<T> => {
    try {
      return await question();
    } catch (e) {
      if (!isLocked(e)) throw e;
      if (!(await unlock())) throw new OtaError("kiosk_locked", LOCKED_TEXT);
      return question();
    }
  };
  return {
    get welcome() {
      return dev.welcome;
    },
    get isConnected() {
      return dev.isConnected ?? dev.welcome !== null;
    },
    get overBluetooth() {
      return dev.overBluetooth ?? false;
    },
    getOtaStatus: () => open(() => dev.getOtaStatus()),
    updateLink: () => open(() => dev.updateLink()),
    otaBegin: (m, down, epoch) => open(() => dev.otaBegin(m, down, epoch)),
    otaChunk: (offset, data) => dev.otaChunk(offset, data),
    otaFinish: () => dev.otaFinish(),
    ...(dev.otaAbort ? { otaAbort: () => open(() => dev.otaAbort!()) } : {}),
    ...(dev.otaReboot ? { otaReboot: (target: "TARGET_APP" | "TARGET_LOADER") => open(() => dev.otaReboot!(target)) } : {}),
    waitForWelcome: (pred, ms) => dev.waitForWelcome(pred, ms),
    ...(dev.expectRestart ? { expectRestart: () => dev.expectRestart!() } : {}),
  };
}
const LOCKED_TEXT = "This lamp is in kiosk mode, and this app doesn't have its password. Finish the update on the phone or computer that set up kiosk mode, or unlock the lamp first: its details show how.";

/** Puts the release's updater on the lamp. "new": it is in place and checked. "earlier": it
 * didn't start on this lamp, which now has the previous release's. */
export async function finishUpdater(
  dev: OtaDevice,
  release: { loaders: LoaderPackages; manifest: Uint8Array; keyEpoch?: Uint8Array },
  opts: UpdaterStepOptions = {},
): Promise<"new" | "earlier"> {
  const pkgs = checkedPackages(release.loaders, release.manifest);
  const sleep = opts.sleep ?? pause;
  const say = (part: UpdaterPart, text: string, fraction?: number): void => opts.onStatus?.(part, text, fraction);
  /** One question; asked again when the connection drops meanwhile. */
  const ask = async <T>(question: () => Promise<T>): Promise<T> => {
    for (let n = 1; ; n++) {
      try {
        await awaitConnected(dev, { timeoutMs: opts.reconnectMs ?? 180_000, ...(opts.stillWanted ? { stillWanted: opts.stillWanted } : {}) });
      } catch (e) {
        throw e instanceof OtaError && e.code === "not_connected" ? new OtaError("not_back", NOT_BACK_TEXT) : e;
      }
      try {
        return await question();
      } catch (e) {
        if (e instanceof OtaError || n >= 5) throw e;
        if (timedOut(e)) dev.expectRestart?.();
        await sleep(1000);
      }
    }
  };
  const mayStop = (): void => {
    if (opts.stopAsked?.() || opts.stillWanted?.() === false) throw new OtaError("stopped", "Stopped.");
  };
  const checked = async (): Promise<boolean> => (await ask(() => dev.getOtaStatus())).loaderVersion >= UPDATER_SINCE;

  const problem = updateWifiProblem(await ask(() => dev.updateLink()));
  if (problem) throw new OtaError("needs_wifi", problem);
  if (await checked()) return "new";

  /** Write `p`; restart the lamp for as long as it says that it has too few good starts. */
  const write = async (p: LoaderPackages): Promise<"new" | "earlier" | "working"> => {
    let restarts = 0;
    let asked = 0;
    let byHand = false;
    let confirmed = false;
    for (let settle = 0; ; ) {
      mayStop();
      try {
        return await prepareUpdater(dev, p, {
          resumeWaitMs: opts.reconnectMs ?? 180_000,
          ...(opts.stillWanted ? { stillWanted: opts.stillWanted } : {}),
          ...(opts.sleep ? { sleep: opts.sleep } : {}),
          onProgress: (sent, total, lost) =>
            say("write", lost ? "Reconnecting…" : `Sending… ${Math.round((sent / total) * 100)}%`, sent / total),
        });
      } catch (e) {
        if (!(e instanceof OtaError)) throw e;
        if (e.code === "not_proven" && ++settle <= SETTLE_TRIES) {
          say("restart", "Waiting until the lamp has run for a moment…");
          await sleep(SETTLE_MS);
        } else if (e.code === "not_proven" && !confirmed) {
          confirmed = true;
          settle = 0;
          await switchedOnce(dev, CONFIRM_TEXTS, opts, mayStop);
        } else if (e.code === "needs_starts" && asked++ === 0) {
          // This start may be about to count.
          await sleep(SETTLE_MS);
        } else if (e.code === "needs_starts" && restarts < MAX_RESTARTS) {
          restarts++;
          asked = 0;
          settle = 0;
          mayStop();
          if (!byHand) say("restart", RESTART_TEXT, (restarts - 1) / MAX_RESTARTS);
          if (byHand || !(await (opts.restart ?? restartOnce)(dev, opts))) {
            byHand = true;
            const n = restarts;
            await switchedOnce(dev, [() => switchText(n), (s) => leaveOnText(n, s)], opts, mayStop);
          }
        } else if (e.code === "needs_starts") {
          throw new OtaError("needs_starts", LATER_TEXT);
        } else throw e;
      }
    }
  };

  const wrote = await write(pkgs);
  if (wrote === "earlier") return "earlier";
  for (let visit = 0; visit < MAX_VISITS && !(await checked()); visit++) {
    say("check", PROVING_TEXT);
    const inFirmware = dev.waitForWelcome((w) => !inLoader(w), opts.reconnectMs ?? 180_000);
    inFirmware.catch(() => undefined);
    let st: OtaStatusFlat | null = null;
    try {
      st = await dev.otaBegin(release.manifest, false, release.keyEpoch);
    } catch {
      // The answer was lost: what comes back tells.
    }
    if (st?.state === "STATE_FAILED" && st.error === "loader_unproven") {
      // It didn't start here. The way back is at hand, and the lamp takes it at once.
      say("write", "The new part didn't start on this lamp. Putting the earlier one back…");
      await prepareUpdater(dev, { back: pkgs.back }, { onProgress: (sent, total) => say("write", "Putting the earlier one back…", sent / total) });
      return "earlier";
    }
    if (st?.state === "STATE_FAILED") throw new OtaError(st.error, prepareText(st.error));
    await dropped(dev, opts);
    if (st && st.error !== "proving_loader") {
      // Checked meanwhile (it was dark and unused), so it took the offer and waits in its updater.
      await ask(() => dev.getOtaStatus());
      if (inLoader(dev.welcome)) await startInstalled(dev, { ...opts, onStatus: () => undefined });
    } else await comeBack(inFirmware);
  }
  if (!(await checked())) throw new OtaError("not_checked", "The new part is on the lamp but isn't checked yet. The lamp keeps running. Try again.");
  return "new";
}

/** What a step that ended early means; the lamp runs its firmware in every one of these. */
export function stepProblemText(e: unknown): string {
  if (e instanceof OtaError && e.code === "stopped") return "You can finish it later on the lamp's page.";
  if (e instanceof OtaError) return e.message;
  return "The connection to the lamp was lost. The lamp runs its new firmware. Try again when it's back.";
}

/** What a lamp and its group are doing, as far as an app can ask. */
export interface LampLife {
  getSchedule?(page?: number, timeoutMs?: number): Promise<{ holdS: number; clockValid: boolean; nextFireUnixMs: number }>;
  getLoops?(loopId?: number, offset?: number, timeoutMs?: number): Promise<{ now: { loopId: number; paused: string } }>;
  getMesh?(timeoutMs?: number): Promise<{ member?: boolean; members?: { seenMsAgo?: number }[] }>;
}

/** The step has to be over before the next rule runs. */
const CLEAR_MS = 10 * 60_000;
/** A member of the group last heard this long ago is probably restarting (they report every few seconds). */
const AWAY_MS: readonly [number, number] = [20_000, 6 * 60_000];

/** Why the light shouldn't go off now, "" when nothing speaks against it. A question the lamp
 * doesn't answer (no such feature) says nothing. */
export async function lampBusy(w: WelcomeMessage | null, dev: LampLife, now = Date.now()): Promise<string> {
  if ((w as { safeStart?: object | null } | null)?.safeStart) return SAFE_START_TEXT;
  const has = (f: string): boolean => (w?.features ?? []).includes(f);
  const quiet = <T>(p: Promise<T> | undefined): Promise<T | null> => (p ?? Promise.resolve(null)).catch(() => null);
  const mesh = has("mesh") ? await quiet(dev.getMesh?.()) : null;
  const inGroup = mesh?.member === true;
  if (inGroup && (mesh?.members ?? []).some((m) => (m.seenMsAgo ?? 0) >= AWAY_MS[0] && (m.seenMsAgo ?? 0) <= AWAY_MS[1])) {
    return "Another lamp of this group is restarting or was just switched off. One lamp at a time: finish this one when they are all back.";
  }
  if (has("schedule")) {
    const s = await quiet(dev.getSchedule?.());
    if (s && s.holdS > 0) return "A show is running on this lamp. Finish the update when it's over.";
    if (s && s.clockValid && s.nextFireUnixMs > 0 && s.nextFireUnixMs - now < CLEAR_MS) return "One of this lamp's timers runs in the next few minutes. Finish the update after that.";
  }
  if (inGroup && has("loop")) {
    const l = await quiet(dev.getLoops?.());
    if (l && l.now.loopId !== 0 && l.now.paused === "none") return "This lamp is playing a loop with its group. Finish the update when it's stopped.";
  }
  return "";
}
