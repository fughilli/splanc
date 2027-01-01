/**
 * Loop mode, app side (net/loop.ts, net/groupWrite.ts and the loop half of
 * net/schedule.ts): the wire, paging, validation, the words and timeline the app shows,
 * schedule time blocks (a loop from X to Y = two rules sharing a block), the store plan,
 * and folding a group write's per-member answers.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientMessage } from "@ledmapper/protocol";
import { decodeClient, encodeClient } from "../src/net/proto";
import {
  ENTRIES_PER_PAGE,
  MESH_ENTRIES_PER_PAGE,
  cycleSeconds,
  flatLoopState,
  loopControlMessage,
  loopDetail,
  loopFromWire,
  loopNowLine,
  loopToWire,
  newEntry,
  newLoop,
  nextLoopId,
  pauseWords,
  readLoop,
  saveLoop,
  setLoopPages,
  storeLine,
  summaryDetail,
  timeline,
  validateLoop,
  type Loop,
  type LoopState,
} from "../src/net/loop";
import {
  blockSummary,
  endsNextDay,
  loopBlockRules,
  nextDays,
  nextFreeBlock,
  ruleFromWire,
  ruleToWire,
  scheduleRows,
  untilOf,
  validateRule,
  type ScheduleRule,
} from "../src/net/schedule";
import type { MeshResultInfo } from "../src/net/mesh";
import { GroupOutcome, MEMBER_STORE_FULL, memberText, readyForGroup, sendToGroup, setGroupUnlock, writeTarget, type GroupClient, type GroupReady } from "../src/net/groupWrite";
import { durationIndex, DURATIONS, storePlan } from "../src/ui/screens/loopBuilder";
import { flowSteps } from "../src/ui/screens/scheduleModel";

function loop(n: number, each = 240): Loop {
  const l = newLoop(7, "Evening");
  l.seed = 1234;
  for (let i = 0; i < n; i++) l.entries.push(newEntry(`fx-${i}`, each));
  return l;
}

test("a loop round-trips the wire, and through the real protobuf encoder", () => {
  const l = loop(3);
  l.entries[1]!.keypoint = "dim";
  l.entries[1]!.crossfadeMs = 8000;
  l.entries[2]!.brightness = 0.5;
  l.entries[2]!.uniforms = [{ slot: 2, value: [0.25] }];
  assert.deepEqual(loopFromWire(loopToWire(l)), l);
  const rt = (m: object): Record<string, unknown> =>
    decodeClient(encodeClient(m as unknown as ClientMessage)) as unknown as Record<string, unknown>;
  for (const page of setLoopPages(l)) {
    const back = rt({ type: "set_loop", ...page }) as { loop: { id: number; entries: { keypoint?: string }[] } };
    assert.equal(back.loop.id, 7);
    assert.equal(back.loop.entries.length, 3);
    assert.equal(back.loop.entries[1]!.keypoint, "dim");
  }
  // loop_control carries an int64 anchor as a string, and its enum by name.
  const ctl = rt({ type: "loop_control", ...loopControlMessage("play", { loopId: 7, anchorUnixMs: 1_765_000_000_000 }) });
  assert.equal(ctl["action"], "LOOP_ACTION_PLAY");
  assert.equal(String(ctl["anchorUnixMs"]), "1765000000000");
});

test("set_loop pages: the header and 8 entries first, then the rest at their offset; one per mesh packet", () => {
  const l = loop(13);
  const pages = setLoopPages(l, ENTRIES_PER_PAGE);
  assert.equal(pages.length, 2);
  assert.equal(pages[0]!.more, true);
  assert.equal(pages[0]!.loop!.name, "Evening");
  assert.equal(pages[0]!.loop!.entries!.length, 8);
  assert.equal(pages[1]!.entryOffset, 8);
  assert.equal(pages[1]!.more, undefined);
  assert.equal(pages[1]!.loop!.name, undefined, "later pages carry only the id and entries");
  assert.equal(pages[1]!.loop!.entries!.length, 5);
  const mesh = setLoopPages(l, MESH_ENTRIES_PER_PAGE);
  assert.equal(mesh.length, 13);
  assert.ok(mesh.slice(0, 12).every((p) => p.more));
  assert.deepEqual(
    mesh.map((p) => p.entryOffset ?? 0),
    [...Array(13).keys()],
  );
});

test("saveLoop pages through the lamp and stops on a refusal; readLoop reads every page", async () => {
  const sent: unknown[] = [];
  const ok = (over: Partial<LoopState> = {}): LoopState => ({ ...flatLoopState({}), ...over });
  await saveLoop({ setLoop: async (p) => (sent.push(p), ok()) }, loop(10));
  assert.equal(sent.length, 2);
  await assert.rejects(saveLoop({ setLoop: async () => ok({ result: "full" }) }, loop(2)), /4 loops/);
  await assert.rejects(saveLoop({ setLoop: async () => ok() }, loop(0)), /at least one/);

  const full = loop(13);
  const reads: number[] = [];
  const got = await readLoop(
    {
      getLoops: async (id, off = 0) => {
        reads.push(off);
        return ok({
          loops: [{ id: id ?? 0, name: "Evening", nEntries: 13, cycleS: 0, missing: 0 }],
          loop: { ...full, entries: full.entries.slice(off, off + 8) },
        });
      },
    },
    7,
  );
  assert.deepEqual(reads, [0, 8]);
  assert.equal(got?.entries.length, 13);
});

test("validation follows the lamp: 10 s..24 h entries, fades at most half, 16 entries", () => {
  assert.equal(validateLoop(loop(3)), null);
  assert.match(validateLoop(loop(17)) ?? "", /16/);
  assert.match(validateLoop(loop(1, 5)) ?? "", /10 s to 24 h/);
  const l = loop(2, 20);
  l.crossfadeMs = 15_000;
  assert.match(validateLoop(l) ?? "", /half/);
  l.crossfadeMs = 10_000;
  assert.equal(validateLoop(l), null, "exactly half is fine");
  const n = loop(1);
  n.name = "a name that is far too long for it";
  assert.match(validateLoop(n) ?? "", /24 bytes/);
  assert.equal(nextLoopId([{ id: 1 }, { id: 2 }]), 3);
});

test("the words: detail line, now-playing line, pauses, store usage", () => {
  assert.equal(loopDetail(loop(5)), "5 effects, 4 min each, 5 s fades");
  const mixed = loop(2);
  mixed.entries[1]!.durationS = 600;
  mixed.shuffle = true;
  assert.equal(loopDetail(mixed), "2 effects, a 14 min cycle, 5 s fades");
  assert.equal(loopDetail(loop(1, 3600)), "1 effect, plays 1 h at a time");
  assert.equal(summaryDetail({ id: 1, name: "x", nEntries: 3, cycleS: 900, missing: 1 }), "3 effects, a 15 min cycle · 1 not on the lamp");
  const now = { ...flatLoopState({}).now, loopId: 7, entryIndex: 2, nEntries: 5, effectId: "fx-2", endsInMs: 161_000 };
  assert.equal(loopNowLine(now, "Evening", () => "Embers"), "Looping Evening · 3/5 Embers · next in 2:41");
  assert.equal(loopNowLine({ ...now, paused: "manual" }, "Evening", () => "Embers"), "Looping Evening · 3/5 Embers · paused");
  assert.match(pauseWords({ paused: "manual", resumeInS: 600 }), /back to the loop in 10 min/);
  assert.match(pauseWords({ paused: "visitor", resumeInS: 0 }), /visitor/);
  assert.equal(storeLine(11, 16), "11 of 16 used · 5 free");
});

test("the timeline strip: widths by time, fades as overlaps, nothing for a single effect", () => {
  const l = loop(2);
  l.entries[1]!.durationS = 720;
  const t = timeline(l);
  assert.equal(cycleSeconds(l), 960);
  assert.equal(t[0]!.width, 0.25);
  assert.equal(t[1]!.start, 0.25);
  assert.ok(Math.abs(t[1]!.fade - 5 / 960) < 1e-9);
  assert.equal(timeline(loop(1))[0]!.fade, 0);
});

test("the store plan: library effects to store first, and whether they fit", () => {
  const lib = new Map([
    ["lib-a", { id: "lib-a", name: "Aurora", source: "" }],
    ["lib-b", { id: "lib-b", name: "Embers", source: "" }],
  ]);
  const stored = { effects: [{ effectId: "fx-0", name: "Red", fxbBytes: 1, uniforms: [], decks: [] }], capacity: 2 };
  const entries = [{ effectId: "fx-0" }, { effectId: "lib-a" }, { effectId: "lib-a" }, { effectId: "gone" }];
  const p = storePlan(entries, stored, lib);
  assert.deepEqual(p.ids, ["lib-a"]);
  assert.deepEqual(p.missing, ["gone"]);
  assert.equal(p.free, 1);
  assert.equal(p.fits, true);
  const over = storePlan([...entries, { effectId: "lib-b" }], stored, lib);
  assert.equal(over.fits, false, "two to store, one place free");
  assert.equal(DURATIONS[durationIndex(250)], 240);
});

const start = (over: Partial<ScheduleRule> = {}): ScheduleRule => ({
  id: 4,
  enabled: true,
  label: "",
  when: "time",
  minuteOfDay: 19 * 60,
  offsetMin: 0,
  daysMask: 0,
  action: { kind: "loop", loopId: 7, stop: false, power: true, thenEffectId: "" },
  ...over,
});

test("a loop rule round-trips the wire with its block, and through protobuf", () => {
  const r = start({ block: 3 });
  assert.deepEqual(ruleFromWire(ruleToWire(r)), r);
  const w = decodeClient(encodeClient({ type: "set_schedule", rules: [ruleToWire(r)] } as unknown as ClientMessage)) as unknown as {
    rules: ReturnType<typeof ruleToWire>[];
  };
  assert.deepEqual(ruleFromWire(w.rules[0]!), r, "through the real protobuf encoder");
  assert.equal(validateRule(start({ action: { kind: "loop", loopId: 0, stop: false, power: true, thenEffectId: "" } })), "pick a loop");
});

test("a loop block from X to Y: two rules sharing a block; overnight ends the next day", () => {
  const [a, b] = loopBlockRules(start({ daysMask: 0b0100010 }), { kind: "time", minuteOfDay: 23 * 60 + 30 }, { block: 5, stopId: 9 });
  assert.equal(a!.block, 5);
  assert.equal(b!.block, 5);
  assert.equal(b!.id, 9);
  assert.deepEqual(b!.action, { kind: "loop", loopId: 7, stop: true, power: true, thenEffectId: "" });
  assert.equal(b!.daysMask, 0b0100010, "same days");
  // 22:00 until 02:00 on Monday and Saturday: the stops are Tuesday and Sunday.
  const night = loopBlockRules(start({ minuteOfDay: 22 * 60, daysMask: 0b1000010 }), { kind: "time", minuteOfDay: 120 }, { block: 1, stopId: 2 });
  assert.equal(night[1]!.daysMask, 0b0000101);
  assert.equal(nextDays(0), 0, "every day stays every day");
  assert.equal(endsNextDay(start({ when: "sunset" }), { kind: "sunrise", offsetMin: 0 }), true);
  assert.equal(loopBlockRules(start(), { kind: "none" }, { block: 1, stopId: 2 }).length, 1, "keep playing: no stop rule");
  assert.equal(untilOf(night[1]!).kind, "time");
});

test("the rule list folds a block into one row; the summary reads as one line", () => {
  const [a, b] = loopBlockRules(start(), { kind: "time", minuteOfDay: 23 * 60 + 30 }, { block: 2, stopId: 5 });
  const other = start({ id: 1, action: { kind: "power", on: true, durationMs: 0 } });
  const rows = scheduleRows([other, a!, b!]);
  assert.equal(rows.length, 2);
  assert.equal(rows[1]!.kind, "block");
  const s = blockSummary(a!, b!, () => "Evening", "5 effects, 4 min each, 5 s fades");
  assert.equal(s.title, "19:00–23:30");
  assert.equal(s.hint, 'Every day · Loop "Evening" (5 effects, 4 min each, 5 s fades) · turns on/off');
  assert.equal(nextFreeBlock([a!, b!]), 1);
  const keep = scheduleRows([start({ block: 4 })]);
  assert.equal(keep[0]!.kind, "block", "a loop start alone is still a block row");
  assert.match(blockSummary(start(), null, () => undefined).hint, /keeps playing/);
});

test("the editor's loop steps: which loop, until, power instead of the detail", () => {
  const loopRule = start();
  assert.deepEqual(flowSteps(loopRule, true, { kind: "none" }), ["when", "time", "days", "action", "loop", "until", "power", "review"]);
  assert.deepEqual(flowSteps(loopRule, false, { kind: "sunrise", offsetMin: 0 }).slice(-2), ["location", "review"]);
});

test("group writes: the mesh only with whole-mesh control on; the worst answer per fixture wins", () => {
  const mesh = { on: true, member: true, node: 1, members: [{ node: 1 }, { node: 2 }, { node: 3 }] };
  assert.deepEqual(writeTarget({ welcome: { features: ["mesh"] }, meshAll: false, meshState: mesh }), { kind: "lamp" });
  assert.deepEqual(writeTarget({ welcome: { features: ["mesh"] }, meshAll: true, meshState: mesh }), { kind: "mesh", fixtures: 3 });
  const o = new GroupOutcome();
  o.add({ members: [{ node: 2, status: "MESH_MEMBER_OK" }, { node: 3, status: "MESH_MEMBER_OK" }] }, 1);
  o.add({ members: [{ node: 2, status: "MESH_MEMBER_FAILED", code: MEMBER_STORE_FULL }, { node: 3, status: 0 }] }, 1);
  o.add({ members: [{ node: 2, status: "MESH_MEMBER_OK" }, { node: 3, status: "MESH_MEMBER_OK" }] }, 1);
  assert.equal(o.line(), "Saved on 2 of 3 fixtures");
  const name = (n: number): string => `Lamp ${n}`;
  assert.equal(o.actionLine("Playing", name), "Playing on 2 of 3 lamps · Lamp 2 couldn't do it");
  const p = new GroupOutcome();
  p.add({ members: [{ node: 2, status: "MESH_MEMBER_OK" }] }, 1);
  assert.equal(p.actionLine("Playing", name), "Playing on 2 lamps");
  p.missRest(mesh); // one the gateway left out: not heard lately
  assert.equal(p.actionLine("Playing", name), "Playing on 2 of 3 lamps · Lamp 3 didn't answer");
  assert.equal(o.rows()[0]!.node, 2);
  assert.match(o.rows()[0]!.text, /store full/);
  assert.equal(memberText("MESH_MEMBER_MISSING").text, "Didn't answer in time");
  const refused = new GroupOutcome();
  refused.add({ error: "MESH_SEND_LOCKED" });
  assert.match(refused.line(), /didn't take it/);
  assert.equal(refused.allOk, false);
});

/** A connection whose gateway answers each mesh_send with the next of `answers`. */
function gateway(answers: MeshResultInfo[]): { c: GroupClient; sent: ClientMessage[] } {
  const sent: ClientMessage[] = [];
  const c: GroupClient = {
    welcome: { features: ["mesh"] },
    meshAll: true,
    meshState: { on: true, member: true, node: 1, members: [{ node: 1 }, { node: 2 }] },
    meshSend: async (inner) => {
      sent.push(inner);
      return answers[sent.length - 1]!;
    },
  };
  return { c, sent };
}
const SET_LOOP = { type: "set_loop", id: 1 } as unknown as ClientMessage;
const TOOK_IT: MeshResultInfo = { members: [{ node: 2, status: "MESH_MEMBER_OK" }] };

test("a whole-mesh save refused because the session is gone unlocks the mesh and goes again", async () => {
  const asked: boolean[] = [];
  let answer: GroupReady = "ready";
  setGroupUnlock(async (_c, { fresh }) => {
    asked.push(fresh);
    return answer;
  });
  try {
    const gone = gateway([{ error: "MESH_SEND_LOCKED" }, TOOK_IT]);
    const o = new GroupOutcome();
    await sendToGroup(gone.c, SET_LOOP, o);
    assert.deepEqual(asked, [true], "a new grant, whatever session the lamp reports");
    assert.deepEqual(gone.sent, [SET_LOOP, SET_LOOP]);
    assert.equal(o.line(), "Saved on all 2 fixtures");

    // Still locked after that: one retry only, and the reason is shown.
    const still = gateway([{ error: "MESH_SEND_LOCKED" }, { error: "MESH_SEND_LOCKED" }]);
    await assert.rejects(sendToGroup(still.c, SET_LOOP, new GroupOutcome()), /cannot control the mesh/);
    assert.equal(still.sent.length, 2);

    // A phone without the mesh's key: nothing to send again.
    answer = "locked";
    const foreign = gateway([{ error: "MESH_SEND_LOCKED" }]);
    await assert.rejects(sendToGroup(foreign.c, SET_LOOP, new GroupOutcome()), /cannot control the mesh/);
    assert.equal(foreign.sent.length, 1);

    // Open again, but no other fixture confirmed it: a send would never be answered.
    answer = "alone";
    const alone = gateway([{ error: "MESH_SEND_LOCKED" }]);
    await assert.rejects(sendToGroup(alone.c, SET_LOOP, new GroupOutcome()), /didn't answer/);
    assert.equal(alone.sent.length, 1);

    // Any other refusal is not about the session.
    asked.length = 0;
    await assert.rejects(sendToGroup(gateway([{ error: "MESH_SEND_BUSY" }]).c, SET_LOOP, new GroupOutcome()), /busy/);
    assert.deepEqual(asked, []);

    // Before a run of writes: only a check, and a phone that can't open the mesh hears why from the write.
    answer = "locked";
    await readyForGroup(foreign.c);
    assert.deepEqual(asked, [false]);
    setGroupUnlock(async () => Promise.reject(new Error("timed out")));
    await readyForGroup(foreign.c);
    // Nobody else confirmed the session: stop before anything is written.
    setGroupUnlock(async () => "alone");
    await assert.rejects(readyForGroup(foreign.c), /didn't answer/);
  } finally {
    setGroupUnlock(null);
  }
});
