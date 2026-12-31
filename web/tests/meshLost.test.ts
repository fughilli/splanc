/**
 * A lamp whose clock lost the others (#2219): the firmware's "degraded" in words, in the
 * Mesh section and on the mesh map. The three cases: it hears nobody, it hears others that
 * disagree, and it was alone from the start (which is no fault).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { memberMeshTime, meshSummary, selfMeshTime, type MeshMemberInfo, type MeshStateInfo } from "../src/net/mesh";
import { meshSectionModel } from "../src/ui/screens/meshModel";
import { meshTopoModel, nodeDetails } from "../src/ui/screens/meshTopoModel";

const DEGRADED = 3;
const mesh = (sync: number, members: MeshMemberInfo[], more: Partial<MeshStateInfo> = {}): MeshStateInfo => ({
  on: true,
  member: true,
  node: 0x10,
  meshId: 5,
  sync,
  members,
  ...more,
});
const peer = (more: Partial<MeshMemberInfo> = {}): MeshMemberInfo => ({ node: 0x20, sync: 2, fps: 80, seenMsAgo: 900, ...more });

const section = (s: MeshStateInfo) => meshSectionModel(s, undefined, "Desk");
const map = (s: MeshStateInfo) => meshTopoModel(s, () => undefined, "Desk");

test("it can't hear the others: a warning, and what it means", () => {
  const s = mesh(DEGRADED, []);
  assert.equal(section(s).status, "1 fixture · can't hear the other fixtures. It keeps playing, but may drift out of step. Move it closer to another fixture, or check that the others are on.");
  const row = section(s).members[0]!;
  assert.equal(row.detail, "Can't hear the other fixtures · connected to this phone");
  assert.equal(row.synced, false);
  assert.match(row.advice!, /may drift out of step/);
  const m = map(s);
  assert.equal(m.nodes[0]!.health, "warn");
  assert.equal(m.nodes[0]!.healthText, "Can't hear the other fixtures");
  assert.match(new Map(nodeDetails(m.nodes[0]!, m, String)).get("What this means")!, /may drift out of step/);
});

test("it hears the others but their clocks differ: other words", () => {
  const s = mesh(DEGRADED, [peer()]);
  assert.match(section(s).status, /^2 fixtures · its clock and the others' don't match\. It keeps playing/);
  assert.equal(map(s).nodes[0]!.health, "warn");
  assert.match(meshSummary(s)!, /don't match$/);
  // The map also asks for its radio neighbours: one is enough, however old the last report.
  assert.equal(selfMeshTime(mesh(DEGRADED, [peer({ seenMsAgo: 20_000 })], { neighbours: [{ node: 0x20, rssi: -50 }] })), "disagree");
});

test("alone from the start: its own time is the mesh's, so nothing is wrong", () => {
  const s = mesh(2, []);
  assert.equal(section(s).status, "1 fixture · time synced");
  assert.equal(section(s).members[0]!.synced, true);
  assert.equal(section(s).members[0]!.advice, null);
  assert.equal(map(s).nodes[0]!.health, "ok");
  assert.equal(map(s).nodes[0]!.healthText, "Time synced");
});

test("between two reports (10 s apart) it doesn't guess which one it is", () => {
  const at = (seenMsAgo: number) => selfMeshTime(mesh(DEGRADED, [peer({ seenMsAgo })]));
  assert.deepEqual([5_000, 5_001, 15_000, 15_001].map(at), ["disagree", "unsure", "unsure", "alone"]);
});

test("another member is judged by the neighbours it reported, while that report is fresh", () => {
  const m = (more: Partial<MeshMemberInfo>) => memberMeshTime(peer({ sync: DEGRADED, ...more }));
  assert.equal(m({}), "unsure", "the Mesh section doesn't ask for neighbours");
  assert.equal(m({ topologyMsAgo: 2_000, neighbours: [] }), "alone");
  assert.equal(m({ topologyMsAgo: 2_000, neighbours: [{ node: 0x10, rssi: -60 }] }), "disagree");
  assert.equal(m({ topologyMsAgo: 60_000, neighbours: [] }), "unsure");
  const s = mesh(2, [peer({ sync: DEGRADED })]);
  assert.equal(map(s).nodes[1]!.health, "warn");
  assert.equal(section(s).members[1]!.detail, "May be out of step · via another fixture · 80 fps");
});

test("the member list says when a member went quiet, like the map", () => {
  const s = mesh(2, [peer({ seenMsAgo: 21_000 })]);
  const row = section(s).members[1]!;
  assert.equal(row.detail, "Time synced · not heard for 21 s · via another fixture · 80 fps");
  assert.equal(row.synced, false);
  assert.match(map(s).nodes[1]!.healthText, /not heard for 21 s/);
  assert.equal(section(mesh(2, [peer({ seenMsAgo: 9_000 })])).members[1]!.synced, true);
});
