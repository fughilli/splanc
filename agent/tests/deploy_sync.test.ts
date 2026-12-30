/**
 * deploy_effect on several players starts the effect on all of them at once (D-650):
 * the effect is loaded everywhere first (on each player's idle FX deck, the running
 * effect untouched), then every player switches on one scheduled instant on the
 * shared time base, a lead ahead that covers the slowest player's round trip. Against
 * fake players: a slow one, a failing one, firmware without decks (starts on arrival),
 * firmware without apply_at (hub-timed), a stateful effect (stays on deck B), and no
 * dark frame or flicker anywhere along the way; rollback_effect still works.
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
import { localLibrary } from "../src/libraryLocal";
import { DEFAULT_LEAD_MS, deployLeadMs, MAX_DEPLOY_LEAD_MS } from "../src/schedule";
import { createServer } from "../src/server";
import { DECKS_IN_PROTO } from "../src/session";
import { FakePlayer, SAME_INSTANT_MS, yFixture } from "./fakePlayer";

const WASM_ROOT = resolve(process.env["AGENT_WASM_ROOT"] ?? "wasm");
const SCRATCH = mkdtempSync(join(tmpdir(), "splanc-deploysync-test-"));
process.env["SPLANC_CACHE_DIR"] = join(SCRATCH, "cache");
process.env["SPLANC_CONFIG_DIR"] = join(SCRATCH, "config");

const OLD_FW = ["effects", "perf", "stored_map", "time_base", "uniform_commit"];
const DECKS = [...OLD_FW, "list_effects", "decks", "crossfade"];
const SCHED = [...DECKS, "apply_at"];
/** A direct upload held for its start, loaded onto deck A on its frame (D-680). */
const HOLD = [...SCHED, "fx_values_for", "fx_hold"];

/** No state, no buffers: a later copy shows the same frame (moves to deck A). */
const CALM = `
uniform float level : 0.0 .. 1.0 = 0.3;
vec3 shade(Led led) { return vec3(0.0, 0.0, level); }
`;
const STORM = `
uniform float rain : 0.0 .. 1.0 = 0.8;
vec3 shade(Led led) { return vec3(rain, rain, fract(time)); }
`;
/** Integrated phase (the rate-control pattern): stays on deck B. */
const DRIFT = `
uniform float speed : 0.0 .. 2.0 = 0.5;
state float ph;
void update() { ph = fract(ph + dt * speed); }
vec3 shade(Led led) { return vec3(ph, 0.2, 0.4); }
`;

type Text = { type: string; text?: string };

const settle = () => new Promise((r) => setTimeout(r, 60));
async function until(what: string, ok: () => boolean, timeoutMs = 5000): Promise<void> {
  const end = performance.now() + timeoutMs;
  while (!ok()) {
    if (performance.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

test("deployLeadMs: two round trips of the slowest player plus slack, within bounds", () => {
  assert.equal(deployLeadMs([]), DEFAULT_LEAD_MS);
  assert.equal(deployLeadMs([5, 10]), DEFAULT_LEAD_MS, "a quick room keeps the usual lead");
  assert.equal(deployLeadMs([20, 300]), 660);
  assert.equal(deployLeadMs([5_000]), MAX_DEPLOY_LEAD_MS, "capped");
  assert.equal(deployLeadMs([Number.NaN, 40]), DEFAULT_LEAD_MS);
});

describe("deploy_effect starts in step (MCP, several players)", { skip: DECKS_IN_PROTO ? false : "no FX decks in this bundle" }, () => {
  let players: FakePlayer[] = [];
  let hub: Hub;
  /** The hub's skew bound from the last clock alignment (time_base.skew_bound_ms): each
   * player's epoch is the hub's plus an offset measured to within half its round trip, so
   * two players' dues for one instant may differ by that much beyond whole-ms rounding.
   * Idle that is well under a ms; on a loaded CI runner a few ms (3430/3426/3429 seen). */
  let skewMs = 0;
  /** Two players' dues for one instant: rounding plus what the hub measured it could promise. */
  const together = () => SAME_INSTANT_MS + skewMs;
  let client: Client;

  before(async () => {
    await loadFxHost(WASM_ROOT);
  });

  async function open(features: string[][]) {
    players = [];
    for (const [i, f] of features.entries()) {
      const p = new FakePlayer({ name: `Fixture ${"ABCD"[i]}`, mac: `CC:FD:49:00:00:2${i}` });
      p.features = f;
      p.bundle = yFixture();
      p.clockOffsetMs = i * 12_345; // every player's clock reads differently
      await p.start();
      p.serveManifest();
      players.push(p);
    }
    hub = new Hub({
      root: WASM_ROOT,
      hosts: players.map((p) => p.host),
      mdns: false,
      config: { players: {}, groups: {}, poses: {} },
      persist: () => undefined,
      registryDeps: { sweepHosts: () => [] },
    });
    const server = createServer(hub, { library: localLibrary(null) });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    client = new Client({ name: "deploysync-test", version: "0" });
    await client.connect(b);
  }

  beforeEach(() => {
    players = [];
    skewMs = 0;
  });
  afterEach(async () => {
    await client?.close();
    hub?.close();
    for (const p of players) await p.stop();
  });

  async function call(name: string, args: Record<string, unknown> = {}) {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Text[] };
    const text = r.content.find((x) => x.type === "text")?.text ?? "";
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* error text */
    }
    const bound = json?.time_base?.skew_bound_ms ?? json?.skew_bound_ms;
    if (typeof bound === "number") skewMs = bound;
    return { isError: r.isError === true, text, json };
  }

  const byName = (json: any): Record<string, any> => Object.fromEntries((json.results as any[]).map((x) => [x.player.name, x]));
  /** The scheduled crossfade cut (the visible switch) each player got from the last deploy. */
  const cuts = () => players.map((p) => p.scheduled.filter((s) => s.type === "set_crossfade").at(-1));
  /** What the LEDs showed from the first message after `mark` on: never dark, never back. */
  function assertNoBlip(p: FakePlayer, from: number, oldId: string | null, newId: string) {
    const seen = p.shown.slice(from).map((s) => s.ids.join("+"));
    const firstNew = seen.findIndex((x) => x === newId);
    assert.ok(firstNew >= 0, `${p.name}: shows ${newId} at the end (saw ${seen.join(", ")})`);
    for (const [i, x] of seen.entries()) {
      if (i < firstNew) assert.equal(x, oldId ?? "", `${p.name}: the old effect plays until the switch (saw ${seen.join(", ")})`);
      else assert.equal(x, newId, `${p.name}: only the new effect after the switch, no flicker or dark frame (saw ${seen.join(", ")})`);
    }
  }

  test("three players, one slow to upload: all switch on one instant; a stateless effect ends on deck A", async () => {
    await open([SCHED, SCHED, SCHED]);
    const first = await call("deploy_effect", { effect_id: "calm", source: CALM, players: "all" });
    assert.equal(first.isError, false, first.text);
    for (const p of players) assert.equal(p.effect?.id, "calm");
    assert.equal(typeof first.json.time_base?.skew_bound_ms, "number", "the first deploy aligns the clocks and says how well");

    players[1]!.slow.set("submit_effect", 400); // B takes far longer to take the upload
    const marks = players.map((p) => p.shown.length);
    const t0 = performance.now();
    const r = await call("deploy_effect", { effect_id: "storm", source: STORM, players: "all" });
    assert.equal(r.isError, false, r.text);
    assert.ok(performance.now() - t0 >= 400, "waited for the slow upload before starting anyone");
    assert.equal(r.json.summary, "ok on all 3");
    assert.equal(r.json.start.together, 3);
    assert.deepEqual(r.json.start.scheduled, ["Fixture A", "Fixture B", "Fixture C"]);
    assert.ok(r.json.start.lead_ms >= DEFAULT_LEAD_MS);
    assert.equal(r.json.start.note, undefined, r.text);

    // One instant everywhere, after the slow upload finished, each sent ahead of it.
    const c = cuts();
    assert.ok(c.every((x) => x), "every player got a scheduled cut");
    for (const x of c) assert.ok(Math.abs(x!.dueHubMs - c[0]!.dueHubMs) <= together(), `same instant (±${together()} ms): ${c.map((y) => y!.dueHubMs)}`);
    assert.ok(c[0]!.dueHubMs >= t0 + 400, "after the slowest player was loaded");
    for (const x of c) assert.ok(x!.at <= x!.dueHubMs, "arrived before it is due");
    // The deck B start rides the same instant as the cut (parked until then).
    for (const p of players) {
      const se = p.scheduled.filter((s) => s.type === "set_effect").at(-1)!;
      assert.ok(Math.abs(se.dueHubMs - c[0]!.dueHubMs) <= together(), `${p.name}: deck B start with the cut`);
      const sub = p.received.filter((m) => m.type === "submit_effect" && m["effectId"] === "storm");
      assert.equal(sub[0]!["deck"], 1, "loaded on the idle deck B first");
      assert.equal(sub[0]!["activate"], false, "parked: its state starts at the switch");
    }

    // Stateless: moved to deck A afterwards (persisted, JIT), deck B cleared.
    for (const [name, x] of Object.entries(byName(r.json))) {
      assert.equal(x.ok, true, name);
      assert.equal(x.result.deck, "A", name);
      assert.equal(x.result.started, "scheduled");
      assert.equal(x.result.persists_reboot, true);
      assert.ok(x.result.bytecode_bytes > 0);
    }
    for (const [i, p] of players.entries()) {
      assert.equal(p.effect?.id, "storm");
      assert.equal(p.deckB, null, "deck B cleared");
      assert.equal(p.crossfade, 0);
      assertNoBlip(p, marks[i]!, "calm", "storm");
      // The move to deck A (its cut on arrival, and deck B cleared) comes only after the
      // scheduled start has applied: a player acknowledges that on arrival, and on the
      // device a move before it would show the effect early, then cut to a cleared deck.
      const moveAt = p.xfTimeline.filter((e) => e.position === 0).at(-1)!.at;
      assert.ok(moveAt > c[0]!.dueHubMs, `${p.name}: the move (${moveAt.toFixed(0)}) after the start (${c[0]!.dueHubMs.toFixed(0)})`);
      assert.equal(p.crossfadeAt(performance.now()), 0, `${p.name}: deck A shows at the end, as replayed on the device's timeline`);
    }
    // rollback_effect still works: the previous effect comes back everywhere.
    const back = await call("rollback_effect", { players: "all" });
    assert.equal(back.isError, false, back.text);
    for (const p of players) assert.deepEqual(p.visible().map((d) => p.deck(d === "A" ? 0 : 1)!.id), ["calm"]);
  });

  test("an effect with state starts on deck B in step and stays there; rollback switches back", async () => {
    await open([SCHED, SCHED]);
    await call("deploy_effect", { effect_id: "calm", source: CALM, players: "all" });
    const marks = players.map((p) => p.shown.length);
    const r = await call("deploy_effect", { effect_id: "drift", source: DRIFT, players: "all" });
    assert.equal(r.isError, false, r.text);
    const c = cuts();
    assert.ok(Math.abs(c[0]!.dueHubMs - c[1]!.dueHubMs) <= together());
    for (const [name, x] of Object.entries(byName(r.json))) {
      assert.equal(x.result.deck, "B", name);
      assert.equal(x.result.persists_reboot, true, "a copy waits on deck A for a reboot");
      assert.match(x.result.note, /keeps state/);
      assert.match(x.result.note, /a copy on deck A/);
    }
    for (const [i, p] of players.entries()) {
      assert.equal(p.deckB?.id, "drift");
      assert.equal(p.effect?.id, "drift", "deck A (what a reboot resumes) holds a copy");
      assert.equal(p.crossfade, 1, "deck B keeps showing: its state started at the switch");
      const subA = p.received.filter((m) => m.type === "submit_effect" && m["effectId"] === "drift" && (m["deck"] ?? 0) === 0);
      assert.equal(subA[0]!["activate"], true, "the copy runs (a parked deck-A upload would boot dark)");
      assertNoBlip(p, marks[i]!, "calm", "drift");
    }
    const back = await call("rollback_effect", { players: "all" });
    assert.equal(back.isError, false, back.text);
    for (const x of back.json.results) assert.equal(x.result.restored, "calm");
    for (const p of players) {
      assert.equal(p.crossfade, 0);
      assert.equal(p.effect?.id, "calm");
    }
    // Deploying it again works the same way (deck B was idle again after the rollback).
    const next = await call("deploy_effect", { effect_id: "drift", source: DRIFT, players: "all" });
    assert.equal(next.isError, false, next.text);
    for (const x of next.json.results) assert.equal(x.result.deck, "B");
    for (const p of players) assert.equal(p.deckB?.id, "drift");
  });

  test("while deck B shows, the next deploy waits running unseen on deck A and cuts to it", async () => {
    await open([SCHED, SCHED]);
    await call("deploy_effect", { effect_id: "drift", source: DRIFT, players: "all" });
    for (const p of players) assert.equal(p.deckB?.id, "drift");
    const marks = players.map((p) => p.shown.length);
    const r = await call("deploy_effect", { effect_id: "storm", source: STORM, players: "all" });
    assert.equal(r.isError, false, r.text);
    const c = cuts();
    assert.ok(Math.abs(c[0]!.dueHubMs - c[1]!.dueHubMs) <= together());
    for (const [i, p] of players.entries()) {
      const sub = p.received.filter((m) => m.type === "submit_effect" && m["effectId"] === "storm");
      assert.equal(sub.length, 1, "one upload: deck A was the idle deck");
      assert.equal(sub[0]!["deck"] ?? 0, 0);
      assert.equal(sub[0]!["activate"], true, "running unseen (a parked deck-A upload would boot dark)");
      assert.equal(p.crossfade, 0);
      assert.equal(p.deckB?.id, "drift", "the previous effect stays on deck B");
      assertNoBlip(p, marks[i]!, "drift", "storm");
    }
    for (const x of r.json.results) assert.equal(x.result.deck, "A");
    const back = await call("rollback_effect", { seconds: 0, players: "all" });
    for (const x of back.json.results) assert.equal(x.result.restored, "drift");
    for (const p of players) assert.equal(p.crossfade, 1);
  });

  test("a player that fails its upload is reported; the others still start together", async () => {
    await open([SCHED, SCHED, SCHED]);
    await call("deploy_effect", { effect_id: "calm", source: CALM, players: "all" });
    players[2]!.nextUploadError = { code: "bad_fxb", message: "fxb failed to parse" };
    const n = players.map((p) => p.scheduled.length);
    const r = await call("deploy_effect", { effect_id: "storm", source: STORM, players: "all" });
    assert.equal(r.isError, false, r.text);
    const x = byName(r.json);
    assert.equal(x["Fixture C"].ok, false);
    assert.match(x["Fixture C"].error, /fxb|parse/);
    assert.equal(x["Fixture A"].ok, true);
    assert.equal(x["Fixture B"].ok, true);
    assert.deepEqual(r.json.start.not_started, ["Fixture C"]);
    assert.match(r.json.start.note, /Fixture C didn't start/);
    const c = cuts();
    assert.ok(Math.abs(c[0]!.dueHubMs - c[1]!.dueHubMs) <= together(), "the two that loaded switch together");
    assert.equal(players[2]!.scheduled.length, n[2], "nothing scheduled on the failed one");
    assert.equal(players[2]!.effect?.id, "calm", "it keeps playing what it had");
    assert.equal(players[0]!.effect?.id, "storm");
  });

  test("a player whose start never arrives keeps its old effect and is reported", async () => {
    await open([SCHED, SCHED]);
    await call("deploy_effect", { effect_id: "calm", source: CALM, players: "all" });
    players[1]!.refuse.set("set_effect", { code: "busy", message: "not now" });
    const r = await call("deploy_effect", { effect_id: "drift", source: DRIFT, players: "all" });
    const x = byName(r.json);
    assert.equal(x["Fixture A"].ok, true);
    assert.equal(x["Fixture B"].ok, false);
    assert.match(x["Fixture B"].error, /uploaded .* but didn't start/);
    assert.deepEqual(players[1]!.visible().map((d) => players[1]!.deck(d === "A" ? 0 : 1)!.id), ["calm"]);
  });

  test("old firmware without decks starts on arrival; without apply_at the hub times it; both said", async () => {
    await open([SCHED, DECKS, OLD_FW]);
    await call("deploy_effect", { effect_id: "calm", source: CALM, players: "all" });
    const r = await call("deploy_effect", { effect_id: "storm", source: STORM, players: "all" });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.json.summary, "ok on all 3");
    assert.deepEqual(r.json.start.scheduled, ["Fixture A"]);
    assert.deepEqual(r.json.start.hub_timed, ["Fixture B"]);
    assert.deepEqual(r.json.start.on_arrival, ["Fixture C"]);
    assert.match(r.json.start.note, /Fixture B can't take a scheduled start/);
    assert.match(r.json.start.note, /Fixture C started on arrival/);
    const x = byName(r.json);
    assert.equal(x["Fixture B"].result.started, "hub-timed");
    assert.equal(x["Fixture C"].result.started, "on arrival");
    assert.match(x["Fixture C"].result.note, /no second FX deck/);
    assert.equal(players[1]!.received.filter((m) => m["applyAtMs"] !== undefined).length, 0);
    for (const p of players) assert.equal(p.effect?.id, "storm");
  });

  test("no room on the idle deck: that player loads on deck A at once and says why", async () => {
    await open([SCHED, SCHED]);
    await call("deploy_effect", { effect_id: "calm", source: CALM, players: "all" });
    players[1]!.nextUploadError = { code: "effect_too_large", message: "the two decks' buffers exceed the 24 KB fx arena" };
    const r = await call("deploy_effect", { effect_id: "storm", source: STORM, players: "all" });
    assert.equal(r.isError, false, r.text);
    const x = byName(r.json);
    assert.equal(x["Fixture B"].ok, true, r.text);
    assert.equal(x["Fixture B"].result.started, "on arrival");
    assert.match(x["Fixture B"].result.note, /buffer arena/);
    assert.equal(players[1]!.effect?.id, "storm");
  });

  test("players without a shared time base are aligned first (re-using the room epoch)", async () => {
    await open([SCHED, SCHED]);
    const r = await call("deploy_effect", { effect_id: "storm", source: STORM, players: "all" });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.json.time_base.time_base, "applied");
    const epochs = players.map((p) => p.timeBase! - p.clockOffsetMs);
    assert.ok(Math.abs(epochs[0]! - epochs[1]!) <= 5, "one room epoch");
    // A second deploy keeps that epoch: nothing running jumps in time.
    const before = players.map((p) => p.timeBase);
    const again = await call("deploy_effect", { effect_id: "calm", source: CALM, players: "all" });
    assert.equal(again.json.time_base, undefined);
    assert.deepEqual(players.map((p) => p.timeBase), before);
    await settle();
  });

  test("fx_hold: every player loads onto deck A on the instant, stateful too; no deck-B run, no settle", async () => {
    await open([HOLD, HOLD, HOLD]);
    await call("deploy_effect", { effect_id: "calm", source: CALM, players: "all" });
    players[2]!.slow.set("submit_effect", 300);
    const marks = players.map((p) => p.shown.length);
    const t0 = performance.now();
    const r = await call("deploy_effect", { effect_id: "drift", source: DRIFT, players: "all" });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.json.start.together, 3);
    // The held loads' starts: one instant, after the slowest upload, each sent ahead of it.
    const starts = players.map((p) => p.scheduled.filter((x) => x.type === "set_effect").at(-1)!);
    for (const x of starts) assert.ok(Math.abs(x.dueHubMs - starts[0]!.dueHubMs) <= together(), `same instant (±${together()} ms): ${starts.map((y) => y.dueHubMs)}`);
    assert.ok(starts[0]!.dueHubMs >= t0 + 300);
    for (const x of starts) assert.ok(x.at <= x.dueHubMs, "arrived before it is due");
    for (const [i, p] of players.entries()) {
      const sub = p.received.filter((m) => m.type === "submit_effect" && m["effectId"] === "drift");
      assert.equal(sub.length, 1, `${p.name}: one upload`);
      assert.equal(sub[0]!["hold"], true);
      assert.equal(sub[0]!["deck"] ?? 0, 0, "held for deck A");
      assert.equal(sub[0]!["activate"], true);
      assert.equal(p.heldStarts.at(-1)!.effectId, "drift");
      assert.equal(p.effect?.id, "drift");
      assert.equal(p.deckB, null, "deck B never used");
      assert.equal(p.crossfade, 0);
      assert.ok(!p.received.some((m) => m.type === "set_crossfade" && p.received.indexOf(m) > p.received.indexOf(sub[0]!)), "no cut");
      // Its start values for the instant, on the effect after its load.
      const v = p.valuesFor.filter((x) => x.effectId === "drift").at(-1)!;
      assert.equal(v.applied, "after load");
      assert.equal(v.applyAtMs, p.heldStarts.at(-1)!.applyAtMs);
      assert.deepEqual(p.effect!.current.find((c) => c.slot === 0)?.value, [0.5], "speed starts at its default");
      assertNoBlip(p, marks[i]!, "calm", "drift");
    }
    for (const [name, x] of Object.entries(byName(r.json))) {
      assert.equal(x.result.deck, "A", name);
      assert.equal(x.result.loaded, "at the start");
      assert.equal(x.result.persists_reboot, true);
      assert.equal(x.result.note, undefined, "no deck-B caveats");
    }
    // Rollback: deck A was overwritten, so the previous effect is re-uploaded.
    const back = await call("rollback_effect", { players: "all" });
    assert.equal(back.isError, false, back.text);
    for (const p of players) assert.equal(p.effect?.id, "calm");
  });

  test("fx_hold next to older firmware: one instant; the older one goes through deck B and settles", async () => {
    await open([HOLD, SCHED]);
    await call("deploy_effect", { effect_id: "calm", source: CALM, players: "all" });
    const marks = players.map((p) => p.shown.length);
    const r = await call("deploy_effect", { effect_id: "storm", source: STORM, players: "all" });
    assert.equal(r.isError, false, r.text);
    const held = players[0]!.scheduled.filter((x) => x.type === "set_effect").at(-1)!;
    const cut = players[1]!.scheduled.filter((x) => x.type === "set_crossfade").at(-1)!;
    assert.ok(Math.abs(held.dueHubMs - cut.dueHubMs) <= together(), "the held load and the deck-B cut on one instant");
    assert.equal(players[0]!.received.find((m) => m.type === "submit_effect" && m["effectId"] === "storm")!["hold"], true);
    const old = players[1]!.received.filter((m) => m.type === "submit_effect" && m["effectId"] === "storm");
    assert.notEqual(old[0]!["hold"], true, "never a hold to firmware without fx_hold");
    assert.equal(old[0]!["deck"], 1);
    for (const [i, p] of players.entries()) {
      assert.equal(p.effect?.id, "storm");
      assert.equal(p.deckB, null);
      assertNoBlip(p, marks[i]!, "calm", "storm");
    }
    assert.equal(byName(r.json)["Fixture A"].result.loaded, "at the start");
    assert.equal(byName(r.json)["Fixture B"].result.loaded, undefined);
  });

  test("fx_hold while deck B shows: the load and the cut back to deck A on one frame", async () => {
    await open([HOLD, HOLD]);
    await call("deploy_effect", { effect_id: "calm", source: CALM, players: "all" });
    const xf = await call("crossfade_to", { effect_id: "drift", source: DRIFT, seconds: 0, players: "all" });
    assert.equal(xf.isError, false, xf.text);
    for (const p of players) assert.equal(p.crossfade, 1);
    const marks = players.map((p) => p.shown.length);
    const r = await call("deploy_effect", { effect_id: "storm", source: STORM, players: "all" });
    assert.equal(r.isError, false, r.text);
    for (const [i, p] of players.entries()) {
      const se = p.scheduled.filter((x) => x.type === "set_effect").at(-1)!;
      const cut = p.scheduled.filter((x) => x.type === "set_crossfade").at(-1)!;
      assert.ok(Math.abs(se.dueHubMs - cut.dueHubMs) <= 2, "the cut rides the load's instant");
      const order = p.received.map((m) => m.type);
      assert.ok(order.lastIndexOf("set_effect") < order.lastIndexOf("set_crossfade"), "load first, then the cut (same frame)");
      assert.equal(p.effect?.id, "storm");
      assert.equal(p.deckB?.id, "drift", "the previous effect stays on deck B");
      assert.equal(p.crossfade, 0);
      assertNoBlip(p, marks[i]!, "drift", "storm");
    }
    const back = await call("rollback_effect", { seconds: 0, players: "all" });
    assert.equal(back.isError, false, back.text);
    for (const x of back.json.results) assert.equal(x.result.restored, "drift");
  });

  test("fx_hold refused (busy): that player takes the idle deck as before, still on the instant", async () => {
    await open([HOLD, HOLD]);
    await call("deploy_effect", { effect_id: "calm", source: CALM, players: "all" });
    players[1]!.nextUploadError = { code: "busy", message: "a shared effect is staged" };
    const marks = players.map((p) => p.shown.length);
    const r = await call("deploy_effect", { effect_id: "storm", source: STORM, players: "all" });
    assert.equal(r.isError, false, r.text);
    const subs = players[1]!.received.filter((m) => m.type === "submit_effect" && m["effectId"] === "storm");
    assert.equal(subs[0]!["hold"], true);
    assert.equal(subs[1]!["deck"], 1, "then the idle deck B");
    const held = players[0]!.scheduled.filter((x) => x.type === "set_effect").at(-1)!;
    const cut = players[1]!.scheduled.filter((x) => x.type === "set_crossfade").at(-1)!;
    assert.ok(Math.abs(held.dueHubMs - cut.dueHubMs) <= together(), "the held load and the other player's cut on one instant");
    for (const [i, p] of players.entries()) {
      assert.equal(p.effect?.id, "storm");
      assertNoBlip(p, marks[i]!, "calm", "storm");
    }
  });

  test("one player: deployed on arrival on deck A, nothing scheduled", async () => {
    await open([SCHED, SCHED]);
    const r = await call("deploy_effect", { effect_id: "storm", source: STORM, players: "Fixture A" });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.json.start, undefined);
    assert.equal(players[0]!.scheduled.length, 0);
    const sub = players[0]!.received.find((m) => m.type === "submit_effect")!;
    assert.equal(sub["deck"] ?? 0, 0);
    assert.equal(sub["activate"], true);
    await until("the effect", () => players[0]!.effect?.id === "storm");
  });
});
