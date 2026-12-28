/**
 * What this app remembers so that it can help a lamp whose update was interrupted
 * (ui/screens/recoverLamp.ts), and who may see the Wi-Fi password while it does.
 *
 * The C6's update loader is reachable over the lamp's stored Wi-Fi only. If that network is
 * gone, a 2.4 GHz network with the same name and password lets it finish. The app names the
 * network, and offers to show the password only on the phone that set the lamp up: backups
 * copy saved networks and lamps to other phones, so the set-up is tied to an id that is
 * never part of a backup (backupFormat.ts LOCAL_ONLY_KEYS).
 */

import type { SavedNetwork } from "./savedNetworks";

export const INSTALL_ID_KEY = "ledmapper.installId";

/** This phone gave the lamp its Wi-Fi. No password: that stays in savedNetworks only. */
export interface WifiSetup {
  ssid: string;
  /** ms since epoch. */
  at: number;
  /** installId() of the app that did it. */
  by: string;
}

/** An update was handed to the lamp's updater and the lamp hasn't been seen running since. */
export interface UnfinishedUpdate {
  version: string;
  /** The network the lamp was on; "" = not reported. */
  ssid: string;
  at: number;
}

export function parseWifiSetup(v: unknown): WifiSetup | undefined {
  const o = v as Partial<WifiSetup> | null | undefined;
  return o && typeof o.ssid === "string" && o.ssid && typeof o.at === "number" && typeof o.by === "string" && o.by
    ? { ssid: o.ssid, at: o.at, by: o.by }
    : undefined;
}

export function parseUnfinishedUpdate(v: unknown): UnfinishedUpdate | undefined {
  const o = v as Partial<UnfinishedUpdate> | null | undefined;
  return o && typeof o.version === "string" && typeof o.at === "number"
    ? { version: o.version, ssid: typeof o.ssid === "string" ? o.ssid : "", at: o.at }
    : undefined;
}

/** The password this lamp was given, or null when it must not be offered: another phone set
 * the lamp up, the lamp was on another network, or the saved password changed since. */
export function passwordToOffer(
  setup: WifiSetup | undefined,
  lampSsid: string,
  networks: readonly SavedNetwork[],
  install: string,
): string | null {
  if (!setup || !install || setup.by !== install) return null;
  if (lampSsid && lampSsid !== setup.ssid) return null;
  const n = networks.find((x) => x.ssid === setup.ssid);
  if (!n || !n.password || n.state === "rejected") return null;
  if (n.changedAt !== undefined && n.changedAt > setup.at) return null;
  return n.password;
}

/** A random id of this app on this phone; "" when storage is blocked. */
export function installId(): string {
  try {
    let id = localStorage.getItem(INSTALL_ID_KEY);
    if (!id) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
      localStorage.setItem(INSTALL_ID_KEY, id);
    }
    return id;
  } catch {
    return "";
  }
}
