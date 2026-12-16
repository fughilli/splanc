/**
 * The schedule flow survives the lamp dropping out (the owner was thrown out of the
 * schedule editor whenever the lamp disconnected mid-flow).
 *
 * Mounts the real schedule screen (ui/screens/scheduleScreen.ts) on a scripted lamp
 * (appState.client) and drops the link part-way through a rule edit:
 *
 *   - the flow stays on its step with the draft intact and a "reconnecting" note;
 *   - Save pressed while the lamp is away runs once it is back (exactly one upsert);
 *   - a Save cut off in flight is retried once after the reconnect;
 *   - a different lamp starts the screen over (its rules aren't this draft's);
 *   - an open flow holds the session (FlowHoldPolicy: keepalive + bounded take-back).
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import type { Router } from "../src/ui/app/router";
import type { ScheduleRule, ScheduleState } from "../src/net/schedule";
import { FLOW_ACTIVE_MS, FLOW_KEEPALIVE_MS, FlowHoldPolicy, RECLAIM_MIN_GAP_MS } from "../src/ui/app/flowHold";
import { type FakeDomHandle, asFake, installFakeDom, textOf, typeInto } from "./fakeDom";
import { all, button, clearOverlays, settle, toasts } from "./deviceFakes";

const RULE: ScheduleRule = {
  id: 3,
  enabled: true,
  label: "Tree on",
  when: "time",
  minuteOfDay: 17 * 60,
  offsetMin: 0,
  daysMask: 0x7f,
  action: { kind: "power", on: true, durationMs: 0 },
};

function state(rules: ScheduleRule[]): ScheduleState {
  return {
    rules,
    page: 0,
    pages: 1,
    count: rules.length,
    capacity: 32,
    clockValid: true,
    hasLocation: false,
    nextFireUnixMs: 0,
    nextRuleId: 0,
    fired: 0,
    skipped: 0,
    lastFiredId: 0,
    lastFiredUnixMs: 0,
    lastSkippedId: 0,
    lastSkip: "none",
    holdS: 0,
    result: "ok",
  } as ScheduleState;
}

/** The lamp as the schedule screen sees it (appState.client). `isConnected` flips
 * false when it drops; requests then fail the way a closed socket fails. */
class Lamp {
  isConnected = true;
  readonly welcome = { features: ["schedule"] };
  rules: ScheduleRule[] = [RULE];
  saves: unknown[] = [];
  /** Drop the link while the next set_schedule is in flight. */
  dropOnSave = false;
  constructor(readonly url: string) {}
  async getSchedule(): Promise<ScheduleState> {
    if (!this.isConnected) throw new Error("socket closed");
    return state(this.rules);
  }
  async getClock(): Promise<null> {
    return null;
  }
  async listStoredEffects(): Promise<{ effects: [] }> {
    return { effects: [] };
  }
  async getStatus(): Promise<unknown> {
    return { type: "status" };
  }
  async setSchedule(req: { rules: unknown[] }): Promise<ScheduleState> {
    if (this.dropOnSave) {
      this.dropOnSave = false;
      this.isConnected = false;
      throw new Error("socket closed");
    }
    if (!this.isConnected) throw new Error("socket closed");
    this.saves.push(req);
    return state(this.rules);
  }
}

let dom: FakeDomHandle;
let ScheduleScreen: typeof import("../src/ui/screens/scheduleScreen").ScheduleScreen;
let appState: typeof import("../src/ui/app/state").appState;

before(async () => {
  dom = installFakeDom();
  ({ ScheduleScreen } = await import("../src/ui/screens/scheduleScreen"));
  ({ appState } = await import("../src/ui/app/state"));
  const { effectStore } = await import("../src/store/effectStore");
  mock.method(effectStore, "list", async () => []);
});

after(() => {
  dom.uninstall();
});

beforeEach(() => {
  clearOverlays();
});

/** The app's connection status changing (AppState.setStatus emits): "connecting" is
 * the client reconnecting by itself (onDisconnected), "connected" is it back. */
const status = (state: "connecting" | "connected" | "offline"): void =>
  (appState as unknown as { setStatus(p: object): void }).setStatus({ state, text: state });
const drop = (lamp: Lamp): void => {
  lamp.isConnected = false;
  status("connecting");
};
const back = (lamp: Lamp): void => {
  lamp.isConnected = true;
  status("connected");
};

async function mountOn(lamp: Lamp): Promise<{ el: HTMLElement; unmount: () => void }> {
  appState.client = lamp as unknown as typeof appState.client;
  const screen = ScheduleScreen({} as Router);
  document.body.append(screen.el);
  screen.onMount?.();
  await settle(8);
  return {
    el: screen.el,
    unmount: () => {
      screen.onUnmount?.();
      screen.el.remove();
    },
  };
}

/** Open the existing rule: the editor goes straight to its review step. */
async function openRule(el: HTMLElement): Promise<void> {
  const row = asFake(el).querySelectorAll(".sc-rule-open")[0];
  assert.ok(row, "the rule is listed");
  row.click();
  await settle();
  assert.match(textOf(el), /Edit the rule/);
}

test("a drop mid-flow keeps the step and the draft, and says it is reconnecting", async () => {
  const lamp = new Lamp("wss://tree.local/ws");
  const { el, unmount } = await mountOn(lamp);
  await openRule(el);
  const name = asFake(el).querySelectorAll("input").find((i) => i.value === "Tree on")!;
  typeInto(name, "Tree lights");

  drop(lamp);
  await settle();
  assert.match(textOf(el), /Edit the rule/, "still on the review step");
  assert.equal(all(".sc-reconnect").length, 1, "a reconnecting note");
  assert.equal(asFake(el).querySelectorAll("input").find((i) => i.value === "Tree lights")?.value, "Tree lights");

  back(lamp);
  await settle(8);
  assert.match(textOf(el), /Edit the rule/, "back on the same lamp: the flow carries on");
  assert.equal(all(".sc-reconnect").length, 0);
  unmount();
});

test("Save while the lamp is away runs once it is back, exactly once", async () => {
  const lamp = new Lamp("wss://tree.local/ws");
  const { el, unmount } = await mountOn(lamp);
  await openRule(el);
  drop(lamp);
  await settle();
  button("Save", el).click();
  await settle();
  assert.equal(lamp.saves.length, 0);
  assert.match(textOf(el), /will be saved as soon as it's back/);
  assert.ok(!toasts().some((t) => /Connect the lamp first|Couldn't save/.test(t)), toasts().join("|"));

  back(lamp);
  await settle(12);
  assert.equal(lamp.saves.length, 1, "one upsert after the reconnect");
  assert.ok(toasts().includes("Rule saved"), toasts().join("|"));
  assert.match(textOf(el), /Lamp schedule/, "back on the list after the save");
  unmount();
});

test("a Save cut off in flight is retried once after the reconnect", async () => {
  const lamp = new Lamp("wss://tree.local/ws");
  const { el, unmount } = await mountOn(lamp);
  await openRule(el);
  lamp.dropOnSave = true;
  button("Save", el).click();
  await settle();
  status("connecting"); // the client's onDisconnected
  await settle();
  assert.equal(lamp.saves.length, 0);
  assert.ok(!toasts().some((t) => /Couldn't save/.test(t)), "no error for a dropped link");
  assert.match(textOf(el), /Edit the rule/);

  back(lamp);
  await settle(12);
  assert.equal(lamp.saves.length, 1);
  assert.ok(toasts().includes("Rule saved"));
  unmount();
});

test("connecting to a different lamp starts the screen over", async () => {
  const lamp = new Lamp("wss://tree.local/ws");
  const { el, unmount } = await mountOn(lamp);
  await openRule(el);
  drop(lamp);
  await settle();
  appState.client = new Lamp("wss://porch.local/ws") as unknown as typeof appState.client;
  status("connected");
  await settle(8);
  assert.match(textOf(el), /Lamp schedule/);
  assert.doesNotMatch(textOf(el), /Edit the rule/);
  unmount();
});

test("an open flow keeps the session busy only while the user is at it", () => {
  const p = new FlowHoldPolicy();
  assert.equal(p.shouldKeepAlive(0, true), false, "no flow, no keepalive");
  const release = p.hold("schedule rule", 1000);
  assert.ok(FLOW_KEEPALIVE_MS < 15_000, "under the firmware's 15 s idle takeover");
  assert.equal(p.shouldKeepAlive(2000, true), true);
  assert.equal(p.shouldKeepAlive(2000, false), false, "not from a hidden page");
  assert.equal(p.shouldKeepAlive(1000 + FLOW_ACTIVE_MS + 1, true), false, "an abandoned flow lets go");
  p.input(1000 + FLOW_ACTIVE_MS + 1);
  assert.equal(p.shouldKeepAlive(1000 + FLOW_ACTIVE_MS + 2, true), true);
  release();
  assert.equal(p.shouldKeepAlive(1000 + FLOW_ACTIVE_MS + 3, true), false);
});

test("a taken-over session is taken back at most once per gap, and only mid-flow", () => {
  const p = new FlowHoldPolicy();
  assert.equal(p.shouldReclaim(0, true), false, "no flow open: stay offline (#444)");
  p.hold("schedule rule", 0);
  assert.equal(p.shouldReclaim(100, true), true);
  assert.equal(p.shouldReclaim(200, true), false, "not again straight away");
  assert.equal(p.shouldReclaim(100 + RECLAIM_MIN_GAP_MS, true), true);
});

test("offline (another client kept the lamp): Save reconnects, then saves", async () => {
  const lamp = new Lamp("wss://tree.local/ws");
  const { el, unmount } = await mountOn(lamp);
  await openRule(el);
  lamp.isConnected = false;
  appState.client = null; // onTakenOver outside a held flow: the app went offline
  status("offline");
  await settle();
  assert.match(textOf(el), /Not connected to the lamp\. Your changes are kept; Save reconnects/);
  const dialed: string[] = [];
  const m = mock.method(appState, "connect", (url: string) => {
    dialed.push(url);
    appState.client = lamp as unknown as typeof appState.client;
  });
  button("Save", el).click();
  await settle();
  assert.deepEqual(dialed, ["wss://tree.local/ws"]);
  assert.equal(lamp.saves.length, 0);
  back(lamp);
  await settle(12);
  assert.equal(lamp.saves.length, 1);
  m.mock.restore();
  unmount();
});
