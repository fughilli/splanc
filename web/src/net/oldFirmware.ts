/**
 * A P4 lamp on firmware before 1.19.6 may not come back from a restart with Ethernet on.
 * That firmware started Ethernet and the link to its Wi-Fi chip at the same time, out of the
 * same memory; when the link got too little, neither Wi-Fi nor Bluetooth reached the lamp
 * afterwards (only USB did). How much was left depended on the LEDs, but also on the mesh,
 * the map, the effect, a sensor driver and the tracker: on 1.19.5, 1,620 LEDs came back
 * without those and not with them. So there is one rule, and it has no LED count in it:
 * Ethernet on, on such firmware, is unsafe.
 *
 * It holds for every way there: installing older firmware (net/otaUpdate.ts, so the app and
 * the agent's update_firmware), and switching Ethernet on or raising LED counts with it on
 * while older firmware runs (net/client.ts, so every screen). Switching it off and lowering
 * LED counts always go through.
 *
 * Pure (no DOM): unit-tested in tests/oldFirmware.test.ts.
 */

import type { EthernetConfig } from "./ethernet";
import type { SafeStartFields } from "./safeStart";

/** The first P4 firmware that keeps the link's memory apart (1.19.6). */
export const P4_ALWAYS_REACHABLE = 1_019_006;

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

/** Whether firmware `version` is a P4 release with the fault (a manifest number, 1.19.5 =
 * 1019005; null or 0 = a development build, taken as current). */
export function isOldP4Version(version: number | null): boolean {
  return !!version && version < P4_ALWAYS_REACHABLE;
}

/** Whether a P4 with these settings may not be reachable after a restart into `version`. */
export function locksOut(version: number | null, s: LampSetup): boolean {
  return isOldP4Version(version) && s.ethernet;
}

/** The change must not be sent: Ethernet goes on, or an output gets more LEDs with it on. */
export function changeLocksOut(version: number | null, now: LampSetup, next: LampSetup): boolean {
  if (!locksOut(version, next)) return false;
  const before = (ch: number): number => now.channels.find((c) => c.channel === ch)?.ledCount ?? 0;
  return !now.ethernet || next.channels.some((c) => c.ledCount > before(c.channel));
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
      `With Ethernet on, you might not be able to reach this lamp any more on firmware ` +
      `${versionText(version)}. Turn Ethernet off first.`,
  };
}

/** Thrown instead of sending a setting the lamp's old firmware may not start with. */
export class LampNeedsUpdateError extends Error {
  constructor() {
    super("Update this lamp first, so you can still reach it with Ethernet on.");
    this.name = "LampNeedsUpdateError";
  }
}
