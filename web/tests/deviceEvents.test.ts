/**
 * A lamp's events (owner request on #801): the restart log (deduped by boot,
 * bounded, newest first, "then ran N"), the Report on abnormal events (the
 * report's default sections, opting out, redaction, the relay's intake
 * accepting it) and the Events / Report sheets (Report only on abnormal
 * events; every section switchable, an exact preview, consent before Send).
 */

import "./moduleStubs";

import assert from "node:assert/strict";
import { test } from "node:test";

import { installFakeDom } from "./fakeDom";

installFakeDom();

import { validateFeedbackReport, DEVICE_SECTIONS } from "../src/feedback/agentTrace";
import { buildDeviceReport, LOG_BEFORE_MS } from "../src/feedback/deviceReport";
import type { BootInfo } from "../src/net/lastReset";
import {
  DeviceEventStore,
  MAX_EVENTS_PER_DEVICE,
  deviceEvents,
  isAbnormal,
  memoryBackend,
  mergeEvent,
  restartEvent,
  type DeviceEvent,
  type RestartEvent,
} from "../src/store/deviceEvents";
import { eventMeta, eventTitle, openDeviceEventsSheet, openDeviceReportSheet } from "../src/ui/screens/deviceEventsSheet";

const NOW = 1_800_000_000_000;
const boot = (kind: BootInfo["kind"], uptimeS: number, now = NOW): BootInfo => ({ kind, uptimeS, bootedAtMs: now - uptimeS * 1000 });
const settle = () => new Promise((r) => setTimeout(r, 0));

test("the same boot seen again is one restart; its uptime grows", () => {
  const a = restartEvent("d1", boot("crash", 120), NOW, { version: "1.6.0", build: "abc1234" });
  let { events, added } = mergeEvent([], a);
  assert.equal(added, true);
  // A reconnect 40 s later: the uptime moved with the clock (+1 s of jitter).
  ({ events, added } = mergeEvent(events, restartEvent("d1", boot("crash", 161, NOW + 40_000), NOW + 40_000)));
  assert.equal(added, false);
  assert.equal(events.length, 1);
  assert.equal((events[0] as RestartEvent).uptimeS, 161);
});

test("restarts are newest first, bounded, and the boot before learns how long it ran", () => {
  let list: DeviceEvent[] = [];
  list = mergeEvent(list, restartEvent("d1", boot("power_on", 60, NOW - 7_200_000), NOW - 7_200_000)).events;
  list = mergeEvent(list, restartEvent("d1", boot("brownout", 30), NOW)).events;
  assert.deepEqual(
    list.map((e) => e.kind === "restart" && e.reason),
    ["brownout", "power_on"],
  );
  // The power-on boot ran until the brown-out: ~2 h.
  assert.equal((list[1] as RestartEvent).ranForS, Math.round((NOW - 30_000 - (NOW - 7_260_000)) / 1000));
  for (let i = 1; i <= MAX_EVENTS_PER_DEVICE + 5; i++) {
    list = mergeEvent(list, restartEvent("d1", boot("software", 10, NOW + i * 3_600_000), NOW + i * 3_600_000)).events;
  }
  assert.equal(list.length, MAX_EVENTS_PER_DEVICE);
  assert.ok(list[0]!.at > list[1]!.at);
});

test("the store persists per device and tells listeners only about new events", async () => {
  const s = new DeviceEventStore(memoryBackend());
  const heard: string[] = [];
  s.subscribe((id) => heard.push(id));
  assert.equal(await s.record(restartEvent("a", boot("crash", 5), NOW)), true);
  assert.equal(await s.record(restartEvent("a", boot("crash", 20, NOW + 15_000), NOW + 15_000)), false);
  assert.equal(await s.record(restartEvent("b", boot("power_on", 5), NOW)), true);
  assert.equal((await s.list("a")).length, 1);
  assert.deepEqual(heard, ["a", "b"]);
  await s.clear("a");
  assert.equal((await s.list("a")).length, 0);
});

test("only crashes, hangs and power dips are abnormal", () => {
  const kinds = ["crash", "watchdog", "brownout", "power_on", "software", "external", "deep_sleep", "unknown"] as const;
  const bad = kinds.filter((k) => isAbnormal(restartEvent("d", boot(k, 1), NOW)));
  assert.deepEqual(bad, ["crash", "watchdog", "brownout"]);
  assert.equal(eventTitle(restartEvent("d", boot("watchdog", 1), NOW)), "Stopped responding and restarted");
});

const crash = (): DeviceEvent => ({
  ...restartEvent("d1", boot("crash", 120), NOW, { version: "1.6.0", build: "0123456789ab" }),
  ranForS: undefined as never,
});

const input = (over: Partial<Parameters<typeof buildDeviceReport>[0]> = {}) => ({
  id: "rep_0123456789",
  createdAt: new Date(NOW).toISOString(),
  event: (() => {
    const e = restartEvent("d1", boot("crash", 120), NOW, { version: "1.6.0", build: "0123456789ab" });
    return e;
  })(),
  app: { version: "1.9.0", commit: "abc", browser: "Chrome 131 on Android" },
  device: { board: "esp32c6", firmware: "1.6.0", features: ["effects", "schedule"], channels: 1, led_count: 300 },
  firmwareBuild: "0123456789ab",
  heap: { freeBytes: 61_000, minFreeBytes: 29_000, largestFreeBytes: 24_000 },
  applog: [
    { t: new Date(NOW - 120_000 - LOG_BEFORE_MS - 60_000).toISOString(), kind: "conn" as const, msg: "too old" },
    { t: new Date(NOW - 130_000).toISOString(), kind: "conn" as const, msg: "Christmas tree dropped (wss://tree.local:8443/ws)" },
    { t: new Date(NOW - 100_000).toISOString(), kind: "conn" as const, msg: "joined Wi-Fi ssid=HomeNet password=hunter22" },
  ],
  known: { "Christmas tree": "dev-1a2b" },
  ...over,
});

test("a crash report carries what helps by default, masked, and the relay accepts it", () => {
  const r = buildDeviceReport(input());
  assert.equal(r.surface, "web-device");
  assert.deepEqual(r.reasons, ["device_fault"]);
  assert.deepEqual(Object.keys(r.sections).sort(), DEVICE_SECTIONS.map((s) => s.id).sort());
  const ev = r.sections.event!;
  assert.equal(ev["reset_reason"], "crash");
  assert.equal(ev["uptime_when_seen_s"], 120);
  assert.equal(ev["crash_record"], "not available from this firmware");
  assert.equal(r.sections.heap!["min_free_bytes"], 29_000);
  assert.equal((r.sections.device![0] as unknown as { build: string }).build, "0123456789ab");
  // The log window: the too-old line is dropped; names, URLs and passwords are masked.
  const log = JSON.stringify(r.sections.applog);
  assert.ok(!log.includes("too old"));
  assert.ok(!log.includes("Christmas tree"), log);
  assert.ok(!log.includes("tree.local"), log);
  assert.ok(!log.includes("hunter22"), log);
  assert.ok(r.redactions > 0);
  assert.equal(r.signal.tool, "device:restart");
  assert.equal(r.signal.error, "crash");
  const v = validateFeedbackReport(JSON.stringify(r));
  assert.ok(v.ok, v.ok ? "" : v.message);
});

test("each section can be left out; a lamp that isn't connected sends no memory", () => {
  const r = buildDeviceReport(input({ omit: ["applog", "device"], heap: null }));
  assert.equal(r.sections.applog, undefined);
  assert.equal(r.sections.device, undefined);
  assert.deepEqual(r.omitted.sort(), ["applog", "device"]);
  assert.equal(r.sections.heap!["available"], false);
  assert.ok(validateFeedbackReport(JSON.stringify(r)).ok);
});

test("a lamp that isn't connected still reports the firmware it ran at the event", () => {
  const r = buildDeviceReport(input({ device: null, heap: null }));
  const d = r.sections.device![0] as unknown as { firmware: string; build: string; connected: boolean; board: null };
  assert.deepEqual([d.firmware, d.build, d.connected, d.board], ["1.6.0", "0123456789ab", false, null]);
  assert.ok(validateFeedbackReport(JSON.stringify(r)).ok);
});

test("the relay still refuses unknown sections and surfaces", () => {
  const r = buildDeviceReport(input());
  assert.equal(validateFeedbackReport(JSON.stringify({ ...r, surface: "toaster" })).ok, false);
  assert.equal(validateFeedbackReport(JSON.stringify({ ...r, sections: { secrets: 1 } })).ok, false);
});

test("the Events sheet lists restarts newest first; Report only on abnormal ones", async () => {
  document.body.replaceChildren();
  await deviceEvents.record(restartEvent("sheet-1", boot("power_on", 60, NOW - 86_400_000), NOW - 86_400_000));
  await deviceEvents.record(restartEvent("sheet-1", boot("crash", 120), NOW, { version: "1.6.0", build: "0123456789ab" }));
  openDeviceEventsSheet("sheet-1", "Tree", { client: () => null, now: () => NOW });
  await settle();
  await settle();
  const rows = [...document.querySelectorAll(".dev-event")];
  assert.equal(rows.length, 2);
  assert.match(rows[0]!.textContent ?? "", /Crashed and restarted/);
  assert.match(rows[0]!.textContent ?? "", /because its firmware crashed/i);
  assert.match(rows[1]!.textContent ?? "", /Powered on/);
  assert.equal(rows[0]!.querySelectorAll("button").length, 1, "Report on the crash");
  assert.equal(rows[1]!.querySelectorAll("button").length, 0, "nothing to report on a power-on");
});

test("the Report sheet: every section switchable, an exact preview, Send needs consent", async () => {
  document.body.replaceChildren();
  void openDeviceReportSheet(crash(), { client: () => null, now: () => NOW });
  for (let i = 0; i < 5; i++) await settle();
  const secs = [...document.querySelectorAll(".afb-sec")];
  assert.deepEqual(
    secs.map((s) => (s as HTMLElement).dataset["section"]),
    DEVICE_SECTIONS.map((s) => s.id),
  );
  const pre = document.querySelector('.afb-sec[data-section="event"] pre')!;
  assert.match(pre.textContent ?? "", /"reset_reason": "crash"/);
  const send = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Send report"))!;
  assert.equal((send as HTMLButtonElement).disabled, true, "no consent yet");
  const box = document.querySelector<HTMLInputElement>(".afb-consent input")!;
  box.checked = true;
  box.dispatchEvent(new Event("change"));
  assert.equal((send as HTMLButtonElement).disabled, false);
  assert.match(eventMeta(crash(), NOW), /2 min ago/);
});
