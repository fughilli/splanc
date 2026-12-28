/**
 * Every lamp this app can use, each once: the saved ones, and the paired bridge's (its saved
 * record, or one made up from what the bridge says until it has been connected once).
 */

import { bridgeHub, lampUrl } from "../../net/bridgeHub";
import { deviceProber } from "../../net/deviceProber";
import { discovery, normalizeMac } from "../../net/discovery";
import { nativeSocketFactory } from "../../net/nativeSocket";
import type { LivePlayer } from "../../net/liveProtocol";
import { deviceIdForUrl, deviceStore, type KnownDevice } from "../../store/deviceStore";

/** The paired bridge's fixtures. */
export function bridgeDevices(devices: readonly KnownDevice[] = deviceStore.list()): KnownDevice[] {
  if (!bridgeHub.paired) return [];
  const saved = new Map<string, KnownDevice>();
  for (const d of devices) {
    const p = bridgeHub.lamp({ mac: d.bleMac, url: d.wssUrl });
    if (p && !saved.has(p.id)) saved.set(p.id, d);
  }
  return bridgeHub.players
    .map((p): KnownDevice => {
      const url = lampUrl(p);
      return saved.get(p.id) ?? { id: deviceIdForUrl(url), wssUrl: url, label: p.name, bleMac: normalizeMac(p.id), named: true, lastSeen: "", ...(p.fw ? { fwVersion: p.fw } : {}) };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** The bridge's entry for a lamp. */
export function bridgePlayer(dev: Pick<KnownDevice, "bleMac" | "wssUrl">): LivePlayer | undefined {
  return bridgeHub.paired ? bridgeHub.lamp({ mac: dev.bleMac, url: dev.wssUrl }) : undefined;
}

export function isReachable(dev: KnownDevice, found = discovery.view()): boolean {
  if (deviceProber.isReachable(dev.id) || found.matched.has(dev.id)) return true;
  const lamp = bridgePlayer(dev);
  return lamp !== undefined && bridgeHub.reach(lamp) === "reachable";
}

/** The app can open a session with it without asking the user anything. */
export function canControl(dev: KnownDevice): boolean {
  const lamp = bridgePlayer(dev);
  if (bridgeHub.usable(lamp) || deviceProber.isReachable(dev.id)) return true;
  // A bridge that doesn't pass lamp messages on (before 1.20.0) says "connected" even after it
  // let the lamp go, so the prober leaves it alone. Its own address works if this app may use it.
  return lamp !== undefined && bridgeHub.reach(lamp) === "reachable" && (nativeSocketFactory() !== undefined || deviceStore.wssTrusted(dev.wssUrl));
}

/** The bridge's fixtures, then the other saved ones. */
export function allLamps(): KnownDevice[] {
  const saved = deviceStore.list();
  const ofBridge = bridgeDevices(saved);
  const ids = new Set(ofBridge.map((d) => d.id));
  return [...ofBridge, ...saved.filter((d) => !ids.has(d.id))];
}
