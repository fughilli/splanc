/**
 * deploy_effect and crossfade_to on meshes (meshDeploy.ts; docs/design/synced-show.md
 * "Deploys", mesh-m6.md "Cue, then switch at a given time"): each mesh is reached through
 * ONE gateway (its members are never opened), and meshes and standalone lamps switch on
 * one instant of the shared time base. Against fake players in fake meshes: two meshes
 * and a standalone lamp on one frame ("mesh_cue": a cue, then one timed share per mesh);
 * a gateway without "mesh_cue" (the effect goes by the idle deck and a relayed switch);
 * a member that missed the cue (it loads late and says so); a deck-B cue and crossfade
 * over the mesh; mesh_send's deck.
 */

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, before, describe, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { loadFxHost } from "../src/fxhost";
import { Hub } from "../src/hub";
import { localLibrary } from "../src/libraryLocal";
import { firmwareWord, memberFeatures, memberOutcome, nodeOfMac } from "../src/meshDeploy";
import { createServer, withMeshDeck } from "../src/server";
import { DECKS_IN_PROTO, meshUniformMessages } from "../src/session";
import { MESH_INNER_MAX } from "../../web/src/net/mesh";
import { encodeClient } from "../../web/src/net/proto";
import { FakeMesh } from "./fakeMesh";
import { FakePlayer, SAME_INSTANT_MS, yFixture } from "./fakePlayer";

const WASM_ROOT = resolve(process.env["AGENT_WASM_ROOT"] ?? "wasm");
const SCRATCH = mkdtempSync(join(tmpdir(), "splanc-meshdeploy-test-"));
process.env["SPLANC_CACHE_DIR"] = join(SCRATCH, "cache");
process.env["SPLANC_CONFIG_DIR"] = join(SCRATCH, "config");

const SCHED = ["effects", "perf", "stored_map", "time_base", "uniform_commit", "list_effects", "decks", "crossfade", "apply_at"];
const MESH = [...SCHED, "mesh"];
const MESH_CUE = [...MESH, "mesh_cue"];
/** Firmware with the crossfade glide and start values for one effect (D-685, D-687). */
const GLIDE = ["xf_ramp", "fx_values_for"];
const MESH_GLIDE = [...MESH_CUE, ...GLIDE];

const CALM = `
uniform float level : 0.0 .. 1.0 = 0.3;
vec3 shade(Led led) { return vec3(0.0, 0.0, level); }
`;
const STORM = `
uniform float rain : 0.0 .. 1.0 = 0.8;
vec3 shade(Led led) { return vec3(rain, rain, fract(time)); }
`;

type Text = { type: string; text?: string };

test("node ids from MACs, as the firmware derives them", () => {
  assert.equal(nodeOfMac("CC:FD:49:00:12:34"), 0x1234);
  assert.equal(nodeOfMac("ccfd4900ffff"), 0xfffe, "never broadcast");
  assert.equal(nodeOfMac("CC:FD:49:00:00:00"), 1, "never zero");
  assert.equal(nodeOfMac("host:10.0.0.7"), undefined);
});

test("member outcomes from a mesh result", () => {
  const r = {
    members: [
      { node: 1, status: "MESH_MEMBER_OK" },
      { node: 2, status: "MESH_MEMBER_OK", code: 0xb011 },
      { node: 3, status: "MESH_MEMBER_FAILED", code: 0xb010 },
      { node: 4, status: "MESH_MEMBER_MISSING" },
    ],
  };
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => memberOutcome(r, n).outcome), ["ok", "late", "failed", "missing", "missing"]);
});

test("a firmware build's word, as members report it", () => {
  // FNV-1a 32 of the version string (main.cpp lm_mesh_status_fill).
  assert.equal(firmwareWord(""), 0x811c9dc5);
  assert.equal(firmwareWord("a"), 0xe40c292c);
  const state = { members: [{ node: 2, firmware: firmwareWord("1.9.0") }, { node: 3, firmware: firmwareWord("1.8.0") }, { node: 4 }] };
  assert.deepEqual([...memberFeatures("1.9.0", ["xf_ramp"], state, [2])], ["xf_ramp"]);
  assert.deepEqual([...memberFeatures("1.9.0", ["xf_ramp"], state, [2, 3])], [], "another build");
  assert.deepEqual([...memberFeatures("1.9.0", ["xf_ramp"], state, [2, 4])], [], "not reported yet");
});

test("start values go as set_uniforms that each fit one mesh packet", () => {
  const values = Array.from({ length: 40 }, (_, i) => ({ slot: i, value: [i / 40] }));
  const msgs = meshUniformMessages(values, 0, { effectId: "storm", applyAtMs: 123_456 });
  assert.ok(msgs.length > 1, `${msgs.length}`);
  for (const m of msgs) {
    assert.ok(encodeClient(m as never).length <= MESH_INNER_MAX, `${encodeClient(m as never).length}`);
    assert.equal(m["effectId"], "storm");
    assert.equal(m["applyAtMs"], 123_456);
    assert.equal(m["commit"], false);
  }
  assert.deepEqual(
    msgs.flatMap((m) => m["values"] as { slot: number }[]).map((v) => v.slot),
    values.map((v) => v.slot),
  );
});

test("mesh_send's deck goes on the messages that have one", () => {
  assert.deepEqual(withMeshDeck({ type: "set_effect", effectId: "x" }, "B"), { type: "set_effect", effectId: "x", deck: 1 });
  assert.deepEqual(withMeshDeck({ type: "set_uniforms", values: [] }, "A"), { type: "set_uniforms", values: [], deck: 0 });
  assert.deepEqual(withMeshDeck({ type: "set_crossfade", position: 1 }, undefined), { type: "set_crossfade", position: 1 });
  assert.throws(() => withMeshDeck({ type: "set_crossfade", position: 1 }, "B"), /deck applies to/);
});

describe("deploys and crossfades through mesh gateways (MCP)", { skip: DECKS_IN_PROTO ? false : "no FX decks in this bundle" }, () => {
  let players: FakePlayer[] = [];
  let hub: Hub;
  let client: Client;

  before(async () => {
    await loadFxHost(WASM_ROOT);
  });

  /** Players named by letter; `meshes` groups letters into meshes (the first listed is the
   * one the agent tends to open first); the rest are standalone. */
  async function open(letters: string, meshes: string[], features: (l: string) => string[]): Promise<FakeMesh[]> {
    players = [];
    for (const [i, l] of [...letters].entries()) {
      const p = new FakePlayer({ name: `Lamp ${l}`, mac: `CC:FD:49:00:1${i}:${(0x20 + i).toString(16)}` });
      p.features = features(l);
      p.bundle = yFixture();
      p.clockOffsetMs = i * 12_345;
      await p.start();
      p.serveManifest();
      players.push(p);
    }
    const fakes = meshes.map((m, k) => new FakeMesh([...m].map((l) => by(l)), 0x5350_4c00 + k));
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
    client = new Client({ name: "meshdeploy-test", version: "0" });
    await client.connect(b);
    return fakes;
  }

  afterEach(async () => {
    await client?.close();
    hub?.close();
    for (const p of players) await p.stop();
  });

  const by = (l: string): FakePlayer => players.find((p) => p.name === `Lamp ${l}`)!;

  async function call(name: string, args: Record<string, unknown> = {}) {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Text[] };
    const text = r.content.find((x) => x.type === "text")?.text ?? "";
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* error text */
    }
    return { isError: r.isError === true, text, json };
  }

  const byName = (json: any): Record<string, any> => Object.fromEntries((json.results as any[]).map((x) => [x.player.name, x]));
  /** What the agent asked a player over its own session, past discovery's hello (the
   * test's host list identifies players by connecting; mDNS adverts do that in the field). */
  const talkedTo = (p: FakePlayer) => p.direct.filter((t) => t !== "hello");
  /** The gateway of a fake mesh: the member the agent talked to. */
  const gatewayOf = (m: FakeMesh) => m.members.find((p) => talkedTo(p).length > 0)!;
  /** The instant of the last scheduled change of `type` a player got (hub ms). */
  const lastDue = (p: FakePlayer, type: string) => p.scheduled.filter((s) => s.type === type).at(-1)?.dueHubMs;

  test("two meshes and a standalone lamp switch on one frame; members are never opened", async () => {
    const [m1, m2] = await open("ABCDEF", ["ABC", "DE"], (l) => (l === "F" ? SCHED : MESH_CUE));
    const all = "ABCDEF".split("").map((l) => `Lamp ${l}`);
    const first = await call("deploy_effect", { effect_id: "calm", source: CALM, players: all });
    assert.equal(first.isError, false, first.text);
    const g1 = gatewayOf(m1!);
    const g2 = gatewayOf(m2!);
    for (const m of [m1!, m2!]) {
      for (const p of m.members) if (p !== gatewayOf(m)) assert.deepEqual(talkedTo(p), [], `${p.name}: only the gateway is talked to`);
    }
    const ops0 = [m1!.ops.length, m2!.ops.length];
    const r = await call("deploy_effect", { effect_id: "storm", source: STORM, players: all });
    assert.equal(r.isError, false, r.text);
    const res = byName(r.json);
    for (const n of all) assert.equal(res[n].ok, true, `${n}: ${JSON.stringify(res[n])}`);
    // One cue and one timed switch per mesh; no relayed deck juggling.
    for (const [k, m] of [m1!, m2!].entries()) {
      const ops = m.ops.slice(ops0[k]);
      assert.deepEqual(
        ops.map((o) => [o.inner, o.hold, o.applyAtMs !== undefined, o.deck, o.activate]),
        [
          ["submit_effect", true, false, 0, true],
          ["submit_effect", false, true, 0, true],
        ],
        JSON.stringify(ops),
      );
    }
    // Every lamp switches at the same instant: a mesh's members and gateway by the timed
    // share (deck A at the frame), the standalone lamp by its crossfade cut.
    const due = [lastDue(by("F"), "set_crossfade")!, ...[m1!, m2!].flatMap((m) => m.members.map((p) => lastDue(p, "submit_effect")!))];
    for (const d of due) assert.ok(d !== undefined && Math.abs(d - due[0]!) <= SAME_INSTANT_MS, `one instant: ${due.map((x) => x?.toFixed(1)).join(", ")}`);
    // Each mesh lamp shows the new effect on deck A (persisted, JIT); no deck-B detour.
    for (const m of [m1!, m2!]) for (const p of m.members) assert.deepEqual(p.visible().map((d) => p.deck(d === "A" ? 0 : 1)!.id), ["storm"], p.name);
    assert.equal(res["Lamp B"].result.deck, "A");
    assert.equal(res["Lamp B"].result.started, "scheduled");
    assert.equal(res["Lamp B"].result.via, g1.name);
    const meshes = r.json.start.meshes as any[];
    assert.deepEqual(meshes.map((x) => x.gateway).sort(), [g1.name, g2.name].sort());
    assert.match(meshes[0].path, /cue held on every member/);
    for (const m of [m1!, m2!]) for (const p of m.members) if (p !== gatewayOf(m)) assert.deepEqual(talkedTo(p), [], `${p.name}: never talked to`);
    assert.ok(g1 !== g2);
  });

  test("a member that missed the cue loads late and says so", async () => {
    const [m1] = await open("ABCF", ["ABC"], (l) => (l === "F" ? SCHED : MESH_CUE));
    const all = ["Lamp A", "Lamp B", "Lamp C", "Lamp F"];
    assert.equal((await call("deploy_effect", { effect_id: "calm", source: CALM, players: all })).isError, false);
    const gw = gatewayOf(m1!);
    const miss = m1!.members.find((p) => p !== gw)!;
    m1!.missBlob.add(miss);
    const r = await call("deploy_effect", { effect_id: "storm", source: STORM, players: all });
    assert.equal(r.isError, false, r.text);
    const res = byName(r.json);
    assert.equal(res[miss.name].ok, true);
    assert.equal(res[miss.name].result.late, true);
    assert.match(res[miss.name].result.note, /after the instant .*hadn't.* fetched/);
    assert.match(r.json.start.note, new RegExp(`${miss.name} \\(mesh member: loaded after the instant\\)`));
    for (const p of m1!.members) if (p !== miss) assert.equal(res[p.name].result.late, undefined, p.name);
  });

  test("a gateway without mesh_cue: the idle deck and a relayed switch, on the same instant", async () => {
    const [m1] = await open("ABCF", ["ABC"], (l) => (l === "F" ? SCHED : MESH));
    const all = ["Lamp A", "Lamp B", "Lamp C", "Lamp F"];
    assert.equal((await call("deploy_effect", { effect_id: "calm", source: CALM, players: all })).isError, false);
    const n0 = m1!.ops.length;
    const r = await call("deploy_effect", { effect_id: "storm", source: STORM, players: all });
    assert.equal(r.isError, false, r.text);
    const ops = m1!.ops.slice(n0);
    // Cue on deck B, parked; switch: set_effect then the cut, both at the instant; then
    // (no state) the copy on deck A, the cut back to it and deck B cleared.
    assert.deepEqual(
      ops.map((o) => [o.inner, o.deck, o.activate, o.hold, o.innerApplyAtMs !== undefined]),
      [
        ["submit_effect", 1, false, false, false],
        ["set_effect", 1, undefined, false, true],
        ["set_crossfade", undefined, undefined, false, true],
        ["submit_effect", 0, true, false, false],
        ["set_crossfade", undefined, undefined, false, false],
        ["set_effect", 1, undefined, false, false],
        ["set_effect", 1, undefined, false, false],
      ],
      JSON.stringify(ops),
    );
    const due = [lastDue(by("F"), "set_crossfade")!];
    for (const p of m1!.members) due.push(p.scheduled.filter((s) => s.type === "set_crossfade").at(-1)!.dueHubMs);
    for (const d of due) assert.ok(Math.abs(d - due[0]!) <= SAME_INSTANT_MS, `one instant: ${due.join(", ")}`);
    const res = byName(r.json);
    for (const n of all) assert.equal(res[n].ok, true, n);
    assert.match(JSON.stringify(r.json.start.meshes), /predates \\"mesh_cue\\"/);
    const gw = gatewayOf(m1!);
    for (const p of m1!.members) if (p !== gw) assert.deepEqual(talkedTo(p), [], `${p.name}: only through the gateway`);
    // No dark frame or flicker on any mesh lamp: calm until storm, storm after.
    for (const p of m1!.members) {
      const seen = p.shown.map((s) => s.ids.join("+"));
      const i = seen.lastIndexOf("calm");
      assert.ok(seen.slice(i + 1).every((x) => x === "storm"), `${p.name}: ${seen.slice(i).join(", ")}`);
      assert.deepEqual(p.visible().map((d) => p.deck(d === "A" ? 0 : 1)!.id), ["storm"]);
    }
  });

  test("crossfade_to cues deck B across the mesh and fades on the shared clock", async () => {
    const [m1] = await open("ABCF", ["ABC"], (l) => (l === "F" ? SCHED : MESH_CUE));
    const all = ["Lamp A", "Lamp B", "Lamp C", "Lamp F"];
    assert.equal((await call("deploy_effect", { effect_id: "calm", source: CALM, players: all })).isError, false);
    const n0 = m1!.ops.length;
    const r = await call("crossfade_to", { effect_id: "storm", source: STORM, seconds: 0.4, players: all });
    assert.equal(r.isError, false, r.text);
    const ops = m1!.ops.slice(n0);
    assert.deepEqual([ops[0]!.inner, ops[0]!.deck, ops[0]!.activate, ops[0]!.hold], ["submit_effect", 1, true, false], "cued on deck B, running unseen");
    const steps = ops.slice(1);
    assert.ok(steps.length >= 2 && steps.every((o) => o.inner === "set_crossfade" && o.innerApplyAtMs !== undefined), JSON.stringify(steps));
    for (const p of m1!.members) {
      assert.equal(p.crossfade, 1, p.name);
      assert.equal(p.deckB?.id, "storm", p.name);
    }
    assert.equal(by("F").crossfade, 1);
    // The fade's end lands on one instant everywhere.
    const ends = [...m1!.members, by("F")].map((p) => p.scheduled.filter((s) => s.type === "set_crossfade").at(-1)!.dueHubMs);
    for (const e of ends) assert.ok(Math.abs(e - ends[0]!) <= SAME_INSTANT_MS, ends.join(", "));
    const res = byName(r.json);
    for (const n of all) assert.equal(res[n].ok, true, `${n}: ${JSON.stringify(res[n])}`);
    assert.equal(res["Lamp B"].result.deck, "B");
    // mesh_send's deck: select the deck-A effect again on every member.
    const back = await call("mesh_send", { message: { type: "set_effect", effectId: "calm" }, deck: "A" });
    assert.equal(back.isError, false, back.text);
    assert.equal(m1!.ops.at(-1)!.deck, 0);
    const gw = gatewayOf(m1!);
    for (const p of m1!.members) if (p !== gw) assert.deepEqual(talkedTo(p), [], `${p.name}: only through the gateway`);
  });
  /** The glide each lamp took in its timeline (the last one), or undefined. */
  const glideOf = (p: FakePlayer) => p.xfTimeline.filter((e) => e.durationMs > 0).at(-1);

  test("crossfade_to over a mesh is one glide every lamp advances on the same frames (D-685)", async () => {
    const [m1] = await open("ABCF", ["ABC"], (l) => (l === "F" ? [...SCHED, ...GLIDE] : MESH_GLIDE));
    const all = ["Lamp A", "Lamp B", "Lamp C", "Lamp F"];
    assert.equal((await call("deploy_effect", { effect_id: "calm", source: CALM, players: all })).isError, false);
    const n0 = m1!.ops.length;
    const r = await call("crossfade_to", { effect_id: "storm", source: STORM, seconds: 1.2, players: all });
    assert.equal(r.isError, false, r.text);
    // On the mesh: the cue, ONE glide scheduled for the start, the end position for the end.
    const xf = m1!.ops.slice(n0).filter((o) => o.inner === "set_crossfade");
    assert.deepEqual(
      xf.map((o) => [o.durationMs, o.innerApplyAtMs !== undefined]),
      [
        [1200, true],
        [0, true],
      ],
      JSON.stringify(xf),
    );
    const lamps = [...m1!.members, by("F")];
    const starts = lamps.map((p) => glideOf(p)!.at);
    for (const t of starts) assert.ok(Math.abs(t - starts[0]!) <= SAME_INSTANT_MS, `one start: ${starts.join(", ")}`);
    // Frame-smooth and in step: every 10 ms (a frame or so) every lamp shows the same mix,
    // on the ease curve, never going back. Each lamp is read at the same point of its own
    // glide: the starts themselves may differ by the time base's whole-ms rounding
    // (SAME_INSTANT_MS, checked above), and read at one hub instant a lamp that starts
    // 1 ms early is a sliver ahead (0.000002 at t=0: 1 in 80 runs under load).
    const t0 = starts[0]!;
    let last = -1;
    for (let t = t0 - 100; t <= t0 + 1300; t += 10) {
      const xs = lamps.map((p, i) => p.crossfadeAt(t - t0 + starts[i]!));
      for (const x of xs) {
        assert.ok(Math.abs(x - xs[0]!) < 1e-9, `t=${t - t0}: ${xs.join(", ")} ${JSON.stringify(lamps.map((p) => p.xfTimeline.map((e) => ({ ...e, at: Math.round(e.at - t0) }))))}`);
      }
      const u = Math.min(1, Math.max(0, (t - t0) / 1200));
      assert.ok(Math.abs(xs[0]! - u * u * (3 - 2 * u)) < 1e-9, `t=${t - t0}: ${xs[0]} off the curve`);
      assert.ok(xs[0]! >= last, `monotonic at ${t - t0}`);
      last = xs[0]!;
    }
    assert.equal(last, 1);
    const res = byName(r.json);
    for (const n of all) {
      assert.equal(res[n].ok, true, `${n}: ${JSON.stringify(res[n])}`);
      assert.equal(res[n].result.crossfade.glide, true, n);
    }
  });

  test("a member on another firmware build: the mesh fade falls back to timed steps", async () => {
    const [m1] = await open("ABCF", ["ABC"], (l) => (l === "F" ? [...SCHED, ...GLIDE] : MESH_GLIDE));
    for (const l of "ABC") by(l).fwVersion = l === "C" ? "1.5.0" : "1.6.0";
    // Whichever lamp is the gateway, one member reports another build than it.
    by("B").fwVersion = "1.5.1";
    const all = ["Lamp A", "Lamp B", "Lamp C", "Lamp F"];
    assert.equal((await call("deploy_effect", { effect_id: "calm", source: CALM, players: all })).isError, false);
    const n0 = m1!.ops.length;
    const r = await call("crossfade_to", { effect_id: "storm", source: STORM, seconds: 0.5, players: all });
    assert.equal(r.isError, false, r.text);
    const xf = m1!.ops.slice(n0).filter((o) => o.inner === "set_crossfade");
    assert.ok(xf.length >= 3 && xf.every((o) => o.durationMs === 0 && o.innerApplyAtMs !== undefined), JSON.stringify(xf));
    for (const p of m1!.members) assert.equal(p.crossfade, 1, p.name);
    const res = byName(r.json);
    assert.equal(res["Lamp B"].result.crossfade.glide, undefined);
    assert.equal(res["Lamp F"].result.crossfade.glide, true, "the standalone lamp glides on its own");
  });

  test("a mesh deploy's start values ride the timed switch (D-687)", async () => {
    const [m1] = await open("ABCF", ["ABC"], (l) => (l === "F" ? [...SCHED, ...GLIDE] : MESH_GLIDE));
    const all = ["Lamp A", "Lamp B", "Lamp C", "Lamp F"];
    assert.equal((await call("deploy_effect", { effect_id: "calm", source: CALM, players: all })).isError, false);
    const n0 = m1!.ops.length;
    const r = await call("deploy_effect", { effect_id: "storm", source: STORM, players: all });
    assert.equal(r.isError, false, r.text);
    const ops = m1!.ops.slice(n0);
    assert.deepEqual(
      ops.map((o) => [o.inner, o.hold, o.effectId]),
      [
        ["submit_effect", true, "storm"],
        ["set_uniforms", false, "storm"],
        ["submit_effect", false, "storm"],
      ],
      JSON.stringify(ops),
    );
    // The values are for the switch's own instant, sent before it.
    assert.equal(ops[1]!.innerApplyAtMs, ops[2]!.applyAtMs);
    for (const p of m1!.members) {
      const v = p.valuesFor.filter((x) => x.effectId === "storm");
      assert.deepEqual(v.map((x) => x.applied), ["after load"], `${p.name}: applied right after the load`);
      assert.deepEqual(p.effect!.current.map((c) => [c.slot, +c.value[0]!.toFixed(3)]), [[0, 0.8]], p.name);
      const seen = p.shown.map((x) => x.ids.join("+"));
      const i = seen.lastIndexOf("calm");
      assert.ok(seen.slice(i + 1).every((x) => x === "storm"), `${p.name}: ${seen.slice(i).join(", ")}`);
    }
    const mesh = (r.json.start.meshes as any[])[0];
    assert.equal(mesh.start_values, "with the switch");
  });

  test("rollback_effect on a mesh re-shares the previous effect with a timed switch (D-686)", async () => {
    const [m1] = await open("ABCF", ["ABC"], (l) => (l === "F" ? [...SCHED, ...GLIDE] : MESH_GLIDE));
    const all = ["Lamp A", "Lamp B", "Lamp C", "Lamp F"];
    assert.equal((await call("deploy_effect", { effect_id: "calm", source: CALM, players: all })).isError, false);
    assert.equal((await call("deploy_effect", { effect_id: "storm", source: STORM, players: all })).isError, false);
    const n0 = m1!.ops.length;
    const r = await call("rollback_effect", { players: all });
    assert.equal(r.isError, false, r.text);
    const ops = m1!.ops.slice(n0);
    // As a deploy: the cue, its values for the instant, the timed switch.
    assert.deepEqual(
      ops.map((o) => [o.inner, o.hold, o.effectId, o.applyAtMs !== undefined || o.innerApplyAtMs !== undefined]),
      [
        ["submit_effect", true, "calm", false],
        ["set_uniforms", false, "calm", true],
        ["submit_effect", false, "calm", true],
      ],
      JSON.stringify(ops),
    );
    assert.equal(ops[1]!.innerApplyAtMs, ops[2]!.applyAtMs);
    for (const p of [...m1!.members, by("F")]) assert.deepEqual(p.visible().map((d) => p.deck(d === "A" ? 0 : 1)!.id), ["calm"], p.name);
    for (const p of m1!.members) assert.deepEqual(p.effect!.current.map((c) => [c.slot, +c.value[0]!.toFixed(3)]), [[0, 0.3]], p.name);
    const res = byName(r.json);
    for (const n of all) assert.equal(res[n].ok, true, `${n}: ${JSON.stringify(res[n])}`);
    assert.equal(res["Lamp B"].result.restored, "calm");
    assert.match(res["Lamp B"].result.how, /shared again through the gateway .*one scheduled frame/);
    const gw = gatewayOf(m1!);
    for (const p of m1!.members) if (p !== gw) assert.deepEqual(talkedTo(p), [], `${p.name}: only through the gateway`);
    // And back again.
    const again = await call("rollback_effect", { players: all });
    assert.equal(again.isError, false, again.text);
    for (const p of m1!.members) assert.deepEqual(p.visible().map((d) => p.deck(d === "A" ? 0 : 1)!.id), ["storm"], p.name);
  });

  test("rollback_effect after a mesh crossfade fades back as one glide", async () => {
    const [m1] = await open("ABCF", ["ABC"], (l) => (l === "F" ? [...SCHED, ...GLIDE] : MESH_GLIDE));
    const all = ["Lamp A", "Lamp B", "Lamp C", "Lamp F"];
    assert.equal((await call("deploy_effect", { effect_id: "calm", source: CALM, players: all })).isError, false);
    assert.equal((await call("crossfade_to", { effect_id: "storm", source: STORM, seconds: 0.3, players: all })).isError, false);
    const n0 = m1!.ops.length;
    const r = await call("rollback_effect", { seconds: 0.6, players: all });
    assert.equal(r.isError, false, r.text);
    const ops = m1!.ops.slice(n0);
    assert.deepEqual(
      ops.map((o) => [o.inner, o.effectId, o.durationMs, o.innerApplyAtMs !== undefined]),
      [
        ["set_effect", "calm", 0, true],
        ["set_crossfade", undefined, 600, true],
        ["set_crossfade", undefined, 0, true],
      ],
      JSON.stringify(ops),
    );
    assert.equal(ops[0]!.innerApplyAtMs, ops[1]!.innerApplyAtMs, "the deck and the glide on one instant");
    for (const p of m1!.members) {
      assert.equal(p.crossfadeAt(performance.now() + 1000), 0, p.name);
      assert.deepEqual(p.visible().map((d) => p.deck(d === "A" ? 0 : 1)!.id), ["calm"], p.name);
    }
    const res = byName(r.json);
    for (const n of all) assert.equal(res[n].ok, true, `${n}: ${JSON.stringify(res[n])}`);
    assert.match(res["Lamp B"].result.how, /faded back over 0.6 s \(one glide/);
  });
});
