/**
 * The kiosk QR (loop/kiosk spec §3.2, D-715): the link builds and parses back, a damaged
 * one is rejected, the pass is scrubbed from the address bar, and the bundled encoder's
 * output decodes back to the exact link with jsQR (as a phone camera would), at ECC Q.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GUEST_PASS_BYTES,
  b64urlDecode,
  b64urlEncode,
  buildKioskLink,
  mac3Of,
  parseKioskLink,
  stripPassFromHash,
  type KioskLink,
} from "../src/net/kioskLink";
import { qrMatrix, qrPixels, qrSvgText, qrFileStem, signHtml } from "../src/ui/qr";

type JsQr = (data: Uint8ClampedArray, w: number, h: number) => { data: string } | null;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const jsQR = require("jsqr") as JsQr | { default: JsQr };
const decode: JsQr = typeof jsQR === "function" ? jsQR : jsQR.default;

const PASS = Uint8Array.from({ length: GUEST_PASS_BYTES }, (_, i) => (i * 37 + 250) & 0xff);
const LINK: KioskLink = { fixture: "Lobby Lamp", mac3: "a1b2c3", pass: PASS, gen: 3, label: "Lobby lights" };

test("base64url round-trips 16 bytes as 22 characters", () => {
  const s = b64urlEncode(PASS);
  assert.equal(s.length, 22);
  assert.match(s, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(b64urlDecode(s), PASS);
  assert.equal(b64urlDecode("not base64!"), null);
});

test("the link carries everything after #, and parses back", () => {
  const url = buildKioskLink(LINK);
  assert.ok(url.startsWith("https://splanc.io/app/#/kiosk?v=1&"));
  assert.ok(!url.slice(0, url.indexOf("#")).includes("?"), "nothing in the server-visible part");
  assert.ok(url.length < 140, `short enough for a small QR (${url.length})`);
  const back = parseKioskLink(url);
  assert.ok(back);
  assert.equal(back.fixture, "Lobby Lamp");
  assert.equal(back.mac3, "a1b2c3");
  assert.equal(back.gen, 3);
  assert.equal(back.label, "Lobby lights");
  assert.deepEqual(back.pass, PASS);
  // Just the hash, or just the query, work too.
  assert.ok(parseKioskLink(url.slice(url.indexOf("#"))));
  // A mesh kiosk: a name prefix and no MAC.
  const mesh = parseKioskLink(buildKioskLink({ ...LINK, fixture: "Garden", mac3: "" }));
  assert.equal(mesh?.mac3, "");
});

test("a damaged link is rejected, not half-read", () => {
  const url = buildKioskLink(LINK);
  const p = b64urlEncode(PASS);
  assert.equal(parseKioskLink(url.replace("v=1", "v=2")), null, "unknown version");
  assert.equal(parseKioskLink(url.replace(p, p.slice(0, 20))), null, "short pass");
  assert.equal(parseKioskLink(url.replace("g=3", "g=x")), null, "bad generation");
  assert.equal(parseKioskLink(url.replace("m=a1b2c3", "m=zz")), null, "bad MAC");
  assert.equal(parseKioskLink(url.replace("f=Lobby%20Lamp", "f=")), null, "no fixture");
  assert.equal(parseKioskLink("https://splanc.io/app/#/share?v=1"), null, "another route");
  assert.throws(() => buildKioskLink({ ...LINK, pass: new Uint8Array(4) }));
});

test("the pass is scrubbed from the address bar after reading", () => {
  const hash = buildKioskLink(LINK, "").slice(1);
  const clean = stripPassFromHash(hash);
  assert.ok(!clean.includes("p="));
  assert.ok(clean.includes("f=Lobby"));
  assert.equal(stripPassFromHash("/kiosk"), "/kiosk");
});

test("mac3Of takes the last three bytes", () => {
  assert.equal(mac3Of("AA:BB:CC:DD:EE:FF"), "ddeeff");
  assert.equal(mac3Of("aabbccddeeff"), "ddeeff");
  assert.equal(mac3Of(""), "");
});

test("the QR decodes back to the exact link (jsQR), at ECC Q or better", () => {
  for (const link of [LINK, { ...LINK, label: "Café ✨ lights", gen: 4_000_000 }, { ...LINK, label: "" }]) {
    const url = buildKioskLink(link);
    const m = qrMatrix(url);
    // The usual link fits a small symbol (about 100 chars: v8 at ECC Q, 49 modules); long labels grow it.
    assert.ok(m.version <= (link === LINK ? 8 : 10), `version ${m.version} for ${url.length} chars`);
    const { width, data } = qrPixels(m, 4);
    const got = decode(data, width, width);
    assert.ok(got, "decodes");
    assert.equal(got.data, url);
  }
});

test("the SVG, file name and print sign", () => {
  const m = qrMatrix(buildKioskLink(LINK));
  const svg = qrSvgText(m, { title: "Scan <me>" });
  assert.ok(svg.startsWith("<svg"));
  assert.ok(svg.includes(`viewBox="0 0 ${m.size + 8} ${m.size + 8}"`));
  assert.ok(svg.includes("Scan &lt;me&gt;"));
  assert.equal(qrFileStem("Lobby lights!"), "splanc-kiosk-lobby-lights");
  assert.equal(qrFileStem(""), "splanc-kiosk");
  const sign = signHtml(m, { label: "Lobby <lights>" });
  assert.ok(sign.includes("Scan to play with the lights"));
  assert.ok(sign.includes("iPhone: you'll be asked to get the free Splanc app"));
  assert.ok(sign.includes("Lobby &lt;lights&gt;"));
});
