/** Lamps that missed a change for the whole mesh are named, and told in their own Events. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { GroupOutcome } from "../src/net/groupWrite";
import { deviceEvents, isAbnormal, type MissedEvent } from "../src/store/deviceEvents";
import { MemoryMeshBackend, meshStore } from "../src/store/meshStore";
import { eventMeta, eventTitle } from "../src/ui/screens/deviceEventsSheet";
import { BRIDGE_LABEL } from "../src/ui/screens/meshModel";
import { noteMissed } from "../src/ui/screens/missedWrites";

const RULE = { item: "schedule", itemId: 3, name: "Tree on" } as const;
let meshId = 0;
const client = (meshAll = true) => ({ meshAll, meshState: { on: true, member: true, node: 1, meshId } });
const answers = (...nodes: number[]): GroupOutcome => {
  const o = new GroupOutcome();
  o.add({ members: nodes.map((node) => ({ node, status: "MESH_MEMBER_OK" })) }, 1);
  return o;
};

beforeEach(async () => {
  meshStore.setBackend(new MemoryMeshBackend());
  meshId = (await meshStore.create("Home")).meshId;
  const lamps: [string, string, number][] = [["dev-a", "Hall", 1], ["dev-b", "Kitchen", 2], ["dev-c", "Shed", 3], ["", BRIDGE_LABEL, 9]];
  for (const [deviceId, label, node] of lamps) await meshStore.putMember(meshId, { deviceId, label, node, keyHash: `0${node}` });
  for (const d of ["dev-a", "dev-b", "dev-c"]) await deviceEvents.clear(d);
});

test("a lamp the answer doesn't mention is named, with an entry of its own; the bridge is not", async () => {
  const o = (await noteMissed(client(), answers(2), RULE, 1000))!;
  assert.equal(o.line(), "Saved on 2 of 3 fixtures");
  assert.deepEqual(o.rows()[0], { node: 3, ok: false, text: "Not reached: it may be off", missed: true, name: "Shed" });
  const [e, ...more] = await deviceEvents.list("dev-c");
  assert.equal(more.length, 0);
  assert.equal(eventTitle(e!), "Didn't get the schedule rule “Tree on”");
  assert.match(eventMeta(e!, 2000), /Turn it on and save again\./);
  assert.equal(isAbnormal(e!), false, "quiet: no Report button");
  assert.equal((await deviceEvents.list("dev-b")).length + (await deviceEvents.list("dev-a")).length, 0);
});

test("one entry per item, the newest change; a save that reaches the lamp takes it away", async () => {
  await noteMissed(client(), answers(2), RULE, 1000);
  await noteMissed(client(), answers(2), { ...RULE, deleted: true }, 2000);
  const list = (await deviceEvents.list("dev-c")) as MissedEvent[];
  assert.deepEqual(list.map((e) => [e.at, e.deleted]), [[2000, true]]);
  assert.equal(eventTitle(list[0]!), "May still have the schedule rule “Tree on”");
  await noteMissed(client(), answers(2, 3), RULE, 3000);
  assert.deepEqual(await deviceEvents.list("dev-c"), []);
});

test("a lamp that timed out has an entry; one that refused has none", async () => {
  const o = new GroupOutcome();
  o.add({ members: [{ node: 2, status: "MESH_MEMBER_MISSING" }, { node: 3, status: "MESH_MEMBER_REFUSED" }] }, 1);
  await noteMissed(client(), o, RULE);
  assert.equal((await deviceEvents.list("dev-b")).length, 1);
  assert.equal((await deviceEvents.list("dev-c")).length, 0);
});

test("saved on the connected lamp because no other is heard: the others are named", async () => {
  const o = (await noteMissed(client(), null, RULE))!;
  assert.equal(o.line(), "Saved on 1 of 3 fixtures");
  assert.equal(await noteMissed(client(false), null, RULE), null, "this lamp only, by choice");
  meshId++;
  assert.equal(await noteMissed(client(), null, RULE), null, "a mesh this phone doesn't know");
});

test("a change the mesh refused names nobody", async () => {
  const o = new GroupOutcome();
  o.add({ error: "MESH_SEND_LOCKED" });
  assert.equal(await noteMissed(client(), o, RULE), o);
  assert.equal((await deviceEvents.list("dev-c")).length, 0);
});
