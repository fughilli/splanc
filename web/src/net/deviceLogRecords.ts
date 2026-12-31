/**
 * The device log's binary parts, decoded (docs/design/device-log.md; the ctrldrop
 * DEVLOG-DESIGN contract): a lamp's wss session-close records and per-reason counters
 * (part CLOSES, L1) and its incident ring (part INCIDENTS, L2), plus the words the app
 * shows for them and the plain-text bundle "Copy device log" hands out.
 *
 * Pure: no DOM, no client. The layouts are append-only on the firmware side, so a
 * decoder reads the fields it knows and ignores trailing bytes of a longer record.
 */

// -- session closes (L1) -------------------------------------------------------------------

/** The firmware's close reason codes (append-only; never renumbered). */
export const CLOSE_REASONS: readonly string[] = [
  "none",
  "the app closed the session (TLS close)",
  "TLS read error",
  "WebSocket protocol error",
  "reply write stalled 3 s (no ACK)",
  "reply write error",
  "pong write failed",
  "the app closed the WebSocket",
  "the phone went silent (peer gone)",
  "handshake timed out",
  "handshake failed (TLS)",
  "out of memory",
  "idle timeout",
  "taken over by another client",
  "reset by the phone (TCP RST)",
  "closed by the phone (TCP FIN)",
  "TLS record too big",
  "dropped by the lamp's relay",
  "Wi-Fi link lost",
  "served (one-shot request)",
  "reclaimed for another client",
];

/** A close reason code in words. */
export function closeReasonLabel(code: number): string {
  return CLOSE_REASONS[code] ?? `close reason ${code}`;
}

/** Reasons the lamp did not close on the app's request: worth an explanation. */
export function closeIsLampSide(code: number): boolean {
  return ![0, 1, 7, 19].includes(code);
}

/** One 12-byte close record: {u8 reason, u8 session, u8 was_ws_up, u8 flags, i32 err,
 * u32 uptime_ms}, little-endian. */
export interface CloseRecord {
  /** Index in the lamp's ring (0 = the oldest kept). */
  index: number;
  reason: number;
  session: number;
  wasWsUp: boolean;
  flags: number;
  /** An mbedtls / errno / close code (per reason). */
  err: number;
  /** The lamp's uptime when it closed (that boot's). */
  uptimeMs: number;
}

export const CLOSE_RECORD_SIZE = 12;

/** Decode whole close records (`firstIndex`: the index of the first). */
export function decodeCloseRecords(data: Uint8Array, recordSize = CLOSE_RECORD_SIZE, firstIndex = 0): CloseRecord[] {
  const size = recordSize >= CLOSE_RECORD_SIZE ? recordSize : CLOSE_RECORD_SIZE;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const out: CloseRecord[] = [];
  for (let o = 0, i = firstIndex; o + CLOSE_RECORD_SIZE <= data.length; o += size, i++) {
    out.push({
      index: i,
      reason: dv.getUint8(o),
      session: dv.getUint8(o + 1),
      wasWsUp: dv.getUint8(o + 2) !== 0,
      flags: dv.getUint8(o + 3),
      err: dv.getInt32(o + 4, true),
      uptimeMs: dv.getUint32(o + 8, true),
    });
  }
  return out;
}

/** The counters: a little-endian u16 per close reason (index = code). */
export function decodeCloseCounters(bytes: Uint8Array): number[] {
  const out: number[] = [];
  for (let o = 0; o + 2 <= bytes.length; o += 2) out.push(bytes[o]! | (bytes[o + 1]! << 8));
  return out;
}

/** "reply write stalled 3 s (no ACK) 3 · taken over by another client 1" (non-zero only). */
export function countersLine(counters: readonly number[]): string {
  const parts = counters.flatMap((n, code) => (n > 0 && code !== 0 ? [`${closeReasonLabel(code)}: ${n}`] : []));
  return parts.length ? parts.join(" · ") : "none";
}

/** A close record in words: "reply write stalled 3 s (no ACK), session 1, error -76". */
export function closeRecordText(r: CloseRecord): string {
  const parts = [closeReasonLabel(r.reason)];
  if (r.session > 0) parts.push(`session ${r.session}`);
  if (!r.wasWsUp) parts.push("before the WebSocket was up");
  if (r.err !== 0) parts.push(`error ${r.err}`);
  if (r.flags !== 0) parts.push(`flags 0x${r.flags.toString(16)}`);
  return parts.join(", ");
}

// -- incidents (L2, layout v1, 80 B) -------------------------------------------------------

export const INCIDENT_LAYOUT = 1;
export const INCIDENT_RECORD_SIZE = 80;

/** Why the lamp took the record (firmware lm_incident::Kind, append-only). */
export const INCIDENT_KINDS: readonly string[] = [
  "none",
  "session_close",
  "panic",
  "watchdog",
  "restart",
  "alloc_fail",
  "p4_link_lost",
  "gateway_busy",
  "wifi_lost",
  "loop_stall",
  "boot_died",
  "storage_lost",
  "effect_cut",
  "kiosk_off",
  "mesh_way_out",
];

export const MESH_ROLES = ["off", "listening", "member", "gateway"] as const;

export interface IncidentRecord {
  /** Index in the lamp's ring (0 = the oldest kept). */
  index: number;
  kind: number;
  kindName: string;
  tag: string;
  uptimeMs: number;
  /** Unix seconds; 0 = the lamp's clock was not set. */
  wallS: number;
  /** Packed firmware: major<<24 | minor<<16 | patch<<8 | git hash byte. */
  fw: number;
  heapFree: number;
  /** 0 = not read (the panic path). */
  heapLargest: number;
  heapMin: number;
  /** Per kind: an error, a size, a PC, a count. */
  arg: number;
  bootCount: number;
  seq: number;
  loopStallMs: number;
  stackWm: number;
  s0Inflight: number;
  s0MsSinceAck: number;
  s1Inflight: number;
  s1MsSinceAck: number;
  bssidSuffix: number;
  msSinceBeacon: number;
  msSinceRx: number;
  msSinceP4: number;
  rssi: number;
  channel: number;
  s0State: number;
  s1State: number;
  tlsSlots: number;
  meshRole: number;
  meshMembers: number;
  meshQueue: number;
  /** 0 = n/a, 1 = up, 2 = down. */
  p4Link: number;
  /** Per kind: a close reason, a deauth reason, a panic exception. */
  code: number;
  task: string;
  flags: number;
  crc16: number;
  /** Its crc16 checks out (a torn write does not). */
  valid: boolean;
}

/** CRC-16/CCITT-FALSE (poly 0x1021, init 0xffff), as the firmware seals a record. */
export function crc16Ccitt(bytes: Uint8Array): number {
  let c = 0xffff;
  for (const b of bytes) {
    c ^= b << 8;
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c;
}

function cstr(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) {
    if (b === 0) break;
    s += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : "?";
  }
  return s;
}

/** Decode one v1 incident record (the first 80 bytes of `rec`). */
export function decodeIncident(rec: Uint8Array, index = 0): IncidentRecord {
  if (rec.length < INCIDENT_RECORD_SIZE) throw new Error(`incident record too short (${rec.length} B)`);
  const dv = new DataView(rec.buffer, rec.byteOffset, INCIDENT_RECORD_SIZE);
  const u8 = (o: number): number => dv.getUint8(o);
  const u16 = (o: number): number => dv.getUint16(o, true);
  const u32 = (o: number): number => dv.getUint32(o, true);
  const kind = u8(0);
  const crc = u16(78);
  return {
    index,
    kind,
    kindName: INCIDENT_KINDS[kind] ?? `kind_${kind}`,
    tag: cstr(rec.subarray(1, 12)),
    uptimeMs: u32(12),
    wallS: u32(16),
    fw: u32(20),
    heapFree: u32(24),
    heapLargest: u32(28),
    heapMin: u32(32),
    arg: dv.getInt32(36, true),
    bootCount: u16(40),
    seq: u16(42),
    loopStallMs: u16(44),
    stackWm: u16(46),
    s0Inflight: u16(48),
    s0MsSinceAck: u16(50),
    s1Inflight: u16(52),
    s1MsSinceAck: u16(54),
    bssidSuffix: dv.getUint16(56, false),
    msSinceBeacon: u16(58),
    msSinceRx: u16(60),
    msSinceP4: u16(62),
    rssi: dv.getInt8(64),
    channel: u8(65),
    s0State: u8(66),
    s1State: u8(67),
    tlsSlots: u8(68),
    meshRole: u8(69),
    meshMembers: u8(70),
    meshQueue: u8(71),
    p4Link: u8(72),
    code: u8(73),
    task: cstr(rec.subarray(74, 77)),
    flags: u8(77),
    crc16: crc,
    valid: kind !== 0 && crc === crc16Ccitt(rec.subarray(0, 78)),
  };
}

/** Decode a page of incident records. Records of an unknown layout are not guessed at. */
export function decodeIncidents(
  data: Uint8Array,
  opts: { layout?: number; recordSize?: number; firstIndex?: number } = {},
): IncidentRecord[] {
  const layout = opts.layout ?? INCIDENT_LAYOUT;
  const size = opts.recordSize || INCIDENT_RECORD_SIZE;
  if (layout !== INCIDENT_LAYOUT || size < INCIDENT_RECORD_SIZE) return [];
  const out: IncidentRecord[] = [];
  for (let o = 0, i = opts.firstIndex ?? 0; o + size <= data.length; o += size, i++) {
    out.push(decodeIncident(data.subarray(o, o + INCIDENT_RECORD_SIZE), i));
  }
  return out;
}

/** The packed firmware version: "1.19.3 (a7)". 0 = unknown. */
export function fwLabel(fw: number): string {
  if (fw === 0) return "unknown";
  const hash = (fw & 0xff).toString(16).padStart(2, "0");
  return `${fw >>> 24}.${(fw >>> 16) & 0xff}.${(fw >>> 8) & 0xff} (${hash})`;
}

/** A saturating u16 ms field: 0xFFFF = "65 s or more / never". */
function msAgo(ms: number): string {
  if (ms >= 0xffff) return "over 65 s ago";
  return ms < 1000 ? `${ms} ms ago` : `${(ms / 1000).toFixed(1)} s ago`;
}

function kb(bytes: number): string {
  return `${Math.round(bytes / 1024)} KB`;
}

function msLabel(ms: number): string {
  if (ms >= 0xffff) return "65 s or more";
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

/** The incident's headline: "reply write stalled 3 s (no ACK)", "crashed (exception 5)". */
export function incidentTitle(r: IncidentRecord): string {
  switch (r.kind) {
    case 1:
      return closeReasonLabel(r.code);
    case 2:
      return `crashed (exception ${r.code}${r.arg ? ` at 0x${(r.arg >>> 0).toString(16)}` : ""})`;
    case 3:
      return `the watchdog fired${r.task ? ` (task ${r.task})` : ""}`;
    case 4:
      return `restarting${r.tag && r.tag !== "restart" ? ` (${r.tag})` : ""}`;
    case 5:
      // An ESP32-P4 lamp's tracker was refused memory; it asks again (tracker_module.cpp).
      if (r.tag === "tracker") return "the Vive tracker could not start yet. The lamp keeps trying";
      return `out of memory (${r.arg} B allocation failed)`;
    case 6:
      return "the P4 stopped answering";
    case 7:
      return `mesh gateway refused ${r.arg} changes (busy)`;
    case 8:
      return `lost Wi-Fi (reason ${r.code})`;
    case 9:
      return `main loop stalled ${msLabel(r.arg)}`;
    case 10:
      return "stopped while starting, then started again";
    case 11:
      return storageLostText(r);
    case 12:
      return `couldn't finish the effect for ${r.arg} LED${r.arg === 1 ? "" : "s"}. It may contain a loop that never ends: choose another effect or turn the lamp off`;
    case 13:
      return "kiosk mode was turned off by switching the lamp off and on";
    case 14: {
      const what = r.tag.startsWith("left") ? "taken out of its mesh" : "added to a mesh";
      const via = r.tag.endsWith(":ble") ? "Bluetooth" : "Wi-Fi";
      const at = r.arg ? ` on ${new Date((r.arg >>> 0) * 1000).toLocaleString()}` : "";
      return `${what} over ${via}${at}, after it was switched off and on 6 times`;
    }
    default:
      return r.kindName.replace(/_/g, " ");
  }
}

/** Stored data the lamp lost: all of it, or one file (tag), when it started (arg 0; code 2 = no
 * memory for it, still stored) or on a save (arg 1; code 1 = the storage was full). */
function storageLostText(r: Pick<IncidentRecord, "tag" | "arg" | "code">): string {
  if (r.arg === 1 && r.tag === "fx.pb") {
    const why = r.code === 1 ? " because its storage is full" : "";
    return `couldn't save the running effect${why}. After a restart, it may show the previous one`;
  }
  switch (r.tag) {
    case "map.pb":
      return "couldn't load its stored map. Send the map to it again";
    case "fx.pb":
      return "couldn't load its stored effect. Load an effect again";
    case "driver.pb":
      return r.code === 2
        ? "couldn't start its sensor. Restart the lamp. If that doesn't help, set the sensor up again"
        : "couldn't load its stored sensor setup. Set the sensor up again";
    case "tls_id.bin":
      return "couldn't read its stored certificate and made a new one. The app asks you to trust it again";
    case "storage-c6":
      return "the Wi-Fi chip's storage could not be read";
    default:
      return "the storage could not be read";
  }
}

/** Kinds that are normal (a requested restart, a use of the way out of a mesh): no Report button. */
export function incidentAbnormal(r: Pick<IncidentRecord, "kind">): boolean {
  return r.kind !== 4 && r.kind !== 13 && r.kind !== 14 && r.kind !== 0;
}

/** The detail parts: heap, signal, session, P4, mesh, loop, where. */
export function incidentDetailParts(r: IncidentRecord): string[] {
  const parts: string[] = [];
  // A session close's arg is its error (mbedtls / errno / close code).
  if (r.kind === 1 && r.arg !== 0) parts.push(`error ${r.arg}`);
  if (r.heapFree > 0) {
    parts.push(`heap ${kb(r.heapFree)} free${r.heapLargest > 0 ? `, largest ${kb(r.heapLargest)}` : ""}${r.heapMin > 0 ? `, lowest ${kb(r.heapMin)}` : ""}`);
  }
  if (r.rssi !== 0) parts.push(`RSSI ${r.rssi}${r.channel ? ` (ch ${r.channel})` : ""}`);
  if (r.msSinceRx > 0 && r.msSinceRx < 0xffff && r.msSinceRx >= 1000) parts.push(`AP heard ${msAgo(r.msSinceRx)}`);
  if (r.s0Inflight > 0) parts.push(`${r.s0Inflight} B unacked${r.s0MsSinceAck ? ` for ${msLabel(r.s0MsSinceAck)}` : ""}`);
  if (r.p4Link !== 0) parts.push(r.p4Link === 2 ? `P4 down (heard ${msAgo(r.msSinceP4)})` : `P4 heard ${msAgo(r.msSinceP4)}`);
  if (r.meshRole !== 0) {
    parts.push(`mesh ${MESH_ROLES[r.meshRole] ?? r.meshRole}, ${r.meshMembers} heard${r.meshQueue ? `, ${r.meshQueue} queued` : ""}`);
  }
  if (r.loopStallMs >= 100 && r.kind !== 9) parts.push(`loop stalled ${msLabel(r.loopStallMs)}`);
  if (r.kind !== 1 && r.kind !== 4 && r.tag && !r.tag.startsWith(r.kindName.split("_")[0]!)) parts.push(r.tag);
  if (!r.valid) parts.push("record damaged");
  return parts;
}

/** The Events line: "Lamp: reply write stalled 3 s (no ACK) · heap 31 KB free, largest
 * 14 KB · RSSI -71 · P4 heard 120 ms ago". `who` names the chip ("Lamp", "Lamp's P4"). */
export function incidentLine(r: IncidentRecord, who = "Lamp"): string {
  return [`${who}: ${incidentTitle(r)}`, ...incidentDetailParts(r)].join(" · ");
}

/** "1 h 2 min 3 s" uptime. */
export function uptimeLabel(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return `${m} min ${sec} s`;
  return `${(ms / 1000).toFixed(1)} s`;
}

// -- the copy bundle -----------------------------------------------------------------------

/** One chip's log as fetched (any part may be missing: not supported, failed, empty). */
export interface DeviceLogChip {
  /** "Lamp", "Lamp's P4", "Fixture 7c02". */
  label: string;
  source: number;
  node: number;
  text?: { text: string; start: number; end: number; bootStart: number; bootCount: number; complete: boolean };
  closes?: { records: CloseRecord[]; counters: number[]; bootCount: number };
  incidents?: { records: IncidentRecord[]; bootCount: number };
  /** Parts that could not be read, with why. */
  errors: string[];
}

export interface DeviceLogBundleInput {
  device: string;
  firmware: string | null;
  board?: string | null;
  /** Reached through: "via <gateway>" for a mesh member. */
  via?: string | null;
  at: number;
  appVersion?: string | null;
  chips: DeviceLogChip[];
}

/** The plain-text bundle: header (device, firmware, time), the close records and counters,
 * the incidents, then the log text, one block per chip. */
export function deviceLogBundle(b: DeviceLogBundleInput): string {
  const out: string[] = [];
  out.push("Splanc device log");
  out.push(`Device: ${b.device}${b.via ? ` (${b.via})` : ""}`);
  out.push(`Firmware: ${b.firmware ?? "unknown"}`);
  if (b.board) out.push(`Board: ${b.board}`);
  out.push(`Fetched: ${new Date(b.at).toISOString()}`);
  if (b.appVersion) out.push(`App: ${b.appVersion}`);
  for (const c of b.chips) {
    const where = `${c.label}${c.source ? ", source 1" : ""}${c.node ? `, node 0x${c.node.toString(16).padStart(4, "0")}` : ""}`;
    out.push("", `=== ${where} ===`);
    for (const e of c.errors) out.push(`(${e})`);
    if (c.closes) {
      out.push("", `-- Session closes (boot ${c.closes.bootCount}, ${c.closes.records.length} kept) --`);
      for (const r of c.closes.records) out.push(`#${r.index} up ${uptimeLabel(r.uptimeMs)}: ${closeRecordText(r)}`);
      out.push(`Counters: ${countersLine(c.closes.counters)}`);
    }
    if (c.incidents) {
      out.push("", `-- Incidents (boot ${c.incidents.bootCount}, ${c.incidents.records.length} kept) --`);
      if (c.incidents.records.length === 0) out.push("none");
      for (const r of c.incidents.records) {
        const when = r.wallS ? new Date(r.wallS * 1000).toISOString() : "clock unset";
        out.push(
          `#${r.index} boot ${r.bootCount} up ${uptimeLabel(r.uptimeMs)} (${when}), fw ${fwLabel(r.fw)}: ${incidentLine(r, c.label)}`,
        );
      }
    }
    if (c.text) {
      const t = c.text;
      out.push(
        "",
        `-- Log (bytes ${t.start}..${t.end}, boot ${t.bootCount} starts at ${t.bootStart}${t.complete ? "" : ", incomplete"}) --`,
      );
      out.push(t.text.replace(/\s+$/, ""));
    }
  }
  return out.join("\n") + "\n";
}

/** A file name for the bundle: splanc-log-<device>-<yyyymmdd-hhmm>.txt. */
export function bundleFileName(device: string, at: number): string {
  const slug = device.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "device";
  const d = new Date(at).toISOString().replace(/[-:]/g, "").slice(0, 13).replace("T", "-");
  return `splanc-log-${slug}-${d}.txt`;
}
