/**
 * An effect with more controls than the lamp's firmware can list (#2368): firmware up to
 * 1.19.5 ends the connection instead of answering. The bridge asks twice at most, whatever
 * its tools and a live app do afterwards, says why it can't change the controls, and the
 * lamp's other changes keep working.
 */

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { BridgeLiveClient, type LiveSocket } from "../../web/src/net/bridgeLive";
import { forgetUniforms } from "../../web/src/net/uniformsGate";
import { LiveMux } from "../src/bridge/live";
import { Hub } from "../src/hub";
import type { DeviceSession } from "../src/session";
import { FakePlayer } from "./fakePlayer";
import { until } from "./relayHelpers";

const HOST_ROOT = mkdtempSync(join(tmpdir(), "splanc-many-controls-"));
writeFileSync(
  join(HOST_ROOT, "bundle.json"),
  JSON.stringify({ schema: "splanc-agent-bundle/1", version: "1.6.0", firmware: { min: "1.6.0", max: "1.6.0" } }),
);

const WHY = /firmware .*can't list this effect's controls/;

let p: FakePlayer;
let hub: Hub;
let closers: (() => unknown)[] = [];

const asked = () => p.received.filter((m) => m.type === "get_effect_uniforms").length;
const visits = () => p.connections.filter((c) => c === "ws").length;
const session = (): Promise<DeviceSession> => hub.session(hub.registry.list()[0]!);

beforeEach(async () => {
  p = new FakePlayer({ name: "Hall", mac: "AA:BB:CC:00:11:22" });
  p.fwVersion = "1.19.5";
  p.features = ["effects", "list_effects", "decks", "crossfade", "keypoints"];
  p.effect = { id: "many", manifest: "[]", current: [] };
  p.deckActive = [true, false];
  p.dropsOnUniforms = true;
  await p.start();
  closers = [() => p.stop()];
  hub = new Hub({ hosts: [p.host], root: HOST_ROOT, mdns: false, config: { players: {}, groups: {}, poses: {} }, persist: () => undefined });
  closers.push(() => hub.close());
  const r = await hub.each("all", (s) => s.device());
  assert.ok(r.every((x) => x.ok), JSON.stringify(r));
});

afterEach(async () => {
  forgetUniforms(`wss://${p.host}/ws`);
  for (const f of closers.reverse()) await f();
});

/** The two drops it takes to learn that the lamp can't answer. */
async function learn(): Promise<void> {
  for (let i = 0; i < 2; i++) await assert.rejects((await session()).listUniforms());
  await until(() => hub.openSession(hub.registry.list()[0]!.id)?.client.isConnected === true, "back after the drops");
}

test("the tools ask twice, then say why; the rest keeps working", async () => {
  await learn();
  const s = await session();
  const seen = visits();
  const l = await s.listUniforms();
  assert.equal(l["effect_id"], "many");
  assert.match(String(l["note"]), WHY);
  assert.match(String((await s.effectResource())["note"]), WHY);
  await assert.rejects(s.setUniforms({ speed: 0.5 }), WHY);
  await assert.rejects(s.rampUniforms({ speed: 0.5 }, 0), WHY);
  await assert.rejects(s.saveKeypoint("look", { speed: 0.5 }), WHY);
  await assert.rejects(s.listTextures(), WHY);
  await s.setBrightness(0.4);
  assert.equal(p.brightness, 0.4);
  assert.equal(asked(), 2);
  assert.equal(visits(), seen);
});

test("another effect: its controls are read again", async () => {
  await learn();
  p.dropsOnUniforms = false;
  p.effect = { id: "few", manifest: "[]", current: [] };
  const l = await (await session()).listUniforms();
  assert.equal(l["effect_id"], "few");
  assert.equal(l["note"], undefined);
  assert.equal(asked(), 3);
});

test("a live app moving a slider: two drops at most, brightness still arrives", async () => {
  // How each move ended, from the bridge itself. Its clock stands still: a move is kept however
  // long the lamp's reconnects take here, and pacing never waits.
  const ends = new Map<number, string>();
  const mux = new LiveMux({
    hub, bridgeId: () => "bridge-test", pollMs: 50, now: () => 0, minGapMs: 0, schedule: () => undefined,
    onMoveEnd: (_player, control, value, how) => {
      if (control.kind === "u") ends.set(value as number, how);
    },
  });
  closers.push(() => mux.close());
  const errors: string[] = [];
  const c = new BridgeLiveClient(
    { relay: "http://relay.test", token: "t", clientId: "client-many-0001", name: "phone" },
    { factory: () => muxSocket(mux), preferLan: false, backoffMs: [20, 50] },
  );
  closers.push(() => c.close());
  c.events.onError = (code, msg) => errors.push(`${code}: ${msg}`);
  await c.connect();
  const id = hub.registry.list()[0]!.id;
  await until(() => c.players.some((x) => x.id === id), "the app sees the lamp");
  // The first move costs both drops and is kept through them.
  for (let i = 0; i < 8; i++) {
    c.control([id], { u: { speed: i / 8 } });
    assert.equal(await until(() => ends.get(i / 8), "the bridge says how the move ended"), "refused");
  }
  assert.equal(asked(), 2);
  await until(() => errors.some((e) => WHY.test(e)), "the app hears why");
  c.control([id], { bri: 0.3 });
  await until(() => p.brightness === 0.3, "brightness arrives");
  const r = await c.query("effect", { deck: 0 }, [id]);
  assert.match(JSON.stringify(r.results), WHY);
  assert.equal(asked(), 2);
});

function muxSocket(mux: LiveMux): LiveSocket {
  const id = "app-1";
  const s = {
    readyState: 0,
    onopen: null, onclose: null, onerror: null, onmessage: null,
    send: (d: string) => {
      if (d !== "ping") setImmediate(() => void mux.message(id, d));
    },
    close: () => {
      s.readyState = 3;
      mux.detach(id);
    },
  } as unknown as { readyState: number } & LiveSocket;
  setImmediate(() => {
    mux.attach({
      id, via: "relay", label: "app", grant: "g1",
      send: (text) => void setImmediate(() => s.onmessage?.({ data: text })),
      close: () => {
        s.readyState = 3;
        s.onclose?.({});
      },
    });
    s.readyState = 1;
    s.onopen?.();
  });
  return s;
}
