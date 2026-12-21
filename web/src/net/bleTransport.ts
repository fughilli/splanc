/**
 * Player-protocol transport over Bluetooth (Web Bluetooth / GATT).
 *
 * Why: accepting a device's self-signed TLS cert requires the browser to load
 * the device's https page, and a phone hotspot with no upstream internet
 * refuses to ("no internet, won't load") — so wss:// onboarding dead-ends. BLE
 * needs no cert, no LAN, no DHCP: it carries the full ledmapper.v1 protocol
 * offline. The device exposes a second GATT service alongside Improv (see
 * firmware/player_app/improv_ble.cpp): RX (app→device write) + TX (device→app
 * notify), a length-prefixed byte stream (bleFrame.ts).
 *
 * `BleSocket` implements the same `SocketLike` the WebSocket path uses, so it
 * drops straight into `LedMapperClient` via `socketFactory` — the client, its
 * chunked uploads, clock sync, and every RPC run unchanged over Bluetooth.
 */

import { driverUsesVirtualBle } from "../driver/guard";
import { FrameReassembler, chunkBytes, frameWithLength } from "./bleFrame";
import type { SocketFactory, SocketLike } from "./client";
import { IMPROV_SERVICE } from "./improv";

/** Player-transport GATT service + characteristics (must match the firmware
 * UUIDs in improv_ble.cpp). */
export const PLAYER_SERVICE_UUID = "9f5b0000-8a2e-4c1d-9b3a-1f0e2d3c4b5a";
const PLAYER_RX_UUID = "9f5b0001-8a2e-4c1d-9b3a-1f0e2d3c4b5a"; // app→device (write)
const PLAYER_TX_UUID = "9f5b0002-8a2e-4c1d-9b3a-1f0e2d3c4b5a"; // device→app (notify)
// Flow control (read + notify; firmware ble_ffi.rs player_credit_value): present on
// firmware that takes RX writes WITHOUT response. Value: [consumed u32 LE][window u8][0]
// [ATT MTU u16 LE] — how many RX writes the device has taken, how many may be in flight
// past that, and the MTU the link negotiated (a write without response must fit it).
const PLAYER_CREDIT_UUID = "9f5b0003-8a2e-4c1d-9b3a-1f0e2d3c4b5a";

// GATT write unit without flow control. The device negotiates MTU 247 (ATT payload 244), but
// stacks vary — 180 leaves comfortable headroom and matches the firmware notify chunk.
// With flow control the device states the MTU, and writes fill it.
const WRITE_CHUNK = 180;
// A flow-controlled link that hands back no credit this long has stopped taking writes
// (a firmware that lost one would otherwise hang the upload forever): close, so the client
// reconnects and the caller's request fails instead.
const CREDIT_STALL_MS = 8000;

// Upload window for the BLE transport (LedMapperClient.uploadChunkBytes). Kept
// small so each sharded map/topology/effect window — hence each length-prefixed
// GATT frame — fits the device's bounded BLE reassembly buffer, which is tight
// on the heapless-netstack build. 1 KB is a good round-trip/RAM balance.
export const BLE_UPLOAD_CHUNK_BYTES = 1024;
// The same on a flow-controlled link (BleSocket.uploadWindow): the device's frame cap
// (firmware ble_ffi.rs PLAYER_FRAME_MAX = 1536) minus the UploadChunk envelope, and how
// many windows may be in flight.
export const BLE_FAST_UPLOAD_BYTES = 1408;
export const BLE_FAST_UPLOAD_DEPTH = 4;

// WebSocket.readyState values (SocketLike mirrors them).
const SOCK_CONNECTING = 0;
const SOCK_OPEN = 1;
const SOCK_CLOSED = 3;

// --- Minimal Web Bluetooth typings (hand-rolled; no @types/web-bluetooth dep,
// matching net/improv.ts) ----------------------------------------------------
interface BleGattChar {
  value?: DataView;
  startNotifications(): Promise<unknown>;
  addEventListener(type: string, cb: (ev: { target: unknown }) => void): void;
  writeValueWithResponse?(data: BufferSource): Promise<void>;
  writeValueWithoutResponse?(data: BufferSource): Promise<void>;
  writeValue(data: BufferSource): Promise<void>;
  readValue?(): Promise<DataView>;
}

/** The credit characteristic's value (see PLAYER_CREDIT_UUID); null if malformed. */
export function parseCredit(dv: DataView): { consumed: number; window: number; mtu: number } | null {
  if (dv.byteLength < 8) return null;
  return { consumed: dv.getUint32(0, true), window: dv.getUint8(4), mtu: dv.getUint16(6, true) };
}
interface BleGattService {
  getCharacteristic(uuid: string): Promise<BleGattChar>;
}
interface BleGattServer {
  connect(): Promise<{ getPrimaryService(uuid: string): Promise<BleGattService> }>;
  disconnect(): void;
}
export interface BleDevice {
  id?: string;
  name?: string;
  gatt?: BleGattServer;
  addEventListener(type: string, cb: () => void): void;
}

/**
 * Known-devices key (a synthetic `ble:` URL) for a BLE-connected device.
 *
 * Key on Web Bluetooth's `device.id`, NOT the advertised name: the name is
 * user-editable and non-unique, so keying on it would (a) orphan a device's
 * record the moment the user renames it, and (b) merge two DISTINCT devices that
 * happen to share a display name into one entry. `device.id` is unique per
 * physical device and rename-invariant — the right scan-time identity.
 *
 * Its one weakness is that it can churn across sessions on some platforms
 * (Android Chrome / after a permission reset). That's reconciled by the
 * authoritative merge in deviceStore.applyWelcome on the device's `welcome` MAC
 * (esp_read_mac(ESP_MAC_BT) — a stable per-device identity, itself rename- and
 * session-invariant): on the next successful connect the two id-keyed records
 * collapse into one, and distinct MACs are never merged. So the MAC is the true
 * identity; `device.id` is just the best proxy available before we've connected.
 *
 * The URL is only a store key + display fallback — the live GATT link uses the
 * BleDevice object, not this string — so this choice affects dedup, never
 * connectivity. (Web Bluetooth always populates device.id; the fallback is
 * defensive.)
 */
export function bleDeviceUrl(device: Pick<BleDevice, "id" | "name">): string {
  return `ble:${device.id || "unknown"}`;
}

/** True for a Bluetooth device's store key (`ble:<id>`, from bleDeviceUrl or the
 * native Halloween connect). Such a key is NOT a socket URL: it can only be
 * reached through a BLE SocketFactory, never a WebSocket or the native WssBridge
 * (on iOS, handing it to URLSession's webSocketTask aborts the app). */
export function isBleUrl(url: string): boolean {
  return url.startsWith("ble:");
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** True if this browser exposes Web Bluetooth. */
export function bleAvailable(): boolean {
  return typeof navigator !== "undefined" && "bluetooth" in navigator;
}

/** Narrow the chooser to devices by advertised name (the kiosk QR's fixture:
 * `Lobby Lamp`, or every `Lobby*` of a mesh kiosk). Exact `name` wins over
 * `namePrefix`. `kioskMarker` ("Find the installation near me") lists only fixtures
 * whose scan response carries the kiosk marker (manufacturer data 0xFFFF 'K'). */
export interface BleNameFilter {
  name?: string;
  namePrefix?: string;
  kioskMarker?: boolean;
}

/** The `requestDevice` options for an optional name filter (pure; unit-tested).
 * No filter = every splanc device (they all advertise the Improv service). With
 * a name filter the Improv service may not be in the advertisement packet
 * alongside the name, so match on the name alone and list BOTH services as
 * optional so the GATT player socket (and Improv) are usable after connecting. */
export function bleRequestOptions(filter?: BleNameFilter): {
  filters: Record<string, unknown>[];
  optionalServices: string[];
} {
  if (filter?.kioskMarker) {
    return {
      // 0xFFFF 'K' (kiosk-mode.md "The advertisement"); the flags byte varies.
      filters: [{ manufacturerData: [{ companyIdentifier: 0xffff, dataPrefix: new Uint8Array([0x4b]) }] }],
      optionalServices: [PLAYER_SERVICE_UUID, IMPROV_SERVICE],
    };
  }
  if (filter?.name) {
    return { filters: [{ name: filter.name }], optionalServices: [PLAYER_SERVICE_UUID, IMPROV_SERVICE] };
  }
  if (filter?.namePrefix) {
    return { filters: [{ namePrefix: filter.namePrefix }], optionalServices: [PLAYER_SERVICE_UUID, IMPROV_SERVICE] };
  }
  return { filters: [{ services: [IMPROV_SERVICE] }], optionalServices: [PLAYER_SERVICE_UUID] };
}

/**
 * Show the Bluetooth chooser and return the picked device. MUST be the first
 * async call in a click handler — `requestDevice` demands an unconsumed user
 * gesture. Without a filter we match the Improv service (every splanc device
 * advertises it) and list the player service as optional so we may use it after
 * connecting; `filter` narrows the chooser by advertised name instead.
 */
export async function requestBleDevice(filter?: BleNameFilter): Promise<BleDevice> {
  // HITL app-driver (virtual-BLE mode): substitute a virtual player peripheral (no
  // real radio). Real-BLE mode falls through to Web Bluetooth (emulator lane).
  if (driverUsesVirtualBle()) {
    const { makeVirtualPlayerDevice } = await import("./virtualBle");
    return makeVirtualPlayerDevice();
  }
  const bt = (
    navigator as {
      bluetooth?: { requestDevice(o: unknown): Promise<unknown> };
    }
  ).bluetooth;
  if (!bt) throw new Error("Web Bluetooth is unavailable in this browser");
  return (await bt.requestDevice(bleRequestOptions(filter))) as BleDevice;
}

/**
 * Chrome's rejection when the phone's controller gave up establishing the link
 * (HCI 0x3E, "Connection Failed to be Established"): the device got the connect
 * request and answered on time, but the phone never received a reply in the
 * link's first six events. An SDR proved the device's replies valid, on time and
 * louder than the phone (ble-connfix, 2026-12-20); a Linux (BlueZ) central hit
 * it 0 times in ~270 links to the same device, the phone ~0.5-1% of connects. A
 * phone-controller miss, so it is
 * retried silently instead of surfacing as a failed connect.
 */
export function isEstablishFailure(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /connection attempt failed/i.test(msg);
}

/**
 * A link lost during the socket's setup (connect resolved, then the link went down before
 * discovery and subscribe finished). On air (ble-connfix SDR, 2026-12-21) this is the same
 * phone miss as above: the phone stops hearing the device's valid, on-time replies,
 * misses the ack of its own 7.5 ms connection update, keeps the old interval while the
 * device applies the update at its instant, and the link times out. Chrome then rejects
 * the pending discovery with "GATT Server is disconnected". Retried silently like an
 * establish failure; a link lost after the socket opened is reported as a close.
 */
export function isSetupLoss(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /gatt server is disconnected|gattserverdisconnected/i.test(msg);
}

/** Link attempts per socket open when the phone fails to establish or loses the link
 * during setup. */
export const SETUP_ATTEMPTS = 3;

/**
 * Run `attempt` (connect + setup) until it succeeds, retrying immediately when it failed
 * on an establish failure or a setup loss (above). Any other error is thrown as is. The
 * device holds a dead link until its supervision timeout and then advertises again; the
 * retry's connect simply waits for that.
 */
export async function retrySetup<T>(
  attempt: (n: number) => Promise<T>,
  attempts: number = SETUP_ATTEMPTS,
): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await attempt(i);
    } catch (e) {
      if (i >= attempts || !(isEstablishFailure(e) || isSetupLoss(e))) throw e;
    }
  }
}

/**
 * A `SocketLike` backed by the device's player GATT service. Connecting is
 * async (GATT discovery + subscribe) but the constructor returns immediately in
 * CONNECTING and fires `onopen`/`onclose` once settled — same contract as
 * WebSocket, so `LedMapperClient` treats it identically.
 */
export class BleSocket implements SocketLike {
  readyState: number = SOCK_CONNECTING;
  onopen: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;

  /** Transport counters (the BLE upload benchmark, driver/bleBench.ts, reads them). */
  /** Why the socket failed, first cause only (diagnostics: the benchmark page logs it). */
  lastError: string | null = null;
  readonly stats = { writes: 0, bytesOut: 0, writeMs: 0, notifies: 0, bytesIn: 0, creditWaitMs: 0 };

  /** Flow-controlled (writes without response) — the device has the credit
   * characteristic. Uploads may then keep more than one window in flight. */
  get flowControlled(): boolean {
    return this.credit !== null;
  }

  /** SocketLike.uploadWindow: on a flow-controlled link, bigger upload windows (still
   * inside the device's 1536-byte frame cap with the UploadChunk envelope) and several
   * in flight. Undefined on the legacy path (one window per ack round trip). */
  get uploadWindow(): { bytes: number; depth: number } | undefined {
    return this.credit ? { bytes: BLE_FAST_UPLOAD_BYTES, depth: BLE_FAST_UPLOAD_DEPTH } : undefined;
  }

  // Flow control state (null: the legacy write-with-response path). `sent` counts RX
  // writes like the device's `consumed` (both wrap at 2^32).
  private credit: { consumed: number; window: number; mtu: number } | null = null;
  private sent = 0;
  private creditWake: (() => void) | null = null;

  private readonly device: BleDevice;
  private rx: BleGattChar | null = null;
  private readonly reasm = new FrameReassembler();
  // GATT forbids overlapping writes; serialize them on a promise chain.
  private writeChain: Promise<void> = Promise.resolve();

  constructor(device: BleDevice) {
    this.device = device;
    void this.open();
  }

  private async open(): Promise<void> {
    try {
      const gatt = this.device.gatt;
      if (!gatt) throw new Error("device has no GATT server");
      this.device.addEventListener("gattserverdisconnected", this.onDisconnected);
      // A link the phone failed to establish, or lost before setup finished, is
      // retried here silently (isEstablishFailure, isSetupLoss).
      await retrySetup((n) => this.setupOnce(gatt, n));
      if (this.readyState !== SOCK_CONNECTING) return; // closed while opening
      this.readyState = SOCK_OPEN;
      this.onopen?.();
    } catch (e) {
      this.lastError ??= `open: ${e instanceof Error ? e.message : String(e)}`;
      this.fail();
    }
  }

  // Setup attempt in progress (a superseded attempt's late awaits must not touch the
  // socket), and the wake that ends it when its link goes down.
  private attempt = 0;
  private lostWake: (() => void) | null = null;

  // During setup a lost link fails only the current attempt (open() may retry); once
  // open, the device dropped the link (out of range, powered off): the client's backoff
  // makes a fresh BleSocket, so just report the close.
  private readonly onDisconnected = (): void => {
    if (this.readyState === SOCK_CONNECTING) {
      this.lostWake?.();
      return;
    }
    this.lastError ??= "gattserverdisconnected";
    this.fail();
  };

  /** One link attempt: connect, discover, subscribe. Rejects with a setup loss if its
   * link goes down first (Chrome may leave a GATT call pending across a disconnect). The
   * loss wake is armed only once this attempt's connect resolved, so a late event from
   * the previous attempt's link cannot end this one. */
  private setupOnce(gatt: NonNullable<BleDevice["gatt"]>, n: number): Promise<void> {
    this.attempt = n;
    this.lostWake = null;
    let wake: () => void = () => undefined;
    const lost = new Promise<never>((_, reject) => {
      wake = () => reject(new Error("gattserverdisconnected during setup"));
    });
    const run = this.setup(gatt, n, () => {
      this.lostWake = wake;
    });
    run.catch(() => undefined); // a superseded attempt's late rejection
    lost.catch(() => undefined);
    return Promise.race([run, lost]).finally(() => {
      if (this.attempt === n) this.lostWake = null;
    });
  }

  private async setup(gatt: NonNullable<BleDevice["gatt"]>, n: number, armLoss: () => void): Promise<void> {
    const live = (): void => {
      if (this.attempt !== n || this.readyState !== SOCK_CONNECTING) {
        throw new Error("gattserverdisconnected: setup attempt superseded");
      }
    };
    const server = await gatt.connect();
    live();
    armLoss();
    // Some stacks resolve connect() before the link is usable (see improv.ts).
    await sleep(200);
    live();
    const svc = await server.getPrimaryService(PLAYER_SERVICE_UUID);
    live();
    const rx = await svc.getCharacteristic(PLAYER_RX_UUID);
    const tx = await svc.getCharacteristic(PLAYER_TX_UUID);
    live();
    this.rx = rx;
    // Same listener object on every attempt: Chrome may hand back the same
    // characteristic after a reconnect, and a duplicate listener would double frames.
    tx.addEventListener("characteristicvaluechanged", this.onNotify);
    await tx.startNotifications();
    live();
    await this.openCredit(svc);
    live();
  }

  private readonly onNotify = (ev: { target: unknown }): void => {
    const dv = (ev.target as BleGattChar).value;
    if (!dv) return;
    const bytes = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
    this.stats.notifies++;
    this.stats.bytesIn += bytes.length;
    for (const frame of this.reasm.push(bytes)) this.onmessage?.({ data: frame });
  };

  /** Subscribe to the credit characteristic if the firmware has one (else stay on the
   * legacy path: an older firmware, or a native adapter without reads / writes without
   * response). */
  private async openCredit(svc: { getCharacteristic(uuid: string): Promise<BleGattChar> }): Promise<void> {
    if (!this.rx?.writeValueWithoutResponse) return;
    let ch: BleGattChar;
    try {
      ch = await svc.getCharacteristic(PLAYER_CREDIT_UUID);
      if (!ch.readValue) return;
      ch.addEventListener("characteristicvaluechanged", this.onCreditNotify);
      await ch.startNotifications();
      const c = parseCredit(await ch.readValue());
      if (!c) return;
      // Writes counted before this read (none yet: the socket isn't open) are in `consumed`.
      this.sent = c.consumed;
      this.credit = c;
    } catch {
      this.credit = null; // no such characteristic: the legacy path
    }
  }

  private readonly onCreditNotify = (ev: { target: unknown }): void => {
    const dv = (ev.target as BleGattChar).value;
    const c = dv ? parseCredit(dv) : null;
    if (c) this.onCredit(c);
  };

  private onCredit(c: { consumed: number; window: number; mtu: number }): void {
    if (!this.credit) return;
    this.credit = c;
    const wake = this.creditWake;
    this.creditWake = null;
    wake?.();
  }

  /** Writes in flight past what the device has consumed (u32 wrap-safe). */
  private inFlight(): number {
    return (this.sent - (this.credit?.consumed ?? this.sent)) >>> 0;
  }

  /** Resolve once another write may go out (or the link stalled: throws). */
  private async awaitCredit(): Promise<void> {
    const t0 = performance.now();
    while (this.credit && this.credit.window > 0 && this.inFlight() >= this.credit.window) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const woke = await new Promise<boolean>((resolve) => {
        this.creditWake = () => resolve(true);
        timer = setTimeout(() => resolve(false), CREDIT_STALL_MS);
      });
      clearTimeout(timer);
      if (!woke && this.inFlight() >= (this.credit?.window ?? 0)) throw new Error("BLE flow control stalled");
    }
    this.stats.creditWaitMs += performance.now() - t0;
  }

  send(data: string | Uint8Array): void {
    // The player protocol is binary framing only; strings are never sent.
    if (typeof data === "string" || !this.rx || this.readyState !== SOCK_OPEN) return;
    const rx = this.rx;
    const framed = frameWithLength(data);
    this.writeChain = this.writeChain.then(async () => {
      if (this.readyState !== SOCK_OPEN) return;
      try {
        // Chunked at write time: the MTU the device reports can change between sends.
        const unit = this.credit ? Math.max(20, this.credit.mtu - 3) : WRITE_CHUNK;
        for (const c of chunkBytes(framed, unit)) {
          // A subarray view's backing buffer is larger than the chunk; copy so
          // the GATT write sees exactly the chunk bytes.
          const buf = c.slice();
          const t0 = performance.now();
          if (this.credit && this.credit.window > 0 && rx.writeValueWithoutResponse) {
            // Flow-controlled: no ATT round trip per write, so several writes ride each
            // connection event; the device's credits keep its receive ring from overflowing.
            await this.awaitCredit();
            this.sent = (this.sent + 1) >>> 0;
            await rx.writeValueWithoutResponse(buf);
          } else {
            // The device counts these too (window 0: a link still at 27-octet PDUs).
            if (this.credit) this.sent = (this.sent + 1) >>> 0;
            if (rx.writeValueWithResponse) await rx.writeValueWithResponse(buf);
            else await rx.writeValue(buf);
          }
          this.stats.writeMs += performance.now() - t0;
          this.stats.writes++;
          this.stats.bytesOut += buf.length;
        }
      } catch (e) {
        this.lastError ??= `write: ${e instanceof Error ? e.message : String(e)}`;
        this.fail();
      }
    });
  }

  close(): void {
    if (this.readyState === SOCK_CLOSED) return;
    try {
      this.device.gatt?.disconnect();
    } catch {
      // already down
    }
    this.fail();
  }

  private fail(): void {
    if (this.readyState === SOCK_CLOSED) return;
    this.readyState = SOCK_CLOSED;
    this.onclose?.();
  }
}

/** A `SocketFactory` bound to an already-picked device — hand to
 * `LedMapperClient`. The url is ignored (BLE has no address); each call (incl.
 * the client's reconnect) opens a fresh GATT link to the same device. */
export function bleSocketFactory(device: BleDevice): SocketFactory {
  return (_url: string) => new BleSocket(device);
}
