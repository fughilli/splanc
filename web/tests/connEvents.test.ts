/**
 * Lost connections in a lamp's Events list (owner: "connection drops must be logged so we
 * always know why"): which closes are recorded and which get Report, repeats coalescing
 * ("5x in 2 min"), the line the sheet shows (code, reason, who closed it, timeout, uptime,
 * last sends, next retry), the Report carrying the whole close record, and "Copy events".
 */

import "./moduleStubs";

import assert from "node:assert/strict";
import { test } from "node:test";

import { installFakeDom } from "./fakeDom";

installFakeDom();

import { validateFeedbackReport } from "../src/feedback/agentTrace";
import { buildDeviceReport } from "../src/feedback/deviceReport";
import { closeLogData, isAbnormalClose, type SocketCloseInfo } from "../src/net/closeReason";
import {
  COALESCE_MS,
  connectionEvent,
  deviceEvents,
  isAbnormal,
  mergeEvent,
  restartEvent,
  type ConnectionEvent,
  type DeviceEvent,
} from "../src/store/deviceEvents";
import { eventMeta, eventsText, eventTitle, openDeviceEventsSheet } from "../src/ui/screens/deviceEventsSheet";

const NOW = 1_800_000_000_000;
const settle = () => new Promise((r) => setTimeout(r, 0));

const close = (over: Partial<SocketCloseInfo> = {}): SocketCloseInfo => ({
  code: 1006,
  reason: "",
  wasClean: false,
  closedBy: "peer",
  cause: "network",
  timeout: null,
  phase: "session",
  sessionMs: 754_000,
  socketMs: 755_000,
  recent: [
    { type: "set_uniforms", agoMs: 180 },
    { type: "get_status", agoMs: 2_400 },
  ],
  inFlight: ["status"],
  bufferedAmount: 0,
  attempt: 1,
  retryInMs: 1000,
  stopped: null,
  transport: "wss",
  ...over,
});

test("unexpected closes get Report: a drop in the foreground, any timeout, a takeover", () => {
  assert.equal(isAbnormalClose(close(), false), true, "the lamp / network dropped a link in view");
  assert.equal(isAbnormalClose(close(), true), false, "the phone suspends sockets in the background");
  for (const cause of ["connect_timeout", "hello_timeout", "request_timeout", "liveness_check", "idle_check", "reply_watchdog"] as const) {
    assert.equal(isAbnormalClose(close({ cause, closedBy: "app" }), true), true, cause);
  }
  assert.equal(isAbnormalClose(close({ cause: "taken_over", code: 4001 }), true), true);
  assert.equal(isAbnormalClose(close({ cause: "expect_restart", closedBy: "app" }), false), false, "an update's restart");
  assert.equal(isAbnormalClose(close({ cause: "user", closedBy: "app" }), false), false);
  assert.equal(isAbnormal(connectionEvent("d", close(), NOW)), true);
});

test("the same close repeating within 2 min is one entry with a count; a different one is new", () => {
  let list: DeviceEvent[] = [];
  const retry = close({ cause: "connect_timeout", closedBy: "app", timeout: "connect", phase: "connecting", code: null });
  list = mergeEvent(list, connectionEvent("d", close(), NOW)).events;
  for (let i = 1; i <= 5; i++) {
    const r = mergeEvent(list, connectionEvent("d", { ...retry, attempt: i }, NOW + i * 8_000));
    assert.equal(r.added, i === 1);
    list = r.events;
  }
  assert.equal(list.length, 2, "the drop, then one entry for the failed reconnects");
  const retries = list[0] as ConnectionEvent;
  assert.equal(retries.count, 5);
  assert.equal(retries.close.attempt, 5, "the latest attempt's record");
  assert.match(eventTitle(retries), /^Couldn't connect: no answer in time \(5x in 32 s\)$/);
  // A long gap starts a new entry.
  list = mergeEvent(list, connectionEvent("d", retry, NOW + 40_000 + COALESCE_MS + 1)).events;
  assert.equal(list.length, 3);
  // Restarts are untouched by it.
  list = mergeEvent(list, restartEvent("d", { kind: "crash", uptimeS: 5, bootedAtMs: NOW }, NOW)).events;
  assert.equal(list.filter((e) => e.kind === "restart").length, 1);
});

test("the sheet line says the code, who closed it, the timeout, the uptime, the last sends and the retry", () => {
  const e = connectionEvent("d", close(), NOW);
  const meta = eventMeta(e, NOW + 60_000);
  assert.match(meta, /Code 1006, not clean/);
  assert.match(meta, /closed by the network or the lamp/);
  assert.match(meta, /Up 13 min/);
  assert.match(meta, /Last sent: set_uniforms 0\.2 s before, get_status 2\.4 s before/);
  assert.match(meta, /Awaiting: status/);
  assert.match(meta, /Attempt 1, retrying in 1\.0 s/);
  assert.equal(eventTitle(e), "Connection lost");
  const t = eventMeta(connectionEvent("d", close({ cause: "liveness_check", closedBy: "app", timeout: "liveness", code: null }), NOW), NOW);
  assert.match(t, /closed by the app \(liveness check\)/);
  assert.match(t, /liveness timeout/);
  const gone = eventMeta(connectionEvent("d", close({ stopped: "taken_over", retryInMs: null, cause: "taken_over", code: 4001, reason: "taken over" }), NOW), NOW);
  assert.match(gone, /Code 4001 "taken over"/);
  assert.match(gone, /not retrying \(taken over\)/);
});

test("the app-log line carries the record as flat fields (and the lamp's own reason, later)", () => {
  const d = closeLogData(close({ deviceReason: "tx stalled" }));
  assert.equal(d["code"], 1006);
  assert.equal(d["closedBy"], "peer");
  assert.equal(d["cause"], "network");
  assert.equal(d["recent"], "set_uniforms@-180ms,get_status@-2400ms");
  assert.equal(d["next"], "retry 1000ms");
  assert.equal(d["deviceReason"], "tx stalled");
  for (const v of Object.values(d)) assert.ok(["string", "number", "boolean"].includes(typeof v));
});

test("Report on a drop carries the whole close record, and the relay accepts it", () => {
  const e = connectionEvent("d1", close(), NOW, { firmware: { version: "1.6.0", build: "0123456789ab" } });
  const r = buildDeviceReport({
    id: "rep_0123456789",
    createdAt: new Date(NOW).toISOString(),
    event: e,
    app: { version: "1.9.0", commit: "abc", browser: "Chrome 131 on Android" },
    device: null,
    heap: null,
    applog: [],
  });
  const ev = r.sections.event!;
  assert.equal(ev["summary"], "Connection lost");
  assert.equal(ev["close_code"], 1006);
  assert.equal(ev["closed_by"], "peer");
  assert.equal(ev["cause"], "network");
  assert.equal(ev["session_ms"], 754_000);
  assert.equal(ev["retry_in_ms"], 1000);
  assert.equal(ev["device_reason"], null);
  assert.equal(ev["crash_record"], undefined);
  assert.equal(r.signal.tool, "device:connection");
  assert.equal(r.signal.error, "network");
  const v = validateFeedbackReport(JSON.stringify(r));
  assert.ok(v.ok, v.ok ? "" : v.message);
});

test("Copy events puts every entry on the clipboard as text", async () => {
  document.body.replaceChildren();
  await deviceEvents.record(connectionEvent("copy-1", close(), NOW - 1000));
  await deviceEvents.record(
    connectionEvent("copy-1", close({ cause: "hello_timeout", closedBy: "app", timeout: "hello", phase: "handshake" }), NOW),
  );
  let copied = "";
  Object.defineProperty(globalThis.navigator, "clipboard", {
    value: { writeText: async (t: string) => void (copied = t) },
    configurable: true,
  });
  openDeviceEventsSheet("copy-1", "Lamp", { client: () => null, now: () => NOW });
  for (let i = 0; i < 3; i++) await settle();
  const rows = [...document.querySelectorAll(".dev-event")];
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.querySelectorAll("button").length, 1, "Report on the hello timeout");
  const copy = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Copy events"))!;
  assert.ok(copy, "a Copy events action");
  (copy as HTMLButtonElement).click();
  await settle();
  assert.match(copied, /^Events: Lamp/);
  assert.match(copied, /! Connected, but the lamp never finished the handshake/);
  assert.match(copied, /! Connection lost/);
  assert.match(copied, /Code 1006/);
  assert.equal(copied, eventsText("Lamp", await deviceEvents.list("copy-1"), NOW));
});
