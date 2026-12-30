/**
 * A lamp that isn't where the app saved it (a new address after a power cut, or a name the phone
 * lost, #2168): the card offers to find it over Bluetooth first, its page under its name second.
 * Found that way, its address is saved. A failed join leaves what was saved as it was.
 */

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { installFakeDom } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_766_000_000_000 });
after(() => mock.timers.reset());

import { discovery } from "../src/net/discovery";
import { mdnsHostName, redialCandidates } from "../src/net/redial";
import { deviceStore } from "../src/store/deviceStore";
import { installId } from "../src/store/lampRecovery";
import { prefs } from "../src/store/prefs";
import { REDIAL_COOLDOWN_MS, appState } from "../src/ui/app/state";
import { STILL_BY_BLUETOOTH } from "../src/ui/screens/addDevice";
import { FIND_TEXT, movedText, openDeviceSheet } from "../src/ui/screens/deviceSheet";
import { FakeImprovDevice, FakeLan, advance, all, button, clearOverlays, installBluetooth, parseWifiSettings, settle, toasts } from "./deviceFakes";

const PHONE = { userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/158.0.0.0 Mobile Safari/537.36", platform: "Linux armv81", maxTouchPoints: 5 };
const MAC = "58:E6:C5:00:00:AA";
const NAME = mdnsHostName(MAC);
const OLD = "192.168.2.18";
const NEW = "192.168.2.41";
const HOME = { ssid: "HomeNet", password: "right-pass" };
const FIND = "Find it over Bluetooth";

let lan: FakeLan;
let undo: (() => unknown)[] = [];

beforeEach(() => {
  localStorage.clear();
  discovery.reset();
  lan = new FakeLan();
  const had = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { ...PHONE, onLine: true, language: "en" }, configurable: true, writable: true });
  undo = [lan.install(), () => (had ? Object.defineProperty(globalThis, "navigator", had) : Reflect.deleteProperty(globalThis, "navigator"))];
  dom.document.hidden = false;
});

afterEach(async () => {
  clearOverlays();
  appState.disconnect();
  await settle();
  dom.document.hidden = true;
  await advance(REDIAL_COOLDOWN_MS, 1000);
  for (const f of undo.reverse()) f();
  discovery.reset();
  localStorage.clear();
});

/** Bluetooth in this browser, with `lamp` as what the user picks. */
function bluetooth(lamp = new FakeImprovDevice()): ReturnType<typeof installBluetooth> {
  const bt = installBluetooth(() => lamp);
  undo.push(() => bt.restore());
  return bt;
}

/** The lamp worked at `host`, was set up by this app on HomeNet, and is gone from there. */
async function gone(host: string, mode: "silent" | "refuse" = "silent", setUp = true): Promise<void> {
  const url = `wss://${host}/ws`;
  const rec = deviceStore.upsert(url);
  deviceStore.applyWelcome(rec.id, { mac: MAC, deviceName: "Desk Lamp" });
  deviceStore.markWssOk(url);
  prefs.addWifi(HOME); // joined with it before
  if (setUp) deviceStore.setWifiSetup(url, { ssid: HOME.ssid, at: Date.now(), by: installId() });
  lan.add(host, { mac: MAC, deviceName: "Desk Lamp" }).mode = mode;
  appState.connect(url, undefined, { coldRetryLimit: 6 });
  await advance(30_000, 100); // the search for it is over, and its prompt stands
  for (let i = 0; i < 120 && !(appState.status.certUrl && appState.status.trustKind); i++) await advance(1_000, 100);
  openDeviceSheet();
  await advance(500, 100);
}

const text = (): string => dom.document.body.textContent;
const cardButtons = (): string[] => {
  const known = [FIND, "Trust & connect", "Trust again & connect", "Connect over Bluetooth"];
  return all("button").map((b) => b.textContent.trim()).filter((t) => known.includes(t));
};

test("a new address: Bluetooth first, the page under its name second", async () => {
  bluetooth();
  await gone(OLD);
  assert.deepEqual(cardButtons(), [FIND, "Trust & connect", "Connect over Bluetooth"]);
  assert.ok(text().includes(FIND_TEXT));
  assert.equal(appState.status.certUrl, `https://${NAME}/`);
});

test("a browser without Bluetooth: only the page, no button that can't work", async () => {
  await gone(OLD);
  assert.deepEqual(cardButtons(), ["Trust & connect"]);
  assert.ok(!text().includes(FIND_TEXT));
});

test("something at the saved address refuses (a busy lamp, a forgotten certificate): its page first, as before", async () => {
  bluetooth();
  await gone(OLD, "refuse");
  assert.ok(!cardButtons().includes(FIND), cardButtons().join(" | "));
});

test("the text promises nothing a phone can't keep", () => {
  const phone = movedText(`https://${NAME}/`, true);
  assert.ok(phone.includes(NAME) && phone.includes("Wi-Fi off and on"), phone);
  for (const t of [phone, movedText(`https://${NAME}/`, false)]) assert.ok(!t.includes("stays reachable"), t);
});

for (const [how, host] of [["its old address", OLD], ["its name", NAME]] as const) {
  test(`saved at ${how}, found over Bluetooth: the new address is saved, on the same single record`, async () => {
    const lamp = new FakeImprovDevice({ password: HOME.password, redirect: [`http://${NEW}/`] });
    bluetooth(lamp);
    await gone(host, host === NAME ? "refuse" : "silent");
    // The phone's default network is another one by now: the lamp gets its own.
    prefs.addWifi({ ssid: "Holiday", password: "elsewhere" });
    assert.equal(cardButtons()[0], FIND);
    lan.add(NEW, { mac: MAC, deviceName: "Desk Lamp" });
    button(FIND).click();
    await advance(10_000, 100);
    assert.deepEqual(parseWifiSettings(lamp.delivered[0]!), HOME);
    assert.equal(appState.status.state, "connected", appState.status.text);
    const list = deviceStore.list();
    assert.equal(list.length, 1);
    assert.equal(list[0]!.wssUrl, `wss://${NEW}/ws`);
    assert.equal(list[0]!.label, "Desk Lamp");
    assert.equal(deviceStore.activeId(), list[0]!.id);
    // The name stays the second way.
    assert.deepEqual(redialCandidates(list[0]!, []).map((c) => c.url), [`wss://${NEW}/ws`, `wss://${NAME}/ws`]);
  });
}

test("the lamp's network isn't known here: nothing is sent, the Wi-Fi dialog asks", async () => {
  const lamp = new FakeImprovDevice({ password: HOME.password, redirect: [`http://${NEW}/`] });
  bluetooth(lamp);
  await gone(OLD, "silent", false);
  button(FIND).click();
  await advance(2_000, 100);
  assert.equal(lamp.delivered.length, 0);
  assert.equal(all(".wifi-sheet").length, 1, "the Wi-Fi dialog opened");
});

test("the saved password is outdated: the app says so, and the lamp stays saved and within reach over Bluetooth", async () => {
  const lamp = new FakeImprovDevice({ password: "changed-since", redirect: [`http://${NEW}/`] });
  bluetooth(lamp);
  await gone(OLD);
  const before = deviceStore.list();
  button(FIND).click();
  await advance(3_000, 100);
  assert.match(all(".wifi-status")[0]!.textContent, /^Wrong Wi-Fi password/);
  assert.ok(all(".wifi-status")[0]!.textContent.endsWith(STILL_BY_BLUETOOTH));
  // A phone's keyboard, open for the password, would cover it.
  assert.ok(!all(".wifi-sheet .sheet-input").includes(document.activeElement as never), "no field has the cursor");
  const order = all(".wifi-sheet .wifi-status, .wifi-sheet .sheet-input").map((e) => e.classList.contains("wifi-status"));
  assert.equal(order.indexOf(true), 0, "said above the fields");
  assert.deepEqual(deviceStore.list().map((d) => [d.id, d.wssUrl, d.bleMac]), before.map((d) => [d.id, d.wssUrl, d.bleMac]));
  assert.ok(!toasts().includes("Device provisioned"));
  assert.ok(cardButtons().includes("Connect over Bluetooth"));
  // The refused password isn't sent again without asking.
  clearOverlays();
  openDeviceSheet();
  await advance(500, 100);
  button(FIND).click();
  await advance(2_000, 100);
  assert.equal(lamp.delivered.length, 1);
  assert.equal(all(".wifi-sheet").length, 1);
});
