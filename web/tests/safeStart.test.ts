/** What the app says about a lamp that started with safe settings (net/safeStart.ts). */

import assert from "node:assert/strict";
import { test } from "node:test";
import { create, fromBinary, toBinary, toJson } from "@bufbuild/protobuf";
import { SafeStartSchema, WelcomeSchema } from "../src/gen/ledmapper_pb";
import type { ServerMessage } from "@ledmapper/protocol";
import { LedMapperClient, type SocketLike } from "../src/net/client";
import { MANIFEST_LEN, OtaError, onlyUpdates, updateFirmware, type OtaDevice } from "../src/net/otaUpdate";
import { decodeServer, encodeServer, type OtaStatusFlat } from "../src/net/proto";
import { safeStartNote, usableWelcome, waitsForUpdate, WAITING_TEXT, type SafeStartFields } from "../src/net/safeStart";

test("a normal start, or older firmware: nothing", () => {
  assert.equal(safeStartNote(null), null);
  assert.equal(safeStartNote({}), null);
  const plain = toJson(WelcomeSchema, create(WelcomeSchema, {})) as SafeStartFields;
  assert.equal(safeStartNote(plain), null);
});

test("why and what is off, as the lamp's bytes decode", () => {
  const bytes = toBinary(
    WelcomeSchema,
    create(WelcomeSchema, { safeStart: { reason: 2, off: ["leds", "effect"], failedStarts: 3 } }),
  );
  const note = safeStartNote(toJson(WelcomeSchema, fromBinary(WelcomeSchema, bytes)) as SafeStartFields);
  assert.match(note!.body, /kept crashing/);
  assert.match(note!.body, /\. For now only the first LEDs light up, and your saved effect is off\. Nothing/);
  assert.match(note!.body, /Nothing was deleted/);
  assert.equal(note!.action.hash, "#/settings/hardware");
});

test("no way out, three things off", () => {
  const note = safeStartNote({ safeStart: { reason: "NO_FRONT_END", off: ["leds", "led_pins", "tracker"] } });
  assert.match(note!.body, /couldn't be reached/);
  assert.match(note!.body, /For now only the first LEDs light up, on the standard pins, and the tracker is off\./);
});

test("only the effect or the driver off: not the hardware page", () => {
  const note = safeStartNote({ safeStart: { reason: "CRASH_LOOP", off: ["effect", "driver"] } });
  assert.equal(note!.action.hash, "#/effects");
});

test("newer firmware: unknown words and reasons still make sense", () => {
  const note = safeStartNote({ safeStart: { reason: 9, off: ["warp_core"] } });
  assert.match(note!.body, /couldn't start with its saved settings/);
  assert.doesNotMatch(note!.body, /warp_core|For now/);
});

test("it names only what is off", () => {
  const body = (off: string[]): string => safeStartNote({ safeStart: { reason: 2, off } })!.body;
  assert.match(body(["leds"]), /For now only the first LEDs light up\. /);
  assert.match(body(["led_pins", "effect"]), /For now the LEDs use the standard pins, and your saved effect is off\. /);
  assert.match(body(["effect"]), /For now your saved effect is off\. /);
  assert.match(body(["network_outputs"]), /For now the network outputs are off\. /);
  assert.match(body(["ethernet", "driver", "effect"]), /For now Ethernet, the sensor driver and your saved effect are off\. /);
  assert.doesNotMatch(body([]), /For now/);
});

const WAITING = { reason: 2, failedStarts: 6, waitingForUpdate: true };

test("waiting for an update: only that text and the update, as the lamp's bytes decode", () => {
  const bytes = toBinary(WelcomeSchema, create(WelcomeSchema, { safeStart: WAITING }));
  const w = toJson(WelcomeSchema, fromBinary(WelcomeSchema, bytes)) as SafeStartFields;
  assert.equal(waitsForUpdate(w), true);
  assert.equal(onlyUpdates(w as never), true);
  const note = safeStartNote(w)!;
  assert.equal(note.body, WAITING_TEXT);
  assert.deepEqual(note.action, { label: "Update", hash: null });
  assert.equal(waitsForUpdate({ safeStart: { reason: 2, failedStarts: 3 } }), false, "a safe start still takes everything");
});

/** The bytes safe_start.cpp puts together for this state (reason, failed starts, waiting). */
test("the lamp's own safe_start bytes", () => {
  const safe = [0x08, 2, 0x18, 6, 0x20, 1];
  const w = toJson(WelcomeSchema, create(WelcomeSchema, { safeStart: fromBinary(SafeStartSchema, new Uint8Array(safe)) })) as SafeStartFields;
  assert.equal(waitsForUpdate(w), true);
  assert.equal(safeStartNote(w)!.body, "This lamp couldn't start and is waiting for an update.");
  const safeOnly = toJson(WelcomeSchema, create(WelcomeSchema, { safeStart: fromBinary(SafeStartSchema, new Uint8Array(safe.slice(0, 4))) })) as SafeStartFields;
  assert.equal(safeStartNote(safeOnly)!.title, "Started with safe settings");
});

/** The P4's refusal (ota_p4.cpp refuse(): ota_status, STATE_FAILED, the code), over the wire. */
test("a version refused as older: words, not the code, and nothing sent after it", async () => {
  const wire = encodeServer({
    type: "ota_status", mode: "MODE_APP", state: "STATE_FAILED", error: "downgrade", version: 0, size: 0, offset: 0, appVersion: 1_020_000,
    appFwVersion: "1.20.0", loaderReason: "", lastResult: "", loaderVersion: 0, maxChunk: 4096, slotSize: 0x400000,
  } as unknown as ServerMessage);
  const answer = decodeServer(wire) as unknown as OtaStatusFlat;
  assert.equal(answer.error, "downgrade");
  const pkg = new Uint8Array(MANIFEST_LEN + 10);
  const v = new DataView(pkg.buffer);
  v.setUint32(0, 1_019_005, true);
  v.setUint32(4, 10, true);
  v.setUint32(40, 16 << 24, true);
  let chunks = 0;
  const dev = {
    welcome: { type: "welcome", features: ["ota", "ota_inapp"], safeStart: WAITING },
    getOtaStatus: async () => ({ ...answer, state: "STATE_IDLE", error: "" }),
    updateLink: async () => ({ bluetooth: false, wifi: null }),
    otaBegin: async () => answer,
    otaChunk: async () => (chunks++, answer),
    otaFinish: async () => answer,
    waitForWelcome: () => new Promise(() => undefined),
  } as unknown as OtaDevice;
  await assert.rejects(updateFirmware(dev, pkg), (e: unknown) => {
    assert.ok(e instanceof OtaError);
    assert.equal(e.code, "downgrade");
    assert.match(e.message, /older than the one it has\. Its firmware is unchanged\. Choose another version/);
    assert.doesNotMatch(e.message, /downgrade/);
    return true;
  });
  assert.equal(chunks, 0);
});

test("a waiting lamp keeps only the features its update needs", () => {
  const features = ["ota", "ota_inapp", "ota_pipeline", "ota_deflate", "tls_rx16k", "tls_info", "mesh", "storage", "kiosk", "power"];
  assert.deepEqual(usableWelcome({ features, safeStart: WAITING }).features, ["ota", "ota_inapp", "ota_pipeline", "ota_deflate", "tls_rx16k"]);
  const normal = { features };
  assert.equal(usableWelcome(normal), normal);
});

class FakeSocket implements SocketLike {
  readyState = 0;
  sent = 0;
  onopen: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  welcome(safeStart?: typeof WAITING): void {
    this.readyState = 1;
    this.onopen?.();
    const codeParams = { ledCount: 64, bits: 6, encoding: "hue", symbols: 2, bitPeriodMs: 100, syncPattern: "on_off", cycleFrames: 8 };
    this.receive({ type: "welcome", sessionId: "s", codeParams, solverBenchMs: null, features: ["ota", "ota_inapp", "mesh"], ...(safeStart ? { safeStart } : {}) });
  }
  receive(msg: unknown): void {
    this.onmessage?.({ data: encodeServer(msg as ServerMessage) });
  }
  send(): void {
    this.sent++;
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

test("the lamp restarted behind an open connection: its first refusal makes the app ask afresh, once", async () => {
  const sockets: FakeSocket[] = [];
  const due: (() => void)[] = [];
  const stray: string[] = [];
  const client = new LedMapperClient("wss://lamp.test/ws", {
    socketFactory: () => (sockets.push(new FakeSocket()), sockets[sockets.length - 1]!),
    schedule: (fn: () => void, ms: number) => void (ms < 5000 && due.push(fn)),
  });
  client.events = { onServerError: (code) => void stray.push(code) };
  const up = client.connect();
  sockets[0]!.welcome();
  await up;
  const refused = assert.rejects(client.getMesh(), /couldn't start normally/);
  const refusal = { type: "error", code: "bare_start", message: "this lamp couldn't start normally and only takes an update now" };
  sockets[0]!.receive(refusal);
  await refused;
  assert.equal(sockets[0]!.readyState, 3, "the old connection is dropped");
  for (const fn of due.splice(0)) fn();
  assert.equal(sockets.length, 2);
  sockets[1]!.welcome(WAITING);
  assert.equal(waitsForUpdate(client.welcome), true);
  assert.deepEqual(client.welcome!.features, ["ota", "ota_inapp"]);
  const alive = client.checkAlive();
  sockets[1]!.receive(refusal);
  assert.equal(await alive, true, "a refused ping still proves the link");
  assert.deepEqual(stray, [], "and is no error to show");
  assert.equal(sockets[1]!.readyState, 1, "it knows now: no second reconnect");
  client.close();
});
