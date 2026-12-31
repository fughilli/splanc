/**
 * Mesh member telemetry (#1424 M3): the record decoder against the firmware's golden
 * (firmware/player_app/telemetry_record_test.cc, packed independently of either side), one
 * member's read through the gateway (busy waited out), and the subscription: every member in
 * turn, a reboot reported once, a member on old firmware skipped. Fake transport, logical
 * time: nothing here waits on the wall clock.
 */

import "./moduleStubs";

import { installFakeDom } from "./fakeDom";

installFakeDom();

import assert from "node:assert/strict";
import { test } from "node:test";

import type { DeviceLogMessage, GetDeviceLogMessage } from "../src/net/proto";
import type { DeviceLogClient } from "../src/net/deviceLog";
import {
  TELEMETRY_RECORD_SIZE,
  decodeTelemetry,
  getMeshTelemetry,
  rebooted,
  resetKind,
  subscribeMeshTelemetry,
  telemetryRows,
  type MemberReboot,
  type MeshTelemetry,
} from "../src/net/meshTelemetry";
import { mergeEvent, restartEvent } from "../src/store/deviceEvents";
import { memberRestartEvent } from "../src/store/meshTelemetryEvents";
import { eventTitle } from "../src/ui/screens/deviceEventsSheet";
import { healthBody, openMeshHealthSheet } from "../src/ui/screens/meshHealthSheet";

const unhex = (h: string): Uint8Array => Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)));
const b64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");

// telemetry_record_test.cc kGolden: layout 1, every field set.
const GOLDEN = "87030700bd51010042001301c8feffff640100005800000004033d000200d204e0b1ffff04100000589effff0100000000000000d4c3b2a10500000004010900dc05000015cd5b07a0d95b07cd810100b004e204a00f4f0001001100504eda020c0003000600a4010302010734120042da020000";

test("the record decodes as the firmware packs it [rr:PR-49]", () => {
  const t = decodeTelemetry(unhex(GOLDEN), 0x1002);
  assert.equal(unhex(GOLDEN).length, TELEMETRY_RECORD_SIZE);
  assert.equal(t.node, 0x1002);
  assert.deepEqual([t.bootCount, t.uptimeS, t.firmware, t.coldBoot], [7, 86461, 0x01130042, false]);
  assert.deepEqual(t.time, {
    sync: "degraded",
    offsetUs: -312,
    errUs: 356,
    spreadUs: 88,
    sources: 4,
    agree: 3,
    quorumAgeS: 6.1,
    steps: 2,
    slews: 1234,
    lastStepUs: -20000,
    lastStepAgeS: 4.1,
    driftPpb: -25000,
    clockJumps: 1,
  });
  assert.equal(t.link, null);
  assert.deepEqual(t.effect, {
    hash: 0xa1b2c3d4,
    localLook: true,
    fxGen: 5,
    loadSource: "catch_up",
    loadAgeS: 1.5,
    applyAtMs: 123456789,
    epochSet: true,
    epochGen: 9,
    sampleMeshMs: 123460000,
    sampleFxMs: 98765,
  });
  assert.deepEqual(t.render, {
    intervalMinUs: 12000,
    intervalMeanUs: 12500,
    intervalMaxUs: 40000,
    frames: 79,
    late: 1,
    lateTotal: 17,
    rungFps: 80,
    achievedFps: 78,
    lagging: false,
    loopMaxMs: 730,
    stalls: 12,
    stallsLong: 3,
    reloads: 6,
    windowAgeS: 0.42,
  });
  assert.equal(t.stallMaxMs, 730);
  assert.equal(t.reset, "software");
  assert.deepEqual(t.incident, { kind: "panic", bootsAgo: 1, code: 7, pc: 0x42001234 });
  const rows = new Map(telemetryRows(t));
  assert.equal(rows.get("Time sync"), "its clock and the others' don't match");
  const lost = telemetryRows({ ...t, time: { ...t.time!, sources: 0, agree: 0 } });
  assert.deepEqual(lost[0], ["Time sync", "can't hear the other fixtures"]);
  assert.equal(rows.get("Loaded by"), "the gateway's catch-up, 2 s ago");
  assert.equal(rows.get("Loop stalls"), "12 (3 over 0.5 s), longest 730 ms");
  assert.equal(rows.get("Offset from peers"), "-312 µs ± 356 µs");
  // It heard another lamp too briefly to compare their clocks.
  const alone = telemetryRows({ ...t, time: { ...t.time!, errUs: 0xffffffff } });
  assert.equal(new Map(alone).get("Offset from peers"), "unknown");
});

test("reset reasons map onto the app's reset kinds", () => {
  assert.deepEqual([1, 3, 4, 6, 9, 0].map(resetKind), ["power_on", "software", "crash", "watchdog", "brownout", "unknown"]);
});

/** A record for member `node` in boot `boot`, up `up` s. */
function record(boot: number, up: number, reset = 3): Uint8Array {
  const r = new Uint8Array(TELEMETRY_RECORD_SIZE);
  const v = new DataView(r.buffer);
  r[0] = 0x02;
  v.setUint16(2, boot, true);
  v.setUint32(4, up, true);
  r[104] = reset;
  return r;
}

/** A gateway on logical time: answers part 3 for its members, "busy" while `busyUntil`. */
class FakeGateway implements DeviceLogClient {
  t = 0;
  busyUntil = 0;
  boots = new Map<number, number>();
  old = new Set<number>();
  asked: number[] = [];
  async getDeviceLog(req: Omit<GetDeviceLogMessage, "type">): Promise<DeviceLogMessage> {
    const node = req.node ?? 0;
    this.asked.push(node);
    this.t += 30; // the read's round trip
    const base = { type: "device_log", part: req.part, source: req.source ?? 0, node } as DeviceLogMessage;
    if (this.old.has(node)) return { ...base, error: "unsupported" } as DeviceLogMessage;
    if (this.t < this.busyUntil) return { ...base, error: "busy" } as DeviceLogMessage;
    const rec = record(this.boots.get(node) ?? 1, Math.floor(this.t / 1000));
    return { ...base, end: "1", next: "1", data: b64(rec), layout: 1, recordSize: TELEMETRY_RECORD_SIZE } as DeviceLogMessage;
  }
  now = (): number => this.t;
  sleep = async (ms: number): Promise<void> => {
    this.t += ms;
  };
}

test("one member's telemetry waits out a busy gateway [rr:PR-49]", async () => {
  const g = new FakeGateway();
  g.busyUntil = 2500;
  const t = await getMeshTelemetry(g, 0x1003, { now: g.now, sleep: g.sleep });
  assert.equal(t.node, 0x1003);
  assert.ok(g.t >= 2500, "read only once the gateway was quiet");
  assert.ok(g.asked.length >= 2);
});

test("the subscription reads every member in turn, reports a reboot once, skips old firmware [rr:PR-49]", async () => {
  const g = new FakeGateway();
  g.old.add(0x1004);
  const seen: MeshTelemetry[] = [];
  const reboots: MemberReboot[] = [];
  const errors: number[] = [];
  const sub = subscribeMeshTelemetry(g, {
    nodes: () => [0x1002, 0x1003, 0x1004],
    onRecord: (t) => {
      seen.push(t);
      if (seen.length === 6) g.boots.set(0x1003, 2); // member 3 restarts
      if (seen.length >= 12) sub.stop();
    },
    onReboot: (r) => reboots.push(r),
    onError: (n) => errors.push(n),
    now: g.now,
    sleep: g.sleep,
  });
  await sub.done;
  assert.deepEqual(errors, [0x1004], "old firmware: asked once, then skipped");
  const nodes = seen.map((t) => t.node);
  assert.equal(nodes.filter((n) => n === 0x1002).length, 6);
  assert.equal(nodes.filter((n) => n === 0x1003).length, 6);
  assert.equal(reboots.length, 1);
  assert.equal(reboots[0]!.node, 0x1003);
  assert.equal(reboots[0]!.reset, "software");
});

test("a reboot is a higher boot count, or uptime going back", () => {
  const a = decodeTelemetry(record(4, 100));
  assert.equal(rebooted(a, decodeTelemetry(record(5, 3))), true);
  assert.equal(rebooted(a, decodeTelemetry(record(4, 101))), false);
  assert.equal(rebooted(a, decodeTelemetry(record(4, 10))), true);
});

test("a member's restart is an Events entry of the lamp it was read through, apart from the lamp's own [rr:PR-49]", () => {
  const t = decodeTelemetry(record(5, 12, 4), 0x1003);
  const r: MemberReboot = { node: 0x1003, source: 0, at: 100_000, bootedAtMs: 88_000, reset: t.reset, telemetry: t };
  const e = memberRestartEvent("dev-1", r, "Shelf lamp");
  assert.equal(eventTitle(e), "Shelf lamp: Crashed and restarted");
  // The lamp's own restart at the same moment is a separate entry.
  const own = restartEvent("dev-1", { kind: "software", uptimeS: 12, bootedAtMs: 88_000 }, 100_000);
  const a = mergeEvent([], own);
  const b = mergeEvent(a.events, e);
  assert.equal(b.added, true);
  assert.equal(mergeEvent(b.events, e).added, false, "the same boot seen again adds nothing");
});

test("the Health view lists the member's rows and flags degraded sync", () => {
  const body = healthBody([decodeTelemetry(unhex(GOLDEN), 0x1002)], null);
  const rows = [...body.querySelectorAll(".mesh-kv")];
  assert.ok(rows.length >= 10);
  const sync = rows.find((r) => r.textContent?.startsWith("Time sync"))!;
  assert.ok(sync.classList.contains("mesh-kv--warn"));
});

test("the Health view of a lamp on older firmware says so: no rows, no error, no further reads", async () => {
  const g = new FakeGateway();
  g.old.add(0x1005);
  openMeshHealthSheet({ client: g, name: "Shelf", node: 0x1005, via: "Desk lamp" });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  const body = document.body.querySelector(".mesh-health")!;
  assert.equal(body.textContent, "This fixture's firmware can't report its health yet. Update it to see it here.");
  assert.equal(body.querySelectorAll(".mesh-kv").length, 0);
  assert.deepEqual(g.asked, [0x1005]);
});
