/**
 * Effect sharing over the mesh (docs/design/mesh-m6.md, mesh M6).
 *
 * An effect program of any size (up to the player's effect limit) goes to the connected
 * fixture inside one `mesh_send{inner: submit_effect}`. The fixture checks it as a load
 * would and answers like one (`result_ready{effectId}` or the error), shares it with every
 * member as a content-addressed blob, and once they all hold it, every fixture (the
 * connected one too) loads it on the same show-clock frame. Members that join or reboot
 * later get the current effect and its uniform values from the fixture the app is
 * connected to (catch-up). The aggregated per-member result is pushed as `mesh.result`
 * (op id = `opId`) to `client.onMeshResult` subscribers when `wantReply`.
 *
 * Too big for one transport window (BLE, or > 4 KiB on wss), the whole `mesh_send` goes
 * as `upload_chunk` windows of kind EFFECT, which the firmware reassembles and hands to the
 * mesh gateway.
 */

import type { ClientMessage } from "@ledmapper/protocol";

export interface MeshShareOptions {
  /** Make it the running effect (default true). */
  activate?: boolean;
  /** FX deck 0 = A (default), 1 = B. */
  deck?: number;
  /** Mesh node ids (at most 8); empty = every member. */
  nodes?: number[];
  /** A group (1..255) instead of nodes. */
  group?: number;
  /** The connected fixture loaded it already (the members only switch). */
  skipGateway?: boolean;
  /** How far ahead of "every member has it" the switch goes (0 = the firmware's 250 ms). */
  leadMs?: number;
  /** Collect per-member answers into a pushed `mesh.result` (default true). */
  wantReply?: boolean;
  /** How long members may take to fetch it before the switch (0 = 12 s). */
  timeoutMs?: number;
  /** The app's op id for the pushed result (0: the fixture picks one). */
  opId?: number;
  /** A cue (gateway feature "mesh_cue", {@link deviceHasMeshCue}): every target fetches it
   * and answers (the pushed result: OK = holds it); nothing loads anywhere until a share of
   * the same effect to the same targets with {@link applyAtMs}. Older gateways ignore it. */
  hold?: boolean;
  /** Switch at this time on the show clock (ms on the time base, as a scheduled change's
   * applyAtMs) instead of `leadMs` after every target holds it ("mesh_cue"). A cued effect
   * switches without fetching again; members that load it after the time answer OK with
   * code {@link MESH_MEMBER_LATE}. Older gateways ignore it. */
  applyAtMs?: number;
}

/** A member's answer to an effect share it loaded after the share's time (status OK). */
export const MESH_MEMBER_LATE = 0xb011;

/** Whether a gateway takes cues and timed switches ({@link MeshShareOptions.hold},
 * {@link MeshShareOptions.applyAtMs}). */
export function deviceHasMeshCue(w: { features?: string[] } | null | undefined): boolean {
  return (w?.features ?? []).includes("mesh_cue");
}

/** The `mesh_send` that shares the encoded `submit_effect` frame `inner`. */
export function meshShareMessage(inner: Uint8Array, o: MeshShareOptions = {}): ClientMessage {
  const targets: Record<string, unknown> = {};
  if (o.nodes && o.nodes.length > 0) targets.nodes = o.nodes;
  if (o.group) targets.group = o.group;
  if (o.skipGateway) targets.skipGateway = true;
  return {
    type: "mesh_send",
    opId: o.opId ?? 0,
    targets,
    inner,
    wantReply: o.wantReply ?? true,
    ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
    ...(o.leadMs ? { leadMs: o.leadMs } : {}),
    ...(o.hold ? { hold: true } : {}),
    ...(o.applyAtMs !== undefined ? { applyAtMs: Math.max(0, Math.round(o.applyAtMs)) >>> 0 } : {}),
  } as unknown as ClientMessage;
}

/** The `submit_effect` a share carries. */
export function meshEffectMessage(effectId: string, fxb: Uint8Array, o: MeshShareOptions = {}): ClientMessage {
  return {
    type: "submit_effect",
    effectId,
    fxb,
    activate: o.activate ?? true,
    deck: o.deck ?? 0,
  } as unknown as ClientMessage;
}

/** What {@link meshLargeShare} needs of a client (LedmapperClient has it). */
export interface MeshShareClient {
  meshShareEffect(effectId: string, fxb: Uint8Array, opts?: MeshShareOptions): Promise<unknown>;
  /** The nodes live control is limited to (empty: every member). */
  readonly meshTargetNodes?: readonly number[];
}

/** For a message the app already sent to the connected fixture (it loaded it there): share
 * it with the other members only (`skipGateway`; they switch together, the connected one
 * switched on arrival). The app-UI's large-effect hook (`setMeshLargeSender`) calls this;
 * `client.submitEffect` with whole-mesh control on takes the frame-aligned path itself. */
export function meshLargeShare(client: object, msg: ClientMessage): Promise<unknown> | null {
  const m = msg as unknown as { type: string; effectId?: string; fxb?: Uint8Array; activate?: boolean; deck?: number };
  if (m.type !== "submit_effect" || !m.fxb) return null;
  const c = client as MeshShareClient;
  const nodes = c.meshTargetNodes ?? [];
  return c.meshShareEffect(m.effectId ?? "", m.fxb, {
    activate: m.activate ?? true, deck: m.deck ?? 0, skipGateway: true, ...(nodes.length > 0 ? { nodes: [...nodes] } : {}),
  });
}

// -- LED group modules over the mesh (docs/design/led-groups.md §5.2) ---------------------

/** A member's answer to a module send: its stored groups are not the ones the module was
 * built for (the host's copy of its groups is out of date). Its group slots stay at their
 * defaults (empty groups); the deploy goes on. */
export const MESH_MEMBER_STALE_MODULE = 0xb020;
/** A member could not parse the module. */
export const MESH_MEMBER_BAD_MODULE = 0xb021;
/** The module is over the member's FX_MAX_BYTES. */
export const MESH_MEMBER_MODULE_TOO_LARGE = 0xb022;

/** A member's answer to a store share ("mesh_store"): its effect store is full, it is low
 * on flash (room is kept for a map), or it has no effect store. */
export const MESH_MEMBER_STORE_FULL = 0xb030;
export const MESH_MEMBER_STORE_NO_SPACE = 0xb031;
export const MESH_MEMBER_NO_STORE = 0xb032;

/** Every range of member codes, by what answered it (firmware effect_store.rs
 * MESH_MEMBER_CODE_RANGES). A code names one refusal whatever share it answered, so the
 * ranges never overlap. */
export const MESH_MEMBER_CODE_RANGES: ReadonlyArray<readonly [string, number, number]> = [
  ["scene", 0xb010, MESH_MEMBER_LATE],
  ["module", MESH_MEMBER_STALE_MODULE, MESH_MEMBER_MODULE_TOO_LARGE],
  ["store", MESH_MEMBER_STORE_FULL, MESH_MEMBER_NO_STORE],
];

/** The `submit_module` a module send carries (feature "fx_link"). */
export function meshModuleMessage(fxm: Uint8Array): ClientMessage {
  return { type: "submit_module", fxm } as unknown as ClientMessage;
}

/** The `submit_driver` a driver share carries (docs/design/mesh-messaging.md §5). */
export function meshDriverMessage(fxb: Uint8Array, d: { name?: string; pollIntervalMs?: number; feedImu?: boolean } = {}): ClientMessage {
  return {
    type: "submit_driver",
    fxb,
    ...(d.pollIntervalMs ? { pollIntervalMs: d.pollIntervalMs } : {}),
    ...(d.feedImu ? { feedImu: true } : {}),
    ...(d.name ? { name: d.name } : {}),
  } as unknown as ClientMessage;
}

/** Options of a module send ({@link LedMapperClient.meshShareModule}). */
export interface MeshModuleOptions {
  /** The member nodes that take this module (at most 8; byte-identical modules go together). */
  nodes: number[];
  /** The gateway got its own module directly: the members only (default true). */
  skipGateway?: boolean;
  /** The op id the pushed result carries (0: the client picks one). */
  opId?: number;
  /** How long members may take to answer (0 = the firmware's default). */
  timeoutMs?: number;
}
