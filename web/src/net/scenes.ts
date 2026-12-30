/**
 * Scenes (docs/design/mesh-messaging.md §4): which stored effect each lamp set of a mesh
 * shows, cued on every member from one instant. The model, its limits (the firmware's,
 * //firmware/schedule scenes.rs), the rule that picks a member's own entry, and the
 * wire helpers the app and the agent share (agent_reuse_srcs).
 *
 * Every member keeps the mesh's scenes (store_scene, relayed) and the effects they name
 * (submit_effect{store}, relayed); cue_scene makes each show its own entry. A scene must
 * fit one mesh_send: short ids (an entry's effect is stored as `sc<fnv8>`) keep it there.
 */

import { create, toBinary } from "@bufbuild/protobuf";

import { SceneSchema } from "../gen/ledmapper_pb";
import { fnv1a } from "./meshMember";
import type { SceneMessage, SceneResultName, SceneStateMessage } from "./proto";

/** The firmware feature a member that keeps scenes reports. */
export const MESH_SCENES_FEATURE = "mesh_scenes";

/** The firmware's limits (scenes.rs). */
export const SCENE_LIMITS = {
  scenes: 8,
  entries: 6,
  /** Bytes of a scene id, a scene name and an entry's effect id. */
  id: 24,
  nodes: 8,
  transitionMs: 600_000,
  /** The encoded Scene (a store_scene of it fits a 200-byte mesh_send). */
  bytes: 190,
} as const;

/** One entry: what it targets (a lamp set, named members, or every member) and what they show. */
export interface SceneEntryDef {
  /** A mesh group id (1..255): the members in that lamp set. */
  lampSet?: number;
  /** Mesh node ids (when no lamp set). Neither: every member. */
  nodes?: number[];
  /** The stored effect it shows (on every member's store). */
  effectId: string;
  /** The crossfade to it, ms (0 = a cut). */
  transitionMs?: number;
  /** Output brightness 0..1 (0/absent = leave it). */
  brightness?: number;
}

export interface SceneDef {
  id: string;
  name: string;
  entries: SceneEntryDef[];
}

const enc = new TextEncoder();
const bytes = (s: string) => enc.encode(s).length;

/** The wire form (proto Scene, JSON names). */
export function sceneMessage(s: SceneDef): SceneMessage {
  return {
    id: s.id,
    ...(s.name ? { name: s.name } : {}),
    entries: s.entries.map((e) => ({
      ...(e.lampSet ? { lampSet: e.lampSet } : {}),
      ...(!e.lampSet && e.nodes?.length ? { nodes: [...e.nodes] } : {}),
      effectId: e.effectId,
      ...(e.transitionMs ? { transitionMs: e.transitionMs } : {}),
      ...(e.brightness ? { brightness: e.brightness } : {}),
    })),
  };
}

/** The encoded size of the scene (what the firmware's 190-byte limit counts). */
export function sceneBytes(s: SceneDef): number {
  const m = sceneMessage(s);
  return toBinary(
    SceneSchema,
    create(SceneSchema, {
      id: m.id,
      name: m.name ?? "",
      entries: m.entries.map((e) => ({
        lampSet: e.lampSet ?? 0,
        nodes: e.nodes ?? [],
        effectId: e.effectId,
        transitionMs: e.transitionMs ?? 0,
        brightness: e.brightness ?? 0,
      })),
    }),
  ).length;
}

/** Why the firmware would refuse the scene, or null. */
export function sceneProblem(s: SceneDef): string | null {
  if (!s.id || bytes(s.id) > SCENE_LIMITS.id) return `a scene id is 1-${SCENE_LIMITS.id} bytes`;
  if (bytes(s.name) > SCENE_LIMITS.id) return `a scene name is at most ${SCENE_LIMITS.id} bytes`;
  if (s.entries.length === 0) return "a scene needs at least one entry";
  if (s.entries.length > SCENE_LIMITS.entries) return `a scene has at most ${SCENE_LIMITS.entries} entries`;
  for (const [i, e] of s.entries.entries()) {
    const at = `entry ${i + 1}`;
    if (!e.effectId || bytes(e.effectId) > SCENE_LIMITS.id) return `${at}: the effect id is 1-${SCENE_LIMITS.id} bytes`;
    if (e.lampSet !== undefined && e.lampSet !== 0 && !(Number.isInteger(e.lampSet) && e.lampSet >= 1 && e.lampSet <= 255)) {
      return `${at}: a lamp set is 1..255`;
    }
    if (e.lampSet && e.nodes?.length) return `${at}: a lamp set or members, not both`;
    if ((e.nodes?.length ?? 0) > SCENE_LIMITS.nodes) return `${at}: at most ${SCENE_LIMITS.nodes} members`;
    if (e.nodes?.some((n) => !Number.isInteger(n) || n < 1 || n > 0xfffe)) return `${at}: a member is a mesh node 1..0xfffe`;
    const t = e.transitionMs ?? 0;
    if (!Number.isInteger(t) || t < 0 || t > SCENE_LIMITS.transitionMs) return `${at}: the transition is 0..600000 ms`;
    const b = e.brightness ?? 0;
    if (!(b >= 0 && b <= 1)) return `${at}: brightness is 0..1`;
  }
  const n = sceneBytes(s);
  if (n > SCENE_LIMITS.bytes) return `the scene is ${n} bytes encoded; at most ${SCENE_LIMITS.bytes} fit one mesh message (fewer entries or members, shorter names)`;
  return null;
}

/** The firmware's rule: a member's entry is the first that names it (its node, a lamp set
 * it is in, or every member). -1: none (it keeps what it shows). */
export function ownEntry(s: { entries: SceneEntryDef[] }, node: number, groups: readonly number[]): number {
  return s.entries.findIndex((e) => {
    if (e.lampSet) return groups.includes(e.lampSet);
    if (!e.nodes?.length) return true;
    return node !== 0 && e.nodes.includes(node);
  });
}

/** The store id a scene entry's effect gets from its compiled program: short, so a scene
 * fits one mesh message; the same program gets the same id on every member. */
export function sceneEffectId(fxb: Uint8Array): string {
  return `sc${fnv1a(fxb).toString(16).padStart(8, "0")}`;
}

/** A scene id from a name ("Rock show" -> "rock-show"), unique against `taken`. */
export function sceneSlug(name: string, taken: Iterable<string> = []): string {
  const used = new Set(taken);
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, SCENE_LIMITS.id - 3) || "scene";
  if (!used.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const c = `${base}-${i}`;
    if (!used.has(c)) return c;
  }
  return `${base.slice(0, 12)}-${Date.now().toString(36)}`.slice(0, SCENE_LIMITS.id);
}

/** A member's scene state, flattened. */
export interface SceneState {
  ids: string[];
  current: string;
  entry: number;
  effectId: string;
  cuedUnixMs: number;
  missing: string[];
  result: SceneResultName;
  scene: SceneDef | null;
}

export function flatSceneState(m: SceneStateMessage): SceneState {
  const sc = m.scene;
  return {
    ids: m.ids ?? [],
    current: m.current ?? "",
    entry: m.current ? (m.entry ?? 0) : -1,
    effectId: m.effectId ?? "",
    cuedUnixMs: Number(m.cuedUnixMs ?? 0),
    missing: m.missing ?? [],
    result: m.result ?? "SCENE_OK",
    scene: sc?.id
      ? {
          id: sc.id,
          name: sc.name ?? "",
          entries: (sc.entries ?? []).map((e) => ({
            ...(e.lampSet ? { lampSet: e.lampSet } : {}),
            ...(e.nodes?.length ? { nodes: [...e.nodes] } : {}),
            effectId: e.effectId,
            ...(e.transitionMs ? { transitionMs: e.transitionMs } : {}),
            ...(e.brightness ? { brightness: e.brightness } : {}),
          })),
        }
      : null,
  };
}

/** What a SceneResult means, for a person; null for OK. */
export function sceneResultError(r: SceneResultName): string | null {
  switch (r) {
    case "SCENE_OK":
      return null;
    case "SCENE_FULL":
      return `the lamp keeps ${SCENE_LIMITS.scenes} scenes; delete one first`;
    case "SCENE_BAD":
      return "the lamp refused the scene (a field past its limit)";
    case "SCENE_NOT_FOUND":
      return "the lamp has no scene with that id (save it first)";
    case "SCENE_NO_EFFECT":
      return "the lamp's entry names an effect its store lacks (save the scene again to send it)";
    case "SCENE_NO_STORE":
      return "the lamp has no filesystem for scenes";
    case "SCENE_BUSY":
      return "the lamp is fading its power; cue again in a moment";
  }
}

/** An entry's crossfade when none is given (the app's and the agent's default). */
export const SCENE_TRANSITION_DEFAULT_MS = 1500;
