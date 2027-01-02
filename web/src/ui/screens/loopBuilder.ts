/**
 * The loop builder (firmware feature "loop", docs/design/loop-mode.md): a named playlist
 * of effects the lamp cues and crossfades through by itself. A multi-step flow of its own,
 * one decision per screen:
 *
 *   effects — the effects, in order. They come from the lamp's effect store, or from this
 *             phone's library (stored on the lamp when the loop is saved). The store's
 *             limit (16 per lamp, D-714) is always on screen, and a loop that needs more
 *             room than the lamp has can't go further. Tap an effect for its own sheet:
 *             its time, its fade, a saved look, its brightness, its place, remove.
 *   timing  — how long each effect plays, and the crossfade between them.
 *   order   — in order, or shuffled (a new order each cycle, the same on every lamp).
 *   review  — the name, a timeline strip (entries as widths, fades as overlaps), Save,
 *             and "Play now on the lamp" / "Stop".
 *
 * Used inside a Sheet from the schedule flow ("New loop…", openLoopBuilderSheet) and as
 * the #/device/loops/:id screen. With whole-mesh control on (net/groupWrite.ts) the
 * effects, the loop and Play go to every fixture of the mesh, and the result step lists
 * each fixture's answer.
 *
 * On firmware with "mesh_scenes" an entry can cue a saved scene instead of an effect
 * (LoopEntry.sceneId): each lamp then shows its own entry of the scene, with the scene's
 * transition. Only scenes already saved to the lamps are offered.
 */

import { Button, Field, Sheet, Slider, confirmDialog } from "../kit";
import {
  ENTRIES_PER_PAGE,
  MAX_ENTRIES,
  MESH_ENTRIES_PER_PAGE,
  STORE_CAPACITY,
  clampLoopName,
  cycleSeconds,
  durationWords,
  entryFadeMs,
  loopControlMessage,
  loopDetail,
  loopResultError,
  maxFadeFor,
  newEntry,
  newLoop,
  newSceneEntry,
  nextLoopId,
  saveLoop,
  setLoopPages,
  storeLine,
  timeline,
  validateLoop,
  type Loop,
  type LoopClient,
  type LoopEntry,
} from "../../net/loop";
import { secondsLabel } from "../../net/schedule";
import { normalizeStoredEffects, storeErrorText, type StoredEffects } from "../../net/effectStore";
import type { StoredEffectListMessage } from "../../net/proto";
import { GroupOutcome, readyForGroup, sendToGroup, targetWords, writeTarget, type GroupClient, type MemberOutcome } from "../../net/groupWrite";
import { noteMissed } from "./missedWrites";
import type { MeshResultInfo } from "../../net/mesh";
import { nodeLabel } from "./meshModel";
import type { ClientMessage } from "@ledmapper/protocol";
import { installPowerStyles } from "./power.css";
import { installScheduleStyles } from "./schedule.css";
import { installLoopStyles } from "./loop.css";
import { MESH_SCENES_FEATURE } from "../../net/scenes";

/** An effect in this phone's library (store/effectStore). */
export interface LibraryEffect {
  id: string;
  name: string;
  source: string;
}

export type CompileFn = (source: string) => Promise<{ ok: boolean; bytecode?: Uint8Array }>;

export interface LoopBuilderClient extends LoopClient {
  readonly welcome: { features?: string[]; deviceName?: string } | null;
  listStoredEffects(): Promise<StoredEffectListMessage>;
  storeEffect(effectId: string, name: string, fxb: Uint8Array): Promise<unknown>;
  listKeypoints?(deck?: number, effectId?: string): Promise<{ keypoints?: { name?: string }[] }>;
  // Whole-mesh writes (net/groupWrite.ts); absent on a plain lamp.
  readonly meshAll?: boolean;
  readonly meshState?: GroupClient["meshState"];
  meshSend?: GroupClient["meshSend"];
  meshStoreEffect?(effectId: string, name: string, fxb: Uint8Array): Promise<{ reply: unknown; mesh: MeshResultInfo | null }>;
}

export interface LoopBuilderOpts {
  client: LoopBuilderClient;
  /** The connection to save over (app/editorLamp.ts); default: `client`. */
  lamp?: () => Promise<LoopBuilderClient>;
  /** The loop to edit; null for a new one. */
  loop: Loop | null;
  /** Loop ids already on the lamp (a new loop takes the lowest free). */
  usedIds: number[];
  /** Saved (the loop), or left / deleted (null). */
  onDone: (loop: Loop | null) => void;
  library?: () => Promise<LibraryEffect[]>;
  compile?: CompileFn;
  /** A mesh member's name for the result list. */
  memberName?: (node: number) => string;
  /** Scenes saved to the lamps (feature "mesh_scenes"); default: this phone's scene store. */
  scenes?: () => Promise<LoopScene[]>;
}

/** A scene a loop entry can cue. */
export interface LoopScene {
  id: string;
  name: string;
  /** "3 entries", for the picker. */
  detail: string;
}

/** Scenes this phone saved to the lamps (store/sceneStore.ts). */
export async function loopScenes(): Promise<LoopScene[]> {
  const { sceneStore } = await import("../../store/sceneStore");
  return (await sceneStore.list())
    .filter((s) => s.saved)
    .map((s) => ({ id: s.id, name: s.name || s.id, detail: `${s.entries.length} ${s.entries.length === 1 ? "entry" : "entries"}` }));
}

type Step = "effects" | "timing" | "order" | "review" | "saving" | "result";
const ORDER: Step[] = ["effects", "timing", "order", "review"];

/** "Each effect plays for" choices, seconds. */
export const DURATIONS = [
  10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300, 600, 900, 1200, 1800, 2700, 3600, 7200, 10_800, 21_600, 43_200, 86_400,
];
/** The crossfade slider runs 0..60 s; longer ones are typed (up to 10 min). */
const FADE_SLIDER_MAX_S = 60;
/** The lamp's store-name limit (bytes). */
const STORE_NAME_BYTES = 32;

function clampStoreName(s: string): string {
  let out = s.trim();
  while (new TextEncoder().encode(out).length > STORE_NAME_BYTES) out = [...out].slice(0, -1).join("");
  return out;
}

/** The duration choice closest to `s` (index into DURATIONS). */
export function durationIndex(s: number): number {
  let best = 0;
  for (const [i, d] of DURATIONS.entries()) if (Math.abs(d - s) < Math.abs(DURATIONS[best]! - s)) best = i;
  return best;
}

/** What the store needs for a loop: library effects not on the lamp yet, and whether they
 * fit. `stored` is the lamp's store; the result's `ids` are what Save stores first. */
export function storePlan(
  entries: readonly Pick<LoopEntry, "effectId" | "sceneId">[],
  stored: StoredEffects,
  library: ReadonlyMap<string, LibraryEffect>,
): { ids: string[]; free: number; fits: boolean; missing: string[] } {
  const onLamp = new Set(stored.effects.map((e) => e.effectId));
  const ids: string[] = [];
  const missing: string[] = [];
  for (const e of entries) {
    if (e.sceneId) continue;
    if (onLamp.has(e.effectId) || ids.includes(e.effectId) || missing.includes(e.effectId)) continue;
    if (library.has(e.effectId)) ids.push(e.effectId);
    else missing.push(e.effectId);
  }
  const cap = stored.capacity > 0 ? stored.capacity : STORE_CAPACITY;
  const free = Math.max(0, cap - stored.effects.length);
  return { ids, free, fits: ids.length <= free, missing };
}

/** The app's effect compiler (the worker; main.ts registers it: the worker client is
 * browser-only, so this module never imports it). */
let compiler: CompileFn | null = null;
export function setLoopCompiler(fn: CompileFn): void {
  compiler = fn;
}
export async function loopCompile(source: string): Promise<{ ok: boolean; bytecode?: Uint8Array }> {
  if (!compiler) return { ok: false };
  return compiler(source);
}

/** This phone's effect library (kiosk setup reuses it). */
export async function loopLibrary(): Promise<LibraryEffect[]> {
  const { effectStore } = await import("../../store/effectStore");
  return (await effectStore.list({ sort: "name" })).map((e) => ({ id: e.id, name: e.name, source: e.source }));
}

export function LoopBuilder(opts: LoopBuilderOpts): { el: HTMLElement; destroy: () => void } {
  installPowerStyles();
  installScheduleStyles();
  installLoopStyles();
  let c = opts.client;
  const el = document.createElement("div");
  el.className = "lp-builder";
  const editing = opts.loop !== null;
  const draft: Loop = opts.loop
    ? { ...opts.loop, entries: opts.loop.entries.map((e) => ({ ...e, uniforms: e.uniforms.map((u) => ({ ...u })) })) }
    : newLoop(nextLoopId(opts.usedIds.map((id) => ({ id }))));
  /** The one "each effect plays for" (entries may override it). */
  let eachS = draft.entries[0]?.durationS ?? 300;
  let step: Step = "effects";
  let stored: StoredEffects | null = null;
  const library = new Map<string, LibraryEffect>();
  const scenes = new Map<string, LoopScene>();
  const hasScenes = (): boolean => (c.welcome?.features ?? []).includes(MESH_SCENES_FEATURE);
  let busy = false;
  let status = "";
  let statusErr = false;
  let outcome: GroupOutcome | null = null;
  /** Who took "play now", in a mesh. */
  let played: GroupOutcome | null = null;
  let running = false;
  let stopping = false;
  let destroyed = false;
  const target = writeTarget(c as Partial<GroupClient>);

  const nameOf = (id: string): string =>
    stored?.effects.find((e) => e.effectId === id)?.name || library.get(id)?.name || id;
  const onLamp = (id: string): boolean => stored?.effects.some((e) => e.effectId === id) ?? false;
  const sceneName = (id: string): string => scenes.get(id)?.name || id;
  /** An entry's name: its scene ("Scene Rock show") or its effect. */
  const entryName = (e: Pick<LoopEntry, "effectId" | "sceneId">): string => (e.sceneId ? `Scene ${sceneName(e.sceneId)}` : nameOf(e.effectId));
  const plan = () => storePlan(draft.entries, stored ?? { effects: [], capacity: STORE_CAPACITY }, library);

  // -- builders -----------------------------------------------------------------------

  function headline(text: string, sub?: string): HTMLElement[] {
    const h = document.createElement("h1");
    h.className = "screen-headline";
    h.textContent = text;
    const out: HTMLElement[] = [h];
    if (sub) {
      const p = document.createElement("p");
      p.className = "screen-sub";
      p.textContent = sub;
      out.push(p);
    }
    return out;
  }

  function stepLine(): HTMLElement {
    const s = document.createElement("div");
    s.className = "pw-steps";
    s.textContent = `${editing ? "Editing a loop" : "New loop"} · step ${ORDER.indexOf(step) + 1} of ${ORDER.length}`;
    return s;
  }

  function note(text: string, warn = false): HTMLElement {
    const p = document.createElement("div");
    p.className = "sc-status";
    p.dataset["warn"] = String(warn);
    p.textContent = text;
    return p;
  }

  function footer(primary: HTMLButtonElement | null, back: () => void, backLabel = "Back"): HTMLElement {
    const f = document.createElement("div");
    f.className = "pw-footer";
    f.append(Button({ label: backLabel, variant: "quiet", disabled: busy, onClick: back }));
    if (primary) f.append(primary);
    return f;
  }

  function go(s: Step): void {
    step = s;
    status = "";
    render();
    el.scrollIntoView?.({ block: "start" });
  }

  function next(label = "Next", disabled = false): HTMLButtonElement {
    return Button({
      label,
      variant: "primary",
      disabled: busy || disabled,
      onClick: () => go(ORDER[ORDER.indexOf(step) + 1] ?? "review"),
    });
  }

  function back(): void {
    const i = ORDER.indexOf(step);
    if (i <= 0) opts.onDone(null);
    else go(ORDER[i - 1]!);
  }

  // -- the store card -----------------------------------------------------------------

  function storeCard(): HTMLElement {
    const card = document.createElement("div");
    card.className = "lp-store";
    const t = document.createElement("div");
    t.className = "pw-summary-title";
    t.textContent = target.kind === "mesh" ? "Effects stored on the lamps" : "Effects stored on this lamp";
    const bar = document.createElement("div");
    bar.className = "lp-store-bar";
    const cap = stored?.capacity || STORE_CAPACITY;
    const used = stored?.effects.length ?? 0;
    const p = plan();
    const fill = document.createElement("span");
    fill.className = "lp-store-used";
    fill.style.width = `${Math.min(100, (used / cap) * 100)}%`;
    const add = document.createElement("span");
    add.className = "lp-store-add";
    add.dataset["over"] = String(!p.fits);
    add.style.left = `${Math.min(100, (used / cap) * 100)}%`;
    add.style.width = `${Math.min(100 - (used / cap) * 100, (p.ids.length / cap) * 100)}%`;
    bar.append(fill, add);
    bar.setAttribute("role", "img");
    bar.setAttribute("aria-label", storeLine(used, cap));
    const v = document.createElement("div");
    v.className = "pw-summary-val";
    v.textContent = stored === null ? "Reading the lamp's effect store…" : storeLine(used, cap);
    const why = document.createElement("div");
    why.className = "pw-tile-hint";
    why.textContent =
      `A lamp holds ${cap} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ` +
      "ones you add from your library are stored when you save, and each takes a place.";
    card.append(t, bar, v, why);
    if (p.ids.length > 0) {
      const n = document.createElement("div");
      n.className = "pw-tile-hint lp-store-plan";
      n.dataset["over"] = String(!p.fits);
      n.textContent = p.fits
        ? `Saving stores ${p.ids.length} more (${p.free - p.ids.length} left after).`
        : `This loop needs ${p.ids.length} more places, and only ${p.free} ${p.free === 1 ? "is" : "are"} free. ` +
          "Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.";
      card.append(n);
    }
    return card;
  }

  // -- steps --------------------------------------------------------------------------

  function entryRow(e: LoopEntry, i: number): HTMLElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "pw-tile lp-entry";
    const num = document.createElement("span");
    num.className = "lp-entry-num";
    num.textContent = String(i + 1);
    const t = document.createElement("div");
    t.className = "pw-tile-text";
    const n = document.createElement("span");
    n.className = "pw-tile-name";
    n.textContent = entryName(e);
    const h = document.createElement("span");
    h.className = "pw-tile-hint";
    const where = e.sceneId
      ? "Each lamp shows its own part of the scene"
      : onLamp(e.effectId)
      ? "Stored on the lamp"
      : library.has(e.effectId)
        ? "From your library · stored when you save"
        : "Not on the lamp: it will be skipped";
    const extra: string[] = [];
    if (e.durationS !== eachS) extra.push(`plays ${durationWords(e.durationS)}`);
    if (e.crossfadeMs > 0) extra.push(`${secondsLabel(e.crossfadeMs)} fade in`);
    if (e.keypoint) extra.push(`look “${e.keypoint}”`);
    if (e.brightness > 0) extra.push(`${Math.round(e.brightness * 100)}%`);
    h.textContent = [where, ...extra].join(" · ");
    t.append(n, h);
    b.dataset["state"] = e.sceneId ? "scene" : onLamp(e.effectId) ? "stored" : library.has(e.effectId) ? "library" : "missing";
    b.append(num, t);
    b.addEventListener("click", () => openEntry(i));
    return b;
  }

  function effectsStep(): HTMLElement[] {
    const parts = [
      stepLine(),
      ...headline("Which effects?", `Up to ${MAX_ENTRIES}, played in this order. Tap one to change its time, fade or look.`),
      storeCard(),
    ];
    const list = document.createElement("div");
    list.className = "pw-list lp-entries";
    draft.entries.forEach((e, i) => list.append(entryRow(e, i)));
    if (draft.entries.length === 0) {
      const p = document.createElement("p");
      p.className = "pw-empty";
      p.textContent = "No effects yet. Add the first one.";
      list.append(p);
    }
    parts.push(list);
    const full = draft.entries.length >= MAX_ENTRIES;
    const acts = document.createElement("div");
    acts.className = "pw-actions";
    acts.append(
      Button({ label: "Add from the lamp", icon: "plus", variant: "quiet", disabled: busy || full || !stored, onClick: () => pickStored() }),
      Button({ label: "Add from your library", icon: "plus", variant: "quiet", disabled: busy || full, onClick: () => pickLibrary() }),
    );
    if (hasScenes()) {
      acts.append(Button({ label: "Cue a scene", icon: "plus", variant: "quiet", disabled: busy || full, onClick: () => pickScene() }));
    }
    parts.push(acts);
    if (full) parts.push(note(`A loop holds up to ${MAX_ENTRIES} effects.`));
    const p = plan();
    if (p.missing.length > 0) {
      parts.push(note(`${p.missing.length === 1 ? "One effect isn't" : `${p.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${p.missing.length === 1 ? "it" : "them"}.`, true));
    }
    parts.push(footer(next("Next", draft.entries.length === 0 || !p.fits), back, editing ? "Cancel" : "Back"));
    return parts;
  }

  function timingStep(): HTMLElement[] {
    const parts = [stepLine(), ...headline("How long does each effect play?", "Each effect's time includes its fade in.")];
    const card = document.createElement("div");
    card.className = "pw-summary";
    const fadeMax = maxFadeFor(Math.min(...draft.entries.map((e) => e.durationS), eachS));
    const dur = Slider({
      label: "Each effect plays for",
      min: 0,
      max: DURATIONS.length - 1,
      step: 1,
      value: durationIndex(eachS),
      format: (v) => durationWords(DURATIONS[v] ?? 300),
      onInput: (v) => {
        const s = DURATIONS[v] ?? 300;
        for (const e of draft.entries) if (e.durationS === eachS) e.durationS = s;
        eachS = s;
      },
      onChange: () => render(),
    });
    const fadeS = Math.round(entryFadeMs(draft, { crossfadeMs: 0 }) / 1000);
    const fade = Slider({
      // A loop's fade is at least 1 s: 0 on the wire means the lamp's 3 s default.
      label: "Crossfade",
      min: 1,
      max: FADE_SLIDER_MAX_S,
      step: 1,
      value: Math.max(1, Math.min(FADE_SLIDER_MAX_S, fadeS)),
      format: (v) => secondsLabel(v * 1000),
      onInput: (v) => {
        draft.crossfadeMs = Math.round(v) * 1000;
        typed.input.value = String(Math.round(v));
      },
      onChange: () => render(),
    });
    const typed = Field({
      label: "Or type the crossfade in seconds (1 to 600)",
      type: "number",
      value: String(fadeS),
      onInput: (v) => {
        const n = Math.round(Number(v));
        if (Number.isFinite(n) && n >= 1 && n <= 600) draft.crossfadeMs = n * 1000;
      },
    });
    typed.input.inputMode = "numeric";
    typed.input.addEventListener("change", () => render());
    card.append(dur.el, fade.el, typed.el);
    parts.push(card);
    const err = validateLoop({ ...draft, name: draft.name || "x" });
    if (err && /crossfade/.test(err)) parts.push(note(`${err} (at most ${secondsLabel(fadeMax)} here).`, true));
    parts.push(footer(next("Next", Boolean(err)), back));
    return parts;
  }

  function orderStep(): HTMLElement[] {
    const parts = [stepLine(), ...headline("In order, or shuffled?")];
    const tile = (name: string, hint: string, on: boolean, pick: () => void): HTMLButtonElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "pw-tile";
      b.setAttribute("aria-pressed", String(on));
      const t = document.createElement("div");
      t.className = "pw-tile-text";
      const n = document.createElement("span");
      n.className = "pw-tile-name";
      n.textContent = name;
      const h = document.createElement("span");
      h.className = "pw-tile-hint";
      h.textContent = hint;
      t.append(n, h);
      b.append(t);
      b.addEventListener("click", () => {
        pick();
        render();
      });
      return b;
    };
    const list = document.createElement("div");
    list.className = "pw-list";
    list.append(
      tile("In this order", "First to last, then round again.", !draft.shuffle, () => (draft.shuffle = false)),
      tile(
        "Shuffle",
        "A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.",
        draft.shuffle,
        () => (draft.shuffle = true),
      ),
    );
    parts.push(list, footer(next(), back));
    return parts;
  }

  function timelineStrip(): HTMLElement {
    const strip = document.createElement("div");
    strip.className = "lp-timeline";
    strip.setAttribute("role", "img");
    strip.setAttribute(
      "aria-label",
      `Timeline: ${draft.entries.map((e) => `${entryName(e)} ${durationWords(e.durationS)}`).join(", ")}`,
    );
    for (const seg of timeline(draft)) {
      const s = document.createElement("div");
      s.className = "lp-seg";
      s.dataset["i"] = String(seg.index % 4);
      s.style.left = `${seg.start * 100}%`;
      s.style.width = `${seg.width * 100}%`;
      if (seg.fade > 0) {
        const f = document.createElement("span");
        f.className = "lp-seg-fade";
        f.style.width = `${(seg.fade / seg.width) * 100}%`;
        s.append(f);
      }
      const l = document.createElement("span");
      l.className = "lp-seg-label";
      l.textContent = seg.width > 0.12 ? entryName(seg) : String(seg.index + 1);
      s.append(l);
      strip.append(s);
    }
    const scale = document.createElement("div");
    scale.className = "lp-scale";
    const a = document.createElement("span");
    a.textContent = "0";
    const z = document.createElement("span");
    z.textContent = `${durationWords(cycleSeconds(draft))}, then round again`;
    scale.append(a, z);
    const wrap = document.createElement("div");
    wrap.className = "lp-timeline-wrap";
    wrap.append(strip, scale);
    return wrap;
  }

  function reviewStep(): HTMLElement[] {
    const parts = [stepLine(), ...headline(editing ? "Check and save the loop" : "Name and save the loop")];
    const name = Field({
      label: "Name",
      value: draft.name,
      placeholder: "e.g. Evening",
      onInput: (v) => {
        draft.name = clampLoopName(v);
        save.disabled = busy || !draft.name;
      },
    });
    name.input.maxLength = 24;
    parts.push(name.el, note(loopDetail(draft)), timelineStrip());
    if (target.kind === "mesh") parts.push(note(`Saved on ${targetWords(target)}: every fixture plays it in step.`));
    const p = plan();
    if (p.ids.length > 0) parts.push(note(`Saving first stores ${p.ids.length} effect${p.ids.length === 1 ? "" : "s"} from your library on the lamp${target.kind === "mesh" ? "s" : ""}.`));
    if (status) parts.push(note(status, statusErr));
    const save = Button({
      label: busy && !stopping ? "Saving…" : "Save loop",
      variant: "primary",
      disabled: busy || !draft.name || !p.fits,
      onClick: () => void doSave(false),
    });
    const play = document.createElement("div");
    play.className = "pw-actions";
    play.append(
      Button({ label: isGroup() ? "Save and play now on all lamps" : "Save and play now on the lamp", icon: "play", variant: "quiet", disabled: busy || !draft.name || !p.fits, onClick: () => void doSave(true) }),
    );
    if (running) play.append(Button({ label: stopping ? "Stopping…" : "Stop", variant: "quiet", disabled: busy, onClick: () => void stop() }));
    parts.push(play, footer(save, back));
    if (editing) {
      const d = document.createElement("div");
      d.className = "sc-danger";
      d.append(Button({ label: "Delete this loop", icon: "trash", variant: "danger", disabled: busy, onClick: () => void del() }));
      parts.push(d);
    }
    return parts;
  }

  function savingStep(): HTMLElement[] {
    return [...headline("Saving the loop…"), note(status || "Working…")];
  }

  function resultStep(): HTMLElement[] {
    const o = outcome!;
    const parts = [...headline(o.allOk ? "Loop saved" : "Saved, with problems", o.line())];
    if (played) parts.push(note(`${played.actionLine("Playing", lampName)}.`, !played.allOk));
    parts.push(memberList(o.rows(), opts.memberName));
    const f = document.createElement("div");
    f.className = "pw-footer";
    f.append(Button({ label: "Done", variant: "primary", onClick: () => opts.onDone(draft) }));
    parts.push(f);
    return parts;
  }

  // -- the per-effect sheet -----------------------------------------------------------

  function openEntry(i: number): void {
    const e = draft.entries[i];
    if (!e) return;
    const sheet = Sheet(entryName(e), { onClose: () => render() });
    sheet.body.classList.add("lp-entry-sheet");
    let looks: string[] | null = null;
    const draw = (): void => {
      const cur = draft.entries.indexOf(e);
      sheet.body.replaceChildren();
      const own = e.durationS !== eachS;
      const dur = Slider({
        label: "Plays for",
        min: 0,
        max: DURATIONS.length - 1,
        step: 1,
        value: durationIndex(e.durationS),
        format: (v) => `${durationWords(DURATIONS[v] ?? eachS)}${(DURATIONS[v] ?? eachS) === eachS ? " (like the others)" : ""}`,
        onInput: (v) => (e.durationS = DURATIONS[v] ?? eachS),
      });
      const fadeS = Math.round(e.crossfadeMs / 1000);
      const fade = Slider({
        label: "Fades in over",
        min: 0,
        max: FADE_SLIDER_MAX_S,
        step: 1,
        value: Math.min(FADE_SLIDER_MAX_S, fadeS),
        format: (v) => (v === 0 ? `The loop's (${secondsLabel(entryFadeMs(draft, { crossfadeMs: 0 }))})` : secondsLabel(v * 1000)),
        onInput: (v) => (e.crossfadeMs = Math.round(v) * 1000),
      });
      const bright = Slider({
        label: "Brightness",
        min: 0,
        max: 100,
        step: 1,
        value: Math.round(e.brightness * 100),
        format: (v) => (v === 0 ? "Leave it as it is" : `${v}%`),
        onInput: (v) => (e.brightness = v / 100),
      });
      const card = document.createElement("div");
      card.className = "pw-summary";
      card.append(dur.el, fade.el, bright.el);
      sheet.body.append(card);
      if (own) sheet.body.append(note(`Plays longer or shorter than the others (${durationWords(eachS)}).`));
      // A saved look (keypoint) of this effect, from the lamp.
      const lookCap = document.createElement("div");
      lookCap.className = "pw-section-title";
      lookCap.textContent = "Saved look";
      const lookList = document.createElement("div");
      lookList.className = "pw-list";
      const lookTile = (label: string, value: string): HTMLButtonElement => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "pw-tile";
        b.setAttribute("aria-pressed", String(e.keypoint === value));
        const t = document.createElement("span");
        t.className = "pw-tile-name";
        t.textContent = label;
        b.append(t);
        b.addEventListener("click", () => {
          e.keypoint = value;
          draw();
        });
        return b;
      };
      lookList.append(lookTile("Its own defaults", ""));
      if (looks === null) {
        const p = document.createElement("p");
        p.className = "pw-empty";
        p.textContent = onLamp(e.effectId) ? "Reading its saved looks…" : "Saved looks show once it is stored on the lamp.";
        lookList.append(p);
      } else {
        for (const k of looks) lookList.append(lookTile(k, k));
        if (looks.length === 0) {
          const p = document.createElement("p");
          p.className = "pw-empty";
          p.textContent = "No saved looks for this effect on the lamp.";
          lookList.append(p);
        }
      }
      if (!e.sceneId) sheet.body.append(lookCap, lookList);
      const moves = document.createElement("div");
      moves.className = "pw-actions";
      moves.append(
        Button({ label: "Play earlier", variant: "quiet", disabled: cur <= 0, onClick: () => move(cur, -1) }),
        Button({ label: "Play later", variant: "quiet", disabled: cur >= draft.entries.length - 1, onClick: () => move(cur, 1) }),
      );
      const rm = Button({
        label: "Take out of the loop",
        variant: "danger",
        block: true,
        onClick: () => {
          draft.entries.splice(draft.entries.indexOf(e), 1);
          sheet.close();
        },
      });
      const done = Button({ label: "Done", variant: "primary", block: true, onClick: () => sheet.close() });
      const stack = document.createElement("div");
      stack.className = "lp-sheet-stack";
      stack.append(moves, done, rm);
      sheet.body.append(stack);
    };
    const move = (from: number, by: number): void => {
      const to = from + by;
      if (to < 0 || to >= draft.entries.length) return;
      const [x] = draft.entries.splice(from, 1);
      draft.entries.splice(to, 0, x!);
      draw();
    };
    draw();
    if (!e.sceneId && onLamp(e.effectId) && c.listKeypoints) {
      void c
        .listKeypoints(0, e.effectId)
        .then((r) => {
          looks = (r.keypoints ?? []).map((k) => k.name ?? "").filter(Boolean);
        })
        .catch(() => (looks = []))
        .then(draw);
    }
  }

  // -- pickers ------------------------------------------------------------------------

  function pickerSheet(title: string, items: { id: string; name: string; hint: string }[], emptyText: string): void {
    const sheet = Sheet(title, { onClose: () => render() });
    const list = document.createElement("div");
    list.className = "pw-list";
    for (const it of items) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "pw-tile";
      const t = document.createElement("div");
      t.className = "pw-tile-text";
      const n = document.createElement("span");
      n.className = "pw-tile-name";
      n.textContent = it.name;
      const h = document.createElement("span");
      h.className = "pw-tile-hint";
      h.textContent = it.hint;
      t.append(n, h);
      b.append(t);
      b.addEventListener("click", () => {
        draft.entries.push(newEntry(it.id, eachS));
        sheet.close();
      });
      list.append(b);
    }
    if (items.length === 0) {
      const p = document.createElement("p");
      p.className = "pw-empty";
      p.textContent = emptyText;
      list.append(p);
    }
    sheet.body.append(list);
  }

  function pickStored(): void {
    pickerSheet(
      "Add from the lamp",
      (stored?.effects ?? []).map((e) => ({
        id: e.effectId,
        name: e.name || library.get(e.effectId)?.name || e.effectId,
        hint: draft.entries.some((x) => x.effectId === e.effectId) ? "Already in the loop (it can play twice)" : "Stored on the lamp",
      })),
      "Nothing is stored on this lamp yet. Add from your library instead.",
    );
  }

  function pickScene(): void {
    const sheet = Sheet("Cue a scene", { onClose: () => render() });
    const list = document.createElement("div");
    list.className = "pw-list";
    for (const sc of scenes.values()) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "pw-tile";
      const t = document.createElement("div");
      t.className = "pw-tile-text";
      const n = document.createElement("span");
      n.className = "pw-tile-name";
      n.textContent = sc.name;
      const h = document.createElement("span");
      h.className = "pw-tile-hint";
      h.textContent = `${sc.detail} · every lamp shows its own part`;
      t.append(n, h);
      b.append(t);
      b.addEventListener("click", () => {
        draft.entries.push(newSceneEntry(sc.id, eachS));
        sheet.close();
      });
      list.append(b);
    }
    if (scenes.size === 0) {
      const p = document.createElement("p");
      p.className = "pw-empty";
      p.textContent = "No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.";
      list.append(p);
    }
    sheet.body.append(list);
  }

  function pickLibrary(): void {
    const p = plan();
    pickerSheet(
      "Add from your library",
      [...library.values()]
        .filter((e) => !onLamp(e.id))
        .map((e) => ({
          id: e.id,
          name: e.name,
          hint: p.ids.includes(e.id)
            ? "Already in the loop · stored when you save"
            : p.ids.length >= p.free
              ? "Stored when you save · the lamp is full: delete a stored effect first"
              : "Stored on the lamp when you save",
        })),
      "Your library has no effects that aren't on the lamp already.",
    );
  }

  // -- actions ------------------------------------------------------------------------

  const isGroup = (): boolean => target.kind === "mesh" && typeof c.meshSend === "function";

  async function storeMissing(o: GroupOutcome | null): Promise<void> {
    const ids = plan().ids;
    const compile = opts.compile ?? loopCompile;
    for (const [n, id] of ids.entries()) {
      const fx = library.get(id)!;
      status = `Storing ${fx.name} on the lamp${isGroup() ? "s" : ""} (${n + 1} of ${ids.length})…`;
      render();
      const r = await compile(fx.source);
      if (!r.ok || !r.bytecode) throw new Error(`${fx.name} doesn't compile; fix it in the effect editor first`);
      const name = clampStoreName(fx.name);
      if (isGroup() && c.meshStoreEffect) {
        const { mesh } = await c.meshStoreEffect(id, name, r.bytecode);
        o?.add(mesh, c.meshState?.node ?? 0);
      } else {
        await c.storeEffect(id, name, r.bytecode);
      }
    }
    if (ids.length > 0) stored = normalizeStoredEffects(await c.listStoredEffects());
  }

  async function writeLoop(o: GroupOutcome | null): Promise<void> {
    status = "Writing the loop…";
    render();
    if (isGroup()) {
      const err = validateLoop(draft);
      if (err) throw new Error(err);
      for (const page of setLoopPages(draft, MESH_ENTRIES_PER_PAGE)) {
        await sendToGroup(c as GroupClient, { type: "set_loop", ...page } as unknown as ClientMessage, o!);
      }
    } else {
      await saveLoop(c, draft, ENTRIES_PER_PAGE);
    }
  }

  const lampName = (n: number): string => opts.memberName?.(n) ?? nodeLabel(n);

  async function play(): Promise<void> {
    status = "Starting it…";
    render();
    // One anchor for every lamp (~1 s ahead), so a mesh starts in step (D-712).
    const msg = loopControlMessage("play", { loopId: draft.id, ...(isGroup() ? { anchorUnixMs: Date.now() + 1000 } : {}) });
    if (isGroup()) {
      const g = c as GroupClient;
      played = new GroupOutcome();
      await sendToGroup(g, { type: "loop_control", ...msg } as unknown as ClientMessage, played);
      played.missRest(g.meshState);
    } else {
      const st = await c.loopControl(msg);
      const why = loopResultError(st.result);
      if (why) throw new Error(why);
    }
    running = true;
  }

  async function doSave(andPlay: boolean): Promise<void> {
    if (busy) return;
    draft.name = clampLoopName(draft.name);
    const err = validateLoop(draft);
    if (err) {
      status = err;
      statusErr = true;
      render();
      return;
    }
    busy = true;
    statusErr = false;
    step = "saving";
    status = "";
    render(); // waiting for the mesh can take seconds
    const o = isGroup() ? new GroupOutcome() : null;
    played = null;
    try {
      if (opts.lamp) c = await opts.lamp();
      if (o) await readyForGroup(c);
      await storeMissing(o);
      await writeLoop(o);
      if (andPlay) await play();
      const shown = await noteMissed(c as Partial<GroupClient>, o, { item: "loop", itemId: draft.id, name: draft.name });
      busy = false;
      if (shown) {
        outcome = shown;
        go("result");
      } else {
        opts.onDone(draft);
      }
    } catch (e) {
      busy = false;
      status = `Couldn't save: ${e instanceof Error ? storeErrorText(e) : String(e)}`;
      statusErr = true;
      step = "review";
      render();
    }
  }

  async function stop(): Promise<void> {
    if (busy) return;
    busy = true;
    stopping = true;
    render();
    try {
      if (opts.lamp) c = await opts.lamp();
      const msg = loopControlMessage("stop");
      let said = "Stopped. The lamp stays on the effect it was showing.";
      let missed = false;
      if (isGroup()) {
        const g = c as GroupClient;
        const o = new GroupOutcome();
        await sendToGroup(g, { type: "loop_control", ...msg } as unknown as ClientMessage, o);
        o.missRest(g.meshState);
        said = `${o.actionLine("Stopped", lampName)}. They stay on the effect they were showing.`;
        missed = !o.allOk;
      } else await c.loopControl(msg);
      running = false;
      status = said;
      statusErr = missed;
    } catch (e) {
      status = `Couldn't stop it: ${storeErrorText(e)}`;
      statusErr = true;
    } finally {
      busy = false;
      stopping = false;
      render();
    }
  }

  async function del(): Promise<void> {
    const ok = await confirmDialog({
      title: "Delete this loop?",
      message: `“${draft.name || "This loop"}” is removed from the lamp${isGroup() ? "s" : ""}. Schedule times that play it stop doing anything. The effects stay stored.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    busy = true;
    render();
    try {
      if (opts.lamp) c = await opts.lamp();
      const o = isGroup() ? new GroupOutcome() : null;
      if (o) await sendToGroup(c as GroupClient, { type: "delete_loop", id: draft.id } as unknown as ClientMessage, o);
      else {
        const st = await c.deleteLoop({ id: draft.id });
        const why = loopResultError(st.result);
        if (why && st.result !== "not_found") throw new Error(why);
      }
      await noteMissed(c as Partial<GroupClient>, o, { item: "loop", itemId: draft.id, name: draft.name, deleted: true });
      busy = false;
      opts.onDone(null);
    } catch (e) {
      busy = false;
      status = `Couldn't delete it: ${storeErrorText(e)}`;
      statusErr = true;
      render();
    }
  }

  function render(): void {
    if (destroyed) return;
    let parts: HTMLElement[];
    switch (step) {
      case "timing":
        parts = timingStep();
        break;
      case "order":
        parts = orderStep();
        break;
      case "review":
        parts = reviewStep();
        break;
      case "saving":
        parts = savingStep();
        break;
      case "result":
        parts = resultStep();
        break;
      default:
        parts = effectsStep();
    }
    el.replaceChildren(...parts);
  }

  render();
  void (async () => {
    const [st, lib, run, scs] = await Promise.all([
      c.listStoredEffects().then(normalizeStoredEffects).catch(() => normalizeStoredEffects({ effects: [], capacity: STORE_CAPACITY })),
      (opts.library ?? loopLibrary)().catch(() => [] as LibraryEffect[]),
      c.getLoops(0).catch(() => null),
      hasScenes() ? (opts.scenes ?? loopScenes)().catch(() => [] as LoopScene[]) : Promise.resolve([] as LoopScene[]),
    ]);
    stored = st;
    for (const sc of scs) scenes.set(sc.id, sc);
    for (const e of lib) library.set(e.id, e);
    running = editing && run?.now.loopId === draft.id;
    render();
  })();

  return {
    el,
    destroy: () => {
      destroyed = true;
    },
  };
}

/** Per-fixture answers to a group write: "Hall 2 · Effect store full". */
export function memberList(rows: MemberOutcome[], name: (node: number) => string = (n) => `Fixture ${n.toString(16)}`): HTMLElement {
  const list = document.createElement("div");
  list.className = "pw-list lp-members";
  for (const r of rows) {
    const row = document.createElement("div");
    row.className = "lp-member";
    row.dataset["ok"] = String(r.ok);
    const n = document.createElement("span");
    n.className = "pw-tile-name";
    n.textContent = r.name ?? name(r.node);
    const t = document.createElement("span");
    t.className = "pw-tile-hint";
    t.textContent = r.text;
    row.append(n, t);
    list.append(row);
  }
  return list;
}

/** The builder in its own sheet (from the schedule flow's "New loop…"). `onDone` gets the
 * saved loop, or null when the sheet was closed without saving. */
export function openLoopBuilderSheet(opts: LoopBuilderOpts): void {
  let finished = false;
  const sheet = Sheet(opts.loop ? "Edit loop" : "New loop", {
    onClose: () => {
      b.destroy();
      if (!finished) {
        finished = true;
        opts.onDone(null);
      }
    },
  });
  sheet.body.classList.add("lp-sheet");
  const b = LoopBuilder({
    ...opts,
    onDone: (l) => {
      if (finished) return;
      finished = true;
      opts.onDone(l);
      sheet.close();
    },
  });
  sheet.body.append(b.el);
}
