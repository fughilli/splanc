/**
 * The mesh gateway from the app's side (docs/design/mesh.md §8–9, mesh M5).
 *
 * Any fixture the phone is connected to can relay control to the fixtures meshed with it:
 * `mesh_send` wraps one ordinary ClientMessage, the fixture applies it itself and floods it
 * to the others, and its direct reply is its own reply to that message, so every existing
 * request/response path keeps working. Discrete changes (effect, brightness, crossfade) are
 * scheduled `MESH_LEAD_MS` ahead on the mesh's show clock so every fixture changes on the
 * same frame; live slider moves go on arrival (they are superseded within milliseconds).
 *
 * Only the relay allow-list goes over the mesh (the firmware checks it too). Effect programs
 * bigger than one mesh packet go through mesh effect sharing (`MeshLargeSender`, M6).
 */

import type { ClientMessage } from "@ledmapper/protocol";

/** The ClientMessage types the firmware relays (splanc_mesh::gateway::RELAYED). */
export const MESH_RELAY_TYPES: ReadonlySet<string> = new Set([
  "set_effect",
  "set_uniforms",
  "set_brightness",
  "set_crossfade",
  "blend_keypoints",
  "submit_effect",
  // Loop mode (docs/design/loop-mode.md): a group's loops, written once through the gateway.
  "load_stored_effect",
  "set_loop",
  "delete_loop",
  "loop_control",
]);

/** Every arm a member dispatches from the mesh, with its ClientMessage field number: the
 * firmware's own list (firmware/mesh/src/gateway.rs `RELAYED`; mesh_test checks the two are
 * the same set, and the agent's mesh_send test checks each number against the proto). What
 * the agent's `mesh_send` may relay is this list minus the arms with their own path
 * ({@link MESH_SEND_OWN_PATH}). */
export const MESH_FIRMWARE_RELAYED: ReadonlyMap<string, number> = new Map([
  ["submit_effect", 21],
  ["set_effect", 22],
  ["set_uniforms", 23],
  ["set_brightness", 31],
  ["set_crossfade", 39],
  ["blend_keypoints", 44],
  ["submit_driver", 51],
  ["set_fx_state", 102],
  ["set_clock_config", 113],
  ["set_schedule", 114],
  ["delete_schedule", 115],
  ["load_stored_effect", 141],
  ["submit_module", 144],
  ["set_loop", 150],
  ["delete_loop", 151],
  ["loop_control", 153],
  ["set_topic", 170],
  ["cue_scene", 171],
  ["store_scene", 172],
]);

/** Relayed arms that go their own way, never as a bare mesh_send: an effect share
 * (deploy_effect, crossfade_to), a driver or group module share to named members
 * (deploy_driver; the app), and a catch-up's shared state (the firmware's own). */
export const MESH_SEND_OWN_PATH: ReadonlySet<string> = new Set(["submit_effect", "submit_driver", "submit_module", "set_fx_state"]);

/** A kiosk visitor's plays the gateway relays to the kiosk's group (D-720; firmware
 * kiosk_ffi.rs visitor_mesh_inner, splanc_mesh::gateway::visitor_arm): on top of the relay
 * list, a stored effect load and "Back to the show" (loop_control resume; the gateway
 * refuses any other loop action). Only for a visitor connection (net/client.ts
 * setMeshVisitor): an owner's gateway keeps to MESH_RELAY_TYPES. */
export const MESH_VISITOR_EXTRA_TYPES: ReadonlySet<string> = new Set(["load_stored_effect", "loop_control"]);

/** A visitor's play the gateway refused and applied nowhere: on top of
 * MESH_DIRECT_FALLBACK, NOT_ALLOWED (outside the visitor scope, or the lamp's kiosk is not
 * sharing with its group) goes to the connected lamp alone, as before D-720. */
export const MESH_VISITOR_FALLBACK: ReadonlySet<string> = new Set([
  "MESH_SEND_NO_MEMBERS",
  "MESH_SEND_NO_MESH",
  "MESH_SEND_LOCKED",
  "MESH_SEND_NOT_ALLOWED",
]);

/** Whether `msg` is relayable on a connection with these extra relay types: the relay
 * list, or (a visitor) a stored effect load or loop_control RESUME. */
function relayable(msg: { type: string; action?: unknown }, extra?: ReadonlySet<string>): boolean {
  // A visitor's loop_control is "Back to the show" (RESUME) only, also now that the
  // relay list carries every loop action for the owner.
  if (extra && msg.type === "loop_control") return msg.action === "LOOP_ACTION_RESUME" || msg.action === 5;
  if (MESH_RELAY_TYPES.has(msg.type)) return true;
  return !!extra?.has(msg.type);
}

/** What a Splanc bridge (a Pi running pimesh, pi/mesh_radio/src/bridge.rs) sends as its
 * status and join `firmware`: the FNV-1a of "splanc-bridge". Fixtures send the FNV-1a of
 * their version string, so the value only says "this member is a bridge, not a fixture". */
export const BRIDGE_FIRMWARE = 0x18d4bfec;

/** A mesh member (or a pending joiner) that is a Splanc bridge, not a fixture. */
export function isBridgeFirmware(firmware: number | undefined): boolean {
  return firmware !== undefined && firmware >>> 0 === BRIDGE_FIRMWARE;
}

/** How far ahead a discrete change is scheduled (≥ 150 ms per mesh hop, design §6.3). */
export const MESH_LEAD_MS = 150;

/** The largest encoded inner message one mesh packet carries (200 B payload less the
 * session, control and protobuf headers). */
export const MESH_INNER_MAX = 160;

/** The most nodes one mesh_send can name (MeshTargets.nodes). */
export const MESH_TARGET_NODES_MAX = 8;

/** A member's app server (`wss://a.b.c.d/ws`) from the address it broadcasts on the mesh
 * (`MeshMember.lan_ipv4`), or null: none said (not leased, a camping member, older
 * firmware). Lets the app connect to a member it never saved (one added over the mesh: a
 * browser can't discover it on the LAN). */
export function memberLanUrl(m: { lanIpv4?: string }): string | null {
  if (!m.lanIpv4) return null;
  let raw: string;
  try {
    raw = atob(m.lanIpv4);
  } catch {
    return null;
  }
  if (raw.length !== 4) return null;
  const q = [...raw].map((c) => c.charCodeAt(0));
  if (q.every((x) => x === 0) || q[0] === 0 || q[0] === 255) return null;
  return `wss://${q.join(".")}/ws`;
}

export interface MeshMemberInfo {
  node: number;
  rssi?: number;
  seenMsAgo?: number;
  firmware?: number;
  uptimeS?: number;
  fps?: number;
  heapFree?: number;
  heapMin?: number;
  brightness?: number;
  sync?: number;
  timeErrUs?: number;
  lastError?: number;
  lastErrorOp?: number;
  /** The biggest effect (.fxb bytes) it holds (absent: older firmware, or not yet heard). */
  fxMax?: number;
  /** Its leased IPv4 address, base64 of 4 bytes in network order (proto3 JSON `bytes`;
   * empty: not leased, older firmware, or not yet heard). See [[memberLanUrl]]. */
  lanIpv4?: string;
  // The topology (get_mesh{topology}; empty from older firmware).
  /** Mesh hops its status took to reach the connected fixture (1 = a direct neighbour). */
  hops?: number;
  pose?: MeshPoseInfo;
  poseState?: string | number;
  neighbours?: MeshNeighbourInfo[];
  /** Since its last topology report; absent: none (older firmware, or not yet). */
  topologyMsAgo?: number;
}

/** A member's room pose as the mesh carries it (FixturePose: room, translation, rotation). */
export interface MeshPoseInfo {
  room?: string;
  /** Metres (x, y, z), to 1 cm. */
  translation?: number[];
  /** Unit quaternion (x, y, z, w); absent = identity. */
  rotation?: number[];
}

/** One radio neighbour a member reported. */
export interface MeshNeighbourInfo {
  node: number;
  /** dBm (running average). */
  rssi?: number;
  /** Unicasts delivered, percent; absent before the first. */
  txOkPct?: number;
  /** Reserved for Wi-Fi ranging (not sent yet). */
  rangeM?: number;
  /** A Bluetooth mesh link (mesh-discovery-invite.md §7), not Wi-Fi. */
  ble?: boolean;
}

export interface MeshMemberResultInfo {
  node: number;
  status?: string | number;
  code?: number;
  latencyMs?: number;
}

export interface MeshResultInfo {
  opId?: number;
  error?: string | number;
  members?: MeshMemberResultInfo[];
  complete?: boolean;
  applyAtMs?: number;
  gatewayStatus?: number;
}

export interface MeshStateInfo {
  on?: boolean;
  member?: boolean;
  node?: number;
  meshId?: number;
  channel?: number;
  gateway?: boolean;
  envelopeTrust?: boolean;
  sync?: number;
  timeErrUs?: number;
  epochGen?: number;
  members?: MeshMemberInfo[];
  lastResult?: MeshResultInfo;
  // Membership (mesh M7).
  mode?: string | number;
  /** 0 unprovisioned, 1 searching, 2 waiting for approval, 3 member. */
  phase?: number;
  keyEpoch?: number;
  adminKey?: boolean;
  siteSecret?: boolean;
  /** This fixture's device key (what a grant names). */
  deviceKey?: Uint8Array;
  /** The admin session this connection unlocked (0: none) and its roster. */
  session?: number;
  roster?: number;
  pending?: MeshPendingInfo[];
  revoked?: number;
  groups?: number[];
  sessionsSynced?: number;
  /** Mesh time in seconds: what a grant's expiry is in. */
  meshS?: number;
  /** In no mesh and listening for an open one to join (show mode, mesh.md §7.3a); `on` is
   * false then. Also true while it asks to join the open mesh it heard. */
  discovering?: boolean;
  // The topology (get_mesh{topology}): this fixture's own pose and neighbours, and the
  // next page of member topology (0 = this reply had them all).
  pose?: MeshPoseInfo;
  poseState?: string | number;
  neighbours?: MeshNeighbourInfo[];
  topologyNext?: number;
  /** Nearby (docs/design/mesh-discovery-invite.md §5.4; while `mesh_admin.nearby{on}`). */
  nearby?: MeshNearbyInfo[];
  nearbyMeshes?: MeshNearbyMeshInfo[];
  /** With the mesh off: whether it listens for an open mesh and, if not, why. */
  listen?: MeshListenInfo;
  /** The invites this gateway sent lately; it repeats one until the fixture has joined, for
   * 90 s (absent on older firmware). */
  invites?: MeshInviteInfo[];
  /** A member knows a newer change of the group's look than this fixture (absent: none known,
   * or older firmware). */
  newerLook?: MeshNewerLookInfo;
  /** Switched off and on six times: for this many more seconds one connection may take this
   * fixture out of its mesh, or add it to another, without that mesh's key (0/absent: no). */
  wayOutS?: number;
}

/** MeshNewerLook. `own`: `node` shows an effect of its own since, so it can't pass it on. */
export interface MeshNewerLookInfo {
  node?: number;
  /** Base64 of 8 bytes: only compared. */
  id?: string;
  atS?: number;
  scene?: boolean;
  own?: boolean;
}

/** MeshListen: why a fixture in no mesh is or isn't listening for an open mesh to join. */
export interface MeshListenInfo {
  /** 1 listening, 2 paused (a phone on Bluetooth), 3 waiting for memory, 4 turned off,
   * 5 in a mesh that can't turn on (memory), 6 not started, 7 in its mesh but short of
   * memory (many LEDs; with the mesh on). */
  state?: number;
  free?: number;
  needs?: number;
  /** Never room at this LED count, even idle. */
  tooManyLeds?: boolean;
  leds?: number;
  /** About the most LEDs at which it would have room (0: unknown). */
  maxLeds?: number;
}

/** MeshInviteStatus. */
export interface MeshInviteInfo {
  node: number;
  /** MeshInviteState: 1 asking, 2 joined, 3 gave up, 4 expired (the nonce it named got too old). */
  state?: string | number;
  ageS?: number;
}

/** A fixture in no mesh this mesh hears (MeshNearby). */
export interface MeshNearbyInfo {
  node: number;
  /** Its device-key hash and a nonce it gave out: what an invite names (absent until a hello
   * or a link gave them; such a fixture cannot be invited yet). */
  keyHash?: Uint8Array;
  nonce?: number;
  firmware?: number;
  /** The member that hears it best, and how (1 Wi-Fi, 2 Bluetooth). */
  heardBy?: number;
  rssi?: number;
  via?: number;
  /** 0 C6, 1 P4, 2 Pi. */
  kind?: number;
  /** In its pairing window: joins without a touch. */
  invitable?: boolean;
  /** An app controls it right now. */
  busy?: boolean;
  ageS?: number;
  /** It has a touch sensor: outside its pairing window a touch confirms an invite. */
  touch?: boolean;
}

/** Another mesh in range (MeshNearbyMesh). */
export interface MeshNearbyMeshInfo {
  /** 0 until a Wi-Fi advert of it was heard. */
  meshId?: number;
  tag?: number;
  channel?: number;
  members?: number;
  rssi?: number;
}

const POSE_STATES = ["MESH_POSE_UNKNOWN", "MESH_POSE_NONE", "MESH_POSE_SET"];

/** A pose state as its name: "MESH_POSE_UNKNOWN" | "MESH_POSE_NONE" | "MESH_POSE_SET". */
export function meshPoseState(s: string | number | undefined): string {
  if (s === undefined) return POSE_STATES[0]!;
  return typeof s === "number" ? (POSE_STATES[s] ?? POSE_STATES[0]!) : s;
}

/** The `get_mesh` that asks for the topology, from member `from` on. */
export function meshTopologyRequest(from: number): ClientMessage {
  return { type: "get_mesh", topology: true, ...(from > 0 ? { topologyFrom: from } : {}) } as unknown as ClientMessage;
}

/** Whether a member's entry carries topology (in this page). */
function hasTopology(m: MeshMemberInfo): boolean {
  // (decoded frames carry every implicit field: hops 0, poseState UNKNOWN, neighbours [].)
  return m.topologyMsAgo !== undefined || (m.neighbours?.length ?? 0) > 0 || m.pose !== undefined || (m.hops ?? 0) > 0 || meshPoseState(m.poseState) !== "MESH_POSE_UNKNOWN";
}

/** The topology pages of one `get_mesh{topology}` read as one state: the last page's state,
 * each member's topology from whichever page carried it. */
export function mergeTopologyPages(pages: MeshStateInfo[]): MeshStateInfo {
  const last = pages[pages.length - 1];
  if (!last) return {};
  const topo = new Map<number, MeshMemberInfo>();
  for (const p of pages) for (const m of p.members ?? []) if (hasTopology(m)) topo.set(m.node, m);
  const members = (last.members ?? []).map((m) => {
    const t = topo.get(m.node);
    if (!t || t === m) return m;
    const out: MeshMemberInfo = { ...m };
    for (const k of ["hops", "pose", "poseState", "neighbours", "topologyMsAgo"] as const) {
      if (t[k] !== undefined) (out as unknown as Record<string, unknown>)[k] = t[k];
    }
    return out;
  });
  const { topologyNext: _next, ...rest } = last;
  return { ...rest, members };
}

/** Read the topology from `get` (one page per call), at most `maxPages` pages. */
export async function readMeshTopology(get: (from: number) => Promise<MeshStateInfo>, maxPages = 8): Promise<MeshStateInfo> {
  const pages: MeshStateInfo[] = [];
  let from = 0;
  for (let i = 0; i < maxPages; i++) {
    const s = await get(from);
    pages.push(s);
    const next = s.topologyNext ?? 0;
    if (next <= from) break;
    from = next;
  }
  return mergeTopologyPages(pages);
}

/** A fixture waiting to join (approval: `admit`). */
export interface MeshPendingInfo {
  node?: number;
  keyHash?: Uint8Array;
  firmware?: number;
  heardBy?: number;
}

/** The answer to a `mesh_admin`. */
export interface MeshAdminResultInfo {
  op?: number;
  error?: string | number;
  value?: number;
  /** provision: the provisioner token (16 bytes, desk D-324). Keep it per fixture: it lets
   * this user leave or re-provision the fixture without an admin grant. */
  provisionerToken?: Uint8Array;
}

/** A `mesh` server message (MeshInfo oneof): a result, a state or an admin answer. */
export interface MeshInfoMessage {
  type: "mesh";
  result?: MeshResultInfo;
  state?: MeshStateInfo;
  admin?: MeshAdminResultInfo;
}

/** One `mesh_admin` operation (ledmapper.proto MeshAdmin, mesh M7). The app signs grants
 * and rotation orders with the admin secret (M8); this is the wire. */
export type MeshAdminOp =
  | { provision: { meshId: number; siteSecret?: Uint8Array; adminKey?: Uint8Array; mode?: number; channel?: number; groups?: number[]; provisionerToken?: Uint8Array; force?: boolean } }
  | { unlock: { grant: Uint8Array; delegation?: Uint8Array } }
  | { admit: { node: number; keyHash: Uint8Array } }
  | { revoke: { order: Uint8Array; meshKey: Uint8Array; siteSecret: Uint8Array; exclude?: number[] } }
  | { leave: { provisionerToken?: Uint8Array } }
  | { groups: { node: number; groups: number[] } }
  | { eject: { node: number; keyHash: Uint8Array } }
  | { setMode: { mode: number } }
  | { invite: { node: number; keyHash: Uint8Array; nonce: number; notAfter?: number; sig: Uint8Array } }
  | { nearby: { on: boolean } };

/** MeshMode values (ledmapper.proto). */
export const MESH_MODE = { closed: 0, locked: 1, open: 2 } as const;
export type MeshModeName = keyof typeof MESH_MODE;

/** A state's mode by name ("closed" when absent: the proto default). */
export function meshModeName(mode: string | number | undefined): MeshModeName {
  if (mode === 2 || mode === "MESH_MODE_OPEN") return "open";
  if (mode === 1 || mode === "MESH_MODE_LOCKED") return "locked";
  return "closed";
}

const ADMIN_ERRORS: Record<string, string> = {
  MESH_ADMIN_BAD_REQUEST: "the fixture did not understand the request",
  MESH_ADMIN_LOCKED: "unlock the mesh with the admin secret first",
  MESH_ADMIN_LOCKED_OUT: "a wrong admin grant was just tried; wait 2 s",
  MESH_ADMIN_BAD_GRANT: "the admin grant was refused (another mesh's admin, or expired)",
  MESH_ADMIN_NO_MESH: "this fixture is not in a mesh",
  MESH_ADMIN_NO_MEMBERS: "no fixture has joined the admin session yet",
  MESH_ADMIN_BUSY: "the mesh is busy, try again",
  MESH_ADMIN_BAD_ORDER: "the key rotation was refused",
  MESH_ADMIN_UNSUPPORTED: "this fixture cannot do that",
  MESH_ADMIN_NO_MEMORY: "the fixture does not have enough free memory to turn its mesh on",
  MESH_ADMIN_ADMIN_ONLY: "only the mesh's owner can do that",
  MESH_ADMIN_STALE_NONCE: "that fixture has to be heard again first, try again in a moment",
};
const ADMIN_ERROR_NUM = ["", ...Object.keys(ADMIN_ERRORS)];

/** A `mesh_admin` answer's error as a sentence, or null when it was done. */
export function meshAdminError(r: MeshAdminResultInfo | undefined): string | null {
  if (!r || r.error === undefined || r.error === 0 || r.error === "MESH_ADMIN_OK") return null;
  const name = typeof r.error === "number" ? ADMIN_ERROR_NUM[r.error] ?? String(r.error) : r.error;
  return ADMIN_ERRORS[name] ?? name;
}

/** The `mesh_admin` client message for `op`. */
export function meshAdminMessage(op: MeshAdminOp): ClientMessage {
  return { type: "mesh_admin", ...op } as unknown as ClientMessage;
}

/** Live moves (a slider or crossfade being dragged) go on arrival: they are superseded
 * within milliseconds. Discrete changes, and a slider's committed value (let go), are
 * scheduled `MESH_LEAD_MS` ahead on the mesh clock, so every fixture settles on the same
 * frame. */
export function meshLeadMs(msg: { type: string; seq?: unknown; commit?: unknown }): number {
  if (msg.commit === true) return MESH_LEAD_MS;
  if (msg.type === "set_uniforms" || msg.type === "blend_keypoints") return 0;
  if (msg.seq !== undefined && msg.seq !== null) return 0;
  return MESH_LEAD_MS;
}

/** Whether the gateway reports every member's answer (a pushed `mesh.result`, shown as
 * "Last change sent to the mesh"): for discrete changes (an effect switch, brightness, a
 * crossfade set once) and a slider's committed value, not for each move of a drag. The
 * gateway collects only a few operations at once (splanc_mesh::gateway::OPS), so a 30 Hz
 * drag asking for answers would finish them early, as missed. */
export function meshWantsReply(msg: { type: string; seq?: unknown; commit?: unknown }): boolean {
  if (msg.commit === true) return true;
  if (msg.type === "set_uniforms" || msg.type === "blend_keypoints") return msg.commit === undefined && msg.seq == null;
  return msg.seq === undefined || msg.seq === null;
}

/** `msg` wrapped for the whole mesh (or only `nodes`, when any are given), or null when it is not relayable (it then goes to the
 * connected fixture alone): off the allow-list, or too big for one mesh packet. */
export function wrapForMesh(
  msg: ClientMessage,
  encode: (m: ClientMessage) => Uint8Array,
  extra?: ReadonlySet<string>,
  nodes: readonly number[] = [],
): ClientMessage | null {
  const flat = msg as unknown as { type: string; seq?: unknown; applyAtMs?: unknown; commit?: unknown; action?: unknown };
  if (!relayable(flat, extra)) return null;
  const inner = encode(msg);
  if (inner.length > MESH_INNER_MAX) return null;
  const lead = flat.applyAtMs === undefined ? meshLeadMs(flat) : 0;
  return {
    type: "mesh_send",
    opId: 0,
    targets: nodes.length > 0 ? { nodes: [...nodes] } : {},
    inner,
    wantReply: meshWantsReply(flat),
    ...(lead > 0 ? { leadMs: lead } : {}),
  } as unknown as ClientMessage;
}

/** How a message goes out under "Control the whole mesh": wrapped in one mesh packet,
 * shared as a large payload (an effect program bigger than one packet), or to the connected
 * fixture alone (not relayable). */
export type MeshRoute = { kind: "wrap"; wire: ClientMessage } | { kind: "large"; inner: Uint8Array } | { kind: "direct" };

export function meshRoute(
  msg: ClientMessage,
  encode: (m: ClientMessage) => Uint8Array,
  extra?: ReadonlySet<string>,
  nodes: readonly number[] = [],
): MeshRoute {
  const flat = msg as unknown as { type: string; action?: unknown };
  if (!relayable(flat, extra)) return { kind: "direct" };
  const wire = wrapForMesh(msg, encode, extra, nodes);
  if (wire) return { kind: "wrap", wire };
  // Only an effect program is shared as a large payload (M6); anything else too big for
  // one packet (a long set_loop page, a visitor-only type) goes to the connected fixture alone.
  return flat.type === "submit_effect" ? { kind: "large", inner: encode(msg) } : { kind: "direct" };
}

/** Delivers a relayable message too big for one mesh packet (an effect program) to every
 * member: mesh effect sharing (M6, firmware in progress). The connected fixture always gets
 * the message directly as well; the sharer gets it to the others. Pluggable so the app's
 * control paths stay the same when the firmware API lands. */
export interface MeshLargeSender {
  share(client: object, msg: ClientMessage, inner: Uint8Array): void;
}
let largeSender: MeshLargeSender | null = null;
export function setMeshLargeSender(s: MeshLargeSender | null): void {
  largeSender = s;
}
export function meshLargeSender(): MeshLargeSender | null {
  return largeSender;
}

const SEND_ERRORS: Record<string, string> = {
  MESH_SEND_NO_MESH: "this fixture is not in a mesh",
  MESH_SEND_NOT_ALLOWED: "that change cannot be sent over the mesh",
  MESH_SEND_TOO_BIG: "too big to send over the mesh",
  MESH_SEND_BUSY: "the mesh is busy, try again",
  MESH_SEND_LOCKED: "this connection cannot control the mesh",
  MESH_SEND_BAD_REQUEST: "the fixture did not understand the request",
  MESH_SEND_NO_MEMBERS: "no other fixture in the mesh is online",
};
const SEND_ERROR_NUM = [
  "",
  "MESH_SEND_NO_MESH",
  "MESH_SEND_NOT_ALLOWED",
  "MESH_SEND_TOO_BIG",
  "MESH_SEND_BUSY",
  "MESH_SEND_LOCKED",
  "MESH_SEND_BAD_REQUEST",
  "MESH_SEND_NO_MEMBERS",
];

/** A new mesh command's number: 28 bits, the clock's low 16 and a counter, never 0. Firmware
 * 1.16 to 1.19 keeps the result of a number 0x0c...... to itself (its own catch-ups had them),
 * so those move to 0x1c....... */
export function meshOpId(nowMs: number, n: number): number {
  const id = (((nowMs & 0xffff) << 12) | (n & 0xfff)) >>> 0 || 1;
  return id >>> 24 === 0x0c ? id + 0x10000000 : id;
}

/** A result's gateway-level error as its `MeshSendError` name, or null when it went out. */
export function meshResultCode(r: MeshResultInfo | undefined): string | null {
  if (!r || r.error === undefined || r.error === 0 || r.error === "MESH_SEND_OK") return null;
  return typeof r.error === "number" ? SEND_ERROR_NUM[r.error] ?? String(r.error) : r.error;
}

/** A result's gateway-level error as a sentence, or null when it went out. */
export function meshResultError(r: MeshResultInfo | undefined): string | null {
  const name = meshResultCode(r);
  return name === null ? null : SEND_ERRORS[name] ?? name;
}

/** The gateway's receipt for a mesh_send with `skipGateway`: it went out, and nothing is
 * known of the members yet. Their answers (or MISSING) follow in a second result. */
export function isMeshReceipt(r: MeshResultInfo): boolean {
  return meshResultCode(r) === null && !r.complete && !r.members?.length;
}

/** Gateway refusals after which the app sends the change to the connected fixture alone.
 * The gateway applied nothing (not even on itself), and the change can't reach the mesh
 * through this connection anyway:
 *  - NO_MEMBERS: nobody else is in the session (every other member is off, or none has
 *    joined it yet). Firmware before the fix applied nothing then, not even locally.
 *  - NO_MESH: what 1.17.0 firmware said in the same case (a member alone in its mesh).
 *  - LOCKED: this connection's admin session is gone (its grant ran out or was refused).
 * BUSY, TOO_BIG and NOT_ALLOWED stay errors: the mesh is there, and a local-only change
 * would leave the fixtures out of step without saying so. */
export const MESH_DIRECT_FALLBACK: ReadonlySet<string> = new Set(["MESH_SEND_NO_MEMBERS", "MESH_SEND_NO_MESH", "MESH_SEND_LOCKED"]);

/** The app's own code (no MeshSendError) for "the connected fixture can't be the mesh's
 * gateway": an ESP32-P4 lamp whose firmware doesn't say "mesh_gw" (see
 * {@link deviceCanGateway}), or one that answered a mesh_send with error{unsupported}. Its
 * whole-mesh changes go to it alone. */
export const MESH_NO_GATEWAY = "MESH_NO_GATEWAY";

/** Which lamps can pass changes on to the rest of their mesh, for the hints. */
export const MESH_GATEWAY_LAMPS = "ESP32-C6 lamps can, and ESP32-P4 lamps can once their firmware is updated.";

/** What the app tells the user when a whole-mesh change went to the connected fixture only. */
export function meshFallbackNotice(code: string): string {
  if (code === MESH_NO_GATEWAY) {
    return `This lamp can't pass changes on to the rest of its mesh, so they go to this lamp only. ${MESH_GATEWAY_LAMPS}`;
  }
  return code === "MESH_SEND_LOCKED"
    ? "This phone can't control the whole mesh on this connection, so changes go to this fixture only. Reconnect, or ask the mesh's owner for access again."
    : "No other fixture in this mesh is online, so changes go to this fixture only.";
}

/** Its firmware has the way out of a mesh whose key is gone (WAY_OUT_STEPS). */
export function deviceHasWayOut(w: { features?: string[] } | null | undefined): boolean {
  return (w?.features ?? []).includes("mesh_way_out");
}

/** What opens the way out of a mesh whose key is gone. */
export const WAY_OUT_STEPS =
  "Switch it off and on 6 times: on for about 3 seconds, off until it is dark. After the sixth time it blinks and its first light pulses for 2 minutes.";

/** Whether the player runs the mesh firmware variant: it advertises "mesh" in
 * welcome.features and answers get_mesh / mesh_send (desk #76). Other players don't know
 * the mesh arms at all, so the app never sends them one. */
export function deviceHasMesh(w: { features?: string[] } | null | undefined): boolean {
  return (w?.features ?? []).includes("mesh");
}

/** Whether the connected fixture can be the mesh's gateway: relay the app's mesh_send
 * (whole-mesh control) to the others. A C6 player in the mesh can. An ESP32-P4 player
 * ("ota_inapp") is a mesh member through its C6 front end, but before the front end took the
 * gateway role (firmware 1.19) its player core answered mesh_send with error{unsupported},
 * and nothing played: it can only once its Welcome says "mesh_gw". */
export function deviceCanGateway(w: { features?: string[] } | null | undefined): boolean {
  const f = w?.features ?? [];
  if (!f.includes("mesh")) return false;
  return !f.includes("ota_inapp") || f.includes("mesh_gw");
}

/** The fixtures meshed with the connected one (it never lists itself). */
export function meshPeers(s: MeshStateInfo | null | undefined): MeshMemberInfo[] {
  if (!s || !s.on || !s.member) return [];
  return (s.members ?? []).filter((m) => m.node !== s.node);
}

/** MeshState.sync / MeshMember.sync: had others in step, and has none now (#1424). */
export const SYNC_DEGRADED = 3;

/** A member's clock in words a user can act on. Firmware reports "degraded" both when a
 * lamp hears nobody any more and when the others' clocks disagree with its own; which one
 * it is comes from whom it hears. "unsure": it can't be told (yet). A lamp that never
 * heard another one is "synced": its own time is the mesh's. */
export type MeshTime = "unsynced" | "syncing" | "synced" | "alone" | "disagree" | "unsure";

/** For a line of details; `MESH_TIME_ADVICE` says what it means. */
export const MESH_TIME_TEXT: Record<MeshTime, string> = {
  unsynced: "time not synced yet",
  syncing: "syncing time",
  synced: "time synced",
  alone: "can't hear the other fixtures",
  disagree: "its clock and the others' don't match",
  unsure: "may be out of step",
};

export const MESH_TIME_ADVICE: Partial<Record<MeshTime, string>> = {
  alone: "It keeps playing, but may drift out of step. Move it closer to another fixture, or check that the others are on.",
  disagree: "It keeps playing, but may be out of step with the others. This usually passes by itself.",
};

/** Members report every 10 s. Heard this recently, a lamp still hears the others... */
const HEARD_MS = 5_000;
/** ...and after this long without a report it doesn't: one was due. */
export const QUIET_MS = 15_000;

function meshTime(sync: number | undefined, hears: boolean | null): MeshTime {
  if (sync === SYNC_DEGRADED) return hears === null ? "unsure" : hears ? "disagree" : "alone";
  return sync === 2 ? "synced" : sync === 1 ? "syncing" : "unsynced";
}

/** The connected fixture's clock. */
export function selfMeshTime(s: MeshStateInfo): MeshTime {
  const heard = Math.min(...meshPeers(s).map((m) => m.seenMsAgo ?? 0)); // nobody: Infinity
  const hears = (s.neighbours?.length ?? 0) > 0 || heard <= HEARD_MS ? true : heard > QUIET_MS ? false : null;
  return meshTime(s.sync, hears);
}

/** Another member's clock, by the neighbours it reported last (every 10 s; only the mesh
 * map asks for them). */
export function memberMeshTime(m: MeshMemberInfo): MeshTime {
  const fresh = m.topologyMsAgo !== undefined && m.topologyMsAgo <= QUIET_MS;
  return meshTime(m.sync, fresh ? (m.neighbours?.length ?? 0) > 0 : null);
}

/** "not heard for 20 s" for another member that missed its report, else null. */
export function quietText(m: MeshMemberInfo): string | null {
  const ms = m.seenMsAgo ?? 0;
  return ms > QUIET_MS ? `not heard for ${Math.round(ms / 1000)} s` : null;
}

/** As the first words of a line. */
export function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** One line for the device card: "Meshed with 2 fixtures · time synced", or null. A bridge
 * in the mesh is named apart ("and the bridge"): it has no lights. */
export function meshSummary(s: MeshStateInfo | null | undefined): string | null {
  const peers = meshPeers(s);
  if (!s || !s.member || peers.length === 0) return null;
  const b = peers.filter((m) => isBridgeFirmware(m.firmware)).length;
  const n = peers.length - b;
  const sync = MESH_TIME_TEXT[selfMeshTime(s)];
  const bridges = b === 0 ? "" : b === 1 ? "the bridge" : `${b} bridges`;
  if (n === 0) return `Meshed with ${bridges} · ${sync}`;
  return `Meshed with ${n} other fixture${n === 1 ? "" : "s"}${bridges ? ` and ${bridges}` : ""} · ${sync}`;
}
