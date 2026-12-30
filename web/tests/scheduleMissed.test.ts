/** The schedule screen on a mesh ("Control the whole mesh" on): a rule's switch goes to every
 * lamp, and a lamp that is off is named (#2178). Mounts the real screen on a scripted lamp. */

import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import type { Router } from "../src/ui/app/router";
import type { ScheduleRule } from "../src/net/schedule";
import { type FakeDomHandle, asFake, installFakeDom } from "./fakeDom";
import { all, settle } from "./deviceFakes";

const RULE: ScheduleRule = {
  id: 3, enabled: true, label: "Tree on", when: "time", minuteOfDay: 17 * 60, offsetMin: 0, daysMask: 0x7f,
  action: { kind: "power", on: true, durationMs: 0 },
};

let dom: FakeDomHandle;
before(() => void (dom = installFakeDom()));
after(() => dom.uninstall());

test("pausing a rule goes to the whole mesh, and names the lamp that is off", async () => {
  const { ScheduleScreen } = await import("../src/ui/screens/scheduleScreen");
  const { appState } = await import("../src/ui/app/state");
  const { effectStore } = await import("../src/store/effectStore");
  const { MemoryMeshBackend, meshStore } = await import("../src/store/meshStore");
  const { deviceEvents } = await import("../src/store/deviceEvents");
  mock.method(effectStore, "list", async () => []);
  meshStore.setBackend(new MemoryMeshBackend());
  const { meshId } = await meshStore.create("Home");
  for (const [deviceId, label, node] of [["dev-a", "Hall", 1], ["dev-b", "Kitchen", 2], ["dev-c", "Shed", 3]] as const) {
    await meshStore.putMember(meshId, { deviceId, label, node, keyHash: `0${node}` });
  }
  const sent: { type: string; rules?: { disabled?: boolean }[] }[] = [];
  const own: unknown[] = [];
  const list = { rules: [RULE], page: 0, pages: 1, count: 1, capacity: 32, clockValid: true, result: "ok", lastSkip: "none", holdS: 0 };
  appState.client = {
    isConnected: true, url: "wss://hall.local/ws", meshAll: true,
    welcome: { deviceName: "Hall", features: ["schedule", "mesh"] },
    meshState: { on: true, member: true, node: 1, meshId, members: [{ node: 2 }] },
    getSchedule: async () => list,
    getClock: async () => null,
    getStatus: async () => ({ type: "status" }),
    listStoredEffects: async () => ({ effects: [] }),
    setSchedule: async (r: unknown) => (own.push(r), list),
    meshSend: async (m: (typeof sent)[number]) => (sent.push(m), { members: [{ node: 2, status: "MESH_MEMBER_OK" }] }),
  } as unknown as typeof appState.client;
  const screen = ScheduleScreen({} as Router);
  document.body.append(screen.el);
  screen.onMount?.();
  await settle(12);

  const sw = asFake(screen.el).querySelectorAll('[role="switch"]')[0];
  assert.ok(sw, "the rule has a switch");
  sw.click();
  await settle(30);
  assert.equal(own.length, 0, "not to the connected lamp alone");
  assert.deepEqual(sent.map((m) => [m.type, m.rules?.[0]?.disabled]), [["set_schedule", true]]);
  const rows = all(".lp-member").map((r) => r.textContent);
  assert.ok(rows.some((t) => /Shed.*may be off/.test(t ?? "")), rows.join("|"));
  assert.deepEqual((await deviceEvents.list("dev-c")).map((e) => e.kind), ["missed"]);
  screen.onUnmount?.();
});
