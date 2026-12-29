/**
 * Erasing one bridge (POST /bridge/erase, `splanc-agent relay-erase`): everything
 * stored for it goes, whatever it is called; other bridges stay; only the
 * operator's token works; nothing is deleted without the explicit confirmation.
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import type { RelayFrame } from "../relay/src/protocol";
import { RelayLink } from "../src/bridge/relayLink";
import { parseArgs } from "../src/cliArgs";
import { runRelayErase } from "../src/relayErase";
import { RelayHost } from "../src/relayHost";
import { connectorFlow, mcpPost, tempIdentity, until } from "./relayHelpers";

const ADMIN = "bridge-admin-secret";
const dataFile = join(mkdtempSync(join(tmpdir(), "relay-erase-")), "relay.json");
const host = new RelayHost({ bridgeAdminToken: ADMIN, dataFile });
let relay = "";
before(async () => {
  relay = await host.listen();
});
after(async () => {
  await host.close();
});

const erase = (body: unknown, token: string | null = ADMIN, at = relay) =>
  fetch(`${at}/bridge/erase`, { method: "POST", headers: token === null ? {} : { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });

async function pairedBridge(save: string) {
  const { identity } = tempIdentity();
  const frames: RelayFrame[] = [];
  const link = new RelayLink({ relay, identity, backoff: { baseMs: 20, maxMs: 200 } });
  link.onFrame = (f) => void frames.push(f);
  link.start();
  const hello = () => frames.filter((f) => f.t === "hello").at(-1) as (RelayFrame & { bridge_id: string }) | undefined;
  const id = (await until(hello, "hello")).bridge_id;
  const newCode = async (): Promise<string> => {
    const n = frames.length;
    link.send({ t: "new_code" });
    const f = await until(() => frames.slice(n).find((x) => x.t === "state" && x.pairing), "a pairing code");
    return (f as { pairing: { code: string } }).pairing.code;
  };
  const { tokens } = await connectorFlow(relay, await newCode());
  const token = tokens["access_token"]!;
  const r = await mcpPost(relay, token, {
    jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "save_effect", arguments: { name: save, description: "A test effect.", source: "void shade() {}" } },
  });
  assert.equal(r.status, 200);
  assert.ok(!(await r.text()).includes('"isError":true'));
  return { link, id, token, newCode, hello };
}

/** Whether a token still works: a library search, which the relay answers itself. */
const access = async (token: string): Promise<number> =>
  (await mcpPost(relay, token, { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "search_effects", arguments: {} } })).status;

/** What is stored, as the relay writes it to disk, a moment after each change:
 * empty until the first write. */
const onDisk = () => (existsSync(dataFile) ? readFileSync(dataFile, "utf8") : "");

test("erase deletes everything for one bridge and nothing of another", async () => {
  const a = await pairedBridge("Ember A");
  const b = await pairedBridge("Ember B");
  const code = await a.newCode();
  await until(() => onDisk().includes("Ember A") && onDisk().includes(code), "the data on disk");

  // Counting deletes nothing.
  const dry = (await (await erase({ bridge_id: a.id })).json()) as { erased: boolean; connected: boolean; stored: Record<string, number> };
  assert.equal(dry.erased, false);
  assert.equal(dry.connected, true);
  assert.ok(dry.stored["effects"]! >= 1 && dry.stored["paired_clients"] === 1);
  assert.equal(await access(a.token), 200);

  a.link.stop(); // its owner switched it off
  const r = await erase({ bridge_id: a.id, pairing_code: code, confirm: true });
  assert.equal(r.status, 200);
  assert.equal(((await r.json()) as { erased: boolean }).erased, true);

  await until(() => !onDisk().includes("Ember A"), "the effect to leave the disk");
  assert.ok(!onDisk().includes(code), "the pairing code is gone from the directory too");
  assert.equal(await access(a.token), 401);
  assert.equal((await erase({ bridge_id: a.id, confirm: true })).status, 404, "nothing is left");

  assert.ok(onDisk().includes("Ember B"));
  assert.equal(await access(b.token), 200);
  b.link.stop();
});

test("a bridge that is still on comes back as a new one, without the old data", async () => {
  const a = await pairedBridge("Ember C");
  assert.equal((await erase({ bridge_id: a.id, confirm: true })).status, 200);
  await until(() => a.hello()!.bridge_id !== a.id, "the bridge to register again");
  const left = (await (await erase({ bridge_id: a.hello()!.bridge_id })).json()) as { stored: Record<string, number> };
  assert.equal(left.stored["paired_clients"], 0);
  assert.equal(left.stored["effects"], 0);
  a.link.stop();
});

test("only the operator, only a real code, only a real id", async () => {
  const a = await pairedBridge("Ember D");
  for (const t of [null, "", "wrong", a.token]) assert.equal((await erase({ bridge_id: a.id, confirm: true }, t)).status, 401);
  // A refusal is the same for a bridge that doesn't exist.
  assert.equal((await erase({ bridge_id: "a".repeat(20), confirm: true }, "wrong")).status, 401);
  await a.newCode();
  assert.equal((await erase({ bridge_id: a.id, pairing_code: "AAAA-AAAA", confirm: true })).status, 403);
  assert.equal((await erase({ bridge_id: a.id, pairing_code: "", confirm: true })).status, 400);
  assert.equal((await erase({ bridge_id: "../x", confirm: true })).status, 400);
  assert.equal((await erase(null)).status, 400);
  assert.equal(await access(a.token), 200, "still there");
  a.link.stop();
  const off = new RelayHost();
  assert.equal((await erase({ bridge_id: a.id, confirm: true }, "", await off.listen())).status, 503, "off without a token");
  await off.close();
});

test("the command counts first and deletes with --yes", async () => {
  const a = await pairedBridge("Ember E");
  a.link.stop();
  const run = async (...args: string[]) => {
    const lines: string[] = [];
    const exit = await runRelayErase(parseArgs(["relay-erase", a.id, "--relay", relay, ...args]), (l) => void lines.push(l), ADMIN);
    return { exit, text: lines.join("\n") };
  };
  const dry = await run();
  assert.equal(dry.exit, 0);
  assert.match(dry.text, /nothing deleted yet/);
  const done = await run("--yes");
  assert.equal(done.exit, 0);
  assert.match(done.text, /^deleted: \d+ records/);
  const again = await run("--yes");
  assert.equal(again.exit, 1);
  assert.match(again.text, /nothing is stored/);
  await assert.rejects(runRelayErase(parseArgs(["relay-erase", a.id]), () => undefined, ADMIN), /--relay/);
});
