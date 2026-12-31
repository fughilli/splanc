/**
 * A lamp in a mesh whose key this phone doesn't have (its phone is gone, or the lamp came
 * with somebody else's mesh): the Mesh section says how to open its way out, and offers to
 * take it out while that is open. Fake DOM and mocked timers.
 */

import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { installFakeDom, textOf } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
after(() => mock.timers.reset());

import type { MeshAdminResultInfo, MeshStateInfo } from "../src/net/mesh";
import type { MeshRecord } from "../src/store/meshStore";
import { provisionFailureText } from "../src/ui/screens/meshFlowModel";
import { meshSectionModel } from "../src/ui/screens/meshModel";
import { incidentAbnormal, incidentTitle, type IncidentRecord } from "../src/net/deviceLogRecords";
import { MeshSection, type MeshSectionClient } from "../src/ui/screens/meshSection";

const member: MeshStateInfo = { on: true, member: true, phase: 3, node: 0x3170, meshId: 7, adminKey: true, keyEpoch: 1 };
const searching: MeshStateInfo = { ...member, member: false, phase: 1 };

test("only a lamp in a mesh without a key here has a way out to show", () => {
  const way = (s: MeshStateInfo, rec: MeshRecord | undefined, can: boolean): string | null => meshSectionModel(s, rec, "Desk", can).wayOut;
  assert.equal(way(member, undefined, true), "steps");
  assert.equal(way({ ...member, wayOutS: 90 }, undefined, true), "open");
  assert.equal(way(member, undefined, false), "update");
  // Still looking for a mesh that is gone: the same.
  assert.equal(way(searching, undefined, true), "steps");
  assert.equal(way({ ...searching, wayOutS: 90 }, undefined, true), "open");
  // Ours, a mesh without a key, or no mesh: nothing to show.
  const rec = { meshId: 7, name: "Shelf", role: "admin", members: [], delegates: [] } as unknown as MeshRecord;
  assert.equal(way({ ...member, wayOutS: 90 }, rec, true), null);
  assert.equal(way({ ...member, adminKey: false }, undefined, true), null);
  assert.equal(way({ on: false }, undefined, true), null);
});

test("a lamp that can't reach its mesh yet isn't shown as an error", () => {
  const status = (s: MeshStateInfo): string => meshSectionModel(s, { meshId: 7, name: "Shelf", role: "admin", members: [], delegates: [] } as unknown as MeshRecord, "Desk").status;
  assert.equal(status(searching), "Looking for “Shelf”…");
  assert.equal(status({ ...searching, phase: 2, siteSecret: false }), "Waiting to be admitted to “Shelf”");
});

test("a refused join says how to open the way out", () => {
  assert.match(provisionFailureText("MESH_ADMIN_LOCKED", ""), /off and on 6 times/);
});

async function shown(s: MeshStateInfo, features: string[]): Promise<string> {
  const c: MeshSectionClient = {
    meshAll: false,
    welcome: { features },
    setMeshAll(): void {},
    getMesh: async () => s,
    meshAdmin: async (): Promise<MeshAdminResultInfo> => {
      throw new Error("not used");
    },
  } as unknown as MeshSectionClient;
  const el = MeshSection(c, { deviceId: "dev-1", deviceName: "Led Widget" });
  (dom.document.body as unknown as { append(n: unknown): void }).append(el);
  for (let i = 0; i < 6; i++) await new Promise<void>((r) => setImmediate(r));
  const t = textOf(el);
  el.remove();
  mock.timers.tick(3500);
  return t;
}

test("the section shows the steps, then the button while it is open", async () => {
  for (const s of [member, searching]) {
    const closed = await shown(s, ["mesh", "mesh_way_out"]);
    assert.match(closed, /off and on 6 times/);
    assert.doesNotMatch(closed, /Take it out/);
    assert.match(await shown({ ...s, wayOutS: 90 }, ["mesh", "mesh_way_out"]), /Take it out of this mesh/);
    assert.match(await shown(s, ["mesh"]), /update this fixture first/);
  }
});

test("the lamp's event list says what the way out was used for", () => {
  const rec = (tag: string, arg: number): IncidentRecord => ({ kind: 14, kindName: "mesh_way_out", tag, arg }) as unknown as IncidentRecord;
  assert.match(incidentTitle(rec("left:ble", 0)), /^taken out of its mesh over Bluetooth, after/);
  assert.match(incidentTitle(rec("added:wifi", 1798480000)), /^added to a mesh over Wi-Fi on .+, after/);
  assert.equal(incidentAbnormal({ kind: 14 }), false);
});
