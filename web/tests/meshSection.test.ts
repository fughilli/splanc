/**
 * The device sheet's Mesh section (src/ui/screens/meshSection.ts) keeps polling the mesh
 * when its first read fails. Right after a reconnect the connection's own unlock is still
 * reading the mesh, so the section's first get_mesh is refused ("request already pending
 * for mesh"). The section used to hide and never poll again, so it stayed hidden while the
 * sheet was open (HITL mesh_app_e2e import-step timeout, #846).
 */

import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { installFakeDom, type FakeElement } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
after(() => {
  mock.timers.reset();
  dom.uninstall();
});

import type { MeshStateInfo } from "../src/net/mesh";
import { MeshSection, type MeshSectionClient } from "../src/ui/screens/meshSection";

/** Let the section's promise chains (getMesh, the mesh store) settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise<void>((r) => setImmediate(r));
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function client(fail: number): { c: MeshSectionClient; calls: () => number } {
  let n = 0;
  const c: MeshSectionClient = {
    async getMesh(): Promise<MeshStateInfo> {
      n += 1;
      if (n <= fail) throw new Error("request already pending for mesh");
      return { on: false };
    },
    async meshAdmin() {
      throw new Error("not used");
    },
    meshAll: false,
    setMeshAll() {},
    welcome: { mac: "8C:FD:49:11:F9:16" },
  };
  return { c, calls: () => n };
}

test("a refused first read: the section polls again and shows", async () => {
  const { c, calls } = client(1);
  const el = MeshSection(c, { deviceId: "d1", deviceName: "Lamp" }) as unknown as FakeElement;
  (dom.document.body as FakeElement).append(el);
  await settle();
  assert.equal(calls(), 1);
  assert.equal(el.hidden, true, "nothing to show yet");

  mock.timers.tick(3000);
  await settle();
  assert.equal(calls(), 2, "it read the mesh again on the next poll");
  assert.equal(el.hidden, false, "the section shows once a read works");
  assert.match(String(el.textContent), /Create a mesh/);
  el.remove();
});

test("a first read that works shows at once and keeps polling", async () => {
  const { c, calls } = client(0);
  const el = MeshSection(c, { deviceId: "d2", deviceName: "Lamp" }) as unknown as FakeElement;
  (dom.document.body as FakeElement).append(el);
  await settle();
  assert.equal(el.hidden, false);
  mock.timers.tick(3000);
  await settle();
  assert.equal(calls(), 2);
  el.remove();
});
