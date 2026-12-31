/** The last part of an update (#2615, net/updaterStep.ts) against a simulated lamp with the
 * firmware's own rules (ota_app.cpp, ota_ldr_write.cpp, ldr_write.rs): it counts its good
 * starts, takes a new updater only after three, keeps the old version number until the new one
 * has started, and never goes into an updater that isn't whole or didn't start. */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { WelcomeMessage } from "@ledmapper/protocol";
import type { OtaStatusFlat } from "../src/net/proto";
import { LOADER_RECORD } from "../src/net/loaderWrite";
import { MANIFEST_LEN, OtaError, type OtaDevice, type UpdateLink } from "../src/net/otaUpdate";
import { finishUpdater, lampBusy, LATER_TEXT, leaveOnText, switchText, unlocking, updaterDue, type UpdaterPart, type UpdaterStepOptions } from "../src/net/updaterStep";

const OLD = 1_019_005;
const NEW = 1_020_000;
const SIZE = 10_000;
const STREAM = SIZE + 3 * 32;

function manifest(version: number, size: number, flags: number): Uint8Array {
  const m = new Uint8Array(MANIFEST_LEN);
  const dv = new DataView(m.buffer);
  dv.setUint32(0, version, true);
  dv.setUint32(4, size, true);
  dv.setUint32(40, flags, true);
  return m;
}
function pkg(version: number, flags: number): Uint8Array {
  const out = new Uint8Array(MANIFEST_LEN + STREAM);
  out.set(manifest(version, SIZE, flags));
  return out;
}
const APP = manifest(NEW, 5000, 0);
const release = () => ({ loaders: { loader: pkg(NEW, 3), back: pkg(OLD, 7) }, manifest: APP });

/** The tests' own clock: only a wait moves it. */
let clock = 0;

type Place = "old" | "torn" | "written" | "failed" | "new";

class Lamp implements OtaDevice {
  place: Place = "old";
  /** The stored number of the last updater that ran here. */
  noted = OLD;
  good = 1;
  mode: "app" | "loader" = "app";
  bluetooth = false;
  /** The new updater doesn't start on this lamp. */
  newFails = false;
  /** The lamp doesn't return from its next restart. */
  goneAtRestart = false;
  /** Its firmware restarts on request. */
  plain = true;
  /** Not yet: it answers so this many times first. */
  notYet = 0;
  /** A write somebody else began and left. */
  leftOpen = false;
  aborts = 0;
  safe = false;
  /** It runs, but never confirmed its firmware: until its next start (#792). */
  unconfirmed = false;
  dropAt = -1;
  /** Power cut at this point of the stream: the lamp restarts, with one more start. */
  cutAt = -1;
  cutDuringVisit = false;
  bootAt = clock - 3_600_000;
  staysUnconfirmed = false;
  offers = 0;
  visits = 0;
  dark = 0;
  writes: number[] = [];
  welcome: WelcomeMessage | null = this.hello();
  private pos = 0;
  private writing = 0;
  private listeners: { pred: (w: WelcomeMessage) => boolean; ok: (w: WelcomeMessage) => void; no: (e: Error) => void }[] = [];

  hello(): WelcomeMessage {
    return { type: "welcome", uptimeS: Math.floor((clock - this.bootAt) / 1000), fwVersion: "1.20.0", features: ["ota"], ...(this.mode === "loader" ? { ota: { mode: "MODE_LOADER", loaderReason: "update" } } : {}) } as unknown as WelcomeMessage;
  }
  /** The user switches it off and on; `counts`: it stays on long enough. A drop alone keeps it running. */
  toggle(counts = true): void {
    if (!counts) this.good--;
    this.go("app");
  }
  /** Can it be reached and does it run (or can it be started)? */
  get alive(): boolean {
    return this.mode === "app" || this.place === "old" || this.place === "new";
  }
  updateLink(): Promise<UpdateLink> {
    return Promise.resolve({ bluetooth: this.bluetooth, wifi: "joined", ssid: "Home" });
  }
  waitForWelcome(pred: (w: WelcomeMessage) => boolean, timeoutMs: number): Promise<WelcomeMessage> {
    return new Promise((ok, no) => {
      const t = setTimeout(() => no(new Error("timeout")), timeoutMs);
      this.listeners.push({ pred, ok: (w) => (clearTimeout(t), ok(w)), no });
    });
  }
  private go(...modes: ("app" | "loader")[]): void {
    this.welcome = null;
    this.dark++;
    void (async () => {
      for (const m of modes) {
        await new Promise((r) => setTimeout(r, 3));
        this.mode = m;
        this.bootAt = clock;
        this.unconfirmed &&= this.staysUnconfirmed;
        if (m === "app") this.good++;
        this.welcome = this.hello();
        for (const l of [...this.listeners]) if (l.pred(this.welcome)) (this.listeners.splice(this.listeners.indexOf(l), 1), l.ok(this.welcome));
      }
    })();
  }
  st(state: string, error = ""): OtaStatusFlat {
    return { mode: this.mode === "loader" ? "MODE_LOADER" : "MODE_APP", state, error, offset: this.pos, maxChunk: 4096, slotSize: 1, version: 0, loaderVersion: this.noted } as unknown as OtaStatusFlat;
  }
  getOtaStatus(): Promise<OtaStatusFlat> {
    if (!this.welcome) return Promise.reject(new Error("socket closed"));
    return Promise.resolve(this.st("STATE_IDLE"));
  }
  async otaBegin(m: Uint8Array): Promise<OtaStatusFlat> {
    const dv = new DataView(m.buffer, m.byteOffset);
    const version = dv.getUint32(0, true);
    assert.equal(this.mode, "app", "nothing is ever offered to the lamp's updater");
    if ((dv.getUint32(40, true) & 1) === 0) {
      this.offers++;
      if (this.place === "torn" || this.place === "failed") return this.st("STATE_FAILED", "loader_unproven");
      if (this.place !== "written") {
        this.go("loader");
        return this.st("STATE_REBOOTING");
      }
      this.visits++;
      if (this.cutDuringVisit) this.cutDuringVisit = false;
      else if (this.newFails) this.place = "failed";
      else (this.place = "new"), (this.noted = NEW);
      this.go("loader", "app");
      return this.st("STATE_REBOOTING", "proving_loader");
    }
    if (this.unconfirmed) return this.st("STATE_FAILED", "not_proven");
    if (version === NEW && this.place === "failed") return this.st("STATE_FAILED", "loader_failed_here");
    if ((this.place === "old" || this.place === "new" || this.place === "written") && this.good < 3) return this.st("STATE_FAILED", "needs_starts");
    if (version === NEW && this.place === "written") return this.st("STATE_INSTALLED");
    if (this.writing !== version || this.place !== "torn") this.pos = 0;
    this.pos -= this.pos % LOADER_RECORD;
    this.writing = version;
    return this.st("STATE_RECEIVING");
  }
  async otaChunk(offset: number, data: Uint8Array): Promise<OtaStatusFlat> {
    assert.equal(this.mode, "app");
    if (this.dropAt >= 0 && offset >= this.dropAt) {
      this.dropAt = -1;
      this.go("app");
      this.dark--;
      this.good--;
      throw new Error("socket closed");
    }
    if (this.cutAt >= 0 && offset >= this.cutAt) {
      this.cutAt = -1;
      this.go("app");
      throw new Error("socket closed");
    }
    assert.equal(offset, this.pos);
    this.place = "torn";
    this.pos += data.length;
    if (this.pos < STREAM) return this.st("STATE_RECEIVING");
    this.writes.push(this.writing);
    this.place = this.writing === NEW ? "written" : "old";
    return this.st("STATE_INSTALLED");
  }
  otaFinish(): Promise<OtaStatusFlat> {
    throw new Error("nothing is installed in this step");
  }
  otaAbort(): Promise<OtaStatusFlat> {
    this.aborts++;
    this.leftOpen = false;
    return Promise.resolve(this.st("STATE_IDLE"));
  }
  otaReboot(target: string): Promise<OtaStatusFlat> {
    assert.equal(target, "TARGET_APP", "never into its updater: that visit has no end");
    if (this.mode === "loader") {
      this.go("app");
      this.dark--; // the same dark time
    } else if (this.safe) return Promise.resolve(this.st("STATE_IDLE", "safe_start"));
    else if (this.leftOpen) return Promise.resolve(this.st("STATE_IDLE", "loader_writing"));
    else if (this.notYet > 0) return this.notYet--, Promise.resolve(this.st("STATE_IDLE", "not_settled"));
    else if (!this.plain) return Promise.resolve(this.st("STATE_IDLE"));
    else if (this.goneAtRestart) this.welcome = null;
    else this.go("app");
    return Promise.resolve(this.st("STATE_REBOOTING"));
  }
}

const opts = (o: UpdaterStepOptions = {}): UpdaterStepOptions => ({ now: () => clock, sleep: (ms) => ((clock += ms), new Promise((r) => setTimeout(r, 1))), restartSettleMs: 0, reconnectMs: 400, ...o });
const code = (c: string) => (e: unknown) => e instanceof OtaError && e.code === c;

test("right after the update: two restarts, the write, the check", async () => {
  const lamp = new Lamp();
  const parts: UpdaterPart[] = [];
  assert.equal(await finishUpdater(lamp, release(), opts({ onStatus: (p) => void (parts.at(-1) !== p && parts.push(p)) })), "new");
  assert.deepEqual(parts, ["restart", "write", "check"]);
  assert.deepEqual([lamp.place, lamp.noted, lamp.mode], ["new", NEW, "app"]);
  assert.deepEqual([lamp.offers, lamp.visits, lamp.dark], [1, 1, 3], "its old updater is never entered");
  assert.deepEqual(lamp.writes, [NEW]);
});

test("a lamp that has started often enough isn't restarted, and one that is done isn't touched", async () => {
  const lamp = new Lamp();
  lamp.good = 3;
  assert.equal(await finishUpdater(lamp, release(), opts()), "new");
  assert.equal(lamp.dark, 1);
  const again = await finishUpdater(lamp, release(), opts());
  assert.deepEqual([again, lamp.dark, lamp.writes.length], ["new", 1, 1]);
});

test("the starts are the lamp's to count: still too few after two restarts ends it before any write", async () => {
  const lamp = new Lamp();
  let restarts = 0;
  const restart = (): Promise<boolean> => (restarts++, Promise.resolve(true)); // comes back, but the lamp doesn't count it
  await assert.rejects(finishUpdater(lamp, release(), opts({ restart })), (e: Error) => code("needs_starts")(e) && e.message === LATER_TEXT);
  assert.deepEqual([restarts, lamp.place, lamp.writes.length], [2, "old", 0]);
});

test("a start that hasn't counted yet: the restart is asked for again, not left to the user", async () => {
  const lamp = new Lamp();
  lamp.notYet = 2;
  const parts = new Set<string>();
  assert.equal(await finishUpdater(lamp, release(), opts({ onStatus: (p) => void parts.add(p) })), "new");
  assert.deepEqual([parts.has("switch"), lamp.dark], [false, 3]);
});

test("a write that was left open is dropped, not waited for", async () => {
  const lamp = new Lamp();
  lamp.leftOpen = true;
  assert.equal(await finishUpdater(lamp, release(), opts()), "new");
  assert.deepEqual([lamp.aborts, lamp.dark], [1, 3]);
});

test("a lamp in safe start is left alone", async () => {
  const lamp = new Lamp();
  lamp.safe = true;
  await assert.rejects(finishUpdater(lamp, release(), opts()), code("safe_start"));
  assert.deepEqual([lamp.dark, lamp.place], [0, "old"]);
  assert.match(await lampBusy({ type: "welcome", safeStart: { reason: 2 } } as unknown as WelcomeMessage, {}), /safe settings/);
});

test("a lamp that never confirmed its new firmware: switched off and on once, then as usual", async () => {
  for (const stays of [false, true]) {
    const lamp = new Lamp();
    lamp.unconfirmed = true;
    lamp.staysUnconfirmed = stays;
    let toggles = 0;
    let last = "";
    const o = opts({
      onStatus: (p, t) => {
        if (p === "switch" && t.startsWith("Switch") && t !== last) (toggles++, lamp.toggle());
        last = t;
      },
    });
    if (stays) await assert.rejects(finishUpdater(lamp, release(), o), code("not_proven"));
    else assert.equal(await finishUpdater(lamp, release(), o), "new");
    assert.equal(toggles, 1, "never asked twice for this");
    assert.equal(lamp.place, stays ? "old" : "new");
  }
});

test("a lamp in kiosk mode: unlocked again after each restart, and left alone without its password", async () => {
  const locked = (lamp: Lamp): OtaDevice => {
    let open: WelcomeMessage | null = null; // the connection that is unlocked
    const gate = <A extends unknown[], T>(f: (...a: A) => Promise<T>) => (...a: A): Promise<T> =>
      lamp.mode === "app" && open !== lamp.welcome ? Promise.reject(Object.assign(new Error("locked"), { code: "kiosk_locked" })) : f(...a);
    lamp.otaBegin = gate(lamp.otaBegin.bind(lamp));
    lamp.otaChunk = gate(lamp.otaChunk.bind(lamp));
    lamp.otaReboot = gate(lamp.otaReboot.bind(lamp));
    return unlocking(lamp, () => (unlocks++, know && (open = lamp.welcome), Promise.resolve(know)));
  };
  let unlocks = 0;
  let know = true;
  const lamp = new Lamp();
  assert.equal(await finishUpdater(locked(lamp), release(), opts()), "new");
  assert.equal(unlocks, 3, "at the start and after each restart");
  know = false;
  const other = new Lamp();
  await assert.rejects(finishUpdater(locked(other), release(), opts()), code("kiosk_locked"));
  assert.deepEqual([other.dark, other.place], [0, "old"]);
});

test("a restart that doesn't come back in time ends it; the old updater is untouched", async () => {
  const lamp = new Lamp();
  lamp.goneAtRestart = true;
  await assert.rejects(finishUpdater(lamp, release(), opts({ reconnectMs: 30 })), code("not_back"));
  assert.deepEqual([lamp.offers, lamp.place, lamp.writes.length], [0, "old", 0]);
});

test("firmware without a restart on request: the user switches it off and on, twice", async () => {
  const lamp = new Lamp();
  lamp.plain = false;
  const texts: string[] = [];
  const o = opts({
    onStatus: (p, t) => {
      if (p !== "switch" || texts.at(-1) === t) return;
      texts.push(t);
      if (t.startsWith("Switch")) lamp.toggle();
    },
  });
  assert.equal(await finishUpdater(lamp, release(), o), "new");
  const asked = texts.filter((t) => t.startsWith("Switch"));
  assert.deepEqual([asked[0], asked.at(-1)], [switchText(1), switchText(2)]);
  assert.ok(texts.includes(leaveOnText(1, 10)) && texts.includes(leaveOnText(2, 10)), "it stays on in between");
  assert.equal(lamp.visits, 1);
});

test("off and on by hand: too short or only a lost connection doesn't count, and it isn't asked a third time", async () => {
  const lamp = new Lamp();
  lamp.plain = false;
  const texts = new Set<string>();
  const t0 = clock;
  const o = opts({
    onStatus: (p, t) => {
      if (p !== "switch") return;
      if (t === switchText(1) && !texts.has(t)) lamp.toggle(false);
      if (t === leaveOnText(1, 20) && !texts.has(t)) lamp.toggle(false); // again, too early
      if (t === switchText(2) && !texts.has(t)) lamp.toggle(false);
      texts.add(t);
    },
  });
  await assert.rejects(finishUpdater(lamp, release(), o), (e: Error) => code("needs_starts")(e) && e.message === LATER_TEXT);
  assert.ok(clock - t0 >= 70_000, "each was left on for 30 s");
  assert.ok(![...texts].some((t) => /3 of/.test(t)));
  assert.deepEqual([lamp.place, lamp.writes.length], ["old", 0]);
  // Its connection drops now and then, but nobody switches it: it ends by itself.
  const idle = new Lamp();
  idle.plain = false;
  let n = 0;
  const drops = opts({ onStatus: (p) => void (p === "switch" && ++n % 50 === 0 && (idle.welcome = idle.hello())) });
  await assert.rejects(finishUpdater(idle, release(), drops), code("not_switched"));
  assert.deepEqual([idle.dark, idle.place, n > 100], [0, "old", true]);
});

test("stopping: only while the lamp runs and nothing is half written", async () => {
  const lamp = new Lamp();
  let stop = false;
  const o = opts({ stopAsked: () => stop, onStatus: (p) => void (p === "restart" && (stop = true)) });
  await assert.rejects(finishUpdater(lamp, release(), o), code("stopped"));
  assert.deepEqual([lamp.mode, lamp.place, lamp.dark], ["app", "old", 1]);
  const writing = new Lamp();
  writing.good = 3;
  assert.equal(await finishUpdater(writing, release(), opts({ stopAsked: () => writing.place === "torn" })), "new");
});

test("a lost connection or a power cut in the write: it goes on, and the lamp stays reachable", async () => {
  for (const how of ["dropAt", "cutAt"] as const) {
    const lamp = new Lamp();
    lamp.good = 3;
    lamp[how] = LOADER_RECORD;
    assert.equal(await finishUpdater(lamp, release(), opts()), "new", how);
    assert.ok(lamp.alive);
  }
});

test("the phone goes away in the write: offered again, and finished from what the lamp has", async () => {
  const lamp = new Lamp();
  lamp.good = 3;
  const begin = lamp.otaChunk.bind(lamp);
  let left = false;
  lamp.otaChunk = (o, d) => begin(o, d);
  await assert.rejects(
    finishUpdater(lamp, release(), opts({ stillWanted: () => !left, onStatus: (p, _t, f) => void (p === "write" && (f ?? 0) > 0.3 && (left = true)) })),
    code("stopped"),
  );
  assert.deepEqual([lamp.mode, lamp.place], ["app", "torn"]);
  assert.ok(updaterDue(lamp.welcome, lamp.st("STATE_IDLE")), "its page offers it");
  lamp.good = 1; // and no good starts are needed to go on
  assert.equal(await finishUpdater(lamp, release(), opts()), "new");
  assert.equal(lamp.dark, 1);
});

test("the power is cut during the check: checked again", async () => {
  const lamp = new Lamp();
  lamp.good = 3;
  lamp.cutDuringVisit = true;
  assert.equal(await finishUpdater(lamp, release(), opts()), "new");
  assert.equal(lamp.visits, 2);
});

test("the new updater doesn't start on this lamp: the earlier one goes back, and works", async () => {
  const lamp = new Lamp();
  lamp.good = 3;
  lamp.newFails = true;
  assert.equal(await finishUpdater(lamp, release(), opts()), "earlier");
  assert.deepEqual([lamp.writes, lamp.place, lamp.mode], [[NEW, OLD], "old", "app"]);
});

test("without the way back, over Bluetooth, or with an old file, nothing is sent", async () => {
  const lamp = new Lamp();
  await assert.rejects(finishUpdater(lamp, { loaders: { loader: pkg(NEW, 3) }, manifest: APP }, opts()), code("no_package"));
  await assert.rejects(finishUpdater(lamp, { loaders: { loader: pkg(NEW, 3), back: pkg(OLD, 7).slice(0, -1) }, manifest: APP }, opts()), code("bad_package"));
  await assert.rejects(finishUpdater(lamp, { ...release(), loaders: { loader: pkg(OLD, 3), back: pkg(OLD, 7) } }, opts()), code("no_package"));
  lamp.bluetooth = true;
  await assert.rejects(finishUpdater(lamp, release(), opts()), code("needs_wifi"));
  assert.deepEqual([lamp.offers, lamp.dark, lamp.place], [0, 0, "old"]);
});

test("who is offered it", () => {
  const w = (o: object): WelcomeMessage => ({ type: "welcome", fwVersion: "1.20.0", features: ["ota"], ...o }) as unknown as WelcomeMessage;
  const st = (o: object = {}): OtaStatusFlat => ({ mode: "MODE_APP", state: "STATE_IDLE", error: "", slotSize: 1, loaderVersion: OLD, ...o }) as unknown as OtaStatusFlat;
  assert.equal(updaterDue(w({}), st()), true);
  assert.equal(updaterDue(w({}), st({ loaderVersion: 1_012_000 })), true, "the first published updater");
  assert.equal(updaterDue(w({ fwVersion: "1.21.3" }), st()), true);
  assert.equal(updaterDue(w({ fwVersion: "1.19.5" }), st()), false, "that firmware can't");
  assert.equal(updaterDue(w({}), st({ loaderVersion: 0 })), false, "never in its updater: installed by cable");
  assert.equal(updaterDue(w({}), st({ loaderVersion: NEW })), false);
  assert.equal(updaterDue(w({}), st({ error: "legacy_layout", slotSize: 0 })), false);
  assert.equal(updaterDue(w({ features: ["ota", "ota_inapp"] }), st()), false, "a P4 updates in its firmware");
  assert.equal(updaterDue(w({ features: ["ota", "ota_pull"] }), st()), false, "a MAX as a whole");
  assert.equal(updaterDue(w({ ota: { mode: "MODE_LOADER" } }), st()), false);
  assert.equal(updaterDue(null, st()), false);
});

test("not while a show, a timer or another lamp's restart is in the way", async () => {
  const w = { type: "welcome", features: ["schedule", "loop", "mesh"] } as unknown as WelcomeMessage;
  const life = (o: { hold?: number; next?: number; loop?: number; member?: boolean; seen?: number }) => ({
    getSchedule: () => Promise.resolve({ holdS: o.hold ?? 0, clockValid: true, nextFireUnixMs: o.next ?? 0 }),
    getLoops: () => Promise.resolve({ now: { loopId: o.loop ?? 0, paused: "none" } }),
    getMesh: () => Promise.resolve({ member: o.member ?? false, members: [{ seenMsAgo: o.seen ?? 500 }] }),
  });
  const at = 1_000_000_000;
  assert.equal(await lampBusy(w, life({}), at), "");
  assert.match(await lampBusy(w, life({ hold: 30 }), at), /show is running/);
  assert.match(await lampBusy(w, life({ next: at + 60_000 }), at), /timers/);
  assert.equal(await lampBusy(w, life({ next: at + 3_600_000 }), at), "");
  assert.equal(await lampBusy(w, life({ loop: 1 }), at), "", "a lamp on its own may pause its loop");
  assert.match(await lampBusy(w, life({ loop: 1, member: true }), at), /with its group/);
  assert.match(await lampBusy(w, life({ member: true, seen: 60_000 }), at), /One lamp at a time/);
  assert.equal(await lampBusy(w, life({ member: true, seen: 3_600_000 }), at), "", "one that is switched off doesn't block it");
  assert.equal(await lampBusy(w, { getSchedule: () => Promise.reject(new Error("no")) }, at), "");
});
