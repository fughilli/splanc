/** Preparing a lamp's updater (net/loaderWrite.ts) and the update that follows, against a
 * simulated lamp that takes a loader as the firmware does (ota_ldr_write.cpp). */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { WelcomeMessage } from "@ledmapper/protocol";
import { parseFlashManifest } from "../src/flash/manifest";
import type { OtaStatusFlat } from "../src/net/proto";
import { LOADER_RECORD, loaderChunkLen, prepareText, prepareUpdater, splitLoaderPackage, writeLoader } from "../src/net/loaderWrite";
import { inLoader, LOADER_UNPROVEN_TEXT, MANIFEST_LEN, OtaError, PROVING_TEXT, updateFirmware, type OtaDevice, type UpdateLink } from "../src/net/otaUpdate";

function manifest(version: number, size: number, flags: number): Uint8Array {
  const m = new Uint8Array(MANIFEST_LEN);
  const dv = new DataView(m.buffer);
  dv.setUint32(0, version, true);
  dv.setUint32(4, size, true);
  dv.setUint32(40, flags, true);
  return m;
}

const SIZE = 10_000; // three blocks, the last one short
const STREAM = SIZE + 3 * 32;

function loaderPkg(version: number, flags = 3): Uint8Array {
  const out = new Uint8Array(MANIFEST_LEN + STREAM);
  out.set(manifest(version, SIZE, flags));
  for (let i = 0; i < STREAM; i++) out[MANIFEST_LEN + i] = (i * 7 + version) & 255;
  return out;
}

function appPkg(): Uint8Array {
  const image = new Uint8Array(5000).fill(9);
  const out = new Uint8Array(MANIFEST_LEN + image.length);
  out.set(manifest(1_020_000, image.length, 0));
  out.set(image, MANIFEST_LEN);
  return out;
}

class Lamp implements OtaDevice {
  mode: "app" | "loader" = "app";
  /** The updater in place: none usable, written but not started yet, or good. */
  updater: "none" | "written" | "good" = "none";
  failedHere = 0; // the version that gave up on this lamp
  refuse = "";
  took: number[] = [];
  chunks: [number, number][] = [];
  begins: number[] = [];
  damageOnce = -1;
  damageAlways = false;
  dropAt = -1;
  silentAt = -1;
  visits = 0;
  fresh = 0;
  welcome: WelcomeMessage | null = this.hello();
  private session: { version: number; total: number } | null = null;
  private listeners: ((w: WelcomeMessage) => void)[] = [];

  hello(): WelcomeMessage {
    return { type: "welcome", ...(this.mode === "loader" ? { ota: { mode: "MODE_LOADER" } } : {}) } as unknown as WelcomeMessage;
  }
  updateLink(): Promise<UpdateLink> {
    return Promise.resolve({ bluetooth: false, wifi: "joined", ssid: "Home" });
  }
  waitForWelcome(pred: (w: WelcomeMessage) => boolean): Promise<WelcomeMessage> {
    return new Promise((resolve) => {
      const l = (w: WelcomeMessage): void => {
        if (!pred(w)) return;
        this.listeners = this.listeners.filter((x) => x !== l);
        resolve(w);
      };
      this.listeners.push(l);
    });
  }
  private back(...modes: ("app" | "loader")[]): void {
    this.welcome = null;
    void (async () => {
      for (const m of modes) {
        await new Promise((r) => setTimeout(r, 5));
        this.mode = m;
        this.welcome = this.hello();
        for (const l of [...this.listeners]) l(this.welcome);
      }
    })();
  }
  expectRestart(): void {
    this.fresh++;
    if (this.welcome) this.back(this.mode);
  }
  st(state: string, error = "", offset = this.took.length): OtaStatusFlat {
    return { mode: "", state, error, offset, maxChunk: 1024, version: 0 } as unknown as OtaStatusFlat;
  }
  getOtaStatus(): Promise<OtaStatusFlat> {
    return Promise.resolve(this.st("STATE_IDLE", "", 0));
  }
  /** This package is refused at its first block: older than the lamp's proven updater. */
  noMarker = 0;
  async otaBegin(m: Uint8Array): Promise<OtaStatusFlat> {
    const dv = new DataView(m.buffer, m.byteOffset);
    const version = dv.getUint32(0, true);
    if ((dv.getUint32(40, true) & 1) === 0) {
      if (this.mode === "loader") return this.st("STATE_RECEIVING", "", 0);
      if (this.updater === "none") return this.st("STATE_FAILED", "loader_unproven");
      if (this.updater === "written") {
        this.visits++;
        this.updater = "good";
        this.back("loader", "app"); // its updater answers for a moment
        return this.st("STATE_REBOOTING", "proving_loader");
      }
      this.back("loader");
      return this.st("STATE_REBOOTING");
    }
    this.begins.push(version);
    if (this.refuse) return this.st("STATE_FAILED", this.refuse);
    if (this.failedHere === version) return this.st("STATE_FAILED", "loader_failed_here");
    if (this.session?.version !== version) this.took = [];
    this.took.length -= this.took.length % LOADER_RECORD; // a started record isn't kept
    this.session = { version, total: STREAM };
    return this.st("STATE_RECEIVING");
  }
  async otaChunk(offset: number, data: Uint8Array, inflatedLen?: number): Promise<OtaStatusFlat> {
    assert.equal(inflatedLen, undefined, "never compressed");
    if (this.mode === "loader") return this.st("STATE_RECEIVING", "", offset + data.length);
    if (this.dropAt >= 0 && offset >= this.dropAt) {
      this.dropAt = -1;
      this.back("app");
      throw new Error("socket closed");
    }
    if (this.silentAt >= 0 && offset >= this.silentAt) {
      this.silentAt = -1;
      throw new Error("timed out waiting for ota_status");
    }
    assert.equal(offset, this.took.length);
    assert.equal(Math.floor(offset / LOADER_RECORD), Math.floor((offset + data.length - 1) / LOADER_RECORD), "one record per chunk");
    this.chunks.push([offset, data.length]);
    if (this.noMarker === this.session?.version && offset + data.length >= LOADER_RECORD) return this.st("STATE_FAILED", "no_marker", 0);
    const start = offset - (offset % LOADER_RECORD);
    this.took.push(...data);
    const end = this.took.length === STREAM || this.took.length % LOADER_RECORD === 0;
    if (end && (this.damageAlways || start === this.damageOnce)) {
      this.damageOnce = -1;
      this.took.length = start;
      return this.st("STATE_RECEIVING", "bad_chunk");
    }
    if (this.took.length < STREAM) return this.st("STATE_RECEIVING");
    this.updater = "written";
    return this.st("STATE_INSTALLED");
  }
  otaFinish(): Promise<OtaStatusFlat> {
    this.back("app");
    return Promise.resolve(this.st("STATE_INSTALLED"));
  }
  otaReboot(): Promise<OtaStatusFlat> {
    return Promise.resolve(this.st("STATE_REBOOTING"));
  }
}

const sent = (p: Uint8Array): number[] => [...p.subarray(MANIFEST_LEN)];
const code = (c: string) => (e: unknown) => e instanceof OtaError && e.code === c;

test("a loader package goes over in chunks that stay within one record", async () => {
  const lamp = new Lamp();
  const seen: number[] = [];
  await writeLoader(lamp, loaderPkg(1), { onProgress: (n) => seen.push(n) });
  assert.deepEqual(lamp.took, sent(loaderPkg(1)));
  assert.deepEqual(lamp.chunks.slice(0, 6), [[0, 1024], [1024, 1024], [2048, 1024], [3072, 1024], [4096, 32], [4128, 1024]]);
  assert.equal(seen.at(-1), STREAM);
  assert.equal(loaderChunkLen(STREAM - 10, STREAM, 1024), 10);
});

test("a damaged block is sent again; one that never arrives whole ends it", async () => {
  const lamp = new Lamp();
  lamp.damageOnce = LOADER_RECORD;
  await writeLoader(lamp, loaderPkg(1));
  assert.deepEqual(lamp.took, sent(loaderPkg(1)));
  const bad = new Lamp();
  bad.damageAlways = true;
  await assert.rejects(writeLoader(bad, loaderPkg(1)), code("bad_chunk"));
});

test("a dropped or silent connection: goes on from the last whole block", async () => {
  for (const how of ["dropAt", "silentAt"] as const) {
    const lamp = new Lamp();
    lamp[how] = LOADER_RECORD + 1024;
    let lost = 0;
    await writeLoader(lamp, loaderPkg(1), { onProgress: (_n, _t, l) => (lost += l ? 1 : 0) });
    assert.deepEqual(lamp.took, sent(loaderPkg(1)), how);
    assert.equal(lamp.begins.length, 2);
    assert.equal(lost, 1);
    assert.equal(lamp.chunks.filter(([o]) => o === 0).length, 1, "the first block isn't sent again");
    assert.equal(lamp.fresh, how === "silentAt" ? 1 : 0);
  }
});

test("an updater that gave up here is replaced by the one to go back to", async () => {
  const lamp = new Lamp();
  lamp.failedHere = 2;
  assert.equal(await prepareUpdater(lamp, { loader: loaderPkg(2), back: loaderPkg(1) }), "earlier");
  assert.deepEqual(lamp.begins, [2, 1]);
  assert.deepEqual(lamp.took, sent(loaderPkg(1)));
  const alone = new Lamp();
  alone.failedHere = 2;
  await assert.rejects(prepareUpdater(alone, { loader: loaderPkg(2) }), code("loader_failed_here"));
  await assert.rejects(prepareUpdater(new Lamp(), {}), code("no_package"));
});

test("a lamp with a proven newer updater refuses the earlier one: nothing left to do, no error", async () => {
  const lamp = new Lamp();
  lamp.failedHere = 2;
  lamp.noMarker = 1;
  assert.equal(await prepareUpdater(lamp, { loader: loaderPkg(2), back: loaderPkg(1, 7) }), "working");
  assert.deepEqual(lamp.begins, [2, 1], "asked once");
  // Without the mark, the refusal doesn't mean that a working updater is in place.
  const plain = new Lamp();
  plain.failedHere = 2;
  plain.noMarker = 1;
  await assert.rejects(prepareUpdater(plain, { loader: loaderPkg(2), back: loaderPkg(1) }), code("no_marker"));
  // The new updater itself refused that way is an error: the file is not right for the lamp.
  const other = new Lamp();
  other.noMarker = 2;
  await assert.rejects(prepareUpdater(other, { loader: loaderPkg(2), back: loaderPkg(1) }), code("no_marker"));
  assert.deepEqual(other.begins, [2]);
});

test("other refusals end it with words for them, and the other package isn't tried", async () => {
  for (const c of ["wifi_only", "not_proven", "needs_starts", "bad_signature"]) {
    const lamp = new Lamp();
    lamp.refuse = c;
    await assert.rejects(prepareUpdater(lamp, { loader: loaderPkg(2), back: loaderPkg(1) }), (e: Error) => code(c)(e) && e.message === prepareText(c));
    assert.equal(lamp.begins.length, 1);
  }
});

test("a file that isn't a whole loader package is not sent", () => {
  assert.throws(() => splitLoaderPackage(loaderPkg(1, 0)), code("bad_package"));
  assert.throws(() => splitLoaderPackage(loaderPkg(1, 1)), code("bad_package"));
  assert.throws(() => splitLoaderPackage(loaderPkg(1).slice(0, -1)), code("bad_package"));
});

test("the update: refused, prepared, the visit to the new updater waited out, then sent", async () => {
  const lamp = new Lamp();
  const opts = { restartSettleMs: 0, sleep: () => Promise.resolve() };
  await assert.rejects(updateFirmware(lamp, appPkg(), opts), (e: Error) => code("loader_unproven")(e) && e.message === LOADER_UNPROVEN_TEXT);
  assert.equal(await prepareUpdater(lamp, { loader: loaderPkg(2) }), "new");
  const lines: string[] = [];
  let began = 0;
  const begin = lamp.otaBegin.bind(lamp);
  lamp.otaBegin = (m) => {
    // During the visit its updater answers too: nothing may be sent to it then.
    if (lamp.visits === 1 && inLoader(lamp.welcome) && began < 2) assert.fail("sent to the updater during the visit");
    began++;
    return begin(m);
  };
  await updateFirmware(lamp, appPkg(), { ...opts, healthMs: 1, onProgress: (p) => void (p.message && lines.push(p.message)) }).catch(() => undefined);
  assert.equal(lamp.visits, 1);
  assert.ok(lines.includes(PROVING_TEXT));
  assert.equal(began, 3, "offered, offered again after the visit, begun in the updater");
});

test("a release's flash.json names its updater packages", () => {
  const m = parseFlashManifest({
    images: [{ file: "a.bin", offset: 0 }],
    chip: "esp32c6",
    ota: { app_offset: 0x1c0000, package: "a.ota", loader_package: "l.ota", loader_return_package: "r.ota" },
  });
  assert.equal(m.ota?.loaderPackage, "l.ota");
  assert.equal(m.ota?.loaderReturnPackage, "r.ota");
});

test("a refused updater without words of its own: what to do, and the code", async () => {
  assert.equal(
    prepareText("made_up_code"),
    "The lamp refused this part of the update (code made_up_code). It keeps running as it is. Pick a newer version, or tell us the code.",
  );
});
