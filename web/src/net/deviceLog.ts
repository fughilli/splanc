/**
 * Reading a lamp's retained diagnostics (docs/design/device-log.md; firmware feature
 * "device_log"): the log text it kept across reboots, its wss session-close records and
 * counters, and its incident ring, through the get_device_log / device_log arm pair.
 *
 * {@link fetchDeviceLog} pages one part until `next == end`. A page answered with
 * error "busy" (a mesh gateway keeping its control link free, L3) is asked again later,
 * backing off; the whole read is bounded in time and reports progress. A mesh member is
 * read through the gateway it is connected to (`node`), slowly.
 *
 * Reads on one client run one at a time (the client's requests are single-flight per
 * reply type): {@link serialDeviceLog} queues them.
 */

import type { DeviceLogMessage, DeviceLogPart, GetDeviceLogMessage } from "./proto";
import type { WelcomeMessage } from "@ledmapper/protocol";
import {
  INCIDENT_LAYOUT,
  decodeCloseCounters,
  decodeCloseRecords,
  decodeIncidents,
  type DeviceLogChip,
} from "./deviceLogRecords";
import { decodeLogRecords, LogDecodeError, type LogStringsClient } from "./logRecords";

export const DEVICE_LOG_FEATURE = "device_log";
/** The lamp keeps its log as deferred records (DEVICE_LOG_RECORDS + get_log_strings). */
export const DEVICE_LOG_RECORDS_FEATURE = "device_log_records";

/** Old firmware: what the app says. */
export const NO_DEVICE_LOG = "This firmware can't send its log. Update it to read the lamp's log here.";

/** The connected lamp can send its log. */
export function deviceHasLog(w: Pick<WelcomeMessage, "features"> | null | undefined): boolean {
  return ((w?.features as string[] | undefined) ?? []).includes(DEVICE_LOG_FEATURE);
}

export type DeviceLogPartName = "text" | "closes" | "incidents" | "telemetry" | "member" | "records";

const PART_ENUM: Record<DeviceLogPartName, DeviceLogPart> = {
  text: "DEVICE_LOG_TEXT",
  closes: "DEVICE_LOG_CLOSES",
  incidents: "DEVICE_LOG_INCIDENTS",
  telemetry: "DEVICE_LOG_TELEMETRY",
  member: "DEVICE_LOG_MEMBER",
  records: "DEVICE_LOG_RECORDS",
};

function partName(p: unknown): DeviceLogPartName {
  if (p === "DEVICE_LOG_CLOSES" || p === 1) return "closes";
  if (p === "DEVICE_LOG_INCIDENTS" || p === 2) return "incidents";
  if (p === "DEVICE_LOG_TELEMETRY" || p === 3) return "telemetry";
  if (p === "DEVICE_LOG_MEMBER" || p === 4) return "member";
  if (p === "DEVICE_LOG_RECORDS" || p === 5) return "records";
  return "text";
}

/** One device_log page, numbers decoded (proto3 JSON gives uint64 as strings and bytes as
 * base64). */
export interface DeviceLogPage {
  part: DeviceLogPartName;
  source: number;
  node: number;
  start: number;
  end: number;
  offset: number;
  next: number;
  data: Uint8Array;
  layout: number;
  recordSize: number;
  bootCount: number;
  bootStart: number;
  counters: Uint8Array;
  error: string;
  /** RECORDS: the image's build id (12 bytes). */
  build: Uint8Array;
}

function b64(s: unknown): Uint8Array {
  if (s instanceof Uint8Array) return s;
  if (typeof s !== "string" || s === "") return new Uint8Array(0);
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v !== "" ? Number(v) : 0;
  return Number.isFinite(n) ? n : 0;
};

/** A decoded device_log message as a {@link DeviceLogPage} (absent fields: defaults). */
export function normalizeDeviceLog(m: Partial<DeviceLogMessage>): DeviceLogPage {
  return {
    part: partName(m.part),
    source: num(m.source),
    node: num(m.node),
    start: num(m.start),
    end: num(m.end),
    offset: num(m.offset),
    next: num(m.next),
    data: b64(m.data),
    layout: num(m.layout),
    recordSize: num(m.recordSize),
    bootCount: num(m.bootCount),
    bootStart: num(m.bootStart),
    counters: b64(m.counters),
    error: typeof m.error === "string" ? m.error : "",
    build: b64(m.build),
  };
}

/** What {@link fetchDeviceLog} needs from the client (LedMapperClient.getDeviceLog). */
export interface DeviceLogClient {
  getDeviceLog(req: Omit<GetDeviceLogMessage, "type">, timeoutMs?: number): Promise<DeviceLogMessage>;
  /** Strings for decoding RECORDS (absent: the plan reads TEXT). */
  getLogStrings?: LogStringsClient["getLogStrings"];
}

/** Not served: "unsupported" (old firmware / a part it lacks), "unknown_node",
 * "unsupported_source", "not_relayed" (a gateway that can't reach members yet), or a
 * protocol error's code. */
export class DeviceLogError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? deviceLogErrorText(code));
    this.name = "DeviceLogError";
  }
}

/** An error code in words. */
export function deviceLogErrorText(code: string): string {
  switch (code) {
    case "unsupported":
    case "bad_message":
    case "unknown_message":
      return "this firmware can't send that part of its log";
    case "unknown_node":
      return "the gateway doesn't know that mesh member";
    case "unsupported_source":
      return "there is no second chip to read";
    case "not_relayed":
      return "the gateway's firmware can't fetch a mesh member's log yet";
    case "busy":
      return "the gateway stayed busy";
    case "timeout":
      return "the mesh member didn't answer in time";
    case "bad_answer":
      return "the mesh member's answer was garbled";
    case "not_allowed":
      return "only the mesh's owner can read a member's log";
    case "locked":
    case "no_mesh":
      return "this connection isn't unlocked for the mesh (only the phone that created it can read members' logs)";
    case "kiosk_locked":
      return "the lamp is locked as a kiosk";
    default:
      return code;
  }
}

export interface FetchProgress {
  part: DeviceLogPartName;
  /** Bytes read so far. */
  got: number;
  /** Bytes to read in all, when known. */
  total: number | null;
  pages: number;
  /** Waiting out a "busy" (ms until the next try), else 0. */
  waitingMs: number;
}

export interface FetchDeviceLogOpts {
  part: DeviceLogPartName;
  /** 0 = the chip that answers; 1 = the P4 behind a C6 front end. */
  source?: number;
  /** A mesh member's node id (through this gateway); 0 = this device. */
  node?: number;
  maxBytes?: number;
  /** The whole read's budget (ms); what was read by then is returned, incomplete. */
  totalMs?: number;
  /** Each page's deadline (ms). */
  pageTimeoutMs?: number;
  /** "busy" backoff, ms (doubling, capped). */
  busyBaseMs?: number;
  busyMaxMs?: number;
  /** A pause between pages (a mesh member is read slowly). */
  pageGapMs?: number;
  /** Most pages (a guard against a device whose `next` never reaches `end`). */
  maxPages?: number;
  onProgress?: (p: FetchProgress) => void;
  /** Injectable for tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Stop early (the sheet closed). */
  cancelled?: () => boolean;
}

export interface DeviceLogResult {
  part: DeviceLogPartName;
  source: number;
  node: number;
  /** TEXT: the oldest byte position kept / binary parts: 0. */
  start: number;
  /** TEXT: the next byte position / binary parts: the record count. */
  end: number;
  /** Where the first byte of `data` is (TEXT: byte position; binary: record index). */
  offset: number;
  data: Uint8Array;
  layout: number;
  recordSize: number;
  bootCount: number;
  bootStart: number;
  counters: Uint8Array;
  /** RECORDS: the image's build id (12 bytes). */
  build: Uint8Array;
  /** Read to the end (false: the time budget ran out, or it was cancelled). */
  complete: boolean;
  pages: number;
  /** "busy" answers waited out. */
  busy: number;
  /** TEXT: bytes the ring overwrote while it was being read (a gap in `data`). */
  lost: number;
}

/** Defaults: a direct read is quick; a mesh member is read slowly (lowest priority). */
export function fetchDefaults(node: number): Required<Pick<FetchDeviceLogOpts, "totalMs" | "pageTimeoutMs" | "busyBaseMs" | "busyMaxMs" | "pageGapMs" | "maxPages">> {
  return node
    ? // L3: one read in flight per gateway, "busy" while controls flow: back off 1..5 s.
      { totalMs: 180_000, pageTimeoutMs: 5000, busyBaseMs: 1000, busyMaxMs: 5000, pageGapMs: 250, maxPages: 400 }
    : { totalMs: 60_000, pageTimeoutMs: 8000, busyBaseMs: 500, busyMaxMs: 4000, pageGapMs: 0, maxPages: 200 };
}

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function concat(chunks: Uint8Array[]): Uint8Array {
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

/** A protocol error reply (ServerErrorReply) or anything else, as a DeviceLogError. */
function asLogError(e: unknown): DeviceLogError | null {
  if (e instanceof DeviceLogError) return e;
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code) return new DeviceLogError(code);
  return null;
}

/**
 * Read one part of a device's log: page from the oldest kept until `next == end`.
 * Throws {@link DeviceLogError} when the device refuses it (old firmware, an unknown
 * node, no such source); "busy" is waited out (backing off) until the time budget ends.
 * A transport failure (not connected, a timeout) throws as is, unless some pages were
 * read already: then they come back, `complete: false`.
 */
export async function fetchDeviceLog(client: DeviceLogClient, opts: FetchDeviceLogOpts): Promise<DeviceLogResult> {
  const source = opts.source ?? 0;
  const node = opts.node ?? 0;
  const d = fetchDefaults(node);
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? realSleep;
  const totalMs = opts.totalMs ?? d.totalMs;
  const pageTimeoutMs = opts.pageTimeoutMs ?? d.pageTimeoutMs;
  const busyBase = opts.busyBaseMs ?? d.busyBaseMs;
  const busyMax = opts.busyMaxMs ?? d.busyMaxMs;
  const gap = opts.pageGapMs ?? d.pageGapMs;
  const maxPages = opts.maxPages ?? d.maxPages;
  const deadline = now() + totalMs;
  const chunks: Uint8Array[] = [];
  const res: DeviceLogResult = {
    part: opts.part,
    source,
    node,
    start: 0,
    end: 0,
    offset: 0,
    data: new Uint8Array(0),
    layout: 0,
    recordSize: 0,
    bootCount: 0,
    bootStart: 0,
    counters: new Uint8Array(0),
    build: new Uint8Array(0),
    complete: false,
    pages: 0,
    busy: 0,
    lost: 0,
  };
  let got = 0;
  let offset = 0;
  let first = true;
  let busyRun = 0;
  let stale = 0;
  let lostAnswers = 0;
  const progress = (waitingMs = 0): void => {
    const total =
      opts.part === "text" || opts.part === "records"
        ? res.end > res.start
          ? res.end - res.start
          : null
        : res.recordSize
          ? res.end * res.recordSize
          : null;
    opts.onProgress?.({ part: opts.part, got, total, pages: res.pages, waitingMs });
  };
  const finish = (complete: boolean): DeviceLogResult => {
    res.data = concat(chunks);
    res.complete = complete;
    return res;
  };

  while (res.pages < maxPages) {
    if (opts.cancelled?.()) return finish(false);
    const left = deadline - now();
    if (left <= 0) return finish(false);
    let page: DeviceLogPage;
    try {
      const req: Omit<GetDeviceLogMessage, "type"> = {
        part: PART_ENUM[opts.part],
        ...(offset ? { offset: String(offset) } : {}),
        ...(opts.maxBytes ? { maxBytes: opts.maxBytes } : {}),
        ...(source ? { source } : {}),
        ...(node ? { node } : {}),
      };
      page = normalizeDeviceLog(await client.getDeviceLog(req, Math.min(pageTimeoutMs, Math.max(1000, left))));
    } catch (e) {
      const le = asLogError(e);
      if (le) throw le;
      // Through a gateway a lost frame is a timeout: ask again (the same offset).
      if (node !== 0 && (e as Error | null)?.name === "RequestTimeoutError" && ++lostAnswers <= 5) continue;
      if (res.pages > 0) return finish(false);
      throw e;
    }
    // A gateway on firmware before the mesh log (L3) ignores `node` and answers for itself:
    // never show its log as the member's.
    if (node && page.node !== node && !page.error) throw new DeviceLogError("not_relayed");
    // Through a gateway, a member that didn't answer (or answered garbled) is asked again.
    const retry = page.error === "busy" || (node !== 0 && (page.error === "timeout" || page.error === "bad_answer") && ++lostAnswers <= 5);
    if (page.error && !retry) throw new DeviceLogError(page.error);
    // A late answer to an earlier, timed-out request (another part or chip): ask again.
    if (page.part !== opts.part || page.source !== source) {
      if (++stale > 3) throw new DeviceLogError("unsupported");
      continue;
    }
    if (retry) {
      if (page.error === "busy") res.busy++;
      const wait = Math.min(busyMax, busyBase * 2 ** busyRun++);
      if (now() + wait >= deadline) return finish(false);
      progress(wait);
      await sleep(wait);
      continue;
    }
    busyRun = 0;
    res.pages++;
    res.start = page.start;
    res.end = page.end;
    res.layout = page.layout || res.layout;
    res.recordSize = page.recordSize || res.recordSize;
    res.bootCount = page.bootCount || res.bootCount;
    res.bootStart = page.bootStart || res.bootStart;
    if (page.counters.length) res.counters = page.counters;
    if (page.build.length) res.build = page.build;
    if (first) {
      res.offset = page.offset;
      first = false;
    } else if (page.offset > offset) {
      // The ring moved past what was asked for (overwritten while reading).
      res.lost +=
        opts.part === "text" || opts.part === "records" ? page.offset - offset : (page.offset - offset) * (res.recordSize || 1);
    }
    if (page.data.length) {
      chunks.push(page.data);
      got += page.data.length;
    }
    progress();
    if (page.next >= page.end) return finish(true);
    if (page.next <= offset && page.data.length === 0) return finish(false); // no progress
    offset = page.next;
    if (gap > 0) await sleep(gap);
  }
  return finish(false);
}

/** One read at a time per client (its device_log reply is single-flight). */
const chains = new WeakMap<object, Promise<unknown>>();

export function serialDeviceLog<T>(client: object, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(client) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  chains.set(client, next.catch(() => undefined));
  return next;
}

// -- the whole log of a lamp (the device sheet's "Device log") -----------------------------

/** One read in the plan. */
export interface LogStep {
  part: DeviceLogPartName;
  source: number;
  node: number;
}

/** What "Device log" reads: CLOSES, INCIDENTS (cheap) then TEXT, from the lamp; a P4 lamp's
 * P4 too (source 1); a mesh member (`node`) through this gateway. */
export function logPlan(w: Pick<WelcomeMessage, "features"> | null | undefined, node = 0): LogStep[] {
  const features = (w?.features as string[] | undefined) ?? [];
  const p4 = !node && features.includes("ota_inapp");
  const steps: LogStep[] = [];
  for (const source of p4 ? [0, 1] : [0]) {
    // The lamp's own log as records (smaller; the app formats it) when it keeps them; a P4
    // or a mesh member's as text (their strings are another image's).
    const log = features.includes(DEVICE_LOG_RECORDS_FEATURE) && source === 0 && node === 0 ? "records" : "text";
    for (const part of ["closes", "incidents", log] as const) steps.push({ part, source, node });
  }
  return steps;
}

export interface CollectProgress {
  step: number;
  steps: number;
  current: LogStep;
  /** Bytes read in this step / in all. */
  got: number;
  total: number | null;
  gotAll: number;
  /** Waiting out "busy" (ms). */
  waitingMs: number;
}

/** Read every step of a plan into one chip per source. A part the firmware refuses is noted
 * on its chip (not thrown); a second chip that isn't there ("unsupported_source") is left out. */
export async function collectDeviceLog(
  client: DeviceLogClient,
  plan0: readonly LogStep[],
  opts: {
    label: (source: number) => string;
    onProgress?: (p: CollectProgress) => void;
    cancelled?: () => boolean;
    fetch?: Partial<FetchDeviceLogOpts>;
  },
): Promise<DeviceLogChip[]> {
  // A RECORDS step the app can't decode is followed by a TEXT one (inserted as it goes).
  let plan: readonly LogStep[] = plan0;
  const chips = new Map<number, DeviceLogChip>();
  const gone = new Set<number>();
  let gotAll = 0;
  for (let i = 0; i < plan.length; i++) {
    const s = plan[i]!;
    if (opts.cancelled?.() || gone.has(s.source)) continue;
    let chip = chips.get(s.source);
    if (!chip) {
      chip = { label: opts.label(s.source), source: s.source, node: s.node, errors: [] };
      chips.set(s.source, chip);
    }
    const before = gotAll;
    try {
      const r = await fetchDeviceLog(client, {
        ...opts.fetch,
        part: s.part,
        source: s.source,
        node: s.node,
        ...(opts.cancelled ? { cancelled: opts.cancelled } : {}),
        onProgress: (p) => {
          gotAll = before + p.got;
          opts.onProgress?.({ step: i, steps: plan.length, current: s, got: p.got, total: p.total, gotAll, waitingMs: p.waitingMs });
        },
      });
      gotAll = before + r.data.length;
      if (s.part === "closes") {
        chip.closes = {
          records: decodeCloseRecords(r.data, r.recordSize || undefined, r.offset),
          counters: decodeCloseCounters(r.counters),
          bootCount: r.bootCount,
        };
      } else if (s.part === "incidents") {
        chip.incidents = {
          records: decodeIncidents(r.data, { layout: r.layout, recordSize: r.recordSize, firstIndex: r.offset }),
          bootCount: r.bootCount,
        };
        if (r.layout && r.layout !== INCIDENT_LAYOUT) chip.errors.push(`incidents: record layout ${r.layout} is newer than this app`);
      } else if (s.part === "records") {
        let text: string;
        try {
          if (!client.getLogStrings) throw new LogDecodeError("no strings");
          text = await decodeLogRecords(r.data, r.build, { getLogStrings: client.getLogStrings.bind(client) });
        } catch (e) {
          if (!(e instanceof LogDecodeError)) throw e;
          // Can't format them here: the lamp's own text instead.
          plan = [...plan.slice(0, i + 1), { ...s, part: "text" }, ...plan.slice(i + 1)];
          continue;
        }
        chip.text = {
          text,
          start: r.offset,
          end: r.end,
          bootStart: r.bootStart,
          bootCount: r.bootCount,
          complete: r.complete,
        };
        if (r.lost > 0) chip.errors.push(`log: ${r.lost} bytes were overwritten while reading`);
      } else {
        chip.text = {
          text: new TextDecoder().decode(r.data),
          start: r.offset,
          end: r.end,
          bootStart: r.bootStart,
          bootCount: r.bootCount,
          complete: r.complete,
        };
        if (r.lost > 0) chip.errors.push(`log: ${r.lost} bytes were overwritten while reading`);
      }
      if (!r.complete) chip.errors.push(`${s.part}: not read to the end (${opts.cancelled?.() ? "stopped" : "took too long"})`);
    } catch (e) {
      const code = e instanceof DeviceLogError ? e.code : "";
      if (code === "unsupported_source") {
        gone.add(s.source);
        chips.delete(s.source);
        continue;
      }
      chip.errors.push(`${s.part}: ${e instanceof DeviceLogError ? e.message : `not read (${(e as Error).message})`}`);
      // A member the gateway can't reach, or a link that's gone: the other parts won't fare better.
      if (code === "not_relayed" || code === "unknown_node" || code === "not_allowed" || code === "locked" || code === "no_mesh" || !code) {
        gone.add(s.source);
      }
    }
  }
  return [...chips.values()];
}
