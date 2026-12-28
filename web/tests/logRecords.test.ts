import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { before, test } from "node:test";
import { buildKey, clearLogStringCaches, decodeLogRecords, deflogReady, LogDecodeError, MissingString, renderRecord } from "../src/net/logRecords";
import { BUILD_HEX, RECORDS, STRINGS } from "./logRecords.fixture";

const hex = (s: string): Uint8Array => Uint8Array.from(s.match(/../g) ?? [], (b) => parseInt(b, 16));
const BUILD = hex(BUILD_HEX);
const b64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");

// -- a tiny encoder, laid out as deflog.h encodes ---------------------------------------
const uv = (v: number | bigint): number[] => {
  let x = BigInt(v);
  const o: number[] = [];
  do {
    const b = Number(x & 0x7fn);
    x >>= 7n;
    o.push(x ? b | 0x80 : b);
  } while (x);
  return o;
};
const zz = (v: number): number[] => uv(v < 0 ? BigInt(-v) * 2n - 1n : BigInt(v) * 2n);
const f64 = (v: number): number[] => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, v, true);
  return [...b];
};
const rec = (fmtOff: number, args: number[]): Uint8Array => {
  const body = [0, ...uv(42), ...uv(fmtOff), ...args];
  return Uint8Array.from([body.length + 1, ...body]);
};
const inline = (s: string): number[] => [...uv(s.length * 2), ...Buffer.from(s)];
const one = (fmt: string, args: number[], extra: Record<number, string> = {}): string =>
  renderRecord(rec(1, args), 0, (o) => (o === 1 ? fmt : extra[o])).text;

before(() => deflogReady());

test("renders the shared conformance vectors as the C library prints them", () => {
  // Bazel: //web:deflog_vectors beside the compiled tests; a checkout: the source file.
  const hit = [
    resolve(__dirname, "../../tests/testdata/deflog_vectors.txt"),
    resolve("web/tests/testdata/deflog_vectors.txt"),
    resolve(__dirname, "../../../shared/deflog/testdata/vectors.txt"),
    resolve(__dirname, "../../shared/deflog/testdata/vectors.txt"),
  ].find((p) => existsSync(p));
  assert.ok(hit, "vectors.txt in the test's data");
  let strings = new Map<number, string>();
  const dec = new TextDecoder();
  let n = 0;
  for (const line of readFileSync(hit, "utf8").split("\n")) {
    const f = line.split(" ");
    if (f[0] === "group") strings = new Map();
    else if (f[0] === "str") strings.set(Number(f[1]), dec.decode(hex(f[2] ?? "")));
    else if (f[0] === "rec") {
      const want = dec.decode(hex(f[2] ?? ""));
      assert.equal(renderRecord(hex(f[1]!), 0, (o) => strings.get(o)).text, want, f[1]);
      n++;
    }
  }
  assert.ok(n > 3000, `${n} vectors`);
});

test("renders what the device and tools/logstrings.py render (board 3's records)", () => {
  for (const [r, want] of RECORDS) {
    assert.equal(renderRecord(hex(r), 0, (o) => STRINGS[o]).text, want, r);
  }
});

test("printf conversions", () => {
  assert.equal(one("%d|%5d|%-4d|%04d|%+d", [...zz(-7), ...zz(42), ...zz(3), ...zz(-5), ...zz(9)]), "-7|   42|3   |-005|+9");
  assert.equal(one("%u %x %X %#x %o %08lx", [...uv(4000000000), ...uv(255), ...uv(255), ...uv(255), ...uv(8), ...uv(0xbeef)]), "4000000000 ff FF 0xff 10 0000beef");
  assert.equal(one("%c%c %%", [...uv(79), ...uv(75)]), "OK %");
  assert.equal(one("[%s] [%-6s] [%.2s]", [...inline("hi"), ...inline("ab"), ...inline("xyz")]), "[hi] [ab    ] [xy]");
  assert.equal(one("%s!", [...uv(7 * 2 + 1)], { 7: "rodata" }), "rodata!");
  assert.equal(one("%*d|%.*f", [...zz(5), ...zz(12), ...zz(2), ...f64(3.14159)]), "   12|3.14");
  assert.equal(one("%.1f %.3f %f %.0f", [...f64(-45.21), ...f64(0.0123), ...f64(28.8), ...f64(2.5)]), "-45.2 0.012 28.800000 2");
  assert.equal(one("%e %.2E", [...f64(12345.678), ...f64(0.000123)]), "1.234568e+04 1.23E-04");
  assert.equal(one("%g %g %g %.3g", [...f64(100000), ...f64(1e6), ...f64(0.0001), ...f64(3.14159)]), "100000 1e+06 0.0001 3.14");
  assert.equal(one("%f %f", [...f64(Infinity), ...f64(NaN)]), "inf nan");
});

test("a string the lookup lacks", () => {
  assert.throws(() => one("%s", [...uv(9 * 2 + 1)]), (e) => e instanceof MissingString && e.offset === 9);
});

test("decodes a page, asking the lamp for the strings once per build", async () => {
  clearLogStringCaches();
  const data = Buffer.concat(RECORDS.map(([r]) => Buffer.from(hex(r))));
  const asked: number[][] = [];
  const client = {
    getLogStrings: async (offsets: number[]) => {
      asked.push(offsets);
      assert.ok(offsets.length <= 32);
      return { build: b64(BUILD), strings: offsets.map((o) => ({ offset: o, text: STRINGS[o]! })) };
    },
  };
  const text = await decodeLogRecords(new Uint8Array(data), BUILD, client);
  assert.equal(text, RECORDS.map(([, t]) => t).join(""));
  assert.equal(new Set(asked.flat()).size, Object.keys(STRINGS).length);
  const n = asked.length;
  assert.equal(await decodeLogRecords(new Uint8Array(data), BUILD, client), text);
  assert.equal(asked.length, n, "cached: not asked again");
});

test("refuses strings of another image", async () => {
  clearLogStringCaches();
  const other = BUILD.slice();
  other[8]! ^= 1;
  const client = { getLogStrings: async () => ({ build: b64(other), strings: [] }) };
  await assert.rejects(decodeLogRecords(hex(RECORDS[0]![0]), BUILD, client), LogDecodeError);
});

test("build key", () => {
  assert.match(buildKey(BUILD), /^[0-9a-f]{8}:\d+:[0-9a-f]{8}$/);
  assert.equal(buildKey(new Uint8Array(3)), "");
});
