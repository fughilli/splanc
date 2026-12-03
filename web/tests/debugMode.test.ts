// Debug mode (a fixture's verifier also accepts debug-signed firmware while it is on):
//  - the mesh-wide switch: the MeshAdmin debug_mode wire, the ADMIN_ONLY refusal, the
//    owner-only gate and the "Debug" badge state (src/ui/screens/meshModel.ts);
//  - the USB flasher's owner-only "Workshop setup": workshop assets are kept out of the
//    ordinary index (never a default, never a fallback) and flashed only when asked
//    (src/flash/githubReleaseRepo.ts, manifest.ts, boardMatch.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import { decodeClient, encodeClient } from "../src/net/proto";
import { meshAdminError, meshAdminMessage, type MeshAdminOp, type MeshAdminResultInfo, type MeshStateInfo } from "../src/net/mesh";
import { MeshAdminFailure, setMeshDebugMode } from "../src/net/meshAdmin";
import { ownsAMesh, type MeshRecord } from "../src/store/meshStore";
import { adminErrorText, canSetDebugMode, meshSectionModel, welcomeDebugMode } from "../src/ui/screens/meshModel";
import { releasesToFirmwareIndex } from "../src/flash/githubReleaseRepo";
import { parseFirmwareIndex, parseFlashManifest } from "../src/flash/manifest";
import { ConsoleStepError, DEFAULT_CONSOLE_TIMING, runConsoleSteps, type ConsoleIo } from "../src/flash/consoleSetup";
import { candidatesFor, entriesForBoard, newestForBoard, updateState, workshopEntryFor, workshopIndex, type DetectedBoard } from "../src/flash/boardMatch";

// -- the mesh switch ----------------------------------------------------------------

test("mesh_admin debug_mode survives the proto boundary (on and off)", () => {
  const on = decodeClient(encodeClient(meshAdminMessage({ debugMode: { on: true } }))) as unknown as { type: string; debugMode: { on?: boolean } };
  assert.equal(on.type, "mesh_admin");
  assert.equal(on.debugMode.on, true);
  // Off is an empty MeshDebugMode, but the oneof arm is still set.
  const off = decodeClient(encodeClient(meshAdminMessage({ debugMode: { on: false } }))) as unknown as { debugMode?: { on?: boolean } };
  assert.ok(off.debugMode, "the debug_mode arm is sent for off too");
  assert.equal(off.debugMode!.on ?? false, false);
});

test("setMeshDebugMode sends the op and returns the packets sent; ADMIN_ONLY is a clear refusal", async () => {
  const sent: MeshAdminOp[] = [];
  let answer: MeshAdminResultInfo = { op: 20, value: 3 };
  const c = {
    getMesh: async (): Promise<MeshStateInfo> => ({}),
    meshAdmin: async (op: MeshAdminOp): Promise<MeshAdminResultInfo> => (sent.push(op), answer),
  };
  assert.equal(await setMeshDebugMode(c, true), 3);
  assert.deepEqual(sent, [{ debugMode: { on: true } }]);

  const wanted = "only the mesh's owner can do that";
  for (const error of ["MESH_ADMIN_ADMIN_ONLY", 11] as const) {
    answer = { op: 20, error };
    const err = await setMeshDebugMode(c, false).then(
      () => null,
      (e: unknown) => e,
    );
    assert.ok(err instanceof MeshAdminFailure);
    assert.equal(err.message, wanted);
    // Shown as is (not "The fixture said: …").
    assert.equal(adminErrorText(err), wanted);
  }
  // Numbers map in enum order (ADMIN_ONLY is 11, shared with open mode's set_mode).
  assert.equal(meshAdminError({ error: 2 }), "unlock the mesh with the admin secret first");
  assert.equal(meshAdminError({ error: 10 }), "the fixture does not have enough free memory to turn its mesh on");
  assert.equal(meshAdminError({ error: 11 }), wanted);
  assert.match(adminErrorText(new MeshAdminFailure("x", "MESH_ADMIN_LOCKED")), /^The fixture said: x$/);
});

const ADMIN_PK = new Uint8Array(65).fill(4);
function rec(role: "admin" | "delegate"): MeshRecord {
  return {
    meshId: 5,
    name: "Home",
    createdAt: "",
    role,
    delegates: [],
    adminPublic: ADMIN_PK,
    keyEpoch: 1,
    revVersion: 0,
    members: [],
    revoked: [],
  };
}
const STATE: MeshStateInfo = {
  on: true,
  member: true,
  node: 0x3a41,
  meshId: 5,
  adminKey: true,
  sync: 2,
  session: 9,
  members: [
    { node: 0x7c02, sync: 2, debugMode: true },
    { node: 0x91e4, sync: 2 },
  ],
};

test("the debug mode switch: the mesh's owner only, never a delegate or another phone's mesh", () => {
  assert.equal(meshSectionModel(STATE, rec("admin"), "Desk").canSetDebugMode, true);
  assert.equal(meshSectionModel(STATE, rec("delegate"), "Desk").canSetDebugMode, false);
  assert.equal(meshSectionModel(STATE, undefined, "Desk").canSetDebugMode, false, "foreign mesh");
  assert.equal(meshSectionModel({ ...STATE, adminKey: false }, undefined, "Desk").canSetDebugMode, false, "dev mesh");
  assert.equal(meshSectionModel({ on: false }, undefined, "Desk").canSetDebugMode, false);
  assert.equal(canSetDebugMode("admin", { role: "admin" }), true);
  assert.equal(canSetDebugMode("admin", { role: "delegate" }), false);
  assert.equal(canSetDebugMode("admin", undefined), false);
});

test("the Debug badge: members that report it, and the connected fixture by its welcome", () => {
  const off = meshSectionModel(STATE, rec("admin"), "Desk");
  assert.deepEqual(off.members.map((m) => m.debug), [false, true, false]);
  const on = meshSectionModel(STATE, rec("admin"), "Desk", true);
  assert.deepEqual(on.members.map((m) => m.debug), [true, true, false]);
  assert.equal(welcomeDebugMode({ features: ["mesh", "debug_mode"] }), true);
  assert.equal(welcomeDebugMode({ features: ["mesh"] }), false);
  assert.equal(welcomeDebugMode(null), false);
});

test("owning a mesh (the flasher's workshop gate) means holding an admin key, not shared access", () => {
  assert.equal(ownsAMesh([]), false);
  assert.equal(ownsAMesh([{ role: "delegate" }]), false);
  assert.equal(ownsAMesh([{ role: "delegate" }, { role: "admin" }]), true);
});

// -- the workshop flash -------------------------------------------------------------

function asset(name: string) {
  return { name, browser_download_url: `https://example.test/${name}` };
}
const RELEASES = releasesToFirmwareIndex([
  {
    tag_name: "firmware-v2.0.0",
    draft: false,
    // Listed first on purpose: a workshop asset must never become the default.
    assets: [
      asset("esp32c6-workshop-2.0.0.tar"),
      asset("esp32p4-workshop-2.0.0.tar"),
      asset("esp32c6-ota-2.0.0.tar"),
      asset("esp32p4-player-2.0.0.tar"),
    ],
  },
  // A newer release with only workshop sets must not count as an update either.
  { tag_name: "firmware-v2.1.0", draft: false, assets: [asset("esp32c6-workshop-2.1.0.tar")] },
  { tag_name: "firmware-v1.9.0", draft: false, assets: [asset("esp32c6-ota-1.9.0.tar")] },
])!;
const C6: DetectedBoard = { chipName: "ESP32-C6", chipId: 13 };
const P4: DetectedBoard = { chipName: "ESP32-P4", chipId: 18, revision: 301 };

test("workshop assets are parsed apart: never in the ordinary entries, so never a default", () => {
  assert.ok(RELEASES.entries.every((e) => !e.workshop && !/workshop/.test(e.id)));
  assert.deepEqual(
    RELEASES.entries.map((e) => e.id),
    ["firmware-v2.0.0::ota", "firmware-v2.0.0::player", "firmware-v1.9.0::ota"],
  );
  // The picker's default, the OTA newest and "update available" ignore them.
  assert.equal(RELEASES.entries[0]!.id, "firmware-v2.0.0::ota");
  assert.equal(newestForBoard(RELEASES.entries, "esp32c6")!.id, "firmware-v2.0.0::ota");
  assert.equal(entriesForBoard(RELEASES.entries, "esp32p4")[0]!.id, "firmware-v2.0.0::player");
  assert.equal(updateState(RELEASES.entries, "esp32c6", "2.0.0").kind, "current");
  // An ordinary flash's board fallback never reaches a workshop set.
  assert.deepEqual(candidatesFor(RELEASES, RELEASES.entries[0]!, P4).map((e) => e.id), ["firmware-v2.0.0::player"]);
  assert.ok(candidatesFor(RELEASES, RELEASES.entries[2]!, C6).every((e) => !e.workshop));

  assert.deepEqual(
    (RELEASES.workshop ?? []).map((e) => [e.id, e.chip, e.workshop, e.version]),
    [
      ["firmware-v2.1.0::workshop-esp32c6", "esp32c6", true, "2.1.0"],
      ["firmware-v2.0.0::workshop-esp32c6", "esp32c6", true, "2.0.0"],
      ["firmware-v2.0.0::workshop-esp32p4", "esp32p4", true, "2.0.0"],
    ],
  );
});

test("a workshop flash is picked only when asked: the selected release's set for the board's chip", () => {
  const c6 = RELEASES.entries[0]!; // v2.0.0 C6
  const ws = workshopEntryFor(RELEASES, c6)!;
  assert.equal(ws.id, "firmware-v2.0.0::workshop-esp32c6");
  assert.equal(workshopEntryFor(RELEASES, RELEASES.entries[1]!)!.id, "firmware-v2.0.0::workshop-esp32p4");
  // A release without workshop sets offers none (not another version's).
  assert.equal(workshopEntryFor(RELEASES, RELEASES.entries[2]!), null);
  // On the cable: a P4 gets the P4 workshop set of that release, a C6 the C6 one.
  const pool = workshopIndex(RELEASES)!;
  assert.deepEqual(candidatesFor(pool, ws, P4).map((e) => e.id), ["firmware-v2.0.0::workshop-esp32p4"]);
  assert.deepEqual(candidatesFor(pool, ws, C6).map((e) => e.id), ["firmware-v2.0.0::workshop-esp32c6"]);
  // No workshop sets at all: nothing to offer.
  const plain = releasesToFirmwareIndex([{ tag_name: "firmware-v1.0.0", draft: false, assets: [asset("esp32c6-ota-1.0.0.tar")] }])!;
  assert.equal(plain.workshop, undefined);
  assert.equal(workshopIndex(plain), null);
  assert.equal(workshopEntryFor(plain, plain.entries[0]!), null);
});

test("bundled dev builds: esp32c6_workshop / esp32p4_workshop are kept apart too", () => {
  const idx = parseFirmwareIndex({
    revision: "abc1234",
    entries: [
      { id: "esp32c6_workshop", chip: "esp32c6", family: "esp" },
      { id: "esp32c6_ota", chip: "esp32c6", family: "esp" },
      { id: "esp32p4_workshop", chip: "esp32p4", family: "esp" },
      { id: "esp32p4_player", chip: "esp32p4", family: "esp" },
    ],
  })!;
  assert.deepEqual(idx.entries.map((e) => e.id), ["esp32c6_ota", "esp32p4_player"]);
  assert.deepEqual(idx.workshop!.map((e) => [e.id, e.workshop]), [
    ["esp32c6_workshop", true],
    ["esp32p4_workshop", true],
  ]);
  assert.equal(workshopEntryFor(idx, idx.entries[1]!)!.id, "esp32p4_workshop");
  assert.deepEqual(candidatesFor(workshopIndex(idx)!, idx.workshop![1]!, C6).map((e) => e.id), ["esp32c6_workshop"]);
});

test("a workshop flash.json: the workshop block, alongside the ota / chip_rev blocks", () => {
  const c6 = parseFlashManifest({
    chip: "esp32c6",
    images: [
      { offset: "0x0", file: "bootloader.bin" },
      { offset: "0x8000", file: "partition-table.bin" },
      { offset: "0xe000", file: "otadata.bin" },
      { offset: "0x10000", file: "loader.bin" },
      { offset: "0x1c0000", file: "app.bin" },
    ],
    ota: { layout: "loader-app-v1", app_offset: "0x1c0000", legacy_migration: { phase1_below: "0x1c0000", wait_seconds: 30 } },
    workshop: { debug_mode: true, erases_settings: false, console: [{ send: "OTA DEBUG ON", expect: "[ota] debug mode ON" }] },
  });
  assert.deepEqual(c6.workshop, { debugMode: true, erasesSettings: false, console: [{ send: "OTA DEBUG ON", expect: "[ota] debug mode ON" }] });
  assert.equal(c6.ota?.appOffset, 0x1c0000);
  const p4 = parseFlashManifest({
    chip: "esp32p4",
    images: [{ offset: "0x2000", file: "bootloader.bin" }],
    chip_rev: { min: 301, max: 399 },
    workshop: { debug_mode: true, console: [{ send: "OTA DEBUG ON", expect: "[ota] debug mode ON" }, { send: 7 }] },
  });
  assert.deepEqual(p4.workshop?.console, [{ send: "OTA DEBUG ON", expect: "[ota] debug mode ON" }], "a malformed step is dropped");
  assert.equal(p4.workshop?.erasesSettings, false);
  assert.deepEqual(p4.chipRev, { min: 301, max: 399 });
  assert.equal(p4.workshop?.debugMode, true);
  // Ordinary bundles carry none.
  assert.equal(parseFlashManifest({ chip: "esp32c6", images: [{ offset: "0x0", file: "a.bin" }] }).workshop, undefined);
});

// -- the workshop's console steps (consoleSetup.ts) ----------------------------------

function fakeConsole(reply: (line: string, typed: number) => string | null, boot = "") {
  let t = 0;
  const queue: string[] = boot ? [boot] : [];
  const typed: string[] = [];
  const io: ConsoleIo = {
    async read(ms) {
      const next = queue.shift();
      if (next !== undefined) return next;
      t += ms;
      return null;
    },
    async write(text) {
      typed.push(text);
      const r = reply(text.trim(), typed.length);
      if (r !== null) queue.push(r);
    },
  };
  return { io, typed, now: () => t };
}

test("workshop console steps: typed after the boot, confirmed by their line", async () => {
  const f = fakeConsole((l) => (l === "OTA DEBUG ON" ? "[t=1] [ota] debug mode ON: debug-signed firmware is accepted (console)\n" : null), "boot log\n");
  const log: string[] = [];
  await runConsoleSteps(f.io, [{ send: "OTA DEBUG ON", expect: "[ota] debug mode ON" }], (l) => log.push(l), { ...DEFAULT_CONSOLE_TIMING, now: f.now });
  assert.deepEqual(f.typed, ["OTA DEBUG ON\r\n"]);
  assert.ok(log.includes("Confirmed: [ota] debug mode ON"));
});

test("workshop console steps: a console still booting gets the line again", async () => {
  const f = fakeConsole((_, n) => (n < 3 ? null : "[ota] debug mode ON (debug-signed firmware is accepted)\n"));
  await runConsoleSteps(f.io, [{ send: "OTA DEBUG ON", expect: "[ota] debug mode ON" }], () => {}, { ...DEFAULT_CONSOLE_TIMING, now: f.now });
  assert.equal(f.typed.length, 3);
});

test("workshop console steps: never confirmed is an error naming the step", async () => {
  const f = fakeConsole(() => "[ota] debug mode off\n");
  await assert.rejects(
    runConsoleSteps(f.io, [{ send: "OTA DEBUG ON", expect: "[ota] debug mode ON" }], () => {}, { ...DEFAULT_CONSOLE_TIMING, now: f.now }),
    (e: Error) => e instanceof ConsoleStepError && /OTA DEBUG ON/.test(e.message),
  );
  assert.equal(f.typed.length, DEFAULT_CONSOLE_TIMING.tries);
});
