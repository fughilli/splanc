/**
 * Per-device events (owner request on #801): what happened to a lamp that the
 * owner may want to look back on, kept on this phone and shown from the
 * device's card (ui/screens/deviceEventsSheet.ts). Today: restarts, with the
 * reason the lamp gives (welcome.last_reset) and how long it had been running.
 * The record is open for more kinds (a dropped connection, a failed join, an
 * OTA, a crash dump): add a kind, its `abnormal` rule and its sheet line.
 *
 * Bounded per device ({@link MAX_EVENTS_PER_DEVICE}, newest kept) and deduped
 * by boot: every reconnection sees the same boot again, which must not add a
 * second restart. Persisted in a dedicated IndexedDB database
 * (`splanc-device-events`), so it never joins the shared `ledmapper` DB's
 * version coordination; an in-memory fallback where IndexedDB is missing
 * (tests, private windows).
 */

import type { BootInfo, LastResetKind } from "../net/lastReset";
import { abnormal as abnormalReset } from "../net/lastReset";

/** Event kinds. Add new kinds here (and to {@link isAbnormal} and the sheet). */
export type DeviceEventKind = "restart";

interface DeviceEventBase {
  /** Unique per event (restart: the device + its boot). */
  id: string;
  /** deviceStore id of the lamp. */
  deviceId: string;
  kind: DeviceEventKind;
  /** When it happened (ms, this phone's clock). */
  at: number;
  /** When this phone learned of it (ms). */
  seenAt: number;
  /** Firmware the lamp ran when this was seen (welcome.fw_version / build). */
  firmware?: { version: string | null; build: string | null };
}

/** The lamp restarted: `at` is its boot time, from the uptime it reported. */
export interface RestartEvent extends DeviceEventBase {
  kind: "restart";
  reason: LastResetKind;
  /** Uptime the lamp reported when this phone saw the boot. */
  uptimeS: number;
  /** How long it had been running before this restart, when this phone knows (it saw
   * the previous boot and a later uptime). */
  ranForS?: number;
}

export type DeviceEvent = RestartEvent;

/** Kept per device: the newest. */
export const MAX_EVENTS_PER_DEVICE = 50;
/** Two sightings of a boot within this much are the same boot (clock jitter, the
 * uptime's whole seconds, the round trip). */
export const SAME_BOOT_MS = 30_000;

/** Something went wrong (the Report button): a crash, a hang, a power dip. */
export function isAbnormal(e: DeviceEvent): boolean {
  switch (e.kind) {
    case "restart":
      return abnormalReset(e.reason);
  }
}

/** The restart a welcome describes, or null (older firmware). */
export function restartEvent(
  deviceId: string,
  boot: BootInfo,
  nowMs: number,
  firmware?: { version: string | null; build: string | null },
): RestartEvent {
  return {
    id: `${deviceId}:boot:${Math.round(boot.bootedAtMs / 1000)}`,
    deviceId,
    kind: "restart",
    at: boot.bootedAtMs,
    seenAt: nowMs,
    reason: boot.kind,
    uptimeS: boot.uptimeS,
    ...(firmware ? { firmware } : {}),
  };
}

/**
 * Merge `e` into a device's events (newest first, bounded): a restart already
 * known (the same boot seen again) only updates how long that boot has run.
 * Returns the new list and whether `e` was new. Pure.
 */
export function mergeEvent(list: readonly DeviceEvent[], e: DeviceEvent): { events: DeviceEvent[]; added: boolean } {
  const events = list.map((x) => ({ ...x }));
  if (e.kind === "restart") {
    const same = events.find((x) => x.kind === "restart" && Math.abs(x.at - e.at) <= SAME_BOOT_MS);
    if (same) {
      same.uptimeS = Math.max(same.uptimeS, e.uptimeS);
      return { events, added: false };
    }
    // The boot before this one ran until (at most) this restart.
    const prev = events.filter((x) => x.kind === "restart" && x.at < e.at).sort((a, b) => b.at - a.at)[0];
    if (prev) prev.ranForS = Math.max(prev.uptimeS, Math.round((e.at - prev.at) / 1000));
  }
  events.push({ ...e });
  events.sort((a, b) => b.at - a.at);
  return { events: events.slice(0, MAX_EVENTS_PER_DEVICE), added: true };
}

/** Storage: one record per device (its events). */
export interface DeviceEventBackend {
  get(deviceId: string): Promise<DeviceEvent[]>;
  put(deviceId: string, events: DeviceEvent[]): Promise<void>;
  remove(deviceId: string): Promise<void>;
}

export function memoryBackend(): DeviceEventBackend {
  const m = new Map<string, DeviceEvent[]>();
  return {
    get: async (id) => (m.get(id) ?? []).map((e) => ({ ...e })),
    put: async (id, ev) => void m.set(id, ev.map((e) => ({ ...e }))),
    remove: async (id) => void m.delete(id),
  };
}

const DB_NAME = "splanc-device-events";
const STORE = "devices";

export function idbBackend(): DeviceEventBackend {
  let dbp: Promise<IDBDatabase> | null = null;
  const db = (): Promise<IDBDatabase> =>
    (dbp ??= new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: "deviceId" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  const run = <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | null): Promise<T | undefined> =>
    db().then(
      (d) =>
        new Promise<T | undefined>((resolve, reject) => {
          const tx = d.transaction([STORE], mode);
          const req = fn(tx.objectStore(STORE));
          tx.oncomplete = () => resolve(req ? (req.result as T) : undefined);
          tx.onerror = () => reject(tx.error);
        }),
    );
  return {
    get: async (id) => (await run<{ events?: DeviceEvent[] }>("readonly", (s) => s.get(id)))?.events ?? [],
    put: async (id, events) => void (await run("readwrite", (s) => s.put({ deviceId: id, events }))),
    remove: async (id) => void (await run("readwrite", (s) => s.delete(id))),
  };
}

type Listener = (deviceId: string) => void;

export class DeviceEventStore {
  private readonly listeners = new Set<Listener>();
  /** Writes per device run one after another (read-merge-write). */
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(private readonly backend: DeviceEventBackend) {}

  /** A device's events, newest first. Never throws (storage errors: none). */
  async list(deviceId: string): Promise<DeviceEvent[]> {
    try {
      return [...(await this.backend.get(deviceId))].sort((a, b) => b.at - a.at);
    } catch {
      return [];
    }
  }

  /** Record `e`; resolves true when it was new (not the same boot again). */
  record(e: DeviceEvent): Promise<boolean> {
    const prev = this.chains.get(e.deviceId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(async () => {
        const { events, added } = mergeEvent(await this.backend.get(e.deviceId), e);
        await this.backend.put(e.deviceId, events);
        if (added) for (const l of this.listeners) l(e.deviceId);
        return added;
      })
      .catch(() => false);
    this.chains.set(e.deviceId, next);
    return next;
  }

  /** Forget a device's events (the device was forgotten). */
  async clear(deviceId: string): Promise<void> {
    try {
      await this.backend.remove(deviceId);
    } catch {
      /* nothing kept */
    }
    for (const l of this.listeners) l(deviceId);
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

export const deviceEvents = new DeviceEventStore(typeof indexedDB !== "undefined" ? idbBackend() : memoryBackend());
