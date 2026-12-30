/**
 * The lamp's side of its Events (docs/design/device-log.md, "App (L4)"): after every
 * (re)connect, a lamp with the "device_log" feature is asked for its session-close records
 * (cheap: 8 x 12 B) and its incident ring (at most 12 x 80 B).
 *
 *  - Its most recent close attaches to the app's latest connection entry (L0's
 *    `deviceReason`), matched by time: the close's uptime in this boot, placed on this
 *    phone's clock by the welcome's uptime. A lamp that restarted since says so instead.
 *  - Every incident becomes an Events entry with a readable line ("Lamp: reply write
 *    stalled 3 s (no ACK) · heap 31 KB free, largest 14 KB · RSSI -71 · P4 heard 120 ms
 *    ago"), deduped by its chip, boot and uptime, so reading the ring again adds nothing.
 *
 * Owner rule: Events, never toasts. Failures are silent (an app-log line).
 */

import type { BootInfo } from "../net/lastReset";
import { resetCause } from "../net/lastReset";
import { durationLabel } from "../net/closeReason";
import {
  closeRecordText,
  decodeCloseRecords,
  decodeIncidents,
  incidentAbnormal,
  incidentLine,
  type CloseRecord,
  type IncidentRecord,
} from "../net/deviceLogRecords";
import { deviceHasLog, fetchDeviceLog, serialDeviceLog, type DeviceLogClient } from "../net/deviceLog";
import { deviceBoard } from "../net/otaUpdate";
import type { WelcomeMessage } from "@ledmapper/protocol";
import type { ConnectionEvent, DeviceEvent, DeviceEventStore, IncidentEvent } from "./deviceEvents";

/** A lamp-side close this long before the app's first sight of the drop still explains it
 * (the app notices a dead link late: a liveness check, a request timeout). */
export const REASON_BEFORE_MS = 60_000;
/** ...or this long after (the lamp's 3 s write stall closes after the phone saw 1006). */
export const REASON_AFTER_MS = 15_000;
/** Only a connection entry this recent gets a reason (an old one is history). */
export const REASON_MAX_AGE_MS = 15 * 60_000;

/** The connection entry a reconnect may explain: the newest, recent, not yet explained. */
export function latestConnectionEvent(list: readonly DeviceEvent[], nowMs: number): ConnectionEvent | null {
  const c = list
    .filter((e): e is ConnectionEvent => e.kind === "connection")
    .sort((a, b) => b.at - a.at)[0];
  if (!c || c.close.deviceReason || nowMs - c.at > REASON_MAX_AGE_MS) return null;
  return c;
}

/** The lamp's close record that matches the app's drop (this boot only: a close record
 * keeps no boot number, so one from before a restart can't be placed in time). */
export function matchCloseRecord(
  ev: Pick<ConnectionEvent, "at" | "firstAt">,
  closes: readonly CloseRecord[],
  boot: Pick<BootInfo, "bootedAtMs" | "uptimeS"> | null,
): { record: CloseRecord; atMs: number } | null {
  if (!boot) return null;
  const upMs = boot.uptimeS * 1000 + 2000;
  let best: { record: CloseRecord; atMs: number } | null = null;
  for (const r of closes) {
    if (r.reason === 0 || r.uptimeMs > upMs) continue;
    const t = boot.bootedAtMs + r.uptimeMs;
    if (t < Math.min(ev.firstAt, ev.at) - REASON_BEFORE_MS || t > ev.at + REASON_AFTER_MS) continue;
    if (!best || Math.abs(t - ev.at) < Math.abs(best.atMs - ev.at)) best = { record: r, atMs: t };
  }
  return best;
}

/** The lamp's account of the app's drop, or null: its matching close record, or its restart. */
export function deviceReasonFor(
  ev: Pick<ConnectionEvent, "at" | "firstAt">,
  closes: readonly CloseRecord[],
  boot: BootInfo | null,
): string | null {
  // It restarted around or after the drop: that is the reason (and its close records from
  // before the restart can't be placed in time, so none is matched).
  if (boot && boot.bootedAtMs >= Math.min(ev.firstAt, ev.at) - 10_000) return `it restarted (${resetCause(boot.kind)})`;
  const m = matchCloseRecord(ev, closes, boot);
  if (!m) return null;
  const dt = ev.at - m.atMs;
  const when = Math.abs(dt) < 2000 ? "" : dt > 0 ? ` (${durationLabel(dt)} before the app noticed)` : ` (${durationLabel(-dt)} after)`;
  return `${closeRecordText(m.record)}${when}`;
}

/** Who a chip is in words: the lamp, a P4 lamp's front end or its P4, a mesh member. */
export function chipLabel(source: number, p4Lamp: boolean, member?: string): string {
  const who = member ?? "Lamp";
  if (source === 1) return `${who}'s P4`;
  return p4Lamp ? `${who}'s front end` : who;
}

/** The Events entry for one incident. `boot` places a record of the current boot in time
 * (when it is the chip that sent the welcome); the lamp's clock wins when it was set. */
export function incidentEvent(
  deviceId: string,
  rec: IncidentRecord,
  ctx: {
    source: number;
    node: number;
    /** The ring's boot count now (device_log.boot_count). */
    bootCount: number;
    boot: Pick<BootInfo, "bootedAtMs"> | null;
    nowMs: number;
    who: string;
    firmware?: { version: string | null; build: string | null };
  },
): IncidentEvent {
  let at = ctx.nowMs;
  let atFrom: IncidentEvent["atFrom"] = "seen";
  if (rec.wallS > 0) {
    at = rec.wallS * 1000;
    atFrom = "lamp_clock";
  } else if (ctx.boot && rec.bootCount === ctx.bootCount) {
    at = ctx.boot.bootedAtMs + rec.uptimeMs;
    atFrom = "uptime";
  }
  return {
    id: `${deviceId}:inc:${ctx.source}:${ctx.node}:${rec.bootCount}:${rec.uptimeMs}:${rec.kind}`,
    deviceId,
    kind: "incident",
    at: Math.min(at, ctx.nowMs),
    seenAt: ctx.nowMs,
    incident: rec,
    source: ctx.source,
    node: ctx.node,
    line: incidentLine(rec, ctx.who),
    abnormal: incidentAbnormal(rec),
    atFrom,
    ...(ctx.firmware ? { firmware: ctx.firmware } : {}),
  };
}

export interface SyncDeps {
  deviceId: string;
  boot: BootInfo | null;
  firmware?: { version: string | null; build: string | null };
  events: Pick<DeviceEventStore, "list" | "record" | "update">;
  /** Still the same connection (a newer welcome or a disconnect cancels). */
  isCurrent?: () => boolean;
  now?: () => number;
  log?: (msg: string, data?: Record<string, string | number | boolean>) => void;
}

export interface SyncResult {
  /** The reason attached to the latest connection entry, if any. */
  reason: string | null;
  /** Incident entries added. */
  incidents: number;
  /** Close records read (the welcome chip / front end). */
  closes: CloseRecord[];
}

/**
 * After a (re)connect welcome: read CLOSES (attach the latest close's reason) and
 * INCIDENTS (add the new ones) from the lamp, and from a P4 lamp's P4 too. Never throws.
 */
export async function syncDeviceLogEvents(
  client: DeviceLogClient & { readonly welcome: WelcomeMessage | null },
  deps: SyncDeps,
): Promise<SyncResult> {
  const out: SyncResult = { reason: null, incidents: 0, closes: [] };
  const w = client.welcome;
  if (!deviceHasLog(w)) return out;
  const now = deps.now ?? Date.now;
  const current = deps.isCurrent ?? (() => true);
  const log = deps.log ?? (() => undefined);
  const p4Lamp = deviceBoard(w) === "esp32p4";
  // The welcome's uptime is the chip that sent it: the P4 on a P4 lamp, else the C6.
  const welcomeSource = p4Lamp ? 1 : 0;
  const quick = { totalMs: 15_000, pageTimeoutMs: 5000 };
  return serialDeviceLog(client, async () => {
    // 1. CLOSES: the wss session ends at the chip that answers (source 0).
    try {
      const r = await fetchDeviceLog(client, { part: "closes", ...quick });
      out.closes = decodeCloseRecords(r.data, r.recordSize || undefined, r.offset);
      if (!current()) return out;
      const ev = latestConnectionEvent(await deps.events.list(deps.deviceId), now());
      // On a P4 lamp the front end's clock is assumed to follow the P4's boot (a front end
      // that restarted alone shows no match rather than a wrong one, its records' uptimes
      // being short).
      const reason = ev ? deviceReasonFor(ev, out.closes, deps.boot) : null;
      if (ev && reason) {
        const ok = await deps.events.update(deps.deviceId, ev.id, (e) =>
          e.kind === "connection" && !e.close.deviceReason ? { ...e, close: { ...e.close, deviceReason: reason } } : null,
        );
        if (ok) out.reason = reason;
      }
    } catch (e) {
      log(`device log: closes not read: ${(e as Error).message}`);
    }
    // 2. INCIDENTS, per chip.
    for (const source of p4Lamp ? [0, 1] : [0]) {
      if (!current()) break;
      try {
        const r = await fetchDeviceLog(client, { part: "incidents", source, ...quick });
        const recs = decodeIncidents(r.data, { layout: r.layout, recordSize: r.recordSize, firstIndex: r.offset });
        for (const rec of recs) {
          if (!rec.valid) continue;
          const e = incidentEvent(deps.deviceId, rec, {
            source,
            node: 0,
            bootCount: r.bootCount,
            boot: source === welcomeSource ? deps.boot : null,
            nowMs: now(),
            who: chipLabel(source, p4Lamp),
            ...(deps.firmware ? { firmware: deps.firmware } : {}),
          });
          if (await deps.events.record(e)) out.incidents++;
        }
      } catch (e) {
        // A part this firmware lacks (L2 not in it), or no P4 to read: quietly nothing.
        log(`device log: incidents (source ${source}) not read: ${(e as Error).message}`);
      }
    }
    return out;
  });
}

/** Wait this long after the welcome before reading (the connect's own requests go first). */
export const SYNC_DELAY_MS = 2500;
