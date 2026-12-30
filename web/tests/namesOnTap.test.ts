/**
 * On a phone or tablet no `.local` name is looked up without a tap (#2168): one lookup while
 * the lamp is off can make the phone lose that name, for every app on it, until its Wi-Fi
 * reconnects. Only a lamp the user saved under its name is dialed there by itself.
 *
 * Every way out of the page is watched (WebSocket, fetch, images, window.open) while the app
 * does what it does by itself: opening, the device list, reachability checks, looking for a
 * lamp that is off, a bridge that lists lamps by name.
 */

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { installFakeDom } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_766_000_000_000 });
after(() => mock.timers.reset());

import { deviceProber } from "../src/net/deviceProber";
import { discovery } from "../src/net/discovery";
import { mdnsHostName, nameOnTapOnly } from "../src/net/redial";
import { deviceStore } from "../src/store/deviceStore";
import { REDIAL_COOLDOWN_MS, appState } from "../src/ui/app/state";
import { NAME_LOST_TEXT, openDeviceSheet } from "../src/ui/screens/deviceSheet";
import { FakeLan, advance, settle } from "./deviceFakes";

const PHONES = {
  "Android phone": { userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/158.0.0.0 Mobile Safari/537.36", platform: "Linux armv81", maxTouchPoints: 5 },
  "Android tablet asking for desktop pages": { userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36", platform: "Linux armv81", maxTouchPoints: 5 },
  iPhone: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1", platform: "iPhone", maxTouchPoints: 5 },
  iPad: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15", platform: "MacIntel", maxTouchPoints: 5 },
};
const COMPUTERS = {
  Mac: { userAgent: PHONES.iPad.userAgent, platform: "MacIntel", maxTouchPoints: 0 },
  "Linux computer": { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/158.0.0.0", platform: "Linux x86_64", maxTouchPoints: 0 },
  "Windows computer with a touch screen": { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/158.0.0.0", platform: "Win32", maxTouchPoints: 10 },
};

const MAC_A = "58:E6:C5:00:00:AA";
const MAC_B = "58:E6:C5:00:00:BB";
const NAME = mdnsHostName(MAC_A);
const OLD = "192.168.2.18";

let lan: FakeLan;
let undo: (() => void)[] = [];
/** Everything but the WebSockets that asked for an address: fetch, images, window.open. */
let asked: string[] = [];

function replace(o: object, k: string, value: unknown): void {
  const had = Object.getOwnPropertyDescriptor(o, k);
  Object.defineProperty(o, k, { value, configurable: true, writable: true });
  undo.push(() => (had ? Object.defineProperty(o, k, had) : Reflect.deleteProperty(o, k)));
}

const lookups = (): string[] => [...lan.sockets.map((s) => s.host), ...asked].filter((h) => /\.local\b/i.test(h));

beforeEach(() => {
  localStorage.clear();
  discovery.reset();
  lan = new FakeLan();
  asked = [];
  undo = [lan.install()];
  replace(globalThis, "navigator", { ...PHONES["Android phone"], onLine: true, language: "en" });
  replace(globalThis, "fetch", (u: unknown) => {
    asked.push(String((u as { url?: string }).url ?? u));
    return Promise.reject(new Error("offline"));
  });
  replace(globalThis, "Image", class { set src(u: string) { asked.push(u); } });
  replace(window, "open", (u: unknown) => (asked.push(String(u)), null));
  dom.document.hidden = false;
});

afterEach(async () => {
  appState.disconnect();
  await settle();
  dom.document.hidden = true;
  await advance(REDIAL_COOLDOWN_MS, 1000);
  for (const f of undo.reverse()) f();
  discovery.reset();
  localStorage.clear();
});

function saved(host: string, mac: string, label: string): string {
  const rec = deviceStore.upsert(`wss://${host}/ws`);
  deviceStore.applyWelcome(rec.id, { mac, deviceName: label });
  deviceStore.markWssOk(`wss://${host}/ws`);
  return deviceStore.list().find((d) => d.bleMac === mac)!.id;
}

test("phones and tablets, not computers", () => {
  for (const [k, nav] of Object.entries(PHONES)) assert.equal(nameOnTapOnly(nav, false), true, k);
  for (const [k, nav] of Object.entries(COMPUTERS)) assert.equal(nameOnTapOnly(nav, false), false, k);
  assert.equal(nameOnTapOnly(COMPUTERS.Mac, true), true, "the installed app");
});

for (const how of ["nothing answers", "something refuses"] as const) {
  test(`lamps saved at their addresses are off (${how}): no name is looked up by itself, and the card offers it`, async () => {
    saved("192.168.2.30", MAC_B, "Hall Strip");
    const id = saved(OLD, MAC_A, "Desk Lamp");
    if (how === "something refuses") lan.add(OLD, { mac: MAC_A, deviceName: "" }).mode = "refuse";
    // A bridge that lists the lamp by its name.
    discovery.report({ key: MAC_A, id: MAC_A, name: "Desk Lamp", host: NAME, url: `wss://${NAME}/ws`, source: "bridge", seenAt: Date.now() });
    deviceStore.setActive(id);
    deviceProber.start();
    await appState.restoreActive();
    openDeviceSheet();
    await advance(60_000, 100);
    void deviceProber.probeAllNow();
    await advance(600_000, 500);
    assert.ok(lan.socketsTo(OLD).length > 3, "it was looked for");
    assert.deepEqual(lookups(), []);
    const offered = [appState.status.certUrl, appState.trustAlternative()];
    assert.ok(offered.includes(`https://${NAME}/`), `offered: ${offered.join(" ")}`);
  });
}

for (const [how, mode] of [["never answers", "silent"], ["fails after 3 s", "absent"]] as const) test(`a lamp with a new address (its old one ${how}): one tap on its name, and the app connects by it`, async () => {
  const id = saved(OLD, MAC_A, "Desk Lamp");
  lan.add(OLD, { mac: MAC_A, deviceName: "" }).mode = mode;
  lan.add(NAME, { mac: MAC_A, deviceName: "Desk Lamp" });
  appState.connect(`wss://${OLD}/ws`, undefined, { coldRetryLimit: 6 });
  for (let i = 0; i < 90 && !appState.status.certUrl; i++) await advance(1_000, 100);
  assert.deepEqual(lookups(), []);
  assert.equal(appState.status.certUrl, `https://${NAME}/`);
  assert.equal(appState.status.trustKind, "moved");
  assert.equal(appState.nameLost(), false, "nobody tried the name yet");
  appState.disconnect();
  appState.redialDevice(id, true); // what the card does once its page was opened
  await advance(20_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${NAME}/ws`);
});

test("a lamp saved under its name is still dialed there", async () => {
  saved(NAME, MAC_A, "Desk Lamp");
  lan.add(NAME, { mac: MAC_A, deviceName: "Desk Lamp" });
  appState.connect(`wss://${NAME}/ws`, undefined, { coldRetryLimit: 6 });
  await advance(3_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
});

/** The phone lost the name of a lamp the app reached by it. */
async function lostName(): Promise<string> {
  const id = saved(OLD, MAC_A, "Desk Lamp");
  const lamp = lan.add(NAME, { mac: MAC_A, deviceName: "Desk Lamp" });
  lan.add(OLD, { mac: MAC_A, deviceName: "" }).mode = "absent";
  appState.redialDevice(id, true);
  await advance(20_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(appState.nameLost(), false);
  lamp.mode = "refuse"; // not found: fails at once
  lan.dropAll(NAME);
  await advance(60_000, 100);
  return deviceStore.activeId()!;
}

test("the phone lost the name: the card says what helps, and reconnecting the Wi-Fi brings the lamp back", async () => {
  await lostName();
  openDeviceSheet();
  await advance(1_000, 100);
  assert.ok(dom.document.body.textContent.includes(NAME_LOST_TEXT));
  assert.equal(appState.status.certUrl, `https://${NAME}/`);
  lan.players.get(NAME)!.mode = "answer"; // found again
  await advance(30_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(appState.nameLost(), false);
  assert.ok(!dom.document.body.textContent.includes(NAME_LOST_TEXT));
});

test("the phone lost the name: a typed address connects, and the lamp keeps one record", async () => {
  await lostName();
  lan.add("192.168.2.12", { mac: MAC_A, deviceName: "Desk Lamp" });
  appState.connect("wss://192.168.2.12/ws"); // Add device, Connect by network address
  await advance(10_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.deepEqual(deviceStore.list().map((d) => [d.wssUrl, d.bleMac]), [["wss://192.168.2.12/ws", MAC_A]]);
});

test("a tapped name that isn't found says it too; a computer never does", async () => {
  const id = saved(OLD, MAC_A, "Desk Lamp");
  lan.add(OLD, { mac: MAC_A, deviceName: "" }).mode = "absent";
  lan.add(NAME, { mac: MAC_A, deviceName: "" }).mode = "refuse";
  appState.redialDevice(id, true);
  await advance(40_000, 100);
  assert.equal(appState.nameLost(), true);
  appState.disconnect();
  replace(globalThis, "navigator", { ...COMPUTERS["Linux computer"], onLine: true, language: "en" });
  const strip = saved("splanc-0000bb.local", MAC_B, "Hall Strip");
  appState.connect("wss://splanc-0000bb.local/ws", undefined, { coldRetryLimit: 6 });
  await advance(60_000, 100);
  assert.equal(deviceStore.activeId(), strip);
  assert.equal(appState.nameLost(), false);
});
