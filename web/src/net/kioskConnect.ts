/**
 * Connect a visitor to a kiosk fixture over Bluetooth (loop/kiosk spec §3.4–§3.6): the ONE
 * entry point the visitor screen (`#/kiosk`) calls.
 *
 *  - Web (Android Chrome, desktop Chrome / Edge): Web Bluetooth `requestDevice`, filtered
 *    to the QR's fixture: its exact name (`f` with `m`), its name prefix (a mesh kiosk:
 *    `f` without `m`), or, for "Find the installation near me", any fixture advertising
 *    the kiosk marker. The chooser MUST be the first await after the tap (user gesture),
 *    so call this synchronously from the click handler.
 *  - Native (the iPhone app): `connectNativePlayer` (net/nativeBlePlayer.ts) scans and
 *    picks the exact name, or the strongest match: no chooser, no gesture.
 *
 * Either way the link goes to `appState.connect` with the options `connectOverBle` uses,
 * so the rest of the app sees an ordinary connected device. A BLE device can't be
 * reconnected after a page reload (the GATT object is gone), so the screen keeps a big
 * Reconnect button that calls this again.
 */

import { appState } from "../ui/app/state";
import { deviceIdForUrl, deviceStore } from "../store/deviceStore";
import { isNativePlatform } from "./native";
import { bleAvailable, bleDeviceUrl, bleSocketFactory, BLE_UPLOAD_CHUNK_BYTES, requestBleDevice } from "./bleTransport";
import type { KioskAdvert } from "./kioskVisitor";

export interface KioskConnectOptions {
  /** Exact advertised name (the QR's `f`, with `m`). */
  name?: string;
  /** Name prefix (a mesh kiosk's `f`): the strongest match wins on iPhone. */
  namePrefix?: string;
  /** Any fixture advertising the kiosk marker ("Find the installation near me"). */
  kioskMarker?: boolean;
}

export interface KioskConnection {
  /** deviceStore key (`ble:<id>`). */
  url: string;
  /** Display name (the advertised name). */
  label: string;
  /** Whether the device record existed before this connect (a visitor's new record is
   * forgotten when the visit ends). */
  known: boolean;
}

/** The fixture is advertising "a visitor is connected" (iPhone scan): someone else is playing. */
export class KioskBusyError extends Error {
  constructor(readonly fixture: string) {
    super(`${fixture} is busy`);
    this.name = "KioskBusyError";
  }
}

/** True where Bluetooth goes through the native wrapper instead of Web Bluetooth. */
export function isNativeBle(): boolean {
  return isNativePlatform();
}

/** True when this browser / app can reach a fixture at all. */
export function kioskBleAvailable(): boolean {
  return isNativeBle() || bleAvailable();
}

const CONNECT_OPTS = {
  // The GATT link is reliable once open; give the initial discovery a few tries.
  coldRetryLimit: 6,
  // Shard uploads so each GATT frame fits the device's BLE reassembly buffer.
  uploadChunkBytes: BLE_UPLOAD_CHUNK_BYTES,
};

function attach(url: string, label: string, factory: Parameters<typeof appState.connect>[2]): KioskConnection {
  const known = deviceStore.get(deviceIdForUrl(url)) !== undefined;
  appState.connect(url, label, factory);
  return { url, label, known };
}

/**
 * Pick + connect a fixture. Resolves once the connect is STARTED (the app status then
 * tracks it like any other device); rejects when the visitor cancels the chooser
 * (DOMException NotFoundError), nothing is found, or (iPhone) the fixture says it is busy.
 */
export async function connectKioskFixture(opts: KioskConnectOptions = {}): Promise<KioskConnection> {
  if (isNativeBle()) {
    const { connectNativePlayer } = await import("./nativeBlePlayer");
    const link = await connectNativePlayer({
      ...(opts.name ? { name: opts.name } : {}),
      namePrefix: opts.namePrefix ?? "",
      ...(opts.kioskMarker ? { kioskMarker: true } : {}),
    });
    if (isBusy(link.kiosk)) throw new KioskBusyError(link.name);
    const url = `ble:${link.id}`;
    const c = attach(url, link.name, { socketFactory: link.socketFactory, ...CONNECT_OPTS });
    deviceStore.setBleId(url, link.id);
    return c;
  }
  // FIRST await: the chooser needs the tap's user gesture.
  const device = await requestBleDevice(
    opts.kioskMarker ? { kioskMarker: true } : opts.name ? { name: opts.name } : { ...(opts.namePrefix ? { namePrefix: opts.namePrefix } : {}) },
  );
  const label = device.name || opts.name || opts.namePrefix || "Splanc";
  const url = bleDeviceUrl(device);
  const c = attach(url, label, { socketFactory: bleSocketFactory(device), ...CONNECT_OPTS });
  if (device.id) deviceStore.setBleId(url, device.id);
  return c;
}

function isBusy(k: KioskAdvert | null | undefined): boolean {
  return k?.on === true && k.busy;
}

/** The visitor dismissed the chooser (or nothing matched): not worth an error. */
export function isChooserCancel(e: unknown): boolean {
  return typeof DOMException !== "undefined" && e instanceof DOMException && (e.name === "NotFoundError" || e.name === "AbortError");
}
