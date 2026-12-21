/**
 * The device log's wire frames (docs/design/device-log.md): the firmware parses
 * get_device_log and writes device_log by hand in C++ (firmware/player_app/devlog_wire.h).
 * These golden frames are the ones //firmware/player_app:devlog_wire_test checks the C++
 * against, so protobuf-es (the app's codec, via net/proto.ts) and the firmware agree byte
 * for byte.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { create, toBinary } from "@bufbuild/protobuf";
import { ClientMessageSchema, ServerMessageSchema } from "../src/gen/ledmapper_pb";
import { b64ToBytes, decodeServer, encodeClient } from "../src/net/proto";
import type { DeviceLogMessage, GetDeviceLogMessage } from "../src/net/proto";
import type { ClientMessage } from "@ledmapper/protocol";

const REQ_HEX = "8a0a0a080110ac021880042001";
const TEXT_HEX = "ea041b1001206428e42030e41838eb184207626f6f740a6f6b5807608010";
const CLOSES_HEX = "ea04220801280930053806420c0d0100000a000000e80300004801500c58026a0402000100";
const ERROR_HEX = "ea041108021801720b756e737570706f72746564";

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h: string): Uint8Array => new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)));

test("get_device_log encodes as the firmware's golden request", () => {
  const req: GetDeviceLogMessage = {
    type: "get_device_log",
    part: "DEVICE_LOG_CLOSES",
    offset: 300,
    maxBytes: 512,
    source: 1,
  };
  assert.equal(hex(encodeClient(req as unknown as ClientMessage)), REQ_HEX);
  const pb = create(ClientMessageSchema, {
    msg: { case: "getDeviceLog", value: { part: 1, offset: 300n, maxBytes: 512, source: 1 } },
  });
  assert.equal(hex(toBinary(ClientMessageSchema, pb)), REQ_HEX);
});

test("a TEXT page the firmware encodes decodes to the flat device_log", () => {
  const m = decodeServer(unhex(TEXT_HEX)) as unknown as DeviceLogMessage;
  assert.equal(m.type, "device_log");
  assert.equal(m.part, "DEVICE_LOG_TEXT");
  assert.equal(m.source, 1);
  assert.equal(m.start, "100");
  assert.equal(m.end, "4196");
  assert.equal(m.offset, "3172");
  assert.equal(m.next, "3179");
  assert.equal(new TextDecoder().decode(b64ToBytes(m.data)), "boot\nok");
  assert.equal(m.bootCount, 7);
  assert.equal(m.bootStart, "2048");
  assert.equal(m.error, "");
  // And protobuf-es writes exactly the firmware's bytes for it.
  const pb = create(ServerMessageSchema, {
    msg: {
      case: "deviceLog",
      value: {
        part: 0,
        source: 1,
        start: 100n,
        end: 4196n,
        offset: 3172n,
        next: 3179n,
        data: new TextEncoder().encode("boot\nok"),
        bootCount: 7,
        bootStart: 2048n,
      },
    },
  });
  assert.equal(hex(toBinary(ServerMessageSchema, pb)), TEXT_HEX);
});

test("a CLOSES page: 12-byte records and u16 counters", () => {
  const m = decodeServer(unhex(CLOSES_HEX)) as unknown as DeviceLogMessage;
  assert.equal(m.part, "DEVICE_LOG_CLOSES");
  assert.equal(m.layout, 1);
  assert.equal(m.recordSize, 12);
  assert.equal(m.end, "9");
  assert.equal(m.next, "6");
  const rec = b64ToBytes(m.data);
  assert.equal(rec.length, 12);
  const dv = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
  assert.deepEqual([rec[0], rec[1], rec[2], rec[3]], [13, 1, 0, 0]); // takeover, session 1
  assert.equal(dv.getInt32(4, true), 10);
  assert.equal(dv.getUint32(8, true), 1000);
  const ctr = b64ToBytes(m.counters);
  const cv = new DataView(ctr.buffer, ctr.byteOffset, ctr.byteLength);
  assert.deepEqual([cv.getUint16(0, true), cv.getUint16(2, true)], [2, 1]);
});

test("an error reply", () => {
  const m = decodeServer(unhex(ERROR_HEX)) as unknown as DeviceLogMessage;
  assert.equal(m.part, "DEVICE_LOG_INCIDENTS");
  assert.equal(m.node, 1);
  assert.equal(m.error, "unsupported");
});
