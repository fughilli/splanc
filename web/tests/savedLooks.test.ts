/** Cleaning up saved looks (net/savedLooks.ts, ui/screens/savedLooksSheet.ts,
 * ui/screens/keypointStrip.ts): what is offered, what is removed, and a refused save. */

import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import { ServerErrorReply, type LedMapperClient } from "../src/net/client";
import { decodeClient, decodeServer, encodeClient, encodeServer } from "../src/net/proto";
import {
  lookKey,
  lookSetText,
  readSavedLooks,
  REMOVE_PAUSE_MS,
  removeLooks,
  unknownLooks,
  type SavedLooksMessage,
  type SavedLookSet,
} from "../src/net/savedLooks";
import { looksCleanUp } from "../src/net/meshResend";
import type { ClientMessage, ServerMessage } from "@ledmapper/protocol";
import { type FakeDomHandle, type FakeElement, asFake, fire, installFakeDom } from "./fakeDom";
import { settle } from "./deviceFakes";

let dom: FakeDomHandle;
let ui: typeof import("../src/ui/screens/savedLooksSheet");
let KeypointStrip: typeof import("../src/ui/screens/keypointStrip").KeypointStrip;
let library: { id: string }[] | Error = [];

before(async () => {
  dom = installFakeDom();
  const { effectStore } = await import("../src/store/effectStore");
  mock.method(effectStore, "list", async () => {
    if (library instanceof Error) throw library;
    return library;
  });
  ui = await import("../src/ui/screens/savedLooksSheet");
  ({ KeypointStrip } = await import("../src/ui/screens/keypointStrip"));
});
after(async () => {
  await new Promise((r) => setTimeout(r, 6000)); // sheets and toasts leave on timers
  mock.restoreAll();
  dom.uninstall();
});
beforeEach(() => {
  library = [{ id: "mine" }];
  const toasts = asFake(document.body).querySelectorAll(".k-toast-host"); // made once, then reused
  toasts.forEach((t) => t.replaceChildren());
  asFake(document.body).replaceChildren(...toasts);
});

const set = (key: number, count: number, looks: string[] = ["Warm"], inUse = false): SavedLookSet => ({ key, count, looks, inUse });

/** A lamp that lists two effects per page and removes two looks per request. */
class Lamp {
  welcome: { features: string[] } = { features: ["keypoints", "look_cleanup"] };
  isConnected = true;
  requests: number[][] = [];
  room = false;
  stuck = false;
  failNext = false;
  locked = false;
  saves = 0;
  constructor(public sets: SavedLookSet[]) {}
  async getSavedLooks(from: number): Promise<SavedLooksMessage> {
    if (this.locked) throw new ServerErrorReply("kiosk_locked", "owner only");
    const rest = this.sets.filter((s) => s.key > from).sort((a, b) => a.key - b.key);
    const page = rest.slice(0, 2);
    return { type: "saved_looks", sets: page, next: rest.length > 2 ? page[1]!.key : 0 };
  }
  async removeSavedLooks(keys: number[]): Promise<SavedLooksMessage> {
    this.requests.push(keys);
    if (this.locked) throw new ServerErrorReply("kiosk_locked", "owner only");
    let budget = this.stuck ? 0 : 2;
    let removed = 0;
    for (const s of this.sets) {
      if (!keys.includes(s.key) || s.inUse) continue;
      const n = Math.min(budget, s.count);
      s.count -= n;
      budget -= n;
      removed += n;
    }
    this.sets = this.sets.filter((s) => s.count > 0);
    if (removed > 0) this.room = true;
    if (this.failNext) {
      this.failNext = false;
      throw new Error("timed out");
    }
    const remaining = this.sets.filter((s) => keys.includes(s.key) && !s.inUse).reduce((n, s) => n + s.count, 0);
    return { type: "saved_looks", removed, remaining };
  }
  async listKeypoints(): Promise<unknown> {
    return { effectId: "mine", keypoints: [] };
  }
  async saveKeypoint(name: string): Promise<unknown> {
    this.saves++;
    if (!this.room) throw new ServerErrorReply("keypoint_no_space", "no room for another look");
    return { effectId: "mine", keypoints: [{ index: 0, name, stale: false }] };
  }
}

const button = (root: FakeElement, label: string): FakeElement | undefined =>
  root.querySelectorAll("button").find((b) => (b.textContent ?? "").includes(label));
const body = (): FakeElement => asFake(document.body);

test("a lamp remembers an effect by the FNV-1a of its id", () => {
  assert.equal(lookKey("a"), 0xe40c292c);
  assert.equal(lookKey(""), 0x811c9dc5);
});

test("the messages survive the wire, keys above 2^31 included", () => {
  const get = decodeClient(encodeClient({ type: "get_saved_looks", after: 0xe40c292c } as unknown as ClientMessage));
  assert.equal((get as unknown as { after: number }).after, 0xe40c292c);
  const rm = decodeClient(encodeClient({ type: "remove_saved_looks", keys: [1, 0xe40c292c] } as unknown as ClientMessage));
  assert.deepEqual((rm as unknown as { keys: number[] }).keys, [1, 0xe40c292c]);
  const reply = decodeServer(
    encodeServer({ type: "saved_looks", sets: [set(0xe40c292c, 3, ["Warm", "Dim"], true)], next: 9, remaining: 4 } as unknown as ServerMessage),
  ) as unknown as SavedLooksMessage;
  assert.equal(reply.type, "saved_looks");
  assert.deepEqual({ ...reply.sets![0]! }.looks, ["Warm", "Dim"]);
  assert.equal(reply.sets![0]!.key, 0xe40c292c);
  assert.equal(reply.sets![0]!.inUse, true);
  assert.equal(reply.next, 9);
  assert.equal(reply.remaining, 4);
});

test("all pages are read; a list that doesn't move on ends in an error", async () => {
  const lamp = new Lamp([set(5, 1), set(1, 1), set(9, 1), set(7, 1), set(3, 1)]);
  assert.deepEqual((await readSavedLooks(lamp)).map((s) => s.key), [1, 3, 5, 7, 9]);
  const loop = { welcome: null, removeSavedLooks: lamp.removeSavedLooks, getSavedLooks: async () => ({ type: "saved_looks" as const, next: 4 }) };
  await assert.rejects(readSavedLooks(loop), /doesn't end/);
});

test("only looks of effects neither known here nor in use are offered", () => {
  const sets = [set(lookKey("mine"), 2), set(10, 3), set(11, 1, ["x"], true)];
  assert.deepEqual(unknownLooks(sets, ["mine"]).map((s) => s.key), [10]);
  assert.equal(lookSetText(set(1, 3, ["Warm", "Dim", "Party"])), "3 looks: Warm, Dim, Party");
  assert.equal(lookSetText(set(1, 7, ["Warm", "Dim", "Party"])), "7 looks: Warm, Dim, Party and 4 more");
  assert.equal(lookSetText(set(1, 1, ["Warm"])), "1 look: Warm");
});

test("nothing is offered by older firmware, to a visitor, or when the library can't be read", async () => {
  const lamp = new Lamp([set(10, 3)]);
  assert.equal((await ui.looksToCleanUp(lamp)).length, 1);
  library = [];
  assert.equal((await ui.looksToCleanUp(lamp)).length, 0, "empty library");
  library = new Error("blocked");
  assert.equal((await ui.looksToCleanUp(lamp)).length, 0, "unreadable library");
  library = [{ id: "mine" }];
  lamp.locked = true;
  assert.equal((await ui.looksToCleanUp(lamp)).length, 0, "visitor");
  lamp.locked = false;
  lamp.welcome = { features: ["keypoints"] };
  assert.equal((await ui.looksToCleanUp(lamp)).length, 0, "older firmware");
});

test("removal repeats until nothing is left, 16 effects at a time, and stops when stuck", async () => {
  const lamp = new Lamp(Array.from({ length: 18 }, (_, i) => set(i + 1, 1)));
  const seen: number[] = [];
  assert.deepEqual(await removeLooks(lamp, lamp.sets.map((s) => s.key), (n) => seen.push(n), async () => undefined), { removed: 18, left: 0 });
  assert.deepEqual(seen, [2, 4, 6, 8, 10, 12, 14, 16, 18]);
  assert.ok(lamp.requests.every((r) => r.length <= 16));
  const stuck = new Lamp([set(1, 5)]);
  stuck.stuck = true;
  assert.deepEqual(await removeLooks(stuck, [1]), { removed: 0, left: 5 });
  assert.equal(stuck.requests.length, 1);
});

test("a pause between two removals, none before the first or after the last; the mesh resend is on meanwhile", async () => {
  const lamp = new Lamp([set(1, 5)]);
  const log: string[] = [];
  const ask = lamp.removeSavedLooks.bind(lamp);
  lamp.removeSavedLooks = async (keys) => {
    log.push(`remove ${looksCleanUp.active}`);
    const r = await ask(keys);
    log.push("answer");
    return r;
  };
  await removeLooks(lamp, [1], undefined, async (ms) => void log.push(`${ms} ms`));
  const one = ["remove true", "answer"];
  assert.deepEqual(log, [...one, `${REMOVE_PAUSE_MS} ms`, ...one, `${REMOVE_PAUSE_MS} ms`, ...one]);
  assert.equal(REMOVE_PAUSE_MS, 1000);

  // A failed removal ends it too: a lamp that no longer answers isn't "being cleaned".
  const window = looksCleanUp as unknown as { open: number };
  lamp.sets = [set(1, 5)];
  lamp.failNext = true;
  await assert.rejects(removeLooks(lamp, [1], undefined, async () => undefined));
  assert.equal(window.open, 0);
});

test("the sheet: all selected, only what stays selected goes, a lost reply can be repeated", async () => {
  const lamp = new Lamp([set(10, 3, ["Warm", "Dim", "Party"]), set(20, 2, ["Beach"])]);
  let done = 0;
  ui.openSavedLooksSheet(lamp, await ui.looksToCleanUp(lamp), () => done++);
  assert.match(body().textContent ?? "", /another phone or computer/);
  assert.match(body().textContent ?? "", /Unknown effect3 looks: Warm, Dim, Party/);
  const boxes = body().querySelectorAll("input");
  assert.deepEqual(boxes.map((b) => b.checked), [true, true]);
  assert.ok(button(body(), "Remove 5 looks"));
  assert.equal(lamp.requests.length, 0);
  boxes[1]!.checked = false;
  fire(boxes[1]!, "change");
  lamp.failNext = true;
  button(body(), "Remove 3 looks")!.click();
  await settle();
  assert.equal(done, 0, "the reply got lost");
  button(body(), "Remove 3 looks")!.click();
  await settle();
  assert.equal(done, 1);
  assert.deepEqual(lamp.sets.map((s) => [s.key, s.count]), [[20, 2]]);
  assert.ok(lamp.requests.every((r) => r.length === 1 && r[0] === 10));
});

test("a lamp locked in the meantime says so, and the looks stay selected", async () => {
  const lamp = new Lamp([set(10, 3)]);
  ui.openSavedLooksSheet(lamp, await ui.looksToCleanUp(lamp), () => undefined);
  lamp.locked = true;
  button(body(), "Remove 3 looks")!.click();
  await settle();
  assert.match(body().textContent ?? "", /The lamp is locked\. Unlock it/);
  assert.ok(button(body(), "Remove 3 looks"));
  assert.equal(lamp.sets[0]!.count, 3);
});

test("nothing selected: nothing to press", async () => {
  const lamp = new Lamp([set(10, 1)]);
  ui.openSavedLooksSheet(lamp, await ui.looksToCleanUp(lamp), () => undefined);
  const box = body().querySelector("input")!;
  box.checked = false;
  fire(box, "change");
  assert.equal(button(body(), "Nothing selected")!.disabled, true);
});

async function strip(lamp: Lamp): Promise<{ el: FakeElement; save(): Promise<void> }> {
  const s = KeypointStrip({ deck: 0, client: () => lamp as unknown as LedMapperClient });
  document.body.append(s.el);
  await s.refresh();
  return { el: asFake(s.el), save: async () => (await s.saveQuick(), settle()) };
}

test("a save refused for lack of room offers the clean-up, and saving works afterwards", async () => {
  const lamp = new Lamp([set(10, 2)]);
  const s = await strip(lamp);
  assert.equal(button(s.el, "Clean up"), undefined);
  await s.save();
  assert.match(s.el.textContent ?? "", /Not saved: .*Clean up old ones/);
  assert.doesNotMatch(s.el.querySelector(".kp-refused")!.textContent ?? "", /\d/, "no numbers");
  button(s.el, "Clean up saved looks")!.click();
  button(body(), "Remove 2 looks")!.click();
  await settle();
  assert.match(s.el.textContent ?? "", /Save your look now/);
  await s.save();
  assert.equal(s.el.querySelector(".kp-refused"), null);
});

test("with nothing to clean up, or on a visitor's phone, it only says what helps", async () => {
  const lamp = new Lamp([set(lookKey("mine"), 2)]);
  const s = await strip(lamp);
  await s.save();
  assert.match(s.el.textContent ?? "", /Delete looks or effects you no longer use/);
  assert.equal(button(s.el, "Clean up"), undefined);
});
