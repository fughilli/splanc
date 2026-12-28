/** An install over USB never writes over settings that haven't been copied yet
 * (flash/installSteps.ts, #2041): the real install steps against a simulated lamp, with
 * the power cut after every flash step, and a second install after each cut. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { install, OLD_STORAGE_OFFSET, SettingsNotCopiedError, settingsCopied, type FlashImage, type InstallIO } from "../src/flash/installSteps";
import type { FlashManifest } from "../src/flash/manifest";
import { hasNamedSuperblock, hasOtaLayout, parsePartitionTable } from "../src/flash/partitionTable";

const SECTOR = 4096;
/** How much one write step covers: the power can go between any two. */
const STEP = 16 * SECTOR;
const AREA = 0x160000;
const AREA_SIZE = 0x60000;
const APP = 0x1c0000;
const enc = new TextEncoder();
const dec = new TextDecoder();

function table(rows: [string, number, number, number, number][]): Uint8Array {
  const out = new Uint8Array(0xc00).fill(0xff);
  const dv = new DataView(out.buffer);
  rows.forEach(([label, type, subtype, offset, size], i) => {
    const o = i * 32;
    out.set([0xaa, 0x50, type, subtype], o);
    dv.setUint32(o + 4, offset, true);
    dv.setUint32(o + 8, size, true);
    out.fill(0, o + 12, o + 32);
    out.set(enc.encode(label), o + 12);
  });
  return out;
}
const OLD_TABLE = table([
  ["app0", 0, 0x10, 0x10000, 0x300000],
  ["spiffs", 1, 0x82, OLD_STORAGE_OFFSET, 0xe0000],
]);
const NEW_TABLE = table([
  ["loader", 0, 0x00, 0x10000, 0x150000],
  ["spiffs", 1, 0x82, AREA, AREA_SIZE],
  ["app", 0, 0x10, APP, 0x240000],
]);

const LOADER = new Uint8Array(0x20000).fill(0x4c);
const APP_IMAGE = new Uint8Array(0x160000).fill(0x41); // reaches past OLD_STORAGE_OFFSET, like the real one
const IMAGES: FlashImage[] = [
  { offset: 0x0, data: new Uint8Array(0x5000).fill(0x42) },
  { offset: 0x8000, data: NEW_TABLE },
  { offset: 0x10000, data: LOADER },
  { offset: APP, data: APP_IMAGE },
];
const MANIFEST: FlashManifest = {
  chip: "esp32c6",
  flashMode: "keep",
  flashFreq: "keep",
  flashSize: "keep",
  images: [],
  ota: { layout: "loader-app-v1", appOffset: APP, phase1Below: APP, waitSeconds: 30 },
};
const SETTINGS = { "map.pb": "m".repeat(900), "topology.pb": "t".repeat(300), "tls.pem": "identity" };

class PowerCut extends Error {}

/** 4 MB of flash, a stand-in file system (littlefs's name where littlefs has it, then the
 * files as JSON) and the updater's fs_prepare() (firmware/loader/loader_main.cpp). */
class Lamp implements InstallIO {
  flash = new Uint8Array(0x400000).fill(0xff);
  steps = 0;
  cutAfter = Infinity;
  /** The updater formats only a blank area (the firmware from 1.20.0 on). */
  strict = true;
  /** The updater is reset after this many of its own steps (a copy slower than the wait). */
  updaterSteps = Infinity;
  /** This file can't be copied. */
  bad = "";
  lines: string[] = [];

  private step(): void {
    if (this.steps >= this.cutAfter) throw new PowerCut();
    this.steps++;
  }
  log(line: string): void {
    this.lines.push(line);
  }
  read(offset: number, size: number): Promise<Uint8Array> {
    return Promise.resolve(this.flash.slice(offset, offset + size));
  }
  async write(images: FlashImage[]): Promise<void> {
    for (const im of images) {
      for (let o = 0; o < im.data.length; o += STEP) {
        this.step();
        const at = im.offset + o;
        const part = im.data.subarray(o, o + STEP);
        this.flash.fill(0xff, at, at + Math.ceil(part.length / SECTOR) * SECTOR);
        this.flash.set(part, at);
      }
    }
  }
  async runUpdater(): Promise<void> {
    this.boot(this.updaterSteps);
  }

  files(at: number): Record<string, string> | null {
    const head = this.flash.subarray(at, at + 2 * SECTOR);
    if (!hasNamedSuperblock(head)) return null;
    const body = head.subarray(16);
    return JSON.parse(dec.decode(body.subarray(0, body.indexOf(0x0a, body.indexOf(0x7d))))) as Record<string, string>;
  }
  store(at: number, files: Record<string, string>): void {
    // The marker's line also stands in the raw bytes, as littlefs keeps a short file.
    const block = new Uint8Array(2 * SECTOR).fill(0xff);
    block.set(enc.encode("littlefs"), 8);
    block.set(enc.encode(`${JSON.stringify(files)}\n${files[".ota_migrated"] ?? ""}`), 16);
    this.flash.set(block, at);
  }
  has(im: FlashImage): boolean {
    for (let i = 0; i < im.data.length; i++) if (this.flash[im.offset + i] !== im.data[i]) return false;
    return true;
  }

  areaIs(value: number): boolean {
    for (let i = AREA; i < AREA + AREA_SIZE; i++) if (this.flash[i] !== value) return false;
    return true;
  }

  /** Power on: the app if it is whole, else the updater if it and its table are there. */
  boot(limit = Infinity): void {
    const newTable = hasOtaLayout(parsePartitionTable(this.flash.subarray(0x8000, 0x8c00)));
    if (!newTable || !this.has(IMAGES[2]!) || this.has(IMAGES[3]!)) return;
    let left = limit;
    const own = (): boolean => {
      if (left-- <= 0) return false;
      this.step();
      return true;
    };
    const now = this.files(AREA);
    if (now?.[".ota_migrated"] !== undefined) return;
    const old = this.files(OLD_STORAGE_OFFSET);
    if (!now || old) {
      if (!old && this.strict && !this.areaIs(0xff)) return;
      if (!own()) return;
      this.store(AREA, {});
    }
    const out: Record<string, string> = {};
    let copied = 0;
    let failed = 0;
    for (const [name, data] of Object.entries(old ?? {})) {
      if (!own()) return;
      if (name === this.bad) failed++;
      else {
        out[name] = data;
        copied++;
      }
      this.store(AREA, out);
    }
    if (!own()) return;
    this.store(AREA, { ...out, ".ota_migrated": `legacy=${old ? 1 : 0} copied=${copied} failed=${failed}\n` });
  }
}

function oldLamp(strict = true): Lamp {
  const lamp = new Lamp();
  lamp.strict = strict;
  lamp.flash.fill(0x5a, 0, 0x23c000); // its bootloader and program, over the new storage area
  lamp.flash.set(OLD_TABLE, 0x8000);
  lamp.store(OLD_STORAGE_OFFSET, SETTINGS);
  return lamp;
}

const settingsOf = (lamp: Lamp, at: number): Record<string, string> | null => {
  const f = lamp.files(at);
  if (f) delete f[".ota_migrated"];
  return f;
};
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The settings exist in full somewhere: in the old place, or copied and marked so. */
function safe(lamp: Lamp): boolean {
  if (same(settingsOf(lamp, OLD_STORAGE_OFFSET), SETTINGS)) return true;
  return settingsCopied(lamp.flash.subarray(AREA, AREA + AREA_SIZE)) && same(settingsOf(lamp, AREA), SETTINGS);
}
function assertInstalled(lamp: Lamp, what: string): void {
  assert.ok(IMAGES.every((im) => lamp.has(im)), `${what}: every image is written`);
  assert.ok(same(settingsOf(lamp, AREA), SETTINGS), `${what}: the settings are in the new place`);
}

type Installer = (lamp: Lamp) => Promise<void>;
const NOW: Installer = (lamp) => install(lamp, MANIFEST, IMAGES);
/** App 1.22.1 and older: the partition table alone decided, a formatted area was proof. */
const BEFORE: Installer = async (lamp) => {
  if (hasOtaLayout(parsePartitionTable(await lamp.read(0x8000, 0xc00)))) return lamp.write(IMAGES);
  await lamp.write(IMAGES.filter((im) => im.offset < APP));
  await lamp.runUpdater();
  if (!hasNamedSuperblock(await lamp.read(AREA, 2 * SECTOR))) throw new SettingsNotCopiedError();
  await lamp.write(IMAGES.filter((im) => im.offset >= APP));
};

/** First install cut after every step; the lamp maybe powered up in between; then the
 * second. Returns the cuts after which the settings were gone. */
async function everyCut(first: Installer, second: Installer, strict: boolean, powerUp: boolean): Promise<number[]> {
  const whole = oldLamp(strict);
  await first(whole);
  const lost: number[] = [];
  for (let cut = 0; cut < whole.steps; cut++) {
    const lamp = oldLamp(strict);
    lamp.cutAfter = cut;
    await assert.rejects(first(lamp), PowerCut);
    lamp.cutAfter = Infinity;
    if (!safe(lamp)) {
      lost.push(cut);
      continue;
    }
    if (powerUp) lamp.boot();
    await second(lamp);
    if (safe(lamp)) assertInstalled(lamp, `cut after ${cut}`);
    else lost.push(cut);
  }
  return lost;
}

test("an old lamp keeps its settings, with either updater", async () => {
  for (const strict of [true, false]) {
    const lamp = oldLamp(strict);
    await NOW(lamp);
    assertInstalled(lamp, `strict=${strict}`);
    assert.equal(lamp.files(OLD_STORAGE_OFFSET), null); // the app covers it now
  }
});

test("cut after any step, then installed again: the settings are kept", async () => {
  for (const strict of [true, false]) {
    for (const powerUp of [true, false]) {
      assert.deepEqual(await everyCut(NOW, NOW, strict, powerUp), [], `strict=${strict} powerUp=${powerUp}`);
    }
  }
});

test("an install by an older app was cut, then this one: the settings are kept", async () => {
  for (const powerUp of [true, false]) assert.deepEqual(await everyCut(BEFORE, NOW, false, powerUp), [], `powerUp=${powerUp}`);
});

test("this simulation does catch the older app's mistake", async () => {
  assert.notDeepEqual(await everyCut(BEFORE, BEFORE, false, false), []);
});

test("a copy that isn't finished, or missed a file, stops the install before the app", async () => {
  const slow = oldLamp();
  slow.updaterSteps = 2; // formatted, one file copied
  await assert.rejects(NOW(slow), SettingsNotCopiedError);
  assert.ok(hasNamedSuperblock(slow.flash.subarray(AREA))); // what the older check took as proof
  assert.ok(safe(slow));
  slow.updaterSteps = Infinity;
  await NOW(slow);
  assertInstalled(slow, "second try");

  const bad = oldLamp();
  bad.bad = "map.pb";
  await assert.rejects(NOW(bad), SettingsNotCopiedError);
  await assert.rejects(NOW(bad), SettingsNotCopiedError);
  assert.ok(safe(bad));
  bad.bad = "";
  await NOW(bad); // the updater gets to try again, though it had marked its copy done
  assertInstalled(bad, "third try");
});

test("a reinstall leaves the storage area alone", async () => {
  const lamp = oldLamp();
  await NOW(lamp);
  const edited = { "map.pb": "a newer map", ".ota_migrated": "legacy=1 copied=3 failed=0\n" };
  lamp.store(AREA, edited);
  await NOW(lamp);
  assert.deepEqual(lamp.files(AREA), edited);
});

test("a board that ran other firmware: its storage area is cleared, in one pass", async () => {
  const lamp = new Lamp();
  lamp.flash.fill(0x5a);
  lamp.flash.set(OLD_TABLE, 0x8000);
  await NOW(lamp);
  assert.ok(IMAGES.every((im) => lamp.has(im)));
  assert.ok(lamp.areaIs(0xff));
});

test("reads that fail or disagree about old settings: nothing is written", async () => {
  for (const kind of ["fail", "flicker"]) {
    const lamp = oldLamp();
    const read = lamp.read.bind(lamp);
    let n = 0;
    lamp.read = async (offset, size) => {
      const out = await read(offset, size);
      if (offset !== OLD_STORAGE_OFFSET) return out;
      if (kind === "fail") throw new Error("timeout");
      out[100] = n++;
      return out;
    };
    await assert.rejects(NOW(lamp), /nothing was written/);
    assert.equal(lamp.steps, 0);
  }
});

test("reads of the new storage area that fail leave it alone", async () => {
  const lamp = new Lamp();
  lamp.flash.fill(0x5a);
  const read = lamp.read.bind(lamp);
  lamp.read = (offset, size) => (offset === AREA ? Promise.reject(new Error("timeout")) : read(offset, size));
  await NOW(lamp);
  assert.ok(lamp.areaIs(0x5a));
});

test("an ESP32-P4: foreign storage is cleared, its own is kept, though it is where an old C6 has it", async () => {
  const { ota: _ota, ...plain } = MANIFEST;
  const p4: FlashManifest = { ...plain, chip: "esp32p4" };
  const images: FlashImage[] = [
    { offset: 0x2000, data: new Uint8Array(0x5000).fill(0x42) },
    { offset: 0x8000, data: OLD_TABLE }, // the same offsets as the P4's own table
    { offset: 0x10000, data: LOADER },
  ];
  const live = new Lamp();
  live.flash.set(OLD_TABLE, 0x8000);
  live.store(OLD_STORAGE_OFFSET, SETTINGS);
  await install(live, p4, images);
  assert.ok(images.every((im) => live.has(im)));
  assert.deepEqual(live.files(OLD_STORAGE_OFFSET), SETTINGS);

  const foreign = new Lamp();
  foreign.flash.fill(0x5a);
  await install(foreign, p4, images);
  assert.ok(images.every((im) => foreign.has(im)));
  assert.ok(foreign.has({ offset: OLD_STORAGE_OFFSET, data: new Uint8Array(0xe0000).fill(0xff) }));
  assert.equal(foreign.flash[OLD_STORAGE_OFFSET + 0xe0000], 0x5a);
});

test("a package that names no storage area is written as it is", async () => {
  const lamp = new Lamp();
  const { ota: _ota, ...plain } = MANIFEST;
  await install(lamp, plain, IMAGES.slice(0, 1));
  assert.equal(lamp.steps, 1);
});
