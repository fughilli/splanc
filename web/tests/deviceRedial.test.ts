/**
 * Soak finding F3: a lamp that comes back on a new IP is re-dialed. A lamp rebooted
 * onto a new DHCP lease (.18 -> .12) and the app kept dialing .18 ("connecting (3)…",
 * then "trust needed") and never recovered. Now, after a couple of failed attempts at
 * the saved address, the app looks for the lamp by its MAC (net/redial.ts): what
 * discovery heard for that MAC, and the lamp's mDNS name. It adopts an address only
 * when the welcome there carries the saved MAC (and the pinned certificate), moves the
 * saved record there (with its settings, trust and Events), and reconnects.
 *
 * Drives the app connection manager against simulated players behind a stand-in
 * WebSocket (tests/deviceFakes.ts), under the fake DOM and mocked timers.
 */

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { installFakeDom } from "./fakeDom";

const dom = installFakeDom();
// Date too: the search's once-a-minute bound reads the wall clock.
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_766_000_000_000 });
after(() => mock.timers.reset());

import { discovery } from "../src/net/discovery";
import { certPins } from "../src/net/deviceTrust";
import { SELECTION_KEY } from "../src/store/activeSelection";
import { deviceEvents } from "../src/store/deviceEvents";
import { deviceStore } from "../src/store/deviceStore";
import { REDIAL_COOLDOWN_MS, appState } from "../src/ui/app/state";
import { NAME_CONFIRMED_MS, findDevice, mdnsHostName, redialCandidates } from "../src/net/redial";
import { FakeLan, type FakePlayer, advance, settle } from "./deviceFakes";

let lan: FakeLan;
let restoreWs: () => void = () => undefined;

beforeEach(() => {
  dom.document.hidden = true; // background prober parked
  localStorage.clear();
  discovery.reset();
  lan = new FakeLan();
  restoreWs = lan.install();
});

afterEach(async () => {
  appState.disconnect();
  await settle();
  await advance(REDIAL_COOLDOWN_MS, 1000); // the next test's lamp may be looked for at once
  restoreWs();
  discovery.reset();
  localStorage.clear();
});

const MAC_A = "58:E6:C5:00:00:AA";
const MAC_B = "58:E6:C5:00:00:BB";
const OLD = "192.168.2.18";
const NEW = "192.168.2.12";

/** Lamp A, saved at .18: connected (and trusted) there before. */
function savedLamp(): string {
  const rec = deviceStore.upsert(`wss://${OLD}/ws`);
  deviceStore.applyWelcome(rec.id, { mac: MAC_A, deviceName: "Desk Lamp" });
  deviceStore.markWssOk(`wss://${OLD}/ws`);
  return rec.id;
}

/** A paired bridge (or the iOS app's Bonjour browse) heard `mac` at `host`. */
function heard(mac: string, host: string): void {
  discovery.report({
    key: mac,
    id: mac,
    name: "Desk Lamp",
    host,
    url: `wss://${host}/ws`,
    source: "bridge",
    seenAt: Date.now(),
  });
}

test("a lamp saved at .18 that now answers only at .12 is found, reconnected, and its record follows it (F3)", async () => {
  const id = savedLamp();
  lan.add(NEW, { mac: MAC_A, deviceName: "Desk Lamp" }); // nothing answers at .18 any more
  heard(MAC_A, NEW);
  appState.connect(`wss://${OLD}/ws`, undefined, { coldRetryLimit: 6 });
  await advance(60_000, 100);

  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(appState.client?.url, `wss://${NEW}/ws`);
  const rec = deviceStore.active();
  assert.ok(rec, "the lamp stays the active device");
  assert.equal(rec.wssUrl, `wss://${NEW}/ws`, "the saved record now points at .12");
  assert.equal(rec.bleMac, MAC_A);
  assert.equal(deviceStore.list().length, 1, "one record for the lamp, no duplicate");
  assert.ok(!deviceStore.list().some((d) => d.wssUrl === `wss://${OLD}/ws`), "nothing left at .18");
  void id;
});

test("the bench's case: the old address refuses fast until \"trust needed\", and the lamp is found at .12 from there", async () => {
  savedLamp();
  // Something else now holds .18 (or its ARP entry is gone): every attempt fails fast.
  lan.add(OLD, { mac: MAC_B, deviceName: "Hall Strip" }).mode = "refuse";
  lan.add(NEW, { mac: MAC_A, deviceName: "Desk Lamp" });
  heard(MAC_A, NEW);
  appState.connect(`wss://${OLD}/ws`, undefined, { coldRetryLimit: 6 });
  await advance(40_000, 100);

  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${NEW}/ws`);
  assert.equal(appState.status.certUrl, null, "no trust prompt left behind");
  for (const host of [OLD, NEW]) assert.ok(lan.peakLiveTo(host) <= 1, `${host}: ${lan.peakLiveTo(host)}`);
});

test("a different lamp answering at the probed address (MAC mismatch) is not adopted", async () => {
  savedLamp();
  lan.add(NEW, { mac: MAC_B, deviceName: "Hall Strip" }); // .12 is another lamp now
  heard(MAC_A, NEW); // a stale report claims lamp A is there
  appState.connect(`wss://${OLD}/ws`, undefined, { coldRetryLimit: 6 });
  await advance(60_000, 100);

  assert.notEqual(appState.status.state, "connected");
  const rec = deviceStore.list().find((d) => d.bleMac === MAC_A);
  assert.equal(rec?.wssUrl, `wss://${OLD}/ws`, "lamp A's record is untouched");
  assert.ok(!deviceStore.list().some((d) => d.bleMac === MAC_B), "lamp B is not saved as lamp A, nor at all");
  assert.notEqual(appState.client?.url, `wss://${NEW}/ws`, "the app does not control lamp B");
  // It was looked at (its welcome read), then let go.
  assert.ok(lan.socketsTo(NEW).length >= 1, "the reported address was dialed");
  assert.ok(lan.players.get(NEW)!.count("hello") >= 1);
  assert.equal(lan.liveTo(NEW), 0);
});

test("the search never opens two sockets at once, nor two to one host", async () => {
  savedLamp();
  lan.add(NEW, { mac: MAC_A, deviceName: "Desk Lamp" });
  heard(MAC_A, NEW);
  appState.connect(`wss://${OLD}/ws`, undefined, { coldRetryLimit: 6 });
  await advance(60_000, 100);

  assert.equal(appState.status.state, "connected");
  for (const host of [OLD, NEW, mdnsHostName(MAC_A)]) assert.ok(lan.peakLiveTo(host) <= 1, `${host}: ${lan.peakLiveTo(host)}`);
  assert.equal(lan.peakLive, 1, "the saved address's retries stop while candidates are dialed one by one");
  // It stopped at the first match: the lamp's mDNS name was never dialed.
  assert.equal(lan.socketsTo(mdnsHostName(MAC_A)).length, 0);
});

test("trust follows the device: the moved record keeps its settings, Events and Wi-Fi trust", async () => {
  const oldId = savedLamp();
  localStorage.setItem(`brightness:${oldId}`, "0.4");
  await deviceEvents.record({
    id: "e1",
    deviceId: oldId,
    kind: "restart",
    at: Date.now() - 60_000,
    seenAt: Date.now() - 60_000,
    reason: "power_on",
    uptimeS: 5,
  });
  lan.add(NEW, { mac: MAC_A, deviceName: "Desk Lamp" });
  heard(MAC_A, NEW);
  appState.connect(`wss://${OLD}/ws`, undefined, { coldRetryLimit: 6 });
  await advance(60_000, 100);

  const rec = deviceStore.active()!;
  assert.equal(rec.wssUrl, `wss://${NEW}/ws`);
  assert.ok(deviceStore.wssTrusted(`wss://${NEW}/ws`), "reached over Wi-Fi there: trusted at the new address");
  assert.equal(localStorage.getItem(`brightness:${rec.id}`), "0.4", "per-device settings moved with it");
  const events = await deviceEvents.list(rec.id);
  assert.ok(events.some((e) => e.kind === "restart"), "earlier Events moved with it");
  const moved = events.find((e) => e.kind === "address");
  assert.ok(moved && moved.kind === "address");
  assert.equal(moved.from, OLD);
  assert.equal(moved.to, NEW);
  assert.equal(appState.status.certUrl, null, "no trust prompt");
});

test("pinning follows the device: a lamp answering with its MAC but another certificate is not adopted", async () => {
  savedLamp();
  certPins.set(MAC_A, "aa".repeat(32));
  const impostor = lan.add(NEW, { mac: MAC_A, deviceName: "Desk Lamp" });
  impostor.features = ["tls_info"];
  impostor.certSha256 = "bb".repeat(32);
  heard(MAC_A, NEW);
  appState.connect(`wss://${OLD}/ws`, undefined, { coldRetryLimit: 6 });
  await advance(60_000, 100);

  assert.notEqual(appState.status.state, "connected");
  assert.equal(deviceStore.list().find((d) => d.bleMac === MAC_A)?.wssUrl, `wss://${OLD}/ws`);
  assert.equal(certPins.get(MAC_A), "aa".repeat(32), "the pin is not replaced by a search");
  assert.ok(impostor.count("get_tls_info") >= 1, "its certificate report was read");
  assert.equal(appState.status.certChanged?.reported, "bb".repeat(32), "the user is asked, not left with a lamp that is gone");

  // The real lamp (the pinned certificate) is adopted.
  impostor.certSha256 = "aa".repeat(32);
  await advance(80_000, 100);
  assert.equal(appState.status.state, "connected");
  assert.equal(deviceStore.active()?.wssUrl, `wss://${NEW}/ws`);
  assert.equal(appState.status.certChanged, null, "nothing left to ask");
  certPins.forget(MAC_A);
});

test("a lamp that lost its storage comes back with a new certificate at a new address: one confirmation reconnects it", async () => {
  savedLamp();
  certPins.set(MAC_A, "aa".repeat(32));
  const lamp = lan.add(NEW, { mac: MAC_A, deviceName: "Desk Lamp" });
  lamp.features = ["tls_info"];
  lamp.certSha256 = "bb".repeat(32);
  heard(MAC_A, NEW);
  appState.connect(`wss://${OLD}/ws`, undefined, { coldRetryLimit: 6 });
  await advance(60_000, 100);
  assert.ok(appState.status.certChanged);
  assert.notEqual(appState.status.state, "connected", "not before the user agrees");

  appState.retrustCert();
  await advance(10_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${NEW}/ws`);
  assert.equal(certPins.get(MAC_A), "bb".repeat(32));
  assert.equal(appState.status.certChanged, null);
  certPins.forget(MAC_A);
});

test("disconnecting instead drops the certificate question and keeps the old pin", async () => {
  savedLamp();
  certPins.set(MAC_A, "aa".repeat(32));
  const lamp = lan.add(NEW, { mac: MAC_A, deviceName: "Desk Lamp" });
  lamp.features = ["tls_info"];
  lamp.certSha256 = "bb".repeat(32);
  heard(MAC_A, NEW);
  appState.connect(`wss://${OLD}/ws`, undefined, { coldRetryLimit: 6 });
  await advance(60_000, 100);
  assert.ok(appState.status.certChanged);
  appState.disconnect();
  assert.equal(appState.status.certChanged, null);
  assert.equal(certPins.get(MAC_A), "aa".repeat(32));
  certPins.forget(MAC_A);
});

test("in a browser with nothing to tell it the new address, the trust prompt points at the lamp's own name, and trusting it there reconnects", async () => {
  const name = mdnsHostName(MAC_A);
  assert.equal(name, "splanc-0000aa.local");
  savedLamp();
  // The lamp's name resolves to its new address, where this browser has not trusted
  // its certificate yet: the handshake is refused.
  const atName = lan.add(name, { mac: MAC_A, deviceName: "Desk Lamp" });
  atName.mode = "refuse";
  appState.connect(`wss://${OLD}/ws`, undefined, { coldRetryLimit: 6 }); // nothing at .18
  await advance(45_000, 100);

  assert.equal(appState.status.certUrl, `https://${name}/`);
  assert.equal(appState.status.trustKind, "moved");
  assert.equal(appState.trustAlternative(), `https://${OLD}/`);
  assert.match(appState.status.text, /^not reachable/, "it may just be off");
  assert.notEqual(deviceStore.active()?.wssUrl, `wss://${name}/ws`, "not adopted before its welcome is read");

  // The user trusts it under its name (the cert page), then the app looks for it there. The
  // page still holds the lamp's one connection for the first tries.
  atName.mode = "silent";
  atName.refuseNext = 1;
  const id = deviceStore.activeId()!;
  appState.disconnect();
  appState.redialDevice(id, true);
  await advance(14_000, 100);
  atName.mode = "answer";
  await advance(16_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${name}/ws`, "saved under its stable name from now on");
});

/** The user just confirmed lamp A's page under its name; for now the lamp refuses there. */
function nameJustConfirmed(): { name: string; lamp: FakePlayer; tries: () => number } {
  const name = mdnsHostName(MAC_A);
  savedLamp();
  const lamp = lan.add(name, { mac: MAC_A, deviceName: "Desk Lamp" });
  lamp.mode = "refuse";
  appState.redialDevice(deviceStore.list()[0]!.id, true);
  return { name, lamp, tries: () => lan.socketsTo(name).length };
}

test("the page the user confirmed holds the lamp's one connection for 20 s: connected without another tap", async () => {
  const { name, lamp } = nameJustConfirmed();
  await advance(20_000, 100);
  assert.equal(appState.status.state, "connecting");
  assert.equal(appState.status.text, "looking for it…");
  lamp.mode = "answer";
  await advance(10_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${name}/ws`);
});

test("a confirmed name that never answers is given up, and the card is back", async () => {
  const { name, tries } = nameJustConfirmed();
  await advance(NAME_CONFIRMED_MS + 15_000, 100);
  assert.match(appState.status.text, /^not reachable/);
  assert.equal(appState.status.certUrl, `https://${name}/`);
  assert.ok(tries() <= NAME_CONFIRMED_MS / 1500 + 2, `${tries()} tries`);
});

test("disconnecting or choosing another lamp ends the search for a confirmed name", async () => {
  const { tries } = nameJustConfirmed();
  await advance(8_000, 100);
  appState.disconnect();
  await advance(3_000, 100); // the try under way ends
  const n = tries();
  assert.ok(n > 1);
  await advance(40_000, 100);
  assert.equal(tries(), n);
  assert.equal(appState.status.state, "offline");

  lan.add("192.168.2.77", { mac: MAC_B, deviceName: "Hall Strip" });
  appState.redialDevice(deviceStore.list()[0]!.id, true);
  await advance(8_000, 100);
  appState.connect("wss://192.168.2.77/ws");
  await advance(3_000, 100);
  const m = tries();
  await advance(40_000, 100);
  assert.equal(tries(), m);
  assert.equal(deviceStore.active()?.wssUrl, "wss://192.168.2.77/ws");
  assert.equal(appState.status.state, "connected", appState.status.text);
});

test("a new certificate confirmed under the lamp's own name: accepting it goes back to the name", async () => {
  const name = mdnsHostName(MAC_A);
  savedLamp();
  certPins.set(MAC_A, "aa".repeat(32));
  lan.add(OLD, { mac: MAC_A, deviceName: "Desk Lamp" }).mode = "refuse";
  const atName = lan.add(name, { mac: MAC_A, deviceName: "Desk Lamp" });
  atName.features = ["tls_info"];
  atName.certSha256 = "bb".repeat(32);
  appState.redialDevice(deviceStore.list()[0]!.id, true);
  await advance(10_000, 100);
  assert.equal(appState.status.certChanged?.reported, "bb".repeat(32));

  atName.refuseNext = 2; // the connection it was read over is still closing
  appState.retrustCert();
  await advance(10_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${name}/ws`);
  certPins.forget(MAC_A);
});

test("a lamp that refuses at its saved address is offered there first, its own name second", async () => {
  const name = mdnsHostName(MAC_A);
  savedLamp();
  // Same address, new certificate; the name may lead nowhere on this network (many
  // phones). A browser reports both the same way.
  const lamp = lan.add(OLD, { mac: MAC_A, deviceName: "Desk Lamp" });
  lamp.mode = "refuse";
  lan.add(name, { mac: MAC_A, deviceName: "" }).mode = "refuse"; // fails at once, like an unknown name
  appState.connect(`wss://${OLD}/ws`, undefined, { coldRetryLimit: 6, trustedBefore: true });
  await advance(60_000, 100);
  assert.equal(appState.status.trustKind, "again");
  assert.equal(appState.status.certUrl, `https://${OLD}/`);
  assert.equal(appState.trustAlternative(), `https://${name}/`);

  // The same when the lamp itself said that its certificate is lost.
  deviceStore.expectNewCert(deviceStore.activeId()!);
  appState.disconnect();
  appState.connect(`wss://${OLD}/ws`, undefined, { coldRetryLimit: 6, trustedBefore: true });
  await advance(REDIAL_COOLDOWN_MS + 60_000, 100);
  assert.equal(appState.status.trustKind, "renewed");
  assert.equal(appState.status.certUrl, `https://${OLD}/`);
  assert.equal(appState.trustAlternative(), `https://${name}/`);

  lamp.mode = "answer"; // trusted there
  await advance(30_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${OLD}/ws`);
  assert.equal(appState.trustAlternative(), null);
});

test("an ordinary reboot at the same address reconnects there, without moving the record", async () => {
  savedLamp();
  const lamp = lan.add(OLD, { mac: MAC_A, deviceName: "Desk Lamp" });
  lamp.mode = "silent"; // rebooting
  appState.connect(`wss://${OLD}/ws`, undefined, { coldRetryLimit: 6 });
  await advance(15_000, 100);
  lamp.mode = "answer";
  await advance(60_000, 100);
  assert.equal(appState.status.state, "connected");
  assert.equal(deviceStore.active()?.wssUrl, `wss://${OLD}/ws`);
  assert.equal(deviceStore.list().length, 1);
});

test("candidates: the saved address, then discovery by MAC, then the mDNS name; never another lamp's report", () => {
  const now = Date.now();
  const f = (mac: string, host: string) => ({ key: mac, id: mac, name: "x", host, url: `wss://${host}/ws`, source: "bridge" as const, seenAt: now });
  const c = redialCandidates({ wssUrl: `wss://${OLD}/ws`, bleMac: MAC_A }, [f(MAC_B, "192.168.2.30"), f(MAC_A, NEW), f(MAC_A, OLD)]);
  assert.deepEqual(
    c.map((x) => [x.source, x.url]),
    [
      ["saved", `wss://${OLD}/ws`],
      ["discovery", `wss://${NEW}/ws`],
      ["mdns_name", "wss://splanc-0000aa.local/ws"],
    ],
  );
  assert.deepEqual(redialCandidates({ wssUrl: `wss://${OLD}/ws`, bleMac: "" }, []).length, 1);
});

test("findDevice dials one candidate at a time and stops at the first match", async () => {
  let inFlight = 0;
  let peak = 0;
  const dialed: string[] = [];
  const r = await findDevice(
    { wssUrl: `wss://${OLD}/ws`, bleMac: MAC_A },
    {
      found: () => [{ key: MAC_A, id: MAC_A, name: "x", host: NEW, url: `wss://${NEW}/ws`, source: "mdns", seenAt: 1 }],
      pinFor: () => undefined,
      probe: async (url) => {
        dialed.push(url);
        peak = Math.max(peak, ++inFlight);
        await Promise.resolve();
        inFlight--;
        return url.includes(NEW) ? { kind: "welcome", mac: MAC_A, deviceName: "x" } : { kind: "timeout" };
      },
    },
  );
  assert.equal(r.kind, "found");
  assert.equal(peak, 1);
  assert.deepEqual(dialed, [`wss://${OLD}/ws`, `wss://${NEW}/ws`]);
});

// -- whether a phone finds the lamp's name must never matter to a known address ----------

test("a name that isn't found never delays the saved address, even just after it was confirmed there", async () => {
  const name = mdnsHostName(MAC_A);
  savedLamp();
  const lamp = lan.add(OLD, { mac: MAC_A, deviceName: "Desk Lamp" });
  lan.add(name, { mac: MAC_A, deviceName: "" }).mode = "silent"; // the phone's lookup hangs
  appState.redialDevice(deviceStore.list()[0]!.id, true);
  await advance(2_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${OLD}/ws`);
  assert.equal(lan.socketsTo(name).length, 0, "the address answered first");
  assert.ok(lamp.count("hello") >= 1);
});

test("while the name's lookup hangs, the saved address is tried again and wins as soon as it answers", async () => {
  const name = mdnsHostName(MAC_A);
  savedLamp();
  const lamp = lan.add(OLD, { mac: MAC_A, deviceName: "Desk Lamp" });
  lamp.mode = "refuse"; // its one connection is still held by the page
  lan.add(name, { mac: MAC_A, deviceName: "" }).mode = "silent";
  appState.redialDevice(deviceStore.list()[0]!.id, true);
  await advance(6_000, 100);
  assert.equal(lan.liveTo(name), 1, "the name is being looked for");
  lamp.mode = "answer";
  await advance(7_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${OLD}/ws`);
  assert.equal(lan.liveTo(name), 0, "the lookup was dropped");
  assert.ok(lan.peakLiveTo(OLD) <= 1);
});

/** Lamp A, reached under its name after its address had stopped answering. */
async function namedLamp(): Promise<string> {
  const name = mdnsHostName(MAC_A);
  savedLamp();
  lan.add(name, { mac: MAC_A, deviceName: "Desk Lamp" });
  appState.redialDevice(deviceStore.list()[0]!.id, true);
  await advance(20_000, 100);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${name}/ws`);
  assert.equal(deviceStore.active()?.lastAddr, `wss://${OLD}/ws`, "the last address is kept");
  appState.disconnect();
  await advance(REDIAL_COOLDOWN_MS, 1000);
  return name;
}

for (const [how, mode] of [["hangs", "silent"], ["fails at once", "refuse"]] as const) {
  test(`a lamp saved under its name is reached at its last address when the name's lookup ${how}`, async () => {
    const name = await namedLamp();
    lan.players.get(name)!.mode = mode;
    lan.add(OLD, { mac: MAC_A, deviceName: "Desk Lamp" });
    appState.connect(`wss://${name}/ws`, undefined, { coldRetryLimit: 6 });
    await advance(5_000, 100);
    assert.equal(appState.status.state, "connected", appState.status.text);
    assert.equal(deviceStore.active()?.wssUrl, `wss://${OLD}/ws`);
    assert.equal(deviceStore.active()?.lastAddr, undefined);
    assert.equal(deviceStore.list().length, 1);
  });
}

test("a lamp saved under its name connects there without its last address being dialed", async () => {
  const name = await namedLamp();
  lan.add(OLD, { mac: MAC_B, deviceName: "Hall Strip" }); // another lamp has that address now
  const before = lan.socketsTo(OLD).length;
  appState.connect(`wss://${name}/ws`, undefined, { coldRetryLimit: 6 });
  await advance(30_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${name}/ws`);
  assert.equal(lan.socketsTo(OLD).length, before);
});

test("the name isn't found and the address was never trusted: the address page, which opens, is offered first", async () => {
  const name = await namedLamp();
  lan.players.get(name)!.mode = "refuse";
  const lamp = lan.add(OLD, { mac: MAC_A, deviceName: "Desk Lamp" });
  lamp.mode = "refuse";
  appState.connect(`wss://${name}/ws`, undefined, { coldRetryLimit: 6 });
  await advance(20_000, 100);
  assert.equal(appState.status.certUrl, `https://${OLD}/`);
  assert.equal(appState.status.trustKind, "again");
  assert.equal(appState.trustAlternative(), `https://${name}/`);
});

test("nobody at the last address any more: the name's page stays first", async () => {
  const name = await namedLamp();
  lan.players.get(name)!.mode = "refuse"; // nothing at .18: that attempt is not answered
  appState.connect(`wss://${name}/ws`, undefined, { coldRetryLimit: 6 });
  await advance(40_000, 100);
  assert.equal(appState.status.certUrl, `https://${name}/`);
  assert.equal(appState.trustAlternative(), `https://${OLD}/`);
});

test("another lamp at the last address is not adopted while the name isn't found; both pages can be opened", async () => {
  const name = await namedLamp();
  lan.players.get(name)!.mode = "refuse";
  lan.add(OLD, { mac: MAC_B, deviceName: "Hall Strip" });
  appState.connect(`wss://${name}/ws`, undefined, { coldRetryLimit: 6 });
  await advance(60_000, 100);
  assert.notEqual(appState.status.state, "connected");
  assert.equal(deviceStore.list().find((d) => d.bleMac === MAC_A)?.wssUrl, `wss://${name}/ws`);
  assert.equal(appState.status.certUrl, `https://${name}/`);
  assert.equal(appState.trustAlternative(), `https://${OLD}/`);
});

/** Chrome was closed before it had written the device list to disk: only the selection,
 * which is written at once (store/activeSelection.ts), is still there. */
async function reopenedWithoutDeviceList(name: string): Promise<void> {
  appState.connect(`wss://${name}/ws`, undefined, { coldRetryLimit: 6 });
  await advance(5_000, 100);
  assert.equal(appState.status.state, "connected");
  const chosen = localStorage.getItem(SELECTION_KEY)!;
  appState.disconnect();
  await settle();
  localStorage.clear();
  localStorage.setItem(SELECTION_KEY, chosen);
  lan.players.get(name)!.mode = "refuse"; // the name isn't found any more
}

test("reopened without its device list, a lamp whose name isn't found is reached at its last address", async () => {
  const name = await namedLamp();
  await reopenedWithoutDeviceList(name);
  lan.add(OLD, { mac: MAC_A, deviceName: "Desk Lamp" });
  await appState.restoreActive();
  await advance(5_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${OLD}/ws`);
  assert.equal(deviceStore.list().length, 1);
});

test("the same with an address this browser never trusted: its page is offered too, and confirming it there reconnects", async () => {
  const name = await namedLamp();
  await reopenedWithoutDeviceList(name);
  const lamp = lan.add(OLD, { mac: MAC_A, deviceName: "Desk Lamp" });
  lamp.mode = "refuse";
  await appState.restoreActive();
  await advance(20_000, 100);
  assert.equal(appState.status.certUrl, `https://${OLD}/`);
  assert.equal(appState.trustAlternative(), `https://${name}/`);

  const id = deviceStore.activeId()!;
  appState.disconnect();
  lamp.mode = "answer";
  appState.redialDevice(id, true);
  await advance(5_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${OLD}/ws`);
});
