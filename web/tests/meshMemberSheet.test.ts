/**
 * The Mesh section's member sheet (design §19, mesh field feedback 12-24):
 *  - "Update firmware…" only for a member whose loader takes an update over the mesh
 *    (MeshMember.mesh_ota, from its capability broadcast). A 1.19.x member's loader
 *    ignores the handoff and the update would time out; it gets a hint instead (its
 *    bootloader updates only over USB).
 *  - A member is reached through the connected gateway: a member that joined by invite
 *    has no IP address, so its own controls (brightness) are relayed to it alone.
 *
 * Fake DOM, an in-memory mesh store, mocked timers: no network, no real sleeps.
 */

import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { installFakeDom, textOf } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
after(() => mock.timers.reset());

import type { ClientMessage } from "@ledmapper/protocol";
import { meshAdminError, setMemberBrightness, type MeshAdminResultInfo, type MeshResultInfo, type MeshStateInfo } from "../src/net/mesh";
import { MemoryMeshBackend, meshStore } from "../src/store/meshStore";
import { MeshSection, type MeshSectionClient } from "../src/ui/screens/meshSection";

async function settle(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r));
}

/** Until the section rendered its first read: the store's first load and the admin
 * signer's first key derivation (WebCrypto, real work) take real time. Bounded at 5 s. */
async function shown(el: HTMLElement): Promise<void> {
  const until = Date.now() + 5000;
  while (el.hidden && Date.now() < until) await settle(1);
  assert.equal(el.hidden, false, "the section showed the mesh");
}

const GW = 0x3a41;
const NEW_LOADER = 0x7c02; // its caps said CAP_MESH_OTA
const OLD_LOADER = 0x91e4; // 1.19.x: never says it

type Sent = { inner: ClientMessage; opts: { nodes?: number[]; skipGateway?: boolean } };

function client(meshId: number, answer: MeshResultInfo = {}): MeshSectionClient & { sent: Sent[] } {
  const state: MeshStateInfo = {
    on: true,
    member: true,
    node: GW,
    meshId,
    adminKey: true,
    sync: 2,
    session: 9,
    members: [
      { node: NEW_LOADER, sync: 2, brightness: 128, meshOta: true },
      { node: OLD_LOADER, sync: 2, brightness: 255 },
    ],
  };
  const c = {
    sent: [] as Sent[],
    meshAll: false,
    welcome: { mac: "aa:bb:cc:dd:ee:ff", features: ["mesh", "mesh_gw", "mesh_member_relay"] },
    setMeshAll(): void {},
    async getMesh(): Promise<MeshStateInfo> {
      return state;
    },
    async meshAdmin(): Promise<MeshAdminResultInfo> {
      return {};
    },
    async meshSend(inner: ClientMessage, opts: Sent["opts"] = {}): Promise<MeshResultInfo> {
      c.sent.push({ inner, opts });
      return answer;
    },
  };
  return c;
}

/** Opens the member sheet for `name` and returns the sheet's root. */
async function openSheet(el: HTMLElement, name: string): Promise<HTMLElement> {
  const rows = (el as unknown as { querySelectorAll(s: string): HTMLElement[] }).querySelectorAll(".mesh-member");
  const row = [...rows].find((r) => textOf(r).includes(name));
  assert.ok(row, `a member row for ${name}`);
  row.click();
  await settle();
  const sheets = (dom.document.body as unknown as { querySelectorAll(s: string): HTMLElement[] }).querySelectorAll(".mesh-sheet");
  const sheet = sheets[sheets.length - 1];
  assert.ok(sheet, "the member sheet opened");
  return sheet;
}

function buttons(root: HTMLElement): string[] {
  return [...(root as unknown as { querySelectorAll(s: string): HTMLElement[] }).querySelectorAll("button")].map((b) => textOf(b).trim());
}

test("Update firmware is offered only to a member whose loader takes it; an older one gets a hint", async () => {
  meshStore.setBackend(new MemoryMeshBackend());
  const rec = await meshStore.create("Home", { meshId: 0x5e1f00d1 });
  await meshStore.putMember(rec.meshId, { deviceId: "", label: "Hall lamp", node: NEW_LOADER, keyHash: "aa".repeat(8) });
  await meshStore.putMember(rec.meshId, { deviceId: "", label: "Old lamp", node: OLD_LOADER, keyHash: "bb".repeat(8) });
  const c = client(rec.meshId);
  const updates: number[] = [];
  const el = MeshSection(c, { deviceId: "dev-1", deviceName: "Desk", updateMember: (node) => updates.push(node) });
  (dom.document.body as unknown as { append(n: unknown): void }).append(el);
  await shown(el);

  const fresh = await openSheet(el, "Hall lamp");
  assert.ok(buttons(fresh).includes("Update firmware…"), "a member with the new loader gets the update");
  assert.doesNotMatch(textOf(fresh), /newer bootloader/);

  const old = await openSheet(el, "Old lamp");
  assert.ok(!buttons(old).includes("Update firmware…"), "no update a 1.19.x loader would ignore");
  assert.match(textOf(old), /newer bootloader than this lamp has/);
  assert.match(textOf(old), /only over USB/);
  el.remove();
});

test("a member's brightness goes through the gateway to that member alone", async () => {
  meshStore.setBackend(new MemoryMeshBackend());
  const rec = await meshStore.create("Home", { meshId: 0x5e1f00d2 });
  // Joined by invite: the app has no address for it (deviceId ""), only its node.
  await meshStore.putMember(rec.meshId, { deviceId: "", label: "Invited lamp", node: NEW_LOADER, keyHash: "aa".repeat(8) });
  const c = client(rec.meshId, { members: [{ node: NEW_LOADER, status: "MESH_MEMBER_OK" }] });
  const el = MeshSection(c, { deviceId: "dev-2", deviceName: "Desk" });
  (dom.document.body as unknown as { append(n: unknown): void }).append(el);
  await shown(el);

  const sheet = await openSheet(el, "Invited lamp");
  assert.match(textOf(sheet), /Sent through Desk/);
  const input = (sheet as unknown as { querySelector(s: string): HTMLInputElement | null }).querySelector('input[type="range"]');
  assert.ok(input, "a brightness slider");
  assert.equal(Number(input.value), 128 / 255, "starts at its reported brightness");
  input.value = "0.25";
  input.dispatchEvent(new Event("change"));
  await settle();
  assert.equal(c.sent.length, 1);
  assert.deepEqual(c.sent[0]!.opts, { nodes: [NEW_LOADER], skipGateway: true });
  assert.equal((c.sent[0]!.inner as unknown as { type: string }).type, "set_brightness");
  assert.equal((c.sent[0]!.inner as unknown as { brightness: number }).brightness, 0.25);
  el.remove();
});

test("setMemberBrightness reports the gateway's refusal and a member that did not apply it", async () => {
  const send = (r: MeshResultInfo) => ({ meshSend: async () => r });
  await setMemberBrightness(send({ members: [{ node: 5, status: "MESH_MEMBER_OK" }] }), 5, 2); // clamped, fine
  await assert.rejects(setMemberBrightness(send({ error: "MESH_SEND_LOCKED" }), 5, 0.5), /cannot control the mesh/);
  await assert.rejects(setMemberBrightness(send({ members: [{ node: 5, status: "MESH_MEMBER_MISSING" }] }), 5, 0.5), /did not answer/);
  await assert.rejects(setMemberBrightness(send({ members: [{ node: 5, status: 2 }] }), 5, 0.5), /refused/);
});

test("the gateway's MEMBER_TOO_OLD refusal reads as a sentence", () => {
  assert.match(meshAdminError({ error: "MESH_ADMIN_MEMBER_TOO_OLD" }) ?? "", /bootloader is too old.*USB/);
  assert.match(meshAdminError({ error: 12 }) ?? "", /bootloader is too old/);
});
