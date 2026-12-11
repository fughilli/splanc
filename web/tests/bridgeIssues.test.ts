/**
 * Live via bridge: failed sends are kept quietly (net/bridgeIssues.ts) — one entry
 * per fixture (latest error, first/last time, count), bounded, cleared on demand —
 * and logged to diagnostics at most once per fixture + error per window.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BRIDGE_KEY,
  BridgeIssueLog,
  FAILING_MS,
  LOG_EVERY_MS,
  isUnreachableFailure,
  issuesLabel,
} from "../src/net/bridgeIssues";

function setup(max?: number) {
  let t = 1000;
  const logs: { msg: string; data: Record<string, string | number | boolean> }[] = [];
  const log = new BridgeIssueLog({ now: () => t, log: (msg, data) => logs.push({ msg, data }), ...(max ? { max } : {}) });
  return { log, logs, at: (ms: number) => (t = ms) };
}

const offline = (id: string, name: string) => ({ playerId: id, name, code: "offline", message: `${name} isn't connected to the bridge right now` });

test("one entry per fixture: latest error, first/last time, count", () => {
  const { log, at } = setup();
  for (let i = 0; i < 30; i++) {
    at(1000 + i * 33);
    log.record(offline("A", "Porch"));
    log.record(offline("B", "Stair Rail"));
  }
  at(5000);
  log.record({ playerId: "A", name: "Porch", code: "failed", message: "Porch: timed out" });
  const l = log.list();
  assert.equal(l.length, 2);
  assert.equal(l[0]!.key, "A", "most recently failing first");
  assert.equal(l[0]!.count, 31);
  assert.equal(l[0]!.firstAt, 1000);
  assert.equal(l[0]!.lastAt, 5000);
  assert.equal(l[0]!.message, "Porch: timed out");
  assert.equal(l[1]!.count, 30);
});

test("bounded: the least recently failing fixtures go first", () => {
  const { log, at } = setup(3);
  for (const [i, id] of ["a", "b", "c", "d"].entries()) {
    at(1000 + i);
    log.record(offline(id, id));
  }
  at(2000);
  log.record(offline("b", "b"));
  at(2001);
  log.record(offline("e", "e"));
  assert.deepEqual(
    log.list().map((i) => i.key),
    ["e", "b", "d"],
  );
});

test("whole-request failures share one Bridge entry", () => {
  const { log } = setup();
  log.record({ code: "cue", message: "cue: the bridge didn't answer (deploy)" });
  log.record({ playerId: null, code: "lock", message: "lock: not connected to the bridge" });
  const l = log.list();
  assert.equal(l.length, 1);
  assert.equal(l[0]!.key, BRIDGE_KEY);
  assert.equal(l[0]!.name, "Bridge");
  assert.equal(l[0]!.count, 2);
});

test("diagnostics log: first failure, then at most one line per window with the repeats", () => {
  const { log, logs, at } = setup();
  for (let i = 0; i < 100; i++) {
    at(1000 + i * 100); // a 10 s slider drag
    log.record(offline("A", "Porch"));
  }
  assert.equal(logs.length, 1);
  assert.equal(logs[0]!.data["fixture"], "Porch");
  assert.equal(logs[0]!.data["code"], "offline");
  at(1000 + LOG_EVERY_MS);
  log.record(offline("A", "Porch"));
  assert.equal(logs.length, 2);
  assert.equal(logs[1]!.data["repeats"], 99);
  // A different error for the same fixture is its own line.
  log.record({ playerId: "A", name: "Porch", code: "locked", message: "Porch is locked by Sam (Show Mode)" });
  assert.equal(logs.length, 3);
});

test("failing now: an unreachable failure newer than the last answer, for a while", () => {
  const { log, at } = setup();
  assert.equal(log.isFailing("A"), false);
  at(1000);
  log.record(offline("A", "Porch"));
  assert.equal(log.isFailing("A"), true);
  at(2000);
  log.ok("A");
  assert.equal(log.isFailing("A"), false, "it answered since");
  at(3000);
  log.record(offline("A", "Porch"));
  at(3000 + FAILING_MS + 1);
  assert.equal(log.isFailing("A"), false, "aged out");
  // A refusal isn't a reachability failure.
  log.record({ playerId: "B", name: "Hall", code: "locked", message: "Hall is locked by Sam" });
  assert.equal(log.isFailing("B"), false);
});

test("query results: failures recorded, successes clear failing", () => {
  const { log } = setup();
  log.record(offline("A", "Porch"));
  log.noteResults(
    [
      { player: { id: "A", name: "Porch" }, ok: true },
      { player: { id: "B", name: "Hall" }, ok: false, error: "connect ETIMEDOUT 192.168.1.9:443" },
    ],
    "effect",
  );
  assert.equal(log.isFailing("A"), false);
  assert.equal(log.isFailing("B"), true);
  assert.equal(log.list()[0]!.name, "Hall");
});

test("clear empties the list and notifies; listeners are told of each change", () => {
  const { log } = setup();
  let n = 0;
  const off = log.subscribe(() => n++);
  log.record(offline("A", "Porch"));
  log.clear();
  assert.equal(log.size, 0);
  assert.equal(n, 2);
  log.clear();
  assert.equal(n, 2, "nothing to clear: no notification");
  off();
  log.record(offline("A", "Porch"));
  assert.equal(n, 2);
});

test("classification and the chip's label", () => {
  assert.equal(isUnreachableFailure("offline", "x"), true);
  assert.equal(isUnreachableFailure("effect", "the bridge didn't answer (effect)"), true);
  assert.equal(isUnreachableFailure("locked", "isn't connected"), false);
  assert.equal(isUnreachableFailure("failed", "no crossfade on this firmware"), false);
  assert.equal(issuesLabel(0, 0), "");
  assert.equal(issuesLabel(1, 4), "1 fixture unreachable");
  assert.equal(issuesLabel(3, 3), "3 fixtures unreachable");
  assert.equal(issuesLabel(0, 2), "Issues (2)");
});
