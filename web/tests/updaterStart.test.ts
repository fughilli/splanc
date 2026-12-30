/** The update sheet's way out of the updater without an update (startInstalled), the look at
 * the Wi-Fi before an update (checkWifi), and an update that goes on by itself after a long
 * stop (net/otaUpdate.ts). Answers and reasons as a board on 1.19.5 gave them. */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { WelcomeMessage } from "@ledmapper/protocol";
import type { OtaStatusFlat } from "../src/net/proto";
import {
  canStartInstalled,
  checkWifi,
  MANIFEST_LEN,
  OtaError,
  startInstalled,
  unsteadyWifiText,
  awaitConnected,
  updateFirmware,
  installedVersion,
  updaterText,
  type OtaDevice,
  type UpdateLink,
} from "../src/net/otaUpdate";

const welcome = (reason: string | null): WelcomeMessage =>
  ({ type: "welcome", ...(reason === null ? {} : { ota: { mode: "MODE_LOADER", loaderReason: reason } }) }) as unknown as WelcomeMessage;
const status = (o: Partial<OtaStatusFlat>): OtaStatusFlat =>
  ({ mode: "MODE_LOADER", state: "STATE_IDLE", error: "", offset: 0, appVersion: 0, lastResult: "", maxChunk: 4096, slotSize: 1, ...o }) as OtaStatusFlat;

/** A lamp in its updater. `next`: what it comes back as after each restart. */
class Lamp implements OtaDevice {
  welcome: WelcomeMessage | null;
  asked: string[] = [];
  answer: OtaStatusFlat | Error = status({ state: "STATE_REBOOTING" });
  link: UpdateLink = { bluetooth: false, wifi: "joined", ssid: "Home" };
  pings: (() => Promise<number>)[] = [];
  private waiting: ((w: WelcomeMessage) => void)[] = [];
  constructor(reason: string | null, private next: (string | null)[] = []) {
    this.welcome = welcome(reason);
  }
  come(reason: string | null): void {
    this.welcome = welcome(reason);
    for (const f of this.waiting.splice(0)) f(this.welcome);
  }
  expectRestart(): void {
    this.welcome = null;
    const n = this.next.shift();
    if (n !== undefined) queueMicrotask(() => this.come(n));
  }
  waitForWelcome(_p: (w: WelcomeMessage) => boolean, ms: number): Promise<WelcomeMessage> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("timed out")), ms);
      this.waiting.push((w) => (clearTimeout(t), resolve(w)));
    });
  }
  async otaReboot(t: "TARGET_APP" | "TARGET_LOADER"): Promise<OtaStatusFlat> {
    this.asked.push(t);
    if (this.answer instanceof Error) throw this.answer;
    return this.answer;
  }
  ping(): Promise<number> {
    return (this.pings.shift() ?? (async () => 20))();
  }
  updateLink = async (): Promise<UpdateLink> => this.link;
  getOtaStatus = async (): Promise<OtaStatusFlat> => status({});
  otaBegin = async (): Promise<OtaStatusFlat> => status({ state: "STATE_RECEIVING" });
  otaChunk = async (offset: number, data: Uint8Array): Promise<OtaStatusFlat> => status({ offset: offset + data.length });
  otaFinish = async (): Promise<OtaStatusFlat> => status({ state: "STATE_INSTALLED" });
}

const fast = { sleep: async () => undefined, reconnectMs: 500 };
const code = (c: string) => (e: unknown): boolean => e instanceof OtaError && e.code === c;

test("only an updater with a whole firmware offers to start it", () => {
  for (const r of ["update", "requested", "crash_loop"]) assert.equal(canStartInstalled(welcome(r)), true, r);
  for (const r of ["incomplete", "no_app", "rolled_back", ""]) assert.equal(canStartInstalled(welcome(r)), false, r);
  assert.equal(canStartInstalled(welcome(null)), false, "a running lamp");
  for (const r of ["update", "requested", "crash_loop", "incomplete", "no_app", "rolled_back", ""]) {
    assert.match(updaterText("Lamp", welcome(r)), /^Lamp is .*updater/);
    assert.doesNotMatch(updaterText("Lamp", welcome(r)), /_/, "no codes in the text");
  }
});

test("the installed version is the firmware's, not the updater's; the newest one isn't called an update", () => {
  const w = { ...welcome("crash_loop"), fwVersion: "1.18.1", ota: { mode: "MODE_LOADER", loaderReason: "crash_loop", appVersion: 1_019_005 } } as unknown as WelcomeMessage;
  assert.equal(installedVersion(w), "1.19.5");
  assert.equal(installedVersion(welcome("no_app")), "", "nothing it can start");
  assert.equal(installedVersion({ type: "welcome", fwVersion: "1.20.0" } as unknown as WelcomeMessage), "1.20.0");
  assert.match(updaterText("Lamp", w), /Install the newest version/);
  assert.match(updaterText("Lamp", w, true), /already has the newest version: start it once more, or install it again/);
});

test("the installed firmware starts and stays up", async () => {
  const d = new Lamp("crash_loop", [null]);
  const said: string[] = [];
  await startInstalled(d, { ...fast, onStatus: (t) => said.push(t) });
  assert.deepEqual(d.asked, ["TARGET_APP"]);
  assert.ok(said.includes("Checking that it keeps running (29 s)"), said.at(-1));
});

test("an updater that can't start it says so, and nothing restarts", async () => {
  const d = new Lamp("rolled_back");
  d.answer = status({ state: "STATE_FAILED", error: "no_app" });
  await assert.rejects(startInstalled(d, fast), code("no_app"));
  assert.ok(d.welcome, "still connected");
});

test("a firmware that crashes again is reported, at once or within the check", async () => {
  await assert.rejects(startInstalled(new Lamp("crash_loop", ["rolled_back"]), fast), code("back_in_updater"));
  const d = new Lamp("crash_loop", [null]);
  let n = 0;
  const sleep = async (): Promise<void> => void (++n === 8 && d.come("rolled_back"));
  await assert.rejects(startInstalled(d, { ...fast, sleep }), code("back_in_updater"));
});

test("a lost answer to the start doesn't matter: what comes back does", async () => {
  const d = new Lamp("requested", [null]);
  d.answer = new Error("timed out");
  await startInstalled(d, fast);
});

/** checkWifi on a clock that only its own sleeps and `late` answers move. */
function clock(): { now: () => number; sleep: (ms: number) => Promise<void>; late: (ms: number) => () => Promise<number> } {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms) => void (t += ms),
    late: (ms) => async () => {
      t += ms;
      throw new Error("no answer");
    },
  };
}

test("a steady connection: 30 questions, all answered, no word to the user", async () => {
  const c = clock();
  const r = await checkWifi(new Lamp(null), c);
  assert.deepEqual(r, { asked: 30, missed: 0, dropped: false });
  assert.equal(unsteadyWifiText(r!, "Home"), null);
});

test("missing answers and a lost connection count as unsteady", async () => {
  const c = clock();
  const d = new Lamp(null);
  d.pings = [async () => 20, c.late(3000), async () => 20, c.late(3000)];
  const r = (await checkWifi(d, c))!;
  assert.equal(r.missed, 2);
  assert.match(unsteadyWifiText(r, "Home")!, new RegExp(`2 of ${r.asked} checks.*“Home”`));

  const gone = new Lamp(null);
  gone.pings = [async () => ((gone.welcome = null), Promise.reject(new Error("closed")))];
  const g = (await checkWifi(gone, clock()))!;
  assert.deepEqual([g.dropped, g.asked], [true, 1], "one is enough");
  assert.match(unsteadyWifiText(g, "")!, /broke off.*back on its network/);

  const left = new Lamp(null);
  left.link = { bluetooth: false, wifi: "searching" as UpdateLink["wifi"], ssid: "Home" };
  assert.equal((await checkWifi(left, clock()))!.dropped, true, "the lamp says it isn't on its network");
});

test("the user can skip the check", async () => {
  let asked = 0;
  assert.equal(await checkWifi(new Lamp(null), { ...clock(), skip: () => ++asked > 3 }), null);
});

function pkg(size: number): Uint8Array {
  const p = new Uint8Array(MANIFEST_LEN + size);
  new DataView(p.buffer).setUint32(0, 7, true);
  new DataView(p.buffer).setUint32(4, size, true);
  return p;
}

test("a stopped transfer goes on whenever the lamp is back, past the usual wait", async () => {
  const d = new Lamp("incomplete", []);
  let stop = true;
  const chunk = d.otaChunk;
  d.otaChunk = async (o, data) => {
    if (o >= 8192 && stop) {
      stop = false;
      d.welcome = null;
      setTimeout(() => d.come("incomplete"), 300);
      throw new Error("socket closed");
    }
    return chunk(o, data);
  };
  d.otaBegin = async () => status({ state: "STATE_RECEIVING", offset: stop ? 0 : 8192 });
  d.otaFinish = async () => (setTimeout(() => d.come(null), 5), status({ state: "STATE_INSTALLED" }));
  d.getOtaStatus = async () => status({ mode: "MODE_APP", lastResult: "ok", appVersion: 7 });
  const r = await updateFirmware(d, pkg(20_000), { sleep: async () => undefined, reconnectMs: 100, resumeWaitMs: 5000 });
  assert.deepEqual([r.outcome, r.resumes], ["ok", 1]);
});

test("the wait ends when the app turns to another lamp", async () => {
  const d = new Lamp("incomplete");
  d.otaChunk = async () => {
    d.welcome = null;
    throw new Error("socket closed");
  };
  await assert.rejects(updateFirmware(d, pkg(20_000), { ...fast, resumeWaitMs: 5000, stillWanted: () => false }), code("stopped"));
});

/** A running lamp whose connection is down; `come`: it is back. */
const away = (): Lamp => Object.assign(new Lamp(null), { welcome: null });

test("disconnected when the update is started: it waits for the lamp and says so", async () => {
  const d = away();
  const said: string[] = [];
  const back = awaitConnected(d, { timeoutMs: 500, onWait: (s) => said.push(s) });
  assert.deepEqual(said, ["Waiting for the lamp to reconnect…"]);
  d.come(null);
  assert.equal(await back, d.welcome);
  assert.equal(await awaitConnected(d), d.welcome, "connected: at once");
});

test("a socket that is closing isn't a connection, though the welcome is still there", async () => {
  const d = Object.assign(new Lamp(null), { isConnected: false });
  let there = false;
  const back = awaitConnected(d, { timeoutMs: 500 }).then(() => (there = true));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(there, false);
  d.isConnected = true;
  d.come(null);
  await back;
});

test("the lamp doesn't come back: the update says it never started", async () => {
  await assert.rejects(awaitConnected(away(), { timeoutMs: 20 }), code("not_connected"));
});

test("the app turned to another lamp: the wait ends", async () => {
  await assert.rejects(awaitConnected(away(), { timeoutMs: 3000, stillWanted: () => false }), code("stopped"));
});
