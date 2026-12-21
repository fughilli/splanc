/** BLE transport SocketLike wiring (src/net/bleTransport.ts) — drive a fake GATT
 * device and assert the send path frames+chunks and the notify path reassembles,
 * matching the firmware framing (improv_ble.cpp). No Web Bluetooth needed. */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BLE_FAST_UPLOAD_BYTES,
  BLE_FAST_UPLOAD_DEPTH,
  BleSocket,
  bleDeviceUrl,
  SETUP_ATTEMPTS,
  isEstablishFailure,
  isSetupLoss,
  parseCredit,
  retrySetup,
} from "../src/net/bleTransport";
import { FrameReassembler, frameWithLength } from "../src/net/bleFrame";

// bleDeviceUrl is the drawer's dedup key for a BLE device. It keys on Web
// Bluetooth's device.id — unique per physical device and rename-invariant — NOT
// the advertised name (which is user-editable and non-unique). The two
// requirements below are the reason the name can't be the key.
test("bleDeviceUrl survives a rename (keyed on device.id, not the editable name)", () => {
  const before = bleDeviceUrl({ id: "dev-1", name: "Led Widget E2F5EF" });
  const afterRename = bleDeviceUrl({ id: "dev-1", name: "Kitchen" });
  assert.equal(before, afterRename); // same physical device -> same record after a rename
  assert.equal(before, "ble:dev-1");
});

test("bleDeviceUrl disambiguates two DISTINCT devices that share a display name", () => {
  // Both renamed to "Kitchen" — keying on the name would merge them; device.id must not.
  assert.notEqual(
    bleDeviceUrl({ id: "dev-1", name: "Kitchen" }),
    bleDeviceUrl({ id: "dev-2", name: "Kitchen" }),
  );
});

test("bleDeviceUrl falls back defensively for an id-less device", () => {
  assert.equal(bleDeviceUrl({ id: "abc" }), "ble:abc");
  assert.equal(bleDeviceUrl({ name: "whatever" }), "ble:unknown"); // never keys on the name
});

type Listener = (ev: { target: unknown }) => void;

/** A fake GATT characteristic: records writes; can fire notifications. */
class FakeChar {
  value?: DataView;
  writes: Uint8Array[] = [];
  private listeners: Listener[] = [];
  addEventListener(_type: string, cb: Listener): void {
    this.listeners.push(cb);
  }
  startNotifications(): Promise<unknown> {
    return Promise.resolve();
  }
  async writeValueWithResponse(data: BufferSource): Promise<void> {
    const u = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
    this.writes.push(u.slice());
  }
  async writeValue(data: BufferSource): Promise<void> {
    return this.writeValueWithResponse(data);
  }
  /** Simulate a device->app notification carrying `bytes`. */
  fire(bytes: Uint8Array): void {
    this.value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (const cb of this.listeners) cb({ target: this });
  }
}

class FakeDevice {
  rx = new FakeChar();
  tx = new FakeChar();
  gatt = {
    connect: async () => ({
      getPrimaryService: async (_uuid: string) => ({
        getCharacteristic: async (uuid: string) =>
          uuid.startsWith("9f5b0001") ? this.rx : this.tx,
      }),
    }),
    disconnect: () => undefined,
  };
  addEventListener(_type: string, _cb: () => void): void {}
}

const opened = (sock: BleSocket): Promise<void> =>
  new Promise((resolve) => {
    sock.onopen = () => resolve();
  });
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

test("BleSocket opens, frames+chunks the send, and reassembles notifications", async () => {
  const dev = new FakeDevice();
  const sock = new BleSocket(dev as never);
  await opened(sock);
  assert.equal(sock.readyState, 1); // OPEN

  // Send a payload larger than one GATT write unit (180) so it is chunked.
  const payload = Uint8Array.from({ length: 400 }, (_, i) => (i * 3) & 0xff);
  const received: Uint8Array[] = [];
  sock.onmessage = (ev) => received.push(ev.data as Uint8Array);
  sock.send(payload);
  await tick();
  await tick();

  // The RX characteristic saw the length-prefixed frame, split into <=180B writes.
  assert.ok(dev.rx.writes.length >= 3, `expected multiple chunks, got ${dev.rx.writes.length}`);
  for (const w of dev.rx.writes) assert.ok(w.length <= 180);
  const reassembled = dev.rx.writes.reduce((acc, w) => {
    const m = new Uint8Array(acc.length + w.length);
    m.set(acc);
    m.set(w, acc.length);
    return m;
  }, new Uint8Array(0));
  assert.deepEqual(Array.from(reassembled), Array.from(frameWithLength(payload)));

  // A framed reply split across two notifications reassembles into one message.
  const reply = Uint8Array.from({ length: 250 }, (_, i) => i & 0xff);
  const wire = frameWithLength(reply);
  dev.tx.fire(wire.subarray(0, 100));
  dev.tx.fire(wire.subarray(100));
  assert.equal(received.length, 1);
  assert.deepEqual(Array.from(received[0]!), Array.from(reply));
});

test("BleSocket ignores string sends (binary protocol only) and closes cleanly", async () => {
  const dev = new FakeDevice();
  const sock = new BleSocket(dev as never);
  await opened(sock);
  sock.send("not binary");
  await tick();
  assert.equal(dev.rx.writes.length, 0);

  let closed = false;
  sock.onclose = () => {
    closed = true;
  };
  sock.close();
  assert.equal(sock.readyState, 3); // CLOSED
  assert.ok(closed);
});

test("FrameReassembler and frameWithLength round-trip (transport uses both)", () => {
  const r = new FrameReassembler();
  const a = frameWithLength(Uint8Array.of(1, 2, 3));
  const out = r.push(a);
  assert.equal(out.length, 1);
  assert.deepEqual(Array.from(out[0]!), [1, 2, 3]);
});

// --- Flow control (the credit characteristic: writes without response) --------------

/** A credit characteristic: read returns the current value; `grant` notifies a new one. */
class FakeCreditChar extends FakeChar {
  consumed = 0;
  window = 2;
  mtu = 247;
  private dv(): DataView {
    const b = new DataView(new ArrayBuffer(8));
    b.setUint32(0, this.consumed >>> 0, true);
    b.setUint8(4, this.window);
    b.setUint16(6, this.mtu, true);
    return b;
  }
  async readValue(): Promise<DataView> {
    return this.dv();
  }
  grant(consumed: number): void {
    this.consumed = consumed;
    const d = this.dv();
    this.fire(new Uint8Array(d.buffer));
  }
}

/** An RX characteristic that also takes writes without response (recorded apart). */
class FakeRxNoRsp extends FakeChar {
  noRsp: Uint8Array[] = [];
  async writeValueWithoutResponse(data: BufferSource): Promise<void> {
    const u = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
    this.noRsp.push(u.slice());
  }
}

class FlowDevice extends FakeDevice {
  override rx = new FakeRxNoRsp();
  credit = new FakeCreditChar();
  override gatt = {
    connect: async () => ({
      getPrimaryService: async (_uuid: string) => ({
        getCharacteristic: async (uuid: string) =>
          uuid.startsWith("9f5b0001") ? this.rx : uuid.startsWith("9f5b0003") ? this.credit : this.tx,
      }),
    }),
    disconnect: () => undefined,
  };
}

test("parseCredit reads [consumed u32][window u8][0][mtu u16], little-endian", () => {
  const b = new DataView(new ArrayBuffer(8));
  b.setUint32(0, 0xfffffffe, true);
  b.setUint8(4, 4);
  b.setUint16(6, 247, true);
  assert.deepEqual(parseCredit(b), { consumed: 0xfffffffe, window: 4, mtu: 247 });
  assert.equal(parseCredit(new DataView(new ArrayBuffer(4))), null);
});

test("BleSocket streams writes without response, MTU-sized, within the device's credit window", async () => {
  const dev = new FlowDevice();
  dev.credit.consumed = 0xfffffffe; // the count wraps mid-test
  const sock = new BleSocket(dev as never);
  await opened(sock);
  assert.equal(sock.flowControlled, true);
  assert.deepEqual(sock.uploadWindow, { bytes: BLE_FAST_UPLOAD_BYTES, depth: BLE_FAST_UPLOAD_DEPTH });
  const payload = Uint8Array.from({ length: 1000 }, (_, i) => i & 0xff); // 1004 framed = 5 writes of <= 244
  sock.send(payload);
  for (let i = 0; i < 5; i++) await tick();
  // Window 2: two writes out, then it waits for the device.
  assert.equal(dev.rx.noRsp.length, 2);
  assert.equal(dev.rx.writes.length, 0, "no write-with-response on a flow-controlled link");
  dev.credit.grant(0xffffffff); // one consumed
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(dev.rx.noRsp.length, 3);
  dev.credit.grant(1); // wrapped: all three sent are consumed, the last two may go
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(dev.rx.noRsp.length, 5);
  for (const w of dev.rx.noRsp) assert.ok(w.length <= 244);
  const all = new Uint8Array(dev.rx.noRsp.reduce((n, w) => n + w.length, 0));
  let o = 0;
  for (const w of dev.rx.noRsp) {
    all.set(w, o);
    o += w.length;
  }
  assert.deepEqual(Array.from(all), Array.from(frameWithLength(payload)));
});

test("BleSocket falls back to writes with response while the device's window is 0", async () => {
  const dev = new FlowDevice();
  dev.credit.window = 0; // a link still at 27-octet LL PDUs
  const sock = new BleSocket(dev as never);
  await opened(sock);
  sock.send(new Uint8Array(10));
  for (let i = 0; i < 3; i++) await tick();
  assert.equal(dev.rx.noRsp.length, 0);
  assert.equal(dev.rx.writes.length, 1);
});

test("BleSocket stays on the legacy path without the credit characteristic", async () => {
  const dev = new FakeDevice();
  const sock = new BleSocket(dev as never);
  await opened(sock);
  assert.equal(sock.flowControlled, false);
  assert.equal(sock.uploadWindow, undefined);
});

// The phone's controller sometimes fails to establish a link the device answered
// correctly (HCI 0x3E; Chrome: "Connection attempt failed."). The app retries that
// connect silently: the socket opens, and nothing is reported closed.
const establishFailure = (): Error =>
  Object.assign(new Error("Connection attempt failed."), { name: "NetworkError" });

test("isEstablishFailure matches Chrome's 0x3E rejection only", () => {
  assert.ok(isEstablishFailure(establishFailure()));
  assert.ok(isEstablishFailure("NetworkError: Connection attempt failed."));
  const lostInDiscovery = new Error("GATT Server is disconnected. Cannot retrieve services.");
  assert.ok(!isEstablishFailure(lostInDiscovery));
  assert.ok(!isEstablishFailure(new Error("User cancelled the requestDevice() chooser.")));
});

const setupLoss = (): Error =>
  Object.assign(new Error("GATT Server is disconnected. Cannot retrieve services."), {
    name: "NetworkError",
  });

test("isSetupLoss matches a link lost during setup only", () => {
  assert.ok(isSetupLoss(setupLoss()));
  assert.ok(isSetupLoss("gattserverdisconnected during setup"));
  assert.ok(!isSetupLoss(establishFailure()));
  assert.ok(!isSetupLoss(new Error("No Services matching UUID found in Device.")));
});

test("retrySetup retries establish failures and setup losses, and returns the link", async () => {
  let calls = 0;
  const server = await retrySetup(async (n) => {
    calls++;
    assert.equal(n, calls);
    if (calls === 1) throw establishFailure();
    if (calls === 2) throw setupLoss();
    return "server";
  });
  assert.equal(server, "server");
  assert.equal(calls, 3);
});

test("retrySetup does not retry other errors, and gives up after its attempts", async () => {
  let calls = 0;
  await assert.rejects(
    retrySetup(async () => {
      calls++;
      throw new Error("Bluetooth adapter not available.");
    }),
    /adapter not available/,
  );
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(
    retrySetup(async () => {
      calls++;
      throw setupLoss();
    }),
    /GATT Server is disconnected/,
  );
  assert.equal(calls, SETUP_ATTEMPTS);
});

/** A FakeDevice that delivers gattserverdisconnected and can break a connect's setup. */
class LossyDevice extends FakeDevice {
  connects = 0;
  private dl: (() => void)[] = [];
  override addEventListener(type: string, cb: () => void): void {
    if (type === "gattserverdisconnected") this.dl.push(cb);
  }
  disconnected(): void {
    for (const cb of this.dl) cb();
  }
  /** `plan(n)` for connect n: "ok", "reject" (discovery rejects, link lost) or "hang"
   * (discovery never settles; the link-loss event ends it). */
  constructor(plan: (n: number) => "ok" | "reject" | "hang") {
    super();
    const ok = this.gatt.connect;
    this.gatt.connect = async () => {
      const n = ++this.connects;
      // A reconnect takes a while (the device re-advertises after its supervision
      // timeout): a late event from the previous link lands before this one is up.
      await new Promise((r) => setTimeout(r, 5));
      const server = await ok();
      const how = plan(n);
      if (how === "ok") return server;
      return {
        getPrimaryService: (_uuid: string) => {
          if (how === "hang") {
            setTimeout(() => this.disconnected(), 0);
            return new Promise<never>(() => {});
          }
          // Chrome rejects the pending call and fires the event; the event may come
          // late, while the retry is already connecting: it must not end that attempt.
          setTimeout(() => this.disconnected(), 0);
          return Promise.reject(setupLoss());
        },
      } as typeof server;
    };
  }
}

test("BleSocket rides through a link lost during setup (rejected or hung discovery)", async () => {
  for (const how of ["reject", "hang"] as const) {
    const dev = new LossyDevice((n) => (n === 1 ? how : "ok"));
    const sock = new BleSocket(dev as never);
    let closed = false;
    sock.onclose = () => {
      closed = true;
    };
    await opened(sock);
    assert.equal(dev.connects, 2, how);
    assert.equal(sock.readyState, 1);
    assert.equal(closed, false);
    // Notifications arrive once, not once per attempt.
    const got: Uint8Array[] = [];
    sock.onmessage = (ev) => got.push(ev.data as Uint8Array);
    dev.tx.fire(frameWithLength(Uint8Array.of(7)));
    assert.equal(got.length, 1);
  }
});

test("BleSocket gives up after its setup attempts and reports the close", async () => {
  const dev = new LossyDevice(() => "reject");
  const sock = new BleSocket(dev as never);
  await new Promise<void>((resolve) => {
    sock.onclose = () => resolve();
  });
  assert.equal(dev.connects, SETUP_ATTEMPTS);
  assert.match(sock.lastError ?? "", /GATT Server is disconnected/);
});

test("BleSocket reports a link lost after it opened as a close, without reconnecting", async () => {
  const dev = new LossyDevice(() => "ok");
  const sock = new BleSocket(dev as never);
  await opened(sock);
  let closed = false;
  sock.onclose = () => {
    closed = true;
  };
  dev.disconnected();
  assert.equal(closed, true);
  assert.equal(sock.lastError, "gattserverdisconnected");
  await tick();
  assert.equal(dev.connects, 1);
});

test("BleSocket rides through a failed establishment: opens, never reports a close", async () => {
  const dev = new FakeDevice();
  const realConnect = dev.gatt.connect;
  let calls = 0;
  dev.gatt.connect = async () => {
    calls++;
    if (calls === 1) throw establishFailure();
    return realConnect();
  };
  const sock = new BleSocket(dev as never);
  let closed = false;
  sock.onclose = () => {
    closed = true;
  };
  await opened(sock);
  assert.equal(calls, 2);
  assert.equal(sock.readyState, 1);
  assert.equal(closed, false);
});
