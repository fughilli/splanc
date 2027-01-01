/**
 * Loop mode screens on the fake DOM: the schedule's "Play a loop" steps (a block of two
 * rules), the loop builder (the store limit, library effects stored before the loop is
 * written), the group schedule through the mesh (per-fixture results), and the device
 * sheet's loop card.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import type { Router } from "../src/ui/app/router";
import type { ScheduleRule, ScheduleState } from "../src/net/schedule";
import { flatLoopState, loopFromWire, type Loop, type LoopState, type SetLoopMessage } from "../src/net/loop";
import { type FakeDomHandle, asFake, installFakeDom, textOf, typeInto } from "./fakeDom";
import { all, button, clearOverlays, settle, toasts } from "./deviceFakes";

function sched(rules: ScheduleRule[]): ScheduleState {
  return {
    rules,
    page: 0,
    pages: 1,
    count: rules.length,
    capacity: 24,
    clockValid: true,
    hasLocation: false,
    nextFireUnixMs: 0,
    nextRuleId: 0,
    fired: 0,
    skipped: 0,
    lastFiredId: 0,
    lastFiredUnixMs: 0,
    lastSkippedId: 0,
    lastSkip: "none",
    holdS: 0,
    result: "ok",
  };
}

const EVENING = { id: 2, name: "Evening", nEntries: 3, cycleS: 720, missing: 0 };

/** A lamp with schedules, loops and an effect store (optionally in a mesh). */
class Lamp {
  isConnected = true;
  readonly url = "wss://hall.local/ws";
  welcome: { features: string[]; deviceName: string } = { features: ["schedule", "loop", "effect_store"], deviceName: "Hall" };
  rules: ScheduleRule[] = [];
  scheduleWrites: { rules?: unknown[] }[] = [];
  loopPages: Omit<SetLoopMessage, "type">[] = [];
  stores: string[] = [];
  order: string[] = [];
  stored = Array.from({ length: 14 }, (_, i) => ({ effectId: `fx-${i}`, name: `Stored ${i}` }));
  meshAll = false;
  meshState: unknown = null;
  meshSends: { type: string }[] = [];
  loopNow = flatLoopState({}).now;
  async getSchedule(): Promise<ScheduleState> {
    return sched(this.rules);
  }
  async getClock(): Promise<null> {
    return null;
  }
  async getStatus(): Promise<unknown> {
    return { type: "status" };
  }
  async listStoredEffects(): Promise<unknown> {
    return { effects: this.stored, capacity: 16 };
  }
  async storeEffect(id: string, name: string): Promise<unknown> {
    this.order.push(`store:${id}`);
    this.stores.push(id);
    this.stored.push({ effectId: id, name });
    return { type: "result_ready" };
  }
  async getLoops(): Promise<LoopState> {
    return { ...flatLoopState({ loops: [EVENING] }), now: this.loopNow };
  }
  async setLoop(p: Omit<SetLoopMessage, "type">): Promise<LoopState> {
    this.order.push("set_loop");
    this.loopPages.push(p);
    return flatLoopState({});
  }
  async loopControl(m: { action?: string }): Promise<LoopState> {
    this.order.push(`control:${m.action}`);
    return { ...flatLoopState({ loops: [EVENING] }), now: this.loopNow };
  }
  async setSchedule(req: { rules?: unknown[] }): Promise<ScheduleState> {
    this.scheduleWrites.push(req);
    return sched(this.rules);
  }
  async deleteSchedule(): Promise<ScheduleState> {
    return sched(this.rules);
  }
  async meshSend(inner: { type: string }): Promise<unknown> {
    this.meshSends.push(inner);
    return { opId: 1, complete: true, members: [{ node: 2, status: "MESH_MEMBER_OK" }, { node: 3, status: "MESH_MEMBER_OK" }] };
  }
}

let dom: FakeDomHandle;
let ScheduleScreen: typeof import("../src/ui/screens/scheduleScreen").ScheduleScreen;
let LoopBuilder: typeof import("../src/ui/screens/loopBuilder").LoopBuilder;
let LoopCard: typeof import("../src/ui/screens/loopCard").LoopCard;
let LoopsScreen: typeof import("../src/ui/screens/loopsScreen").LoopsScreen;
let appState: typeof import("../src/ui/app/state").appState;

before(async () => {
  dom = installFakeDom();
  ({ ScheduleScreen } = await import("../src/ui/screens/scheduleScreen"));
  ({ LoopBuilder } = await import("../src/ui/screens/loopBuilder"));
  ({ LoopCard } = await import("../src/ui/screens/loopCard"));
  ({ LoopsScreen } = await import("../src/ui/screens/loopsScreen"));
  ({ appState } = await import("../src/ui/app/state"));
  const { effectStore } = await import("../src/store/effectStore");
  mock.method(effectStore, "list", async () => []);
  const { meshStore } = await import("../src/store/meshStore");
  mock.method(meshStore, "list", async () => []);
});

after(async () => {
  // A closed sheet removes its layer (and, since #718, restores focus via the global
  // `document`) on a 320 ms timer: let those fire before the fake DOM goes away, or
  // they throw "document is not defined" after the test ended.
  clearOverlays();
  await new Promise((r) => setTimeout(r, 400));
  dom.uninstall();
});
beforeEach(() => clearOverlays());

async function mountSchedule(lamp: Lamp): Promise<{ el: HTMLElement; unmount: () => void }> {
  appState.client = lamp as unknown as typeof appState.client;
  (appState as unknown as { setStatus(p: object): void }).setStatus({ state: "connected", text: "connected" });
  const screen = ScheduleScreen({} as Router);
  document.body.append(screen.el);
  screen.onMount?.();
  await settle(8);
  return {
    el: screen.el,
    unmount: () => {
      screen.onUnmount?.();
      screen.el.remove();
    },
  };
}

const tileNamed = (root: HTMLElement, name: string) => {
  const t = asFake(root)
    .querySelectorAll(".pw-tile")
    .find((x) => textOf(x).includes(name));
  if (!t) throw new Error(`no tile "${name}" in: ${textOf(root)}`);
  return t;
};

async function next(el: HTMLElement): Promise<void> {
  button("Next", el).click();
  await settle();
}

/** Through the "Play a loop" steps to the review. */
async function toLoopReview(el: HTMLElement): Promise<void> {
  button("Add a rule", el).click();
  await settle();
  await next(el); // when
  const time = asFake(el).querySelectorAll("input").find((i) => i.getAttribute("aria-label") === "Time of day")!;
  typeInto(time, "19:00");
  await next(el); // time
  await next(el); // days
  tileNamed(el, "Play a loop").click();
  await settle();
  await next(el); // action
  assert.match(textOf(el), /Which loop\?/);
  tileNamed(el, "Evening").click();
  await settle();
  await next(el); // loop
  assert.match(textOf(el), /Until when\?/);
  assert.ok(textOf(el).includes("Until 23:30"), "the end defaults to four and a half hours on");
  await next(el); // until
  assert.match(textOf(el), /Turn the lamp on at the start and off at the end/);
  await next(el); // power
}

test("Play a loop: one decision per screen, then Save writes a start and a stop sharing a block", async () => {
  const lamp = new Lamp();
  const { el, unmount } = await mountSchedule(lamp);
  await toLoopReview(el);
  assert.match(textOf(el), /19:00–23:30/);
  assert.match(textOf(el), /Loop "Evening"/);
  button("Save", el).click();
  await settle(8);
  assert.equal(lamp.scheduleWrites.length, 1, "one frame with both rules");
  const rules = lamp.scheduleWrites[0]!.rules as { id: number; block: number; minuteOfDay: number; loop: { stop?: boolean; power?: boolean; loopId?: number } }[];
  assert.equal(rules.length, 2);
  assert.equal(rules[0]!.block, rules[1]!.block);
  assert.ok(rules[0]!.block > 0);
  assert.notEqual(rules[0]!.id, rules[1]!.id);
  assert.deepEqual(rules[0]!.loop, { loopId: 2, power: true });
  assert.deepEqual(rules[1]!.loop, { stop: true, power: true, loopId: 2 });
  assert.equal(rules[1]!.minuteOfDay, 23 * 60 + 30);
  assert.ok(toasts().includes("Loop time added"), toasts().join("|"));
  unmount();
});

test("the list shows a block as one row; its switch turns both rules off", async () => {
  const lamp = new Lamp();
  const loopA = { kind: "loop" as const, loopId: 2, stop: false, power: true, thenEffectId: "" };
  lamp.rules = [
    { id: 1, enabled: true, label: "", when: "time", minuteOfDay: 1140, offsetMin: 0, daysMask: 0, action: loopA, block: 1 },
    { id: 2, enabled: true, label: "", when: "time", minuteOfDay: 1410, offsetMin: 0, daysMask: 0, action: { ...loopA, stop: true }, block: 1 },
  ];
  const { el, unmount } = await mountSchedule(lamp);
  assert.equal(all(".sc-block").length, 1);
  assert.equal(all(".sc-rule").length, 1, "one row, not two");
  assert.match(textOf(el), /19:00–23:30/);
  assert.match(textOf(el), /3 effects, a 12 min cycle/);
  const sw = asFake(el).querySelectorAll(".k-switch")[0]!;
  sw.click();
  await settle(8);
  const w = lamp.scheduleWrites.at(-1)!.rules as { id: number; disabled: boolean }[];
  assert.deepEqual(
    w.map((r) => [r.id, r.disabled]),
    [
      [1, true],
      [2, true],
    ],
  );
  unmount();
});

test("the group schedule: with whole-mesh control each rule goes to every fixture, and the answers are listed", async () => {
  const lamp = new Lamp();
  lamp.welcome = { ...lamp.welcome, features: [...lamp.welcome.features, "mesh"] };
  lamp.meshAll = true;
  lamp.meshState = { on: true, member: true, node: 1, members: [{ node: 1 }, { node: 2 }, { node: 3 }] };
  const { el, unmount } = await mountSchedule(lamp);
  assert.match(textOf(el), /Group schedule: changes go to all 3 fixtures in this mesh/);
  await toLoopReview(el);
  assert.match(textOf(el), /every fixture starts the loop in step/);
  button("Save", el).click();
  await settle(10);
  assert.equal(lamp.scheduleWrites.length, 0, "nothing direct");
  assert.deepEqual(
    lamp.meshSends.map((m) => m.type),
    ["set_schedule", "set_schedule"],
    "one rule per mesh packet",
  );
  const sheet = all(".k-sheet").at(-1)!;
  assert.match(textOf(sheet), /Saved on all 3 fixtures/);
  assert.equal(asFake(sheet).querySelectorAll(".lp-member").length, 3);
  unmount();
});

async function mountBuilder(lamp: Lamp, library: { id: string; name: string; source: string }[]) {
  let done: Loop | null | undefined;
  const compiled: string[] = [];
  const b = LoopBuilder({
    client: lamp as never,
    loop: null,
    usedIds: [2],
    onDone: (l) => (done = l),
    library: async () => library,
    compile: async (src) => {
      compiled.push(src);
      lamp.order.push(`compile:${src}`);
      return { ok: true, bytecode: new Uint8Array([1, 2, 3]) };
    },
  });
  document.body.append(b.el);
  await settle(8);
  return { el: b.el, compiled, done: () => done };
}

const LIB = [
  { id: "lib-aurora", name: "Aurora", source: "aurora-src" },
  { id: "lib-embers", name: "Embers", source: "embers-src" },
  { id: "lib-rain", name: "Rain", source: "rain-src" },
];

test("the loop builder shows the store limit, and won't take more library effects than the lamp has room for", async () => {
  const lamp = new Lamp();
  const { el } = await mountBuilder(lamp, LIB);
  assert.match(textOf(el), /14 of 16 used · 2 free/);
  assert.match(textOf(el), /A lamp holds 16 stored effects/);
  for (const name of ["Aurora", "Embers", "Rain"]) {
    button("Add from your library", el).click();
    await settle();
    tileNamed(all(".k-sheet").at(-1)! as unknown as HTMLElement, name).click();
    await settle();
  }
  assert.match(textOf(el), /needs 3 more places, and only 2 are free/);
  assert.equal(button("Next", el).disabled, true, "can't go on while it doesn't fit");
  // Take one out (its own sheet) and it fits.
  asFake(el).querySelectorAll(".lp-entry")[2]!.click();
  await settle();
  button("Take out of the loop").click();
  await settle();
  assert.match(textOf(el), /Saving stores 2 more \(0 left after\)/);
  assert.equal(button("Next", el).disabled, false);
  el.remove();
});

test("Save stores the library effects on the lamp first, then writes the loop", async () => {
  const lamp = new Lamp();
  const b = await mountBuilder(lamp, LIB);
  const el = b.el;
  button("Add from the lamp", el).click();
  await settle();
  tileNamed(all(".k-sheet").at(-1)! as unknown as HTMLElement, "Stored 3").click();
  await settle();
  button("Add from your library", el).click();
  await settle();
  tileNamed(all(".k-sheet").at(-1)! as unknown as HTMLElement, "Aurora").click();
  await settle();
  await next(el); // effects
  assert.match(textOf(el), /How long does each effect play\?/);
  await next(el); // timing
  tileNamed(el, "Shuffle").click();
  await settle();
  await next(el); // order
  const name = asFake(el).querySelectorAll("input").find((i) => i.getAttribute("placeholder") === "e.g. Evening")!;
  typeInto(name, "Night");
  assert.equal(asFake(el).querySelectorAll(".lp-seg").length, 2, "a timeline strip with both effects");
  button("Save loop", el).click();
  await settle(12);
  assert.deepEqual(lamp.order, ["compile:aurora-src", "store:lib-aurora", "set_loop"]);
  const saved = b.done();
  assert.ok(saved);
  assert.equal(saved.name, "Night");
  assert.equal(saved.id, 1, "the lowest free id");
  assert.equal(saved.shuffle, true);
  const w = loopFromWire(lamp.loopPages[0]!.loop!);
  assert.deepEqual(
    w.entries.map((e) => [e.effectId, e.durationS]),
    [
      ["fx-3", 300],
      ["lib-aurora", 300],
    ],
  );
  el.remove();
});

test("the device sheet's loop card: where the loop is, Skip and Pause; Back to the loop once paused", async () => {
  const lamp = new Lamp();
  lamp.loopNow = { ...lamp.loopNow, loopId: 2, entryIndex: 1, nEntries: 3, effectId: "fx-1", endsInMs: 161_000 };
  const t = { now: 0 };
  const card = LoopCard(lamp as never, { onOpen: () => {}, now: () => t.now });
  document.body.append(card);
  await settle(8);
  assert.equal(card.hidden, false);
  assert.match(textOf(card), /Looping Evening · 2\/3 Stored 1 · next in 2:41/);
  button("Skip to the next", card).click();
  await settle(8);
  assert.ok(lamp.order.includes("control:LOOP_ACTION_SKIP"));
  lamp.loopNow = { ...lamp.loopNow, paused: "manual", resumeInS: 840 };
  button("Pause", card).click();
  await settle(8);
  assert.match(textOf(card), /back to the loop in 14 min/);
  button("Back to the loop", card).click();
  await settle(8);
  assert.ok(lamp.order.includes("control:LOOP_ACTION_RESUME"));
  card.remove();
  lamp.loopNow = flatLoopState({}).now;
  const none = LoopCard(lamp as never, { onOpen: () => {} });
  await settle(8);
  assert.equal(none.hidden, true, "hidden while no loop plays");
});

test("Loops: Play says Starting, then how many lamps took it and who didn't; no toast", async () => {
  const lamp = new Lamp();
  lamp.meshAll = true;
  lamp.welcome = { ...lamp.welcome, features: [...lamp.welcome.features, "mesh"] };
  lamp.meshState = { on: true, member: true, node: 1, members: [{ node: 1 }, { node: 2 }, { node: 3 }] };
  let answer: (r: unknown) => void = () => undefined;
  const sent: Record<string, unknown>[] = [];
  const l = lamp as unknown as { meshSend(m: Record<string, unknown>): Promise<unknown>; loopControl(): Promise<unknown> };
  l.meshSend = (m) => (sent.push(m), new Promise((r) => (answer = r)));
  appState.client = lamp as unknown as typeof appState.client;
  (appState as unknown as { setStatus(p: object): void }).setStatus({ state: "connected", text: "connected" });
  const screen = LoopsScreen({} as Router);
  document.body.append(screen.el);
  screen.onMount?.();
  await settle(8);
  const before = toasts().length;
  button("Play now", screen.el).click();
  await settle();
  assert.equal(button("Starting…", screen.el).disabled, true, "said on the button, at once");
  assert.equal(sent.length, 1);
  lamp.loopNow = { ...lamp.loopNow, loopId: EVENING.id };
  answer({ complete: true, members: [{ node: 2, status: "MESH_MEMBER_OK" }, { node: 3, status: "MESH_MEMBER_MISSING" }] });
  await settle(8);
  assert.match(textOf(screen.el), /Playing on 2 of 3 lamps · Fixture 0003 didn't answer/);
  assert.doesNotMatch(textOf(screen.el), /Saved/);
  button("Stop", screen.el).click();
  await settle();
  assert.ok(button("Stopping…", screen.el));
  assert.doesNotMatch(textOf(screen.el), /Playing on/, "the line before is gone");
  lamp.loopNow = { ...lamp.loopNow, loopId: 0 };
  answer({ complete: true, members: [{ node: 2, status: "MESH_MEMBER_OK" }, { node: 3, status: "MESH_MEMBER_OK" }] });
  await settle(8);
  assert.match(textOf(screen.el), /Stopped on 3 lamps/);
  button("Play now", screen.el).click();
  await settle();
  answer({ error: "MESH_SEND_BUSY", complete: true });
  await settle(8);
  assert.match(textOf(screen.el), /Couldn't play it/);
  assert.ok(button("Play now", screen.el));
  assert.equal(toasts().length, before);
  screen.onUnmount?.();
  screen.el.remove();
});
