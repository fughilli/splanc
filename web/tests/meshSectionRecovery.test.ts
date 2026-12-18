/**
 * The device sheet's Mesh section recovers from a failed first read (#846's
 * mesh_app_e2e import step): right after a page reload the fixture's connection can
 * still be settling (its gateway session closing and the admin unlock redone), so the
 * section's first getMesh fails. It used to hide and never poll again, leaving the
 * sheet with no Mesh section until it was reopened; it must poll on and come back.
 *
 * Fake DOM and node:test's mocked timers: no network, no real sleeps.
 */

import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { installFakeDom, textOf } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
after(() => mock.timers.reset());

import type { MeshAdminResultInfo, MeshStateInfo } from "../src/net/mesh";
import { MeshSection, type MeshSectionClient } from "../src/ui/screens/meshSection";

async function settle(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r));
}

async function advance(ms: number, step = 100): Promise<void> {
  for (let left = ms; left > 0; left -= step) {
    mock.timers.tick(Math.min(step, left));
    await settle(2);
  }
  await settle();
}

/** A fixture in no mesh whose first `failures` getMesh calls fail. */
function client(failures: number): MeshSectionClient & { calls: number } {
  const c = {
    calls: 0,
    meshAll: false,
    welcome: null,
    setMeshAll(): void {},
    async getMesh(): Promise<MeshStateInfo> {
      c.calls++;
      if (c.calls <= failures) throw new Error("timed out waiting for mesh state");
      return { on: false, member: false, phase: 0 };
    },
    async meshAdmin(): Promise<MeshAdminResultInfo> {
      throw new Error("not used");
    },
  };
  return c;
}

test("a failed first read hides the Mesh section, and the next poll brings it back", async () => {
  const c = client(1);
  const el = MeshSection(c, { deviceId: "dev-1", deviceName: "Led Widget" });
  (dom.document.body as unknown as { append(n: unknown): void }).append(el);
  await settle();
  assert.equal(c.calls, 1);
  assert.equal(el.hidden, true, "nothing to show after the failed first read");

  await advance(3500); // one poll (POLL_MS = 3 s)
  assert.ok(c.calls >= 2, "polled again after the failed first read");
  assert.equal(el.hidden, false, "the section is back");
  assert.match(textOf(el), /Use a mesh from another phone/);
  el.remove();
  await advance(3500); // detached: the poll stops
});

test("a first read that succeeds shows the section at once", async () => {
  const c = client(0);
  const el = MeshSection(c, { deviceId: "dev-2", deviceName: "Led Widget" });
  (dom.document.body as unknown as { append(n: unknown): void }).append(el);
  await settle();
  assert.equal(el.hidden, false);
  assert.match(textOf(el), /Create a mesh/);
  el.remove();
  await advance(3500);
});
