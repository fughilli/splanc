/**
 * Before the mesh changes its keys ("Block it for good…", "Revoke"), the app names the lamps that
 * don't answer and would miss the new keys (#2690). The real section against a scripted lamp.
 */

import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { installFakeDom, textOf } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_800_000_000_000 });
after(() => mock.timers.reset());

import type { MeshAdminOp, MeshAdminResultInfo, MeshStateInfo } from "../src/net/mesh";
import type { MeshAdminSigner } from "../src/net/meshKeys";
import { meshStore, type MeshRecord } from "../src/store/meshStore";
import { keyChangeWarning } from "../src/ui/screens/meshModel";
import { MeshSection, type MeshSectionClient } from "../src/ui/screens/meshSection";

const NODE = 0x3a41;
const TOKEN = new Uint8Array(16).fill(0x5a);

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
      } else if (!("unlock" in op)) l.ops.push(Object.keys(op)[0]!);
      return {};
    },
  };
  return l as unknown as Lamp;
}

/** `admin`: this app holds the mesh's admin key. `token`: the lamp's token it kept. */
async function open(l: Lamp, o: { admin?: boolean; token?: Uint8Array | null; keyEpoch?: number; members?: unknown[]; delegates?: unknown[] } = {}): Promise<{ el: HTMLElement; dropped: number[] }> {
  // Signs at once: WebCrypto's thread pool would make the waits below depend on the machine.
  const signer: MeshAdminSigner = { publicKey: new Uint8Array(65).fill(4), sign: async () => new Uint8Array(64) };
  const rec = { meshId: 77, name: "Home", role: "admin", createdAt: "", delegates: o.delegates ?? [], adminPublic: new Uint8Array(65).fill(4), keyEpoch: o.keyEpoch ?? 2, revVersion: 1, members: o.members ?? [], revoked: [] } as MeshRecord;
  const holds = o.admin !== false;
  const dropped: number[] = [];
  mock.method(meshStore, "list", async () => (holds ? [rec] : []));
  mock.method(meshStore, "get", async () => (holds ? rec : undefined));
  mock.method(meshStore, "signer", async () => signer);
  mock.method(meshStore, "delegation", async () => null);
  mock.method(meshStore, "provisionerToken", async () => o.token?.slice() ?? null);
  mock.method(meshStore, "dropFixtureToken", async () => undefined);
  mock.method(meshStore, "dropMember", async (_m: number, node: number) => (dropped.push(node), rec));
  document.body.replaceChildren(); // the sheets of the test before
  const el = MeshSection(l, { deviceId: "dev-1", deviceName: "Led Widget" });
  (dom.document.body as unknown as { append(n: unknown): void }).append(el);
  await settle();
  return { el, dropped };
}

const text = (el: HTMLElement): string => textOf(el as never);

function buttons(root: HTMLElement, label: string): HTMLButtonElement[] {
  return ([...root.querySelectorAll("button")] as HTMLButtonElement[]).filter((b) => textOf(b as never).trim() === label);
}

const key = new Uint8Array(32).fill(7);
const known = [
  { node: NODE, label: "Desk", keyHash: key },
  { node: 2, label: "Kitchen", keyHash: key },
  { node: 3, label: "Hall", keyHash: key },
  { node: 4, label: "Porch", keyHash: key },
];
const ana = [{ label: "Ana", keyHash: "aa", revoked: false }];
/** Kitchen answers, Hall was last heard 60 s ago, Porch isn't even in the mesh's list. */
const some = { member: true, phase: 3, keyEpoch: 2, session: 9, members: [{ node: 2, seenMsAgo: 500 }, { node: 3, seenMsAgo: 60_000 }] } as unknown as MeshStateInfo;
const all = { ...some, members: [2, 3, 4].map((node) => ({ node, seenMsAgo: 500 })) } as unknown as MeshStateInfo;

/** The question the app asks before it does anything. */
async function asked(root: HTMLElement, label: string): Promise<string> {
  buttons(root, label)[0]!.click();
  await settle();
  const dialog = document.querySelector(".k-confirm") as HTMLElement;
  const q = text(dialog);
  buttons(dialog, "Cancel")[0]!.click();
  await advance(1000);
  return q;
}

/** "Block it for good…" on lamp `name`'s own sheet. */
async function askedToBlock(el: HTMLElement, name: string): Promise<string> {
  const row = ([...el.querySelectorAll("button")] as HTMLButtonElement[]).find((b) => text(b).includes(name));
  assert.ok(row, `a row for ${name}`);
  row.click();
  await settle();
  return asked(document.body, "Block it for good…");
}

test("revoking: the lamps that don't answer are named, and nothing is done yet", async () => {
  const l = lamp(some);
  const { el } = await open(l, { members: known, delegates: ana });
  const before = [...l.ops];
  assert.match(await asked(el, "Revoke"), /Hall and Porch don't answer right now\. Switch them on first and wait a minute: a lamp that misses the new keys has to be removed from the mesh and added again\./);
  assert.deepEqual(l.ops, before, "the keys stay");
  el.remove();
});

test("blocking: the lamp to be blocked isn't among them", async () => {
  const { el } = await open(lamp(some), { members: known });
  const q = await askedToBlock(el, "Hall");
  assert.match(q, /Porch doesn't answer right now\. Switch it on first/);
  assert.doesNotMatch(q, /Hall and|Kitchen/);
  el.remove();
});

test("every lamp answers: no extra warning", async () => {
  const { el } = await open(lamp(all), { members: known, delegates: ana });
  assert.doesNotMatch(await asked(el, "Revoke"), /answer right now|added again/);
  assert.doesNotMatch(await askedToBlock(el, "Hall"), /answer right now|added again/);
  el.remove();
});

test("the connected lamp doesn't say: the app names nobody, but says what a missed change means", async () => {
  const l = lamp(all);
  const { el } = await open(l, { members: known, delegates: ana });
  l.fails = true;
  const q = await asked(el, "Revoke");
  assert.match(q, /A lamp that is off now misses the new keys/);
  assert.doesNotMatch(q, /Kitchen|Hall|Porch/);
  el.remove();
});

test("the open question follows the mesh: a lamp that is back is no longer named", async () => {
  const l = lamp(some);
  const { el } = await open(l, { members: known, delegates: ana });
  buttons(el, "Revoke")[0]!.click();
  await settle();
  const dialog = document.querySelector(".k-confirm") as HTMLElement;
  assert.match(text(dialog), /Hall and Porch don't answer/);
  l.state = { ...l.state, members: [2, 3].map((node) => ({ node, seenMsAgo: 500 })) } as unknown as MeshStateInfo;
  await advance(3500);
  assert.match(text(dialog), /Porch doesn't answer right now/);
  l.fails = true;
  await advance(3500);
  assert.match(text(dialog), /Porch doesn't answer right now/, "one missed answer changes nothing");
  l.fails = false;
  l.state = { ...l.state, members: [2, 3, 4].map((node) => ({ node, seenMsAgo: 500 })) } as unknown as MeshStateInfo;
  await advance(3500);
  assert.match(text(dialog), /Every lamp of this mesh answers now\./);
  assert.doesNotMatch(text(dialog), /right now/);
  buttons(dialog, "Cancel")[0]!.click();
  await advance(1000);
  el.remove();
});

test("many silent lamps: two names and how many more", () => {
  const four = keyChangeWarning(["Hall", "Porch", "Attic", "Shed"]);
  assert.match(four, /^Hall, Porch, Attic and Shed don't answer right now\./);
  assert.match(keyChangeWarning(["Hall", "Porch", "Attic", "Shed", "Bar", "Desk", "Loft"]), /^Hall, Porch and 5 more don't answer right now\./);
});
