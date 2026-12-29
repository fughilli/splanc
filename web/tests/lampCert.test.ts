/**
 * The iOS app asks when a lamp's certificate changes: a lamp that was reset, a lamp that
 * can't keep one, another lamp at a known address.
 *
 * The real app against simulated players behind a stand-in WssBridge plugin.
 */

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { installFakeDom } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_766_000_000_000 });
after(() => mock.timers.reset());

import { ConnectFailedError, GAVE_UP_RETRY_MS, LedMapperClient } from "../src/net/client";
import { CERT_CHANGE_AGAIN_MS, LEGACY_SHARED_CERT_SHA256, certPins } from "../src/net/deviceTrust";
import { discovery } from "../src/net/discovery";
import { BridgeSocket } from "../src/net/bridgeSocket";
import { LampPath } from "../src/net/lampPath";
import { decodeClient, encodeServer } from "../src/net/proto";
import { nativeSocketFactory } from "../src/net/nativeSocket";
import { probeIdentity } from "../src/net/redial";
import { deviceStore } from "../src/store/deviceStore";
import { REDIAL_COOLDOWN_MS, appState } from "../src/ui/app/state";
import { FakeLan, FakeWebSocket, advance, outcome, settle, type FakePlayer } from "./deviceFakes";

const MAC_A = "58:E6:C5:00:00:AA";
const MAC_B = "58:E6:C5:00:00:BB";
const CERT_A = "aa".repeat(32);
const CERT_B = "bb".repeat(32);
const CERT_X = "cc".repeat(32);
const HOST = "192.168.2.18";
const MOVED = "192.168.2.12";
const URL_A = `wss://${HOST}/ws`;

let lan: FakeLan;
/** host -> the certificate the handshake there proves ("" = the plugin couldn't tell). */
const proves = new Map<string, string>();

/** Hosts outside the user's networks, whose certificate iOS checked itself. */
const verified = new Set<string>();
/** ... and those whose certificate it refused. */
const rejected = new Set<string>();

type Ev = Record<string, unknown>;
const listeners = new Set<(e: Ev) => void>();
const open = new Map<string, FakeWebSocket>();
let nextId = 0;
/** What the phone's own discovery finds on the network. */
let adverts: Ev[] = [];
let mdns: (e: Ev) => void = () => undefined;
const bridge = {
  connect: async ({ url }: { url: string }) => {
    const id = `s${nextId++}`;
    const ws = new FakeWebSocket(url, lan);
    const emit = (e: Ev): void => listeners.forEach((l) => l({ id, ...e }));
    ws.onopen = () => emit(verified.has(ws.host) ? { type: "open", certSha256: "", verified: true } : { type: "open", certSha256: proves.get(ws.host) ?? "" });
    ws.onmessage = (m) => emit({ type: "message", binary: true, data: Buffer.from(m.data as Uint8Array).toString("base64") });
    ws.onclose = () => {
      if (rejected.has(ws.host)) emit({ type: "error", message: "The certificate is invalid.", certRejected: true });
      emit({ type: "close", code: 1006 });
    };
    open.set(id, ws);
    return { id };
  },
  send: async (o: { id: string; data: string }) => open.get(o.id)!.send(new Uint8Array(Buffer.from(o.data, "base64"))),
  close: async (o: { id: string }) => open.get(o.id)?.close(),
  addListener: async (ev: string, cb: (e: Ev) => void) => {
    if (ev === "wssEvent") listeners.add(cb);
    else mdns = cb;
    return { remove: async () => undefined };
  },
  startDiscovery: async () => adverts.forEach((a) => mdns(a)),
  stopDiscovery: async () => undefined,
};

function lampAt(host: string, mac: string, name: string, cert: string): FakePlayer {
  const p = lan.add(host, { mac, deviceName: name });
  p.features = ["tls_info"];
  p.certSha256 = cert;
  proves.set(host, cert);
  return p;
}

/** Everything an app sent to a lamp besides its hello. */
const used = (p: FakePlayer): string[] => p.received.map((m) => m.type).filter((t) => t !== "hello");

/** Lamp A, used before at HOST: its certificate is remembered. */
async function knownLamp(): Promise<FakePlayer> {
  const p = lampAt(HOST, MAC_A, "Desk Lamp", CERT_A);
  appState.connect(URL_A);
  await advance(1_000);
  assert.equal(appState.status.state, "connected");
  assert.equal(certPins.get(MAC_A), CERT_A);
  appState.disconnect();
  await settle();
  p.received.length = 0;
  return p;
}

beforeEach(() => {
  dom.document.hidden = true;
  localStorage.clear();
  discovery.reset();
  proves.clear();
  verified.clear();
  rejected.clear();
  adverts = [];
  lan = new FakeLan();
  (globalThis as Record<string, unknown>).Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => "ios",
    isPluginAvailable: () => true,
    registerPlugin: () => bridge,
    Plugins: { WssBridge: bridge },
  };
});

afterEach(async () => {
  appState.disconnect();
  await settle();
  await advance(REDIAL_COOLDOWN_MS, 1000);
  delete (globalThis as Record<string, unknown>).Capacitor;
  localStorage.clear();
});

test("a known lamp with its certificate connects without a question", async () => {
  await knownLamp();
  appState.connect(URL_A);
  await advance(1_000);
  assert.equal(appState.status.state, "connected");
  assert.equal(appState.status.certChanged ?? null, null);
});

test("a lamp whose certificate changed: the user is asked", async () => {
  const p = await knownLamp();
  proves.set(HOST, CERT_X);
  appState.connect(URL_A);
  await advance(20_000, 250);
  assert.notEqual(appState.status.state, "connected");
  assert.deepEqual(used(p), []);
  assert.equal(appState.status.certChanged?.mac, MAC_A);
  assert.equal(appState.status.certChanged?.reported, CERT_X);
  assert.equal(certPins.get(MAC_A), CERT_A);
});

test("the user reset the lamp: accepting its new certificate connects", async () => {
  const p = await knownLamp();
  p.certSha256 = CERT_X;
  proves.set(HOST, CERT_X);
  appState.connect(URL_A);
  await advance(20_000, 250);
  assert.ok(appState.status.certChanged);
  appState.retrustCert();
  await advance(10_000, 250);
  assert.equal(appState.status.state, "connected");
  assert.equal(appState.status.certChanged ?? null, null);
  assert.equal(certPins.get(MAC_A), CERT_X);
});

test("a lamp with a new certificate at every start: the second time the app says what is wrong", async () => {
  await knownLamp();
  const ask = async (cert: string): Promise<NonNullable<typeof appState.status.certChanged>> => {
    proves.set(HOST, cert);
    appState.connect(URL_A);
    await advance(20_000, 250);
    assert.notEqual(appState.status.state, "connected");
    return appState.status.certChanged!;
  };
  const accept = async (): Promise<void> => {
    appState.retrustCert();
    await advance(20_000, 250);
    assert.equal(appState.status.state, "connected");
    appState.disconnect();
    await settle();
  };
  const first = await ask(CERT_X);
  assert.ok(!first.again);
  assert.doesNotMatch(first.message, /can't save its settings/);
  await accept();

  const second = await ask(CERT_B);
  assert.ok(second.again);
  assert.match(second.message, /can't save its settings/);
  assert.match(second.message, /another device may be answering/);
  await accept(); // still usable

  mock.timers.setTime(Date.now() + CERT_CHANGE_AGAIN_MS);
  assert.ok(!(await ask(CERT_X)).again); // long after: the ordinary question
});

test("a changed certificate at a reconnect in the background: asks, and goes on by itself when the known one is back", async () => {
  const p = await knownLamp();
  appState.connect(URL_A);
  await advance(1_000);
  p.received.length = 0;
  proves.set(HOST, CERT_X);
  [...open.values()].at(-1)!.serverClose();
  await advance(5_000, 250);
  assert.notEqual(appState.status.state, "connected");
  assert.deepEqual(used(p), []);
  proves.set(HOST, CERT_A);
  await advance(GAVE_UP_RETRY_MS + 5_000, 250);
  assert.equal(appState.status.state, "connected");
  assert.equal(appState.status.certChanged ?? null, null);
});

test("a certificate that changed while an update waits for the lamp: asks", async () => {
  const p = await knownLamp();
  const c = new LedMapperClient(URL_A, { socketFactory: nativeSocketFactory()!, certTrustPossible: false });
  await c.connect();
  proves.set(HOST, CERT_X);
  p.received.length = 0;
  c.expectRestart();
  const back = c.waitForWelcome(() => true, 60_000);
  await advance(10_000, 250);
  assert.equal((await outcome(back)).state, "pending");
  assert.deepEqual(used(p), []);
  proves.set(HOST, CERT_A); // the lamp itself again
  await advance(GAVE_UP_RETRY_MS, 250);
  assert.equal((await outcome(back)).state, "fulfilled");
  c.close();
});

test("a lamp not met before at a saved lamp's address is asked about, then used", async () => {
  await knownLamp();
  const b = lampAt(HOST, MAC_B, "Desk Lamp", CERT_B);
  appState.connect(URL_A);
  await advance(40_000, 250);
  assert.notEqual(appState.status.state, "connected");
  assert.deepEqual(used(b), []);
  assert.equal(certPins.get(MAC_B), undefined);
  assert.equal(appState.status.certChanged?.otherAt, URL_A);
  appState.retrustCert();
  await advance(5_000, 250);
  assert.equal(appState.status.state, "connected");
  assert.equal(certPins.get(MAC_B), CERT_B);
  assert.equal(certPins.get(MAC_A), CERT_A);
});

test("the saved lamp moved: it is found at its new address, no question", async () => {
  await knownLamp();
  const b = lampAt(HOST, MAC_B, "Other", CERT_B);
  lampAt(MOVED, MAC_A, "Desk Lamp", CERT_A);
  adverts = [{ name: "Desk Lamp", host: "splanc-0000aa.local.", port: 443, addresses: [MOVED], txt: { id: MAC_A, name: "Desk Lamp" }, lost: false }];
  appState.connect(URL_A);
  await advance(30_000, 250);
  assert.equal(appState.status.state, "connected");
  assert.equal(appState.client?.welcome?.mac, MAC_A);
  assert.equal(appState.status.certChanged ?? null, null);
  assert.deepEqual(used(b), []);
});

test("two known lamps that swapped addresses need no question", async () => {
  await knownLamp();
  lampAt(HOST, MAC_B, "Other", CERT_B);
  certPins.set(MAC_B, CERT_B);
  appState.connect(URL_A);
  await advance(1_000);
  assert.equal(appState.status.state, "connected");
  assert.equal(appState.client?.welcome?.mac, MAC_B);
});

test("the old shared certificate is replaced without a question", async () => {
  lampAt(HOST, MAC_A, "Desk Lamp", CERT_A);
  certPins.set(MAC_A, LEGACY_SHARED_CERT_SHA256);
  appState.connect(URL_A);
  await advance(1_000);
  assert.equal(appState.status.state, "connected");
  assert.equal(certPins.get(MAC_A), CERT_A);
});

test("a certificate the socket couldn't tell: the app tries again", async () => {
  const p = await knownLamp();
  proves.set(HOST, "");
  const c = new LedMapperClient(URL_A, { socketFactory: nativeSocketFactory()!, certTrustPossible: false });
  const r = await outcome(c.connect());
  c.close();
  assert.equal(r.state, "rejected");
  assert.ok(r.state === "rejected" && r.reason instanceof ConnectFailedError && r.reason.refusal?.kind === "changed");
  assert.deepEqual(used(p), []);
  assert.equal((await probeIdentity(URL_A, { socketFactory: nativeSocketFactory()! })).kind, "failed");
});

test("the certificate stays unknown: after three tries the app says how to go on", async () => {
  await knownLamp();
  proves.set(HOST, "");
  appState.connect(URL_A);
  await advance(12_000, 250);
  assert.match(appState.status.error ?? "", /couldn't be checked\. Retrying/);
  await advance(6 * GAVE_UP_RETRY_MS, 250);
  assert.match(appState.status.error ?? "", /Close the app completely, then open it again/);
  proves.set(HOST, CERT_A); // the app was opened again, or iOS asked once more
  await advance(3 * GAVE_UP_RETRY_MS, 250);
  assert.equal(appState.status.state, "connected");
  assert.equal(appState.status.error, null);
});

test("a known lamp through a bridge: the bridge's own certificate plays no part", async () => {
  const p = await knownLamp();
  proves.set(HOST, CERT_X); // what this address would show a direct connection
  let sent: BridgeSocket;
  const link = {
    framesReady: true,
    frameBacklog: 0,
    attachSocket: (s: BridgeSocket) => s.opened(),
    detachSocket: () => undefined,
    queueFrame: (f: { d: string }) =>
      p.handle(decodeClient(new Uint8Array(Buffer.from(f.d, "base64"))) as never, (m) =>
        queueMicrotask(() => sent.receive(Buffer.from(encodeServer(m)).toString("base64"))),
      ),
  };
  const path = new LampPath({ direct: null, bridge: () => (sent = new BridgeSocket(link, "p1")), directFirst: () => false });
  appState.connect(URL_A, undefined, { socketFactory: path.factory });
  await advance(2_000);
  assert.equal(appState.status.state, "connected");
  assert.equal(appState.status.certChanged ?? null, null);
  assert.equal(certPins.get(MAC_A), CERT_A);
});

test("a known lamp behind a public server whose certificate iOS accepted connects without a question", async () => {
  await knownLamp();
  lampAt("lamp.example.com", MAC_A, "Desk Lamp", CERT_A);
  verified.add("lamp.example.com");
  appState.connect("wss://lamp.example.com/ws");
  await advance(1_000);
  assert.equal(appState.status.state, "connected");
  assert.equal(appState.status.certChanged ?? null, null);
  assert.equal(certPins.get(MAC_A), CERT_A);
});

test("a lamp at a public address without a valid certificate: the app says what to do", async () => {
  lampAt("lamp.example.com", MAC_A, "Desk Lamp", CERT_A).mode = "refuse"; // iOS ends the handshake
  rejected.add("lamp.example.com");
  appState.connect("wss://lamp.example.com/ws");
  await advance(20_000, 250);
  assert.notEqual(appState.status.state, "connected");
  assert.match(appState.status.error ?? "", /lamp\.example\.com is a public internet address/);
  assert.match(appState.status.error ?? "", /own Wi-Fi network/);
  assert.equal(appState.status.certUrl, null);
});

test("firmware that reports no certificate is used as before and not remembered", async () => {
  const p = lampAt(MOVED, MAC_B, "Old", CERT_B);
  p.features = null;
  appState.connect(`wss://${MOVED}/ws`);
  await advance(1_000);
  assert.equal(appState.status.state, "connected");
  assert.equal(certPins.get(MAC_B), undefined);
});
