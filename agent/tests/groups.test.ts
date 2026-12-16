/**
 * LED groups on the host (docs/design/led-groups.md §5, §6; PR-4): get/set/suggest_groups,
 * the fixture summary's group tree, plot_fixture color_by "group", export_map's groups
 * column, and deploy: the group module goes out BEFORE the effect, missing groups come
 * back as group_warnings naming the fixtures, old firmware is refused (D-705), and a
 * stale module (the device's groups changed) is regenerated once (D-707).
 *
 * The fake player speaks the PR-1 groups protocol (submit_groups, groups_hash on
 * get_stored_map) and the fx_link side of PR-3 (submit_module checked against the stored
 * groups, link fields in list_effects) as described in the spec; the device's own
 * linker is not under test here (PR-3).
 */

import assert from "node:assert/strict";
import { before, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { coreImports } from "../../web/src/fx/groupLink";
import type { LedGroupsDoc } from "../../web/src/geom/ledGroups";
import { fnv1a32, groupsHash } from "../../web/src/net/ledGroupsWire";
import { encodeMappingBundle } from "../../web/src/net/proto";
import { loadFxHost } from "../src/fxhost";
import { createServer } from "../src/server";
import { DeviceSession, summarize } from "../src/session";
import { nodeSocketFactory } from "../src/socket";
import { FakePlayer, TEST_CERT_SHA256, yFixture, type Msg } from "./fakePlayer";

const WASM_ROOT = process.env["AGENT_WASM_ROOT"] ?? "wasm";

before(async () => {
  await loadFxHost(WASM_ROOT);
});

/** The Y fixture's arms (LED i is on arm i % 3) as groups. */
const ARMS: LedGroupsDoc = {
  mapId: "m-fake",
  groups: [0, 1, 2].map((a) => ({
    path: `arms.arm${a + 1}`,
    ranges: Array.from({ length: 10 }, (_, k) => [3 * k + a, 1]).flat(),
  })),
};

const TIPS_FX = `uniform float speed : 0.0 .. 2.0 = 0.5;
state float run;
void update() { run = fract(run + dt * speed); }
vec3 shade(Led led) {
  if (in_group("arms")) {
    float k = float(group_index("arms")) / float(max(group_count("arms"), 1));
    return hsv2rgb(k, 1.0, 1.0) * group_child_t("arms");
  }
  if (in_group("glow")) { return vec3(1.0); }
  return vec3(0.0);
}
`;

/** Teach the fake the groups protocol: stored groups, modules checked against them, and
 * link state in list_effects. */
function groupsFirmware(p: FakePlayer) {
  const modules: { fxm: Uint8Array; importHash: number; groupsHash: number }[] = [];
  const order: string[] = [];
  const curHash = () => (p.bundle?.groups && p.bundle.groups.groups.length ? groupsHash(p.bundle.groups) : 0);
  p.handlers.set("submit_groups", (m: Msg) => {
    order.push("submit_groups");
    if (m["clear"]) delete p.bundle!.groups;
    else {
      const g = m["groups"] as { mapId: string; groups: { path: string; ranges: number[]; color?: number }[] };
      p.bundle!.groups = {
        mapId: g.mapId,
        groups: g.groups.map((x) => ({ path: x.path, ranges: [...x.ranges], ...(x.color ? { color: x.color } : {}) })),
      };
    }
    return { type: "result_ready", mapId: "groups" };
  });
  p.handlers.set("submit_module", (m: Msg) => {
    order.push("submit_module");
    const raw = m["fxm"] as string | Uint8Array;
    const fxm = typeof raw === "string" ? new Uint8Array(Buffer.from(raw, "base64")) : new Uint8Array(raw);
    const dv = new DataView(fxm.buffer, fxm.byteOffset);
    const importHash = dv.getUint32(8, true);
    const gh = dv.getUint32(12, true);
    if (gh !== curHash()) return { type: "error", code: "stale_module", message: "module built for other groups" };
    for (let i = modules.length - 1; i >= 0; i--) if (modules[i]!.importHash === importHash) modules.splice(i, 1);
    modules.push({ fxm, importHash, groupsHash: gh });
    return { type: "result_ready", mapId: `fxm:${fnv1a32(fxm).toString(16).padStart(8, "0")}` };
  });
  p.handlers.set("list_effects", () => ({
    type: "effect_list",
    effects: ([0, 1] as const)
      .map((d) => ({ d, e: d === 0 ? p.effect : p.deckB }))
      .filter((x) => x.e)
      .map(({ d, e }) => {
        const ih = e!.fxb ? coreImports(e!.fxb).importHash : 0;
        const mod = modules.find((x) => x.importHash === ih);
        const link = ih === 0 ? 0 : !mod ? 2 : mod.groupsHash !== curHash() ? 4 : 1;
        return { effectId: e!.id, fxbBytes: e!.fxb?.length ?? 0, active: true, deck: d, importHash: ih, moduleHash: mod ? fnv1a32(mod.fxm) : 0, link };
      }),
  }));
  return { modules, order };
}

async function rig(features = ["effects", "perf", "stored_map", "led_groups", "fx_link", "list_effects"], groups: LedGroupsDoc | null = ARMS) {
  const p = new FakePlayer();
  p.features = features;
  p.bundle = yFixture();
  if (groups) p.bundle.groups = { mapId: groups.mapId, groups: groups.groups.map((g) => ({ ...g, ranges: [...g.ranges] })) };
  const fw = groupsFirmware(p);
  // The stored-map reply carries the groups hash (led_groups firmware).
  p.handlers.set("get_stored_map", (m: Msg) => {
    const all = encodeMappingBundle(p.bundle!);
    const off = m["offset"] as number;
    const len = (m["maxLen"] as number) || 1024;
    const g = p.bundle!.groups;
    return {
      type: "stored_map_chunk",
      totalLen: all.length,
      offset: off,
      data: all.subarray(off, off + len),
      hasTopology: true,
      ...(g && g.groups.length ? { hasGroups: true, groupsHash: groupsHash(g) } : {}),
    };
  });
  await p.start();
  p.serveManifest();
  const s = new DeviceSession({ url: `wss://${p.host}/ws`, socketFactory: nodeSocketFactory({ pinSha256: TEST_CERT_SHA256 }) });
  await s.connect();
  const server = createServer(s);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: { type: string; text?: string; data?: string }[];
    };
    const text = r.content.find((c) => c.type === "text")?.text ?? "";
    return {
      error: !!r.isError,
      text,
      images: r.content.filter((c) => c.type === "image").length,
      json: () => JSON.parse(text) as Record<string, any>,
    };
  };
  const close = async () => {
    await client.close();
    s.close();
    await p.stop();
  };
  return { p, s, call, close, ...fw };
}


test("get_groups and the fixture summary show the group tree", async () => {
  const { s, call, close } = await rig();
  try {
    const g = (await call("get_groups")).json();
    assert.equal(g["led_count"], 30);
    assert.equal(g["groups_hash"], groupsHash(ARMS).toString(16).padStart(8, "0"));
    assert.deepEqual(
      g["groups"].map((x: { path: string; leds: number }) => [x.path, x.leds]),
      [
        ["arms.arm1", 10],
        ["arms.arm2", 10],
        ["arms.arm3", 10],
      ],
    );
    assert.match(g["tree_text"], /arms \(30 LEDs\)/);
    const sum = summarize(await s.mappingBundle()) as { groups: { count: number; tree: { path: string; children: string[] }[] } };
    assert.equal(sum.groups.count, 3);
    assert.deepEqual(sum.groups.tree, [{ path: "arms", leds: 30, children: ["arm1", "arm2", "arm3"] }]);
    const none = yFixture();
    assert.equal((summarize(none) as { groups: unknown }).groups, null);
  } finally {
    await close();
  }
});

test("set_groups: replace, merge, delete (with descendants); the device stores them", async () => {
  const { p, call, close } = await rig();
  try {
    const merged = await call("set_groups", { mode: "merge", groups: [{ path: "glow", ranges: [[0, 3]], color: "#ff8800" }] });
    assert.equal(merged.error, false, merged.text);
    assert.deepEqual(
      p.bundle!.groups!.groups.map((g) => g.path),
      ["arms.arm1", "arms.arm2", "arms.arm3", "glow"],
    );
    assert.equal(p.bundle!.groups!.groups[3]!.color, 0xff8800);
    const del = await call("set_groups", { mode: "delete", groups: [{ path: "arms" }] });
    assert.equal(del.error, false, del.text);
    assert.deepEqual(
      p.bundle!.groups!.groups.map((g) => g.path),
      ["glow"],
    );
    const rep = await call("set_groups", { groups: [{ path: "tips.t2", leds: [5, 6, 7] }, { path: "tips.t10", ranges: [[20, 2]] }] });
    assert.equal(rep.error, false, rep.text);
    assert.deepEqual(
      p.bundle!.groups!.groups.map((g) => [g.path, g.ranges]),
      [
        ["tips.t2", [5, 3]],
        ["tips.t10", [20, 2]],
      ],
    );
    const bad = await call("set_groups", { groups: [{ path: "Bad Name!", ranges: [[0, 1]] }] });
    assert.equal(bad.error, true, "an invalid path is refused");
    const cleared = await call("set_groups", { groups: [] });
    assert.equal(cleared.error, false, cleared.text);
    assert.equal(p.bundle!.groups, undefined, "no groups: the stored groups are cleared");
  } finally {
    await close();
  }
});

test("set_groups needs led_groups firmware", async () => {
  const { call, close } = await rig(["effects", "perf", "stored_map"], null);
  try {
    const r = await call("set_groups", { groups: [{ path: "a", ranges: [[0, 1]] }] });
    assert.equal(r.error, true);
    assert.match(r.text, /update the firmware/);
  } finally {
    await close();
  }
});

test("deploy: the module goes out before the effect; missing groups come back as warnings", async () => {
  const { p, call, close, modules } = await rig();
  try {
    const d = await call("deploy_effect", { effect_id: "arms", source: TIPS_FX });
    assert.equal(d.error, false, d.text);
    const types = p.received.map((m) => m.type).filter((t) => t === "submit_module" || t === "submit_effect");
    assert.equal(types[0], "submit_module", JSON.stringify(types));
    assert.ok(types.includes("submit_effect"), JSON.stringify(types));
    assert.equal(modules.length, 1);
    assert.equal(modules[0]!.importHash, coreImports(p.effect!.fxb!).importHash);
    const r = d.json();
    const text = JSON.stringify(r);
    assert.match(text, /group 'glow' is missing on/);
    // Deploying the same effect again does not resend the module.
    const before = p.received.filter((m) => m.type === "submit_module").length;
    const again = await call("deploy_effect", { effect_id: "arms2", source: TIPS_FX });
    assert.equal(again.error, false, again.text);
    assert.equal(p.received.filter((m) => m.type === "submit_module").length, before, "same core + same groups: not re-sent");
  } finally {
    await close();
  }
});

test("deploy: a module for groups the device has since replaced is regenerated once (D-707)", async () => {
  const { p, call, close, modules } = await rig();
  try {
    assert.equal((await call("get_groups")).error, false);
    // The groups change on the device behind the host's back (another phone).
    p.bundle!.groups = { mapId: "m-fake", groups: [{ path: "arms.arm1", ranges: [0, 5] }] };
    const d = await call("deploy_effect", { effect_id: "arms", source: TIPS_FX });
    assert.equal(d.error, false, d.text);
    assert.equal(modules.length, 1);
    assert.equal(modules[0]!.groupsHash, groupsHash(p.bundle!.groups!));
  } finally {
    await close();
  }
});

test("deploy: firmware without fx_link refuses a group effect (D-705); plain effects still deploy", async () => {
  const { p, call, close } = await rig(["effects", "perf", "stored_map", "led_groups"]);
  try {
    const d = await call("deploy_effect", { effect_id: "arms", source: TIPS_FX });
    assert.equal(d.error, true);
    assert.match(d.text, /update firmware to use groups/);
    assert.equal(p.effect, null, "nothing loaded");
    const plain = await call("deploy_effect", { effect_id: "red", source: "vec3 shade(Led led) { return vec3(1.0, 0.0, 0.0); }\n" });
    assert.equal(plain.error, false, plain.text);
  } finally {
    await close();
  }
});

test("compile_effect reports the group queries and what is missing here", async () => {
  const { call, close } = await rig();
  try {
    const c = (await call("compile_effect", { source: TIPS_FX })).json();
    const g = c["groups"];
    assert.ok(g, JSON.stringify(c));
    assert.deepEqual(g["missing"], ["glow"]);
    assert.ok(g["used"].includes("arms"));
  } finally {
    await close();
  }
});

test("plot_fixture color_by group, export_map's groups column, suggest_groups proposes only", async () => {
  const { p, call, close } = await rig();
  try {
    const plot = await call("plot_fixture", { color_by: "group", group: "arms" });
    assert.equal(plot.error, false, plot.text);
    assert.equal(plot.images, 1);
    assert.match(plot.text, /arms\.arm1: 10 LEDs/);
    const csv = String((await call("export_map", {})).json()["content"]).split("\n");
    const header = csv[0]!.split(",");
    const col = header.indexOf("groups");
    assert.equal(col, header.length - 1);
    assert.deepEqual(
      csv.slice(1, 4).map((l) => l.split(",")[col]),
      ["arms.arm1", "arms.arm2", "arms.arm3"],
    );
    const before = p.received.filter((m) => m.type === "submit_groups").length;
    const sug = await call("suggest_groups", { kinds: ["tips", "segments"] });
    assert.equal(sug.error, false, sug.text);
    assert.equal(sug.images, 1);
    const groups = sug.json()["groups"] as { path: string }[];
    assert.ok(groups.some((g) => g.path.startsWith("seg.")), JSON.stringify(groups));
    assert.equal(p.received.filter((m) => m.type === "submit_groups").length, before, "suggest_groups writes nothing");
  } finally {
    await close();
  }
});
