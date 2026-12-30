/** A lamp that was off gets the schedule changes it missed through another lamp of its mesh. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { deviceEvents, missedEvent, type MissedEvent, type MissedRule } from "../src/store/deviceEvents";
import { MeshCatchUp, RETRY_MS, type CatchUpClient } from "../src/store/meshCatchUp";
import { MemoryMeshBackend, meshStore } from "../src/store/meshStore";

const RULE = { id: 3, enabled: true, label: "Tree on", minuteOfDay: 60, daysMask: 127, power: { on: true } };
let meshId = 0;
let t = 0;

beforeEach(async () => {
  meshStore.setBackend(new MemoryMeshBackend());
  meshId = (await meshStore.create("Home")).meshId;
  for (const [deviceId, node] of [["dev-a", 1], ["dev-b", 2]] as const) {
    await meshStore.putMember(meshId, { deviceId, label: deviceId, node, keyHash: `0${node}` });
    await deviceEvents.clear(deviceId);
  }
  t = 100_000;
});

/** Lamp 1 (connected) and lamp 2: rule id to fingerprint; null: firmware that can't tell. It
 * refuses the read like 1.19.5 does (devlog.h serve_local: error "unsupported", no records). */
function mesh(here: Record<number, number> | null, there: Record<number, number> | null) {
  const sums = { 0: here, 2: there } as Record<number, Record<number, number> | null>;
  const s = { heard: true, seenMsAgo: 0, sent: [] as string[], asked: 0, reads: [] as number[], refuse: "", status: undefined as string | undefined };
  const row = (r: Record<number, number>): Uint8Array => {
    const b = new Uint8Array(40);
    const e = Object.entries(r);
    b[0] = 5;
    b[1] = b[2] = e.length;
    e.forEach(([id, sum], i) => {
      b[4 + 5 * i] = Number(id);
      new DataView(b.buffer).setUint32(5 + 5 * i, sum, true);
    });
    return b;
  };
  const state = () => ({ on: true, member: true, node: 1, meshId, members: [{ node: 1 }, ...(s.heard ? [{ node: 2, seenMsAgo: s.seenMsAgo }] : [])] });
  const client = {
    isConnected: true,
    meshAll: true,
    welcome: null,
    get meshState() {
      return state();
    },
    async getMesh() {
      s.asked++;
      return state();
    },
    async getSchedule() {
      return { result: "ok", rules: here?.[3] !== undefined || here === null ? [RULE] : [], pages: 1, page: 0 };
    },
    async getDeviceLog(m: Record<string, unknown>) {
      const node = Number(m["node"] ?? 0);
      const r = sums[node] ?? null;
      s.reads.push(node);
      if (s.refuse) return { type: "device_log", part: m["part"], node, error: s.refuse };
      if (!r) return { type: "device_log", part: m["part"], node, error: "unsupported" };
      return { type: "device_log", part: m["part"], node, source: 0, offset: 0, next: 0, total: 1, layout: 1, recordSize: 40, data: row(r), error: "" };
    },
    async meshSend(inner: { type: string }, o: { nodes: number[]; skipGateway: boolean }) {
      s.sent.push(`${inner.type} to ${o.nodes.join()}${o.skipGateway ? "" : " and the connected lamp"}`);
      return { members: [{ node: 2, ...(s.status ? { status: s.status } : {}) }] };
    },
  };
  const cu = new MeshCatchUp(() => t);
  cu.use(client as unknown as CatchUpClient);
  return { cu, s };
}

const missed = (rules: MissedRule[], deleted = false) =>
  deviceEvents.record(missedEvent("dev-b", { item: "schedule", itemId: 3, name: "Tree on", deleted, rules }, 1));
const entries = async () => (await deviceEvents.list("dev-b")) as MissedEvent[];

test("nothing outstanding: the lamps are asked nothing", async () => {
  const { cu, s } = mesh({ 3: 2 }, { 3: 1 });
  await cu.tick();
  assert.equal(s.asked, 0);
});

test("back with the version from before: it gets the current rule, once, and the entry goes", async () => {
  await missed([{ id: 3, before: 1 }]);
  const { cu, s } = mesh({ 3: 2 }, { 3: 1 });
  s.heard = false;
  await cu.tick();
  assert.deepEqual(s.sent, []);
  s.heard = true;
  await cu.tick();
  assert.deepEqual(s.sent, ["set_schedule to 2"]);
  assert.deepEqual(await entries(), []);
  await cu.tick();
  assert.equal(s.sent.length, 1);
});

test("just gone and still listed: left alone, and served at the first look after it is back", async () => {
  await missed([{ id: 3, before: 1 }]);
  const { cu, s } = mesh({ 3: 2 }, { 3: 1 });
  t = 5_000;
  s.seenMsAgo = 12_000;
  await cu.tick();
  assert.deepEqual(s.sent, []);
  t += 60_000;
  s.seenMsAgo = 18_000;
  await cu.tick();
  assert.deepEqual(s.sent, ["set_schedule to 2"]);
});

test("a missed deletion is deleted there", async () => {
  await missed([{ id: 3, before: 1 }], true);
  const { cu, s } = mesh({}, { 3: 1 });
  await cu.tick();
  assert.deepEqual(s.sent, ["delete_schedule to 2"]);
});

test("changed on the lamp meanwhile: nothing is sent, the user is asked; a tap sends it", async () => {
  await missed([{ id: 3, before: 1 }]);
  const { cu, s } = mesh({ 3: 2 }, { 3: 9 });
  await cu.tick();
  assert.deepEqual(s.sent, []);
  const [e] = await entries();
  assert.equal(e!.ask, "differs");
  assert.equal(await cu.sendNow(e!), null);
  assert.deepEqual(s.sent, ["set_schedule to 2"]);
  assert.deepEqual(await entries(), []);
});

test("firmware that can't tell: the user is asked", async () => {
  await missed([{ id: 3 }]);
  const { cu, s } = mesh(null, null);
  await cu.tick();
  assert.deepEqual(s.sent, []);
  assert.equal((await entries())[0]!.ask, "unknown");
  assert.equal(await cu.sendNow((await entries())[0]!), null);
  assert.deepEqual(s.sent, ["set_schedule to 2"]);
  assert.deepEqual(await entries(), []);
});

test("only one of the two can't tell: the user is asked", async () => {
  for (const [here, there] of [[{ 3: 2 }, null], [null, { 3: 1 }]] as const) {
    await missed([{ id: 3, before: 1 }]);
    const { cu, s } = mesh(here, there);
    await cu.tick();
    assert.deepEqual(s.sent, []);
    assert.equal((await entries())[0]!.ask, "unknown");
    await deviceEvents.clear("dev-b");
  }
});

test("a refusal that says nothing about the firmware: no question, tried again later", async () => {
  await missed([{ id: 3, before: 1 }]);
  const { cu, s } = mesh({ 3: 2 }, { 3: 1 });
  s.refuse = "locked";
  await cu.tick();
  assert.equal((await entries())[0]!.ask, undefined);
  assert.deepEqual(s.sent, []);
  s.refuse = "";
  t += RETRY_MS;
  await cu.tick();
  assert.deepEqual(s.sent, ["set_schedule to 2"]);
});

test("not taken: tried again after some minutes, or as soon as it is heard anew", async () => {
  await missed([{ id: 3, before: 1 }]);
  const { cu, s } = mesh({ 3: 2 }, { 3: 1 });
  s.status = "MESH_MEMBER_MISSING";
  await cu.tick();
  t += RETRY_MS - 1;
  await cu.tick();
  assert.equal(s.sent.length, 1);
  t += 1;
  await cu.tick();
  assert.equal(s.sent.length, 2);
  s.heard = false;
  await cu.tick();
  s.heard = true;
  await cu.tick();
  assert.equal(s.sent.length, 3);
  assert.equal((await entries()).length, 1);
});

test("a second change while it is off: compared with the version from before the first", async () => {
  await missed([{ id: 3, before: 1 }]);
  await missed([{ id: 3, before: 2 }, { id: 4, before: null }]);
  assert.deepEqual((await entries())[0]!.rules, [{ id: 3, before: 1 }, { id: 4, before: null }]);
});
