/**
 * Mesh member telemetry (#1424): each member's health as its firmware reports it, read
 * through the gateway on the device-log path (part DEVICE_LOG_TELEMETRY). One fixed-size
 * record per chip (firmware/player_app/telemetry_record.h, layout 1, little-endian): mesh
 * time against the peers, what loaded the effect and when, the render window and stalls,
 * and the last reset. A P4 lamp's P4 is source 1 (its front end answers from the copy the
 * P4's link heartbeat carries).
 *
 * Reads wait behind controls: the gateway refuses one ("busy") within 500 ms of a control,
 * holds one in flight and spaces them 250 ms apart, so a subscription (one member after the
 * other) never delays the show. {@link getMeshTelemetry} reads one member;
 * {@link subscribeMeshTelemetry} keeps reading them all and reports reboots.
 *
 * Pure apart from the client it is handed; time is injectable (tests use logical time).
 */

import { DeviceLogError, fetchDeviceLog, serialDeviceLog, type DeviceLogClient } from "./deviceLog";
import type { LastResetKind } from "./lastReset";
import { MESH_TIME_TEXT } from "./mesh";

export const TELEMETRY_LAYOUT = 1;
export const TELEMETRY_RECORD_SIZE = 116;

/** What loaded (or cleared) what renders last (telemetry_record.h LoadSource). */
export type LoadSource = "unknown" | "app" | "mesh_control" | "mesh_share" | "catch_up" | "loop" | "schedule" | "boot";
const LOAD_SOURCES: readonly LoadSource[] = ["unknown", "app", "mesh_control", "mesh_share", "catch_up", "loop", "schedule", "boot"];

/** MeshMember.sync: 3 = synced but degraded (no quorum for 5 s). */
export type SyncName = "unsynced" | "forming" | "synced" | "degraded";
const SYNC_NAMES: readonly SyncName[] = ["unsynced", "forming", "synced", "degraded"];

/** esp_reset_reason_t as the app's reset kinds (lastReset.ts). */
export function resetKind(code: number): LastResetKind {
  switch (code) {
    case 1:
      return "power_on";
    case 2:
    case 11: // USB
    case 12: // JTAG
      return "external";
    case 3:
      return "software";
    case 4:
    case 15: // CPU lockup
      return "crash";
    case 5:
    case 6:
    case 7:
      return "watchdog";
    case 8:
      return "deep_sleep";
    case 9:
    case 14: // power glitch
      return "brownout";
    default:
      return "unknown";
  }
}

/** The newest lifecycle incident (incident ring kinds). */
const LIFE_KINDS: Record<number, string> = { 2: "panic", 3: "watchdog", 4: "restart", 10: "boot_died" };

export interface MeshTelemetry {
  /** The member's node id (0: the device the app is connected to) and chip (1: a P4). */
  node: number;
  source: number;
  bootCount: number;
  uptimeS: number;
  firmware: number;
  coldBoot: boolean;
  /** Set when the record's time section is filled (this chip runs mesh time). */
  time: null | {
    sync: SyncName;
    /** The peers' mesh time minus this member's, µs; and the error bound on that. */
    offsetUs: number;
    errUs: number;
    spreadUs: number;
    sources: number;
    agree: number;
    /** Since the last quorum, s (null: none yet). */
    quorumAgeS: number | null;
    steps: number;
    slews: number;
    /** The last step, µs, and how long ago, s (null: never). */
    lastStepUs: number;
    lastStepAgeS: number | null;
    driftPpb: number;
    clockJumps: number;
  };
  /** The C6 <-> P4 link clock (a P4 lamp). */
  link: null | { offsetUs: number; rttUs: number };
  p4: boolean;
  effect: null | {
    /** Deck A's look (sha256, first 4 bytes LE; 0 none) and whether it was loaded on this fixture. */
    hash: number;
    localLook: boolean;
    fxGen: number;
    loadSource: LoadSource;
    /** Since the last load, s (null: none this boot). */
    loadAgeS: number | null;
    /** The mesh change's apply_at, mesh ms (low 32 bits; 0 none). */
    applyAtMs: number;
    epochSet: boolean;
    epochGen: number;
    /** Effect time at one mesh instant (both 0: not rendering). */
    sampleMeshMs: number;
    sampleFxMs: number;
  };
  render: null | {
    intervalMinUs: number;
    intervalMeanUs: number;
    intervalMaxUs: number;
    frames: number;
    late: number;
    lateTotal: number;
    rungFps: number;
    achievedFps: number;
    lagging: boolean;
    loopMaxMs: number;
    stalls: number;
    stallsLong: number;
    reloads: number;
    /** The window closed this long ago, s (null: none yet). */
    windowAgeS: number | null;
  };
  stallMaxMs: number;
  reset: LastResetKind;
  resetCode: number;
  incident: null | { kind: string; bootsAgo: number; code: number; pc: number };
}

const NEVER16 = 0xffff;
const NEVER32 = 0xffffffff;

/** Decode one record (layout 1; a longer record's tail is ignored). Throws on a short one. */
export function decodeTelemetry(rec: Uint8Array, node = 0, source = 0): MeshTelemetry {
  if (rec.length < TELEMETRY_RECORD_SIZE) throw new DeviceLogError("bad_answer", `telemetry record of ${rec.length} B`);
  const v = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
  const u8 = (o: number): number => v.getUint8(o);
  const u16 = (o: number): number => v.getUint16(o, true);
  const u32 = (o: number): number => v.getUint32(o, true);
  const i32 = (o: number): number => v.getInt32(o, true);
  const flags = u8(0);
  const qAge = u16(26);
  const stepAge = u32(36);
  const loadAge = u32(64);
  const winAge = u16(102);
  const kind = u8(105);
  return {
    node,
    source,
    bootCount: u16(2),
    uptimeS: u32(4),
    firmware: u32(8),
    coldBoot: (flags & 8) !== 0,
    time:
      flags & 1
        ? {
            sync: SYNC_NAMES[u8(1)] ?? "unsynced",
            offsetUs: i32(12),
            errUs: u32(16),
            spreadUs: u32(20),
            sources: u8(24),
            agree: u8(25),
            quorumAgeS: qAge === NEVER16 ? null : qAge / 10,
            steps: u16(28),
            slews: u16(30),
            lastStepUs: i32(32),
            lastStepAgeS: stepAge === NEVER32 ? null : stepAge / 1000,
            driftPpb: i32(40),
            clockJumps: u16(44),
          }
        : null,
    link: flags & 32 ? { offsetUs: i32(48), rttUs: u16(46) } : null,
    p4: (flags & 64) !== 0,
    effect:
      flags & 4 || flags & 1
        ? {
            hash: u32(52),
            localLook: (flags & 128) !== 0,
            fxGen: u32(56),
            loadSource: LOAD_SOURCES[u8(60)] ?? "unknown",
            loadAgeS: loadAge === NEVER32 ? null : loadAge / 1000,
            applyAtMs: u32(68),
            epochSet: (u8(61) & 1) !== 0,
            epochGen: u16(62),
            sampleMeshMs: u32(72),
            sampleFxMs: u32(76),
          }
        : null,
    render:
      flags & 2
        ? {
            intervalMinUs: u16(80) * 10,
            intervalMeanUs: u16(82) * 10,
            intervalMaxUs: u16(84) * 10,
            frames: u16(86),
            late: u16(88),
            lateTotal: u16(90),
            rungFps: u8(92),
            achievedFps: u8(93),
            lagging: (flags & 16) !== 0,
            loopMaxMs: u16(94),
            stalls: u16(96),
            stallsLong: u16(98),
            reloads: u16(100),
            windowAgeS: winAge === NEVER16 ? null : winAge / 1000,
          }
        : null,
    stallMaxMs: u32(112),
    reset: resetKind(u8(104)),
    resetCode: u8(104),
    incident: kind ? { kind: LIFE_KINDS[kind] ?? `kind ${kind}`, bootsAgo: u8(106), code: u8(107), pc: u32(108) } : null,
  };
}

// -- reading ------------------------------------------------------------------------------

export interface TelemetryReadOpts {
  /** 0: the chip that answers; 1: the P4 behind a C6 front end. */
  source?: number;
  /** The read's budget (ms): "busy" is waited out until then. */
  totalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  cancelled?: () => boolean;
}

/** One member's record through the gateway (`node` 0: the connected device itself). */
export async function getMeshTelemetry(client: DeviceLogClient, node: number, opts: TelemetryReadOpts = {}): Promise<MeshTelemetry> {
  const source = opts.source ?? 0;
  const r = await serialDeviceLog(client, () =>
    fetchDeviceLog(client, {
      part: "telemetry",
      node,
      source,
      totalMs: opts.totalMs ?? 15_000,
      pageGapMs: 0,
      maxPages: 1,
      ...(opts.now ? { now: opts.now } : {}),
      ...(opts.sleep ? { sleep: opts.sleep } : {}),
      ...(opts.cancelled ? { cancelled: opts.cancelled } : {}),
    }),
  );
  if (!r.complete || r.data.length === 0) throw new DeviceLogError("busy");
  if (r.layout !== 0 && r.layout < TELEMETRY_LAYOUT) throw new DeviceLogError("unsupported"); // layouts only grow
  return decodeTelemetry(r.data, node, source);
}

/** A member restarted since the last record the app saw of it. */
export interface MemberReboot {
  node: number;
  source: number;
  /** When the app noticed (ms, this phone's clock) and when the member booted. */
  at: number;
  bootedAtMs: number;
  reset: LastResetKind;
  telemetry: MeshTelemetry;
}

/** Whether `next` is a later boot of the chip `prev` described: a higher boot count, or
 * (a ring that was wiped) uptime going backwards. */
export function rebooted(prev: MeshTelemetry, next: MeshTelemetry): boolean {
  if (next.bootCount !== prev.bootCount) return next.bootCount > prev.bootCount || next.bootCount < 2;
  return next.uptimeS + 5 < prev.uptimeS;
}

export interface SubscribeOpts {
  /** Members to read in turn (node ids). */
  nodes: () => readonly number[];
  onRecord: (t: MeshTelemetry) => void;
  onReboot?: (r: MemberReboot) => void;
  /** A member that refused (old firmware, unknown) or never answered. */
  onError?: (node: number, e: unknown) => void;
  /** Pause between reads (ms): the gateway spaces them 250 ms apart anyway. */
  gapMs?: number;
  /** With no members, look again after this long. */
  idleMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Keep reading every member's telemetry, one after the other, until the returned stop()
 * is called. A member whose firmware can't send it is skipped from then on. */
export function subscribeMeshTelemetry(client: DeviceLogClient, opts: SubscribeOpts): { stop: () => void; done: Promise<void> } {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const gap = opts.gapMs ?? 300;
  const last = new Map<number, MeshTelemetry>();
  const unsupported = new Set<number>();
  let stopped = false;
  let i = 0;
  const run = async (): Promise<void> => {
    while (!stopped) {
      const nodes = opts.nodes().filter((n) => !unsupported.has(n));
      if (nodes.length === 0) {
        await sleep(opts.idleMs ?? 2000);
        continue;
      }
      const node = nodes[i++ % nodes.length]!;
      try {
        const t = await getMeshTelemetry(client, node, { now, sleep, cancelled: () => stopped });
        if (stopped) break;
        const prev = last.get(node);
        last.set(node, t);
        if (prev && rebooted(prev, t)) {
          opts.onReboot?.({ node, source: t.source, at: now(), bootedAtMs: now() - t.uptimeS * 1000, reset: t.reset, telemetry: t });
        }
        opts.onRecord(t);
      } catch (e) {
        if (stopped) break;
        const code = e instanceof DeviceLogError ? e.code : "";
        if (code === "unsupported" || code === "not_relayed" || code === "unknown_node") unsupported.add(node);
        opts.onError?.(node, e);
      }
      if (gap > 0) await sleep(gap);
    }
  };
  const done = run();
  return {
    stop: () => {
      stopped = true;
    },
    done,
  };
}

// -- words --------------------------------------------------------------------------------

const LOAD_WORDS: Record<LoadSource, string> = {
  unknown: "unknown",
  app: "this lamp's app",
  mesh_control: "a mesh control",
  mesh_share: "a mesh share",
  catch_up: "the gateway's catch-up",
  loop: "its loop",
  schedule: "its schedule",
  boot: "restored at boot",
};

export function loadSourceLabel(s: LoadSource): string {
  return LOAD_WORDS[s];
}

export function syncLabel(s: SyncName): string {
  return s === "degraded" ? MESH_TIME_TEXT.unsure : s === "synced" ? "in sync" : s === "forming" ? "syncing" : "not synced";
}

function us(n: number): string {
  const a = Math.abs(n);
  return a >= 10_000 ? `${(n / 1000).toFixed(0)} ms` : a >= 1000 ? `${(n / 1000).toFixed(1)} ms` : `${n} µs`;
}

function ago(s: number | null): string {
  if (s === null) return "never";
  if (s < 90) return `${Math.round(s)} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

/** The Health view's rows: [label, value]. */
export function telemetryRows(t: MeshTelemetry): [string, string][] {
  const rows: [string, string][] = [];
  if (t.time) {
    // The record says how many others its last comparison had: none, and it hears nobody.
    const time = t.time.sync === "degraded" ? (t.time.sources > 0 ? "disagree" : "alone") : null;
    rows.push(["Time sync", time ? MESH_TIME_TEXT[time] : syncLabel(t.time.sync)]);
    rows.push(["Offset from peers", t.time.errUs === 0xffffffff ? "unknown" : `${us(t.time.offsetUs)} ± ${us(t.time.errUs)}`]);
    rows.push(["Peers agreeing", `${t.time.agree} of ${t.time.sources}`]);
    rows.push(["Clock steps", `${t.time.steps}${t.time.lastStepAgeS !== null ? ` (last ${us(t.time.lastStepUs)}, ${ago(t.time.lastStepAgeS)})` : ""}`]);
  }
  if (t.link) rows.push(["P4 link clock", `${us(t.link.offsetUs)}, round trip ${us(t.link.rttUs)}`]);
  if (t.effect) {
    rows.push(["Effect", t.effect.hash ? `${t.effect.hash.toString(16).padStart(8, "0")}${t.effect.localLook ? " (loaded here)" : ""}` : "none"]);
    rows.push(["Loaded by", t.effect.loadAgeS === null ? "nothing since boot" : `${loadSourceLabel(t.effect.loadSource)}, ${ago(t.effect.loadAgeS)}`]);
  }
  if (t.render) {
    const r = t.render;
    rows.push(["Frame rate", `${r.achievedFps} fps of ${r.rungFps}${r.lagging ? " (lagging)" : ""}`]);
    rows.push(["Frame interval", `${us(r.intervalMeanUs)} (${us(r.intervalMinUs)} to ${us(r.intervalMaxUs)})`]);
    rows.push(["Late frames", `${r.late} in the last second, ${r.lateTotal} since boot`]);
    rows.push(["Loop stalls", `${r.stalls} (${r.stallsLong} over 0.5 s), longest ${t.stallMaxMs} ms`]);
    rows.push(["Effect reloads", `${r.reloads}`]);
  }
  rows.push(["Up", `${ago(t.uptimeS).replace(" ago", "")} (boot ${t.bootCount})`]);
  if (t.incident) rows.push(["Last incident", `${t.incident.kind.replace("_", " ")}, ${t.incident.bootsAgo ? `${t.incident.bootsAgo} boots ago` : "this boot"}`]);
  return rows;
}
