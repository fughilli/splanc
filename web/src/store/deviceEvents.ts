/**
 * Per-device events (owner request on #801): what happened to a lamp that the
 * owner may want to look back on, kept on this phone and shown from the
 * device's card (ui/screens/deviceEventsSheet.ts). Today: restarts, with the
 * reason the lamp gives (welcome.last_reset) and how long it had been running.
 * Also every lost connection to the lamp, with why (net/closeReason.ts): the
 * close code and reason, who closed it, the timeout that fired. Repeats of the
 * same kind of close coalesce into one entry ("5x in 2 min"), so a lamp that is
 * off while the app keeps retrying doesn't flood the list.
 * And the lamp's own incidents (its incident ring, net/deviceLogRecords.ts: a session
 * it dropped, a crash, a Wi-Fi drop, a stalled loop), read after each connect and
 * deduped by boot + uptime.
 * And scenes (net/scenes.ts): one saved, cued or deleted from this phone, with each mesh
 * lamp's answer, so a lamp that refused a cue can be looked up later (owner rule: device
 * events, not toasts).
 * And a change that didn't reach the mesh (net/client.ts): the gateway kept refusing it as
 * busy and the app's own re-sends gave up (owner rule: device events, not toasts).
 * And a schedule, loop or scene for the whole mesh that this lamp missed (#2178), until a
 * later save reaches it.
 * The record is open for more kinds (a failed join, an OTA, a crash dump): add
 * a kind, its `abnormal` rule and its sheet line.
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
import { closeSignature, isAbnormalClose, type SocketCloseInfo } from "../net/closeReason";
import type { IncidentRecord } from "../net/deviceLogRecords";

/** Event kinds. Add new kinds here (and to {@link isAbnormal} and the sheet). */
export type DeviceEventKind = "restart" | "connection" | "address" | "incident" | "scene" | "missed" | "change";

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
  /** A mesh member that restarted, seen through this lamp (its telemetry, #1424). */
  member?: { node: number; name: string };
}

/** The app lost its connection to the lamp (or a connect attempt failed): `at` is the
 * latest such close, `close` its record; `count` repeats of the same close (same cause,
 * code and phase) within {@link COALESCE_MS} of each other are folded in. */
export interface ConnectionEvent extends DeviceEventBase {
  kind: "connection";
  close: SocketCloseInfo;
  /** The app was in the background (the phone suspends sockets there). */
  background: boolean;
  /** Unexpected (gets Report): see closeReason.isAbnormalClose. */
  abnormal: boolean;
  /** How many closes this entry stands for (1 = just this one). */
  count: number;
  /** The first of them (ms). */
  firstAt: number;
}

/** The lamp stopped answering at its saved address and was found, by its MAC, at
 * another one (a new DHCP lease after a power cut, F3): the app now dials `to`. */
export interface AddressEvent extends DeviceEventBase {
  kind: "address";
  /** The address it had (host[:port]). */
  from: string;
  /** Where it answered (host[:port]). */
  to: string;
  /** How it was found (net/redial.ts RedialSource). */
  via: string;
}


/** An incident the lamp recorded itself (its incident ring, docs/design/device-log.md):
 * `id` is the chip + its boot + uptime, so reading the ring again adds nothing. */
export interface IncidentEvent extends DeviceEventBase {
  kind: "incident";
  /** The decoded record. */
  incident: IncidentRecord;
  /** 0 = the chip that answered (the lamp, or a P4 lamp's front end); 1 = the P4. */
  source: number;
  /** A mesh member's node, read through the gateway; 0 = this lamp. */
  node: number;
  /** "Lamp: reply write stalled 3 s (no ACK) · heap 31 KB free, largest 14 KB · RSSI -71". */
  line: string;
  abnormal: boolean;
  /** Where `at` came from: the lamp's clock, its uptime (this boot), or when it was read. */
  atFrom: "lamp_clock" | "uptime" | "seen";
}

/** A scene this phone saved, cued or deleted through the lamp (net/scenes.ts), with each
 * lamp's answer when it went to the whole mesh. */
export interface SceneEvent extends DeviceEventBase {
  kind: "scene";
  action: "saved" | "cued" | "deleted";
  sceneId: string;
  sceneName: string;
  /** Every lamp took it. */
  ok: boolean;
  /** "Saved on all 3 lamps", or why it was refused. */
  line: string;
  /** Each lamp's answer (a mesh write); absent for a lamp in no mesh. */
  members?: { node: number; name: string; ok: boolean; text: string }[];
}

/** A whole-mesh change the gateway kept refusing (busy) after the app's re-sends
 * (net/meshResend.ts BUSY_GIVE_UP_MS): the lamps may still show the value before it. */
export interface ChangeEvent extends DeviceEventBase {
  kind: "change";
  /** "the mesh is busy, try again". */
  line: string;
}

/** "look": what the lamps of the mesh show together (store/meshNewerLook.ts). */
export type MissedItem = "schedule" | "loop" | "scene" | "look";

/** This lamp didn't get a change saved for its whole mesh (it was off or out of reach). */
export interface MissedEvent extends DeviceEventBase {
  kind: "missed";
  item: MissedItem;
  /** Its name ("" when it has none). */
  name: string;
  /** The change was a deletion. */
  deleted: boolean;
  /** Schedule: the rules it touched, each with what the other lamps had before the first
   * change this lamp missed (net/catchUp.ts). The app catches the lamp up with them. */
  rules?: MissedRule[];
  /** Waits for the user's tap: the lamp has another version, or its firmware can't tell. */
  ask?: "differs" | "unknown";
}

export interface MissedRule {
  id: number;
  /** null: none; undefined: not known. */
  before?: number | null | undefined;
}

export type DeviceEvent = RestartEvent | ConnectionEvent | AddressEvent | IncidentEvent | SceneEvent | MissedEvent | ChangeEvent;

/** Repeats of the same close this close together are one entry (sliding). */
export const COALESCE_MS = 2 * 60_000;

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
    case "connection":
    case "incident":
      return e.abnormal;
    case "address":
    case "missed":
      return false;
    case "scene":
      return !e.ok;
    case "change":
      return true;
  }
}

/** The Events entry for a scene saved / cued / deleted (`members`: a mesh write's answers). */
export function sceneEvent(
  deviceId: string,
  o: Pick<SceneEvent, "action" | "sceneId" | "sceneName" | "ok" | "line"> & { members?: SceneEvent["members"] },
  nowMs: number,
): SceneEvent {
  return {
    id: `${deviceId}:scene:${o.action}:${o.sceneId}:${nowMs}`,
    deviceId,
    kind: "scene",
    at: nowMs,
    seenAt: nowMs,
    action: o.action,
    sceneId: o.sceneId,
    sceneName: o.sceneName,
    ok: o.ok,
    line: o.line,
    ...(o.members?.length ? { members: o.members.map((m) => ({ ...m })) } : {}),
  };
}

/** The Events entry for a whole-mesh change that didn't get through (the mesh stayed busy). */
export function changeEvent(deviceId: string, line: string, nowMs: number): ChangeEvent {
  return { id: `${deviceId}:change:${nowMs}`, deviceId, kind: "change", at: nowMs, seenAt: nowMs, line };
}

/** One entry per lamp and item: the newest change it missed. */
export function missedEventId(deviceId: string, w: { item: MissedItem; itemId: string | number }): string {
  return `${deviceId}:missed:${w.item}:${w.itemId}`;
}

/** The Events entry for a lamp that missed a change for its whole mesh. */
export function missedEvent(
  deviceId: string,
  w: { item: MissedItem; itemId: string | number; name: string; deleted?: boolean; rules?: MissedRule[] },
  nowMs: number,
): MissedEvent {
  return {
    id: missedEventId(deviceId, w),
    deviceId,
    kind: "missed",
    at: nowMs,
    seenAt: nowMs,
    item: w.item,
    name: w.name,
    deleted: w.deleted ?? false,
    ...(w.rules?.length ? { rules: w.rules } : {}),
  };
}

/** The Events entry for a lamp found at a new address. */
export function addressEvent(deviceId: string, from: string, to: string, via: string, nowMs: number): AddressEvent {
  return { id: `${deviceId}:addr:${nowMs}`, deviceId, kind: "address", at: nowMs, seenAt: nowMs, from, to, via };
}

/** The Events entry for a lost connection (close record from client.ts). */
export function connectionEvent(
  deviceId: string,
  close: SocketCloseInfo,
  nowMs: number,
  opts: { background?: boolean; firmware?: { version: string | null; build: string | null } } = {},
): ConnectionEvent {
  const background = opts.background ?? false;
  return {
    id: `${deviceId}:conn:${nowMs}`,
    deviceId,
    kind: "connection",
    at: nowMs,
    seenAt: nowMs,
    close,
    background,
    abnormal: isAbnormalClose(close, background),
    count: 1,
    firstAt: nowMs,
    ...(opts.firmware ? { firmware: opts.firmware } : {}),
  };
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
export function mergeEvent(
  list: readonly DeviceEvent[],
  e: DeviceEvent,
): { events: DeviceEvent[]; added: boolean; changed?: boolean } {
  // A newer change to the same item takes the place of the one missed before; the lamp still
  // has the version from before the first one.
  const old = e.kind === "missed" ? list.find((x): x is MissedEvent => x.kind === "missed" && x.id === e.id) : undefined;
  if (e.kind === "missed" && old?.rules) {
    const touched = (e.rules ?? []).filter((r) => !old.rules!.some((o) => o.id === r.id));
    e = { ...e, rules: [...old.rules, ...touched] };
  }
  const events = list.filter((x) => e.kind !== "missed" || x.id !== e.id).map((x) => ({ ...x }));
  if (e.kind === "restart") {
    // A member's restarts and the lamp's own are separate histories.
    const restarts = events.filter((x): x is RestartEvent => x.kind === "restart" && x.member?.node === e.member?.node);
    const same = restarts.find((x) => Math.abs(x.at - e.at) <= SAME_BOOT_MS);
    if (same) {
      same.uptimeS = Math.max(same.uptimeS, e.uptimeS);
      return { events, added: false };
    }
    // The boot before this one ran until (at most) this restart.
    const prev = restarts.filter((x) => x.at < e.at).sort((a, b) => b.at - a.at)[0];
    if (prev) prev.ranForS = Math.max(prev.uptimeS, Math.round((e.at - prev.at) / 1000));
  } else if (e.kind === "incident") {
    // The same record read again (every connect reads the ring).
    if (events.some((x) => x.id === e.id)) return { events, added: false };
  } else if (e.kind === "connection") {
    // The same close again, soon after the last one: fold it in ("5x in 2 min").
    const last = events
      .filter((x): x is ConnectionEvent => x.kind === "connection")
      .sort((a, b) => b.at - a.at)[0];
    if (
      last &&
      last.abnormal === e.abnormal &&
      closeSignature(last.close) === closeSignature(e.close) &&
      e.at >= last.at &&
      e.at - last.at <= COALESCE_MS
    ) {
      last.count += e.count;
      last.at = e.at;
      last.seenAt = e.seenAt;
      last.close = e.close;
      last.background = e.background;
      events.sort((a, b) => b.at - a.at);
      return { events, added: false, changed: true };
    }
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

  /** Record `e`; resolves true when it was new (not the same boot again, nor a repeat
   * folded into the last connection entry). */
  record(e: DeviceEvent): Promise<boolean> {
    const prev = this.chains.get(e.deviceId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(async () => {
        const { events, added, changed } = mergeEvent(await this.backend.get(e.deviceId), e);
        await this.backend.put(e.deviceId, events);
        if (added || changed) for (const l of this.listeners) l(e.deviceId);
        return added;
      })
      .catch(() => false);
    this.chains.set(e.deviceId, next);
    return next;
  }

  /** Carry a device's events to its new id (deviceStore.readdress moved its record). */
  move(from: string, to: string): Promise<void> {
    if (from === to) return Promise.resolve();
    const prev = Promise.all([this.chains.get(from), this.chains.get(to)]);
    const next = prev
      .catch(() => undefined)
      .then(async () => {
        const moved = (await this.backend.get(from)).map((e) => ({ ...e, deviceId: to }));
        if (moved.length === 0) return;
        const merged = [...(await this.backend.get(to)), ...moved].sort((a, b) => b.at - a.at);
        await this.backend.put(to, merged.slice(0, MAX_EVENTS_PER_DEVICE));
        await this.backend.remove(from);
        for (const l of this.listeners) {
          l(from);
          l(to);
        }
      })
      .catch(() => undefined);
    this.chains.set(from, next);
    this.chains.set(to, next);
    return next;
  }

  /** Change one event in place (e.g. the lamp's own close reason on a connection entry).
   * `fn` returns the new event, or null to leave it. Resolves true when it changed. */
  update(deviceId: string, id: string, fn: (e: DeviceEvent) => DeviceEvent | null): Promise<boolean> {
    const prev = this.chains.get(deviceId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(async () => {
        const list = await this.backend.get(deviceId);
        const i = list.findIndex((x) => x.id === id);
        if (i < 0) return false;
        const n = fn({ ...list[i]! } as DeviceEvent);
        if (!n) return false;
        list[i] = n;
        await this.backend.put(deviceId, list);
        for (const l of this.listeners) l(deviceId);
        return true;
      })
      .catch(() => false);
    this.chains.set(deviceId, next);
    return next;
  }

  /** Forget the changes a lamp missed: it left the mesh. */
  async dropMissed(deviceId: string): Promise<void> {
    for (const e of await this.list(deviceId)) if (e.kind === "missed") await this.drop(deviceId, e.id);
  }

  /** Take one event out (a missed change that has reached the lamp since). */
  drop(deviceId: string, id: string): Promise<void> {
    const prev = this.chains.get(deviceId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(async () => {
        const list = await this.backend.get(deviceId);
        const left = list.filter((x) => x.id !== id);
        if (left.length === list.length) return;
        await this.backend.put(deviceId, left);
        for (const l of this.listeners) l(deviceId);
      })
      .catch(() => undefined);
    this.chains.set(deviceId, next);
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
