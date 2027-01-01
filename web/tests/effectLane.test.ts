/** What plays next: one change at a time, the newest choice wins (net/effectLane.ts). */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AGAIN_MS, ALONE_MS, EffectLane, EffectNotPlayed, EffectReplaced, FETCH_LONGEST_MS, FETCH_MS, REPORT_MS, SWITCH_MS, WAIT_MS,
  type EffectProgress, type LaneJob,
} from "../src/net/effectLane";
import { progressWords } from "../src/ui/effectProgress";

const settle = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

/** A lamp that shares one effect at a time with nodes 2 and 3, on a clock the test turns. */
function rig() {
  let now = 0;
  let timers: { at: number; fn: () => void }[] = [];
  const sent: string[] = [];
  const told: string[] = [];
  const state = { alone: false, nodes: [2, 3], busy: 0 };
  const lane = new EffectLane({
    now: () => now,
    schedule: (fn, ms) => void timers.push({ at: now + ms, fn }),
    isBusy: (e) => e === "busy",
    alone: async () => state.alone,
  });
  const words = (p: EffectProgress): string => progressWords(p, { effect: p.effectId, lamp: "Shelf", nameOf: (n) => (n === 3 ? "Kitchen" : `Lamp ${n}`) });
  lane.onProgress((p) => told.push(`${p.effectId}: ${p.phase === "replaced" ? "replaced" : words(p)}`));
  const ops = new Map<string, number>();
  let op = 0;
  const effect = (name: string, more: Partial<LaneJob<string>> = {}): LaneJob<string> => ({
    decks: [0],
    show: { effectId: name, nodes: () => state.nodes },
    send: async (shared) => {
      ops.set(name, ++op);
      shared(op);
      sent.push(name);
      if (state.busy > 0) {
        state.busy--;
        throw "busy";
      }
      return name;
    },
    ...more,
  });
  const play = (name: string, more: Partial<LaneJob<string>> = {}): { end: string } => {
    const r = { end: "" };
    void lane.run(effect(name, more)).then(() => (r.end = "plays"), (e) => (r.end = e instanceof EffectReplaced ? "replaced" : e instanceof EffectNotPlayed ? "not played" : String(e)));
    return r;
  };
  const report = async (name: string, kitchen: string | number = "MESH_MEMBER_OK"): Promise<void> => {
    lane.onResult({ opId: ops.get(name)!, members: [{ node: 2, status: "MESH_MEMBER_OK" }, { node: 3, status: kitchen }] } as never);
    await settle();
  };
  const pass = async (ms: number): Promise<void> => {
    const until = now + ms;
    for (;;) {
      await settle();
      const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers = timers.filter((t) => t !== due);
      now = Math.max(now, due.at);
      due.fn();
    }
    now = until;
    await settle();
  };
  /** The phone slept: time passes, no timer runs. */
  const sleep = (ms: number): void => void (now += ms);
  return { lane, sent, told, state, effect, play, report, pass, sleep };
}

test("five quick taps: the first goes out, then the fifth; the ones between never do", async () => {
  const r = rig();
  const taps = ["a", "b", "c", "d", "e"].map((n) => r.play(n));
  await settle();
  assert.deepEqual(r.sent, ["a"]);
  await r.report("a");
  assert.deepEqual(r.sent, ["a", "e"]);
  await r.report("e");
  await r.pass(SWITCH_MS);
  assert.deepEqual(taps.map((t) => t.end), ["plays", "replaced", "replaced", "replaced", "plays"]);
  assert.equal(r.told.at(-1), "e: Playing on 3 lamps");
  assert.ok(r.told.includes("e: Next: e"));
});

test("the tap counts, not how long the effect took to prepare", async () => {
  const r = rig();
  const slow = r.lane.choose(0);
  const fast = r.lane.choose(0);
  const b = r.play("b", { choice: fast });
  const a = r.play("a", { choice: slow });
  await settle();
  assert.deepEqual(r.sent, ["b"]);
  assert.equal(a.end, "replaced");
  await r.report("b");
  await r.pass(SWITCH_MS);
  assert.equal(b.end, "plays");
});

test("it only says what the lamps reported", async () => {
  const r = rig();
  r.play("a");
  await settle();
  assert.equal(r.told.at(-1), "a: Starting on 3 lamps…");
  await r.report("a", "MESH_MEMBER_MISSING");
  await r.pass(SWITCH_MS);
  assert.equal(r.told.at(-1), "a: Playing on 2 of 3 lamps so far · Kitchen hasn't answered yet");
  r.play("b");
  await settle();
  await r.report("b", 3);
  await r.pass(SWITCH_MS);
  assert.equal(r.told.at(-1), "b: Playing on 2 of 3 lamps · Kitchen couldn't play it");
  // A lamp the report leaves out (not heard lately) didn't say it plays.
  r.state.nodes = [2, 3, 4];
  r.play("c");
  await settle();
  await r.report("c");
  await r.pass(SWITCH_MS);
  assert.equal(r.told.at(-1), "c: Playing on 3 of 4 lamps so far · Lamp 4 hasn't answered yet");
  // No report at all.
  r.play("d");
  await r.pass(FETCH_LONGEST_MS + REPORT_MS);
  assert.equal(r.told.at(-1), "d: Sent to 4 lamps");
  // Nobody else there.
  r.state.alone = true;
  r.play("e");
  await r.pass(ALONE_MS);
  assert.equal(r.told.at(-1), "e: Playing on Shelf");
});

test("a choice that waits too long is dropped and says so; it never plays later", async () => {
  const r = rig();
  r.state.busy = Infinity;
  const a = r.play("a");
  await r.pass(WAIT_MS);
  assert.equal(a.end, "not played");
  assert.equal(r.told.at(-1), "a: It didn't play");
  const sent = r.sent.length;
  r.state.busy = 0;
  await r.pass(600_000);
  assert.equal(r.sent.length, sent);
});

test("a phone that slept doesn't play the waiting choice when it wakes", async () => {
  const r = rig();
  r.play("a");
  const b = r.play("b");
  await settle();
  r.sleep(300_000);
  await r.report("a");
  await r.pass(0);
  assert.deepEqual(r.sent, ["a"]);
  assert.equal(b.end, "not played");
});

test("a dropped connection drops what waits", async () => {
  const r = rig();
  const a = r.play("a");
  const b = r.play("b");
  await settle();
  r.lane.reset("gone");
  await r.pass(WAIT_MS * 2);
  assert.deepEqual([a.end, b.end], ["gone", "gone"]);
  assert.deepEqual(r.sent, ["a"]);
  // The next connection starts afresh.
  r.play("c");
  await settle();
  assert.deepEqual(r.sent, ["a", "c"]);
});

test("stop drops the waiting effect, and goes out after the one on its way", async () => {
  const r = rig();
  r.play("a");
  const b = r.play("b");
  await settle();
  void r.lane.run({ decks: [0, 1], send: async () => void r.sent.push("stop") });
  await settle();
  assert.equal(b.end, "replaced");
  assert.deepEqual(r.sent, ["a"]);
  await r.report("a");
  assert.deepEqual(r.sent, ["a"], "the lamps are only about to switch");
  await r.pass(SWITCH_MS);
  assert.deepEqual(r.sent, ["a", "stop"]);
});

test("busy with another phone's effect: again after a moment", async () => {
  const r = rig();
  r.state.busy = 2;
  const a = r.play("a");
  await r.pass(AGAIN_MS * 2);
  assert.deepEqual(r.sent, ["a", "a", "a"]);
  await r.report("a");
  await r.pass(SWITCH_MS);
  assert.equal(a.end, "plays");
});

test("each deck keeps its own choice, and black gives way to one", async () => {
  const r = rig();
  r.play("a");
  const other = r.play("b", { decks: [1] });
  const black = r.play("black", { decks: [1], choice: r.lane.background(1) });
  assert.equal(other.end, "", "black replaces nothing");
  const c = r.play("c", { decks: [1] });
  await settle();
  assert.deepEqual([other.end, black.end], ["replaced", "replaced"]);
  await r.report("a");
  await r.report("c");
  await r.pass(SWITCH_MS);
  assert.equal(c.end, "plays");
  assert.deepEqual(r.sent, ["a", "c"]);
});

test("whoever holds the device can still load an effect while a tap waits for it", async () => {
  const r = rig();
  let free: (() => void) | null = null;
  let held: Promise<void> | null = new Promise((res) => (free = res));
  const gate = { busy: () => held, run: <T>(fn: () => Promise<T>) => fn() };
  const tap = r.play("tap", { gate });
  await settle();
  assert.deepEqual(r.sent, []);
  r.play("measured", { decks: [] });
  await settle();
  assert.deepEqual(r.sent, ["measured"]);
  await r.report("measured");
  held = null;
  free!();
  await settle();
  await r.report("tap");
  await r.pass(SWITCH_MS);
  assert.equal(tap.end, "plays");
});

test("a stored look doesn't hold up the next tap", async () => {
  const r = rig();
  r.play("look", { small: true });
  await settle();
  r.play("b");
  await settle();
  assert.deepEqual(r.sent, ["look", "b"]);
  await r.report("look", "MESH_MEMBER_MISSING");
  assert.ok(r.told.includes("look: Playing on 2 of 3 lamps so far · Kitchen hasn't answered yet"));
});

test("a measurement goes on once the connected lamp has it; the next effect still waits for the others", async () => {
  const r = rig();
  const a = r.play("a", { early: true });
  await settle();
  assert.equal(a.end, "plays");
  r.play("b");
  await settle();
  assert.deepEqual(r.sent, ["a"]);
  await r.report("a");
  assert.deepEqual(r.sent, ["a", "b"]);
});

/** The gateway as its firmware does it, with one lamp out of reach: the others wait for that one
 * as long as the app said, switch 0.25 s later, and the report comes when its 3 s to answer are up.
 * Only until the switch is ordered does it refuse another effect. */
function missingOne(fetchMs: number | undefined) {
  const r = rig();
  let clock = 0;
  const plays: { name: string; at: number }[] = [];
  const due: { at: number; fn: () => void }[] = [];
  let busyUntil = 0;
  const tap = (name: string): { end: string } => r.play(name, {
    ...(fetchMs === undefined ? {} : { fetchMs }),
    send: async (shared) => {
      if (clock < busyUntil) throw "busy";
      const op = 100 + r.sent.length;
      shared(op);
      r.sent.push(name);
      busyUntil = clock + (fetchMs ?? FETCH_LONGEST_MS);
      due.push({ at: busyUntil + 250, fn: () => void plays.push({ name, at: clock }) });
      due.push({ at: busyUntil + 3000, fn: () => r.lane.onResult({ opId: op, members: [{ node: 2, status: "MESH_MEMBER_OK" }, { node: 3, status: "MESH_MEMBER_MISSING" }] } as never) });
      return name;
    },
  });
  const until = async (at: number): Promise<void> => {
    for (; clock < at; clock += 10) {
      for (const d of due.filter((x) => x.at <= clock)) {
        due.splice(due.indexOf(d), 1);
        d.fn();
      }
      await r.pass(10);
    }
  };
  return { ...r, tap, until, plays };
}

test("one lamp out of reach: the others play the last of three taps within 2 s, and then it is named", async () => {
  const r = missingOne(FETCH_MS);
  const a = r.tap("a");
  await r.until(2260);
  const b = r.tap("b");
  await r.until(4250);
  const c = r.tap("c");
  await r.until(12_000);
  assert.deepEqual(r.plays.map((p) => p.name), ["a", "b", "c"]);
  const took = r.plays[2]!.at - 4250;
  assert.ok(took <= 2000, `${took} ms`);
  assert.deepEqual([a.end, b.end, c.end], ["replaced", "replaced", "plays"]);
  assert.equal(r.told.at(-1), "c: Playing on 2 of 3 lamps so far · Kitchen hasn't answered yet");
  // The report on an overtaken one says nothing any more.
  assert.ok(!r.told.some((t) => /^[ab]: Playing/.test(t)), r.told.join("; "));
});

test("one lamp out of reach, tapped right after another: the last still plays soon", async () => {
  const r = missingOne(FETCH_MS);
  r.tap("a");
  await r.until(100);
  r.tap("b");
  await r.until(200);
  r.tap("c");
  await r.until(9000);
  assert.deepEqual(r.plays.map((p) => p.name), ["a", "c"]);
  assert.ok(r.plays[1]!.at <= 2 * (FETCH_MS + SWITCH_MS) + 50, `${r.plays[1]!.at} ms`);
});

test("only a newer effect for the same deck overtakes: the rest waits for the report", async () => {
  const r = missingOne(FETCH_MS);
  const a = r.tap("a");
  await r.until(100);
  // A lamp that still fetches `a` would put it over a small change, and holds one effect at a time.
  r.play("look", { small: true });
  r.play("deck b", { decks: [1] });
  await r.until(FETCH_MS + 2900);
  assert.deepEqual(r.sent, ["a"]);
  assert.equal(a.end, "");
  await r.until(FETCH_MS + 3600);
  assert.ok(r.sent.includes("look"));
  assert.equal(a.end, "plays");
});
