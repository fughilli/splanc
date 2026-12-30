/**
 * What a mesh member is and runs (docs/design/mesh-messaging.md §5): the device log's
 * DEVICE_LOG_MEMBER records, read through the gateway like the member telemetry
 * (meshTelemetry.ts). Fixed 40-byte little-endian records, layout 1
 * (firmware/player_app/member_record.rs): the member's name, firmware and capabilities, the
 * program on each deck and its driver, its publication settings, and its topics (published,
 * heard, subscribed). The agent's `get_mesh` and `list_topics` are built on it.
 *
 * Pure apart from the client it is handed; time is injectable (tests use logical time).
 */

import { DeviceLogError, fetchDeviceLog, serialDeviceLog, type DeviceLogClient } from "./deviceLog";

export const MEMBER_LAYOUT = 1;
export const MEMBER_RECORD_SIZE = 40;
/** The feature a member with these records (and set_topic, and driver shares) reports. */
export const MESH_TOPICS_FEATURE = "mesh_topics";
/** The origin of a topic value a control set (set_topic: the app or the agent). */
export const ORIGIN_CONTROL = 0xffff;

const K_IDENT = 0;
const K_VERSION = 1;
const K_PROGRAM = 2;
const K_TOPIC = 3;
const K_PUBLISHER = 4;
const K_RULES = 5;

export type MemberCap = "imu" | "driver" | "decks" | "topics" | "mesh" | "p4";
const CAPS: readonly MemberCap[] = ["imu", "driver", "decks", "topics", "mesh", "p4"];

export type ProgramSlot = "deck_a" | "deck_b" | "driver";
const SLOTS: readonly ProgramSlot[] = ["deck_a", "deck_b", "driver"];

export interface MemberProgram {
  slot: ProgramSlot;
  /** The effect id it was loaded as (a library id), or the driver's name; may be empty. */
  id: string;
  /** Deck rows: the .fxb hash the player keeps; driver: the FNV-1a of its program. */
  hash: number;
  /** A deck that renders (the driver: always true). */
  renders: boolean;
  /** Deck rows: deck B's share of the crossfade, 0..1. */
  mix: number;
}

export type TopicRole = "publishes" | "heard" | "subscribed";
const ROLES: readonly TopicRole[] = ["publishes", "heard", "subscribed"];

export interface MemberTopic {
  role: TopicRole;
  name: string;
  width: number;
  /** Published one hop (false) or flooded to the whole mesh (true). */
  meshScope: boolean;
  /** heard / subscribed: who set the value last (0 = this member, ORIGIN_CONTROL = a control). */
  origin: number;
  /** Packets a second (publishes: this member's rate; heard: the publisher's at this member). */
  rateHz: number;
  /** Since the last value (published, heard or set), ms; null: none yet. */
  ageMs: number | null;
  /** heard: packets lost from that publisher. */
  lost: number;
  /** heard: the publisher-to-here latency's median on mesh time, ms; null: unknown. */
  latencyP50Ms: number | null;
  /** subscribed: the decks whose effect binds it. */
  decks: ("A" | "B")[];
}

export interface MemberPublisher {
  /** Packets a second while changing (0: publishes nothing). */
  hz: number;
  meshScope: boolean;
  /** Synthetic IMU values (a test rig). */
  synthetic: boolean;
  sent: number;
  refused: number;
  /** Put before every published name. */
  prefix: string;
}

export interface MeshMemberInfo {
  /** The member's node id (0: the device the app is connected to). */
  node: number;
  name: string;
  version: string;
  /** FNV-1a of the version string (MeshMember.firmware). */
  firmware: number;
  leds: number;
  caps: MemberCap[];
  programs: MemberProgram[];
  /** null: the mesh is off on that device (no publication rows). */
  publisher: MemberPublisher | null;
  topics: MemberTopic[];
  /** Its schedule rules: id to fingerprint (the same on two lamps when the rule is). null:
   * its firmware does not tell. */
  rules: ReadonlyMap<number, number> | null;
}

/** FNV-1a (32-bit): a driver's program hash in its record (driver_ffi.rs fnv1a), and a
 * firmware build's word (of its version string). */
export function fnv1a(b: Uint8Array): number {
  let h = 2166136261;
  for (const x of b) h = Math.imul(h ^ x, 16777619) >>> 0;
  return h >>> 0;
}

function text(b: Uint8Array): string {
  const end = b.indexOf(0);
  return new TextDecoder().decode(end < 0 ? b : b.subarray(0, end));
}

/** Decode the records (whole 40-byte records; unknown kinds are skipped). */
export function decodeMember(data: Uint8Array, node = 0): MeshMemberInfo {
  if (data.length % MEMBER_RECORD_SIZE !== 0) throw new DeviceLogError("bad_answer", `member records of ${data.length} B`);
  const out: MeshMemberInfo = { node, name: "", version: "", firmware: 0, leds: 0, caps: [], programs: [], publisher: null, topics: [], rules: null };
  for (let o = 0; o < data.length; o += MEMBER_RECORD_SIZE) {
    const r = data.subarray(o, o + MEMBER_RECORD_SIZE);
    const v = new DataView(r.buffer, r.byteOffset, r.byteLength);
    switch (r[0]) {
      case K_IDENT:
        out.caps = CAPS.filter((_, i) => (r[1]! & (1 << i)) !== 0);
        out.leds = v.getUint16(2, true);
        out.firmware = v.getUint32(4, true);
        out.name = text(r.subarray(8, 40));
        break;
      case K_VERSION:
        out.version = text(r.subarray(4, 40));
        break;
      case K_PROGRAM:
        out.programs.push({
          slot: SLOTS[r[1]!] ?? "deck_a",
          renders: (r[2]! & 1) !== 0,
          mix: r[3]! / 255,
          hash: v.getUint32(4, true),
          id: text(r.subarray(8, 40)),
        });
        break;
      case K_TOPIC: {
        const role = ROLES[r[1]!];
        if (!role) break;
        const age = v.getUint32(8, true);
        const lat = v.getUint16(14, true);
        const n = Math.min(r[16]!, 23);
        out.topics.push({
          role,
          width: r[2]!,
          meshScope: role !== "subscribed" && (r[3]! & 1) !== 0,
          origin: v.getUint16(4, true),
          rateHz: v.getUint16(6, true) / 10,
          ageMs: age === 0xffffffff ? null : age,
          lost: v.getUint16(12, true),
          latencyP50Ms: lat === 0xffff ? null : lat,
          decks: role === "subscribed" ? (["A", "B"] as const).filter((_, d) => (r[3]! & (0x10 << d)) !== 0) : [],
          name: new TextDecoder().decode(r.subarray(17, 17 + n)),
        });
        break;
      }
      case K_PUBLISHER: {
        const n = Math.min(r[12]!, 11);
        out.publisher = {
          meshScope: (r[1]! & 1) !== 0,
          synthetic: (r[1]! & 2) !== 0,
          hz: v.getUint16(2, true),
          sent: v.getUint32(4, true),
          refused: v.getUint32(8, true),
          prefix: new TextDecoder().decode(r.subarray(13, 13 + n)),
        };
        break;
      }
      case K_RULES: {
        const rules = new Map(out.rules ?? []);
        for (let i = 0, p = 4; i < Math.min(r[1]!, 7); i++, p += 5) rules.set(r[p]!, v.getUint32(p + 1, true));
        out.rules = rules;
        break;
      }
      default:
        break; // a later kind
    }
  }
  return out;
}

export interface MemberReadOpts {
  /** The read's budget (ms): "busy" is waited out until then. */
  totalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  cancelled?: () => boolean;
}

/** One member's records through the gateway (`node` 0: the connected device itself). A
 * member answers 3 records a page over the mesh, so a typical member is 2-4 pages. */
export async function getMeshMember(client: DeviceLogClient, node: number, opts: MemberReadOpts = {}): Promise<MeshMemberInfo> {
  const r = await serialDeviceLog(client, () =>
    fetchDeviceLog(client, {
      part: "member",
      node,
      totalMs: opts.totalMs ?? 20_000,
      ...(node ? { pageGapMs: 250 } : {}),
      maxPages: 32,
      ...(opts.now ? { now: opts.now } : {}),
      ...(opts.sleep ? { sleep: opts.sleep } : {}),
      ...(opts.cancelled ? { cancelled: opts.cancelled } : {}),
    }),
  );
  if (!r.complete) throw new DeviceLogError("busy");
  if (r.layout !== 0 && r.layout < MEMBER_LAYOUT) throw new DeviceLogError("unsupported"); // layouts only grow
  if (r.recordSize !== 0 && r.recordSize !== MEMBER_RECORD_SIZE) throw new DeviceLogError("bad_answer", `record size ${r.recordSize}`);
  return decodeMember(r.data, node);
}

/** Refusals that mean the firmware has no member records (all before 1.20.0). */
const NO_RECORDS: ReadonlySet<string> = new Set(["unsupported", "bad_message", "unknown_message", "not_relayed"]);

/** One member's rule fingerprints; null: its firmware does not tell. Any other refusal throws
 * (it says nothing about the firmware: ask again later). */
export async function getMemberRules(client: DeviceLogClient, node: number): Promise<MeshMemberInfo["rules"]> {
  try {
    return (await getMeshMember(client, node)).rules;
  } catch (e) {
    if (e instanceof DeviceLogError && NO_RECORDS.has(e.code)) return null;
    throw e;
  }
}
