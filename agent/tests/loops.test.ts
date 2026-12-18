/**
 * Loops and the effect store through the bridge (docs/design/loop-mode.md): the
 * list_stored_effects / list_loops / set_loop / delete_loop / play_loop tools against fake
 * players (ask-first on overwrite and delete, entries stored first from source), the
 * set_schedule loop action (with `until`: two rules sharing one block), and play_loop on
 * several players sharing one anchor.
 */

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, before, beforeEach, describe, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { loadFxHost } from "../src/fxhost";
import { Hub } from "../src/hub";
import { freeBlock, loopFromInput, loopRules, pickLoopId } from "../src/loops";
import { createServer } from "../src/server";
import { SCHEDULE_IN_PROTO } from "../src/session";
import { FakePlayer, yFixture } from "./fakePlayer";

const WASM_ROOT = resolve(process.env["AGENT_WASM_ROOT"] ?? "wasm");
const SCRATCH = mkdtempSync(join(tmpdir(), "splanc-loops-test-"));
process.env["SPLANC_CACHE_DIR"] = join(SCRATCH, "cache");
process.env["SPLANC_CONFIG_DIR"] = join(SCRATCH, "config");
const skip = SCHEDULE_IN_PROTO ? false : "this bundle's protocol has no schedule arms yet";

const FEATURES = ["effects", "perf", "stored_map", "list_effects", "effect_store", "wall_clock", "schedule", "loop"];
const GLOW = "vec3 shade(Led led) { return vec3(1.0, 0.5, 0.2); }";

before(async () => {
  await loadFxHost(WASM_ROOT);
});

test("the tools' loop input: entries, fades, limits, ids", () => {
  const l = loopFromInput(
    { name: "Evening", entries: [{ duration_s: 300 }, { duration_s: 600, crossfade_s: 20 }] },
    2,
    ["embers", "aurora"],
    7,
  );
  assert.equal(l.id, 2);
  assert.deepEqual(
    l.entries.map((e) => [e.effectId, e.durationS, e.crossfadeMs]),
    [
      ["embers", 300, 0],
      ["aurora", 600, 20_000],
    ],
  );
  assert.equal(l.crossfadeMs, 5000);
  assert.throws(() => loopFromInput({ entries: [{ duration_s: 5 }] }, 1, ["x"]), /10 s to 24 h/);
  assert.throws(() => loopFromInput({ entries: [{ duration_s: 20, crossfade_s: 15 }] }, 1, ["x"]), /half its time/);
  assert.equal(pickLoopId(undefined, [1, 2]), 3);
  assert.equal(pickLoopId(2, [1, 2]), 2);
  assert.equal(freeBlock([{ block: 1 }, {}, { block: 2 }]), 3);
});

test("a loop rule with until is a start and a stop sharing a block", () => {
  const [start, stop, ...rest] = loopRules(
    { when: "time", time: "18:00", days: "weekdays", action: { type: "loop", loop_id: 3, until: "23:30", power: true } },
    9,
  );
  assert.equal(rest.length, 0);
  assert.deepEqual(start!.action, { kind: "loop", loopId: 3, stop: false, power: true, thenEffectId: "" });
  assert.deepEqual(stop!.action, { kind: "loop", loopId: 3, stop: true, power: true, thenEffectId: "" });
  assert.equal(start!.minuteOfDay, 18 * 60);
  assert.equal(stop!.minuteOfDay, 23 * 60 + 30);
  assert.equal(start!.block, 9);
  assert.equal(stop!.block, 9);
  assert.equal(stop!.daysMask, start!.daysMask);
  // Past midnight: the stop is the next day's.
  const [s2, e2] = loopRules({ when: "time", time: "22:00", days: ["fri"], action: { type: "loop", loop_id: 1, until: "02:00" } }, 1);
  assert.equal(s2!.daysMask, 1 << 5);
  assert.equal(e2!.daysMask, 1 << 6);
  // Without until: one rule, no block.
  const one = loopRules({ when: "sunset", action: { type: "loop", loop_id: 1 } }, 4);
  assert.equal(one.length, 1);
  assert.equal(one[0]!.block, undefined);
});

describe("loop tools (MCP)", { skip }, () => {
  let players: FakePlayer[] = [];
  let hub: Hub;
  let client: Client;

  async function newPlayer(name: string, mac: string): Promise<FakePlayer> {
    const p = new FakePlayer({ name, mac });
    p.features = [...FEATURES];
    p.bundle = yFixture();
    await p.start();
    p.serveManifest();
    return p;
  }

  beforeEach(async () => {
    players = [await newPlayer("Fixture A", "CC:FD:49:00:00:11"), await newPlayer("Fixture B", "CC:FD:49:00:00:12")];
    for (const p of players) {
      p.storedEffects.set("embers", "Embers");
      p.storedEffects.set("aurora", "Aurora");
    }
    hub = new Hub({
      root: WASM_ROOT,
      hosts: players.map((p) => p.host),
      mdns: false,
      config: { players: {}, groups: {}, poses: {} },
      persist: () => undefined,
      registryDeps: { sweepHosts: () => [] },
    });
    const server = createServer(hub, {});
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    client = new Client({ name: "loops-test", version: "0" });
    await client.connect(b);
  });
  afterEach(async () => {
    await client.close();
    hub.close();
    for (const p of players) await p.stop();
  });

  async function call(name: string, args: Record<string, unknown> = {}) {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
    const text = r.content.find((x) => x.type === "text")?.text ?? "";
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* error text */
    }
    return { isError: r.isError === true, text, json };
  }

  const A = { players: "Fixture A" };
  /** Named players: each one's refusal is in its result (hub.ts shape), not a tool error. */
  const refused = (r: { isError: boolean; json: any }) => r.isError || /\b[1-9]\d* failed/.test(String(r.json?.summary ?? ""));
  const sent = (p: FakePlayer, type: string) => p.received.filter((m) => m.type === type);

  test("list_stored_effects names the store and its free slots", async () => {
    const r = await call("list_stored_effects", A);
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /embers/);
    assert.match(r.text, /"free": 14/);
  });

  test("set_loop adds, lists, asks before changing; entries from source are stored first", async () => {
    const add = await call("set_loop", {
      ...A,
      name: "Evening",
      entries: [
        { effect_id: "embers", duration_s: 300 },
        { effect_id: "glow", source: GLOW, duration_s: 120 },
      ],
    });
    assert.equal(add.isError, false, add.text);
    assert.match(add.text, /"saved": 1/);
    const a = players[0]!;
    assert.equal(a.storedEffects.get("glow"), "glow", "the source was stored first");
    assert.equal(a.loops.size, 1);
    assert.equal(players[1]!.loops.size, 0, "only the named player");
    const list = await call("list_loops", A);
    assert.match(list.text, /Evening/);
    assert.match(list.text, /"effect_id": "glow"/);
    const over = await call("set_loop", { ...A, id: 1, entries: [{ effect_id: "aurora", duration_s: 60 }] });
    assert.ok(refused(over), over.text);
    assert.match(over.text, /Ask the user/);
    const ok = await call("set_loop", { ...A, id: 1, overwrite: true, entries: [{ effect_id: "aurora", duration_s: 60 }] });
    assert.equal(ok.isError, false, ok.text);
    assert.equal((a.loops.get(1)!["entries"] as unknown[]).length, 1);
  });

  test("a long loop is written in pages of 8", async () => {
    const entries = Array.from({ length: 12 }, (_, i) => ({ effect_id: i % 2 ? "embers" : "aurora", duration_s: 30 + i }));
    const r = await call("set_loop", { ...A, entries });
    assert.equal(r.isError, false, r.text);
    assert.equal(sent(players[0]!, "set_loop").length, 2);
    assert.equal((players[0]!.loops.get(1)!["entries"] as unknown[]).length, 12);
    const list = await call("list_loops", A);
    assert.equal((list.text.match(/"duration_s"/g) ?? []).length, 12, "read back across pages");
  });

  test("delete_loop says what it would delete until confirmed", async () => {
    await call("set_loop", { ...A, name: "Night", entries: [{ effect_id: "embers", duration_s: 60 }] });
    const ask = await call("delete_loop", { ...A, id: 1 });
    assert.ok(refused(ask), ask.text);
    assert.match(ask.text, /loop #1 \\"Night\\".*confirmed: true/s);
    assert.equal(players[0]!.loops.size, 1);
    const ok = await call("delete_loop", { ...A, id: 1, confirmed: true });
    assert.equal(ok.isError, false, ok.text);
    assert.equal(players[0]!.loops.size, 0);
  });

  test("play_loop across players uses one anchor; stop ends it", async () => {
    const both = { players: "all" };
    const set = await call("set_loop", { ...both, entries: [{ effect_id: "embers", duration_s: 60 }, { effect_id: "aurora", duration_s: 60 }] });
    assert.equal(set.isError, false, set.text);
    const t0 = Date.now();
    const play = await call("play_loop", { ...both, loop_id: 1 });
    assert.equal(play.isError, false, play.text);
    const anchors = players.map((p) => Number(sent(p, "loop_control")[0]!["anchorUnixMs"]));
    assert.equal(anchors[0], anchors[1], "one anchor for every lamp");
    assert.ok(anchors[0]! >= t0 + 900 && anchors[0]! <= Date.now() + 1100, `anchor ${anchors[0]} ~ now + 1 s`);
    assert.match(play.text, /"running": true/);
    const skip = await call("play_loop", { ...both, action: "skip" });
    assert.equal(skip.isError, false, skip.text);
    assert.equal(players[0]!.loopRun.entry, 1);
    const stop = await call("play_loop", { ...both, action: "stop" });
    assert.equal(stop.isError, false, stop.text);
    assert.equal(players[0]!.loopRun.loopId, 0);
    const none = await call("play_loop", { ...A, loop_id: 9 });
    assert.ok(refused(none), none.text);
    assert.match(none.text, /no such loop/);
  });

  test("set_schedule's loop action with until writes 2 rules in one block", async () => {
    const a = players[0]!;
    a.schedule.set(5, { id: 5, block: 1, power: { on: true } });
    const r = await call("set_schedule", {
      ...A,
      rules: [{ when: "time", time: "18:00", days: "weekdays", action: { type: "loop", loop_id: 1, until: "23:00", power: true } }],
    });
    assert.equal(r.isError, false, r.text);
    const rules = [...a.schedule.values()].filter((x) => x["loop"] !== undefined);
    assert.equal(rules.length, 2);
    assert.equal(rules[0]!["block"], 2, "a block no rule uses");
    assert.equal(rules[1]!["block"], 2);
    const loops = rules.map((x) => x["loop"] as Record<string, unknown>);
    assert.equal(loops[0]!["loopId"], 1);
    assert.equal(loops[1]!["stop"], true);
  });
});
