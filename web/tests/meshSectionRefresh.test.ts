/**
 * The device sheet's Mesh section when its first read of the mesh fails (main's HITL
 * mesh_app_e2e "import" step): the client allows one get_mesh in flight per connection and
 * rejects a second at once ("request already pending for mesh"), so a sheet opened while
 * another get_mesh is out (the connect-time unlock, a mesh_result refresh) used to hide the
 * section for the sheet's whole life. It must show at the next poll instead.
 */

import "./moduleStubs";

import assert from "node:assert/strict";
import { after, mock, test } from "node:test";

import { flushAsync } from "./onDeviceFakes";
import { asFake, installFakeDom, textOf } from "./fakeDom";

import type { MeshAdminOp, MeshAdminResultInfo, MeshStateInfo } from "../src/net/mesh";
import { MemoryMeshBackend, meshStore } from "../src/store/meshStore";
import { MeshSection, type MeshSectionClient } from "../src/ui/screens/meshSection";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout"] });
after(() => {
  mock.timers.reset();
  dom.uninstall();
});
meshStore.setBackend(new MemoryMeshBackend());

function fakeClient(failFirst: number): { client: MeshSectionClient; calls: () => number } {
  let n = 0;
  const client: MeshSectionClient = {
    getMesh: async (): Promise<MeshStateInfo> => {
      n += 1;
      if (n <= failFirst) throw new Error("request already pending for mesh");
      return { on: false };
    },
    meshAdmin: async (_op: MeshAdminOp): Promise<MeshAdminResultInfo> => ({}),
    meshAll: false,
    setMeshAll: () => undefined,
    welcome: { mac: "AA:BB:CC:DD:EE:FF" },
  };
  return { client, calls: () => n };
}

function section(client: MeshSectionClient): ReturnType<typeof asFake> {
  const shown: boolean[] = [];
  const el = asFake(MeshSection(client, { deviceId: "d1", deviceName: "Lamp", onShown: (s) => shown.push(s) }));
  asFake(document.body).append(el);
  return el;
}

test("Mesh section: a first get_mesh refused while another is in flight shows at the next poll", async () => {
  const f = fakeClient(1);
  const el = section(f.client);
  await flushAsync();
  assert.equal(el.hidden, true, "nothing to show yet: the first read failed");
  mock.timers.tick(3000);
  await flushAsync();
  assert.equal(f.calls(), 2, "it read the mesh again on the poll");
  assert.equal(el.hidden, false, "the section shows once a read succeeds");
  assert.match(textOf(el), /Create a mesh/);
});

test("Mesh section: keeps retrying while reads keep failing, then shows", async () => {
  const f = fakeClient(3);
  const el = section(f.client);
  await flushAsync();
  for (let i = 0; i < 3; i++) {
    mock.timers.tick(3000);
    await flushAsync();
  }
  assert.equal(f.calls(), 4);
  assert.equal(el.hidden, false);
});

test("Mesh section: stops polling once the sheet is gone", async () => {
  const f = fakeClient(100);
  const el = section(f.client);
  await flushAsync();
  el.remove();
  const before = f.calls();
  mock.timers.tick(30_000);
  await flushAsync();
  assert.ok(f.calls() <= before + 1, "no reads after the sheet closed");
});
