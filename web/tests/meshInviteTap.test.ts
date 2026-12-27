/**
 * Pressing Join in the Mesh section when the row on the screen is old (the phone was in a
 * pocket) or the mesh has not heard the fixture lately: a fixture honours a nonce for 3 to 4
 * minutes and drops an invite with an older one without a word (issue #1814).
 *
 * The real section against a scripted gateway. Fake DOM and node:test's mocked timers: no
 * network, no real sleeps.
 */

import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { installFakeDom, textOf } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_800_000_000_000 });
after(() => mock.timers.reset());

import type { MeshAdminOp, MeshAdminResultInfo, MeshNearbyInfo, MeshStateInfo } from "../src/net/mesh";
import type { MeshAdminSigner } from "../src/net/meshKeys";
import { meshStore, type MeshRecord } from "../src/store/meshStore";
import { CHECK_FOR_MS } from "../src/ui/screens/meshModel";
import { MeshSection, type MeshSectionClient } from "../src/ui/screens/meshSection";

const LAMP = 0x52c7;
const lamp = (nonce: number): MeshNearbyInfo => ({ node: LAMP, keyHash: new Uint8Array(8).fill(3), nonce, firmware: 0x011400, rssi: -52, via: 2, invitable: true });
/** Heard, but not lately enough to invite: listed without its key hash. */
const waiting = (): MeshNearbyInfo => ({ node: LAMP, firmware: 0x011400, rssi: -52, via: 2, invitable: true });

async function settle(rounds = 40): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r));
}

async function advance(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 500) {
    mock.timers.tick(Math.min(500, left));
    await settle(8);
  }
}

interface Gateway extends MeshSectionClient {
  nearby: MeshNearbyInfo[];
  /** The nonce of each invite that came. */
  invited: number[];
  /** Answer an invite with this nonce. */
  answer: (nonce: number) => MeshAdminResultInfo;
  /** False: firmware that does not say how its invites go. */
  tells: boolean;
}

function gateway(nearby: MeshNearbyInfo[]): Gateway {
  let state = 0;
  const g = {
    nearby,
    invited: [] as number[],
    answer: (_nonce: number): MeshAdminResultInfo => ({}),
    tells: true,
    meshAll: false,
    welcome: null,
    setMeshAll(): void {},
    async getMesh(): Promise<MeshStateInfo> {
      return {
        on: true, member: true, phase: 3, sync: 2, node: 1, meshId: 77, channel: 6, mode: 0, session: 9,
        adminKey: new Uint8Array(65).fill(4), nearby: g.nearby,
        ...(g.tells && state ? { invites: [{ node: LAMP, state, ageS: 0 }] } : {}),
      } as unknown as MeshStateInfo;
    },
    async meshAdmin(op: MeshAdminOp): Promise<MeshAdminResultInfo> {
      if (!("invite" in op)) return {};
      g.invited.push(op.invite.nonce);
      const r = g.answer(op.invite.nonce);
      if (!r.error) state = 1;
      return r;
    },
  };
  return g as unknown as Gateway;
}

async function open(g: Gateway): Promise<HTMLElement> {
  // Signs at once: WebCrypto's thread pool would make the waits below depend on the machine.
  const signer: MeshAdminSigner = { publicKey: new Uint8Array(65).fill(4), sign: async () => new Uint8Array(64) };
  const rec = { meshId: 77, name: "Home", role: "admin", createdAt: "", delegates: [], adminPublic: new Uint8Array(65).fill(4), keyEpoch: 1, revVersion: 0, members: [], revoked: [] } as MeshRecord;
  mock.method(meshStore, "list", async () => [rec]);
  mock.method(meshStore, "signer", async () => signer);
  const el = MeshSection(g, { deviceId: "dev-1", deviceName: "Led Widget" });
  (dom.document.body as unknown as { append(n: unknown): void }).append(el);
  await settle();
  return el;
}

function row(el: HTMLElement): { text: string; button: HTMLButtonElement | null } {
  const r = el.querySelector(".mesh-nearby-row");
  assert.ok(r, "the fixture has a row");
  return { text: textOf(r as never), button: r.querySelector("button") };
}

async function press(el: HTMLElement): Promise<void> {
  const b = row(el).button;
  assert.ok(b && !b.disabled, "Join can be pressed");
  b.click();
  await settle();
}

const STALE: MeshAdminResultInfo = { error: "MESH_ADMIN_STALE_NONCE" };

test("Join signs the fixture's entry of now, not the one on the screen", async () => {
  const g = gateway([lamp(1)]);
  const el = await open(g);
  // The phone was in a pocket: the gateway has a newer nonce, the row was not drawn again.
  g.nearby = [lamp(6)];
  await press(el);
  assert.deepEqual(g.invited, [6]);
  assert.match(row(el).text, /Asking it to join/);
  el.remove();
});

test("an invite refused for its old nonce: the lamp is checked again and asked once more", async () => {
  const g = gateway([lamp(1)]);
  g.answer = (n) => (n === 1 ? STALE : {});
  const el = await open(g);
  g.invited.length = 0;
  const b = row(el).button!;
  // The gateway refuses it, and lists the lamp as one it has to hear again first.
  g.answer = (n) => {
    g.nearby = [waiting()];
    return n === 1 ? STALE : {};
  };
  b.click();
  await settle();
  assert.deepEqual(g.invited, [1]);
  assert.match(row(el).text, /Checking the lamp again/);
  assert.ok(row(el).button!.disabled);
  await advance(9_000);
  assert.deepEqual(g.invited, [1], "not asked before the lamp is heard");
  g.nearby = [lamp(2)];
  await advance(3_500);
  assert.deepEqual(g.invited, [1, 2]);
  assert.match(row(el).text, /Asking it to join/);
  el.remove();
});

test("refused again, or not heard in time: it says so, and does not go on by itself", async () => {
  const g = gateway([lamp(1)]);
  g.answer = () => STALE;
  const el = await open(g);
  await press(el);
  g.nearby = [lamp(2)];
  await advance(4_000);
  assert.deepEqual(g.invited, [1, 2]);
  assert.match(row(el).text, /didn't join yet/);
  g.nearby = [lamp(3)];
  await advance(10_000);
  assert.deepEqual(g.invited, [1, 2], "asked again only when the owner says so");
  // Try again works.
  g.answer = () => ({});
  await press(el);
  assert.deepEqual(g.invited, [1, 2, 3]);
  el.remove();

  // Never heard again: pressed while the mesh does not list it any more.
  const h = gateway([lamp(1)]);
  const el2 = await open(h);
  h.nearby = [];
  await press(el2);
  assert.deepEqual(h.invited, []);
  assert.match(row(el2).text, /Checking the lamp again/);
  await advance(CHECK_FOR_MS + 4_000);
  assert.match(row(el2).text, /didn't join yet/);
  // Heard, but it still has not said a new nonce.
  h.nearby = [waiting()];
  await advance(3_500);
  assert.match(row(el2).text, /didn't answer just now/);
  assert.ok(row(el2).button!.disabled);
  el2.remove();
});

test("a fixture that can't be invited yet waits calmly, and older firmware works as before", async () => {
  const g = gateway([waiting()]);
  const el = await open(g);
  assert.match(row(el).text, /Checking on it\. You can add it in a moment/);
  assert.ok(row(el).button!.disabled);
  assert.doesNotMatch(row(el).text, /nonce|key|expired|stale/i);
  g.nearby = [lamp(4)];
  await advance(3_500);
  assert.ok(!row(el).button!.disabled);
  g.tells = false;
  await press(el);
  assert.deepEqual(g.invited, [4]);
  assert.match(row(el).text, /Asking it to join/);
  el.remove();
});
