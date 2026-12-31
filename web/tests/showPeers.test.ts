/** Show Mode's other lamps are kept at what the show plays (ui/screens/showPeers.ts). */
import assert from "node:assert/strict";
import { test } from "node:test";

import { otherFixtures, type OtherLamp } from "../src/ui/screens/showFixtures";
import { ShowPeers, type PeerClient, type PeerDeck } from "../src/ui/screens/showPeers";

function lamp(features = ["crossfade", "time_base"]) {
  const log: string[] = [];
  const l = {
    log,
    up: true,
    fail: false,
    changed: () => {},
    closed: false,
    client: {
      get isConnected() {
        return l.up;
      },
      welcome: { features },
      submitEffect: async (id: string, code: Uint8Array, _activate: boolean, deck: number) => {
        await null;
        if (l.fail) throw new Error("refused");
        log.push(`submit ${deck} ${id} ${code.length}`);
      },
      setEffect: async (id: string, deck: number) => void log.push(`set ${deck} ${id || "-"}`),
      sendCrossfade: (p: number, m: number) => (log.push(`fader ${p} ${m}`), true),
      syncClock: async () => ({ offsetMs: 1000, rttMs: 4 }),
      setTimeBase: async (e: number) => void log.push(`base ${e}`),
      live: {
        setUniform: () => {},
        setUniforms: (v: { slot: number; value: number[] }[], o: { deck: number }) =>
          void log.push(`values ${o.deck} ${v.map((x) => `${x.slot}=${x.value}`).join(" ")}`),
        commit: (deck: number) => void log.push(`commit ${deck}`),
      },
    } as unknown as PeerClient,
  };
  return l;
}

const fx = (id: string, playing = true): PeerDeck => ({ effectId: id, source: `src ${id}`, playing });
const settle = () => new Promise<void>((r) => setTimeout(r, 5));

function rig(names: string[]) {
  const lamps = new Map(names.map((n) => [n, lamp()]));
  const timers: (() => void)[] = [];
  const grouped = { on: false };
  let t = 0;
  const show = new ShowPeers({
    open: (key, changed) => {
      const l = lamps.get(key)!;
      l.changed = changed;
      return { client: l.client, close: () => void (l.closed = true) };
    },
    compile: async (s) => new Uint8Array(s.length),
    beforeSend: async (c, code) => {
      if (!grouped.on) return;
      [...lamps.values()].find((l) => l.client === c)!.log.push(`groups for ${code.length} B`);
    },
    onChange: () => {},
    now: () => t,
    setTimer: (fn) => timers.push(fn),
  });
  const take = (n: string) => lamps.get(n)!.log.splice(0);
  return { show, lamps, timers, grouped, take, pass: (ms: number) => void (t += ms) };
}

test("a lamp that joins gets the fader, both decks, their values and the show's clock", async () => {
  const { show, take } = rig(["a"]);
  show.hold(false);
  show.setDeck(0, fx("red"));
  show.setDeck(1, fx("blue"));
  show.setValues(0, [{ slot: 3, value: [0.5] }]);
  show.setFader(0.25, 1);
  show.setOrigin(500);
  show.setLamps(["a"]);
  await settle();
  assert.deepEqual(take("a"), ["fader 0.25 1", "submit 1 blue 8", "submit 0 red 7", "values 0 3=0.5", "base 1500"]);
  assert.equal(show.state("a"), "on");
});

test("each lamp gets its own LED groups before the effect that asks for them", async () => {
  const { show, grouped, take } = rig(["a", "b"]);
  grouped.on = true;
  show.hold(false);
  show.setDeck(0, fx("red"));
  show.setLamps(["a", "b"]);
  await settle();
  for (const l of ["a", "b"]) {
    assert.deepEqual(take(l).filter((x) => /groups|submit/.test(x)), ["groups for 7 B", "submit 0 red 7"]);
  }
});

test("nothing is sent before the show is known", async () => {
  const { show, take } = rig(["a"]);
  show.setLamps(["a"]);
  show.setDeck(0, fx("red"));
  show.setFader(1, 0);
  await settle();
  assert.deepEqual(take("a"), []);
  assert.equal(show.client("a"), null);
});

test("changes reach every lamp; only values that moved are sent", async () => {
  const { show, take } = rig(["a", "b"]);
  show.hold(false);
  show.setDeck(0, fx("red"));
  show.setLamps(["a", "b"]);
  await settle();
  take("a");
  take("b");
  show.setValues(0, [{ slot: 0, value: [1] }, { slot: 1, value: [2] }]);
  show.setValues(0, [{ slot: 0, value: [1] }, { slot: 1, value: [3] }]);
  show.commit(0);
  show.setFader(0.5, 0);
  for (const l of ["a", "b"]) assert.deepEqual(take(l), ["values 0 0=1 1=2", "values 0 1=3", "commit 0", "fader 0.5 0"]);
});

test("pause takes the effect off, play brings the loaded one back with its values", async () => {
  const { show, take } = rig(["a"]);
  show.hold(false);
  show.setDeck(0, fx("red"));
  show.setValues(0, [{ slot: 0, value: [1] }]);
  show.setLamps(["a"]);
  await settle();
  take("a");
  show.setDeck(0, fx("red", false));
  await settle();
  assert.deepEqual(take("a").filter((x) => !x.startsWith("fader")), ["set 0 -"]);
  show.setDeck(0, fx("red"));
  await settle();
  assert.deepEqual(take("a").filter((x) => !x.startsWith("fader")), ["set 0 red", "values 0 0=1"]);
});

test("a lamp that comes back is brought to what the show plays now", async () => {
  const { show, lamps, take } = rig(["a", "b"]);
  show.hold(false);
  show.setDeck(0, fx("red"));
  show.setLamps(["a", "b"]);
  await settle();
  const a = lamps.get("a")!;
  a.up = false;
  a.changed();
  assert.equal(show.state("a"), "connecting");
  take("a");
  show.setDeck(0, fx("green"));
  await settle();
  assert.deepEqual(take("a"), []);
  assert.ok(take("b").includes("submit 0 green 9"));
  a.up = true;
  a.changed();
  await settle();
  assert.ok(take("a").includes("submit 0 green 9"));
  assert.equal(show.state("a"), "on");
});

test("a lamp that refuses is tried again and doesn't hold up the others", async () => {
  const { show, lamps, timers, take } = rig(["a", "b"]);
  lamps.get("a")!.fail = true;
  show.hold(false);
  show.setDeck(0, fx("red"));
  show.setLamps(["a", "b"]);
  await settle();
  assert.equal(show.state("a"), "failed");
  assert.equal(show.state("b"), "on");
  lamps.get("a")!.fail = false;
  take("a");
  timers.shift()!();
  await settle();
  assert.ok(take("a").includes("submit 0 red 7"));
  assert.equal(show.state("a"), "on");
});

test("the clock is set again only when it moved", async () => {
  const { show, take, pass } = rig(["a"]);
  show.hold(false);
  show.setOrigin(500);
  show.setLamps(["a"]);
  await settle();
  assert.ok(take("a").includes("base 1500"));
  pass(31_000);
  show.setOrigin(505);
  await settle();
  assert.ok(!take("a").some((x) => x.startsWith("base")));
  show.setOrigin(900);
  await settle();
  assert.ok(take("a").includes("base 1900"));
});

test("a lamp out of the show is let go", async () => {
  const { show, lamps } = rig(["a"]);
  show.hold(false);
  show.setLamps(["a"]);
  await settle();
  show.setLamps([]);
  assert.equal(lamps.get("a")!.closed, true);
  assert.equal(show.state("a"), null);
});

test("the other lamps are fixtures once: not the connected one, nor members of its mesh", () => {
  const l = (key: string, over: Partial<OtherLamp> = {}): OtherLamp => ({ key, name: key, deviceId: null, reachable: true, ...over });
  const lamps = [
    l("58:E6:C5:00:00:01"), l("58:E6:C5:00:12:34"), l("58:E6:C5:00:00:03"),
    l("58:E6:C5:00:00:04", { reachable: false }), l("58:E6:C5:00:00:05", { reachable: false }), l("dev-a", { deviceId: "dev-a" }),
  ];
  const got = otherFixtures(lamps, "58:E6:C5:00:00:01", "dev-a", [0x1234], ["58:E6:C5:00:00:03", "58:E6:C5:00:00:05"]);
  assert.deepEqual(got.map((f) => [f.lamp, f.on]), [["58:E6:C5:00:00:03", true], ["58:E6:C5:00:00:05", true]]);
});
