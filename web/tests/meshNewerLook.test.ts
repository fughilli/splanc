/** A lamp that was away for the group's last change gets it from a lamp that has it. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { deviceEvents } from "../src/store/deviceEvents";
import { backgroundAskDue, IN_USE_MS, MAX_TRIES, MeshNewerLook, OWN_WAIT_MS, PASS_ON_MS, SETTLE_MS, TRY_AGAIN_MS, UNUSED_EVERY_MS, type LookClient, type LookPeer } from "../src/store/meshNewerLook";
import { MemoryMeshBackend, meshStore } from "../src/store/meshStore";

let meshId = 0;
let t = 0;
beforeEach(async () => {
  meshStore.setBackend(new MemoryMeshBackend());
  meshId = (await meshStore.create("Home")).meshId;
  for (const [deviceId, node] of [["dev-a", 1], ["dev-b", 2]] as const) {
    await meshStore.putMember(meshId, { deviceId, label: deviceId, node, keyHash: `0${node}` });
    await deviceEvents.clear(deviceId);
  }
  t = 1_000_000;
});

/** `after`: ms of the second connection until the look arrives; null: never. */
function lamps(after: number | null, o: { own?: boolean; reachable?: boolean; unlocks?: boolean; losesPeerAt?: number } = {}) {
  const s = { behind: true, asked: 0, usedAt: null as number | null, own: o.own ?? false, id: "AAAA", at: () => 5, opened: [] as string[], closed: 0, unlocked: 0, openedAt: 0 };
  const state = () => {
    if (after !== null && s.unlocked && t - s.openedAt >= after) s.behind = false;
    return {
      on: true, member: true, node: 1, meshId,
      members: [{ node: 1 }, { node: 2, lanIpv4: btoa("\xc0\x00\x02\x07") }],
      ...(s.behind ? { newerLook: { node: 2, id: s.id, atS: s.at(), own: s.own } } : {}),
    };
  };
  const client = { isConnected: true, get meshState() { return state(); }, async getMesh() { s.asked++; return state(); } };
  const look = new MeshNewerLook(
    (dev) => {
      if (o.reachable === false) return null;
      s.opened.push(dev.wssUrl);
      s.openedAt = t;
      return {
        client: { get isConnected() { return o.losesPeerAt === undefined || t - s.openedAt < o.losesPeerAt; } },
        close: () => void s.closed++,
      } as unknown as LookPeer;
    },
    () => t,
    async (ms) => void (t += ms),
    async () => {
      if (o.unlocks === false) return false;
      s.unlocked++;
      return true;
    },
    () => s.usedAt ?? t,
  );
  look.use(client as unknown as LookClient);
  return { look, s, client };
}
const events = () => deviceEvents.list("dev-a");

test("left alone until it has lasted; then the lamp that has the look passes it on", async () => {
  const { look, s } = lamps(60_000);
  await look.tick();
  t += SETTLE_MS - 1;
  await look.tick();
  assert.deepEqual(s.opened, []);
  t += 1;
  await look.tick();
  assert.deepEqual(s.opened, ["wss://192.0.2.7/ws"]);
  assert.equal(s.behind, false);
  assert.equal(s.closed, 1);
  assert.deepEqual(await events(), []);
});

test("it doesn't arrive: the connection is given back, Events say so, tried again later", async () => {
  const { look, s } = lamps(null);
  await look.tick();
  t += SETTLE_MS;
  const from = t;
  await look.tick();
  assert.ok(t - from >= PASS_ON_MS && t - from < PASS_ON_MS + 10_000);
  assert.equal(s.closed, 1);
  assert.equal((await events()).length, 1);
  await look.tick();
  assert.equal(s.opened.length, 1);
  t = from + TRY_AGAIN_MS;
  await look.tick();
  assert.equal(s.opened.length, 2);
  s.behind = false;
  await look.tick();
  assert.deepEqual(await events(), []);
});

test("a lamp that shows an effect of its own isn't asked", async () => {
  const { look, s } = lamps(0, { own: true });
  await look.tick();
  t += SETTLE_MS;
  await look.tick();
  assert.deepEqual(await events(), []);
  t += OWN_WAIT_MS;
  await look.tick();
  assert.deepEqual(s.opened, []);
  assert.equal((await events()).length, 1);
  s.own = false; // another lamp is named
  await look.tick();
  assert.equal(s.opened.length, 1);
  assert.deepEqual(await events(), []);
});

for (const [what, o] of [["not reachable", { reachable: false }], ["refuses", { unlocks: false }], ["taken by someone else", { losesPeerAt: 20_000 }]] as const) {
  test(`the other lamp is ${what}: no second try at once, Events say so`, async () => {
    const { look, s } = lamps(null, o);
    await look.tick();
    t += SETTLE_MS;
    await look.tick();
    assert.equal((await events()).length, 1);
    assert.equal(s.closed, s.opened.length);
    await look.tick();
    assert.ok(s.opened.length <= 1);
  });
}

test("a mesh this app doesn't administer is left alone", async () => {
  const { look, s } = lamps(0);
  meshStore.setBackend(new MemoryMeshBackend());
  await look.tick();
  t += SETTLE_MS;
  await look.tick();
  assert.deepEqual(s.opened, []);
});

test("the lamp was disconnected meanwhile: the other connection is given back at once", async () => {
  const { look, s, client } = lamps(null);
  await look.tick();
  t += SETTLE_MS;
  const from = t;
  const done = look.tick();
  client.isConnected = false;
  await done;
  assert.ok(t - from < PASS_ON_MS);
  assert.equal(s.closed, s.opened.length);
  assert.deepEqual(await events(), []);
});

test("two lamps give the same look different times: neither the wait nor the try starts afresh", async () => {
  const { look, s } = lamps(60_000);
  let n = 0;
  s.at = () => (n++ % 2 ? 476 : 225);
  await look.tick();
  t += SETTLE_MS / 2;
  await look.tick();
  t += SETTLE_MS / 2;
  await look.tick();
  assert.equal(s.opened.length, 1, "asked once it had lasted");
  assert.equal(s.behind, false, "and waited until it had arrived");
  assert.deepEqual(await events(), []);
});

test("after a failed try, the other lamp's earlier time is no new change; a later one is", async () => {
  const { look, s } = lamps(null);
  let at = 476;
  s.at = () => at;
  await look.tick();
  t += SETTLE_MS;
  await look.tick();
  assert.equal(s.opened.length, 1);
  at = 225;
  await look.tick();
  at = 476;
  await look.tick();
  assert.equal(s.opened.length, 1);
  at = 900;
  await look.tick();
  assert.equal(s.opened.length, 2);
});

test("a lamp that never sends it on isn't asked for ever; a newer change is", async () => {
  const { look, s } = lamps(null);
  let at = 5;
  s.at = () => at;
  await look.tick();
  t += SETTLE_MS;
  for (let i = 0; i < 5; i++) {
    await look.tick();
    t += TRY_AGAIN_MS;
  }
  assert.equal(s.opened.length, MAX_TRIES);
  at = 900;
  await look.tick();
  assert.equal(s.opened.length, MAX_TRIES + 1);
});

test("an app nobody uses leaves the lamp free for others", async () => {
  const { look, s } = lamps(60_000);
  s.behind = false;
  s.usedAt = t;
  const end = t + UNUSED_EVERY_MS;
  let last = 0;
  for (; t < end; t += 10_000) {
    const n = s.asked;
    await look.tick();
    if (s.asked > n) last = t;
  }
  // Used: asked at every tick. Then quiet, so that the lamp counts as unused after 15 s.
  assert.ok(last - s.usedAt < 15_000);
  // Still looked after: a missed look is found, waited for at every tick and passed on.
  s.behind = true;
  for (const to = t + SETTLE_MS + 30_000; t < to; t += 10_000) await look.tick();
  assert.equal(s.opened.length, 1);
  assert.equal(s.behind, false);
});

test("a page's background questions stop when nobody uses the app, and go on at the next touch", () => {
  const used = 1_000_000;
  assert.ok(backgroundAskDue(used + IN_USE_MS - 1, used, used + IN_USE_MS - 2_000));
  assert.ok(!backgroundAskDue(used + IN_USE_MS, used, used + IN_USE_MS - 2_000));
  assert.ok(!backgroundAskDue(used + UNUSED_EVERY_MS, used, used + IN_USE_MS));
  assert.ok(backgroundAskDue(used + IN_USE_MS + UNUSED_EVERY_MS, used, used + IN_USE_MS));
  assert.ok(backgroundAskDue(used + 60_000, used + 59_000, used + IN_USE_MS));
});
