/**
 * Scenes and lamp sets through the agent (docs/design/mesh-messaging.md §4; web
 * net/scenes.ts has the model). A lamp set is a named set of mesh members (a mesh group id
 * on the wire, assigned through the gateway); a scene says which library effect each lamp
 * set (or named members, or everyone else) shows, with its transition. save_scene stores
 * each entry's effect and the scene on every member through the gateway; cue_scene makes
 * every member switch to its own entry from one instant; the gateway keeps the cued scene
 * and hands it to a member that joins later.
 *
 * The records (names, library ids, lamp-set members) live in the effects library beside
 * the effects (EffectLibrary.scenes / lampSets), or in memory when this server has none.
 */

import { assignGroups } from "../../web/src/net/meshAdmin";
import type { MeshResultInfo } from "../../web/src/net/mesh";
import {
  MESH_SCENES_FEATURE,
  ownEntry,
  SCENE_LIMITS,
  SCENE_TRANSITION_DEFAULT_MS,
  sceneEffectId,
  sceneProblem,
  sceneResultError,
  sceneSlug,
  type SceneDef,
  type SceneEntryDef,
  type SceneState,
} from "../../web/src/net/scenes";
import type { EffectLibrary } from "../relay/src/library";
import { commandGateway, meshRelay, type BridgeMesh } from "./bridge/mesh";
import type { Hub } from "./hub";
import { memberOutcome } from "./meshDeploy";
import { ToolError, type DeviceSession } from "./session";

/** A named set of mesh members: mesh group `id` on the wire. */
export interface LampSetRec {
  name: string;
  id: number;
  nodes: number[];
  mesh_id: number;
}

/** One entry as the library keeps it: what it targets by name, the library effect. */
export interface SceneEntryRec {
  lamp_set?: string;
  nodes?: number[];
  library_id?: string;
  effect_name: string;
  /** The id it is stored under on the lamps (sc<fnv8> of its program, or the one given). */
  effect_id: string;
  transition_ms: number;
  brightness?: number;
}

export interface SceneRec {
  id: string;
  name: string;
  description: string;
  mesh_id: number;
  entries: SceneEntryRec[];
  saved_at: number;
}

/** Where the records live: the library, or memory. */
export interface SceneBook {
  scenes(): Promise<SceneRec[]>;
  setScenes(v: SceneRec[]): Promise<void>;
  lampSets(): Promise<LampSetRec[]>;
  setLampSets(v: LampSetRec[]): Promise<void>;
}

export function libraryBook(lib: EffectLibrary): SceneBook {
  return {
    scenes: () => lib.scenes<SceneRec>(),
    setScenes: (v) => lib.setScenes(v),
    lampSets: () => lib.lampSets<LampSetRec>(),
    setLampSets: (v) => lib.setLampSets(v),
  };
}

export function memoryBook(): SceneBook {
  let s: SceneRec[] = [];
  let l: LampSetRec[] = [];
  return {
    scenes: async () => s,
    setScenes: async (v) => void (s = v),
    lampSets: async () => l,
    setLampSets: async (v) => void (l = v),
  };
}

/** The mesh groups each member is in, from the lamp sets of one mesh. */
export function groupsByNode(sets: LampSetRec[], meshId: number): Map<number, number[]> {
  const m = new Map<number, number[]>();
  for (const s of sets) {
    if (s.mesh_id !== meshId) continue;
    for (const n of s.nodes) m.set(n, [...(m.get(n) ?? []), s.id].sort((a, b) => a - b));
  }
  return m;
}

/** The lowest mesh group id no lamp set of the mesh uses. */
export function freeGroupId(sets: LampSetRec[], meshId: number): number {
  const used = new Set(sets.filter((s) => s.mesh_id === meshId).map((s) => s.id));
  for (let i = 1; i <= 255; i++) if (!used.has(i)) return i;
  throw new ToolError("the mesh has 255 lamp sets already");
}

function requireScenes(s: DeviceSession): void {
  if (!s.features().has(MESH_SCENES_FEATURE)) {
    throw new ToolError(`the gateway's firmware (${s.fwVersion}) has no scenes (it needs mesh_scenes); update it (update_firmware)`);
  }
}

function memberList(r: MeshResultInfo, nodes: number[]): Record<string, unknown>[] {
  return nodes.map((n) => {
    const o = memberOutcome(r, n);
    return { node: n, outcome: o.outcome, ...(o.code ? { code: o.code } : {}) };
  });
}

/** Every member the gateway lists (not bridges), less the gateway. */
function memberNodes(state: { node?: number; members?: { node: number; kind?: unknown }[] }): number[] {
  const own = (state.node ?? 0) >>> 0;
  return (state.members ?? []).map((m) => m.node).filter((n) => n && n !== own);
}

// -- lamp sets --------------------------------------------------------------------------

/** set_lamp_set: create or change a lamp set (nodes: [] removes it); every member whose
 * sets changed gets its new group list through the gateway. */
export async function setLampSet(
  hub: Hub,
  mesh: BridgeMesh | null,
  book: SceneBook,
  a: { name: string; nodes: number[]; gateway?: string },
): Promise<Record<string, unknown>> {
  const name = a.name.trim();
  if (!name || name.length > 32) throw new ToolError("a lamp set's name is 1-32 characters");
  const g = await commandGateway(hub, mesh, a.gateway ?? undefined);
  const meshId = (g.state.meshId ?? 0) >>> 0;
  const all = await book.lampSets();
  const before = groupsByNode(all, meshId);
  const old = all.find((s) => s.mesh_id === meshId && s.name.toLowerCase() === name.toLowerCase());
  const nodes = [...new Set(a.nodes)].sort((x, y) => x - y);
  const known = new Set([(g.state.node ?? 0) >>> 0, ...memberNodes(g.state)]);
  const unknown = nodes.filter((n) => !known.has(n));
  if (unknown.length) throw new ToolError(`not members of this mesh (get_mesh lists them): ${unknown.join(", ")}`);
  let next: LampSetRec[];
  let rec: LampSetRec | null = null;
  if (nodes.length === 0) {
    if (!old) throw new ToolError(`no lamp set ${JSON.stringify(name)} (list_scenes lists them)`);
    next = all.filter((s) => s !== old);
  } else {
    rec = { name: old?.name ?? name, id: old?.id ?? freeGroupId(all, meshId), nodes, mesh_id: meshId };
    next = old ? all.map((s) => (s === old ? rec! : s)) : [...all, rec];
  }
  const after = groupsByNode(next, meshId);
  if ([...after.values()].some((v) => v.length > 8)) throw new ToolError("a lamp can be in at most 8 lamp sets");
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
    (n) => (before.get(n) ?? []).join(",") !== (after.get(n) ?? []).join(","),
  );
  const assigned: Record<string, unknown>[] = [];
  for (const n of changed) {
    try {
      await g.session.run(() => assignGroups(g.session.client as never, n, after.get(n) ?? []));
      assigned.push({ node: n, lamp_sets: after.get(n) ?? [], outcome: "ok" });
    } catch (e) {
      assigned.push({ node: n, outcome: "failed", error: (e as Error).message });
    }
  }
  await book.setLampSets(next);
  return {
    gateway: g.name,
    ...(rec ? { lamp_set: rec } : { removed: name }),
    members: assigned,
    ...(assigned.some((x) => x["outcome"] !== "ok")
      ? { note: "some members did not take their lamp sets (out of range?): set the lamp set again once they are back" }
      : {}),
  };
}

// -- scenes -----------------------------------------------------------------------------

export interface SceneEntryInput {
  lamp_set?: string | undefined;
  nodes?: number[] | undefined;
  library_id?: string | undefined;
  source?: string | undefined;
  effect_id?: string | undefined;
  name?: string | undefined;
  transition_ms?: number | undefined;
  brightness?: number | undefined;
}

/** save_scene: store each entry's effect on every member (and the gateway), then the scene. */
export async function saveScene(
  hub: Hub,
  mesh: BridgeMesh | null,
  library: EffectLibrary | null,
  book: SceneBook,
  a: {
    name: string;
    id?: string | undefined;
    description?: string | undefined;
    entries: SceneEntryInput[];
    gateway?: string | undefined;
    transition_ms?: number | undefined;
  },
): Promise<Record<string, unknown>> {
  if (!a.entries.length || a.entries.length > SCENE_LIMITS.entries) {
    throw new ToolError(`a scene has 1-${SCENE_LIMITS.entries} entries`);
  }
  const g = await commandGateway(hub, mesh, a.gateway ?? undefined);
  const s = g.session;
  requireScenes(s);
  const meshId = (g.state.meshId ?? 0) >>> 0;
  const sets = (await book.lampSets()).filter((x) => x.mesh_id === meshId);
  const scenes = await book.scenes();
  const id = a.id ?? scenes.find((x) => x.name.toLowerCase() === a.name.trim().toLowerCase() && x.mesh_id === meshId)?.id ?? sceneSlug(a.name, scenes.map((x) => x.id));

  // Each distinct program once: compiled by the gateway, kept in every store.
  const stored = new Map<string, { effectId: string; members: Record<string, unknown>[] }>();
  const members = memberNodes(g.state);
  const recs: SceneEntryRec[] = [];
  const defs: SceneEntryDef[] = [];
  for (const [i, e] of a.entries.entries()) {
    const at = `entry ${i + 1}`;
    let target: Pick<SceneEntryDef, "lampSet" | "nodes"> = {};
    if (e.lamp_set && e.nodes?.length) throw new ToolError(`${at}: a lamp set or nodes, not both`);
    if (e.lamp_set) {
      const ls = sets.find((x) => x.name.toLowerCase() === e.lamp_set!.trim().toLowerCase());
      if (!ls) throw new ToolError(`${at}: no lamp set ${JSON.stringify(e.lamp_set)} on this mesh (set_lamp_set makes one)`);
      target = { lampSet: ls.id };
    } else if (e.nodes?.length) {
      target = { nodes: [...new Set(e.nodes)] };
    }
    let source = e.source;
    let effectName = e.name ?? "";
    if (e.library_id) {
      if (!library) throw new ToolError(`${at}: library_id needs the effects library; pass source`);
      const entry = await library.get(e.library_id);
      source = entry.source;
      effectName ||= entry.name;
    }
    let effectId = e.effect_id ?? "";
    if (source) {
      const c = await s.compile(source);
      if (!c.ok) {
        throw new ToolError(`${at}: the effect doesn't compile:\n${c.diagnostics.map((x) => `${x.line}:${x.col}: ${x.msg}`).join("\n")}`);
      }
      effectId = e.effect_id ?? sceneEffectId(c.fxb);
      if (!stored.has(effectId)) {
        const r = await s.run(() => s.client.meshStoreEffect(effectId, (effectName || effectId).slice(0, 24), c.fxb));
        stored.set(effectId, { effectId, members: r.mesh ? memberList(r.mesh, members) : members.map((n) => ({ node: n, outcome: "missing" })) });
      }
    } else if (!effectId) {
      throw new ToolError(`${at}: give library_id, source, or effect_id (an effect already stored on every lamp)`);
    }
    const transition = e.transition_ms ?? a.transition_ms ?? SCENE_TRANSITION_DEFAULT_MS;
    defs.push({ ...target, effectId, transitionMs: transition, ...(e.brightness ? { brightness: e.brightness } : {}) });
    recs.push({
      ...(e.lamp_set ? { lamp_set: e.lamp_set.trim() } : {}),
      ...(target.nodes ? { nodes: target.nodes } : {}),
      ...(e.library_id ? { library_id: e.library_id } : {}),
      effect_name: effectName || effectId,
      effect_id: effectId,
      transition_ms: transition,
      ...(e.brightness ? { brightness: e.brightness } : {}),
    });
  }
  const def: SceneDef = { id, name: a.name.trim().slice(0, SCENE_LIMITS.id), entries: defs };
  const why = sceneProblem(def);
  if (why) throw new ToolError(why);
  const r = await meshRelay(hub, mesh, { type: "store_scene", scene: sceneScenePayload(def) }, { ...(a.gateway ? { gateway: a.gateway } : {}), leadMs: 0 });
  const st = await s.run(() => s.client.getScenes());
  const err = sceneResultError(st.result);
  const rec: SceneRec = { id, name: a.name.trim(), description: a.description ?? "", mesh_id: meshId, entries: recs, saved_at: Date.now() };
  await book.setScenes([...scenes.filter((x) => x.id !== id || x.mesh_id !== meshId), rec]);
  const byMember = memberList(r, members);
  // Whom each entry reaches (as the members will pick it).
  const reach = defs.map((_, i) => ({
    entry: i,
    nodes: [(g.state.node ?? 0) >>> 0, ...members].filter((n) => ownEntry(def, n, groupsByNode(sets, meshId).get(n) ?? []) === i),
  }));
  return {
    gateway: g.name,
    scene: rec,
    effects: [...stored.values()].map((x) => ({ effect_id: x.effectId, members: x.members })),
    members: byMember,
    reach,
    ...(err ? { gateway_error: err } : {}),
    ...(byMember.some((m) => m["outcome"] !== "ok")
      ? { note: "members that did not answer get the scene when they rejoin only if it is cued; save it again once they are back" }
      : {}),
  };
}

/** The store_scene payload (proto Scene in JSON names). */
function sceneScenePayload(d: SceneDef): Record<string, unknown> {
  return {
    id: d.id,
    ...(d.name ? { name: d.name } : {}),
    entries: d.entries.map((e) => ({
      ...(e.lampSet ? { lampSet: e.lampSet } : {}),
      ...(e.nodes?.length ? { nodes: e.nodes } : {}),
      effectId: e.effectId,
      ...(e.transitionMs ? { transitionMs: e.transitionMs } : {}),
      ...(e.brightness ? { brightness: e.brightness } : {}),
    })),
  };
}

function stateView(st: SceneState): Record<string, unknown> {
  return {
    current: st.current || null,
    ...(st.current ? { entry: st.entry, effect_id: st.effectId, cued_at: st.cuedUnixMs ? new Date(st.cuedUnixMs).toISOString() : null } : {}),
    ...(st.missing.length ? { missing_effects: st.missing } : {}),
  };
}

/** list_scenes: the gateway's stored scenes (each whole), the library's records and lamp sets. */
export async function listScenes(
  hub: Hub,
  mesh: BridgeMesh | null,
  book: SceneBook,
  a: { gateway?: string },
): Promise<Record<string, unknown>> {
  const g = await commandGateway(hub, mesh, a.gateway ?? undefined);
  const s = g.session;
  requireScenes(s);
  const meshId = (g.state.meshId ?? 0) >>> 0;
  const st = await s.run(() => s.client.getScenes());
  const recs = (await book.scenes()).filter((x) => x.mesh_id === meshId);
  const sets = (await book.lampSets()).filter((x) => x.mesh_id === meshId);
  const scenes: Record<string, unknown>[] = [];
  for (const id of st.ids) {
    const one = await s.run(() => s.client.getScenes(id));
    const rec = recs.find((x) => x.id === id);
    scenes.push({
      id,
      name: rec?.name ?? one.scene?.name ?? id,
      ...(rec?.description ? { description: rec.description } : {}),
      entries: (one.scene?.entries ?? []).map((e, i) => ({
        ...(e.lampSet ? { lamp_set: sets.find((x) => x.id === e.lampSet)?.name ?? `group ${e.lampSet}` } : {}),
        ...(e.nodes?.length ? { nodes: e.nodes } : {}),
        ...(!e.lampSet && !e.nodes?.length ? { everyone_else: true } : {}),
        effect_id: e.effectId,
        ...(rec?.entries[i]?.library_id ? { library_id: rec.entries[i]!.library_id, effect_name: rec.entries[i]!.effect_name } : {}),
        transition_ms: e.transitionMs ?? 0,
        ...(e.brightness ? { brightness: e.brightness } : {}),
      })),
    });
  }
  const notOnLamps = recs.filter((r) => !st.ids.includes(r.id)).map((r) => ({ id: r.id, name: r.name }));
  return {
    gateway: g.name,
    capacity: SCENE_LIMITS.scenes,
    scenes,
    gateway_state: stateView(st),
    lamp_sets: sets.map((x) => ({ name: x.name, group: x.id, nodes: x.nodes })),
    ...(notOnLamps.length ? { in_library_only: notOnLamps, hint: "save_scene them again to put them on the lamps" } : {}),
  };
}

/** cue_scene: every member shows its own entry from one instant (`in_ms` from now). */
export async function cueScene(
  hub: Hub,
  mesh: BridgeMesh | null,
  a: { id: string; in_ms?: number | undefined; transition_ms?: number | undefined; gateway?: string | undefined },
  now: () => number = Date.now,
): Promise<Record<string, unknown>> {
  const g = await commandGateway(hub, mesh, a.gateway ?? undefined);
  const s = g.session;
  requireScenes(s);
  const anchor = now() + (a.in_ms ?? 1500);
  const msg = {
    type: "cue_scene",
    sceneId: a.id,
    anchorUnixMs: String(Math.round(anchor)),
    ...(a.transition_ms !== undefined ? { transitionMs: a.transition_ms } : {}),
  };
  const r = await meshRelay(hub, mesh, msg, { ...(a.gateway ? { gateway: a.gateway } : {}), leadMs: 0 });
  const st = await s.run(() => s.client.getScenes());
  if (st.current !== a.id) {
    const why = st.ids.includes(a.id) ? sceneResultError(st.result) ?? "the gateway did not take the cue" : sceneResultError("SCENE_NOT_FOUND");
    throw new ToolError(`the gateway ${g.name}: ${why}`);
  }
  const members = memberList(r, memberNodes(g.state));
  return {
    gateway: g.name,
    scene: a.id,
    at: new Date(anchor).toISOString(),
    gateway_state: stateView(st),
    members,
    ...(members.some((m) => m["outcome"] === "refused" || m["outcome"] === "failed")
      ? { note: "a member that refused lacks the scene or its effect: save_scene again, then cue it" }
      : {}),
  };
}
