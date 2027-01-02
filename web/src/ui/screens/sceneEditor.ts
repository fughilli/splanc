/**
 * The scene editor (desk D-956; net/scenes.ts, store/sceneStore.ts): a sheet of its own,
 * one decision per stacked sheet rather than a row of buttons.
 *
 *   the scene  — its name, its entries in order (a lamp shows the FIRST entry that names
 *                it: its own pick, a lamp set it is in, or "everyone else"), the lamp sets,
 *                Save and Delete. Why it can't be saved yet is said inline.
 *   an entry   — which lamps (a lamp set, lamps picked one by one, everyone else), which
 *                library effect, the crossfade to it, its brightness, its place, remove.
 *   lamp sets  — name a set and pick its lamps from the mesh's members; the lamps learn
 *                their sets from the gateway when the scene is saved (assignGroups).
 *
 * Save keeps the scene on this phone first, then (connected) gives changed lamp sets to the
 * lamps, stores each entry's effect on every lamp and the scene itself (net/sceneWrite.ts).
 * The outcome, with each lamp's answer, goes to the lamp's Events list (no toasts).
 */

import { Button, Field, Sheet, Slider, confirmDialog } from "../kit";
import { editorLamp } from "../app/editorLamp";
import { appState } from "../app/state";
import { effectStore, type StoredEffect } from "../../store/effectStore";
import { deviceStore } from "../../store/deviceStore";
import { deviceEvents, sceneEvent } from "../../store/deviceEvents";
import { meshStore } from "../../store/meshStore";
import { meshSignerLookup } from "../../store/meshSession";
import {
  MAX_SETS_PER_LAMP,
  groupsOf,
  lampSetProblem,
  newScene,
  newSceneEntry,
  nextLampSetId,
  pendingGroupChanges,
  sceneDraftProblem,
  sceneStore,
  targetWords,
  type LampSet,
  type LampSetBook,
  type SceneEntryRecord,
  type SceneRecord,
  type SceneTarget,
} from "../../store/sceneStore";
import { SCENE_LIMITS } from "../../net/scenes";
import { applyLampSets, deleteSceneOn, outcomeSummary, sceneOnMesh, writeScene, type SceneClient, type CompileFn } from "../../net/sceneWrite";
import { ensureUnlocked, isMemberOf, type MeshAdminClient } from "../../net/meshAdmin";
import { secondsLabel } from "../../net/schedule";
import { nodeLabel } from "./meshModel";
import { memberList } from "./loopBuilder";
import { installPowerStyles } from "./power.css";
import { installScheduleStyles } from "./schedule.css";
import { installLoopStyles } from "./loop.css";
import { installSceneStyles } from "./scenes.css";
import type { GroupClient, GroupOutcome } from "../../net/groupWrite";
import { noteMissed } from "./missedWrites";

/** The app's effect compiler (main.ts registers the worker; this module never imports it). */
let compiler: CompileFn | null = null;
export function setSceneCompiler(fn: CompileFn): void {
  compiler = fn;
}

/** The crossfade slider runs 0..60 s; longer ones are typed (up to 10 min). */
const FADE_SLIDER_MAX_S = 60;

/** A lamp of the mesh, as the pickers list it. */
export interface SceneLamp {
  node: number;
  name: string;
  /** The lamp this phone is connected to. */
  self: boolean;
}

/** Where scenes live right now: the connected lamp's mesh (or none), its lamps and names. */
export interface SceneContext {
  meshId: number;
  lamps: SceneLamp[];
  client: (SceneClient & Partial<MeshAdminClient>) | null;
}

/** The connected lamp's mesh, its members and their names (this phone's mesh roster and
 * the names the lamp-set book remembers). */
export async function sceneContext(book?: LampSetBook): Promise<SceneContext> {
  const c = appState.client;
  const connected = c?.isConnected ? c : null;
  const s = connected?.meshState ?? null;
  const meshId = s && isMemberOf(s) ? (s.meshId ?? 0) >>> 0 : 0;
  const names = new Map<number, string>();
  for (const [k, v] of Object.entries(book?.names ?? {})) names.set(Number(k), v);
  try {
    for (const m of await meshStore.list()) if (m.meshId === meshId) for (const x of m.members) if (x.label) names.set(x.node, x.label);
  } catch {
    /* no roster on this phone */
  }
  const self = s?.node ?? 0;
  const nodes = new Set<number>();
  if (meshId) {
    for (const m of s?.members ?? []) nodes.add(m.node);
    if (self) nodes.add(self);
  }
  // Lamps a set names that the mesh doesn't list right now (out of reach) stay pickable.
  for (const set of book?.sets ?? []) for (const n of set.nodes) nodes.add(n);
  const lamps = [...nodes]
    .filter((n) => n > 0)
    .map((node) => ({
      node,
      self: node === self,
      name: node === self ? connected?.welcome?.deviceName || names.get(node) || "This lamp" : names.get(node) || nodeLabel(node),
    }))
    .sort((a, b) => Number(b.self) - Number(a.self) || a.name.localeCompare(b.name));
  return { meshId, lamps, client: connected as unknown as SceneContext["client"] };
}

export interface SceneEditorOpts {
  /** The scene to edit; null for a new one. */
  scene: SceneRecord | null;
  /** Saved (the record) or left / deleted (null). */
  onDone?: (scene: SceneRecord | null) => void;
  /** Test / demo seams. */
  context?: SceneContext;
  library?: StoredEffect[];
  compile?: CompileFn;
}

type Step = "edit" | "saving" | "result";

/** Open the scene editor in a sheet. */
export async function openSceneEditor(opts: SceneEditorOpts): Promise<void> {
  installPowerStyles();
  installScheduleStyles();
  installLoopStyles();
  installSceneStyles();
  const library = opts.library ?? (await effectStore.list({ sort: "name" }));
  const fxById = new Map(library.map((e) => [e.id, e]));
  const editing = opts.scene !== null;
  const taken = (await sceneStore.list()).map((s) => s.id);
  const ctx0 = opts.context ?? (await sceneContext());
  const book: LampSetBook = JSON.parse(JSON.stringify(await sceneStore.book(opts.scene?.meshId ?? ctx0.meshId))) as LampSetBook;
  const ctx = opts.context ?? (await sceneContext(book));
  const draft: SceneRecord = opts.scene
    ? (JSON.parse(JSON.stringify(opts.scene)) as SceneRecord)
    : newScene("", ctx.meshId, taken);
  const otherMesh = editing && draft.meshId !== ctx.meshId;
  for (const l of ctx.lamps) book.names[String(l.node)] = l.name;

  let step: Step = "edit";
  let status = "";
  let statusErr = false;
  let busy = false;
  let outcome: GroupOutcome | null = null;
  let resultLine = "";
  let finished = false;

  const lampName = (node: number): string =>
    ctx.lamps.find((l) => l.node === node)?.name || book.names[String(node)] || nodeLabel(node);
  const effectName = (id: string): string | undefined => fxById.get(id)?.name;

  // Keeps the lamp's session while the scene is edited: it is saved over this connection.
  const releaseHold = ctx.client ? appState.holdFlow("scene") : null;
  const lamp = ctx.client && !opts.context ? (editorLamp() as unknown as () => Promise<NonNullable<SceneContext["client"]>>) : null;
  const sheet = Sheet(editing ? "Edit scene" : "New scene", {
    onClose: () => {
      releaseHold?.();
      if (!finished) {
        finished = true;
        opts.onDone?.(null);
      }
    },
  });
  const root = document.createElement("div");
  root.className = "scn-editor";
  sheet.body.append(root);

  // -- small builders -------------------------------------------------------------------

  function note(text: string, warn = false): HTMLElement {
    const p = document.createElement("div");
    p.className = "sc-status";
    p.dataset["warn"] = String(warn);
    p.textContent = text;
    return p;
  }
  function section(text: string): HTMLElement {
    const t = document.createElement("div");
    t.className = "pw-section-title";
    t.textContent = text;
    return t;
  }
  function tile(o: { name: string; hint?: string; pressed?: boolean; lead?: HTMLElement; onClick: () => void; cls?: string }): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = o.cls ? `pw-tile ${o.cls}` : "pw-tile";
    if (o.pressed !== undefined) b.setAttribute("aria-pressed", String(o.pressed));
    if (o.lead) b.append(o.lead);
    const t = document.createElement("div");
    t.className = "pw-tile-text";
    const n = document.createElement("span");
    n.className = "pw-tile-name";
    n.textContent = o.name;
    t.append(n);
    if (o.hint) {
      const h = document.createElement("span");
      h.className = "pw-tile-hint";
      h.textContent = o.hint;
      t.append(h);
    }
    b.append(t);
    b.addEventListener("click", o.onClick);
    return b;
  }
  function list(...items: HTMLElement[]): HTMLElement {
    const l = document.createElement("div");
    l.className = "pw-list";
    l.append(...items);
    return l;
  }
  function empty(text: string): HTMLElement {
    const p = document.createElement("p");
    p.className = "pw-empty";
    p.textContent = text;
    return p;
  }

  const setHint = (s: LampSet): string => {
    const n = s.nodes.length;
    if (n === 0) return "No lamps yet";
    const names = s.nodes.map(lampName);
    return `${n} lamp${n === 1 ? "" : "s"} · ${names.slice(0, 3).join(", ")}${n > 3 ? ` and ${n - 3} more` : ""}`;
  };

  // -- the scene ------------------------------------------------------------------------

  function entryTile(e: SceneEntryRecord, i: number): HTMLElement {
    const num = document.createElement("span");
    num.className = "scn-entry-num";
    num.textContent = String(i + 1);
    const extra: string[] = [e.effect ? (effectName(e.effect) ?? "An effect no longer in your library") : "No effect yet"];
    extra.push(e.transitionMs > 0 ? `${secondsLabel(e.transitionMs)} crossfade` : "cut");
    if (e.brightness > 0) extra.push(`${Math.round(e.brightness * 100)}%`);
    const b = tile({
      name: targetWords(e.target, book, lampName, draft.entries.length === 1),
      hint: extra.join(" · "),
      lead: num,
      cls: "scn-entry",
      onClick: () => openEntry(i),
    });
    b.dataset["problem"] = String(!e.effect);
    return b;
  }

  function editStep(): HTMLElement[] {
    const parts: HTMLElement[] = [];
    const name = Field({
      label: "Name",
      value: draft.name,
      placeholder: "e.g. Rock show",
      onInput: (v) => {
        draft.name = v.trim().slice(0, SCENE_LIMITS.id);
        if (!editing) draft.id = sceneIdFor(draft.name);
        problemEl.replaceWith((problemEl = problemNote()));
        save.disabled = busy || sceneDraftProblem(draft, book) !== null;
      },
    });
    name.input.maxLength = SCENE_LIMITS.id;
    parts.push(name.el);
    if (otherMesh) parts.push(note("This scene is for another mesh than the lamp you are connected to: connect to one of its lamps to save it there.", true));

    parts.push(section("Entries"));
    const hint = document.createElement("p");
    hint.className = "pw-tile-hint";
    hint.textContent = `Each lamp shows the first entry that names it. Up to ${SCENE_LIMITS.entries}; tap one to change it.`;
    parts.push(hint, list(...draft.entries.map(entryTile)));
    const full = draft.entries.length >= SCENE_LIMITS.entries;
    const add = document.createElement("div");
    add.className = "pw-actions";
    add.append(
      Button({
        label: "Add an entry",
        icon: "plus",
        variant: "quiet",
        disabled: busy || full,
        onClick: () => {
          // A new entry goes before a trailing "everyone else", which must stay last.
          const last = draft.entries[draft.entries.length - 1];
          const target: SceneTarget = book.sets[0] ? { kind: "set", set: book.sets[0].id } : { kind: "nodes", nodes: [] };
          const at = last?.target.kind === "rest" ? draft.entries.length - 1 : draft.entries.length;
          draft.entries.splice(at, 0, newSceneEntry(target));
          render();
          openEntry(at);
        },
      }),
    );
    parts.push(add);

    parts.push(section("Lamp sets"));
    parts.push(
      list(
        tile({
          name: book.sets.length ? book.sets.map((s) => s.name).join(", ") : "No lamp sets yet",
          hint: ctx.meshId
            ? "Name sets of lamps (Stage, Bar) so an entry can say which ones show it."
            : "Lamp sets need a mesh: this lamp is in none, so every entry is for this lamp.",
          onClick: () => openLampSets(),
        }),
      ),
    );

    parts.push((problemEl = problemNote()));
    if (status) parts.push(note(status, statusErr));
    const save = Button({
      label: busy ? "Saving…" : "Save scene",
      variant: "primary",
      disabled: busy || sceneDraftProblem(draft, book) !== null,
      onClick: () => void doSave(),
    });
    const f = document.createElement("div");
    f.className = "pw-footer";
    f.append(Button({ label: "Cancel", variant: "quiet", disabled: busy, onClick: () => sheet.close() }), save);
    parts.push(f);
    if (editing) {
      const d = document.createElement("div");
      d.className = "sc-danger";
      d.append(Button({ label: "Delete this scene", icon: "trash", variant: "danger", disabled: busy, onClick: () => void del() }));
      parts.push(d);
    }
    return parts;
  }

  let problemEl: HTMLElement = document.createElement("div");
  function problemNote(): HTMLElement {
    const p = sceneDraftProblem(draft, book) ?? lampSetProblem(book);
    if (!p) {
      const ok = document.createElement("div");
      ok.hidden = true;
      return ok;
    }
    return note(`Can't save yet: ${p}.`, true);
  }

  function sceneIdFor(name: string): string {
    return newScene(name, draft.meshId, taken).id;
  }

  function savingStep(): HTMLElement[] {
    const h = document.createElement("h2");
    h.className = "screen-headline";
    h.textContent = "Saving the scene…";
    return [h, note(status || "Working…")];
  }

  function resultStep(): HTMLElement[] {
    const h = document.createElement("h2");
    h.className = "screen-headline";
    const ok = !outcome || outcome.allOk;
    h.textContent = ok ? "Scene saved" : "Saved, with problems";
    const parts: HTMLElement[] = [h, note(resultLine, !ok)];
    if (outcome) parts.push(memberList(outcome.rows(), lampName));
    parts.push(note("Each lamp's answer is also in the lamp's Events."));
    const f = document.createElement("div");
    f.className = "pw-footer";
    f.append(
      Button({
        label: "Done",
        variant: "primary",
        onClick: () => {
          finished = true;
          opts.onDone?.(draft);
          sheet.close();
        },
      }),
    );
    parts.push(f);
    return parts;
  }

  function render(): void {
    root.replaceChildren(...(step === "saving" ? savingStep() : step === "result" ? resultStep() : editStep()));
  }

  // -- an entry -------------------------------------------------------------------------

  function openEntry(i: number): void {
    const e = draft.entries[i];
    if (!e) return;
    const s = Sheet(`Entry ${i + 1}`, { onClose: () => render() });
    const draw = (): void => {
      const cur = draft.entries.indexOf(e);
      s.title.textContent = `Entry ${cur + 1}`;
      s.body.replaceChildren();
      const wrap = document.createElement("div");
      wrap.className = "scn-stack";
      wrap.append(section("Which lamps"));
      const t = e.target;
      const targets: HTMLElement[] = book.sets.map((set) =>
        tile({
          name: `Lamp set ${set.name}`,
          hint: setHint(set),
          pressed: t.kind === "set" && t.set === set.id,
          onClick: () => {
            e.target = { kind: "set", set: set.id };
            draw();
          },
        }),
      );
      targets.push(
        tile({
          name: "Pick lamps one by one",
          hint: t.kind === "nodes" && t.nodes.length ? t.nodes.map(lampName).join(", ") : ctx.lamps.length ? `Up to ${SCENE_LIMITS.nodes} lamps` : "No mesh lamps to pick from",
          pressed: t.kind === "nodes",
          onClick: () => openLampPicker(e, draw),
        }),
        tile({
          name: "Everyone else",
          hint: "Every lamp no entry above names. Keep it last.",
          pressed: t.kind === "rest",
          onClick: () => {
            e.target = { kind: "rest" };
            draw();
          },
        }),
      );
      wrap.append(list(...targets));
      wrap.append(section("Effect"));
      wrap.append(
        list(
          tile({
            name: e.effect ? (effectName(e.effect) ?? "An effect no longer in your library") : "Pick an effect",
            hint: e.effect ? "From your library · stored on the lamps when you save" : "From your library",
            onClick: () => openEffectPicker(e, draw),
          }),
        ),
      );
      const card = document.createElement("div");
      card.className = "pw-summary";
      card.append(
        Slider({
          label: "Crossfade to it",
          min: 0,
          max: FADE_SLIDER_MAX_S,
          step: 1,
          value: Math.min(FADE_SLIDER_MAX_S, Math.round(e.transitionMs / 1000)),
          format: (v) => (v === 0 ? "Cut (no fade)" : secondsLabel(v * 1000)),
          onInput: (v) => (e.transitionMs = Math.round(v) * 1000),
        }).el,
        Slider({
          label: "Brightness",
          min: 0,
          max: 100,
          step: 1,
          value: Math.round(e.brightness * 100),
          format: (v) => (v === 0 ? "Leave it as it is" : `${v}%`),
          onInput: (v) => (e.brightness = v / 100),
        }).el,
      );
      wrap.append(card);
      const moves = document.createElement("div");
      moves.className = "pw-actions";
      moves.append(
        Button({ label: "Move up", variant: "quiet", disabled: cur <= 0, onClick: () => move(cur, -1) }),
        Button({ label: "Move down", variant: "quiet", disabled: cur >= draft.entries.length - 1, onClick: () => move(cur, 1) }),
      );
      wrap.append(
        moves,
        Button({ label: "Done", variant: "primary", block: true, onClick: () => s.close() }),
        Button({
          label: "Remove this entry",
          variant: "danger",
          block: true,
          disabled: draft.entries.length <= 1,
          onClick: () => {
            draft.entries.splice(draft.entries.indexOf(e), 1);
            s.close();
          },
        }),
      );
      s.body.append(wrap);
    };
    const move = (from: number, by: number): void => {
      const to = from + by;
      if (to < 0 || to >= draft.entries.length) return;
      const [x] = draft.entries.splice(from, 1);
      draft.entries.splice(to, 0, x!);
      draw();
    };
    draw();
  }

  function openEffectPicker(e: SceneEntryRecord, after: () => void): void {
    const s = Sheet("Pick an effect", { onClose: after });
    const items = library.map((fx) =>
      tile({
        name: fx.name,
        ...(fx.id === e.effect ? { hint: "Selected" } : {}),
        pressed: fx.id === e.effect,
        onClick: () => {
          e.effect = fx.id;
          s.close();
        },
      }),
    );
    s.body.append(items.length ? list(...items) : empty("Your library has no effects yet. Make one on the Effects tab first."));
  }

  function openLampPicker(e: SceneEntryRecord, after: () => void): void {
    const picked = new Set(e.target.kind === "nodes" ? e.target.nodes : []);
    const s = Sheet("Pick lamps", {
      onClose: () => {
        e.target = { kind: "nodes", nodes: [...picked].sort((a, b) => a - b) };
        after();
      },
    });
    const draw = (): void => {
      s.body.replaceChildren();
      if (ctx.lamps.length === 0) {
        s.body.append(empty("This lamp is in no mesh, so there are no other lamps to pick. Use “Everyone else”."));
        return;
      }
      const items = ctx.lamps.map((l) =>
        tile({
          name: l.name,
          hint: l.self ? "The lamp this phone is connected to" : picked.has(l.node) ? "Picked" : "Tap to pick",
          pressed: picked.has(l.node),
          onClick: () => {
            if (picked.has(l.node)) picked.delete(l.node);
            else if (picked.size < SCENE_LIMITS.nodes) picked.add(l.node);
            draw();
          },
        }),
      );
      s.body.append(list(...items));
      if (picked.size >= SCENE_LIMITS.nodes) s.body.append(note(`An entry names at most ${SCENE_LIMITS.nodes} lamps; for more, make a lamp set.`));
      s.body.append(Button({ label: "Done", variant: "primary", block: true, onClick: () => s.close() }));
    };
    draw();
  }

  // -- lamp sets ------------------------------------------------------------------------

  function openLampSets(): void {
    const s = Sheet("Lamp sets", { onClose: () => render() });
    const draw = (): void => {
      s.body.replaceChildren();
      const wrap = document.createElement("div");
      wrap.className = "scn-stack";
      const p = document.createElement("p");
      p.className = "pw-tile-hint";
      p.textContent = ctx.meshId
        ? `A lamp set is a named set of this mesh's lamps. A lamp can be in up to ${MAX_SETS_PER_LAMP}. The lamps learn their sets when you save the scene.`
        : "Lamp sets need a mesh, and this lamp is in none. Put lamps in a mesh from the device sheet first.";
      wrap.append(p);
      if (book.sets.length) wrap.append(list(...book.sets.map((set) => tile({ name: set.name, hint: setHint(set), onClick: () => openSet(set, draw) }))));
      else wrap.append(empty("No lamp sets yet."));
      const pending = pendingGroupChanges(book).length;
      if (pending > 0) wrap.append(note(`${pending} lamp${pending === 1 ? "" : "s"} will get ${pending === 1 ? "its" : "their"} new sets when you save.`));
      const problem = lampSetProblem(book);
      if (problem) wrap.append(note(`Fix this first: ${problem}.`, true));
      wrap.append(
        Button({
          label: "New lamp set",
          icon: "plus",
          variant: "quiet",
          block: true,
          disabled: !ctx.meshId || nextLampSetId(book) === 0,
          onClick: () => {
            const set: LampSet = { id: nextLampSetId(book), name: `Set ${book.sets.length + 1}`, nodes: [] };
            book.sets.push(set);
            openSet(set, draw);
          },
        }),
        Button({ label: "Done", variant: "primary", block: true, onClick: () => s.close() }),
      );
      s.body.append(wrap);
    };
    draw();
  }

  function openSet(set: LampSet, after: () => void): void {
    const s = Sheet(`Lamp set ${set.name}`, { onClose: after });
    const draw = (): void => {
      s.body.replaceChildren();
      const wrap = document.createElement("div");
      wrap.className = "scn-stack";
      const name = Field({
        label: "Name",
        value: set.name,
        placeholder: "e.g. Stage",
        onInput: (v) => {
          set.name = v.trim().slice(0, 24);
          s.title.textContent = `Lamp set ${set.name}`;
        },
      });
      name.input.maxLength = 24;
      wrap.append(name.el, section("Lamps in this set"));
      if (ctx.lamps.length === 0) wrap.append(empty("No mesh lamps to pick from."));
      else {
        wrap.append(
          list(
            ...ctx.lamps.map((l) => {
              const on = set.nodes.includes(l.node);
              const n = groupsOf(l.node, book.sets).length;
              return tile({
                name: l.name,
                hint: on ? "In this set" : n >= MAX_SETS_PER_LAMP ? `Already in ${MAX_SETS_PER_LAMP} sets` : "Tap to add",
                pressed: on,
                onClick: () => {
                  if (on) set.nodes = set.nodes.filter((x) => x !== l.node);
                  else if (n < MAX_SETS_PER_LAMP) set.nodes = [...set.nodes, l.node].sort((a, b) => a - b);
                  draw();
                },
              });
            }),
          ),
        );
      }
      const used = draft.entries.some((e) => e.target.kind === "set" && e.target.set === set.id);
      wrap.append(
        Button({ label: "Done", variant: "primary", block: true, onClick: () => s.close() }),
        Button({
          label: "Delete this lamp set",
          variant: "danger",
          block: true,
          onClick: () => {
            book.sets = book.sets.filter((x) => x !== set);
            s.close();
          },
        }),
      );
      if (used) wrap.append(note("An entry of this scene shows on this set: deleting it leaves that entry without lamps."));
      s.body.append(wrap);
    };
    draw();
  }

  // -- actions --------------------------------------------------------------------------

  const openedOn = deviceStore.activeId();
  const deviceId = (): string | null => deviceStore.activeId() ?? openedOn;
  const unlock = (c: NonNullable<SceneContext["client"]>) => (): Promise<boolean> =>
    typeof c.getMesh === "function" && typeof c.meshAdmin === "function"
      ? ensureUnlocked(c as MeshAdminClient & object, meshSignerLookup)
      : Promise.resolve(true);

  async function doSave(): Promise<void> {
    if (busy) return;
    const problem = sceneDraftProblem(draft, book) ?? lampSetProblem(book);
    if (problem) {
      status = `Can't save yet: ${problem}.`;
      statusErr = true;
      render();
      return;
    }
    busy = true;
    statusErr = false;
    // Kept on this phone first: a lamp that refuses never loses the work.
    let rec = await sceneStore.put(draft);
    await sceneStore.putBook(book);
    if (!ctx.client || otherMesh) {
      busy = false;
      finished = true;
      opts.onDone?.(rec);
      sheet.close();
      return;
    }
    step = "saving";
    status = "Working…";
    render();
    const id = deviceId();
    try {
      const c = lamp ? await lamp() : ctx.client;
      const failedSets =
        ctx.meshId && c.getMesh && c.meshAdmin
          ? await applyLampSets(c as MeshAdminClient, book, {
              unlock: unlock(c),
              onApplied: (node, groups) => sceneStore.markApplied(ctx.meshId, node, groups),
            })
          : [];
      const r = await writeScene(c, rec, {
        effect: (fid) => fxById.get(fid),
        compile: opts.compile ?? compiler ?? (async () => ({ ok: false })),
        ...(sceneOnMesh(c) ? { unlock: unlock(c) } : {}),
        onStatus: (t) => {
          status = t;
          render();
        },
      });
      rec = await sceneStore.markSaved(rec, r.effectIds);
      Object.assign(draft, rec);
      outcome = await noteMissed(c as Partial<GroupClient>, r.outcome, { item: "scene", itemId: rec.id, name: rec.name });
      const sum = outcomeSummary("Saved", outcome, lampName);
      resultLine = sum.line + (failedSets.length ? ` · ${failedSets.length} lamp${failedSets.length === 1 ? "" : "s"} didn't get ${failedSets.length === 1 ? "its" : "their"} lamp sets (saved again next time)` : "");
      if (id) void deviceEvents.record(sceneEvent(id, { action: "saved", sceneId: rec.id, sceneName: rec.name, ok: sum.ok && failedSets.length === 0, line: resultLine, members: sum.members }, Date.now()));
      busy = false;
      step = "result";
      render();
    } catch (err) {
      busy = false;
      const why = err instanceof Error ? err.message : String(err);
      if (id) void deviceEvents.record(sceneEvent(id, { action: "saved", sceneId: draft.id, sceneName: draft.name, ok: false, line: `Refused: ${why}` }, Date.now()));
      status = `Kept on this phone, but the lamps didn't take it: ${why}.`;
      statusErr = true;
      step = "edit";
      render();
    }
  }

  async function del(): Promise<void> {
    const ok = await confirmDialog({
      title: "Delete this scene?",
      message: `“${draft.name || "This scene"}” is removed from this phone and the lamps. Schedule times and loops that cue it stop doing anything. The effects stay stored.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    busy = true;
    render();
    const id = deviceId();
    try {
      const c = lamp && !otherMesh && draft.saved ? await lamp() : ctx.client;
      let o: GroupOutcome | null = null;
      if (c && !otherMesh && draft.saved) o = await deleteSceneOn(c, draft.id, sceneOnMesh(c) ? { unlock: unlock(c) } : {});
      if (c && !otherMesh && draft.saved) o = await noteMissed(c as Partial<GroupClient>, o, { item: "scene", itemId: draft.id, name: draft.name, deleted: true });
      await sceneStore.remove(draft.id);
      if (id && c && draft.saved) {
        const sum = outcomeSummary("Deleted", o, lampName);
        void deviceEvents.record(sceneEvent(id, { action: "deleted", sceneId: draft.id, sceneName: draft.name, ok: sum.ok, line: sum.line, members: sum.members }, Date.now()));
      }
      busy = false;
      finished = true;
      opts.onDone?.(null);
      sheet.close();
    } catch (err) {
      busy = false;
      status = `Couldn't delete it from the lamps: ${err instanceof Error ? err.message : String(err)}.`;
      statusErr = true;
      render();
    }
  }

  render();
}
