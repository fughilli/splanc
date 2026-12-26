/**
 * Loops and the effect store through the bridge (docs/design/loop-mode.md, the "loop" and
 * "effect_store" features): the MCP list_stored_effects / list_loops / set_loop /
 * delete_loop / play_loop tools' input parsing and views, and set_schedule's loop action
 * ("play loop X from 18:00 until 23:00" = two rules sharing one block).
 *
 * The wire mapping, paging and validation are the app's, web/src/net/loop.ts.
 */

import {
  DEFAULT_LOOP_FADE_MS,
  clampLoopName,
  cycleSeconds,
  durationWords,
  loopNowLine,
  newSeed,
  validateLoop,
  type Loop,
  type LoopEntry,
  type LoopNow,
  type LoopState,
} from "../../web/src/net/loop";
import type { RuleAction, ScheduleRule } from "../../web/src/net/schedule";
import { minuteFromInput, ruleFromInput, type RuleInput } from "./wallSchedule";

/** A loop entry as a tool takes it: a stored effect (effect_id) or one to store first
 * (library_id / source), seconds. */
export interface LoopEntryInput {
  effect_id?: string | undefined;
  library_id?: string | undefined;
  source?: string | undefined;
  duration_s: number;
  crossfade_s?: number | undefined;
  keypoint?: string | undefined;
  brightness?: number | undefined;
  /** A saved scene instead of an effect (firmware with mesh_scenes): each lamp plays its own entry. */
  scene_id?: string | undefined;
}

export interface LoopInput {
  id?: number | undefined;
  name?: string | undefined;
  entries: LoopEntryInput[];
  crossfade_s?: number | undefined;
  shuffle?: boolean | undefined;
}

const ms = (s: number | undefined): number => Math.round((s ?? 0) * 1000);

/** A tool's loop -> a Loop (entries already resolved to stored effect ids, in `ids`).
 * Throws with the lamp's own words when it would be refused. */
export function loopFromInput(l: LoopInput, id: number, ids: readonly string[], seed = newSeed()): Loop {
  const entries: LoopEntry[] = l.entries.map((e, i) => ({
    effectId: ids[i] ?? e.effect_id ?? "",
    durationS: Math.round(e.duration_s),
    crossfadeMs: ms(e.crossfade_s),
    keypoint: e.keypoint ?? "",
    uniforms: [],
    brightness: e.brightness ?? 0,
    ...(e.scene_id ? { sceneId: e.scene_id } : {}),
  }));
  const loop: Loop = {
    id,
    name: clampLoopName(l.name ?? ""),
    entries,
    crossfadeMs: l.crossfade_s === undefined ? 5000 : ms(l.crossfade_s),
    curve: 1,
    colorMode: 0,
    shuffle: l.shuffle ?? false,
    seed,
  };
  const err = validateLoop(loop);
  if (err) throw new Error(err);
  return loop;
}

/** The lowest free loop id, or the one asked for. */
export function pickLoopId(asked: number | undefined, used: readonly number[]): number {
  if (asked !== undefined) return asked;
  for (let i = 1; i <= 255; i++) if (!used.includes(i)) return i;
  return 0;
}

export function loopView(l: Loop): Record<string, unknown> {
  return {
    id: l.id,
    name: l.name,
    entries: l.entries.map((e) => ({
      effect_id: e.effectId,
      duration_s: e.durationS,
      ...(e.crossfadeMs > 0 ? { crossfade_s: e.crossfadeMs / 1000 } : {}),
      ...(e.keypoint ? { keypoint: e.keypoint } : {}),
      ...(e.brightness > 0 ? { brightness: e.brightness } : {}),
    })),
    crossfade_s: (l.crossfadeMs || DEFAULT_LOOP_FADE_MS) / 1000,
    shuffle: l.shuffle,
    cycle: durationWords(cycleSeconds(l)),
  };
}

export function nowView(n: LoopNow, name?: string): Record<string, unknown> {
  if (n.loopId === 0) return { running: false };
  return {
    running: true,
    loop_id: n.loopId,
    entry: n.entryIndex + 1,
    of: n.nEntries,
    effect_id: n.effectId,
    next_in_s: Math.round(n.endsInMs / 1000),
    paused: n.paused,
    ...(n.paused !== "none" && n.resumeInS > 0 ? { resumes_in_s: n.resumeInS } : {}),
    summary: loopNowLine(n, name ?? ""),
  };
}

/** list_loops: the lamp's loops, each with its entries, the run and missing effects. */
export function loopsView(st: LoopState, loops: readonly Loop[]): Record<string, unknown> {
  const names = new Map(st.loops.map((s) => [s.id, s.name] as const));
  return {
    loops: loops.map((l) => ({
      ...loopView(l),
      missing_effects: st.loops.find((s) => s.id === l.id)?.missing ?? 0,
    })),
    now: nowView(st.now, names.get(st.now.loopId)),
    ...(st.missing.length > 0 ? { missing_effects: st.missing } : {}),
    capacity: st.capacity,
  };
}

/** The ids a set_loop would change on the lamp (an existing loop: ask first). */
export function loopOverwrites(existing: readonly { id: number; name: string }[], id: number): { id: number; name: string }[] {
  return existing.filter((l) => l.id === id);
}

// ---- set_schedule's loop action ------------------------------------------------------

/** The loop action as a tool takes it. */
export interface LoopRuleInput extends Omit<RuleInput, "action"> {
  action: { type: "loop"; loop_id: number; until?: string | undefined; power?: boolean | undefined };
}

/** A loop rule -> its start rule and, with `until`, the stop rule at that time, both in
 * one block (the app shows them as one "time block"). `block` is the block id to use. */
export function loopRules(r: LoopRuleInput, block: number): ScheduleRule[] {
  const { action, ...rest } = r;
  // The start rule's timing parsed like any rule (a placeholder action, replaced below).
  const base = ruleFromInput({ ...rest, action: { type: "trigger", name: "loop" } } as RuleInput);
  const power = action.power ?? false;
  const start: ScheduleRule = {
    ...base,
    action: { kind: "loop", loopId: action.loop_id, stop: false, power, thenEffectId: "" } as RuleAction,
  };
  if (action.until === undefined) return [start];
  const stop: ScheduleRule = {
    ...base,
    id: 0,
    label: base.label,
    when: "time",
    minuteOfDay: minuteFromInput(action.until),
    offsetMin: 0,
    action: { kind: "loop", loopId: action.loop_id, stop: true, power, thenEffectId: "" } as RuleAction,
  };
  // Until a time earlier than the start: the stop is the next day's (the same days moved
  // on by one), as the app writes it.
  if (start.when === "time" && stop.minuteOfDay <= start.minuteOfDay && start.daysMask !== 0) {
    stop.daysMask = ((start.daysMask << 1) | (start.daysMask >> 6)) & 0x7f;
  }
  return [
    { ...start, block },
    { ...stop, block },
  ];
}

/** A block id no rule on the lamp uses (1..0xffff). */
export function freeBlock(rules: readonly { block?: number }[]): number {
  const used = new Set(rules.map((r) => r.block ?? 0));
  for (let b = 1; b <= 0xffff; b++) if (!used.has(b)) return b;
  return 0;
}

/** One anchor for a loop played on several lamps (they show the same entry at the same
 * moment): `leadMs` from now, on the shared wall clock. */
export function sharedAnchor(nowMs = Date.now(), leadMs = 1000): number {
  return Math.round(nowMs + leadMs);
}
