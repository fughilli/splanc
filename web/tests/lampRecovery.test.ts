import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom, type FakeDomHandle } from "./fakeDom";
import { exportLocalStorage, importLocalStorage } from "../src/store/backupFormat";
import { INSTALL_ID_KEY, installId, passwordToOffer, type WifiSetup } from "../src/store/lampRecovery";
import { editNetwork, upsertNetwork, type SavedNetwork } from "../src/store/savedNetworks";
import type { KnownDevice } from "../src/store/deviceStore";

const PASSWORD = "correct horse";
const net: SavedNetwork = { ssid: "HomeNet", password: PASSWORD, state: "joined" };
const setup: WifiSetup = { ssid: "HomeNet", at: 1000, by: "me" };

let dom: FakeDomHandle;
before(() => {
  dom = installFakeDom();
});
after(() => dom.uninstall());

test("the password is offered only on the phone that set the lamp up", () => {
  assert.equal(passwordToOffer(setup, "HomeNet", [net], "me"), PASSWORD);
  assert.equal(passwordToOffer(setup, "", [net], "me"), PASSWORD, "the lamp didn't say its network");
  assert.equal(passwordToOffer(setup, "HomeNet", [net], "another phone"), null);
  assert.equal(passwordToOffer(undefined, "HomeNet", [net], "me"), null, "saved here, but the lamp wasn't set up here");
  assert.equal(passwordToOffer({ ...setup, by: "" }, "HomeNet", [net], ""), null, "storage blocked");
});

test("a password that isn't the lamp's is never offered", () => {
  assert.equal(passwordToOffer(setup, "OtherNet", [net], "me"), null, "moved to another network since");
  assert.equal(passwordToOffer(setup, "HomeNet", [], "me"), null, "forgotten in Settings");
  assert.equal(passwordToOffer(setup, "HomeNet", [{ ...net, state: "rejected" }], "me"), null);
  const later = { ssid: "HomeNet", password: "new one" };
  assert.equal(passwordToOffer(setup, "HomeNet", editNetwork([net], "HomeNet", later), "me"), null, "changed in Settings");
  assert.equal(passwordToOffer(setup, "HomeNet", upsertNetwork([net], later, { state: "joined" }), "me"), null, "changed by another set-up");
});

test("a backup never carries the id of this phone, and never replaces it", () => {
  const id = installId();
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.equal(installId(), id, "stays the same");
  for (const secrets of [false, true]) {
    assert.deepEqual(exportLocalStorage([[INSTALL_ID_KEY, id], ["a", "1"]], secrets), { a: "1" });
  }
  assert.deepEqual(importLocalStorage({ [INSTALL_ID_KEY]: "x", a: "1" }, () => null), [["a", "1"]]);
});

const lamp = (by: string): KnownDevice => ({
  id: "d", wssUrl: "wss://192.0.2.7/ws", label: "Lamp", bleMac: "", named: true, lastSeen: "",
  wifiSetup: { ...setup, by },
  unfinishedUpdate: { version: "1.20.0", ssid: "HomeNet", at: 2000 },
});

test("the guide shows the password only after Show, and hides it again", async () => {
  const { networkCard } = await import("../src/ui/screens/recoverLamp");
  localStorage.setItem("ledmapper.wifiList", JSON.stringify([net]));
  const card = networkCard(lamp(installId()));
  const text = (): string => card.textContent ?? "";
  assert.match(text(), /HomeNet/);
  assert.ok(!text().includes(PASSWORD), "not on the page unasked");
  const show = card.querySelector("button") as HTMLButtonElement;
  show.click();
  assert.ok(text().includes(PASSWORD));
  show.click();
  assert.ok(!text().includes(PASSWORD));
});

test("on another phone there is no Show button, only what to use", async () => {
  const { networkCard } = await import("../src/ui/screens/recoverLamp");
  localStorage.setItem("ledmapper.wifiList", JSON.stringify([net]));
  const card = networkCard(lamp("another phone"));
  assert.equal(card.querySelector("button"), null);
  assert.match(card.textContent ?? "", /The one the lamp was set up with/);
});

test("the guide says what was shown to work, and no more", async () => {
  const { recoverText } = await import("../src/ui/screens/recoverLamp");
  const { bluetooth, noBluetooth, ...wifi } = recoverText(lamp("me"));
  const all = Object.values(wifi).join(" ");
  assert.match(bluetooth, /Only newer updaters have Bluetooth/);
  assert.match(noBluetooth, /this browser doesn't have/);
  assert.match(all, /Android phone's hotspot/);
  assert.match(all, /while it's still online/);
  assert.doesNotMatch(all, /iPhone|finds the lamp|show up/);
});
