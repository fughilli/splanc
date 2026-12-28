/**
 * The browser's local network permission (net/localNetwork.ts): which connections need it, and
 * what the app says when the browser holds a lamp's connection back, instead of blaming
 * another client or the lamp's certificate.
 */

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { installFakeDom } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
after(() => mock.timers.reset());

import { LocalNetworkPermission, lanPermissionFor, localNetwork } from "../src/net/localNetwork";
import { appState } from "../src/ui/app/state";
import { openDeviceSheet } from "../src/ui/screens/deviceSheet";
import { FakeLan, advance, all, button, clearOverlays, settle } from "./deviceFakes";

let lan: FakeLan;
let restoreWs: () => void = () => undefined;
const PAGE = "splanc.io";

/** Stand-in browser: the state per permission name, changeable like in its site settings. */
function browser(state: string) {
  const s = { state, onchange: null as (() => void) | null };
  const asked: string[] = [];
  const perm = new LocalNetworkPermission(
    (name) => {
      asked.push(name);
      return name === "local-network" ? Promise.resolve(s) : Promise.reject(new TypeError("not a valid enum value"));
    },
    () => PAGE,
  );
  mock.method(localNetwork, "start", (cb: () => void) => perm.start(cb));
  mock.method(localNetwork, "for", (u: string) => perm.for(u));
  return { perm, asked, set: (v: string) => ((s.state = v), s.onchange?.()) };
}

beforeEach(() => {
  dom.document.hidden = true;
  localStorage.clear();
  lan = new FakeLan();
  restoreWs = lan.install();
});
afterEach(async () => {
  appState.disconnect();
  clearOverlays();
  await settle();
  restoreWs();
  mock.restoreAll();
});

test("only a lamp on the local network, seen from a page on the internet, needs the permission", () => {
  for (const h of ["192.168.1.7", "10.0.0.5", "172.16.0.2", "172.31.9.9", "169.254.1.1", "splanc-1a2b3c.local", "[fd12::1]"])
    assert.equal(lanPermissionFor(`wss://${h}/ws`, PAGE), "local-network", h);
  assert.equal(lanPermissionFor("wss://127.0.0.1:8443/ws", PAGE), "loopback-network");
  assert.equal(lanPermissionFor("wss://172.32.0.1/ws", PAGE), null, "not a private address");
  assert.equal(lanPermissionFor("wss://relay.example.com/ws", PAGE), null);
  assert.equal(lanPermissionFor("wss://10.0.0.5/ws", "10.0.0.9"), null, "a page from the network itself isn't asked");
  assert.equal(lanPermissionFor("wss://10.0.0.5/ws", "localhost"), null);
  assert.equal(lanPermissionFor("ble:AA", PAGE), null);
  assert.equal(lanPermissionFor("nonsense", PAGE), null);
});

test("the old combined name is never queried, and a browser without the permission stays 'unknown'", async () => {
  const b = browser("prompt");
  b.perm.start(() => undefined);
  await settle();
  assert.deepEqual(b.asked, ["local-network", "loopback-network"]);
  assert.equal(b.perm.for("wss://10.0.0.5/ws"), "prompt");
  assert.equal(b.perm.for("wss://127.0.0.1/ws"), "unknown");
  assert.equal(new LocalNetworkPermission(null, () => PAGE).for("wss://10.0.0.5/ws"), "unknown");
});

test("blocked by the browser: says so and how to allow it, not 'another client' or 'trust again'; connects once allowed", async () => {
  const b = browser("denied");
  const player = lan.add("10.0.0.60", { mac: "02:00:00:00:00:60", deviceName: "Big Lamp" });
  player.mode = "refuse"; // what a blocked socket looks like to the page
  appState.connect("wss://10.0.0.60/ws", "Big Lamp");
  await advance(20_000);
  openDeviceSheet();
  const sheet = dom.document.body.textContent ?? "";
  assert.match(all(".device-lan-text")[0]?.textContent ?? "", /isn't allowed to reach devices on your local network.*Big Lamp.*allow local network access/);
  assert.doesNotMatch(sheet, /one Wi-Fi connection at a time|self-signed|trust it/i);
  assert.ok(button("Try again"));
  assert.ok(button("Connect over Bluetooth"));
  assert.equal(appState.status.text, "blocked by the browser");

  player.mode = "answer";
  b.set("granted");
  await advance(5_000);
  assert.equal(appState.status.state, "connected", "allowing it is enough");
});

test("not decided yet: the usual texts stay, with a hint to choose Allow", async () => {
  browser("prompt");
  lan.add("10.0.0.61", { mac: "02:00:00:00:00:61", deviceName: "Lamp" }).mode = "refuse";
  appState.connect("wss://10.0.0.61/ws", "Lamp");
  await advance(20_000);
  openDeviceSheet();
  const text = all(".device-trust-text")[0]?.textContent ?? "";
  assert.match(text, /^If your browser asks.*choose Allow\. .*self-signed certificate/);
  assert.equal(all(".device-lan-text").length, 0);
});
