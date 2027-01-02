/** Over-the-air firmware update driver (net/otaUpdate.ts) against a simulated
 * device: the app -> loader handoff, the stop-and-wait stream, resume after a reset,
 * the health wait, rollback and refusals (docs/design/ota.md). */

import assert from "node:assert/strict";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { test } from "node:test";
import type { WelcomeMessage } from "@ledmapper/protocol";
import type { OtaStatusFlat } from "../src/net/proto";
import { ServerErrorReply } from "../src/net/client";
import {
  chunker,
  inLoader,
  MANIFEST_LEN,
  oneWayText,
  OtaError,
  RECOVERY_TEXT,
  rollbackMessage,
  fromInAppUpdater,
  splitPackage,
  updateFirmware,
  timeLeftText,
  updateWifiProblem,
  versionNumber,
  type OtaDevice,
  type OtaProgress,
  type UpdateLink,
  pullUpdate,
} from "../src/net/otaUpdate";
import { rescueErrorText } from "../src/net/bleRescue";

function u32le(n: number): number[] {
  return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
}

function pkg(image: Uint8Array, version: number, goodSig = true, board = 0): Uint8Array {
  const m = new Uint8Array(MANIFEST_LEN);
  m.set(u32le(version), 0);
  m.set(u32le(image.length), 4);
  m.set(u32le((board & 0xff) << 24), 40); // flags: the signed board id (16 = P4)
  m.fill(goodSig ? 1 : 0xee, 44);
  const out = new Uint8Array(MANIFEST_LEN + image.length);
  out.set(m);
  out.set(image, MANIFEST_LEN);
  return out;
}

type Mode = "app" | "handoff" | "loader" | "installed";

class FakeDevice implements OtaDevice {
  mode: Mode = "app";
  slot = new Uint8Array(400_000);
  appVersion = 0;
  last = "";
  session: { manifest: Uint8Array; next: number } | null = null;
  job: { manifest: Uint8Array; offset: number } | null = null;
  pending: { version: number; image: Uint8Array } | null = null;
  healthPolls = 0;
  welcome: WelcomeMessage | null = this.makeWelcome();
  private listeners: ((w: WelcomeMessage) => void)[] = [];
  legacy = false;
  link: UpdateLink = { bluetooth: false, wifi: "joined" };
  updateLink(): Promise<UpdateLink> {
    return Promise.resolve(this.link);
  }
  failNextChunkAt = -1;
  maxChunk = 4096;
  /** An ESP32-P4 player: it takes the image in the app (welcome feature "ota_inapp")
   * and a bad image rolls back to the previous app, not a loader. */
  inApp = false;

  makeWelcome(): WelcomeMessage {
    const w = { type: "welcome", fwVersion: "1.0" } as unknown as WelcomeMessage & {
      ota?: { mode: string };
      features?: string[];
    };
    if (this.mode === "loader") w.ota = { mode: "MODE_LOADER" };
    if (this.inApp) w.features = ["effects", "ota", "ota_inapp"];
    return w;
  }

  static inAppDevice(): FakeDevice {
    const d = new FakeDevice();
    d.inApp = true;
    d.welcome = d.makeWelcome();
    return d;
  }

  // -- the browser-path hazards (the real-device failures behind the web OTA fix) --
  /** A restart sends no FIN: the socket stays "open" (welcome kept) and nothing
   * reconnects until the client drops it (expectRestart). */
  halfOpen = false;
  /** Handoffs that bring the APP back instead of the loader (a restart that didn't
   * take / the loader's idle return). */
  appComesBack = 0;
  /** The device never comes back after its next restart (off the network). */
  neverBack = false;
  /** The chunk at/after this offset gets no answer (the link stalls, socket open). */
  stallChunkAt = -1;
  /** The chunk at/after this offset (and `busyBegins` ota_begins after it) are answered
   * error{busy}: a P4 lamp's C6 front end whose link to the P4 had no room for them in time
   * (relay_main.cpp). Nothing of them reaches the updater; the socket stays up. */
  busyChunkAt = -1;
  busyBeginsAfterChunk = 0;
  private busyBegins = 0;
  private stalled = false;
  private owed = false; // a restart happened that the client hasn't noticed (halfOpen)
  restartsExpected = 0;
  handoffs = 0;

  expectRestart(): void {
    this.restartsExpected++;
    if (this.stalled) {
      this.stalled = false;
      this.welcome = null;
      this.deliver();
    } else if (this.owed) {
      this.owed = false;
      this.welcome = null;
      this.deliver();
    }
  }

  /** The connection drops and is back after `ms`. `looksOpen`: only once the client gives it up. */
  drop(ms: number, looksOpen = false): void {
    if (looksOpen) {
      this.stalled = true;
      return;
    }
    this.welcome = null;
    setTimeout(() => this.deliver(), ms);
  }

  private deliver(): void {
    if (this.neverBack) return;
    queueMicrotask(() => {
      this.welcome = this.makeWelcome();
      for (const l of [...this.listeners]) l(this.welcome);
    });
  }

  /** The device restarts: the socket drops, then a fresh welcome arrives. */
  reboot(): void {
    if (this.mode === "handoff") {
      this.handoffs++;
      this.mode = this.appComesBack-- > 0 ? "app" : "loader";
      this.session = null;
      if (this.halfOpen) {
        this.owed = true; // the old welcome stays: the socket looks open
        return;
      }
      this.welcome = null;
      this.deliver();
      return;
    }
    this.welcome = null;
    if (this.mode === "installed") {
      this.afterInstall = true;
      const p = this.pending!;
      const crashes = p.image[0] === 0x43; // "C"
      if (crashes) {
        this.mode = this.inApp ? "app" : "loader";
        this.last = "rolled_back";
        this.pending = null;
      } else {
        this.mode = "app";
        this.appVersion = p.version;
        this.healthPolls = 0;
      }
    }
    this.session = null;
    if (this.halfOpen) {
      this.welcome = this.makeWelcome(); // stale: the old socket still looks open
      this.owed = true;
      return;
    }
    this.deliver();
  }

  waitForWelcome(pred: (w: WelcomeMessage) => boolean, timeoutMs = 60_000): Promise<WelcomeMessage> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.listeners = this.listeners.filter((x) => x !== l);
        reject(new Error(`timed out after ${timeoutMs} ms waiting for welcome`));
      }, timeoutMs);
      const l = (w: WelcomeMessage): void => {
        if (!pred(w)) return;
        clearTimeout(timer);
        this.listeners = this.listeners.filter((x) => x !== l);
        resolve(w);
      };
      this.listeners.push(l);
    });
  }

  /** loader_reason in the app (a P4 after a rollback: why, p4_health.h). */
  rollbackReason = "";

  status(state: string, error = ""): OtaStatusFlat {
    return {
      mode: this.mode === "loader" ? "MODE_LOADER" : "MODE_APP",
      state,
      error: this.legacy ? "legacy_layout" : error,
      version: 0,
      size: 0,
      offset: this.session?.next ?? 0,
      appVersion: this.appVersion,
      appFwVersion: "",
      loaderReason: this.mode === "app" && this.last === "rolled_back" ? this.rollbackReason : "",
      lastResult: this.last,
      loaderVersion: 0,
      maxChunk: this.maxChunk,
      slotSize: this.slot.length,
    };
  }

  private live(): void {
    if (!this.welcome) throw new Error("socket closed");
    if (this.stalled) throw new Error("timed out after 8000 ms waiting for ota_status");
    // A half-open socket: the device behind it restarted; requests go unanswered.
    if (this.owed) throw new Error("timed out after 8000 ms waiting for ota_status");
  }

  /** A P4's C6 front end answers this many get_ota_status calls after the install (the
   * P4 rebooting / reflashing its C6), with the C6's own status (relay_main.cpp). */
  frontEndAnswers = 0;
  afterInstall = false;
  /** The C6's own last_result in those answers (its loader-era history). */
  frontEndLast = "rolled_back";

  async getOtaStatus(): Promise<OtaStatusFlat> {
    this.live();
    if (this.afterInstall && this.frontEndAnswers > 0) {
      this.frontEndAnswers--;
      return {
        ...this.status("STATE_IDLE", "legacy_layout"),
        appVersion: 0,
        appFwVersion: "1.18.1",
        lastResult: this.frontEndLast,
        slotSize: 0,
      };
    }
    if (this.mode === "app" && this.pending && this.healthPolls++ >= 1) {
      this.last = "ok";
      this.pending = null;
    }
    return this.status("STATE_IDLE");
  }

  async otaBegin(manifest: Uint8Array): Promise<OtaStatusFlat> {
    this.live();
    if (this.mode === "app" && !this.inApp) {
      this.mode = "handoff";
      setTimeout(() => this.reboot(), 1);
      return this.status("STATE_REBOOTING");
    }
    if (this.busyBegins > 0) {
      this.busyBegins--;
      throw new ServerErrorReply("busy", "the player is busy; try again");
    }
    if (manifest[44] === 0xee) return this.status("STATE_FAILED", "bad_signature");
    const same = this.job && this.job.manifest.every((b, i) => b === manifest[i]);
    const off = same ? Math.floor(this.job!.offset / 4096) * 4096 : 0;
    this.session = { manifest, next: off };
    this.job = { manifest, offset: off };
    return this.status("STATE_RECEIVING");
  }

  /** Bytes that crossed the "wire" in ota_chunk data, and chunks that came compressed. */
  wireBytes = 0;
  deflatedChunks = 0;

  async otaChunk(offset: number, data: Uint8Array, inflatedLen = 0): Promise<OtaStatusFlat> {
    this.wireBytes += data.length;
    if (inflatedLen > 0) {
      this.deflatedChunks++;
      data = new Uint8Array(inflateRawSync(data));
      assert.equal(data.length, inflatedLen, "inflated_len matches");
    }
    this.live();
    const s = this.session!;
    if (offset !== s.next) return this.status("STATE_FAILED", "out_of_order");
    if (this.busyChunkAt >= 0 && offset >= this.busyChunkAt) {
      this.busyChunkAt = -1;
      this.busyBegins = this.busyBeginsAfterChunk;
      throw new ServerErrorReply("busy", "the player is busy; try again");
    }
    if (this.stallChunkAt >= 0 && offset >= this.stallChunkAt) {
      this.stallChunkAt = -1;
      this.stalled = true; // no reply; the socket stays open
      throw new Error("timed out after 8000 ms waiting for ota_status");
    }
    if (this.failNextChunkAt >= 0 && offset >= this.failNextChunkAt) {
      this.failNextChunkAt = -1;
      this.reboot(); // a reset mid-transfer: back in the loader with the job kept
      throw new Error("socket closed");
    }
    this.slot.set(data, offset);
    s.next += data.length;
    if (Math.floor(s.next / 65536) > Math.floor(this.job!.offset / 65536)) this.job!.offset = s.next;
    return this.status("STATE_RECEIVING");
  }

  async otaFinish(): Promise<OtaStatusFlat> {
    this.live();
    const s = this.session!;
    const size = s.manifest[4]! | (s.manifest[5]! << 8) | (s.manifest[6]! << 16);
    if (s.next !== size) return this.status("STATE_FAILED", "incomplete");
    const version = s.manifest[0]! | (s.manifest[1]! << 8) | (s.manifest[2]! << 16) | (s.manifest[3]! << 24);
    this.pending = { version, image: this.slot.slice(0, size) };
    this.last = "installed";
    this.job = null;
    this.mode = "installed";
    const st = this.status("STATE_INSTALLED");
    setTimeout(() => this.reboot(), 1);
    return st;
  }
}

const fast = { sleep: async () => undefined, reconnectMs: 2000, healthMs: 2000, restartSettleMs: 0 };

test("an update hands over to the loader, streams, and waits for health", async () => {
  const dev = new FakeDevice();
  const image = new Uint8Array(150_000).map((_, i) => (i * 7) & 255);
  image[0] = 0xe9;
  const phases: string[] = [];
  const r = await updateFirmware(dev, pkg(image, 1_009_000), {
    ...fast,
    onProgress: (p: OtaProgress) => phases.push(p.phase),
  });
  assert.equal(r.outcome, "ok");
  assert.equal(dev.appVersion, 1_009_000);
  assert.deepEqual(dev.slot.subarray(0, image.length), image);
  assert.equal(phases[0], "handoff");
  for (const p of ["transfer", "verify", "reboot", "health", "done"]) assert.ok(phases.includes(p), p);
});

test("an in-app device (the P4 player) takes the image without a loader handoff", async () => {
  const dev = FakeDevice.inAppDevice();
  const image = new Uint8Array(150_000).map((_, i) => (i * 5) & 255);
  image[0] = 0xe9;
  const phases: string[] = [];
  const r = await updateFirmware(dev, pkg(image, 1_014_000, true, 16), {
    ...fast,
    onProgress: (p: OtaProgress) => phases.push(p.phase),
  });
  assert.equal(r.outcome, "ok");
  assert.equal(dev.handoffs, 0);
  assert.equal(dev.appVersion, 1_014_000);
  assert.deepEqual(dev.slot.subarray(0, image.length), image);
  assert.ok(!phases.includes("handoff"), "no handoff");
  for (const p of ["transfer", "verify", "reboot", "health", "done"]) assert.ok(phases.includes(p), p);
});

test("an in-app device resumes in the app after a reset mid-transfer", async () => {
  const dev = FakeDevice.inAppDevice();
  const image = new Uint8Array(300_000).map((_, i) => (i * 11) & 255);
  image[0] = 0xe9;
  dev.failNextChunkAt = 150_000;
  const r = await updateFirmware(dev, pkg(image, 5, true, 16), fast);
  assert.equal(r.outcome, "ok");
  assert.equal(r.resumes, 1);
  assert.equal(dev.handoffs, 0);
  assert.deepEqual(dev.slot.subarray(0, image.length), image);
});

test("an in-app device that goes back to its previous image is reported as rolled back", async () => {
  const image = new Uint8Array(20_000);
  image[0] = 0x43; // the fake's "crashes at boot" marker
  const dev = FakeDevice.inAppDevice();
  dev.appVersion = 1_013_000;
  const r = await updateFirmware(dev, pkg(image, 1_014_000, true, 16), { ...fast, expectHealthy: false });
  assert.equal(r.outcome, "rolled_back");
  assert.equal(r.final?.mode, "MODE_APP");
  assert.equal(dev.appVersion, 1_013_000, "the previous image runs");
});

test("an in-app rollback says why, and asks for the device log", async () => {
  const image = new Uint8Array(20_000);
  image[0] = 0x43;
  const dev = FakeDevice.inAppDevice();
  dev.appVersion = 1_013_000;
  dev.rollbackReason = "c6_link";
  await assert.rejects(updateFirmware(dev, pkg(image, 1_014_000, true, 16), fast), (e: unknown) => {
    assert.ok(e instanceof OtaError && e.code === "rolled_back");
    assert.match(e.message, /never answered on the internal link/);
    assert.match(e.message, /device log/);
    assert.doesNotMatch(e.message, /Try another version/);
    return true;
  });
});

test("rollbackMessage: every reason the P4 reports has a text; unknown and empty ones still help", () => {
  for (const r of ["render", "c6_link", "c6_quiet", "unhealthy", "panic", "task_wdt", "int_wdt", "watchdog", "brownout", "reset"]) {
    const m = rollbackMessage(true, r);
    assert.doesNotMatch(m, /reason: /, r);
    assert.match(m, /previous version/);
  }
  assert.match(rollbackMessage(true, "new_code"), /reason: new_code/);
  const none = rollbackMessage(false, "");
  assert.match(none, /updater/);
  assert.match(none, /device log/);
});

// The 1.19.0 field report: a P4 update that went fine was reported rolled back, because
// the C6 front end answered get_ota_status during the P4's boot with the C6's own stale
// last_result "rolled_back" (relay_main.cpp answers for a P4 that is down).
test("a P4's C6 front end saying rolled_back during the pending boot is not the verdict", async () => {
  const image = new Uint8Array(20_000);
  image[0] = 0xe9;
  const dev = FakeDevice.inAppDevice();
  dev.appVersion = 1_018_001;
  dev.frontEndAnswers = 5;
  const r = await updateFirmware(dev, pkg(image, 1_019_001, true, 16), fast);
  assert.equal(r.outcome, "ok");
  assert.equal(dev.frontEndAnswers, 0, "the front end's answers were read and skipped");
  assert.equal(r.final?.appVersion, 1_019_001);
});

test("the front end's stand-in never counts as ok either, and a real P4 rollback still is one", async () => {
  const image = new Uint8Array(20_000);
  image[0] = 0x43; // the fake's "crashes at boot" marker: the P4 rolls back
  const dev = FakeDevice.inAppDevice();
  dev.appVersion = 1_018_001;
  dev.frontEndAnswers = 3;
  dev.frontEndLast = "ok";
  const r = await updateFirmware(dev, pkg(image, 1_019_001, true, 16), { ...fast, expectHealthy: false });
  assert.equal(r.outcome, "rolled_back");
  assert.equal(r.final?.slotSize, dev.slot.length, "the verdict is the P4's own reply");
});

test("fromInAppUpdater tells the P4's replies from its front end's", () => {
  const p4 = FakeDevice.inAppDevice().status("STATE_IDLE");
  assert.ok(fromInAppUpdater(p4));
  assert.ok(!fromInAppUpdater({ ...p4, slotSize: 0, error: "legacy_layout" }));
  assert.ok(!fromInAppUpdater({ ...p4, error: "player_unavailable" }));
  assert.ok(!fromInAppUpdater({ ...p4, slotSize: 0 }));
});

test("a reset mid-transfer resumes from the persisted offset", async () => {
  const dev = new FakeDevice();
  const image = new Uint8Array(300_000).map((_, i) => (i * 13) & 255);
  image[0] = 0xe9;
  dev.failNextChunkAt = 150_000;
  const r = await updateFirmware(dev, pkg(image, 2), fast);
  assert.equal(r.outcome, "ok");
  assert.equal(r.resumes, 1);
  assert.deepEqual(dev.slot.subarray(0, image.length), image);
});

test("a rolled-back image is reported", async () => {
  const image = new Uint8Array(20_000);
  image[0] = 0x43; // the fake's "crashes at boot" marker
  const r = await updateFirmware(new FakeDevice(), pkg(image, 3), { ...fast, expectHealthy: false });
  assert.equal(r.outcome, "rolled_back");
  await assert.rejects(updateFirmware(new FakeDevice(), pkg(image, 3), fast), (e: unknown) => {
    return e instanceof OtaError && e.code === "rolled_back";
  });
});

test("the loader's refusals surface with their codes", async () => {
  const bad = pkg(new Uint8Array(5000), 4, false);
  await assert.rejects(updateFirmware(new FakeDevice(), bad, fast), (e: unknown) => {
    return e instanceof OtaError && e.code === "bad_signature";
  });
  const legacy = new FakeDevice();
  legacy.legacy = true;
  await assert.rejects(updateFirmware(legacy, pkg(new Uint8Array(5000), 4), fast), (e: unknown) => {
    return e instanceof OtaError && e.code === "legacy_layout";
  });
});

test("packages and versions parse", () => {
  const p = splitPackage(pkg(new Uint8Array(10), 1_010_002));
  assert.equal(p.info.version, 1_010_002);
  assert.equal(p.image.length, 10);
  assert.throws(() => splitPackage(new Uint8Array(50)), OtaError);
  const truncated = pkg(new Uint8Array(10), 1).subarray(0, MANIFEST_LEN + 5);
  assert.throws(() => splitPackage(truncated), OtaError);
  assert.equal(versionNumber("1.9.0"), 1_009_000);
  assert.equal(versionNumber("v2.0.13-3-gabc"), 2_000_013);
  assert.equal(versionNumber("dev"), null);
  assert.equal(inLoader({ ota: { mode: "MODE_LOADER" } } as unknown as WelcomeMessage), true);
  assert.equal(inLoader({} as WelcomeMessage), false);
});

// -- the browser path (the real-device web OTA failure) ----------------------------------

function image(n: number, seed = 7): Uint8Array {
  const img = new Uint8Array(n).map((_, i) => (i * seed) & 255);
  img[0] = 0xe9;
  return img;
}

test("a restart that leaves the socket half-open: the driver drops it and finds the device", async () => {
  // The app answers REBOOTING and restarts with no FIN, and so does the loader after
  // INSTALLED: with nothing closing the socket the browser waited on TCP keepalive.
  const dev = new FakeDevice();
  dev.halfOpen = true;
  const img = image(120_000);
  // The device restarts ~1 ms after its reply here; the driver waits the settle time
  // (real timers, capped small) before dropping the socket.
  const r = await updateFirmware(dev, pkg(img, 1_012_001), {
    ...fast,
    restartSettleMs: 20,
    sleep: (ms) => new Promise((res) => setTimeout(res, Math.min(ms, 20))),
  });
  assert.equal(r.outcome, "ok");
  assert.equal(dev.appVersion, 1_012_001);
  assert.ok(dev.restartsExpected >= 2, `handoff + install dropped the socket (${dev.restartsExpected})`);
});

test("the device coming back as the app (not the updater) is asked again, then reported", async () => {
  const dev = new FakeDevice();
  dev.appComesBack = 1;
  const msgs: string[] = [];
  const r = await updateFirmware(dev, pkg(image(30_000), 5), {
    ...fast,
    onProgress: (p) => msgs.push(`${p.phase}:${p.message ?? ""}`),
  });
  assert.equal(r.outcome, "ok");
  assert.equal(dev.handoffs, 2);
  assert.ok(msgs.some((m) => m.includes("came back running its current firmware")), msgs.join("\n"));

  const stubborn = new FakeDevice();
  stubborn.appComesBack = 99;
  await assert.rejects(updateFirmware(stubborn, pkg(image(30_000), 5), fast), (e: unknown) => {
    return e instanceof OtaError && e.code === "back_in_app" && /Nothing was changed/.test(e.message);
  });
});

test("a device that never comes back fails with recovery text, ticking the wait", async () => {
  const dev = new FakeDevice();
  dev.neverBack = true;
  const waits: string[] = [];
  await assert.rejects(
    updateFirmware(dev, pkg(image(30_000), 6), {
      ...fast,
      reconnectMs: 1300,
      onProgress: (p) => {
        if (p.phase === "wait") waits.push(p.message ?? "");
      },
    }),
    (e: unknown) =>
      e instanceof OtaError &&
      e.code === "handoff_timeout" &&
      e.message.includes(RECOVERY_TEXT) &&
      e.message.includes("waited 1 s"),
  );
  assert.ok(waits.some((w) => /^Waiting for the updater \(1 s\)$/.test(w)), waits.join("|"));
});

test("the new firmware never coming back after install is a clear failure, not a spinner", async () => {
  const dev = new FakeDevice();
  const real = dev.otaFinish.bind(dev);
  dev.otaFinish = async () => {
    const st = await real();
    dev.neverBack = true; // the install reboot never returns
    return st;
  };
  await assert.rejects(updateFirmware(dev, pkg(image(30_000), 7), fast), (e: unknown) => {
    return e instanceof OtaError && e.code === "reboot_timeout" && /reconnect to check which version/.test(e.message);
  });
});

test("a P4 lamp that isn't back in time: the message says it may still come back by itself", async () => {
  const dev = FakeDevice.inAppDevice();
  const real = dev.otaFinish.bind(dev);
  dev.otaFinish = async () => {
    const st = await real();
    dev.neverBack = true;
    return st;
  };
  await assert.rejects(updateFirmware(dev, pkg(image(30_000), 7, true, 16), fast), (e: unknown) => {
    return e instanceof OtaError && e.code === "reboot_timeout" && /may still come back by itself/.test(e.message);
  });
});

test("a stalled chunk (no reply, socket open) resumes on a fresh connection", async () => {
  const dev = new FakeDevice();
  dev.stallChunkAt = 40_000;
  const img = image(100_000, 11);
  const r = await updateFirmware(dev, pkg(img, 8), fast);
  assert.equal(r.outcome, "ok");
  assert.equal(r.resumes, 1);
  assert.ok(dev.restartsExpected >= 1);
  assert.deepEqual(dev.slot.subarray(0, img.length), img);
});

test("a P4 front end's error{busy} for a chunk resumes on the same connection, not a failure", async () => {
  const dev = FakeDevice.inAppDevice();
  dev.busyChunkAt = 40_000;
  dev.busyBeginsAfterChunk = 1; // the resume's first ota_begin finds the link busy too
  const img = image(100_000, 12);
  img[0] = 0xe9;
  const r = await updateFirmware(dev, pkg(img, 9, true, 16), fast);
  assert.equal(r.outcome, "ok");
  assert.equal(r.resumes, 2);
  // The connection was kept: no more restarts expected than a clean update's (its reboot).
  const clean = FakeDevice.inAppDevice();
  await updateFirmware(clean, pkg(img, 9, true, 16), fast);
  assert.equal(dev.restartsExpected, clean.restartsExpected, "the connection was kept");
  assert.deepEqual(dev.slot.subarray(0, img.length), img);
});

test("a package signed for another board is refused before anything is sent", async () => {
  const image = new Uint8Array(5000);
  image[0] = 0xe9;
  // The C6 bundle offered to a P4 player (the reported bug)…
  const p4 = FakeDevice.inAppDevice();
  await assert.rejects(updateFirmware(p4, pkg(image, 1_014_000), fast), (e: unknown) => {
    assert.ok(e instanceof OtaError);
    assert.equal(e.code, "wrong_board");
    assert.match(e.message, /for the ESP32-C6, but the connected device is the ESP32-P4/);
    return true;
  });
  assert.equal(p4.appVersion, 0);
  assert.equal(p4.handoffs, 0);
  // …and the P4 package offered to a C6.
  const c6 = new FakeDevice();
  await assert.rejects(updateFirmware(c6, pkg(image, 1_014_000, true, 16), fast), (e: unknown) => {
    assert.ok(e instanceof OtaError);
    assert.equal(e.code, "wrong_board");
    return true;
  });
  assert.equal(c6.handoffs, 0);
});

/** A device that takes chunks pipelined (LedMapperClient: replies matched in order). Each
 * chunk is answered after a tick, one at a time in arrival order; `loseAt` drops the
 * chunk at that offset once (it never lands, so the ones behind it are out of order). */
class PipelinedDevice extends FakeDevice {
  readonly otaPipelined = true;
  inFlight = 0;
  maxInFlight = 0;
  loseAt = -1;
  private queue: Promise<unknown> = Promise.resolve();

  static make(): PipelinedDevice {
    const d = new PipelinedDevice();
    d.inApp = true;
    d.welcome = d.makeWelcome();
    return d;
  }

  override async otaChunk(offset: number, data: Uint8Array, inflatedLen = 0): Promise<OtaStatusFlat> {
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    const run = this.queue.then(async () => {
      await new Promise((r) => setTimeout(r, 0));
      if (offset === this.loseAt) {
        this.loseAt = -1;
        return this.status("STATE_RECEIVING"); // as if it never arrived: next stays put
      }
      return super.otaChunk(offset, data, inflatedLen);
    });
    this.queue = run.catch(() => undefined);
    try {
      return await run;
    } finally {
      this.inFlight--;
    }
  }
}

test("a pipelining device gets several chunks in flight and the image lands intact", async () => {
  const dev = PipelinedDevice.make();
  const image = new Uint8Array(150_000).map((_, i) => (i * 7) & 255);
  image[0] = 0xe9;
  const r = await updateFirmware(dev, pkg(image, 1_014_000, true, 16), { ...fast, window: 4 });
  assert.equal(r.outcome, "ok");
  assert.equal(dev.maxInFlight, 4);
  assert.deepEqual(dev.slot.subarray(0, image.length), image);
});

test("a chunk lost mid-pipeline drains the rest and resumes from the device's offset", async () => {
  const dev = PipelinedDevice.make();
  const image = new Uint8Array(150_000).map((_, i) => (i * 11) & 255);
  image[0] = 0xe9;
  dev.loseAt = 8 * 4096;
  const r = await updateFirmware(dev, pkg(image, 1_014_000, true, 16), { ...fast, window: 4 });
  assert.equal(r.outcome, "ok");
  assert.deepEqual(dev.slot.subarray(0, image.length), image);
});

test("by default only a device whose welcome says ota_pipeline and tls_rx16k gets them pipelined", async () => {
  const image = new Uint8Array(100_000).map((_, i) => (i * 13) & 255);
  image[0] = 0xe9;
  const c6like = PipelinedDevice.make();
  await updateFirmware(c6like, pkg(image, 1_014_000, true, 16), fast);
  assert.equal(c6like.maxInFlight, 1, "no ota_pipeline: one at a time");
  // ota_pipeline alone (a P4 whose C6 front end drops TLS records over 6 KB): a browser
  // can merge chunks in flight into one record, so one at a time.
  const p4old = PipelinedDevice.make();
  (p4old.welcome as unknown as { features: string[] }).features.push("ota_pipeline");
  await updateFirmware(p4old, pkg(image, 1_014_000, true, 16), fast);
  assert.equal(p4old.maxInFlight, 1, "ota_pipeline without tls_rx16k: one at a time");
  const p4 = PipelinedDevice.make();
  (p4.welcome as unknown as { features: string[] }).features.push("ota_pipeline", "tls_rx16k");
  const r = await updateFirmware(p4, pkg(image, 1_014_000, true, 16), fast);
  assert.equal(r.outcome, "ok");
  assert.equal(p4.maxInFlight, 4, "ota_pipeline: four in flight");
  assert.deepEqual(p4.slot.subarray(0, image.length), image);
});

/** A firmware-like image: code-ish runs that compress, then a stretch that doesn't. */
function compressibleImage(n: number): Uint8Array {
  const img = new Uint8Array(n);
  let x = 1;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    img[i] = i < n * 0.6 ? (i % 64 < 48 ? (i >> 3) & 255 : x >>> 24) : x >>> 24;
  }
  img[0] = 0xe9;
  return img;
}

test("an ota_deflate device gets compressed chunks; the image lands intact in fewer bytes", async () => {
  const dev = PipelinedDevice.make();
  (dev.welcome as unknown as { features: string[] }).features.push("ota_pipeline", "tls_rx16k", "ota_deflate");
  const image = compressibleImage(150_000);
  const r = await updateFirmware(dev, pkg(image, 1_014_000, true, 16), fast);
  assert.equal(r.outcome, "ok");
  assert.deepEqual(dev.slot.subarray(0, image.length), image);
  assert.ok(dev.deflatedChunks > 0, "some chunks compressed");
  assert.ok(dev.wireBytes < image.length * 0.9, `wire ${dev.wireBytes} of ${image.length}`);
});

test("without ota_deflate every chunk goes plain", async () => {
  const dev = PipelinedDevice.make();
  const image = compressibleImage(60_000);
  await updateFirmware(dev, pkg(image, 1_014_000, true, 16), fast);
  assert.equal(dev.deflatedChunks, 0);
  assert.deepEqual(dev.slot.subarray(0, image.length), image);
});

test("the chunker: compressed slices fit the wire chunk; incompressible data goes plain", async () => {
  const deflate = async (d: Uint8Array) => new Uint8Array(deflateRawSync(d));
  const zeros = new Uint8Array(40_000);
  const cutZ = chunker(zeros, 4096, deflate);
  const a = await cutZ(0);
  assert.equal(a.len, 16384, "the largest slice fits compressed");
  assert.equal(a.inflatedLen, 16384);
  assert.ok(a.data.length <= 4096);
  const tail = await cutZ(36_864); // 3136 bytes left
  assert.equal(tail.len, 3136);
  let x = 7;
  const noise = new Uint8Array(20_000).map(() => ((x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 24));
  const b = await chunker(noise, 4096, deflate)(0);
  assert.equal(b.inflatedLen, undefined, "plain");
  assert.equal(b.len, 4096);
});

test("no update starts unless the lamp is on its Wi-Fi and reached over it", async () => {
  const image = compressibleImage(20_000);
  const bad: UpdateLink[] = [
    { bluetooth: true, wifi: null },
    { bluetooth: true, wifi: "joined" },
    ...(["unknown", "offline", "unprovisioned", "idle", "searching", "joining"] as const).map((wifi) => ({ bluetooth: false, wifi })),
  ];
  for (const link of bad) {
    const dev = new FakeDevice();
    dev.link = link;
    await assert.rejects(updateFirmware(dev, pkg(image, 1_014_000), fast), (e) => e instanceof OtaError && e.code === "needs_wifi");
    assert.equal(dev.handoffs, 0, "never sent to its updater");
    assert.equal(dev.mode, "app");
  }
});

test("a Bluetooth-only lamp that never had Wi-Fi: no update starts, and the text says what to do", async () => {
  for (const bluetooth of [true, false]) {
    const dev = new FakeDevice();
    dev.link = { bluetooth, wifi: "unprovisioned", ssid: "" };
    let left = false;
    await assert.rejects(
      updateFirmware(dev, pkg(compressibleImage(20_000), 1_020_000), { ...fast, onLeavingApp: () => (left = true) }),
      (e) =>
        e instanceof OtaError &&
        e.code === "needs_wifi" &&
        /has no Wi-Fi network set up/.test(e.message) &&
        /Set up its Wi-Fi over Bluetooth, connect to it over Wi-Fi, then start the update/.test(e.message) &&
        /Nothing was changed/.test(e.message),
    );
    assert.equal(dev.handoffs, 0, "never sent to its updater");
    assert.equal(dev.mode, "app");
    assert.equal(left, false, "nothing to bring back");
  }
});

test("a lamp whose network is gone gets advice that works over Bluetooth too", () => {
  for (const bluetooth of [true, false]) {
    const text = updateWifiProblem({ bluetooth, wifi: "searching", ssid: "HomeNet" }) ?? "";
    assert.match(text, /isn't connected to its Wi-Fi network "HomeNet"/);
    assert.match(text, /Switch that network on, or set the lamp up with another one/);
  }
  assert.match(updateWifiProblem({ bluetooth: true, wifi: "joined", ssid: "HomeNet" }) ?? "", /connect to the lamp over Wi-Fi/);
  assert.match(updateWifiProblem({ bluetooth: false, wifi: "offline" }) ?? "", /its Wi-Fi network, and/);
});

test("the app hears which network the lamp needs before it is sent to its updater", async () => {
  const dev = new FakeDevice();
  dev.link = { bluetooth: false, wifi: "joined", ssid: "HomeNet" };
  const seen: [string, number][] = [];
  await updateFirmware(dev, pkg(compressibleImage(20_000), 1_014_000), {
    ...fast,
    onLeavingApp: (ssid) => seen.push([ssid, dev.handoffs]),
  });
  assert.deepEqual(seen, [["HomeNet", 0]]);
});

test("a lamp that doesn't answer the Wi-Fi question isn't updated", async () => {
  const dev = new FakeDevice();
  dev.updateLink = () => Promise.reject(new Error("timed out"));
  await assert.rejects(updateFirmware(dev, pkg(compressibleImage(20_000), 1_014_000), fast), (e) => e instanceof OtaError && e.code === "needs_wifi");
  assert.equal(dev.handoffs, 0);
});

test("older firmware that doesn't report its Wi-Fi still updates over a Wi-Fi connection", async () => {
  const dev = new FakeDevice();
  dev.link = { bluetooth: false, wifi: null };
  assert.equal((await updateFirmware(dev, pkg(compressibleImage(20_000), 1_014_000), fast)).outcome, "ok");
});

test("a lamp already in its updater, and one that updates in its app, aren't asked", async () => {
  for (const make of [
    () => {
      const d = new FakeDevice();
      d.mode = "loader";
      d.welcome = d.makeWelcome();
      return d;
    },
    () => FakeDevice.inAppDevice(),
  ]) {
    const dev = make();
    dev.updateLink = () => Promise.reject(new Error("must not be asked"));
    const r = await updateFirmware(dev, pkg(compressibleImage(20_000), 1_014_000, true, dev.inApp ? 16 : 0), fast);
    assert.equal(r.outcome, "ok");
  }
});

test("a P4 lamp that can't take an old version says why, without a code", async () => {
  const dev = FakeDevice.inAppDevice();
  dev.otaBegin = async () => dev.status("STATE_FAILED", "radio_layout");
  await assert.rejects(updateFirmware(dev, pkg(new Uint8Array(9000).fill(0xe9), 7, true, 16), fast), (e: unknown) => {
    assert.ok(e instanceof OtaError);
    assert.equal(e.code, "radio_layout");
    assert.equal(e.message, "This lamp can't go back to a version before 1.19.4.");
    return true;
  });
});

const REFUSED = "The lamp refused this version (code made_up_code). Pick a newer one, or tell us the code.";

test("a refusal this app has no words for: what to do, and the code", async () => {
  // To the app, to a lamp in its updater, to one that updates in its app and to one that
  // downloads by itself; over Wi-Fi and over Bluetooth.
  const inUpdater = new FakeDevice();
  inUpdater.mode = "loader";
  inUpdater.welcome = inUpdater.makeWelcome();
  for (const dev of [new FakeDevice(), inUpdater, FakeDevice.inAppDevice()]) {
    for (const overBluetooth of [false, true]) {
      (dev as FakeDevice & { overBluetooth?: boolean }).overBluetooth = overBluetooth;
      dev.otaBegin = async () => dev.status("STATE_FAILED", "made_up_code");
      await assert.rejects(updateFirmware(dev, pkg(new Uint8Array(9000).fill(0xe9), 7, true, dev.inApp ? 16 : 0), fast), (e: unknown) => {
        assert.ok(e instanceof OtaError);
        assert.equal(e.code, "made_up_code");
        assert.equal(e.message, REFUSED);
        assert.equal(rescueErrorText(e), REFUSED, "the Bluetooth rescue says the same");
        return true;
      });
    }
  }
  const pulls = new FakeDevice();
  pulls.otaBegin = async () => pulls.status("STATE_FAILED", "made_up_code");
  await assert.rejects(pullUpdate(pulls, pkg(new Uint8Array(9000).fill(0xe9), 7).slice(0, 108), fast), (e: unknown) => (e as Error).message === REFUSED);
});

test("refused after everything was sent, or stopped on the way: the code too", async () => {
  const end = FakeDevice.inAppDevice();
  end.otaFinish = async () => end.status("STATE_FAILED", "made_up_code");
  await assert.rejects(updateFirmware(end, pkg(new Uint8Array(9000).fill(0xe9), 7, true, 16), fast), (e: unknown) => (e as Error).message === REFUSED);
  const mid = FakeDevice.inAppDevice();
  mid.otaChunk = async () => mid.status("STATE_FAILED", "made_up_code");
  await assert.rejects(updateFirmware(mid, pkg(new Uint8Array(9000).fill(0xe9), 7, true, 16), fast), /The lamp stopped the update \(code made_up_code\)\. Try again\./);
});

/** Locked (kiosk mode): every new connection starts locked, the updater has no lock. */
function lockedDevice(dev: FakeDevice): { dev: FakeDevice; unlock: () => Promise<boolean>; asked: () => number } {
  const begin = dev.otaBegin.bind(dev);
  let open: WelcomeMessage | null = null;
  let asked = 0;
  dev.otaBegin = async (m) => {
    if (dev.mode === "app" && open !== dev.welcome) throw new ServerErrorReply("kiosk_locked", "not available while the kiosk is locked");
    return begin(m);
  };
  return { dev, unlock: async () => (asked++, (open = dev.welcome), true), asked: () => asked };
}

test("a lamp in kiosk mode is unlocked with the password this app knows, and updated", async () => {
  for (const make of [() => new FakeDevice(), () => FakeDevice.inAppDevice()]) {
    const l = lockedDevice(make());
    const r = await updateFirmware(l.dev, pkg(compressibleImage(20_000), 1_014_000, true, l.dev.inApp ? 16 : 0), { ...fast, unlock: l.unlock });
    assert.equal(r.outcome, "ok");
    assert.equal(l.asked(), 1);
  }
});

test("a locked lamp without its password here: said at once, not after a wait", async () => {
  for (const make of [() => new FakeDevice(), () => FakeDevice.inAppDevice()]) {
    for (const unlock of [undefined, async () => false]) {
      const l = lockedDevice(make());
      const opts = { ...fast, reconnectMs: 60_000, ...(unlock ? { unlock } : {}) };
      const t0 = Date.now();
      await assert.rejects(updateFirmware(l.dev, pkg(compressibleImage(20_000), 1_014_000, true, l.dev.inApp ? 16 : 0), opts), (e: unknown) => {
        assert.ok(e instanceof OtaError);
        assert.equal(e.code, "kiosk_locked");
        assert.match(e.message, /in kiosk mode, and this app doesn't have its password/);
        return true;
      });
      assert.ok(Date.now() - t0 < 30_000, "it didn't wait for a restart that never comes");
    }
  }
});

/** A P4 over Bluetooth whose frame buffer drops a chunk over 1536 bytes unanswered, though it
 * reports max_chunk 4096 (#2435). */
function p4OverBluetooth(waiting: boolean): { dev: FakeDevice & { overBluetooth?: boolean }; sizes: number[] } {
  const dev = FakeDevice.inAppDevice() as FakeDevice & { overBluetooth?: boolean };
  dev.overBluetooth = true;
  dev.link = { bluetooth: true, wifi: waiting ? null : "joined" };
  const make = dev.makeWelcome.bind(dev);
  dev.makeWelcome = () => {
    const w = make() as WelcomeMessage & { features?: string[]; safeStart?: unknown };
    w.features = [...(w.features ?? []), "ota_pipeline", "tls_rx16k"];
    if (waiting && dev.appVersion === 0) w.safeStart = { waitingForUpdate: true };
    return w;
  };
  dev.welcome = dev.makeWelcome();
  const sizes: number[] = [];
  const chunk = dev.otaChunk.bind(dev);
  dev.otaChunk = (offset, data, inflatedLen) => {
    sizes.push(data.length);
    if (data.length > 1500) return Promise.reject(new Error("timed out after 8000 ms waiting for ota_status"));
    return chunk(offset, data, inflatedLen);
  };
  return { dev, sizes };
}

test("a P4 that waits for an update takes it over Bluetooth, in chunks its frame buffer holds", async () => {
  const { dev, sizes } = p4OverBluetooth(true);
  const r = await updateFirmware(dev, pkg(compressibleImage(20_000), 1_020_000, true, 16), fast);
  assert.equal(r.outcome, "ok");
  assert.equal(r.resumes, 0);
  assert.equal(Math.max(...sizes), 1024);
});

test("a chunk size the lamp states below that is kept", async () => {
  const { dev, sizes } = p4OverBluetooth(true);
  dev.maxChunk = 512;
  await updateFirmware(dev, pkg(compressibleImage(9000), 1_020_000, true, 16), fast);
  assert.equal(Math.max(...sizes), 512);
});

test("a dropped Bluetooth connection mid-update: it goes on where the lamp stopped", async () => {
  const { dev, sizes } = p4OverBluetooth(true);
  dev.failNextChunkAt = 90_000; // the lamp notes its place every 64 KB
  const r = await updateFirmware(dev, pkg(compressibleImage(100_000), 1_020_000, true, 16), fast);
  assert.equal(r.outcome, "ok");
  assert.equal(r.resumes, 1);
  assert.ok(sizes.length <= 130, `not from the start again: ${sizes.length} chunks`);
});

test("a P4 that runs normally still asks for Wi-Fi when connected over Bluetooth", async () => {
  const { dev, sizes } = p4OverBluetooth(false);
  await assert.rejects(
    updateFirmware(dev, pkg(compressibleImage(9000), 1_020_000, true, 16), fast),
    (e) => e instanceof OtaError && e.code === "needs_wifi" && /connect to the lamp over Wi-Fi/.test(e.message),
  );
  assert.equal(sizes.length, 0, "nothing was sent");
});

test("Bluetooth is allowed only for a lamp that waits for an update", () => {
  assert.equal(updateWifiProblem({ bluetooth: true, wifi: null }, true), null);
  assert.match(updateWifiProblem({ bluetooth: true, wifi: null }) ?? "", /connected over Bluetooth/);
});

test("the time left goes by the measured speed, and says nothing before there is one", () => {
  assert.equal(timeLeftText(5_000, 900_000, 3_000), "");
  assert.equal(timeLeftText(0, 900_000, 60_000), "");
  assert.equal(timeLeftText(100_000, 900_000, 60_000), "about 9 minutes left");
  assert.equal(timeLeftText(900_000, 100_000, 60_000), "less than a minute left");
});

/** Before the update starts nothing has happened to the lamp: a drop only means waiting. */
test("an update started while the lamp is disconnected begins once it is back", async () => {
  const dev = new FakeDevice();
  dev.drop(30);
  const said: string[] = [];
  const r = await updateFirmware(dev, pkg(new Uint8Array(9000).fill(0xe9), 7), { ...fast, onProgress: (p) => said.push(p.message ?? "") });
  assert.equal(r.outcome, "ok");
  assert.equal(said[0], "Waiting for the lamp to reconnect…");
});

test("the connection drops during the questions before the update: they are asked again", async () => {
  const dev = new FakeDevice();
  const link = dev.updateLink.bind(dev);
  let drops = 2;
  dev.updateLink = () => {
    if (drops-- <= 0) return link();
    dev.drop(5);
    return Promise.reject(new Error("socket closed"));
  };
  assert.equal((await updateFirmware(dev, pkg(new Uint8Array(9000).fill(0xe9), 7), fast)).outcome, "ok");
});

test("a dead connection that still looks open is replaced, once; then the user hears of it", async () => {
  const dev = new FakeDevice();
  const ask = dev.getOtaStatus.bind(dev);
  let silent = 1;
  let asked = 0;
  dev.getOtaStatus = () => {
    asked++;
    if (silent-- <= 0) return ask();
    dev.drop(5, true);
    return Promise.reject(new Error("timed out after 8000 ms waiting for ota_status"));
  };
  assert.equal((await updateFirmware(dev, pkg(new Uint8Array(9000).fill(0xe9), 7), fast)).outcome, "ok");
  silent = 99;
  asked = 0;
  await assert.rejects(updateFirmware(dev, pkg(new Uint8Array(9000).fill(0xe9), 8), fast), /timed out/);
  assert.equal(asked, 2);
});

test("a lamp that doesn't come back: the update never started, and says so", async () => {
  const dev = new FakeDevice();
  dev.welcome = null;
  await assert.rejects(
    updateFirmware(dev, pkg(new Uint8Array(9000).fill(0xe9), 7), { ...fast, reconnectMs: 20 }),
    (e: unknown) => e instanceof OtaError && e.code === "not_connected",
  );
  assert.equal(dev.handoffs, 0);
});

test("a version below the lamp's floor is refused in words, not with a code", async () => {
  const dev = FakeDevice.inAppDevice();
  dev.otaBegin = async () => dev.status("STATE_FAILED", "security_floor");
  await assert.rejects(updateFirmware(dev, pkg(new Uint8Array(9000).fill(0xe9), 7, true, 16), fast), (e: unknown) => {
    assert.ok(e instanceof OtaError);
    assert.equal(e.code, "security_floor");
    assert.match(e.message, /too old for the lamp.*Pick 1\.20\.0 or newer.*USB cable/s);
    return true;
  });
});

test("before an update that can't be undone over the air, the sheet says so", () => {
  assert.match(oneWayText("1.19.5", "1.20.0")!, /no way back to 1\.19\.5 over Wi-Fi or Bluetooth/);
  assert.match(oneWayText("1.18.0", "1.21.3")!, /USB cable/);
  assert.equal(oneWayText("1.20.0", "1.21.0"), null, "already past it");
  assert.equal(oneWayText("1.19.4", "1.19.5"), null);
  assert.equal(oneWayText("", "1.20.0"), null, "version unknown");
});

test("over Bluetooth, a version below the lamp's floor is refused in words too", () => {
  const e = new OtaError("security_floor");
  assert.match(rescueErrorText(e), /too old for the lamp.*USB cable/s);
});
