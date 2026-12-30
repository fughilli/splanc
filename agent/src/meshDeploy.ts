/**
 * The agent's deploys and crossfades on meshes (docs/design/synced-show.md, "Deploys";
 * docs/design/mesh-m6.md, "Cue, then switch at a given time").
 *
 * A mesh is reached through ONE of its fixtures, the gateway (mesh.md §8; the multi-user
 * design's "one session to one gateway per mesh"): the agent holds a session to the
 * gateway only, and every change for the other members goes as `mesh_send` through it.
 * {@link groupByMesh} sorts a deploy's targets into meshes (one gateway each) and the
 * lamps that aren't in one (standalone, reached directly as before). It opens a session to
 * a target only to learn which mesh it is in; the targets a gateway lists as its members
 * are never opened.
 *
 * Which target is which member: a member's mesh node id is the low 16 bits of its MAC
 * (splanc_mesh::wifi_p2p::node_id_from_mac), and a player's id is its MAC.
 */

import { BRIDGE_FIRMWARE, deviceHasMesh, type MeshMemberResultInfo, type MeshResultInfo, type MeshStateInfo } from "../../web/src/net/mesh";
import { isMemberOf, unlockFixture } from "../../web/src/net/meshAdmin";
import { deviceHasMeshCue, MESH_MEMBER_LATE } from "../../web/src/net/meshEffect";
import { commandGateway, type BridgeMesh } from "./bridge/mesh";
import type { Hub } from "./hub";
import { ToolError, type DeviceSession } from "./session";

/** Members one mesh_send can name (splanc_mesh::ports::Targets::MAX_NODES). */
export const MESH_MAX_NODES = 8;

/** A player's mesh node id from its id (its MAC, "AA:BB:CC:DD:EE:FF"), as the firmware
 * derives it: the MAC's low 16 bits, never 0 or broadcast. Undefined: not a MAC. */
export function nodeOfMac(id: string): number | undefined {
  const hex = id.replace(/[:-]/g, "");
  if (!/^[0-9a-fA-F]{12}$/.test(hex)) return undefined;
  const v = parseInt(hex.slice(8), 16);
  return v === 0xffff ? 0xfffe : v === 0 ? 1 : v;
}

/** A firmware build's word in a member's mesh status (MeshMember.firmware): FNV-1a of its
 * version string, as main.cpp's lm_mesh_status_fill computes it. */
export function firmwareWord(version: string): number {
  let h = 2166136261;
  for (const b of new TextEncoder().encode(version)) h = Math.imul(h ^ b, 16777619) >>> 0;
  return h >>> 0;
}

/** Features every targeted member can be relied on to have: the gateway's, when each of
 * them reports the gateway's own firmware build; none otherwise (a member that hasn't
 * reported yet, or another build). What a relayed message may use beyond the relay itself
 * (a crossfade glide, start values for one effect). */
export function memberFeatures(gatewayVersion: string, gatewayFeatures: Iterable<string>, state: MeshStateInfo, nodes: number[]): Set<string> {
  const word = firmwareWord(gatewayVersion);
  const byNode = new Map((state.members ?? []).map((m) => [m.node, (m.firmware ?? 0) >>> 0]));
  return nodes.every((n) => byNode.get(n) === word) ? new Set(gatewayFeatures) : new Set();
}

/** A mesh a deploy reaches through one gateway. */
export interface MeshGroup {
  meshId: number;
  gateway: { id: string; name: string; session: DeviceSession };
  /** The targets in this mesh, the gateway included (first). */
  members: { id: string; name: string; node: number }[];
  /** The mesh_send targets: every member (empty), or the non-gateway targets' nodes. */
  targets: { nodes?: number[] };
  /** The gateway takes cues and timed switches ("mesh_cue"). */
  cue: boolean;
  /** Every targeted member runs the gateway's firmware build, and it has these features
   * ({@link memberFeatures}): "xf_ramp" (a fade as one glide), "fx_values_for" (start values
   * with a timed switch). */
  glide: boolean;
  valuesFor: boolean;
  state: MeshStateInfo;
}

export interface MeshPlan {
  groups: MeshGroup[];
  /** Player ids reached directly (not in a mesh, alone in theirs, or a mesh the agent
   * can't command). */
  standalone: string[];
  /** Why a meshed target is reached directly, one line each. */
  notes: string[];
}

/** The gateway session commands its mesh: on a mesh with an admin key the connection is
 * unlocked with a grant this bridge signs as a delegate; get_mesh opened a dev mesh's. */
export async function openGateway(s: DeviceSession, state: MeshStateInfo, mesh: BridgeMesh | null): Promise<void> {
  if (!state.adminKey || state.gateway) return;
  const meshId = (state.meshId ?? 0) >>> 0;
  const k = mesh ? await mesh.delegateFor(meshId) : null;
  if (!k) throw new Error("the mesh has an admin key and this bridge has no delegation for it (the app gives one)");
  await s.run(() => unlockFixture(s.client, k.signer, meshId, state, { delegation: k.delegation }));
}

/**
 * Sort the targets `ids` into meshes and standalone lamps. A target is opened (in the
 * order given, connected ones first) only while nothing has placed it yet: one that is a
 * mesh member becomes that mesh's gateway, and the other targets it lists as members are
 * placed without a session. A mesh with only one target, one whose gateway can't be
 * commanded (no delegation), or one with more than {@link MESH_MAX_NODES} targets that
 * isn't the whole mesh is reached directly, and says why.
 */
export async function groupByMesh(hub: Hub, mesh: BridgeMesh | null, ids: string[]): Promise<MeshPlan> {
  const players = await hub.select(ids);
  const order = [...players].sort((a, b) => Number(hub.isConnected(b.id)) - Number(hub.isConnected(a.id)));
  const placed = new Set<string>();
  const plan: MeshPlan = { groups: [], standalone: [], notes: [] };
  for (const p of order) {
    if (placed.has(p.id)) continue;
    placed.add(p.id);
    let s: DeviceSession;
    let state: MeshStateInfo;
    try {
      s = await hub.session(p);
      if (!deviceHasMesh(s.client.welcome as unknown as { features?: string[] })) {
        plan.standalone.push(p.id);
        continue;
      }
      state = await s.run(() => s.client.getMesh());
    } catch {
      // Its deploy reports what is wrong with it.
      plan.standalone.push(p.id);
      continue;
    }
    if (!isMemberOf(state)) {
      plan.standalone.push(p.id);
      continue;
    }
    const meshNodes = new Set((state.members ?? []).filter((m) => (m.firmware ?? 0) >>> 0 !== BRIDGE_FIRMWARE).map((m) => m.node));
    const mine = order.filter((q) => !placed.has(q.id) && meshNodes.has(nodeOfMac(q.id) ?? -1));
    if (mine.length === 0) {
      plan.standalone.push(p.id);
      continue;
    }
    try {
      await openGateway(s, state, mesh);
    } catch (e) {
      plan.notes.push(`${p.name}'s mesh is reached lamp by lamp: ${(e as Error).message}`);
      plan.standalone.push(p.id);
      continue;
    }
    const nodes = mine.map((q) => nodeOfMac(q.id)!);
    const whole = nodes.length === meshNodes.size;
    if (!whole && nodes.length > MESH_MAX_NODES) {
      plan.notes.push(
        `${p.name}'s mesh is reached lamp by lamp: ${nodes.length} of its members are targeted, and one mesh_send ` +
          `names at most ${MESH_MAX_NODES} (or the whole mesh)`,
      );
      plan.standalone.push(p.id);
      continue;
    }
    for (const q of mine) placed.add(q.id);
    const mf = memberFeatures(s.fwVersion, s.features(), state, nodes);
    plan.groups.push({
      meshId: (state.meshId ?? 0) >>> 0,
      gateway: { id: p.id, name: p.name, session: s },
      members: [{ id: p.id, name: p.name, node: state.node ?? nodeOfMac(p.id) ?? 0 }, ...mine.map((q) => ({ id: q.id, name: q.name, node: nodeOfMac(q.id)! }))],
      targets: whole ? {} : { nodes },
      cue: deviceHasMeshCue(s.client.welcome as unknown as { features?: string[] }),
      glide: mf.has("xf_ramp") && s.canGlide(),
      valuesFor: mf.has("fx_values_for") && s.canValuesFor(),
      state,
    });
  }
  return plan;
}

/** One member's answer to a mesh operation, for a result. */
export type MemberOutcome = "ok" | "late" | "failed" | "refused" | "missing";

/** The answer `node` gave in `r` (missing: none, or not listed). */
export function memberOutcome(r: MeshResultInfo | undefined, node: number): { outcome: MemberOutcome; code?: number; latencyMs?: number } {
  const m: MeshMemberResultInfo | undefined = r?.members?.find((x) => x.node === node);
  if (!m) return { outcome: "missing" };
  const st = String(m.status ?? "MESH_MEMBER_OK");
  const code = m.code ?? 0;
  const base = { ...(code ? { code } : {}), ...(m.latencyMs !== undefined ? { latencyMs: m.latencyMs } : {}) };
  if (st === "MESH_MEMBER_OK" || st === "0") return { outcome: code === MESH_MEMBER_LATE ? "late" : "ok", ...base };
  if (st === "MESH_MEMBER_REFUSED" || st === "2") return { outcome: "refused", ...base };
  if (st === "MESH_MEMBER_FAILED" || st === "3") return { outcome: "failed", ...base };
  return { outcome: "missing", ...base };
}

// -- by mesh node (members the agent has no session to; docs/design/mesh-messaging.md §5) --

/** Targets named by mesh node id (get_mesh), through one gateway: the gateway's own node
 * (if named) and the other members. */
function splitNodes(nodes: number[], own: number): { own: boolean; members: number[] } {
  const uniq = [...new Set(nodes)];
  const members = uniq.filter((n) => n !== own);
  if (members.length > MESH_MAX_NODES) throw new ToolError(`at most ${MESH_MAX_NODES} mesh members at once (got ${members.length})`);
  return { own: uniq.includes(own), members };
}

function outcomes(r: MeshResultInfo, nodes: number[]): Record<string, unknown>[] {
  return nodes.map((n) => {
    const o = memberOutcome(r, n);
    return { node: n, outcome: o.outcome, ...(o.code ? { code: o.code } : {}), ...(o.latencyMs ? { latency_ms: o.latencyMs } : {}) };
  });
}

/** deploy_driver{nodes}: compiled once by the gateway, loaded on the gateway itself (if
 * named) directly and on the members through it (feature "mesh_topics"). */
export async function deployDriverToNodes(
  hub: Hub,
  mesh: BridgeMesh | null,
  a: { source: string; intervalMs: number; feedImu: boolean; name?: string; nodes: number[]; gateway?: string },
): Promise<Record<string, unknown>> {
  const g = await commandGateway(hub, mesh, a.gateway);
  const own = (g.state.node ?? 0) >>> 0;
  const t = splitNodes(a.nodes, own);
  const out: Record<string, unknown> = { gateway: g.name, gateway_node: own };
  if (t.own) out["gateway_driver"] = await g.session.deployDriver(a.source, a.intervalMs, a.feedImu, a.name);
  if (t.members.length) {
    const r = await g.session.meshDeployDriver(a.source, { intervalMs: a.intervalMs, feedImu: a.feedImu, ...(a.name ? { name: a.name } : {}) }, t.members);
    out["driver_hash"] = (r.hash >>> 0).toString(16).padStart(8, "0");
    out["fxb_bytes"] = r.fxbBytes;
    out["members"] = outcomes(r.result, t.members);
  }
  return out;
}

/** deploy_effect{nodes}: compiled by the gateway and shared to the named members (and the
 * gateway, if named), all switching together; members load it on deck A. */
export async function deployEffectToNodes(
  hub: Hub,
  mesh: BridgeMesh | null,
  a: { effectId: string; source: string; activate: boolean; nodes: number[]; gateway?: string },
): Promise<Record<string, unknown>> {
  const g = await commandGateway(hub, mesh, a.gateway);
  const own = (g.state.node ?? 0) >>> 0;
  const t = splitNodes(a.nodes, own);
  const c = await g.session.compile(a.source);
  if (!c.ok) throw new ToolError(`the effect doesn't compile:\n${c.diagnostics.map((x) => `${x.line}:${x.col}: ${x.msg}`).join("\n")}`);
  const base = { gateway: g.name, gateway_node: own, effect_id: a.effectId, bytecode_bytes: c.bytecodeBytes, uniforms: c.uniforms.map((u) => u.name) };
  if (!t.members.length) return { ...base, gateway_result: await g.session.deployEffect(a.effectId, a.source, a.activate, c) };
  const r = await g.session.meshShare(a.effectId, c.fxb, { nodes: t.members, activate: a.activate, skipGateway: !t.own });
  return { ...base, ...(t.own ? { gateway_loaded: true } : {}), members: outcomes(r, t.members) };
}
