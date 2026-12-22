/**
 * The board-power tools (splanc.mini's LED supply rail, port switches and PD input):
 * get_board_power shaping, set_board_power sending only the given fields, the
 * 12 V confirmation the tool demands before anything is sent, and 12 V from any supply.
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createServer } from "../src/server";
import { BOARD_POWER_IN_PROTO, DeviceSession } from "../src/session";
import { nodeSocketFactory } from "../src/socket";
import { FakePlayer, TEST_CERT_SHA256 } from "./fakePlayer";

const skip = BOARD_POWER_IN_PROTO ? false : "this bundle's protocol has no board-power arms yet";

let player: FakePlayer;

async function connect(): Promise<DeviceSession> {
  const s = new DeviceSession({
    url: `wss://${player.host}/ws`,
    socketFactory: nodeSocketFactory({ pinSha256: TEST_CERT_SHA256 }),
    features: [],
  });
  await s.connect();
  return s;
}

async function mcp(session: DeviceSession): Promise<Client> {
  const server = createServer(session);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const body = (r: unknown): Record<string, any> =>
  JSON.parse(((r as { content: { text: string }[] }).content)[0]!.text);

beforeEach(async () => {
  player = new FakePlayer();
  await player.start();
});

afterEach(async () => {
  await player.stop();
});

const sets = (): Record<string, unknown>[] => player.received.filter((m) => m.type === "set_board_power");

test("get_board_power: rail, ports, input, budget", { skip }, async () => {
  const s = await connect();
  const r = await s.getBoardPower();
  assert.equal(r["supported"], true);
  assert.equal(r["led_supply_v"], 5);
  assert.deepEqual(r["rail"], { state: "ready", fault: "", mv: 5050, ma: 0 });
  const ports = r["ports"] as Record<string, unknown>[];
  assert.equal(ports.length, 2);
  assert.equal(ports[0]!["ma"], 120);
  assert.equal(ports[1]!["ma"], 0, "unset proto3 fields read as 0");
  assert.deepEqual(r["input"], { pd: false, assumed_mv: 5000, assumed_ma: 900 });
  assert.equal("refused" in r, false);
  s.close();
});

test("set_board_power: 12 V needs confirm_strips_12v; nothing is sent without it", { skip }, async () => {
  const session = await connect();
  const client = await mcp(session);
  const desc = (await client.listTools()).tools.find((t) => t.name === "set_board_power")!.description ?? "";
  for (const want of [/DESTROYS 5 V strips/, /confirm_strips_12v/, /ramps the rail to 12 V/, /any supply/]) {
    assert.match(desc, want);
  }
  const r = await client.callTool({ name: "set_board_power", arguments: { led_supply_v: 12 } });
  assert.equal(r.isError, true);
  assert.equal(sets().length, 0);
  await client.close();
  session.close();
});

test("set_board_power: 12 V on a plain USB input is sent and driven", { skip }, async () => {
  const session = await connect();
  const client = await mcp(session);
  const r = body(
    await client.callTool({ name: "set_board_power", arguments: { led_supply_v: 12, confirm_strips_12v: true } }),
  );
  assert.equal(r["refused"], undefined, JSON.stringify(r));
  assert.equal(r["led_supply_v"], 12);
  assert.equal(r["led_supply_driven_v"], 12);
  assert.deepEqual(r["input"], { pd: false, assumed_mv: 5000, assumed_ma: 900 });
  assert.equal(sets()[0]!["ledSupplyMv"], 12000);
  await client.close();
  session.close();
});

test("set_board_power: ports map to the mask; only given fields are sent", { skip }, async () => {
  const s = await connect();
  const client = await mcp(s);
  const r = body(await client.callTool({ name: "set_board_power", arguments: { ports: [1] } }));
  assert.deepEqual(
    (r["ports"] as Record<string, unknown>[]).map((p) => p["enabled_by_user"]),
    [false, true],
  );
  const sent = sets()[0]!;
  assert.equal(sent["portEnableMask"], 2);
  for (const k of ["ledSupplyMv", "qwiicPower"]) assert.equal(sent[k], undefined, k);
  // Plain proto3 bools: never sent true unless asked (they decode as false).
  assert.notEqual(sent["clearFaults"], true, "clearFaults");
  await client.close();
  s.close();
});
