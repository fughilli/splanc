/**
 * The Mesh section for a lamp that was off while its mesh changed the key: it says so once the
 * lamp had a minute to catch up by itself, and "Remove from mesh" is there, also while the
 * lamp is still joining and the app's connection to it is locked.
 *
 * The real section against a scripted lamp. Fake DOM and node:test's mocked timers: no
 * network, no real sleeps.
 */

import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { installFakeDom, textOf } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_800_000_000_000 });
after(() => mock.timers.reset());

import type { MeshAdminOp, MeshAdminResultInfo, MeshStateInfo } from "../src/net/mesh";
import { keyEpochOlder } from "../src/net/meshAdmin";
import type { MeshAdminSigner } from "../src/net/meshKeys";
import { meshStore, type MeshRecord } from "../src/store/meshStore";
import { MeshSection, type MeshSectionClient } from "../src/ui/screens/meshSection";

const NODE = 0x3a41;
const TOKEN = new Uint8Array(16).fill(0x5a);
const HINT = /This lamp has an older mesh key\.\s*Remove it and add it again\./;

async function settle(rounds = 40): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r));
}

async function advance(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 500) {
    mock.timers.tick(Math.min(500, left));
    await settle(8);
  }
}

interface Lamp extends MeshSectionClient {
  state: MeshStateInfo;
  ops: string[];
  fails: boolean;
}

/** A lamp in mesh 77 that, like the firmware, lets go of its mesh only with its token or on a
 * connection unlocked with a grant. */
function lamp(state: MeshStateInfo, token: Uint8Array | null = TOKEN): Lamp {
  const l = {
    state: { on: true, node: NODE, meshId: 77, channel: 6, mode: 0, sync: 2, adminKey: true, siteSecret: true, deviceKey: new Uint8Array(65).fill(4), session: 0, meshS: 100, ...state } as MeshStateInfo,
    ops: [] as string[],
    fails: false,
    meshAll: false,
    welcome: null,
    setMeshAll(): void {},
    async getMesh(): Promise<MeshStateInfo> {
      if (l.fails) throw new Error("timed out waiting for mesh state");
      return { ...l.state };
    },
    async meshAdmin(op: MeshAdminOp): Promise<MeshAdminResultInfo> {
      if ("unlock" in op) {
        l.ops.push("unlock");
        l.state.session = 9;
        return { value: 9 };
      }
      if ("leave" in op) {
        const t = op.leave.provisionerToken;
        const right = !!t && !!token && t.every((b, i) => b === token[i]);
        l.ops.push(t ? "leave with token" : "leave");
        if (!right && !l.state.session) return { error: "MESH_ADMIN_LOCKED" };
        l.state = { on: false, member: false, phase: 0 };
      }
      return {};
    },
  };
  return l as unknown as Lamp;
}

const member = (keyEpoch: number): MeshStateInfo => ({ member: true, phase: 3, keyEpoch });
const joining: MeshStateInfo = { member: false, phase: 2, keyEpoch: 1, siteSecret: false };
const cantJoin: MeshStateInfo = { ...joining, siteSecret: true };
const STUCK = /Not in “Home” yet\. If this doesn't change, remove the lamp from the mesh and add it again\./;

/** `admin`: this app holds the mesh's admin key. `token`: the lamp's token it kept. */
async function open(l: Lamp, o: { admin?: boolean; token?: Uint8Array | null; keyEpoch?: number } = {}): Promise<{ el: HTMLElement; dropped: number[] }> {
  // Signs at once: WebCrypto's thread pool would make the waits below depend on the machine.
  const signer: MeshAdminSigner = { publicKey: new Uint8Array(65).fill(4), sign: async () => new Uint8Array(64) };
  const rec = { meshId: 77, name: "Home", role: "admin", createdAt: "", delegates: [], adminPublic: new Uint8Array(65).fill(4), keyEpoch: o.keyEpoch ?? 2, revVersion: 1, members: [], revoked: [] } as MeshRecord;
  const holds = o.admin !== false;
  const dropped: number[] = [];
  mock.method(meshStore, "list", async () => (holds ? [rec] : []));
  mock.method(meshStore, "get", async () => (holds ? rec : undefined));
  mock.method(meshStore, "signer", async () => signer);
  mock.method(meshStore, "delegation", async () => null);
  mock.method(meshStore, "provisionerToken", async () => o.token?.slice() ?? null);
  mock.method(meshStore, "dropFixtureToken", async () => undefined);
  mock.method(meshStore, "dropMember", async (_m: number, node: number) => (dropped.push(node), rec));
  const el = MeshSection(l, { deviceId: "dev-1", deviceName: "Led Widget" });
  (dom.document.body as unknown as { append(n: unknown): void }).append(el);
  await settle();
  return { el, dropped };
}

const text = (el: HTMLElement): string => textOf(el as never);

function buttons(root: HTMLElement, label: string): HTMLButtonElement[] {
  return ([...root.querySelectorAll("button")] as HTMLButtonElement[]).filter((b) => textOf(b as never).trim() === label);
}

/** Press `label` in the section, then the dialog's `answer`. */
async function press(el: HTMLElement, label: string, answer: string): Promise<void> {
  const b = buttons(el, label);
  assert.equal(b.length, 1, `one "${label}"`);
  b[0]!.click();
  await settle();
  const dialog = document.querySelector(".k-confirm") as HTMLElement | null;
  assert.ok(dialog, "it asks first");
  buttons(dialog, answer)[0]!.click();
  await settle();
  await advance(1000);
}

test("which key number is older, also across the wrap from 255 to 1", () => {
  assert.equal(keyEpochOlder(1, 2), true);
  assert.equal(keyEpochOlder(2, 2), false);
  assert.equal(keyEpochOlder(3, 2), false, "the phone's record is the old one");
  assert.equal(keyEpochOlder(255, 1), true);
  assert.equal(keyEpochOlder(1, 255), false);
  assert.equal(keyEpochOlder(undefined, 2), false, "it doesn't say");
  assert.equal(keyEpochOlder(0, 2), false, "no key yet");
});

test("a lamp alone on an older key: said after a minute, then removed with its token", async () => {
  const l = lamp(member(1));
  const { el, dropped } = await open(l, { token: TOKEN });
  await advance(55_000);
  assert.doesNotMatch(text(el), HINT, "it may still catch up by itself");
  await advance(10_000);
  assert.match(text(el), HINT);
  await press(el, "Remove from mesh", "Cancel");
  assert.equal(l.state.on, true, "Cancel changes nothing");
  await press(el, "Remove from mesh", "Remove");
  assert.equal(l.state.on, false);
  assert.ok(l.ops.includes("leave with token"));
  assert.deepEqual(dropped, [NODE]);
  await advance(3500);
  assert.match(text(el), /Add to “Home”/, "adding it again is the next step");
  el.remove();
});

test("no hint: the same key, a newer one, or other lamps in sight", async () => {
  const peer = { node: 0x7c02, sync: 2, rssi: -44, seenMsAgo: 400 };
  for (const state of [member(2), member(3), { ...member(1), members: [peer] }]) {
    const { el } = await open(lamp(state));
    await advance(70_000);
    assert.doesNotMatch(text(el), HINT);
    el.remove();
    await advance(3500);
  }
});

test("a phone without the mesh's key gets no hint and no removal", async () => {
  const { el } = await open(lamp(member(1)), { admin: false });
  await advance(70_000);
  assert.doesNotMatch(text(el), HINT);
  assert.equal(buttons(el, "Remove from mesh").length, 0);
  el.remove();
  await advance(3500);
});

test("the minute starts again when the lamp stops answering, not when the sheet is drawn again", async () => {
  const l = lamp(member(1));
  const first = await open(l);
  await advance(40_000);
  first.el.remove();
  const again = await open(l);
  await advance(25_000);
  assert.match(text(again.el), HINT, "a re-rendered sheet keeps the time");
  l.fails = true;
  await advance(3500);
  l.fails = false;
  await advance(30_000);
  assert.doesNotMatch(text(again.el), HINT, "it may have restarted");
  await advance(35_000);
  assert.match(text(again.el), HINT);
  again.el.remove();
  await advance(3500);
});

test("still joining: removed with the token, without unlocking", async () => {
  const l = lamp(joining);
  const { el, dropped } = await open(l, { token: TOKEN });
  await press(el, "Remove from mesh", "Remove");
  assert.equal(l.state.on, false);
  assert.deepEqual(l.ops, ["leave with token"]);
  assert.deepEqual(dropped, [NODE]);
  el.remove();
  await advance(3500);
});

test("still joining, no token or an old one: unlocks with the admin key first", async () => {
  for (const token of [null, new Uint8Array(16).fill(1)]) {
    const l = lamp(joining);
    const { el } = await open(l, { token });
    assert.deepEqual(l.ops, [], "the connection is locked until then");
    await press(el, "Remove from mesh", "Remove");
    assert.equal(l.state.on, false);
    assert.deepEqual(l.ops, [token ? "leave with token" : "leave", "unlock", "leave"]);
    el.remove();
    await advance(3500);
  }
});

test("still joining, another phone's mesh: only with the lamp's own token", async () => {
  const l = lamp(joining);
  const none = await open(l, { admin: false });
  assert.equal(none.el.querySelectorAll("button").length, 0);
  none.el.remove();
  await advance(3500);
  const held = await open(l, { admin: false, token: TOKEN });
  await press(held.el, "Take it out of this mesh", "Take it out");
  assert.equal(l.state.on, false);
  held.el.remove();
  await advance(3500);
});

test("doesn't get in, and nobody has to approve it: said after a minute, then removed", async () => {
  const l = lamp(cantJoin);
  const { el } = await open(l, { token: TOKEN });
  assert.match(text(el), /Joining “Home”…/);
  await advance(55_000);
  assert.doesNotMatch(text(el), STUCK, "a normal join passes through this");
  await advance(10_000);
  assert.match(text(el), STUCK);
  assert.doesNotMatch(text(el), /Waiting to be admitted/);
  assert.equal(el.querySelectorAll("button").length, 1, "removing it is the only action");
  await press(el, "Remove from mesh", "Remove");
  assert.equal(l.state.on, false);
  el.remove();
  await advance(3500);
});

test("the line goes as soon as the lamp is in, or looks for its mesh again", async () => {
  for (const next of [member(2), { ...cantJoin, phase: 1 }]) {
    const l = lamp(cantJoin);
    const { el } = await open(l);
    await advance(65_000);
    assert.match(text(el), STUCK);
    Object.assign(l.state, next);
    await advance(3500);
    assert.doesNotMatch(text(el), STUCK);
    Object.assign(l.state, cantJoin);
    await advance(30_000);
    assert.doesNotMatch(text(el), STUCK, "and the minute starts again");
    el.remove();
    await advance(3500);
  }
});

test("a lamp someone has to let in, or one joining an open mesh, never gets that line", async () => {
  for (const [state, line] of [[joining, /Waiting to be admitted to “Home”/], [{ ...cantJoin, discovering: true }, /Joining an open mesh nearby/]] as const) {
    const { el } = await open(lamp(state));
    await advance(70_000);
    assert.match(text(el), line);
    assert.doesNotMatch(text(el), STUCK);
    el.remove();
    await advance(3500);
  }
});

test("no key for its mesh here: the way out is shown, not a \"remove it\" this app can't do", async () => {
  const { el } = await open(lamp({ ...cantJoin, adminKey: true }), { admin: false, token: null });
  await advance(70_000);
  assert.doesNotMatch(text(el), /remove the lamp from the mesh/);
  assert.match(text(el), /update this fixture first/);
  el.remove();
  await advance(3500);
});
