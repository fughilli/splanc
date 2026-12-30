/**
 * Improv BLE codec vectors — shared with the firmware's C++ leg
 * (firmware/player_app/improv_codec_test.cc pins the SAME bytes), so the
 * app and the device cannot drift apart on the wire.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ImprovError,
  bridgeHostFromRedirect,
  buildWifiSettings,
  improvErrorFromState,
  parseRpcResult,
  wsUrlFromRedirect,
} from "../src/net/improv";

test("wifi settings packet: layout + checksum", () => {
  const pkt = buildWifiSettings("net", "pw");
  // cmd=1, len=2+3+2=7, ssid(3) "net", pass(2) "pw", checksum
  assert.deepEqual(
    Array.from(pkt),
    [
      0x01,
      0x07,
      0x03,
      0x6e,
      0x65,
      0x74, // "net"
      0x02,
      0x70,
      0x77, // "pw"
      (0x01 + 0x07 + 0x03 + 0x6e + 0x65 + 0x74 + 0x02 + 0x70 + 0x77) & 0xff,
    ],
  );
});

test("wifi settings: open network (empty password) is allowed", () => {
  const pkt = buildWifiSettings("open", "");
  assert.equal(pkt[1], 2 + 4 + 0);
  assert.equal(pkt[2 + 1 + 4], 0); // pass_len = 0
});

test("rpc result parses the redirect URL strings", () => {
  const url = "http://192.168.1.50/";
  const enc = new TextEncoder().encode(url);
  const body = [0x01, enc.length + 1, enc.length, ...enc];
  const sum = body.reduce((a, b) => (a + b) & 0xff, 0);
  const strings = parseRpcResult(new Uint8Array([...body, sum]));
  assert.deepEqual(strings, [url]);
});

test("rpc result rejects bad checksum / wrong command / truncation", () => {
  const url = new TextEncoder().encode("http://x/");
  const body = [0x01, url.length + 1, url.length, ...url];
  const sum = body.reduce((a, b) => (a + b) & 0xff, 0);
  assert.equal(parseRpcResult(new Uint8Array([...body, (sum + 1) & 0xff])), null);
  assert.equal(parseRpcResult(new Uint8Array([0x02, ...body.slice(1), sum])), null);
  assert.equal(parseRpcResult(new Uint8Array(body)), null); // no checksum byte
});

test("player WS endpoint from the redirect URL (wss on 443)", () => {
  // The device reports http://<ip>/ over BLE but speaks wss on 443 → target it.
  assert.equal(wsUrlFromRedirect("http://192.168.1.50/"), "wss://192.168.1.50/ws");
  assert.equal(wsUrlFromRedirect("https://player.local/"), "wss://player.local/ws");
  assert.equal(wsUrlFromRedirect("not a url"), null);
  assert.equal(wsUrlFromRedirect("ftp://x/"), null);
});

test("a Splanc bridge's redirect is recognised and is not a player endpoint", () => {
  // pi/bridge/image/splanc_image/improv.py answers http://<wifi ip>/#splanc-bridge.
  assert.equal(bridgeHostFromRedirect("http://192.168.4.23/#splanc-bridge"), "192.168.4.23");
  assert.equal(wsUrlFromRedirect("http://192.168.4.23/#splanc-bridge"), null);
  assert.equal(bridgeHostFromRedirect("http://192.168.1.50/"), null);
  assert.equal(bridgeHostFromRedirect("http://192.168.1.50/#other"), null);
  assert.equal(bridgeHostFromRedirect("not a url"), null);
});

test("retryGatt returns after transient failures without sleeping for real", async () => {
  const { retryGatt } = await import("../src/net/improv");
  let calls = 0;
  const retries: number[] = [];
  const result = await retryGatt(
    async () => {
      calls++;
      if (calls < 3) throw new Error("GATT operation failed for unknown reason");
      return "ok";
    },
    { onRetry: (n) => retries.push(n), sleepFn: async () => undefined },
  );
  assert.equal(result, "ok");
  assert.equal(calls, 3, "succeeded on the 3rd try");
  assert.deepEqual(retries, [1, 2], "retried after attempts 1 and 2");
});

test("retryGatt rethrows the last error after exhausting attempts", async () => {
  const { retryGatt } = await import("../src/net/improv");
  let calls = 0;
  await assert.rejects(
    () =>
      retryGatt(
        async () => {
          calls++;
          throw new Error(`fail ${calls}`);
        },
        { attempts: 3, sleepFn: async () => undefined },
      ),
    /fail 3/,
  );
  assert.equal(calls, 3);
});

test("error state: byte 0 is the Improv code, byte 1 Splanc's join-failure reason", () => {
  // [0x03, 0x02]: the AP rejected the password (firmware psk_reject.h).
  const pw = improvErrorFromState(new Uint8Array([0x03, 0x02]), "HomeNet");
  assert.ok(pw instanceof ImprovError);
  assert.equal(pw.kind, "wrong-password");
  assert.equal(pw.code, 0x03);
  assert.match(pw.message, /Wrong Wi-Fi password: "HomeNet"/);
  // [0x03, 0x03]: rejected, and the device is back on its previous network (D-74): the
  // message must not claim it joined the new one.
  const fb = improvErrorFromState(new Uint8Array([0x03, 0x03]), "Cafe");
  assert.equal(fb.kind, "wrong-password");
  assert.match(fb.message, /going back to its previous network/);
  assert.doesNotMatch(fb.message, /joined|connected to "Cafe"/);
  // [0x03, 0x04], [0x03, 0x05]: a kind of network the device can't join.
  for (const [reason, says] of [[0x04, /user name/], [0x05, /WPA2 or WPA3/]] as const) {
    const e = improvErrorFromState(new Uint8Array([0x03, reason]), "Office");
    assert.equal(e.kind, "unsupported-network");
    assert.match(e.message, says);
  }

  // [0x03, 0x01]: the SSID isn't on the air (firmware wifi_scan.h).
  assert.equal(improvErrorFromState(new Uint8Array([0x03, 0x01]), "x").kind, "not-found");
  // Older firmware: a 1-byte UNABLE_TO_CONNECT keeps the generic message.
  const old = improvErrorFromState(new Uint8Array([0x03]), "x");
  assert.equal(old.kind, "unable-to-connect");
  assert.equal(old.message, "unable to connect to the network (check SSID/password)");
  // An unknown reason byte is no worse than no reason.
  assert.equal(improvErrorFromState(new Uint8Array([0x03, 0x7f]), "x").kind, "unable-to-connect");
  // Other codes: the spec's name, or the number.
  assert.equal(improvErrorFromState(new Uint8Array([0x01]), "x").message, "invalid RPC packet");
  assert.equal(improvErrorFromState(new Uint8Array([0x80, 0x02]), "x").message, "device error 128");
  assert.equal(improvErrorFromState(new Uint8Array([0x80]), "x").kind, "device");
});
