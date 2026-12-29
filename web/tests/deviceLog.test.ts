/**
 * The device log in the app (docs/design/device-log.md, App L4): the get_device_log /
 * device_log wire against the firmware's golden frames (firmware/player_app/devlog_wire_test.cc),
 * paging to the end, "busy" backoff and the time bound, the decoders (close records,
 * counters, incident records v1), the lamp's close reason attached to the app's connection
 * entry, incident dedupe in Events, and the copy bundle's format.
 */

import "./moduleStubs";

import assert from "node:assert/strict";
import { test } from "node:test";

import { installFakeDom } from "./fakeDom";

installFakeDom();

import { decodeServer, encodeClient, type DeviceLogMessage, type GetDeviceLogMessage } from "../src/net/proto";
import type { ClientMessage } from "@ledmapper/protocol";
import {
  DeviceLogError,
  collectDeviceLog,
  deviceHasLog,
  fetchDeviceLog,
  logPlan,
  normalizeDeviceLog,
  serialDeviceLog,
  type DeviceLogClient,
} from "../src/net/deviceLog";
import {
  INCIDENT_RECORD_SIZE,
  closeRecordText,
  countersLine,
  crc16Ccitt,
  decodeCloseCounters,
  decodeCloseRecords,
  decodeIncident,
  decodeIncidents,
  deviceLogBundle,
  fwLabel,
  incidentAbnormal,
  incidentLine,
  incidentTitle,
  bundleFileName,
} from "../src/net/deviceLogRecords";
import { DeviceEventStore, connectionEvent, memoryBackend, type ConnectionEvent, type IncidentEvent } from "../src/store/deviceEvents";
import {
  deviceReasonFor,
  incidentEvent,
  latestConnectionEvent,
  matchCloseRecord,
  syncDeviceLogEvents,
} from "../src/store/deviceLogEvents";
import { buildDeviceReport } from "../src/feedback/deviceReport";
import { validateFeedbackReport } from "../src/feedback/agentTrace";
import { eventMeta, eventTitle, eventsText } from "../src/ui/screens/deviceEventsSheet";
import { chipSummary, progressLine } from "../src/ui/screens/deviceLogSheet";
import type { SocketCloseInfo } from "../src/net/closeReason";

const unhex = (h: string): Uint8Array => Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)));
const hex = (b: Uint8Array): string => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const b64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b));

// -- golden frames: firmware/player_app/devlog_wire_test.cc -------------------------------

test("golden: get_device_log encodes byte-for-byte as the firmware parses it", () => {
  const m: GetDeviceLogMessage = { type: "get_device_log", part: "DEVICE_LOG_CLOSES", offset: "300", maxBytes: 512, source: 1 };
  assert.equal(hex(encodeClient(m as unknown as ClientMessage)), "8a0a0a080110ac021880042001");
});

test("golden: the firmware's TEXT, CLOSES and error replies decode", () => {
  const text = normalizeDeviceLog(decodeServer(unhex("ea041b1001206428e42030e41838eb184207626f6f740a6f6b5807608010")) as unknown as DeviceLogMessage);
  assert.deepEqual(
    { part: text.part, source: text.source, start: text.start, end: text.end, offset: text.offset, next: text.next, boot: text.bootCount, bootStart: text.bootStart },
    { part: "text", source: 1, start: 100, end: 4196, offset: 3172, next: 3179, boot: 7, bootStart: 2048 },
  );
  assert.equal(new TextDecoder().decode(text.data), "boot\nok");

  const closes = normalizeDeviceLog(
    decodeServer(unhex("ea04220801280930053806420c0d0100000a000000e80300004801500c58026a0402000100")) as unknown as DeviceLogMessage,
  );
  assert.equal(closes.part, "closes");
  assert.deepEqual([closes.end, closes.offset, closes.next, closes.layout, closes.recordSize, closes.bootCount], [9, 5, 6, 1, 12, 2]);
  const recs = decodeCloseRecords(closes.data, closes.recordSize, closes.offset);
  assert.deepEqual(recs, [{ index: 5, reason: 13, session: 1, wasWsUp: false, flags: 0, err: 10, uptimeMs: 1000 }]);
  assert.deepEqual(decodeCloseCounters(closes.counters), [2, 1]);

  const err = normalizeDeviceLog(decodeServer(unhex("ea041108021801720b756e737570706f72746564")) as unknown as DeviceLogMessage);
  assert.deepEqual([err.part, err.node, err.error], ["incidents", 1, "unsupported"]);
});

// -- a fake device: a ring of text, a CLOSES and an INCIDENTS part ------------------------

interface FakeOpts {
  text?: string;
  textStart?: number;
  cap?: number;
  closes?: Uint8Array;
  counters?: Uint8Array;
  incidents?: Uint8Array;
  /** Answer "busy" this many times first. */
  busy?: number;
  /** Errors per source ("unsupported_source"). */
  sourceError?: Record<number, string>;
  /** Answer as if `node` were ignored (a gateway before L3). */
  ignoreNode?: boolean;
  bootCount?: number;
}

function fakeDevice(o: FakeOpts): DeviceLogClient & { calls: Omit<GetDeviceLogMessage, "type">[] } {
  const calls: Omit<GetDeviceLogMessage, "type">[] = [];
  let busy = o.busy ?? 0;
  const text = new TextEncoder().encode(o.text ?? "");
  const start = o.textStart ?? 0;
  const cap = o.cap ?? 1024;
  return {
    calls,
    async getDeviceLog(req) {
      calls.push(req);
      const part = req.part ?? "DEVICE_LOG_TEXT";
      const node = o.ignoreNode ? 0 : (req.node ?? 0);
      const base = { type: "device_log", part, source: req.source ?? 0, node, layout: 0, recordSize: 0, bootCount: o.bootCount ?? 3, bootStart: "0", counters: "", error: "" };
      const err = o.sourceError?.[req.source ?? 0];
      if (err) return { ...base, start: "0", end: "0", offset: "0", next: "0", data: "", error: err } as DeviceLogMessage;
      if (busy > 0) {
        busy--;
        return { ...base, start: "0", end: "0", offset: "0", next: "0", data: "", error: "busy" } as DeviceLogMessage;
      }
      const max = Math.min(cap, req.maxBytes || cap);
      if (part === "DEVICE_LOG_TEXT") {
        const end = start + text.length;
        let off = Number(req.offset ?? 0);
        if (off < start) off = start;
        const chunk = text.subarray(off - start, Math.min(text.length, off - start + max));
        return { ...base, start: String(start), end: String(end), offset: String(off), next: String(off + chunk.length), data: b64(chunk), bootStart: String(start + 10) } as DeviceLogMessage;
      }
      const recs = part === "DEVICE_LOG_CLOSES" ? (o.closes ?? new Uint8Array(0)) : (o.incidents ?? new Uint8Array(0));
      const size = part === "DEVICE_LOG_CLOSES" ? 12 : 80;
      const count = recs.length / size;
      const first = Number(req.offset ?? 0);
      const n = Math.max(0, Math.min(count - first, Math.floor(max / size)));
      const chunk = recs.subarray(first * size, (first + n) * size);
      return {
        ...base,
        start: "0",
        end: String(count),
        offset: String(first),
        next: String(first + n),
        data: b64(chunk),
        layout: 1,
        recordSize: size,
        counters: part === "DEVICE_LOG_CLOSES" && o.counters ? b64(o.counters) : "",
      } as DeviceLogMessage;
    },
  };
}

/** A fake clock that sleeping advances. */
function clock(t0 = 1_000_000): { now: () => number; sleep: (ms: number) => Promise<void>; slept: number[] } {
  let t = t0;
  const slept: number[] = [];
  return { now: () => t, sleep: async (ms) => void (slept.push(ms), (t += ms)), slept };
}

test("paging: TEXT is read from the oldest kept byte to the end, with progress", async () => {
  const body = Array.from({ length: 120 }, (_, i) => `[net] line ${i}\n`).join("");
  const dev = fakeDevice({ text: body, textStart: 5000 });
  const prog: number[] = [];
  const r = await fetchDeviceLog(dev, { part: "text", onProgress: (p) => prog.push(p.got) });
  assert.equal(new TextDecoder().decode(r.data), body);
  assert.equal(r.complete, true);
  assert.equal(r.pages, Math.ceil(body.length / 1024));
  assert.deepEqual([r.start, r.end, r.offset], [5000, 5000 + body.length, 5000]);
  // The first ask is from 0 (= the oldest kept); then from each reply's `next`.
  assert.equal(dev.calls[0]!.offset, undefined);
  assert.equal(dev.calls[1]!.offset, String(5000 + 1024));
  assert.equal(prog[prog.length - 1], body.length);
});

test("paging: records page by index; a small max_bytes still reaches the end", async () => {
  const closes = new Uint8Array(8 * 12).map((_, i) => (i % 12 === 0 ? 4 : 0));
  const r = await fetchDeviceLog(fakeDevice({ closes }), { part: "closes", maxBytes: 30 });
  assert.equal(r.pages, 4);
  assert.equal(decodeCloseRecords(r.data, r.recordSize).length, 8);
});

test("busy: backs off (doubling) and doesn't count it as a failure", async () => {
  const c = clock();
  const dev = fakeDevice({ text: "hello\n", busy: 3 });
  const r = await fetchDeviceLog(dev, { part: "text", now: c.now, sleep: c.sleep });
  assert.equal(r.complete, true);
  assert.equal(r.busy, 3);
  assert.deepEqual(c.slept, [500, 1000, 2000]);
  // A mesh member: at least 1 s, at most 5 s (L3), and a gap between pages.
  const c2 = clock();
  const r2 = await fetchDeviceLog(fakeDevice({ text: "x".repeat(300), busy: 5, cap: 128 }), { part: "text", node: 7, now: c2.now, sleep: c2.sleep });
  assert.equal(r2.complete, true);
  assert.deepEqual(c2.slept.slice(0, 5), [1000, 2000, 4000, 5000, 5000]);
  assert.ok(c2.slept.slice(5).every((ms) => ms === 250));
});

test("busy forever: the read is bounded in time and returns incomplete", async () => {
  const c = clock();
  const t0 = c.now();
  const r = await fetchDeviceLog(fakeDevice({ text: "x", busy: 1e9 }), { part: "text", totalMs: 20_000, now: c.now, sleep: c.sleep });
  assert.equal(r.complete, false);
  assert.ok(c.now() - t0 <= 20_000);
  assert.ok(r.busy > 3);
});

test("errors: refused parts throw DeviceLogError; a protocol error reply too", async () => {
  await assert.rejects(fetchDeviceLog(fakeDevice({ sourceError: { 1: "unsupported_source" } }), { part: "text", source: 1 }), (e: unknown) => e instanceof DeviceLogError && e.code === "unsupported_source");
  const old: DeviceLogClient = {
    getDeviceLog: async () => {
      throw Object.assign(new Error("bad_message: unknown"), { code: "bad_message" });
    },
  };
  await assert.rejects(fetchDeviceLog(old, { part: "closes" }), (e: unknown) => e instanceof DeviceLogError && /can't send/.test(e.message));
});

test("mesh: a gateway that ignores node (before L3) is never shown as the member", async () => {
  await assert.rejects(fetchDeviceLog(fakeDevice({ text: "gateway's own", ignoreNode: true }), { part: "text", node: 0x7c02 }), (e: unknown) => e instanceof DeviceLogError && e.code === "not_relayed");
});

test("mesh: a member's lost answer (timeout) is asked again", async () => {
  const c = clock();
  const real = fakeDevice({ text: "member log\n" });
  let n = 0;
  const flaky: DeviceLogClient = {
    getDeviceLog: async (req, t) => {
      if (n++ < 2) return { ...(await real.getDeviceLog(req, t)), data: "", error: "timeout" };
      return real.getDeviceLog(req, t);
    },
  };
  const r = await fetchDeviceLog(flaky, { part: "text", node: 9, now: c.now, sleep: c.sleep });
  assert.equal(new TextDecoder().decode(r.data), "member log\n");
});

test("one read at a time per client", async () => {
  const order: string[] = [];
  const client = {};
  const a = serialDeviceLog(client, async () => {
    order.push("a<");
    await new Promise((r) => setTimeout(r, 5));
    order.push("a>");
  });
  const b = serialDeviceLog(client, async () => void order.push("b"));
  await Promise.all([a, b]);
  assert.deepEqual(order, ["a<", "a>", "b"]);
});

test("feature gate and plan: TEXT+CLOSES+INCIDENTS; a P4 lamp's P4 too; a member via node", () => {
  assert.equal(deviceHasLog({ features: ["ota"] } as never), false);
  assert.equal(deviceHasLog({ features: ["device_log"] } as never), true);
  assert.deepEqual(logPlan({ features: ["device_log"] } as never).map((s) => `${s.part}@${s.source}`), ["closes@0", "incidents@0", "text@0"]);
  assert.deepEqual(
    logPlan({ features: ["device_log", "ota_inapp"] } as never).map((s) => `${s.part}@${s.source}`),
    ["closes@0", "incidents@0", "text@0", "closes@1", "incidents@1", "text@1"],
  );
  assert.ok(logPlan({ features: ["device_log", "ota_inapp"] } as never, 0x52).every((s) => s.node === 0x52 && s.source === 0));
});

// -- decoders --------------------------------------------------------------------------

/** An incident record v1 (firmware incident_ring.h), sealed with its crc16. */
function incidentBytes(f: Partial<Record<string, number | string>>): Uint8Array {
  const b = new Uint8Array(INCIDENT_RECORD_SIZE);
  const dv = new DataView(b.buffer);
  const n = (k: string, d = 0): number => (typeof f[k] === "number" ? (f[k] as number) : d);
  dv.setUint8(0, n("kind", 1));
  new TextEncoder().encode(String(f["tag"] ?? "")).slice(0, 11).forEach((c, i) => (b[1 + i] = c));
  dv.setUint32(12, n("uptimeMs"), true);
  dv.setUint32(16, n("wallS"), true);
  dv.setUint32(20, n("fw"), true);
  dv.setUint32(24, n("heapFree"), true);
  dv.setUint32(28, n("heapLargest"), true);
  dv.setUint32(32, n("heapMin"), true);
  dv.setInt32(36, n("arg"), true);
  dv.setUint16(40, n("bootCount", 3), true);
  dv.setUint16(42, n("seq"), true);
  dv.setUint16(44, n("loopStallMs"), true);
  dv.setUint16(48, n("s0Inflight"), true);
  dv.setUint16(50, n("s0MsSinceAck"), true);
  dv.setUint16(56, n("bssidSuffix"), false);
  dv.setUint16(60, n("msSinceRx"), true);
  dv.setUint16(62, n("msSinceP4"), true);
  dv.setInt8(64, n("rssi"));
  dv.setUint8(65, n("channel"));
  dv.setUint8(69, n("meshRole"));
  dv.setUint8(70, n("meshMembers"));
  dv.setUint8(72, n("p4Link"));
  dv.setUint8(73, n("code"));
  new TextEncoder().encode(String(f["task"] ?? "")).slice(0, 3).forEach((c, i) => (b[74 + i] = c));
  dv.setUint16(78, crc16Ccitt(b.subarray(0, 78)), true);
  return b;
}

const STALL = {
  kind: 1, tag: "close:4", code: 4, arg: -76, uptimeMs: 3_725_000, fw: (1 << 24) | (19 << 16) | (3 << 8) | 0xa7,
  heapFree: 31 * 1024, heapLargest: 14 * 1024, heapMin: 9 * 1024, rssi: -71, channel: 6, p4Link: 1, msSinceP4: 120,
  s0Inflight: 1460, s0MsSinceAck: 3000, task: "loo", bssidSuffix: 0xbeef,
};

test("crc16: CRC-16/CCITT-FALSE check value", () => {
  assert.equal(crc16Ccitt(new TextEncoder().encode("123456789")), 0x29b1);
});

test("incident v1: every field at its offset; a torn record is flagged", () => {
  const r = decodeIncident(incidentBytes(STALL), 4);
  assert.equal(r.index, 4);
  assert.equal(r.kindName, "session_close");
  assert.equal(r.tag, "close:4");
  assert.deepEqual([r.uptimeMs, r.heapFree, r.heapLargest, r.heapMin, r.arg, r.bootCount], [3_725_000, 31744, 14336, 9216, -76, 3]);
  assert.deepEqual([r.rssi, r.channel, r.p4Link, r.msSinceP4, r.code, r.task, r.bssidSuffix], [-71, 6, 1, 120, 4, "loo", 0xbeef]);
  assert.equal(fwLabel(r.fw), "1.19.3 (a7)");
  assert.equal(r.valid, true);
  const torn = incidentBytes(STALL);
  torn[30] = torn[30]! ^ 0xff;
  assert.equal(decodeIncident(torn).valid, false);
  // Unknown layout: not guessed at.
  assert.deepEqual(decodeIncidents(incidentBytes(STALL), { layout: 2, recordSize: 96 }), []);
  // A longer record of the same layout family: its first 80 B are read.
  const long = new Uint8Array(96);
  long.set(incidentBytes(STALL));
  assert.equal(decodeIncidents(long, { layout: 1, recordSize: 96 })[0]!.valid, true);
});

test("incident line: readable, the owner's example shape", () => {
  const r = decodeIncident(incidentBytes(STALL));
  assert.equal(
    incidentLine(r),
    "Lamp: reply write stalled 3 s (no ACK) · error -76 · heap 31 KB free, largest 14 KB, lowest 9 KB · RSSI -71 (ch 6) · 1460 B unacked for 3.0 s · P4 heard 120 ms ago",
  );
  assert.equal(incidentAbnormal(r), true);
  const restart = decodeIncident(incidentBytes({ kind: 4, tag: "restart" }));
  assert.equal(incidentAbnormal(restart), false);
  assert.equal(incidentLine(restart, "Lamp's P4"), "Lamp's P4: restarting");
  const stall = decodeIncident(incidentBytes({ kind: 9, tag: "loop", arg: 1800, heapFree: 40_000 }));
  assert.match(incidentLine(stall), /^Lamp: main loop stalled 1\.8 s · heap 39 KB free/);
  const line = (r: Parameters<typeof incidentBytes>[0]): string => incidentLine(decodeIncident(incidentBytes(r)));
  assert.match(line({ kind: 5, tag: "tracker", arg: 0 }), /^Lamp: the Vive tracker could not start yet\. The lamp keeps trying/);
  assert.match(line({ kind: 10, tag: "boot@wifi" }), /^Lamp: stopped while starting, then started again/);
  assert.match(line({ kind: 12, tag: "effect", arg: 60 }), /^Lamp: couldn't finish the effect for 60 LEDs\. It may contain a loop that never ends: choose another effect or turn the lamp off/);
  assert.match(line({ kind: 12, tag: "effect", arg: 1 }), /for 1 LED\. /);
  assert.match(line({ kind: 11, tag: "storage" }), /^Lamp: the storage could not be read/);
  assert.match(line({ kind: 11, tag: "storage-c6" }), /^Lamp: the Wi-Fi chip's storage could not be read/);
  assert.match(line({ kind: 11, tag: "map.pb" }), /^Lamp: couldn't load its stored map\. Send the map to it again/);
  assert.match(line({ kind: 11, tag: "fx.pb" }), /^Lamp: couldn't load its stored effect\. Load an effect again/);
  assert.match(line({ kind: 11, tag: "driver.pb", code: 2 }), /^Lamp: couldn't start its sensor\. Restart the lamp\. If that doesn't help/);
  assert.match(line({ kind: 11, tag: "driver.pb" }), /^Lamp: couldn't load its stored sensor setup\. Set the sensor up again/);
  assert.match(line({ kind: 11, tag: "tls_id.bin" }), /^Lamp: couldn't read its stored certificate and made a new one/);
  const unsaved = "Lamp: couldn't save the running effect";
  const after = ". After a restart, it may show the previous one";
  assert.ok(line({ kind: 11, tag: "fx.pb", arg: 1, code: 1 }).startsWith(`${unsaved} because its storage is full${after}`));
  assert.ok(line({ kind: 11, tag: "fx.pb", arg: 1 }).startsWith(`${unsaved}${after}`));
});

test("close records and counters in words", () => {
  const recs = decodeCloseRecords(unhex("04010100b4ffffff10270000" + "0d0201000000000020bf0200"));
  assert.equal(closeRecordText(recs[0]!), "reply write stalled 3 s (no ACK), session 1, error -76");
  assert.equal(closeRecordText(recs[1]!), "taken over by another client, session 2");
  const ctr = new Uint8Array(64);
  ctr[8] = 3; // reason 4
  ctr[26] = 1; // reason 13
  assert.equal(countersLine(decodeCloseCounters(ctr)), "reply write stalled 3 s (no ACK): 3 · taken over by another client: 1");
});

// -- Events: deviceReason and incidents ----------------------------------------------------

const DEV = "dev-1";
const T = Date.UTC(2026, 11, 20, 14, 0, 0);

function closeInfo(over: Partial<SocketCloseInfo> = {}): SocketCloseInfo {
  return {
    code: 1006, reason: "", wasClean: false, closedBy: "peer", cause: "network", timeout: null, phase: "session",
    sessionMs: 120_000, socketMs: 121_000, recent: [], inFlight: [], bufferedAmount: 0, attempt: 1,
    retryInMs: 1000, stopped: null, ...over,
  };
}

test("deviceReason: the lamp's close in the window, on this boot, placed by the welcome's uptime", () => {
  const ev = connectionEvent(DEV, closeInfo(), T);
  const boot = { kind: "power_on" as const, uptimeS: 3700, bootedAtMs: T + 60_000 - 3_700_000 };
  // Closed 1.5 s before the app saw 1006: matches. One an hour earlier: not.
  const upAtDrop = T - boot.bootedAtMs;
  const recs = decodeCloseRecords(new Uint8Array(24));
  recs[0] = { ...recs[0]!, reason: 13, uptimeMs: upAtDrop - 3_000_000 };
  recs[1] = { ...recs[1]!, index: 1, reason: 4, session: 1, wasWsUp: true, err: -76, uptimeMs: upAtDrop - 1500 };
  assert.equal(matchCloseRecord(ev, recs, boot)?.record.index, 1);
  assert.equal(deviceReasonFor(ev, recs, boot), "reply write stalled 3 s (no ACK), session 1, error -76");
  // Long before the app noticed (a liveness check): said so.
  recs[1] = { ...recs[1]!, uptimeMs: upAtDrop - 40_000 };
  assert.equal(deviceReasonFor(ev, recs, boot), "reply write stalled 3 s (no ACK), session 1, error -76 (40 s before the app noticed)");
  // Outside the window: nothing.
  recs[1] = { ...recs[1]!, uptimeMs: upAtDrop - 5 * 60_000 };
  assert.equal(deviceReasonFor(ev, recs, boot), null);
  // It restarted after the drop: that's the reason (and no close is matched).
  assert.equal(deviceReasonFor(ev, recs, { kind: "crash", uptimeS: 20, bootedAtMs: T + 5000 }), "it restarted (its firmware crashed)");
  // Old or already explained entries are left alone.
  assert.equal(latestConnectionEvent([ev], T + 20 * 60_000), null);
  assert.equal(latestConnectionEvent([{ ...ev, close: { ...ev.close, deviceReason: "x" } }], T), null);
});

function welcomeClient(dev: DeviceLogClient, features = ["device_log"]): DeviceLogClient & { welcome: never } {
  return Object.assign(dev, { welcome: { features, fwVersion: "1.19.3" } as never });
}

test("sync after welcome: attaches the reason to the latest connection entry, adds incidents once", async () => {
  const store = new DeviceEventStore(memoryBackend());
  const now = T + 60_000;
  const boot = { kind: "power_on" as const, uptimeS: 3700, bootedAtMs: now - 3_700_000 };
  await store.record(connectionEvent(DEV, closeInfo(), T));
  const upAtDrop = T - boot.bootedAtMs;
  const close = new Uint8Array(12);
  new DataView(close.buffer).setUint8(0, 4);
  new DataView(close.buffer).setUint8(1, 1);
  new DataView(close.buffer).setUint8(2, 1);
  new DataView(close.buffer).setUint32(8, upAtDrop - 800, true);
  const incidents = new Uint8Array([...incidentBytes({ ...STALL, uptimeMs: upAtDrop - 800 }), ...incidentBytes({ kind: 8, code: 15, uptimeMs: 1000, bootCount: 2 })]);
  const dev = welcomeClient(fakeDevice({ closes: close, incidents }));
  const r = await syncDeviceLogEvents(dev, { deviceId: DEV, boot, events: store, now: () => now });
  assert.equal(r.reason, "reply write stalled 3 s (no ACK), session 1");
  assert.equal(r.incidents, 2);
  const list = await store.list(DEV);
  const conn = list.find((e): e is ConnectionEvent => e.kind === "connection")!;
  assert.equal(conn.close.deviceReason, "reply write stalled 3 s (no ACK), session 1");
  const inc = list.filter((e): e is IncidentEvent => e.kind === "incident");
  // This boot's incident is placed by uptime; the previous boot's at when it was read.
  const stall = inc.find((e) => e.incident.kind === 1)!;
  assert.equal(stall.atFrom, "uptime");
  assert.equal(stall.at, boot.bootedAtMs + upAtDrop - 800);
  assert.equal(inc.find((e) => e.incident.kind === 8)!.atFrom, "seen");
  // Read again (the next reconnect): nothing new, the reason isn't overwritten.
  const again = await syncDeviceLogEvents(dev, { deviceId: DEV, boot, events: store, now: () => now + 1000 });
  assert.equal(again.incidents, 0);
  assert.equal(again.reason, null);
  assert.equal((await store.list(DEV)).length, 3);
});

test("sync: firmware without device_log asks nothing; a P4 lamp's P4 is read too", async () => {
  const store = new DeviceEventStore(memoryBackend());
  const old = fakeDevice({});
  const r = await syncDeviceLogEvents(welcomeClient(old, ["ota"]), { deviceId: DEV, boot: null, events: store });
  assert.equal(old.calls.length, 0);
  assert.equal(r.incidents, 0);
  const p4 = fakeDevice({ incidents: incidentBytes({ kind: 6, tag: "p4_lost", p4Link: 2, msSinceP4: 0xffff }) });
  await syncDeviceLogEvents(welcomeClient(p4, ["device_log", "ota_inapp"]), { deviceId: DEV, boot: null, events: store });
  assert.deepEqual(p4.calls.map((c) => `${c.part}@${c.source ?? 0}`), ["DEVICE_LOG_CLOSES@0", "DEVICE_LOG_INCIDENTS@0", "DEVICE_LOG_INCIDENTS@1"]);
  const lines = (await store.list(DEV)).map((e) => (e as IncidentEvent).line).sort();
  assert.deepEqual(lines, ["Lamp's P4: the P4 stopped answering · P4 down (heard over 65 s ago)", "Lamp's front end: the P4 stopped answering · P4 down (heard over 65 s ago)"]);
});

test("incident events: Events title/meta, Copy events, and Report carries the record", () => {
  const rec = decodeIncident(incidentBytes({ ...STALL, wallS: T / 1000 }));
  const e = incidentEvent(DEV, rec, { source: 0, node: 0, bootCount: 3, boot: null, nowMs: T + 5000, who: "Lamp" });
  assert.equal(e.atFrom, "lamp_clock");
  assert.equal(e.at, T);
  assert.equal(eventTitle(e), "Lamp: reply write stalled 3 s (no ACK)");
  assert.match(eventMeta(e, T + 5000), /heap 31 KB free, largest 14 KB.*RSSI -71.*P4 heard 120 ms ago.*Boot 3, up 1 h 2 min/);
  assert.match(eventsText("Living Room", [e], T + 5000), /^! Lamp: reply write stalled 3 s \(no ACK\)$/m);
  const conn = connectionEvent(DEV, closeInfo({ deviceReason: "reply write stalled 3 s (no ACK), session 1" }), T + 2000);
  const app = { version: "1.2.3", commit: null, browser: "Chrome" };
  const rep = buildDeviceReport({ id: "report-0001", event: e, app, device: null, heap: null, applog: [] });
  const v = validateFeedbackReport(JSON.stringify(rep));
  assert.ok(v.ok, v.ok ? "" : v.message);
  const ev = rep.sections.event as Record<string, unknown>;
  assert.equal(ev["line"], e.line);
  assert.equal((ev["record"] as { heapFree: number }).heapFree, 31 * 1024);
  // A connection's Report carries the lamp's incidents around it, and its own reason.
  const rep2 = buildDeviceReport({ id: "report-0002", event: conn, app, device: null, heap: null, applog: [], related: [e, conn] });
  const ev2 = rep2.sections.event as Record<string, unknown>;
  assert.equal(ev2["device_reason"], "reply write stalled 3 s (no ACK), session 1");
  assert.equal((ev2["lamp_incidents_nearby"] as { line: string }[])[0]!.line, e.line);
});

// -- the sheet's collect + bundle ----------------------------------------------------------

test("collect: a P4 lamp without a second chip drops it; the bundle has header, closes, incidents, text", async () => {
  const close = unhex("04010100b4ffffff10270000");
  const ctr = new Uint8Array(64);
  ctr[8] = 2;
  const dev = fakeDevice({
    text: "--- boot 3 (reset: power_on) ---\n[wss] closing: reply write (-76)\n",
    closes: close,
    counters: ctr,
    incidents: incidentBytes(STALL),
    sourceError: { 1: "unsupported_source" },
  });
  const steps: string[] = [];
  const chips = await collectDeviceLog(dev, logPlan({ features: ["device_log", "ota_inapp"] } as never), {
    label: (s) => (s ? "Lamp's P4" : "Lamp's front end"),
    onProgress: (p) => steps.push(progressLine(p, (s) => (s ? "the P4" : "the lamp"))),
  });
  assert.equal(chips.length, 1);
  assert.equal(chips[0]!.errors.length, 0);
  assert.match(steps[0]!, /^Reading the lamp: session closes \(12 B of 12 B\) · step 1 of 6$/);
  assert.deepEqual(chipSummary(chips[0]!), [
    ["Session closes", "1 kept, last: reply write stalled 3 s (no ACK)"],
    ["Closes counted", "2 since power-on"],
    ["Incidents", "1 kept, 1 abnormal"],
    ["Log", "66 B, boot 3"],
  ]);
  const text = deviceLogBundle({ device: "Living Room", firmware: "1.19.3 (abc1234)", board: "ESP32-P4", at: T, appVersion: "1.2.3", chips });
  assert.equal(
    text,
    [
      "Splanc device log",
      "Device: Living Room",
      "Firmware: 1.19.3 (abc1234)",
      "Board: ESP32-P4",
      "Fetched: 2026-12-20T14:00:00.000Z",
      "App: 1.2.3",
      "",
      "=== Lamp's front end ===",
      "",
      "-- Session closes (boot 3, 1 kept) --",
      "#0 up 10.0 s: reply write stalled 3 s (no ACK), session 1, error -76",
      "Counters: reply write stalled 3 s (no ACK): 2",
      "",
      "-- Incidents (boot 3, 1 kept) --",
      "#0 boot 3 up 1 h 2 min (clock unset), fw 1.19.3 (a7): Lamp's front end: reply write stalled 3 s (no ACK) · error -76 · heap 31 KB free, largest 14 KB, lowest 9 KB · RSSI -71 (ch 6) · 1460 B unacked for 3.0 s · P4 heard 120 ms ago",
      "",
      "-- Log (bytes 0..66, boot 3 starts at 10) --",
      "--- boot 3 (reset: power_on) ---",
      "[wss] closing: reply write (-76)",
      "",
    ].join("\n"),
  );
  assert.equal(bundleFileName("Living Room", T), "splanc-log-living-room-20261220-1400.txt");
});

test("collect: a mesh member through a gateway before L3 stops after the first refusal", async () => {
  const dev = fakeDevice({ text: "gw", ignoreNode: true });
  const chips = await collectDeviceLog(dev, logPlan({ features: ["device_log"] } as never, 0x7c02), { label: () => "Porch Arch" });
  assert.equal(dev.calls.length, 1);
  assert.deepEqual(chips[0]!.errors, ["closes: the gateway's firmware can't fetch a mesh member's log yet"]);
  const text = deviceLogBundle({ device: "Porch Arch", firmware: null, via: "through Living Room", at: T, chips });
  assert.match(text, /^Device: Porch Arch \(through Living Room\)$/m);
  assert.match(text, /^=== Porch Arch, node 0x7c02 ===$/m);
});

test("kiosk mode turned off by the power switch is an event, not a fault", () => {
  const r = decodeIncident(incidentBytes({ kind: 13 }));
  assert.equal(r.kindName, "kiosk_off");
  assert.match(incidentTitle(r), /kiosk mode was turned off/);
  assert.equal(incidentAbnormal(r), false);
});
