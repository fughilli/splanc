/**
 * Improv Wi-Fi BLE provisioning (https://www.improv-wifi.com/ble/) — the
 * player onboarding path (docs/esp32-led-mapping-plan.md).
 *
 * The soft-AP + bounce onboarding is a dead end: a phone joined to the
 * device's AP routes ALL traffic there, so the hosted app can never load.
 * Inverted flow instead: the user opens the HOSTED app on their normal
 * network, this module sends their WiFi credentials to the player over
 * Web Bluetooth (Improv is the ESPHome-established standard for exactly
 * this), the player joins the same LAN and answers with its address.
 *
 * Platform note: Web Bluetooth exists on Chrome (Android + desktop) but NOT
 * on iOS Safari — callers gate the UI on `bleAvailable()`; iOS keeps the
 * manual `?url=` path.
 *
 * The byte-level codec is pure and unit-tested (improv.test.ts); only
 * `provisionViaBle` touches navigator.bluetooth.
 *
 * Native wrapper: inside Capacitor (iOS/Android) there IS a BLE path —
 * CoreBluetooth via a plugin — so `bleAvailable()` returns true and
 * `requestImprovDevice()` routes to net/capacitorImprov.ts, which adapts the
 * plugin to the same device seam. The codec and `provisionViaBle` below are
 * shared unchanged (docs/design/ios-support.md §4.2).
 */

import { driverUsesVirtualBle } from "../driver/guard";
import { isNativePlatform } from "./native";

// Improv BLE service + characteristic UUIDs (spec constants).
export const IMPROV_SERVICE = "00467768-6228-2272-4663-277478268000";
export const CHAR_CURRENT_STATE = "00467768-6228-2272-4663-277478268001";
export const CHAR_ERROR_STATE = "00467768-6228-2272-4663-277478268002";
export const CHAR_RPC_COMMAND = "00467768-6228-2272-4663-277478268003";
export const CHAR_RPC_RESULT = "00467768-6228-2272-4663-277478268004";
export const CHAR_CAPABILITIES = "00467768-6228-2272-4663-277478268005";

export const STATE_AUTHORIZATION_REQUIRED = 0x01;
export const STATE_AUTHORIZED = 0x02;
export const STATE_PROVISIONING = 0x03;
export const STATE_PROVISIONED = 0x04;

export const ERROR_NONE = 0x00;
export const ERROR_UNABLE_TO_CONNECT = 0x03;

const CMD_WIFI_SETTINGS = 0x01;
const CMD_IDENTIFY = 0x02;

/** Splanc's reason byte after UNABLE_TO_CONNECT: a failed join's error-state value
 * is `[0x03, reason]` (firmware/player_app/improv_codec.h IMPROV_JOIN_FAILURE_*).
 * Improv clients read the code from byte 0, so any client still sees "unable to
 * connect"; this app reads byte 1 to say why. Older firmware sends no byte 1. */
export const JOIN_FAILURE_NOT_FOUND = 0x01;
export const JOIN_FAILURE_PASSWORD_REJECTED = 0x02;
/** The password was rejected and the device is going back to the network it was on. */
export const JOIN_FAILURE_PASSWORD_REJECTED_FELL_BACK = 0x03;
/** The network wants a user name as well (802.1X). */
export const JOIN_FAILURE_ENTERPRISE = 0x04;
/** No password at all, or a kind of security the device doesn't speak. */
export const JOIN_FAILURE_UNSUPPORTED = 0x05;

/** What went wrong with a provisioning attempt, for the UI to react to. */
export type ImprovFailureKind =
  /** The AP refused the password (firmware reason byte 0x02). */
  | "wrong-password"
  /** The network isn't on the air where the device can hear it (reason 0x01). */
  | "not-found"
  /** A kind of network the device can't join (reasons 0x04, 0x05). */
  | "unsupported-network"
  /** UNABLE_TO_CONNECT without a reason (older firmware). */
  | "unable-to-connect"
  /** No answer within the join timeout. */
  | "timeout"
  /** The user stopped waiting (AbortSignal). */
  | "cancelled"
  /** Any other device error code. */
  | "device";

/** A provisioning failure the device (or the wait for it) reported. */
export class ImprovError extends Error {
  constructor(
    readonly kind: ImprovFailureKind,
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = kind === "cancelled" ? "AbortError" : "ImprovError";
  }
}

/** Classify an error-state value (`bytes[0]` = Improv code, `bytes[1]` = Splanc's
 * optional reason) into an `ImprovError` with a user-facing message. Pure. */
export function improvErrorFromState(bytes: Uint8Array, ssid: string): ImprovError {
  const code = bytes[0] ?? 0;
  const reason = bytes.length > 1 ? bytes[1]! : 0;
  if (code === ERROR_UNABLE_TO_CONNECT && reason === JOIN_FAILURE_PASSWORD_REJECTED) {
    return new ImprovError(
      "wrong-password",
      `Wrong Wi-Fi password: "${ssid}" rejected it. Check the password and try again.`,
      code,
    );
  }
  if (code === ERROR_UNABLE_TO_CONNECT && reason === JOIN_FAILURE_PASSWORD_REJECTED_FELL_BACK) {
    // The device did NOT join `ssid`: it is going back to the network it was on.
    return new ImprovError(
      "wrong-password",
      `Wrong Wi-Fi password: "${ssid}" rejected it. The device is going back to its previous ` +
        `network. Check the password and try again.`,
      code,
    );
  }
  if (code === ERROR_UNABLE_TO_CONNECT && reason === JOIN_FAILURE_NOT_FOUND) {
    return new ImprovError(
      "not-found",
      `The device can't find "${ssid}". Check the network name, and that it's a 2.4 GHz network in range.`,
      code,
    );
  }
  if (code === ERROR_UNABLE_TO_CONNECT && reason === JOIN_FAILURE_ENTERPRISE) {
    return new ImprovError(
      "unsupported-network",
      `"${ssid}" needs a user name as well as a password, and the device can't join networks like that. ` +
        `Choose a network that needs only a password.`,
      code,
    );
  }
  if (code === ERROR_UNABLE_TO_CONNECT && reason === JOIN_FAILURE_UNSUPPORTED) {
    return new ImprovError(
      "unsupported-network",
      `The device can't join "${ssid}": it only joins networks with a WPA2 or WPA3 password.`,
      code,
    );
  }
  if (code === ERROR_UNABLE_TO_CONNECT) {
    return new ImprovError("unable-to-connect", IMPROV_ERRORS[code]!, code);
  }
  return new ImprovError("device", IMPROV_ERRORS[code] ?? `device error ${code}`, code);
}

/** How long `provisionViaBle` waits for the device to join after sending. */
export const JOIN_TIMEOUT_MS = 45_000;

export const IMPROV_ERRORS: Record<number, string> = {
  0x01: "invalid RPC packet",
  0x02: "unknown RPC command",
  0x03: "unable to connect to the network (check SSID/password)",
  0x04: "not authorized (press the device's authorize button)",
  0xff: "unknown device error",
};

function checksum(bytes: Uint8Array): number {
  let sum = 0;
  for (const b of bytes) sum = (sum + b) & 0xff;
  return sum;
}

/** RPC packet for CMD_WIFI_SETTINGS: [cmd, len, ssid_len, ssid…,
 * pass_len, pass…, checksum]. */
export function buildWifiSettings(ssid: string, password: string): Uint8Array {
  const enc = new TextEncoder();
  const s = enc.encode(ssid);
  const p = enc.encode(password);
  if (s.length === 0 || s.length > 255 || p.length > 255) {
    throw new Error("SSID must be 1–255 bytes; password at most 255");
  }
  const data = new Uint8Array(2 + 1 + s.length + 1 + p.length + 1);
  let o = 0;
  data[o++] = CMD_WIFI_SETTINGS;
  data[o++] = 2 + s.length + p.length;
  data[o++] = s.length;
  data.set(s, o);
  o += s.length;
  data[o++] = p.length;
  data.set(p, o);
  o += p.length;
  data[o] = checksum(data.subarray(0, o));
  return data;
}

/** RPC packet for CMD_IDENTIFY: [cmd, 0, checksum]. The player answers with a
 * brief blink on every LED output (firmware identify_blink.h, D-259). */
export function buildIdentify(): Uint8Array {
  const data = new Uint8Array([CMD_IDENTIFY, 0, 0]);
  data[2] = checksum(data.subarray(0, 2));
  return data;
}

/** Ask a picked fixture to blink (Improv Identify) so the user can see which one
 * it is. Connects if needed and writes the RPC; `keepConnected` leaves the GATT
 * link up (a provision in flight on the same device is using it). Older firmware
 * acknowledges Identify without blinking. */
export async function identifyViaBle(
  device: ImprovDevice,
  opts: { keepConnected?: boolean } = {},
): Promise<void> {
  const gatt = device.gatt;
  if (!gatt) throw new Error("device has no GATT server");
  await retryGatt(
    async () => {
      const server = await gatt.connect();
      const service = await server.getPrimaryService(IMPROV_SERVICE);
      const rpc = await service.getCharacteristic(CHAR_RPC_COMMAND);
      await rpc.writeValue(buildIdentify());
    },
    { attempts: 2 },
  );
  if (!opts.keepConnected) {
    try {
      gatt.disconnect();
    } catch {
      // already disconnected — fine
    }
  }
}

/** Parse an RPC result: [cmd, total_len, (len, str)…, checksum] → the
 * strings. Null when the packet is not a valid result for `cmd`. */
export function parseRpcResult(packet: Uint8Array, cmd = CMD_WIFI_SETTINGS): string[] | null {
  if (packet.length < 3 || packet[0] !== cmd) return null;
  const total = packet[1]!;
  if (packet.length < 2 + total + 1) return null;
  if (packet[2 + total] !== checksum(packet.subarray(0, 2 + total))) return null;
  const dec = new TextDecoder();
  const out: string[] = [];
  let o = 2;
  const end = 2 + total;
  while (o < end) {
    const n = packet[o++]!;
    if (o + n > end) return null;
    out.push(dec.decode(packet.subarray(o, o + n)));
    o += n;
  }
  return out;
}

/** The fragment a Splanc bridge (pi/bridge/image, splanc_image/improv.py) puts on
 * its Improv redirect URL ("http://<ip>/#splanc-bridge"): it joined the network,
 * but it is not a player to connect to; it pairs with the code on its screen. */
export const BRIDGE_REDIRECT_FRAGMENT = "#splanc-bridge";

/** The bridge's LAN address when `redirect` came from a Splanc bridge, else null. */
export function bridgeHostFromRedirect(redirect: string): string | null {
  try {
    const u = new URL(redirect);
    return u.hash === BRIDGE_REDIRECT_FRAGMENT && u.hostname ? u.hostname : null;
  } catch {
    return null;
  }
}

/** The player's WS endpoint from Improv's redirect URL (the device answers
 * e.g. "http://192.168.1.50/"): ws on the bring-up port until TLS lands. Null
 * for a bridge's redirect (see `bridgeHostFromRedirect`). */
export function wsUrlFromRedirect(redirect: string): string | null {
  try {
    const u = new URL(redirect);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.hash === BRIDGE_REDIRECT_FRAGMENT) return null;
    // The player speaks wss on 443 (TLS terminated on-device), so the hosted
    // https app can reach it directly — no mixed-content wall, no relay. Derive
    // that from whatever address the device reported (http://<ip>/ over BLE).
    // A one-time self-signed-cert accept (certApprovalUrl → https://<ip>/) is
    // handled by the connect flow.
    return `wss://${u.hostname}/ws`;
  } catch {
    return null;
  }
}

export function bleAvailable(): boolean {
  // In the native wrapper the Capacitor BLE plugin provisions over CoreBluetooth
  // (iOS) / the Android BLE stack, so BLE is available regardless of WebKit's
  // missing Web Bluetooth. In a plain browser it's gated on Web Bluetooth.
  if (isNativePlatform()) return true;
  return typeof navigator !== "undefined" && "bluetooth" in navigator;
}

/** A picked Improv device (from `requestImprovDevice`). */
export interface ImprovDevice {
  /** Stable, origin-scoped id for this physical device (Web Bluetooth). Lets us
   * tell whether the user re-picked the SAME device when re-discovering. */
  id?: string;
  /** Advertised name at pick time (the device's Bluetooth name). */
  name?: string;
  gatt?: {
    connect(): Promise<{
      getPrimaryService(uuid: string): Promise<{
        getCharacteristic(uuid: string): Promise<BleChar>;
      }>;
    }>;
    disconnect(): void;
  };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Retry a GATT operation sequence. Android's Bluetooth stack routinely fails
 * the first connect / service-discovery with "GATT operation failed for
 * unknown reason", then succeeds on a retry — so wrap the whole
 * connect+discover block, not individual calls.
 */
export async function retryGatt<T>(
  fn: () => Promise<T>,
  opts: {
    attempts?: number;
    onRetry?: (attempt: number, err: unknown) => void;
    delayMs?: (attempt: number) => number;
    sleepFn?: (ms: number) => Promise<void>;
    /** Stop retrying once aborted (the failure is then the abort, not a flake). */
    signal?: AbortSignal | undefined;
  } = {},
): Promise<T> {
  const attempts = opts.attempts ?? 4;
  const delayMs = opts.delayMs ?? ((a) => 400 * a);
  const sleepFn = opts.sleepFn ?? sleep;
  let lastErr: unknown;
  for (let i = 1; i <= attempts; i++) {
    if (opts.signal?.aborted) throw cancelledError();
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (opts.signal?.aborted) throw cancelledError();
      if (i < attempts) {
        opts.onRetry?.(i, e);
        await sleepFn(delayMs(i));
      }
    }
  }
  throw lastErr;
}

/**
 * Show the Bluetooth device chooser. MUST be the first async thing the
 * click handler does: `requestDevice` demands an unconsumed user gesture,
 * and even a `prompt()` beforehand consumes it — so pick the device first,
 * ask for credentials after.
 */
export async function requestImprovDevice(): Promise<ImprovDevice> {
  // HITL app-driver (virtual-BLE mode): substitute a virtual Improv peripheral (no
  // real radio). Dynamic-imported so virtualBle never enters the production bundle.
  // In real-BLE mode the driver falls through to Web Bluetooth below — the emulator
  // lane pairs with a software Bumble peripheral over its Netsim controller.
  if (driverUsesVirtualBle()) {
    const { makeVirtualImprovDevice } = await import("./virtualBle");
    return makeVirtualImprovDevice();
  }
  // Web Bluetooth path only. The native wrapper doesn't come through here — it
  // runs its own named scan + picker (ui/screens/blePicker.ts via
  // net/capacitorImprov.ts), since the plugin's built-in chooser can't show
  // device names on iOS. Callers branch on isNativePlatform() (see addDevice.ts).
  const bt = (navigator as { bluetooth?: { requestDevice(o: unknown): Promise<unknown> } })
    .bluetooth;
  if (!bt) throw new Error("Web Bluetooth is unavailable in this browser");
  return (await bt.requestDevice({
    filters: [{ services: [IMPROV_SERVICE] }],
  })) as ImprovDevice;
}

function cancelledError(): ImprovError {
  return new ImprovError("cancelled", "stopped waiting for the device");
}

export interface ProvisionOpts {
  /** Abort to stop waiting (the user went back to edit the Wi-Fi details): the
   * promise rejects with an `ImprovError` of kind "cancelled" and the BLE link drops. */
  signal?: AbortSignal | undefined;
}

/**
 * Provision a picked device: send credentials, await the device's redirect
 * URL strings (typically one: its http address on the joined network).
 * Failures reject with an `ImprovError` whose `kind` says what to fix (a
 * rejected password, an SSID the device can't hear, a timeout, a cancel).
 */
export async function provisionViaBle(
  device: ImprovDevice,
  ssid: string,
  password: string,
  onStatus: (msg: string) => void = () => undefined,
  opts: ProvisionOpts = {},
): Promise<string[]> {
  const gatt = device.gatt;
  if (!gatt) throw new Error("device has no GATT server");
  const { signal } = opts;
  if (signal?.aborted) throw cancelledError();
  onStatus("Connecting…");

  // Android's BLE stack flakes "GATT operation failed for unknown reason" on
  // the first attempt(s) — and NOT only at connect: service discovery,
  // startNotifications and writeValue fail the same way. The old code retried
  // just connect+discover, so a flake at subscribe/write threw the whole thing
  // and the user had to re-click. Wrap the ENTIRE GATT handshake (connect →
  // settle → discover → subscribe → send credentials) in the retry, with a
  // full disconnect between tries, so one button press succeeds.
  const { rpcResult, errorState } = await retryGatt(
    async () => {
      const server = await gatt.connect();
      // Some Android stacks resolve connect() before the link is really ready;
      // a short settle before the first GATT op avoids an immediate failure.
      await sleep(300);
      const service = await server.getPrimaryService(IMPROV_SERVICE);
      const rpcCommand = await service.getCharacteristic(CHAR_RPC_COMMAND);
      const rpcResult = await service.getCharacteristic(CHAR_RPC_RESULT);
      const errorState = await service.getCharacteristic(CHAR_ERROR_STATE);
      // Subscribe BEFORE writing so the device's reply is never missed; both
      // of these are inside the retry because they flake too.
      await rpcResult.startNotifications();
      await errorState.startNotifications();
      onStatus("Sending WiFi credentials…");
      await rpcCommand.writeValue(buildWifiSettings(ssid, password));
      return { rpcResult, errorState };
    },
    {
      attempts: 5,
      signal,
      onRetry: (attempt) => {
        try {
          gatt.disconnect(); // clean slate — the next connect re-discovers
        } catch {
          // already disconnected — fine
        }
        onStatus(`Connecting (retry ${attempt})…`);
      },
    },
  );

  // Network-join phase: the player now tries to join WiFi and reports back on
  // the (already-subscribed) result/error notifications. The device joins
  // seconds after the write, so attaching listeners here misses nothing. This
  // is NOT a GATT flake, so it is not wrapped in the BLE retry — just a
  // generous timeout.
  if (signal?.aborted) {
    try {
      gatt.disconnect();
    } catch {
      // already disconnected — fine
    }
    throw cancelledError();
  }
  onStatus("Waiting for the device to join the network…");
  return new Promise<string[]>((resolve, reject) => {
    // Listeners from an earlier attempt on the same characteristics (a retry after a
    // wrong password re-uses the connected device) stay attached; `done` makes each
    // attempt's handlers inert once that attempt settled.
    let done = false;
    const finish = (): boolean => {
      if (done) return false;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      return true;
    };
    const timer = setTimeout(() => {
      if (finish())
        reject(new ImprovError("timeout", "timed out waiting for the device to join the network"));
    }, JOIN_TIMEOUT_MS);
    const onAbort = (): void => {
      if (!finish()) return;
      // Drop the link: frees the device's shared radio; a retry reconnects.
      try {
        gatt.disconnect();
      } catch {
        // already disconnected — fine
      }
      reject(cancelledError());
    };
    signal?.addEventListener("abort", onAbort);
    rpcResult.addEventListener("characteristicvaluechanged", (ev) => {
      if (done) return;
      const dv = (ev.target as BleChar).value;
      if (!dv) return;
      const strings = parseRpcResult(new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength));
      if (strings) {
        finish();
        // Drop the BLE link now that the redirect is in hand. The player shares one
        // 2.4GHz radio between BLE and its WiFi/TLS stack and is heap-tight; holding the
        // BLE central open starves the wss TLS handshake on :443, so the app then hangs
        // in "connecting" forever. Freeing the radio here lets the very next step —
        // connecting to wss://<ip>/ws — complete. The device re-advertises after the
        // disconnect, and the redirect we already parsed is all the caller needs.
        // Best-effort: provisioning has already succeeded.
        try {
          gatt.disconnect();
        } catch {
          // already disconnected — fine
        }
        resolve(strings);
      }
    });
    errorState.addEventListener("characteristicvaluechanged", (ev) => {
      if (done) return;
      const dv = (ev.target as BleChar).value;
      const code = dv && dv.byteLength > 0 ? dv.getUint8(0) : 0;
      if (code !== ERROR_NONE && dv && finish()) {
        // The link stays up: a retry with corrected credentials re-sends at once.
        reject(improvErrorFromState(new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength), ssid));
      }
    });
  });
}

interface BleChar {
  value?: DataView;
  startNotifications(): Promise<unknown>;
  addEventListener(type: string, cb: (ev: { target: unknown }) => void): void;
  writeValue(data: Uint8Array): Promise<void>;
}
