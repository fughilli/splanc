/**
 * The fixtures room localization can place, each once, and the route to those picked (#2697):
 * the ones saved in this app and the paired bridge's.
 *
 * A group capture goes one way. When every picked fixture is on the bridge it starts them all;
 * otherwise this app connects to each in turn (net/groupCapture.ts DirectGroupTransport).
 */

import { isBleUrl } from "../../net/bleTransport";
import { bridgeHub } from "../../net/bridgeHub";
import { deviceProber } from "../../net/deviceProber";
import { deviceStore, type KnownDevice } from "../../store/deviceStore";
import { bridgeDevices, bridgePlayer } from "./lampList";
import { appState } from "./state";

export interface RoomFixture {
  id: string;
  name: string;
  /** Its own Wi-Fi address (a Bluetooth record's too, when it is known). */
  wssUrl: string;
  /** Its id at the bridge, when the bridge reaches it. */
  bridgeId: string | null;
  /** How it is reached, or why it can't be. */
  how: string;
  /** There is no way to it from here. */
  blocked: boolean;
  /** It was looked for and didn't answer: offered, but not picked by itself. */
  quiet: boolean;
}

export type RoomRoute = "bridge" | "direct";

export function pickableFixtures(): RoomFixture[] {
  // By name: the store's order follows when each was last seen, which changes while the user picks.
  const saved = deviceStore.list().sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  const ids = new Set(saved.map((d) => d.id));
  const onBridge = (d: KnownDevice): string | null => {
    const p = bridgePlayer(d);
    return p && bridgeHub.reach(p) === "reachable" ? p.id : null;
  };
  const out: RoomFixture[] = [];
  const seen = new Set<string>();
  for (const d of [...saved, ...bridgeDevices(saved).filter((d) => !ids.has(d.id))]) {
    const bridgeId = onBridge(d);
    // Only the bridge remembers it, and doesn't reach it now.
    if (!bridgeId && !ids.has(d.id)) continue;
    // Two saved records of one lamp (an old address, say).
    if (bridgeId && seen.has(bridgeId)) continue;
    if (bridgeId) seen.add(bridgeId);
    const connected = appState.client?.isConnected === true && deviceStore.activeId() === d.id;
    const wssUrl = isBleUrl(d.wssUrl) && d.lanUrl ? d.lanUrl : d.wssUrl;
    const blocked = !bridgeId && !connected && isBleUrl(wssUrl);
    const quiet = !bridgeId && !connected && !blocked && deviceProber.hasProbed(d.id) && !deviceProber.isReachable(d.id);
    out.push({
      id: d.id,
      name: d.label,
      wssUrl,
      bridgeId,
      blocked,
      quiet,
      how: blocked
        ? "Saved over Bluetooth only. Connect to it first"
        : bridgeId
          ? "On your bridge"
          : connected
            ? "Connected to this app"
            : quiet
              ? "Direct. Didn't answer lately"
              : "Direct",
    });
  }
  return out;
}

/** The way to these fixtures. */
export function roomRoute(picked: readonly RoomFixture[]): RoomRoute {
  return picked.length > 0 && picked.every((f) => f.bridgeId !== null) ? "bridge" : "direct";
}

/** The route, for the user. */
export function roomRouteText(picked: readonly RoomFixture[]): string {
  if (roomRoute(picked) === "bridge") return "Through your bridge.";
  const some = picked.some((f) => f.bridgeId !== null);
  return some
    ? "Not all of them are on your bridge, so this app connects to one after the other."
    : "This app connects to one after the other.";
}
