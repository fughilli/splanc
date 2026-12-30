/**
 * get_mesh{telemetry} (#1424 M3): each fixture's health, read through the gateway on the
 * device-log path, in the tool's answer; a member that can't report it says so.
 */

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { Hub } from "../src/hub";
import { localLibrary } from "../src/libraryLocal";
import { createServer } from "../src/server";
import { FakeMesh } from "./fakeMesh";
import { FakePlayer } from "./fakePlayer";

const WASM_ROOT = resolve(process.env["AGENT_WASM_ROOT"] ?? "wasm");

let players: FakePlayer[] = [];
let hub: Hub | null = null;
let client: Client | null = null;

afterEach(async () => {
  await client?.close();
  hub?.close();
  for (const p of players) await p.stop();
  players = [];
});

/** A layout-1 record: synced, 2 peers agreeing, a 12 µs offset, 80 fps, one stall. */
function record(): Uint8Array {
  const r = new Uint8Array(116);
  const v = new DataView(r.buffer);
  r[0] = 0x01 | 0x02 | 0x04;
  r[1] = 2;
  v.setUint16(2, 3, true);
  v.setUint32(4, 600, true);
  v.setInt32(12, 12, true);
  v.setUint32(16, 55, true);
  r[24] = 2;
  r[25] = 2;
  r[60] = 3; // a mesh share
  v.setUint32(64, 4000, true);
  r[92] = 80;
  r[93] = 79;
  v.setUint16(96, 1, true);
  r[104] = 1;
  return r;
}

test("get_mesh with telemetry reads each fixture's health through the gateway [rr:PR-49]", async () => {
  for (const [i, n] of ["A", "B", "C"].entries()) {
    const p = new FakePlayer({ name: `Lamp ${n}`, mac: `CC:FD:49:00:2${i}:${(0x30 + i).toString(16)}` });
    p.features = ["effects", "mesh", "device_log"];
    p.welcomeFeatures = true;
    await p.start();
    p.serveManifest();
    players.push(p);
  }
  const mesh = new FakeMesh(players);
  const [, b, c] = players;
  mesh.telemetry.set(mesh.node(b!), record());
  hub = new Hub({
    root: WASM_ROOT,
    hosts: [players[0]!.host],
    mdns: false,
    config: { players: {}, groups: {}, poses: {} },
    persist: () => undefined,
    registryDeps: { sweepHosts: () => [] },
  });
  const server = createServer(hub, { library: localLibrary(null) });
  const [x, y] = InMemoryTransport.createLinkedPair();
  await server.connect(x);
  client = new Client({ name: "mesh-telemetry-test", version: "0" });
  await client.connect(y);
  const r = (await client.callTool({ name: "get_mesh", arguments: { telemetry: true } })) as { isError?: boolean; content: { type: string; text: string }[] };
  assert.ok(!r.isError, r.content[0]?.text);
  const json = JSON.parse(r.content.find((t) => t.type === "text")!.text) as { members: { node: number; telemetry?: any }[] };
  const tb = json.members.find((m) => m.node === mesh.node(b!))!.telemetry;
  assert.equal(tb.time.sync, "synced");
  assert.equal(tb.time.offsetUs, 12);
  assert.equal(tb.effect.loadSource, "mesh_share");
  assert.equal(tb.render.achievedFps, 79);
  assert.equal(tb.render.stalls, 1);
  assert.equal(tb.reset, "power_on");
  const tc = json.members.find((m) => m.node === mesh.node(c!))!.telemetry;
  assert.ok(typeof tc.error === "string" && tc.error.length > 0, JSON.stringify(tc));
});
