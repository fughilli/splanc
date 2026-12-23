/**
 * `?demo=device,devlog` (docs/design/device-log.md screenshots): the connected controller
 * speaks "device_log". It answers get_device_log from a canned retained log, two session
 * closes with their counters and two incidents (paged, a little slowly, so the sheet's
 * progress shows), and its Events hold a lost connection the lamp explained plus the
 * incidents, filled by the real sync (store/deviceLogEvents.ts).
 */

import { appState } from "../ui/app/state";
import { deviceStore } from "../store/deviceStore";
import { connectionEvent, deviceEvents } from "../store/deviceEvents";
import { syncDeviceLogEvents } from "../store/deviceLogEvents";
import { crc16Ccitt } from "../net/deviceLogRecords";
import type { DeviceLogMessage, GetDeviceLogMessage } from "../net/proto";

const UPTIME_S = 2 * 3600 + 4 * 60;

function b64(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}

function closeRec(reason: number, session: number, err: number, uptimeMs: number): number[] {
  const b = new Uint8Array(12);
  const dv = new DataView(b.buffer);
  dv.setUint8(0, reason);
  dv.setUint8(1, session);
  dv.setUint8(2, 1);
  dv.setInt32(4, err, true);
  dv.setUint32(8, uptimeMs, true);
  return [...b];
}

function incidentRec(f: {
  kind: number; tag: string; code?: number; arg?: number; uptimeMs: number; heapFree: number; heapLargest: number;
  heapMin: number; rssi: number; channel: number; msSinceRx?: number; inflight?: number; msSinceAck?: number; seq: number;
}): number[] {
  const b = new Uint8Array(80);
  const dv = new DataView(b.buffer);
  dv.setUint8(0, f.kind);
  new TextEncoder().encode(f.tag).slice(0, 11).forEach((c, i) => (b[1 + i] = c));
  dv.setUint32(12, f.uptimeMs, true);
  dv.setUint32(20, (1 << 24) | (19 << 16) | (4 << 8) | 0x3c, true);
  dv.setUint32(24, f.heapFree, true);
  dv.setUint32(28, f.heapLargest, true);
  dv.setUint32(32, f.heapMin, true);
  dv.setInt32(36, f.arg ?? 0, true);
  dv.setUint16(40, 4, true);
  dv.setUint16(42, f.seq, true);
  dv.setUint16(48, f.inflight ?? 0, true);
  dv.setUint16(50, f.msSinceAck ?? 0, true);
  dv.setUint16(60, f.msSinceRx ?? 0, true);
  dv.setInt8(64, f.rssi);
  dv.setUint8(65, f.channel);
  dv.setUint8(73, f.code ?? 0);
  new TextEncoder().encode("loo").forEach((c, i) => (b[74 + i] = c));
  dv.setUint16(78, crc16Ccitt(b.subarray(0, 78)), true);
  return [...b];
}

export function setupDeviceLogDemo(): void {
  const client = appState.client;
  const dev = deviceStore.active();
  if (!client || !dev) return;
  const base = client.welcome;
  const welcome = {
    ...base,
    type: "welcome",
    deviceName: "Living Room",
    fwVersion: "1.19.4",
    fwGitCommit: "3c9e21d07ab4",
    mac: "24:58:7c:a1:b2:c3",
    uptimeS: UPTIME_S,
    features: [...((base?.features as string[] | undefined) ?? []), "device_log", "ota"],
  };
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });

  const now = Date.now();
  const bootedAtMs = now - UPTIME_S * 1000;
  const dropAt = now - 6 * 60_000;
  const upAtDrop = dropAt - bootedAtMs;
  const lines: string[] = [
    "--- boot 3 (reset: power_on) ---",
    "[boot] splanc 1.19.4 (3c9e21d) esp32c6, 30 LEDs x 2",
    "[net] joined ch 6 rssi -58, lease 192.168.1.42",
    "[wss] listening :8443 (2 sessions)",
    "[fx] effect 'Ember Drift' 80 fps",
    "--- boot 4 (reset: software) ---",
    "[boot] splanc 1.19.4 (3c9e21d) esp32c6, 30 LEDs x 2",
    "[net] joined ch 6 rssi -61, lease 192.168.1.42",
    "[wss] session 1 open (android-web 0.42)",
  ];
  for (let i = 0; i < 18; i++) lines.push(`[mt] st fps=80 heap=${38 - (i % 4)}K tls=1 rssi=-${60 + (i % 9)}`);
  lines.push(
    "[net] beacon gap 1840 ms rssi -71",
    "[wss] closing: reply write (stall 3000 ms, unacked 1460) session 1",
    "[incident] session_close close:4 heap 31K/14K",
    "[wss] session 1 open (android-web 0.42)",
    "[mt] st fps=80 heap=36K tls=1 rssi=-63",
  );
  const text = new TextEncoder().encode(lines.join("\n") + "\n");
  const bootStart = new TextEncoder().encode(lines.slice(0, 5).join("\n") + "\n").length;
  const closes = new Uint8Array([
    ...closeRec(13, 1, 4001, upAtDrop - 41 * 60_000),
    ...closeRec(4, 1, -76, upAtDrop - 1200),
  ]);
  const counters = new Uint8Array(64);
  counters[8] = 2; // reply write stall
  counters[26] = 3; // takeover
  counters[16] = 1; // peer gone
  const incidents = new Uint8Array([
    ...incidentRec({ kind: 8, tag: "deauth", code: 15, uptimeMs: 50 * 60_000, heapFree: 38_100, heapLargest: 20_480, heapMin: 27_000, rssi: -77, channel: 6, msSinceRx: 2400, seq: 6 }),
    ...incidentRec({ kind: 1, tag: "close:4", code: 4, arg: -76, uptimeMs: upAtDrop - 1200, heapFree: 31_900, heapLargest: 14_600, heapMin: 9_400, rssi: -71, channel: 6, inflight: 1460, msSinceAck: 3000, seq: 7 }),
  ]);

  const c = client as unknown as Record<string, unknown>;
  c["getDeviceLog"] = async (req: Omit<GetDeviceLogMessage, "type">): Promise<DeviceLogMessage> => {
    await new Promise((r) => setTimeout(r, 180));
    const part = req.part ?? "DEVICE_LOG_TEXT";
    const off = Number(req.offset ?? 0);
    const common = { type: "device_log" as const, part, source: req.source ?? 0, node: req.node ?? 0, bootCount: 4, error: "" };
    if (part === "DEVICE_LOG_TEXT") {
      const start = 0;
      const from = Math.max(off, start);
      const chunk = text.subarray(from, Math.min(text.length, from + 512));
      return {
        ...common, start: "0", end: String(text.length), offset: String(from), next: String(from + chunk.length), data: b64(chunk),
        layout: 0, recordSize: 0, bootStart: String(bootStart), counters: "",
      };
    }
    if (part === "DEVICE_LOG_TELEMETRY") {
      // A mesh member's health (#1424): in sync, a share loaded 3 min ago, 78 of 80 fps.
      const rec = telemetryRecord(req.node ?? 0);
      return { ...common, start: "0", end: "1", offset: "0", next: "1", data: b64(rec), layout: 1, recordSize: rec.length, bootStart: "0", counters: "" };
    }
    const recs = part === "DEVICE_LOG_CLOSES" ? closes : incidents;
    const size = part === "DEVICE_LOG_CLOSES" ? 12 : 80;
    const n = recs.length / size;
    return {
      ...common, start: "0", end: String(n), offset: String(off), next: String(n), data: b64(recs.subarray(off * size)),
      layout: 1, recordSize: size, bootStart: "0", counters: part === "DEVICE_LOG_CLOSES" ? b64(counters) : "",
    };
  };

  // Events: the drop the app saw, then the reconnect's sync explains it and adds the incidents.
  void (async () => {
    await deviceEvents.record(
      connectionEvent(dev.id, {
        code: 1006, reason: "", wasClean: false, closedBy: "peer", cause: "network", timeout: null, phase: "session",
        sessionMs: 41 * 60_000, socketMs: 41 * 60_000 + 900, recent: [{ type: "set_uniforms", agoMs: 400 }],
        inFlight: [], bufferedAmount: 0, attempt: 1, retryInMs: 1000, stopped: null, transport: "wss",
      }, dropAt, { firmware: { version: "1.19.4", build: "3c9e21d07ab4" } }),
    );
    await syncDeviceLogEvents(client as never, {
      deviceId: dev.id,
      boot: { kind: "power_on", uptimeS: UPTIME_S, bootedAtMs },
      firmware: { version: "1.19.4", build: "3c9e21d07ab4" },
      events: deviceEvents,
    });
  })();
}

/** A plausible telemetry record (firmware/player_app/telemetry_record.h layout 1). */
function telemetryRecord(node: number): Uint8Array {
  const r = new Uint8Array(116);
  const v = new DataView(r.buffer);
  const odd = node % 2 === 1;
  r[0] = 0x01 | 0x02 | 0x04 | (odd ? 0 : 0x80);
  r[1] = 2;
  v.setUint16(2, 12, true);
  v.setUint32(4, 3 * 86400 + 4 * 3600, true);
  v.setInt32(12, odd ? -38 : 21, true);
  v.setUint32(16, odd ? 112 : 64, true);
  v.setUint32(20, 40, true);
  r[24] = 3;
  r[25] = 3;
  v.setUint16(26, 4, true);
  v.setUint16(28, 2, true);
  v.setUint16(30, 1840, true);
  v.setInt32(32, odd ? -1200 : 900, true);
  v.setUint32(36, 26 * 3600 * 1000, true);
  v.setUint32(52, odd ? 0x5e1f02c4 : 0x9b03d17a, true);
  v.setUint32(56, 3, true);
  r[60] = odd ? 3 : 1;
  r[61] = 1;
  v.setUint16(62, 7, true);
  v.setUint32(64, odd ? 184_000 : 41 * 60_000, true);
  v.setUint16(80, 1240, true);
  v.setUint16(82, 1252, true);
  v.setUint16(84, odd ? 2110 : 1310, true);
  v.setUint16(86, 79, true);
  v.setUint16(88, odd ? 1 : 0, true);
  v.setUint16(90, odd ? 14 : 2, true);
  r[92] = 80;
  r[93] = odd ? 78 : 80;
  v.setUint16(94, odd ? 140 : 12, true);
  v.setUint16(96, odd ? 3 : 0, true);
  v.setUint16(98, 0, true);
  v.setUint16(100, 2, true);
  v.setUint16(102, 420, true);
  r[104] = 1;
  v.setUint32(112, odd ? 140 : 12, true);
  return r;
}
