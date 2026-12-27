/**
 * Settings a P4 lamp can keep but firmware before 1.19.6 can't start with: Ethernet on with
 * many LEDs. That firmware started Ethernet and the link to its Wi-Fi chip at the same time,
 * out of the same memory; with too many LEDs the link got none, and after a restart neither
 * Wi-Fi nor Bluetooth reached the lamp (only USB did). Newer firmware can't get into that.
 *
 * One rule for every way there: installing older firmware (net/otaUpdate.ts, so the app and
 * the agent's update_firmware), and raising LED counts or switching Ethernet on while older
 * firmware runs (net/client.ts, so every screen). Making it better always goes through.
 *
 * Pure (no DOM): unit-tested in tests/oldFirmware.test.ts.
 */

import type { EthernetConfig } from "./ethernet";
import type { SafeStartFields } from "./safeStart";

/** The first P4 firmware that stays reachable with every setting it accepts (1.19.6). */
export const P4_ALWAYS_REACHABLE = 1_019_006;
/** Older than this (1.19.4) nothing was measured: Ethernet counts as unsafe at any size. */
const P4_MEASURED_FROM = 1_019_004;

/** What the rule needs to know about a lamp's settings. */
export interface LampSetup {
  ethernet: boolean;
  /** LED counts by channel: 0 and 1 are its own outputs, 2.. go over the network. */
  channels: { channel: number; ledCount: number }[];
}

/** The device reads the rule needs (LedMapperClient has them). */
export interface SetupReader {
  /** For Welcome.safe_start (net/safeStart.ts). */
  readonly welcome?: unknown;
  getHardwareConfig?(): Promise<{ channels: { channel: number; ledCount?: number }[] }>;
  getEthernetState?(): Promise<{ config: EthernetConfig }>;
}

/** LEDs a lamp with no counts set makes room for (kDefaultLedCapacity). */
const DEFAULT_LEDS = 512;
const MAX_LEDS = 2048;

/** Memory 1.19.5 takes for the LEDs before the link gets its share, in bytes, as its
 * led_buffer_bytes does: 31 per LED, plus 9 for each LED of the send buffer, which holds
 * twice the longer of the lamp's own two outputs. So one output of 1,000 LEDs weighs more
 * than two of 500. */
export function ledLoad(channels: LampSetup["channels"]): number {
  const n = (c: { ledCount: number }): number => Math.max(0, c.ledCount || 0);
  const total = channels.reduce((s, c) => s + n(c), 0);
  const leds = Math.min(MAX_LEDS, total || DEFAULT_LEDS);
  const longest = Math.max(0, ...channels.filter((c) => c.channel < 2).map(n));
  return 31 * leds + 9 * Math.min(MAX_LEDS, Math.max(2 * longest, leds));
}

/** PLACEHOLDER until measured. */
export const MAX_LOAD_WITH_ETHERNET = 40 * 1620;

/** Whether a P4 with these settings can't be reached any more after a restart into
 * firmware `version` (a manifest number, 1.19.5 = 1019005; null or 0 = a development
 * build, taken as current). */
export function locksOut(version: number | null, s: LampSetup): boolean {
  if (!isOldP4Version(version) || !s.ethernet) return false;
  return version! < P4_MEASURED_FROM || ledLoad(s.channels) > MAX_LOAD_WITH_ETHERNET;
}

export function isOldP4Version(version: number | null): boolean {
  return !!version && version < P4_ALWAYS_REACHABLE;
}

/** A lamp already running with these settings may not come back from a restart. For
 * unmeasured firmware only the measured limit counts: it did start with them before. */
export function atRisk(version: number | null, s: LampSetup): boolean {
  return isOldP4Version(version) && s.ethernet && ledLoad(s.channels) > MAX_LOAD_WITH_ETHERNET;
}

/** The change must not be sent: it leads to (or further into) settings that lock out. */
export function changeLocksOut(version: number | null, now: LampSetup, next: LampSetup): boolean {
  if (!locksOut(version, next)) return false;
  // Fewer LEDs, or the same with other details, is always let through.
  return !now.ethernet || ledLoad(next.channels) > ledLoad(now.channels);
}

/** The lamp's settings, read from it. Throws when it doesn't say. */
export async function readSetup(dev: SetupReader): Promise<LampSetup> {
  if (!dev.getHardwareConfig || !dev.getEthernetState) throw new Error("can't read the settings");
  const hw = await dev.getHardwareConfig();
  const eth = await dev.getEthernetState();
  return {
    ethernet: eth.config.enabled,
    channels: hw.channels.map((c) => ({ channel: c.channel, ledCount: c.ledCount ?? 0 })),
  };
}

export function withLeds(s: LampSetup, channel: number, ledCount: number): LampSetup {
  return { ...s, channels: [...s.channels.filter((c) => c.channel !== channel), { channel, ledCount }] };
}

/** 1019005 -> "1.19.5". */
export function versionText(v: number): string {
  return `${Math.floor(v / 1_000_000)}.${Math.floor(v / 1000) % 1000}.${v % 1000}`;
}

/** Why firmware `version` must not be installed over the air on this P4, or null. */
export async function installProblem(
  dev: SetupReader,
  version: number,
): Promise<{ code: "unsafe_settings" | "settings_unknown" | "safe_start"; message: string } | null> {
  if (!isOldP4Version(version)) return null;
  // Settings it can't start with, and only newer firmware starts without them.
  if ((dev.welcome as SafeStartFields | null | undefined)?.safeStart) {
    return {
      code: "safe_start",
      message:
        `This lamp couldn't start with its settings, and firmware ${versionText(version)} can't start without them. ` +
        "Change the setting first.",
    };
  }
  let s: LampSetup;
  try {
    s = await readSetup(dev);
  } catch {
    return {
      code: "settings_unknown",
      message: `The lamp didn't say how it is set up, so firmware ${versionText(version)} wasn't installed. Try again.`,
    };
  }
  if (!locksOut(version, s)) return null;
  return {
    code: "unsafe_settings",
    message:
      `With Ethernet on and this many LEDs, nothing could reach this lamp any more on firmware ` +
      `${versionText(version)}. Turn Ethernet off first.`,
  };
}

/** Thrown instead of sending a setting the lamp's old firmware can't start with. */
export class LampNeedsUpdateError extends Error {
  constructor() {
    super("Update this lamp first, so it can use Ethernet with this many LEDs.");
    this.name = "LampNeedsUpdateError";
  }
}
