/**
 * A mesh member's records (src/net/meshMember.ts; firmware/player_app/member_record.rs):
 * the decoder against the firmware encoder's golden bytes, and the paged read through a
 * gateway.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { decodeMember, fnv1a, getMeshMember, MEMBER_RECORD_SIZE, ORIGIN_CONTROL } from "../src/net/meshMember";

/** member_record.rs `the_web_decoder_golden`: the same six records, byte for byte. */
const GOLDEN = [
  "00092c01efbeadde526f636b00000000000000000000000000000000000000000000000000000000",
  "01000000312e32302e302d6465760000000000000000000000000000000000000000000000000000",
  "0201018004030201666f6c6c6f770000000000000000000000000000000000000000000000000000",
  "030104012b1ac1000c0000000200ffff08696d752f71756174000000000000000000000000000000",
  "03020130ffff0000f40100000000ffff0a73686f772f6c6576656c00000000000000000000000000",
  "04021400070000000100000005726f636b2f00000000000000000000000000000000000000000000",
];

const golden = (): Uint8Array => new Uint8Array(Buffer.from(GOLDEN.join(""), "hex"));

test("the firmware's member records decode to what they say", () => {
  const i = decodeMember(golden(), 0x2131);
  assert.equal(i.node, 0x2131);
  assert.equal(i.name, "Rock");
  assert.equal(i.version, "1.20.0-dev");
  assert.equal(i.firmware, 0xdeadbeef);
  assert.equal(i.leds, 300);
  assert.deepEqual(i.caps, ["imu", "topics"]);
  assert.deepEqual(i.programs, [{ slot: "deck_b", renders: true, mix: 128 / 255, hash: 0x01020304, id: "follow" }]);
  assert.deepEqual(i.topics[0], {
    role: "heard",
    width: 4,
    meshScope: true,
    origin: 0x1a2b,
    rateHz: 19.3,
    ageMs: 12,
    lost: 2,
    latencyP50Ms: null,
    decks: [],
    name: "imu/quat",
  });
  const sub = i.topics[1]!;
  assert.equal(sub.role, "subscribed");
  assert.deepEqual(sub.decks, ["A", "B"]);
  assert.equal(sub.origin, ORIGIN_CONTROL);
  assert.equal(sub.ageMs, 500);
  assert.equal(sub.meshScope, false, "a subscription has no scope");
  assert.deepEqual(i.publisher, { meshScope: false, synthetic: true, hz: 20, sent: 7, refused: 1, prefix: "rock/" });
});

test("a later record kind is skipped; a torn record is refused", () => {
  const extra = new Uint8Array(MEMBER_RECORD_SIZE);
  extra[0] = 9;
  const both = new Uint8Array([...golden(), ...extra]);
  assert.equal(decodeMember(both).name, "Rock");
  assert.throws(() => decodeMember(golden().subarray(0, 50)), /member records of 50 B/);
});

test("the schedule's rules: id to fingerprint over several rows; null when the lamp does not tell", () => {
  assert.equal(decodeMember(golden()).rules, null);
  // member_record.rs `rules`: two rules of nine, then an empty schedule.
  const row = (hex: string): Uint8Array => new Uint8Array(Buffer.from(hex.padEnd(2 * MEMBER_RECORD_SIZE, "0"), "hex"));
  assert.deepEqual([...decodeMember(row("050209000304030201ff07000000")).rules!], [[3, 0x01020304], [255, 7]]);
  const two = decodeMember(new Uint8Array([...row("0501020001aa000000"), ...row("0501020002bb000000")])).rules!;
  assert.deepEqual([...two], [[1, 0xaa], [2, 0xbb]]);
  assert.equal(decodeMember(row("05")).rules!.size, 0);
});

test("FNV-1a is the firmware's (a driver's hash, a build's word)", () => {
  assert.equal(fnv1a(new TextEncoder().encode("abc")), 0x1a47e90b);
  assert.equal(fnv1a(new Uint8Array()), 0x811c9dc5);
});

test("a member's records are read page by page through the gateway", async () => {
  const data = golden();
  const asked: number[] = [];
  const client = {
    async getDeviceLog(m: Record<string, unknown>) {
      const from = Number(m["offset"] ?? 0);
      asked.push(from);
      assert.equal(m["part"], "DEVICE_LOG_MEMBER");
      const n = Math.min(3, 6 - from);
      return {
        type: "device_log",
        part: "DEVICE_LOG_MEMBER",
        node: m["node"],
        source: 0,
        start: "0",
        end: "6",
        offset: String(from),
        next: String(from + n),
        data: Buffer.from(data.subarray(from * 40, (from + n) * 40)).toString("base64"),
        layout: 1,
        recordSize: 40,
      };
    },
  };
  const i = await getMeshMember(client as never, 0x2131, { sleep: async () => undefined, now: () => 0 });
  assert.deepEqual(asked, [0, 3]);
  assert.equal(i.name, "Rock");
  assert.equal(i.topics.length, 2);
});
