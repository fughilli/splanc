/**
 * The group link planner (src/fx/groupLink.ts; docs/design/led-groups.md §5): the core's
 * import table, planLinks' per-target modules and aggregated warnings (D-702), the mesh
 * module sends (batched by module hash, <= 8 nodes, stale members reported), the
 * skip-resend cache, the D-705 message, and the relink after a groups change. The module
 * generator is a fake here (the real one is the compiler's wasm, pinned by
 * fx_compiler/tests/groups.rs and agent/tests/groups.test.ts).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canLink,
  coreImports,
  emptyModule,
  groupWarnings,
  linkStateName,
  linkUnsupportedMessage,
  maxModuleBytesFor,
  missingGroupWarnings,
  ModuleSendCache,
  planLinks,
  relinkAfterGroupsChange,
  sendModuleDirect,
  sendModulesViaMesh,
  usesGroups,
  type DeviceClient,
  type DeviceGroupsInfo,
  type LinkTarget,
  type ModuleGenerator,
} from "../src/fx/groupLink";
import { fnv1a32, groupsHash } from "../src/net/ledGroupsWire";
import { MESH_MEMBER_STALE_MODULE } from "../src/net/meshEffect";
import { resolveGroups, type LedGroupsDoc } from "../src/geom/ledGroups";
import type { MeshResultInfo } from "../src/net/mesh";

/** A format-6 core header whose IMPORTS table names `syms` (class/ret as the compiler). */
function core(syms: string[]): Uint8Array {
  const enc = new TextEncoder();
  const entries: number[] = [syms.length];
  for (const sym of syms) {
    const fn = sym.slice(0, sym.indexOf(":"));
    const cls = fn === "group_count" ? 1 : 0;
    const ret = fn === "in_group" ? 0 : fn === "group_index" || fn === "group_count" ? 1 : 2;
    const def = fn === "group_index" ? -1 : 0;
    const b = enc.encode(sym);
    entries.push(cls, ret, def & 0xff, (def >> 8) & 0xff, (def >> 16) & 0xff, (def >>> 24) & 0xff, b.length, ...b);
  }
  const ext = [0x01, entries.length & 0xff, entries.length >> 8, ...entries];
  const out = new Uint8Array(24 + ext.length + 8);
  out.set([0x46, 0x58, 0x42, 0x31, 6]);
  out[22] = ext.length & 0xff;
  out[23] = ext.length >> 8;
  out.set(ext, 24);
  return out;
}

/** The import hash the device computes: FNV-1a of the TLV value. */
function importHashOf(syms: string[]): number {
  const fxb = core(syms);
  const len = fxb[25]! | (fxb[26]! << 8);
  return fnv1a32(fxb.subarray(27, 27 + len)) || 1;
}

/** A fake generator: an fxm whose bytes name the resolved (path,leds) so identical
 * groups give identical modules; missing = queried paths the groups lack. */
const fakeGen: ModuleGenerator = async (coreFxb, groups, ledCount, gh) => {
  const { importHash, imports } = coreImports(coreFxb);
  const res = groups ? resolveGroups({ mapId: groups.map_id, groups: groups.groups }, ledCount) : null;
  const missing = [...new Set(imports.map((i) => i.group).filter((p) => !res?.byPath.has(p)))];
  const ok = imports.filter((i) => res?.byPath.has(i.group));
  const fxm = ok.length
    ? new TextEncoder().encode(`FXM1|${importHash}|${gh}|${ok.map((i) => `${i.sym}=${[...res!.byPath.get(i.group)!.members].join(",")}`).join(";")}`)
    : new Uint8Array(0);
  return {
    ok: true,
    fxm,
    report: {
      module_hash: fxm.length ? fnv1a32(fxm) : 0,
      import_hash: importHash,
      slots: imports.map((i) => ({
        slot: i.slot,
        sym: i.sym,
        state: res?.byPath.has(i.group) ? "ok" : "missing",
        encoding: res?.byPath.has(i.group) ? "tree" : "const",
        bytes: 10,
        lane_bits: 1,
      })),
      missing,
      warnings: [],
    },
  };
};

const radiolarian: LedGroupsDoc = {
  mapId: "m",
  groups: [
    { path: "core.face1", ranges: [0, 30] },
    { path: "core.face2", ranges: [30, 30] },
    { path: "tips.tip1", ranges: [60, 10] },
    { path: "tips.tip2", ranges: [70, 10] },
  ],
};
const info = (doc: LedGroupsDoc | null, leds = 80): DeviceGroupsInfo => ({
  mapId: doc?.mapId ?? "m",
  ledCount: leds,
  groupsHash: doc ? groupsHash(doc) : 0,
  groups: doc,
});
const target = (name: string, groups: DeviceGroupsInfo | null, node?: number): LinkTarget => ({
  id: name,
  name,
  groups,
  maxModuleBytes: 4096,
  ...(node !== undefined ? { node } : {}),
});

test("coreImports reads the IMPORTS table and its hash; plain cores have none", () => {
  const syms = ["in_group:tips", "group_index:tips", "group_count:tips", "group_t:tips.tip1"];
  const c = coreImports(core(syms));
  assert.deepEqual(
    c.imports.map((i) => [i.slot, i.fn, i.group, i.class, i.ret, i.default]),
    [
      [0, "in_group", "tips", 0, 0, 0],
      [1, "group_index", "tips", 0, 1, -1],
      [2, "group_count", "tips", 1, 1, 0],
      [3, "group_t", "tips.tip1", 0, 2, 0],
    ],
  );
  assert.equal(c.importHash, importHashOf(syms));
  assert.ok(usesGroups(core(syms)));
  const plain = core([]);
  plain[4] = 5;
  assert.deepEqual(coreImports(plain), { importHash: 0, imports: [] });
  assert.equal(usesGroups(plain), false);
});

test("planLinks: one module per fixture, missing groups aggregated per group naming the fixtures (D-702)", async () => {
  const fxb = core(["in_group:tips", "group_t:core.face1", "in_group:glow"]);
  const partial: LedGroupsDoc = { mapId: "m", groups: [{ path: "tips.tip1", ranges: [0, 5] }] };
  const plan = await planLinks(
    fxb,
    [target("lamp-1", info(radiolarian)), target("lamp-2", info(partial)), target("lamp-3", info(null))],
    fakeGen,
  );
  assert.equal(plan.importHash, coreImports(fxb).importHash);
  assert.deepEqual(plan.perTarget.map((t) => t.missing), [["glow"], ["core.face1", "glow"], ["tips", "core.face1", "glow"]]);
  assert.ok(plan.perTarget[0]!.module!.fxm.length > 0);
  assert.equal(plan.perTarget[2]!.module!.fxm.length, 0, "no query resolves: nothing to send");
  assert.deepEqual(groupWarnings(plan), [
    "group 'glow' is missing on lamp-1, lamp-2, lamp-3: in_group() is false, group_index() -1, group_count() 0 and group_t() 0 there",
    "group 'core.face1' is missing on lamp-2, lamp-3: in_group() is false, group_index() -1, group_count() 0 and group_t() 0 there",
    "group 'tips' is missing on lamp-3: in_group() is false, group_index() -1, group_count() 0 and group_t() 0 there",
  ]);
});

test("planLinks: unknown groups are said once; a core without queries plans nothing", async () => {
  const plan = await planLinks(core(["in_group:tips"]), [target("lamp-9", null, 7)], fakeGen);
  assert.equal(plan.perTarget[0]!.module, null);
  assert.deepEqual(plan.warnings, [
    "groups of lamp-9 are unknown to this host: connect to it once (or open its map in the app) so group effects use them",
  ]);
  const plain = core([]);
  plain[4] = 4;
  let called = 0;
  const none = await planLinks(plain, [target("a", info(radiolarian))], async (...a) => (called++, fakeGen(...a)));
  assert.equal(none.importHash, 0);
  assert.equal(called, 0, "no generator call for a core without group queries");
  assert.deepEqual(none.warnings, []);
});

test("planLinks: a dropped slot and a generator note are reported per fixture", async () => {
  const gen: ModuleGenerator = async (c, g, n, h, max) => {
    const r = await fakeGen(c, g, n, h, max);
    r.report.slots![0]!.state = "dropped";
    r.report.warnings = ["group 'tips' is too fragmented for in_group() on this fixture (module 5000 B > 4096 B)"];
    return r;
  };
  const plan = await planLinks(core(["in_group:tips"]), [target("lamp-1", info(radiolarian))], gen);
  assert.deepEqual(plan.perTarget[0]!.dropped, ["tips"]);
  assert.ok(plan.warnings.some((w) => w.startsWith("lamp-1: group 'tips' is too fragmented")));
});

test("missingGroupWarnings aggregates across fixtures in first-seen order", () => {
  assert.deepEqual(
    missingGroupWarnings([
      { name: "a", missing: ["x"] },
      { name: "b", missing: ["y", "x"] },
    ]).map((w) => w.split(":")[0]),
    ["group 'x' is missing on a, b", "group 'y' is missing on b"],
  );
});

test("D-705 refusal text, fx_link and module caps", () => {
  assert.equal(
    linkUnsupportedMessage("lamp-2"),
    "lamp-2: update firmware to use groups (this firmware can't run effects that use LED groups)",
  );
  assert.equal(canLink(["effects", "fx_link"]), true);
  assert.equal(canLink(["effects", "led_groups"]), false);
  assert.equal(maxModuleBytesFor(["fx_wide"]), 16384);
  assert.equal(maxModuleBytesFor([]), 4096);
  assert.equal(linkStateName("FX_LINK_STALE"), "stale");
  assert.equal(linkStateName(2), "no_module");
  assert.equal(linkStateName(undefined), "none");
});

test("emptyModule is a valid FXM1 with every slot empty", () => {
  const m = emptyModule(0x11223344, 3, 0xaabbccdd);
  assert.equal(m.length, 24 + 12);
  assert.deepEqual([...m.subarray(0, 8)], [0x46, 0x58, 0x4d, 0x31, 1, 0, 3, 0]);
  const dv = new DataView(m.buffer);
  assert.equal(dv.getUint32(8, true), 0x11223344);
  assert.equal(dv.getUint32(12, true), 0xaabbccdd);
  for (let i = 0; i < 3; i++) assert.equal(dv.getUint16(24 + 4 * i, true), 0xffff);
  assert.equal(dv.getUint16(16, true) + dv.getUint16(18, true) + dv.getUint16(20, true), 0, "no consts, code or data");
});

/** A fake device / gateway connection recording what it was sent. */
function fakeClient(opts: { features?: string[]; mesh?: (fxm: Uint8Array, nodes: number[]) => MeshResultInfo } = {}) {
  const sent: { kind: "direct" | "mesh"; fxm: Uint8Array; nodes?: number[] }[] = [];
  const decks: { effectId: string; deck: number; importHash: number; moduleHash: number; link: string; fxb: Uint8Array }[] = [];
  const c = {
    welcome: { features: opts.features ?? ["fx_link", "fx_debug", "led_groups"] },
    async submitModule(fxm: Uint8Array) {
      sent.push({ kind: "direct", fxm });
      for (const d of decks) if (d.importHash !== 0) d.link = "FX_LINK_OK";
      return { type: "result_ready", mapId: "fxm" };
    },
    async meshShareModule(fxm: Uint8Array, o: { nodes: number[] }) {
      sent.push({ kind: "mesh", fxm, nodes: o.nodes });
      return opts.mesh ? opts.mesh(fxm, o.nodes) : { members: o.nodes.map((node) => ({ node, status: "MESH_MEMBER_OK" })) };
    },
    async pullStoredMap() {
      return { map: { mapId: "m", ledCount: 80 }, topology: null, groupsHash: 0 };
    },
    async listEffects() {
      return {
        type: "effect_list",
        effects: decks.map((d) => ({ effectId: d.effectId, fxbBytes: d.fxb.length, active: true, deck: d.deck, importHash: d.importHash, moduleHash: d.moduleHash, link: d.link })),
      };
    },
    async getFxSnapshot(m: { section: number; deck?: number; offset: number; maxLen?: number }) {
      const d = decks.find((x) => x.deck === (m.deck ?? 0))!;
      const data = d.fxb.subarray(m.offset, m.offset + (m.maxLen ?? 1024));
      return {
        type: "fx_debug",
        chunk: { section: m.section, deck: d.deck, totalLen: d.fxb.length, offset: m.offset, data: Buffer.from(data).toString("base64"), frame: 0, paused: false },
      };
    },
  };
  return { client: c as unknown as DeviceClient, sent, decks };
}

test("sendModuleDirect sends a non-empty module and nothing for an empty one", async () => {
  const { client, sent } = fakeClient();
  const plan = await planLinks(core(["in_group:tips"]), [target("a", info(radiolarian)), target("b", info(null))], fakeGen);
  for (const l of plan.perTarget) await sendModuleDirect(client, l);
  assert.equal(sent.length, 1);
});

test("sendModulesViaMesh: the gateway direct, members batched by module hash (<= 8 nodes), stale members reported", async () => {
  const other: LedGroupsDoc = { mapId: "m", groups: [{ path: "tips.tip1", ranges: [0, 3] }] };
  const targets = [
    target("gateway", info(radiolarian)),
    ...Array.from({ length: 10 }, (_, i) => target(`same-${i}`, info(radiolarian), 100 + i)),
    target("odd", info(other), 200),
    target("bare", info(null), 201),
  ];
  const plan = await planLinks(core(["in_group:tips", "group_t:tips"]), targets, fakeGen);
  const { client, sent } = fakeClient({
    mesh: (_fxm, nodes) => ({
      members: nodes.map((node) => (node === 200 ? { node, status: "MESH_MEMBER_FAILED", code: MESH_MEMBER_STALE_MODULE } : { node, status: "MESH_MEMBER_OK" })),
    }),
  });
  const rep = await sendModulesViaMesh(client, plan);
  assert.deepEqual(
    sent.map((s) => (s.kind === "direct" ? "direct" : s.nodes!.join(","))),
    ["direct", "100,101,102,103,104,105,106,107", "108,109", "200"],
    "identical modules go together, at most 8 nodes a send; an empty module is not sent",
  );
  assert.equal(rep.sends, 4);
  assert.deepEqual(rep.stale, ["odd"]);
  assert.deepEqual(rep.warnings, ["odd's groups changed since this host last saw them: reconnect to refresh"]);
});

test("ModuleSendCache skips a module the target already holds, until its groups change", async () => {
  const cache = new ModuleSendCache();
  const fxb = core(["in_group:tips"]);
  const l = (await planLinks(fxb, [target("a", info(radiolarian))], fakeGen)).perTarget[0]!;
  assert.equal(cache.needsSend(l), true);
  cache.noteSent(l);
  assert.equal(cache.needsSend(l), false, "same core, same groups: not re-sent");
  const moved: LedGroupsDoc = { mapId: "m", groups: [{ path: "tips.tip1", ranges: [0, 9] }] };
  const l2 = (await planLinks(fxb, [target("a", info(moved))], fakeGen)).perTarget[0]!;
  assert.equal(cache.needsSend(l2), true, "new groups hash: sent again");
  cache.forget("a");
  assert.equal(cache.needsSend(l), true);
  const empty = (await planLinks(fxb, [target("a", info(null))], fakeGen)).perTarget[0]!;
  assert.equal(cache.needsSend(empty), false, "an empty module is never sent");
});

test("relinkAfterGroupsChange regenerates each loaded group core's module (all-empty when nothing resolves)", async () => {
  const syms = ["in_group:tips"];
  const fxb = core(syms);
  const { client, sent, decks } = fakeClient();
  decks.push({ effectId: "tips", deck: 0, importHash: coreImports(fxb).importHash, moduleHash: 1, link: "FX_LINK_STALE", fxb });
  const plainFxb = core([]);
  plainFxb[4] = 5;
  decks.push({ effectId: "plain", deck: 1, importHash: 0, moduleHash: 0, link: "FX_LINK_NONE", fxb: plainFxb });
  const rep = await relinkAfterGroupsChange(client, radiolarian, fakeGen, 80);
  assert.equal(sent.length, 1, "one module, for the group core only");
  assert.ok(new TextDecoder().decode(sent[0]!.fxm).startsWith("FXM1|"));
  assert.deepEqual(rep.decks, [{ deck: 0, effectId: "tips", link: "ok" }]);
  // Groups that no longer have "tips": an all-empty module unbinds the stale lanes.
  sent.length = 0;
  await relinkAfterGroupsChange(client, { mapId: "m", groups: [{ path: "other", ranges: [0, 2] }] }, fakeGen, 80);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.fxm.length, 24 + 4, "the all-empty module of a 1-slot core");
});

test("relinkAfterGroupsChange: old firmware is skipped, no fx_debug asks for a redeploy", async () => {
  const old = fakeClient({ features: ["led_groups"] });
  assert.match((await relinkAfterGroupsChange(old.client, radiolarian, fakeGen, 80)).skipped ?? "", /no fx_link/);
  const nodbg = fakeClient({ features: ["fx_link", "led_groups"] });
  const fxb = core(["in_group:tips"]);
  nodbg.decks.push({ effectId: "tips", deck: 0, importHash: coreImports(fxb).importHash, moduleHash: 1, link: "FX_LINK_STALE", fxb });
  const r = await relinkAfterGroupsChange(nodbg.client, radiolarian, fakeGen, 80);
  assert.match(r.skipped ?? "", /redeploy/);
  assert.deepEqual(r.decks, [{ deck: 0, effectId: "tips", link: "stale" }]);
  assert.equal(nodbg.sent.length, 0);
});
