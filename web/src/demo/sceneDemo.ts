/**
 * Demo seam for scenes (`?demo=device,scenes`): on top of `loops-group` (a mesh gateway
 * with whole-mesh control on, demo/loopDemo.ts) the connected lamp keeps scenes
 * ("mesh_scenes"), its mesh has four lamps in two lamp sets, and this phone holds three
 * scenes (two saved to the lamps, one not), so the library's Scenes list, the scene editor
 * and Show Mode's Scenes list render populated for the PR screenshots. Every name is
 * fictional.
 *
 * A genuine seam into the real client and stores; no production path calls it.
 */

import { appState } from "../ui/app/state";
import { effectStore } from "../store/effectStore";
import { sceneStore, newSceneEntry, type SceneRecord } from "../store/sceneStore";
import { flatSceneState } from "../net/scenes";

const MESH_ID = 0x5e1f00d1;
const SELF = 0x3a41;
const LAMPS: [number, string][] = [
  [SELF, "Living Room"],
  [0x7c02, "Lamp A"],
  [0x91e4, "Rock"],
  [0x52b8, "Lamp B"],
];

/** The library's built-in effects, once seeded (bounded: a few seconds at most). */
async function libraryIds(): Promise<string[]> {
  for (let i = 0; i < 40; i++) {
    const l = await effectStore.list({ sort: "name" });
    if (l.length >= 3) return l.map((e) => e.id);
    await new Promise((r) => setTimeout(r, 100));
  }
  return (await effectStore.list({ sort: "name" })).map((e) => e.id);
}

export function setupSceneDemo(): void {
  const client = appState.client;
  if (!client) return;
  const base = client.welcome;
  const welcome = { ...base, features: [...new Set([...(base?.features ?? []), "mesh", "mesh_gw", "mesh_scenes"])] };
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });
  const c = client as unknown as Record<string, unknown>;
  c["meshState_"] = { on: true, member: true, node: SELF, meshId: MESH_ID, members: LAMPS.map(([node]) => ({ node })) };
  c["meshAll_"] = true;

  let current = "rock-show";
  const ids = ["rock-show", "calm-evening"];
  const state = () =>
    flatSceneState({ type: "scene_state", ids, current, entry: current ? 0 : -1, effectId: current ? "sc1f2e3d4c" : "", result: "SCENE_OK" });
  c["getScenes"] = async () => state();
  c["storeScene"] = async (def: { id: string }) => {
    if (!ids.includes(def.id)) ids.push(def.id);
    return state();
  };
  c["deleteScene"] = async () => state();
  c["cueScene"] = async (id: string) => {
    current = id;
    return state();
  };
  const send = c["meshSend"] as ((inner: { type?: string; sceneId?: string }) => Promise<unknown>) | undefined;
  c["meshSend"] = async (inner: { type?: string; sceneId?: string }) => {
    if (inner.type === "cue_scene" && inner.sceneId) {
      await new Promise((r) => setTimeout(r, 900));
      current = inner.sceneId;
    }
    await send?.(inner);
    return { opId: 1, complete: true, members: LAMPS.filter(([n]) => n !== SELF).map(([node]) => ({ node, status: "MESH_MEMBER_OK" })) };
  };
  c["getMesh"] = async () => c["meshState_"];
  // No key to unlock with here: the mesh takes a cue as it is (showMode.ts).
  c["meshAdmin"] = undefined;

  void (async () => {
    const lib = await libraryIds();
    const fx = (i: number): string => lib[i % Math.max(1, lib.length)] ?? "";
    const at = new Date(Date.now() - 3600_000).toISOString();
    const saved = (s: SceneRecord): SceneRecord => ({
      ...s,
      saved: { at: new Date(Date.now() - 1800_000).toISOString(), effectIds: Object.fromEntries(s.entries.map((e, i) => [e.effect, i === 0 ? "sc1f2e3d4c" : `sc0000000${i}`])) },
    });
    await sceneStore.putBook({
      meshId: MESH_ID,
      sets: [
        { id: 1, name: "Stage", nodes: [SELF, 0x7c02] },
        { id: 2, name: "Bar", nodes: [0x91e4] },
      ],
      names: Object.fromEntries(LAMPS.map(([n, name]) => [String(n), name])),
      applied: { [String(SELF)]: [1], [String(0x7c02)]: [1], [String(0x91e4)]: [2] },
    });
    const rock: SceneRecord = {
      id: "rock-show",
      name: "Rock show",
      meshId: MESH_ID,
      entries: [
        { ...newSceneEntry({ kind: "set", set: 1 }, fx(0)), transitionMs: 2000 },
        { ...newSceneEntry({ kind: "set", set: 2 }, fx(1)), brightness: 0.8 },
        newSceneEntry({ kind: "rest" }, fx(2)),
      ],
      createdAt: at,
      updatedAt: at,
    };
    const calm: SceneRecord = {
      id: "calm-evening",
      name: "Calm evening",
      meshId: MESH_ID,
      entries: [{ ...newSceneEntry({ kind: "rest" }, fx(3)), transitionMs: 8000 }],
      createdAt: at,
      updatedAt: at,
    };
    const interval: SceneRecord = {
      id: "intermission",
      name: "Intermission",
      meshId: MESH_ID,
      entries: [
        newSceneEntry({ kind: "nodes", nodes: [0x52b8] }, fx(4)),
        { ...newSceneEntry({ kind: "rest" }, fx(5)), brightness: 0.3 },
      ],
      createdAt: at,
      updatedAt: at,
    };
    await sceneStore.put(saved(rock), { keepStamp: true });
    await sceneStore.put(saved(calm), { keepStamp: true });
    await sceneStore.put(interval, { keepStamp: true });
  })();
}
