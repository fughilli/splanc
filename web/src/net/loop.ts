/**
 * Loop mode, app side (firmware feature "loop", docs/design/loop-mode.md): a named
 * playlist of stored effects the lamp cues and crossfades through by itself. The
 * set_loop / delete_loop / get_loops / loop_control -> loop_state types, the loop <->
 * wire mapping, paging, validation, and the words and timeline the app shows.
 *
 * A loop's position is a pure function of time since its anchor (D-712), a manual effect
 * change pauses it for 15 min (D-713), and a lamp's effect store holds 16 effects (D-714).
 *
 * Pure (no DOM): used by the loop builder, the schedule screen and the device sheet.
 */

import { secondsLabel } from "./schedule";

/** One entry: a stored effect, how long it shows, and its incoming fade. */
export interface LoopEntry {
  /** A stored effect id (the effect store), <= 64 bytes. */
  effectId: string;
  /** Time on screen, from the start of its fade to the next entry's: 10..86400 s. */
  durationS: number;
  /** Its incoming fade (ms); 0 = the loop's. At most half the entry. */
  crossfadeMs: number;
  /** A saved keypoint of the effect to recall when it loads ("" = none). */
  keypoint: string;
  /** Inline uniform overrides (at most 6), after the keypoint. */
  uniforms: { slot: number; value: number[] }[];
  /** 0..1; 0 = leave the brightness alone. */
  brightness: number;
  /** Feature "mesh_scenes": cue this stored scene instead of `effectId` (each lamp shows
   * its own entry, with the scene's transition). Absent / "" = an effect entry. */
  sceneId?: string;
}

export interface Loop {
  /** 1..255, unique per lamp. */
  id: number;
  /** <= 24 bytes. */
  name: string;
  entries: LoopEntry[];
  /** The fade for entries that don't set one (ms; 0 = 3000). */
  crossfadeMs: number;
  /** 0 linear, 1 ease (default), 2 ease in, 3 ease out. */
  curve: number;
  /** 0 RGB, 1 HSV. */
  colorMode: number;
  shuffle: boolean;
  seed: number;
}

export interface LoopSummary {
  id: number;
  name: string;
  nEntries: number;
  /** One cycle, seconds. */
  cycleS: number;
  /** Entries whose effect isn't in the store. */
  missing: number;
}

export type LoopPauseKind = "none" | "manual" | "visitor" | "live" | "held";
export type LoopSourceKind = "none" | "schedule" | "control";
export type LoopResult = "ok" | "full" | "bad_loop" | "storage" | "not_found";
export type LoopEventKind = "none" | "entry" | "started" | "stopped" | "paused" | "resumed";

/** The run right now (loop_id 0 = none). */
export interface LoopNow {
  loopId: number;
  entryIndex: number;
  nEntries: number;
  effectId: string;
  showingDeck: number;
  endsInMs: number;
  paused: LoopPauseKind;
  resumeInS: number;
  anchorUnixMs: number;
  source: LoopSourceKind;
  onUptime: boolean;
  cycle: number;
}

export interface LoopState {
  loops: LoopSummary[];
  /** get_loops{loop_id}: that loop with a page of its entries (from entryOffset). */
  loop: Loop | null;
  entryOffset: number;
  now: LoopNow;
  missing: string[];
  fired: number;
  skipped: number;
  result: LoopResult;
  event: LoopEventKind;
  capacity: number;
  maxEntries: number;
}

/** Limits (firmware/schedule/src/loops.rs). */
export const MAX_LOOPS = 4;
export const MAX_ENTRIES = 16;
export const MIN_DURATION_S = 10;
export const MAX_DURATION_S = 86_400;
export const MAX_LOOP_FADE_MS = 600_000;
export const DEFAULT_LOOP_FADE_MS = 3000;
export const MAX_LOOP_NAME_BYTES = 24;
export const MAX_KEYPOINT_BYTES = 32;
export const MAX_INLINE_UNIFORMS = 6;
export const MAX_EFFECT_ID_BYTES = 64;
/** LoopEntry.scene_id: a scene id (firmware loops.rs / scenes.rs MAX_ID). */
export const MAX_SCENE_ID_BYTES = 24;
/** Entries per set_loop page on a direct connection (the lamp's own page size). */
export const ENTRIES_PER_PAGE = 8;
/** Entries per set_loop page through mesh_send (one ~160-byte mesh packet). */
export const MESH_ENTRIES_PER_PAGE = 1;
/** A manual change pauses a loop for this long (D-713). */
export const MANUAL_PAUSE_S = 15 * 60;
/** The effect store's size on current firmware (D-714); the lamp reports its own. */
export const STORE_CAPACITY = 16;

// ---- wire --------------------------------------------------------------------------

/** proto LoopEntry as proto3 JSON. */
export interface LoopEntryWire {
  effectId?: string;
  durationS?: number;
  crossfadeMs?: number;
  keypoint?: string;
  uniforms?: { slot?: number; value?: number[] }[];
  brightness?: number;
  sceneId?: string;
}

export interface LoopWire {
  id?: number;
  name?: string;
  entries?: LoopEntryWire[];
  crossfadeMs?: number;
  curve?: number;
  colorMode?: number;
  shuffle?: boolean;
  seed?: number;
}

export interface SetLoopMessage {
  type: "set_loop";
  loop?: LoopWire;
  replaceAll?: boolean;
  more?: boolean;
  entryOffset?: number;
}

export interface DeleteLoopMessage {
  type: "delete_loop";
  id?: number;
  all?: boolean;
}

export interface GetLoopsMessage {
  type: "get_loops";
  loopId?: number;
  entryOffset?: number;
}

export type LoopAction = "play" | "stop" | "skip" | "pause" | "resume";

export interface LoopControlMessage {
  type: "loop_control";
  action?: string;
  loopId?: number;
  anchorUnixMs?: number | string;
  applyAtMs?: number;
  crossfadeMs?: number;
}

/** proto LoopState as decoded (int64 as strings, enums as names). */
export interface LoopStateMessage {
  type: "loop_state";
  loops?: { id?: number; name?: string; nEntries?: number; cycleS?: number; missing?: number }[];
  loop?: LoopWire;
  entryOffset?: number;
  now?: {
    loopId?: number;
    entryIndex?: number;
    nEntries?: number;
    effectId?: string;
    showingDeck?: number;
    endsInMs?: number;
    paused?: string | number;
    resumeInS?: number;
    anchorUnixMs?: string | number;
    source?: string | number;
    onUptime?: boolean;
    cycle?: number;
  };
  missing?: string[];
  fired?: number;
  skipped?: number;
  result?: string | number;
  event?: string | number;
  capacity?: number;
  maxEntries?: number;
}

const PAUSES: LoopPauseKind[] = ["none", "manual", "visitor", "live", "held"];
const SOURCES: LoopSourceKind[] = ["none", "schedule", "control"];
const RESULTS: LoopResult[] = ["ok", "full", "bad_loop", "storage", "not_found"];
const EVENTS: LoopEventKind[] = ["none", "entry", "started", "stopped", "paused", "resumed"];
const ACTION_ENUM: Record<LoopAction, string> = {
  play: "LOOP_ACTION_PLAY",
  stop: "LOOP_ACTION_STOP",
  skip: "LOOP_ACTION_SKIP",
  pause: "LOOP_ACTION_PAUSE",
  resume: "LOOP_ACTION_RESUME",
};

function enumPick<T extends string>(v: string | number | undefined, names: readonly T[], prefix: string): T {
  if (typeof v === "number") return names[v] ?? names[0]!;
  if (typeof v !== "string") return names[0]!;
  const short = (v.startsWith(prefix) ? v.slice(prefix.length) : v).toLowerCase();
  return (names as readonly string[]).includes(short) ? (short as T) : names[0]!;
}

function num(v: string | number | undefined): number {
  const n = typeof v === "string" ? Number(v) : (v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export function entryToWire(e: LoopEntry): LoopEntryWire {
  const w: LoopEntryWire = { effectId: e.sceneId ? "" : e.effectId, durationS: Math.round(e.durationS) };
  if (e.sceneId) w.sceneId = e.sceneId;
  if (e.crossfadeMs > 0) w.crossfadeMs = Math.round(e.crossfadeMs);
  if (e.keypoint) w.keypoint = e.keypoint;
  if (e.uniforms.length > 0) w.uniforms = e.uniforms.map((u) => ({ slot: u.slot, value: [...u.value] }));
  if (e.brightness > 0) w.brightness = e.brightness;
  return w;
}

export function entryFromWire(w: LoopEntryWire): LoopEntry {
  return {
    effectId: w.effectId ?? "",
    durationS: w.durationS ?? 0,
    crossfadeMs: w.crossfadeMs ?? 0,
    keypoint: w.keypoint ?? "",
    uniforms: (w.uniforms ?? []).map((u) => ({ slot: u.slot ?? 0, value: [...(u.value ?? [])] })),
    brightness: w.brightness ?? 0,
    ...(w.sceneId ? { sceneId: w.sceneId } : {}),
  };
}

/** A new entry that cues stored scene `sceneId` (feature "mesh_scenes"). */
export function newSceneEntry(sceneId: string, durationS: number): LoopEntry {
  return { ...newEntry("", durationS), sceneId };
}

/** The loop's header fields (no entries) as wire. */
function headerToWire(l: Loop): LoopWire {
  return {
    id: l.id,
    name: l.name,
    crossfadeMs: l.crossfadeMs,
    curve: l.curve,
    colorMode: l.colorMode,
    shuffle: l.shuffle,
    seed: l.seed >>> 0,
  };
}

export function loopToWire(l: Loop): LoopWire {
  return { ...headerToWire(l), entries: l.entries.map(entryToWire) };
}

export function loopFromWire(w: LoopWire): Loop {
  return {
    id: w.id ?? 0,
    name: w.name ?? "",
    entries: (w.entries ?? []).map(entryFromWire),
    crossfadeMs: w.crossfadeMs ?? 0,
    curve: w.curve ?? 0,
    colorMode: w.colorMode ?? 0,
    shuffle: w.shuffle ?? false,
    seed: (w.seed ?? 0) >>> 0,
  };
}

export const NO_LOOP_NOW: LoopNow = {
  loopId: 0,
  entryIndex: 0,
  nEntries: 0,
  effectId: "",
  showingDeck: 0,
  endsInMs: 0,
  paused: "none",
  resumeInS: 0,
  anchorUnixMs: 0,
  source: "none",
  onUptime: false,
  cycle: 0,
};

export function flatLoopNow(n: LoopStateMessage["now"] | undefined): LoopNow {
  if (!n) return { ...NO_LOOP_NOW };
  return {
    loopId: n.loopId ?? 0,
    entryIndex: n.entryIndex ?? 0,
    nEntries: n.nEntries ?? 0,
    effectId: n.effectId ?? "",
    showingDeck: n.showingDeck ?? 0,
    endsInMs: n.endsInMs ?? 0,
    paused: enumPick(n.paused, PAUSES, "LOOP_PAUSE_"),
    resumeInS: n.resumeInS ?? 0,
    anchorUnixMs: num(n.anchorUnixMs),
    source: enumPick(n.source, SOURCES, "LOOP_SOURCE_"),
    onUptime: n.onUptime ?? false,
    cycle: n.cycle ?? 0,
  };
}

export function flatLoopState(m: Partial<LoopStateMessage>): LoopState {
  return {
    loops: (m.loops ?? []).map((s) => ({
      id: s.id ?? 0,
      name: s.name ?? "",
      nEntries: s.nEntries ?? 0,
      cycleS: s.cycleS ?? 0,
      missing: s.missing ?? 0,
    })),
    loop: m.loop && (m.loop.id ?? 0) > 0 ? loopFromWire(m.loop) : null,
    entryOffset: m.entryOffset ?? 0,
    now: flatLoopNow(m.now),
    missing: [...(m.missing ?? [])],
    fired: m.fired ?? 0,
    skipped: m.skipped ?? 0,
    result: enumPick(m.result, RESULTS, "LOOP_RESULT_"),
    event: enumPick(m.event, EVENTS, "LOOP_EVENT_"),
    capacity: m.capacity || MAX_LOOPS,
    maxEntries: m.maxEntries || MAX_ENTRIES,
  };
}

/** The set_loop frames that write `l`: the first carries the header and the first page of
 * entries, each later one the next page at its offset; all but the last have `more`. */
export function setLoopPages(l: Loop, perPage = ENTRIES_PER_PAGE): Omit<SetLoopMessage, "type">[] {
  const n = Math.max(1, Math.floor(perPage));
  const pages: Omit<SetLoopMessage, "type">[] = [];
  for (let off = 0; off < Math.max(1, l.entries.length); off += n) {
    const entries = l.entries.slice(off, off + n).map(entryToWire);
    const loop: LoopWire = off === 0 ? { ...headerToWire(l), entries } : { id: l.id, entries };
    pages.push({ loop, ...(off > 0 ? { entryOffset: off } : {}) });
  }
  for (let i = 0; i < pages.length - 1; i++) pages[i]!.more = true;
  return pages;
}

/** The loop_control message for an action (play needs `loopId`). */
export function loopControlMessage(
  action: LoopAction,
  o: { loopId?: number; anchorUnixMs?: number; applyAtMs?: number; crossfadeMs?: number } = {},
): Omit<LoopControlMessage, "type"> {
  return {
    action: ACTION_ENUM[action],
    ...(o.loopId ? { loopId: o.loopId } : {}),
    ...(o.anchorUnixMs !== undefined ? { anchorUnixMs: String(Math.round(o.anchorUnixMs)) } : {}),
    ...(o.applyAtMs !== undefined ? { applyAtMs: Math.max(0, Math.round(o.applyAtMs)) >>> 0 } : {}),
    ...(o.crossfadeMs ? { crossfadeMs: Math.round(o.crossfadeMs) } : {}),
  };
}

// ---- the client side ---------------------------------------------------------------

/** The lamp keeps loops. */
export function deviceHasLoops(welcome: { features?: string[] } | null | undefined): boolean {
  return (welcome?.features ?? []).includes("loop");
}

/** What the loop helpers need from a client (net/client.ts). */
export interface LoopClient {
  getLoops(loopId?: number, entryOffset?: number): Promise<LoopState>;
  setLoop(req: Omit<SetLoopMessage, "type">): Promise<LoopState>;
  deleteLoop(req: Omit<DeleteLoopMessage, "type">): Promise<LoopState>;
  loopControl(req: Omit<LoopControlMessage, "type">): Promise<LoopState>;
}

/** One loop with all its entries (the lamp sends 8 a page). Null when it is gone. */
export async function readLoop(c: Pick<LoopClient, "getLoops">, id: number): Promise<Loop | null> {
  const first = await c.getLoops(id, 0);
  if (!first.loop) return null;
  const loop = first.loop;
  const total = first.loops.find((s) => s.id === id)?.nEntries ?? loop.entries.length;
  for (let guard = 0; loop.entries.length < total && guard < MAX_ENTRIES; guard++) {
    const page = await c.getLoops(id, loop.entries.length);
    if (!page.loop || page.loop.entries.length === 0) break;
    loop.entries.push(...page.loop.entries);
  }
  return loop;
}

/** Why a set / delete / control was refused, in words (null when it was taken). */
export function loopResultError(r: LoopResult): string | null {
  switch (r) {
    case "ok":
      return null;
    case "full":
      return `the lamp already holds ${MAX_LOOPS} loops; delete one first`;
    case "bad_loop":
      return "the lamp refused the loop (out of range)";
    case "storage":
      return "the lamp couldn't store its loops";
    case "not_found":
      return "no such loop on the lamp";
  }
}

/** Write a whole loop (paged); throws with the lamp's reason when refused. */
export async function saveLoop(c: Pick<LoopClient, "setLoop">, l: Loop, perPage = ENTRIES_PER_PAGE): Promise<LoopState> {
  const err = validateLoop(l);
  if (err) throw new Error(err);
  let st: LoopState | null = null;
  for (const page of setLoopPages(l, perPage)) {
    st = await c.setLoop(page);
    const why = loopResultError(st.result);
    if (why) throw new Error(why);
  }
  return st!;
}

/** The lowest loop id not in use (0 = none free). */
export function nextLoopId(loops: readonly { id: number }[]): number {
  const used = new Set(loops.map((l) => l.id));
  for (let i = 1; i <= 255; i++) if (!used.has(i)) return i;
  return 0;
}

/** A shuffle seed (the app picks it once, when it creates the loop). */
export function newSeed(rand: () => number = Math.random): number {
  return Math.floor(rand() * 0xffff_ffff) >>> 0 || 1;
}

/** A new, empty loop: 5 min per effect, 5 s fades, eased, in order. */
export function newLoop(id: number, name = ""): Loop {
  return { id, name, entries: [], crossfadeMs: 5000, curve: 1, colorMode: 0, shuffle: false, seed: newSeed() };
}

export function newEntry(effectId: string, durationS: number): LoopEntry {
  return { effectId, durationS, crossfadeMs: 0, keypoint: "", uniforms: [], brightness: 0 };
}

const utf8Len = (s: string): number => new TextEncoder().encode(s).length;

/** Cut a loop name to the lamp's 24 bytes without splitting a character. */
export function clampLoopName(s: string): string {
  let out = s.trim();
  while (utf8Len(out) > MAX_LOOP_NAME_BYTES) out = [...out].slice(0, -1).join("");
  return out;
}

/** The fade an entry actually gets (ms). */
export function entryFadeMs(l: Pick<Loop, "crossfadeMs">, e: Pick<LoopEntry, "crossfadeMs">): number {
  if (e.crossfadeMs > 0) return e.crossfadeMs;
  return l.crossfadeMs > 0 ? l.crossfadeMs : DEFAULT_LOOP_FADE_MS;
}

/** One cycle, seconds. */
export function cycleSeconds(l: Pick<Loop, "entries">): number {
  return l.entries.reduce((s, e) => s + e.durationS, 0);
}

/** Why the lamp would refuse this loop (null = fine). */
export function validateLoop(l: Loop): string | null {
  if (!Number.isInteger(l.id) || l.id < 1 || l.id > 255) return "loop id must be 1..255";
  if (utf8Len(l.name) > MAX_LOOP_NAME_BYTES) return `the name is longer than ${MAX_LOOP_NAME_BYTES} bytes`;
  if (l.entries.length === 0) return "add at least one effect";
  if (l.entries.length > MAX_ENTRIES) return `a loop holds at most ${MAX_ENTRIES} effects`;
  if (l.crossfadeMs < 0 || l.crossfadeMs > MAX_LOOP_FADE_MS) return "the crossfade must be 0..10 min";
  for (const [i, e] of l.entries.entries()) {
    const n = `effect ${i + 1}`;
    if (e.sceneId) {
      if (utf8Len(e.sceneId) > MAX_SCENE_ID_BYTES) return `${n}'s scene id is too long`;
    } else {
      if (!e.effectId) return `${n} has no effect`;
      if (utf8Len(e.effectId) > MAX_EFFECT_ID_BYTES) return `${n}'s id is too long`;
    }
    if (!Number.isInteger(e.durationS) || e.durationS < MIN_DURATION_S || e.durationS > MAX_DURATION_S) {
      return `${n} must play for 10 s to 24 h`;
    }
    if (e.crossfadeMs < 0 || e.crossfadeMs > MAX_LOOP_FADE_MS) return `${n}'s crossfade must be 0..10 min`;
    if (entryFadeMs(l, e) > (e.durationS * 1000) / 2) {
      return `${n}'s crossfade is longer than half its time; shorten the fade or play it longer`;
    }
    if (utf8Len(e.keypoint) > MAX_KEYPOINT_BYTES) return `${n}'s saved look name is too long`;
    if (e.uniforms.length > MAX_INLINE_UNIFORMS) return `${n} has more than ${MAX_INLINE_UNIFORMS} control overrides`;
    if (!(e.brightness >= 0 && e.brightness <= 1)) return `${n}'s brightness must be 0..100%`;
  }
  return null;
}

/** The longest fade every entry of a loop playing `durationS` each allows (ms). */
export function maxFadeFor(durationS: number): number {
  return Math.min(MAX_LOOP_FADE_MS, Math.floor((durationS * 1000) / 2));
}

// ---- words ---------------------------------------------------------------------------

/** "45 s", "4 min", "1 h 30 min", "2 h". */
export function durationWords(s: number): string {
  const a = Math.max(0, Math.round(s));
  if (a < 60) return `${a} s`;
  if (a < 3600) return a % 60 === 0 ? `${a / 60} min` : `${Math.floor(a / 60)} min ${a % 60} s`;
  const h = Math.floor(a / 3600);
  const m = Math.round((a % 3600) / 60);
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** "2:41", "1:05:00". */
export function clockWords(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** "5 effects, 4 min each, 5 s fades" (or "…, a 20 min cycle" when the times differ). */
export function loopDetail(l: Pick<Loop, "entries" | "crossfadeMs" | "shuffle">): string {
  const n = l.entries.length;
  if (n === 0) return "No effects yet";
  const parts = [`${n} effect${n === 1 ? "" : "s"}`];
  const d = l.entries[0]!.durationS;
  if (n === 1) parts.push(`plays ${durationWords(d)} at a time`);
  else if (l.entries.every((e) => e.durationS === d)) parts.push(`${durationWords(d)} each`);
  else parts.push(`a ${durationWords(cycleSeconds(l))} cycle`);
  if (n > 1) {
    const f = entryFadeMs(l, { crossfadeMs: 0 });
    parts.push(f > 0 ? `${secondsLabel(f)} fades` : "cuts");
  }
  if (l.shuffle && n > 2) parts.push("shuffled");
  return parts.join(", ");
}

/** The same from a summary (no entries read yet): "5 effects, a 20 min cycle". */
export function summaryDetail(s: LoopSummary): string {
  const n = s.nEntries;
  const base = `${n} effect${n === 1 ? "" : "s"}, a ${durationWords(s.cycleS)} cycle`;
  return s.missing > 0 ? `${base} · ${s.missing} not on the lamp` : base;
}

/** Why the loop isn't stepping, for the owner. */
export function pauseWords(now: Pick<LoopNow, "paused" | "resumeInS">): string {
  switch (now.paused) {
    case "manual":
      return now.resumeInS > 0
        ? `Paused because the effect was changed · back to the loop in ${durationWords(Math.ceil(now.resumeInS / 60) * 60)}`
        : "Paused because the effect was changed";
    case "visitor":
      return "Paused while a visitor plays · back after they leave";
    case "live":
      return "Paused for a live show · back at the next change";
    case "held":
      return "Paused · stays on this effect until you resume";
    default:
      return "";
  }
}

/** The device-sheet line: "Looping Evening · 3/5 Embers · next in 2:41". */
export function loopNowLine(
  now: LoopNow,
  loopName: string,
  effectName: (id: string) => string | undefined = () => undefined,
): string {
  if (now.loopId === 0) return "No loop playing";
  const name = loopName || `Loop ${now.loopId}`;
  const fx = effectName(now.effectId) ?? now.effectId;
  const pos = now.nEntries > 0 ? `${now.entryIndex + 1}/${now.nEntries} ${fx}` : fx;
  const tail = now.paused !== "none" ? "paused" : now.nEntries > 1 ? `next in ${clockWords(now.endsInMs)}` : "";
  return [`Looping ${name}`, pos, tail].filter(Boolean).join(" · ");
}

/** "11 of 16 used · 5 free". */
export function storeLine(used: number, capacity: number): string {
  const cap = capacity > 0 ? capacity : STORE_CAPACITY;
  const free = Math.max(0, cap - used);
  return `${used} of ${cap} used · ${free} free`;
}

// ---- the preview timeline ----------------------------------------------------------

/** One entry on the timeline strip, as fractions of the cycle. */
export interface TimelineSegment {
  index: number;
  effectId: string;
  /** A scene entry's scene (net/scenes.ts); absent for an effect. */
  sceneId?: string;
  /** Where it starts (its incoming fade starts here) and its width. */
  start: number;
  width: number;
  /** Its incoming fade's width (overlapping the previous entry). */
  fade: number;
}

export function timeline(l: Pick<Loop, "entries" | "crossfadeMs">): TimelineSegment[] {
  const total = cycleSeconds(l);
  if (total <= 0) return [];
  let t = 0;
  return l.entries.map((e, index) => {
    const seg = {
      index,
      effectId: e.effectId,
      ...(e.sceneId ? { sceneId: e.sceneId } : {}),
      start: t / total,
      width: e.durationS / total,
      fade: l.entries.length > 1 ? Math.min(entryFadeMs(l, e) / 1000, e.durationS / 2) / total : 0,
    };
    t += e.durationS;
    return seg;
  });
}
