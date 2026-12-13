/**
 * "Add bridge to mesh" (desk D-629; net/bridgeMeshJoin.ts): the bridge asks to join with the
 * mesh id and admin public key, the gateway hears it and admits it by its key hash, the
 * bridge reports itself a member, and the admin key certifies its delegate key.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bridgeMeshStart,
  findPendingBridge,
  JoinAborted,
  parseBridgeMeshStatus,
  runBridgeJoin,
  type BridgeMeshLink,
  type BridgeMeshStatus,
  type JoinDeps,
  type StageView,
} from "../src/net/bridgeMeshJoin";
import { BRIDGE_FIRMWARE, type MeshAdminOp, type MeshAdminResultInfo, type MeshPendingInfo, type MeshStateInfo } from "../src/net/mesh";
import { decodeDelegation, delegationSignedBytes, fromHex, keyHash, toHex, verifyAdminSignature } from "../src/net/meshKeys";
import { MemoryMeshBackend, MeshStore } from "../src/store/meshStore";

const MESH = 0x5e1f00d1;
const BRIDGE_NODE = 0x6b10;
const KH = "0011223344556677";
const ADMIN = new Uint8Array(65).fill(7);
ADMIN[0] = 4;

/** A simulated bridge + gateway pair: the join shows up as pending `heardAfter` polls later. */
class Sim {
  phase: NonNullable<BridgeMeshStatus["phase"]> = "off";
  meshId = 0;
  delegated = false;
  calls: { action: string; args: Record<string, unknown> }[] = [];
  admits: MeshAdminOp[] = [];
  polls = 0;
  heardAfter = 1;
  deaf = false;
  refuseAdmit = false;
  delegateKey = "04" + "ab".repeat(64);
  status(): BridgeMeshStatus {
    return {
      available: true,
      node: BRIDGE_NODE,
      phase: this.phase,
      mesh_id: this.meshId,
      channel_ok: true,
      neighbours: this.phase === "member" ? 2 : 0,
      delegated: this.delegated,
      text: "",
      key_hash: KH,
      delegate_key: this.delegateKey,
    };
  }
  link: BridgeMeshLink = {
    mesh: async (action, args = {}) => {
      this.calls.push({ action, args });
      if (action === "join") {
        this.meshId = Number(args["mesh_id"]);
        this.phase = "joining";
      }
      if (action === "delegate") this.delegated = true;
      return this.status();
    },
  };
  gateway = {
    getMesh: async (): Promise<MeshStateInfo> => {
      this.polls++;
      const pending: MeshPendingInfo[] =
        !this.deaf && this.phase === "joining" && this.polls > this.heardAfter
          ? [
              { node: 0x52c7, keyHash: fromHex("8899aabbccddeeff") },
              { node: BRIDGE_NODE, keyHash: fromHex(KH), firmware: BRIDGE_FIRMWARE },
            ]
          : [];
      return { on: true, member: true, node: 0x3a41, meshId: MESH, adminKey: true, session: 5, pending };
    },
    meshAdmin: async (op: MeshAdminOp): Promise<MeshAdminResultInfo> => {
      this.admits.push(op);
      if (this.refuseAdmit) return { error: "MESH_ADMIN_NOT_FOUND" };
      if ("admit" in op && op.admit.node === BRIDGE_NODE) this.phase = "member";
      return {};
    },
  };
}

function deps(sim: Sim, extra: Partial<JoinDeps> = {}): JoinDeps & { remembered: [number, string][]; certified: Uint8Array[] } {
  let t = 0;
  const remembered: [number, string][] = [];
  const certified: Uint8Array[] = [];
  return {
    bridge: sim.link,
    gateway: sim.gateway,
    meshId: MESH,
    adminPublic: ADMIN,
    remember: async (node, kh) => void remembered.push([node, kh]),
    certify: async (key) => {
      certified.push(key);
      return new Uint8Array(138).fill(0x45);
    },
    sleep: async (ms) => void (t += ms),
    now: () => t,
    aborted: () => false,
    remembered,
    certified,
    ...extra,
  };
}

test("the status reply is normalised, keys lower-cased", () => {
  const s = parseBridgeMeshStatus({ available: true, phase: "joining", mesh_id: MESH, key_hash: "AABB", text: "Mesh: x", channel: null });
  assert.equal(s.phase, "joining");
  assert.equal(s.key_hash, "aabb");
  assert.equal(s.channel, null);
  assert.deepEqual(parseBridgeMeshStatus(null), { available: false, text: "" });
  assert.equal(parseBridgeMeshStatus({ available: true, phase: "weird" }).phase, undefined);
});

test("where the bridge stands decides the first screen", () => {
  assert.equal(bridgeMeshStart({ available: false, text: "" }, MESH), "no-radio");
  assert.equal(bridgeMeshStart({ available: true, phase: "off", text: "" }, MESH), "ready");
  assert.equal(bridgeMeshStart({ available: true, phase: "joining", mesh_id: MESH, text: "" }, MESH), "ready");
  assert.equal(bridgeMeshStart({ available: true, phase: "member", mesh_id: MESH, text: "" }, MESH), "member-here");
  assert.equal(bridgeMeshStart({ available: true, phase: "member", mesh_id: 9, text: "" }, MESH), "elsewhere");
  assert.equal(bridgeMeshStart({ available: true, phase: "joining", mesh_id: 9, text: "" }, MESH), "elsewhere");
});

test("the pending bridge is matched by its key hash, never another joiner", () => {
  const other: MeshPendingInfo = { node: 1, keyHash: fromHex("8899aabbccddeeff"), firmware: BRIDGE_FIRMWARE };
  const mine: MeshPendingInfo = { node: 2, keyHash: fromHex(KH), firmware: BRIDGE_FIRMWARE };
  assert.equal(findPendingBridge([other, mine], KH), mine);
  assert.equal(findPendingBridge([other], KH), null);
  // Without the hash (an older agent): only an unambiguous bridge.
  assert.equal(findPendingBridge([other, { node: 3, keyHash: fromHex(KH) }], undefined), other);
  assert.equal(findPendingBridge([other, mine], undefined), null);
});

test("a bridge in no mesh: join, heard, admitted by key hash, member, delegated", async () => {
  const sim = new Sim();
  sim.heardAfter = 2;
  const d = deps(sim);
  const seen: StageView[][] = [];
  const out = await runBridgeJoin(d, sim.status(), (s) => seen.push(s));
  assert.equal(out.delegated, true);
  const join = sim.calls.find((c) => c.action === "join")!;
  assert.equal(join.args["mesh_id"], MESH);
  assert.equal(join.args["admin_key"], toHex(ADMIN), "only the PUBLIC admin key goes to the bridge");
  assert.deepEqual(Object.keys(join.args).sort(), ["admin_key", "mesh_id"]);
  // Only the bridge was admitted (Stair Rail stays pending).
  assert.deepEqual(sim.admits, [{ admit: { node: BRIDGE_NODE, keyHash: fromHex(KH) } }]);
  assert.deepEqual(d.remembered, [[BRIDGE_NODE, KH]]);
  assert.equal(toHex(d.certified[0]!), sim.delegateKey);
  assert.equal(sim.calls.at(-1)!.action, "delegate");
  assert.equal(sim.calls.at(-1)!.args["cert"], "45".repeat(138));
  const last = seen.at(-1)!;
  assert.deepEqual(last.map((s) => s.state), ["ok", "ok", "ok", "ok", "ok"]);
});

test("a bridge already in this mesh only gets its delegation (no gateway needed)", async () => {
  const sim = new Sim();
  sim.phase = "member";
  sim.meshId = MESH;
  const d = deps(sim, { gateway: null });
  const out = await runBridgeJoin(d, sim.status(), () => undefined);
  assert.equal(out.delegated, true);
  assert.deepEqual(sim.calls.map((c) => c.action), ["delegate"]);
  assert.equal(sim.admits.length, 0);
  assert.deepEqual(d.remembered, [[BRIDGE_NODE, KH]]);
});

test("an already-delegated member: nothing to do", async () => {
  const sim = new Sim();
  sim.phase = "member";
  sim.meshId = MESH;
  sim.delegated = true;
  const d = deps(sim, { gateway: null });
  await runBridgeJoin(d, sim.status(), () => undefined);
  assert.equal(d.certified.length, 0);
  assert.deepEqual(sim.calls, []);
});

test("nobody hears it: the 'heard' stage fails with what to do", async () => {
  const sim = new Sim();
  sim.deaf = true;
  let last: StageView[] = [];
  await assert.rejects(runBridgeJoin(deps(sim, { heardTimeoutMs: 5000 }), sim.status(), (s) => (last = s)), /None of your fixtures heard the bridge/);
  assert.deepEqual(last.map((s) => s.state), ["ok", "err", "waiting", "waiting", "waiting"]);
  assert.equal(sim.admits.length, 0);
});

test("the wrong Wi-Fi channel is named instead", async () => {
  const sim = new Sim();
  sim.deaf = true;
  const link: BridgeMeshLink = {
    mesh: async (a, args) => ({ ...(await sim.link.mesh(a, args)), channel_ok: false, text: "Mesh: on channel 11, the lamps are on 6: put the bridge on their 2.4 GHz Wi-Fi" }),
  };
  await assert.rejects(runBridgeJoin(deps(sim, { bridge: link, heardTimeoutMs: 3000 }), sim.status(), () => undefined), /on channel 11, the lamps are on 6/);
});

test("a refused admit fails that stage and certifies nothing", async () => {
  const sim = new Sim();
  sim.refuseAdmit = true;
  const d = deps(sim);
  let last: StageView[] = [];
  await assert.rejects(runBridgeJoin(d, sim.status(), (s) => (last = s)), /The fixture refused/);
  assert.equal(last[2]!.state, "err");
  assert.equal(d.certified.length, 0);
  assert.equal(d.remembered.length, 0);
});

test("a bridge without a gateway connection can't be admitted", async () => {
  const sim = new Sim();
  await assert.rejects(runBridgeJoin(deps(sim, { gateway: null }), sim.status(), () => undefined), /Connect to a fixture in this mesh first/);
});

test("leaving the screen stops the run", async () => {
  const sim = new Sim();
  sim.deaf = true;
  let n = 0;
  await assert.rejects(runBridgeJoin(deps(sim, { aborted: () => ++n > 3 }), sim.status(), () => undefined), JoinAborted);
});

test("meshStore.certifyKey signs a delegation for the bridge's key and lists it as revocable", async () => {
  const st = new MeshStore();
  st.setBackend(new MemoryMeshBackend());
  const rec = await st.create("Home", { meshId: MESH });
  const issued = await st.issueDelegate(MESH, { label: "x", notAfter: 0 });
  const key = fromHex(issued.body.adminPublic!); // any valid P-256 point
  const cert = await st.certifyKey(MESH, key, "Splanc bridge");
  const d = decodeDelegation(cert)!;
  assert.equal(d.meshId, MESH);
  assert.equal(d.notAfter, 0, "until revoked");
  assert.deepEqual(d.key, key);
  assert.ok(await verifyAdminSignature(rec.adminPublic, delegationSignedBytes(d), d.sig));
  const after = (await st.get(MESH))!;
  const entry = after.delegates.find((x) => x.label === "Splanc bridge")!;
  assert.equal(entry.keyHash, toHex(await keyHash(key)));
  await assert.rejects(st.certifyKey(MESH, new Uint8Array(10), "x"), /P-256/);
});
