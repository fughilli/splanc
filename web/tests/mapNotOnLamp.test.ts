/**
 * The map page says lastingly that the lamp doesn't have the map (store/mapNotOnLamp.ts,
 * ui/screens/mapDetail.ts): the reason, "Send again", and gone once the lamp has confirmed.
 * The real page over a fake DOM; the lamp and the library read are scripted.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { generateFixture } from "../src/effects/fixtures";
import { RequestTimeoutError, ServerErrorReply, SocketClosedError } from "../src/net/client";
import { mapNotOnLamp, mapSendReason } from "../src/store/mapNotOnLamp";
import type { StoredMap } from "../src/store/mapStore";
import type { Router } from "../src/ui/app/router";
import { asFake, type FakeDomHandle, type FakeElement, fire, installFakeDom, textOf } from "./fakeDom";

let dom: FakeDomHandle;
let MapDetailScreen: typeof import("../src/ui/screens/mapDetail").MapDetailScreen;
let appState: typeof import("../src/ui/app/state").appState;
let deviceMaps: typeof import("../src/ui/screens/deviceMapCard").deviceMaps;
let deviceStore: typeof import("../src/store/deviceStore").deviceStore;
let mapStore: typeof import("../src/store/mapStore").mapStore;

before(async () => {
  dom = installFakeDom();
  ({ MapDetailScreen } = await import("../src/ui/screens/mapDetail"));
  ({ appState } = await import("../src/ui/app/state"));
  ({ deviceMaps } = await import("../src/ui/screens/deviceMapCard"));
  ({ deviceStore } = await import("../src/store/deviceStore"));
  ({ mapStore } = await import("../src/store/mapStore"));
});
after(() => dom.uninstall());

const map = generateFixture("ring", { count: 12, seed: 1, jitterFrac: 0 });
const TOO_BIG = new ServerErrorReply("map_too_large", "upload exceeds this player's storage arena");

class Lamp {
  isConnected = true;
  welcome = { mac: "AA:BB:CC:00:11:22", features: [] };
  sent = 0;
  /** What the next uploads end with, in order; then the lamp takes the map. */
  constructor(readonly fails: Error[] = []) {}
  submitMap(): Promise<unknown> {
    this.sent++;
    const e = this.fails.shift();
    return e ? Promise.reject(e) : Promise.resolve({ type: "result_ready", mapId: map.mapId });
  }
}

const turns = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

async function openPage(lamp: Lamp | null): Promise<{ note: FakeElement; again: () => Promise<void>; close: () => void }> {
  appState.client = lamp as unknown as typeof appState.client;
  const screen = MapDetailScreen({ navigate: () => undefined } as unknown as Router, "m1");
  document.body.appendChild(screen.el);
  screen.onMount?.();
  await turns();
  const note = asFake(screen.el).querySelector(".detail-unsent")!;
  return {
    note,
    again: async () => {
      fire(note.querySelector("button")!, "click");
      await turns();
    },
    close: () => {
      screen.onUnmount?.();
      screen.el.remove();
      appState.client = null;
    },
  };
}

const saved = (over: Partial<StoredMap> = {}): StoredMap =>
  ({ id: "m1", name: "Ring", map, rmsReprojPx: 0.3, updatedAt: new Date(0).toISOString(), ...over }) as unknown as StoredMap;

beforeEach(() => {
  localStorage.clear();
  document.querySelectorAll(".k-toast").forEach((t) => t.remove());
  (mapStore as unknown as { get: () => Promise<StoredMap> }).get = () => Promise.resolve(saved());
});

const send = async (lamp: Lamp | null, fresh = true): Promise<void> =>
  mapNotOnLamp.record("m1", await mapNotOnLamp.trySend(lamp, map, fresh));

for (const [what, lamp, reason] of [
  ["refused", () => new Lamp([TOO_BIG]), "The map is too big for it."],
  ["cut off", () => new Lamp([new SocketClosedError()]), "The connection was lost while the map was being sent."],
  ["offline", () => null, "It wasn't connected."],
] as const) {
  test(`${what}: the map page says so until the lamp has confirmed the map`, async () => {
    await send(lamp());
    const next = new Lamp([TOO_BIG]);
    const page = await openPage(next);
    try {
      assert.equal(page.note.hidden, false);
      assert.equal(textOf(page.note.querySelector("p")!), `The lamp doesn't have this map yet. ${reason}`);
      await page.again();
      assert.equal(next.sent, 1);
      assert.equal(page.note.hidden, false, "refused again: still there");
      assert.match(textOf(page.note), /too big/);
      await page.again();
      assert.equal(next.sent, 2);
      assert.equal(page.note.hidden, true, "confirmed: gone");
    } finally {
      page.close();
    }
    const later = await openPage(next);
    assert.equal(later.note.hidden, true, "and it stays gone");
    later.close();
  });
}

test("the page's own Push says it on the same line, not in a toast", async () => {
  const lamp = new Lamp([TOO_BIG]);
  const page = await openPage(lamp);
  try {
    assert.equal(page.note.hidden, true, "nothing to say about a map that was never refused");
    const push = [...document.querySelectorAll("button")].find((b) => textOf(b as never).includes("Push"))!;
    fire(asFake(push), "click");
    await turns();
    assert.equal(page.note.hidden, false);
    assert.match(textOf(page.note), /doesn't have this map yet\. The map is too big for it\./);
    assert.equal(document.querySelectorAll(".k-toast").length, 0);
  } finally {
    page.close();
  }
});

test("one send at a time: the button waits for the lamp's answer", async () => {
  await send(null);
  const lamp = new Lamp();
  let answer!: () => void;
  lamp.submitMap = () => {
    lamp.sent++;
    return new Promise((r) => (answer = () => r({})));
  };
  const page = await openPage(lamp);
  try {
    await page.again();
    assert.match(textOf(page.note), /Sending the map to the lamp/);
    assert.equal((page.note.querySelector("button") as unknown as HTMLButtonElement).disabled, true);
    await page.again();
    assert.equal(lamp.sent, 1);
    answer();
    await turns();
    assert.equal(page.note.hidden, true);
  } finally {
    page.close();
  }
});

test("a cut-off upload the lamp got after all: the lamp is asked, and the line goes", async () => {
  const asked: unknown[] = [];
  let holds = "another map";
  const real = deviceMaps.probe;
  (deviceMaps as unknown as { probe: unknown }).probe = (c: unknown) => {
    asked.push(c);
    return Promise.resolve({ kind: "saved", info: { mapId: holds } });
  };
  try {
    await send(new Lamp([new SocketClosedError()]));
    let page = await openPage(new Lamp());
    assert.equal(asked.length, 1);
    assert.equal(page.note.hidden, false, "it holds another map");
    page.close();
    holds = map.mapId;
    page = await openPage(new Lamp());
    assert.equal(page.note.hidden, true);
    page.close();
    // A merged scan keeps its map's id: the lamp's earlier version proves nothing.
    await send(new Lamp([new SocketClosedError()]), false);
    page = await openPage(new Lamp());
    assert.equal(asked.length, 2);
    assert.equal(page.note.hidden, false);
    page.close();
  } finally {
    deviceMaps.probe = real;
  }
});

test("the line is about the lamp the map was meant for", async () => {
  const active = deviceStore.activeId;
  let id: string | null = "a";
  deviceStore.activeId = () => id;
  try {
    await send(null);
    id = "b";
    assert.equal(mapNotOnLamp.get("m1"), null);
    await send(new Lamp());
    id = "a";
    assert.ok(mapNotOnLamp.get("m1"), "another lamp's answer doesn't count");
    await send(new Lamp());
    assert.equal(mapNotOnLamp.get("m1"), null);
  } finally {
    deviceStore.activeId = active;
  }
});

test("reasons in words; an unknown refusal keeps the lamp's own text", () => {
  assert.match(mapSendReason(new ServerErrorReply("storage_unavailable", "x")), /storage can't be read/);
  assert.equal(mapSendReason(new ServerErrorReply("odd", "no room today")), "It refused the map (odd: no room today).");
  assert.match(mapSendReason(new RequestTimeoutError("chunk_ack", 1000)), /didn't answer/);
});
