/**
 * Saving, cueing and deleting a scene (net/scenes.ts, store/sceneStore.ts) through the
 * connected lamp. On a mesh every write goes to every lamp (mesh_send; store_scene and
 * cue_scene are relayed, an effect goes as a store share) and each lamp's answer is kept
 * (net/groupWrite.ts GroupOutcome), so the Events list can say which lamp refused; a lamp in
 * no mesh is written directly. A cue on a mesh carries one anchor ~1.5 s ahead, so every
 * lamp starts its crossfade on the same frame.
 *
 * Pure of the DOM: the editor, Show Mode and the tests call it with a client (fakes in
 * web/tests/sceneWrite.test.ts).
 */

import type { ClientMessage } from "@ledmapper/protocol";
import { GroupOutcome, sendToGroup, type GroupClient, type MemberOutcome } from "./groupWrite";
import { deviceCanGateway, meshPeers, type MeshResultInfo, type MeshStateInfo } from "./mesh";
import { sceneEffectId, sceneMessage, sceneProblem, sceneResultError, type SceneDef, type SceneState } from "./scenes";
import { assignGroups, type MeshAdminClient } from "./meshAdmin";
import { pendingGroupChanges, sceneDefFor, type LampSetBook, type SceneRecord } from "../store/sceneStore";

/** What the scene writes need from a client (LedMapperClient). */
export interface SceneClient {
  readonly welcome: { features?: string[]; deviceName?: string } | null;
  readonly meshState?: MeshStateInfo | null;
  meshSend?(inner: ClientMessage, opts?: { timeoutMs?: number }): Promise<MeshResultInfo>;
  meshStoreEffect?(effectId: string, name: string, fxb: Uint8Array): Promise<{ reply: unknown; mesh: MeshResultInfo | null }>;
  storeEffect(effectId: string, name: string, fxb: Uint8Array): Promise<unknown>;
  storeScene(def: SceneDef): Promise<SceneState>;
  deleteScene(id: string): Promise<SceneState>;
  cueScene(id: string, opts?: { anchorUnixMs?: number; transitionMs?: number }): Promise<SceneState>;
  getScenes(id?: string): Promise<SceneState>;
}

/** sendToGroup reads only welcome, meshState and meshSend, which a mesh write has. */
const asGroup = (c: SceneClient): GroupClient => c as unknown as GroupClient;

/** How far ahead a mesh cue's anchor is: room for the mesh_send to reach every lamp. */
export const CUE_LEAD_MS = 1500;
/** A mesh write's member deadline (store_scene / cue_scene are one packet each). */
const MESH_TIMEOUT_MS = 4000;
/** The lamp's store-name limit (bytes). */
const STORE_NAME_BYTES = 32;

/** The whole mesh when the lamp has peers and can pass writes on; else this lamp alone. */
export function sceneOnMesh(c: Pick<SceneClient, "welcome" | "meshState" | "meshSend">): boolean {
  return typeof c.meshSend === "function" && deviceCanGateway(c.welcome) && meshPeers(c.meshState ?? null).length > 0;
}

export type CompileFn = (source: string) => Promise<{ ok: boolean; bytecode?: Uint8Array }>;

export interface SceneWriteDeps {
  /** Library effects by id (name + source), for the entries' effects. */
  effect: (id: string) => { name: string; source: string } | undefined;
  compile: CompileFn;
  /** Unlock the connection as the mesh's gateway (net/meshAdmin.ts ensureUnlocked); false:
   * this phone can't command the mesh. Absent: already unlocked. */
  unlock?: () => Promise<boolean>;
  /** Progress, for the editor's status line. */
  onStatus?: (text: string) => void;
}

export interface SceneWriteResult {
  /** The scene as the lamps got it. */
  def: SceneDef;
  /** Library effect id -> the stored id it got. */
  effectIds: Record<string, string>;
  /** Each lamp's answers (a mesh write), else null. */
  outcome: GroupOutcome | null;
  /** The connected lamp's state after the write (a direct write). */
  state: SceneState | null;
}

function clampStoreName(s: string): string {
  let out = s.trim();
  while (new TextEncoder().encode(out).length > STORE_NAME_BYTES) out = [...out].slice(0, -1).join("");
  return out;
}

async function meshReady(c: SceneClient, deps: Pick<SceneWriteDeps, "unlock">): Promise<boolean> {
  if (!sceneOnMesh(c)) return false;
  if (deps.unlock && !(await deps.unlock())) {
    throw new Error("this phone can't command the mesh (it holds no admin key for it)");
  }
  return true;
}

/** Store every entry's effect on the lamps (compiled; `sc<fnv8>` ids) and then the scene.
 * Throws with the reason when nothing could be saved (a compile error, the lamp refusing);
 * a mesh where some lamps refused resolves, with their answers in `outcome`. */
export async function writeScene(c: SceneClient, rec: SceneRecord, deps: SceneWriteDeps): Promise<SceneWriteResult> {
  const mesh = await meshReady(c, deps);
  const outcome = mesh ? new GroupOutcome() : null;
  const self = c.meshState?.node ?? 0;
  const effectIds: Record<string, string> = {};
  const libIds = [...new Set(rec.entries.map((e) => e.effect))];
  for (const [n, libId] of libIds.entries()) {
    const fx = deps.effect(libId);
    if (!fx) throw new Error("an entry's effect is no longer in your library");
    deps.onStatus?.(`Storing ${fx.name} on the lamp${mesh ? "s" : ""} (${n + 1} of ${libIds.length})…`);
    const r = await deps.compile(fx.source);
    if (!r.ok || !r.bytecode) throw new Error(`${fx.name} doesn't compile; fix it in the effect editor first`);
    const id = sceneEffectId(r.bytecode);
    effectIds[libId] = id;
    const name = clampStoreName(fx.name);
    if (mesh && c.meshStoreEffect) outcome!.add((await c.meshStoreEffect(id, name, r.bytecode)).mesh, self);
    else await c.storeEffect(id, name, r.bytecode);
  }
  const def = sceneDefFor(rec, (libId) => effectIds[libId] ?? "");
  const problem = sceneProblem(def);
  if (problem) throw new Error(problem);
  deps.onStatus?.(`Saving the scene on the lamp${mesh ? "s" : ""}…`);
  let state: SceneState | null = null;
  if (mesh) {
    await sendToGroup(asGroup(c), { type: "store_scene", scene: sceneMessage(def) } as unknown as ClientMessage, outcome!, MESH_TIMEOUT_MS);
  } else {
    state = await c.storeScene(def);
    const why = sceneResultError(state.result);
    if (why) throw new Error(why);
  }
  return { def, effectIds, outcome, state };
}

/** Cue a stored scene: every lamp of the mesh from one anchor (`nowMs` + {@link CUE_LEAD_MS};
 * the wall clock is mesh time on a mesh), or this lamp now. Then reads this lamp's state
 * (its own entry). Throws when the lamp (or the mesh's gateway) refused it. */
export async function cueSceneOn(
  c: SceneClient,
  sceneId: string,
  opts: { nowMs?: number; transitionMs?: number; unlock?: () => Promise<boolean> } = {},
): Promise<{ outcome: GroupOutcome | null; state: SceneState | null }> {
  const mesh = await meshReady(c, opts);
  if (mesh) {
    const outcome = new GroupOutcome();
    const anchor = Math.round((opts.nowMs ?? Date.now()) + CUE_LEAD_MS);
    const msg = {
      type: "cue_scene",
      sceneId,
      anchorUnixMs: String(anchor),
      ...(opts.transitionMs ? { transitionMs: opts.transitionMs } : {}),
    } as unknown as ClientMessage;
    await sendToGroup(asGroup(c), msg, outcome, MESH_TIMEOUT_MS);
    const state = await c.getScenes().catch(() => null);
    return { outcome, state };
  }
  const state = await c.cueScene(sceneId, opts.transitionMs ? { transitionMs: opts.transitionMs } : {});
  const why = sceneResultError(state.result);
  if (why) throw new Error(why);
  return { outcome: null, state };
}

/** Remove a scene from the lamps (one that is not there counts as removed). */
export async function deleteSceneOn(
  c: SceneClient,
  sceneId: string,
  opts: { unlock?: () => Promise<boolean> } = {},
): Promise<GroupOutcome | null> {
  const mesh = await meshReady(c, opts);
  if (mesh) {
    const outcome = new GroupOutcome();
    await sendToGroup(asGroup(c), { type: "store_scene", deleteId: sceneId } as unknown as ClientMessage, outcome, MESH_TIMEOUT_MS);
    return outcome;
  }
  const st = await c.deleteScene(sceneId);
  const why = sceneResultError(st.result);
  if (why && st.result !== "SCENE_NOT_FOUND") throw new Error(why);
  return null;
}

/** The Events line and per-lamp rows for a write ("Saved on all 3 lamps"). */
export function outcomeSummary(
  verb: "Saved" | "Cued" | "Deleted",
  outcome: GroupOutcome | null,
  lampName: (node: number) => string,
): { ok: boolean; line: string; members: { node: number; name: string; ok: boolean; text: string }[] } {
  if (!outcome) return { ok: true, line: `${verb} on this lamp`, members: [] };
  const rows: MemberOutcome[] = outcome.rows();
  const members = rows.map((r) => ({ node: r.node, name: r.name ?? lampName(r.node), ok: r.ok, text: r.ok ? verb : r.text }));
  if (outcome.error) return { ok: false, line: `The mesh didn't take it: ${outcome.error}`, members };
  const good = rows.filter((r) => r.ok).length;
  if (rows.length === 0) return { ok: false, line: "No lamp answered", members };
  const line = good === rows.length ? `${verb} on all ${rows.length} lamps` : `${verb} on ${good} of ${rows.length} lamps`;
  return { ok: good === rows.length, line, members };
}

/** Give each lamp whose lamp sets changed its new list (through the unlocked gateway).
 * `onApplied` records each success (store/sceneStore.ts markApplied), so a lamp that was
 * out of reach is sent again on the next save. Resolves with the lamps that failed. */
export async function applyLampSets(
  c: MeshAdminClient,
  book: LampSetBook,
  opts: { unlock?: () => Promise<boolean>; onApplied: (node: number, groups: number[]) => Promise<void> },
): Promise<{ node: number; error: string }[]> {
  const changes = pendingGroupChanges(book);
  if (changes.length === 0) return [];
  if (opts.unlock && !(await opts.unlock())) {
    return changes.map((ch) => ({ node: ch.node, error: "this phone can't command the mesh" }));
  }
  const failed: { node: number; error: string }[] = [];
  for (const ch of changes) {
    try {
      await assignGroups(c, ch.node, ch.groups);
      await opts.onApplied(ch.node, ch.groups);
    } catch (e) {
      failed.push({ node: ch.node, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return failed;
}
