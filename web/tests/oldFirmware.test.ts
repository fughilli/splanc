/** Settings that old P4 firmware can't restart with (net/oldFirmware.ts). */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  atRisk,
  changeLocksOut,
  installProblem,
  LampNeedsUpdateError,
  locksOut,
  versionText,
  withLeds,
  type LampSetup,
} from "../src/net/oldFirmware";
import { MANIFEST_LEN, OtaError, updateFirmware, type OtaDevice } from "../src/net/otaUpdate";
import { LedMapperClient } from "../src/net/client";

const V1195 = 1_019_005;
const V1196 = 1_019_006;
const V1193 = 1_019_003;

function setup(ethernet: boolean, a: number, b = 0, net = 0): LampSetup {
  return {
    ethernet,
    channels: [
      { channel: 0, ledCount: a },
      { channel: 1, ledCount: b },
      { channel: 2, ledCount: net },
    ],
  };
}

test("1024 + 1024 LEDs with Ethernet locks out 1.19.5, not 1.19.6, and not without Ethernet", () => {
  assert.equal(locksOut(V1195, setup(true, 1024, 1024)), true);
  assert.equal(locksOut(V1195, setup(false, 1024, 1024)), false);
  assert.equal(locksOut(V1196, setup(true, 1024, 1024)), false);
  // A development build has no version: taken as current.
  assert.equal(locksOut(null, setup(true, 1024, 1024)), false);
  assert.equal(locksOut(0, setup(true, 1024, 1024)), false);
});

test("the split counts, not only the total", () => {
  // MEASURED table
  assert.equal(locksOut(V1195, setup(true, 300)), false);
});

test("firmware nothing was measured on: Ethernet at any size counts, for a change or an install", () => {
  assert.equal(locksOut(V1193, setup(true, 60)), true);
  assert.equal(locksOut(V1193, setup(false, 1024, 1024)), false);
  // ...but a lamp that has been running with it isn't told it won't come back.
  assert.equal(atRisk(V1193, setup(true, 60)), false);
  assert.equal(atRisk(V1193, setup(true, 1024, 1024)), true);
});

test("in several steps, either order: the step that would lock out is the one refused", () => {
  const small = setup(false, 300);
  const eth = { ...small, ethernet: true };
  assert.equal(changeLocksOut(V1195, small, eth), false);
  assert.equal(changeLocksOut(V1195, eth, withLeds(withLeds(eth, 0, 1024), 1, 1024)), true);
  const many = setup(false, 1024, 1024);
  assert.equal(changeLocksOut(V1195, small, many), false);
  assert.equal(changeLocksOut(V1195, many, { ...many, ethernet: true }), true);
});

test("making it better always goes through, even when it is still too much", () => {
  const bad = setup(true, 1024, 1024);
  assert.equal(changeLocksOut(V1195, bad, withLeds(bad, 1, 1000)), false);
  assert.equal(changeLocksOut(V1195, bad, { ...bad, ethernet: false }), false);
  assert.equal(changeLocksOut(V1195, bad, bad), false); // another address, say
  assert.equal(changeLocksOut(V1193, setup(true, 300), withLeds(setup(true, 300), 0, 200)), false);
});

function reader(s: LampSetup | null) {
  return {
    getHardwareConfig: async () => {
      if (!s) throw new Error("request timed out");
      return { channels: s.channels };
    },
    getEthernetState: async () => ({ config: { enabled: s!.ethernet } }) as never,
  };
}

test("installing: refused with a plain sentence, also when the lamp doesn't say", async () => {
  assert.equal(await installProblem(reader(setup(true, 300)), V1195), null);
  assert.equal(await installProblem(reader(null), V1196), null);
  const bad = await installProblem(reader(setup(true, 1024, 1024)), V1195);
  assert.equal(bad?.code, "unsafe_settings");
  assert.match(bad!.message, /1\.19\.5/);
  assert.doesNotMatch(bad!.message, /memory|RAM|limit/i);
  assert.equal((await installProblem(reader(null), V1195))?.code, "settings_unknown");
  assert.equal(versionText(V1195), "1.19.5");
});

test("a lamp in a safe start can't go back to firmware without one", async () => {
  const dev = { ...reader(setup(false, 300)), welcome: { safeStart: { reason: "CRASH_LOOP" } } };
  assert.equal((await installProblem(dev, V1195))?.code, "safe_start");
  assert.equal(await installProblem(dev, V1196), null);
});

/** The one place every over-the-air install goes through (the app, the agent, the bridge). */
test("updateFirmware sends nothing to a P4 the version would lock out", async () => {
  const pkg = new Uint8Array(MANIFEST_LEN + 4);
  new DataView(pkg.buffer).setUint32(0, V1195, true);
  new DataView(pkg.buffer).setUint32(4, 4, true);
  pkg[43] = 16; // a P4 package
  const sent: string[] = [];
  const dev = {
    welcome: { features: ["ota", "ota_inapp"] },
    ...reader(setup(true, 1024, 1024)),
    getOtaStatus: async () => sent.push("status"),
    otaBegin: async () => sent.push("begin"),
  } as unknown as OtaDevice;
  await assert.rejects(updateFirmware(dev, pkg, { allowDowngrade: true }), (e) => e instanceof OtaError && e.code === "unsafe_settings");
  assert.deepEqual(sent, []);
});

/** A client whose lamp keeps its settings here instead of behind a socket. */
function lamp(fwVersion: string, s: LampSetup, features = ["ota_inapp"]): { c: LedMapperClient; sent: string[]; s: LampSetup } {
  const c = new LedMapperClient("wss://lamp.invalid/ws");
  const box = { c, sent: [] as string[], s };
  Object.defineProperty(c, "welcome", { get: () => ({ fwVersion, features }) });
  (c as unknown as Record<string, unknown>)["request"] = async (m: Record<string, unknown>) => {
    const type = String(m["type"]);
    if (type.startsWith("set_")) box.sent.push(type);
    if (type === "set_hardware_config") box.s = withLeds(box.s, m["channel"] as number, m["ledCount"] as number);
    if (type === "set_ethernet_config") box.s = { ...box.s, ethernet: (m["config"] as { enabled: boolean }).enabled };
    return type.includes("ethernet") ? { config: { enabled: box.s.ethernet } } : { channels: box.s.channels };
  };
  return box;
}

test("the client doesn't send a change an old P4 couldn't restart with", async () => {
  const l = lamp("1.19.5", setup(false, 1024, 1024));
  const eth = (await l.c.getEthernetState()).config;
  await assert.rejects(l.c.setEthernetConfig({ ...eth, enabled: true }), LampNeedsUpdateError);
  assert.deepEqual(l.sent, []);
  // Fewer LEDs, then Ethernet, then more LEDs again: only the last is refused.
  await l.c.setHardwareConfig({ channel: 1, ledCount: 0 });
  await l.c.setHardwareConfig({ channel: 0, ledCount: 300 });
  await l.c.setEthernetConfig({ ...eth, enabled: true });
  await l.c.setHardwareConfig({ channel: 0, ledCount: 1024 }).catch(() => undefined);
  await assert.rejects(l.c.setHardwareConfig({ channel: 1, ledCount: 1024 }), LampNeedsUpdateError);
  await l.c.setEthernetConfig({ ...eth, enabled: false });
});

test("other lamps are never asked or refused", async () => {
  for (const [v, f] of [["1.19.6", ["ota_inapp"]], ["1.19.5", ["ota"]], ["", ["ota_inapp"]]] as const) {
    const l = lamp(v, setup(true, 0), [...f]);
    await l.c.setHardwareConfig({ channel: 0, ledCount: 1024 });
    await l.c.setHardwareConfig({ channel: 1, ledCount: 1024 });
    assert.equal(l.sent.length, 2);
  }
});
