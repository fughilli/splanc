/**
 * A few simulated mesh fixtures for the `?demo=meshsim` / `meshadmin` / `meshall` scenarios
 * (release clips and screenshots of the mesh UI without hardware). Each one answers
 * `get_mesh` and `mesh_admin` the way the M7 firmware does, closely enough for the app's
 * real flows (create a mesh, admit a joiner, remove or block a member, share an effect):
 *
 *   provision (with the site secret) → in the mesh, time synced a moment later
 *   provision (no site secret)       → waiting to be admitted (the gateway lists it)
 *   unlock / admit / eject / leave / revoke → what the gateway's admin session does
 *
 * Nothing is verified (grants and rotation orders are accepted as signed); the app's own
 * crypto still runs. Demo mode only: lazy-imported from demo/init.ts.
 */

import { mapStore } from "../store/mapStore";
import { learnDeviceMap } from "../store/previewMap";
import { appState } from "../ui/app/state";
import { deviceStore, type KnownDevice } from "../store/deviceStore";
import { meshStore } from "../store/meshStore";
import { unlockMeshOnConnect } from "../store/meshSession";
import { ServerErrorReply } from "../net/client";
import { versionHash } from "../ui/screens/showEmptyDeck";
import { keyHash } from "../net/meshKeys";
import { provisionFixture } from "../net/meshAdmin";
import type { MeshAdminOp, MeshAdminResultInfo, MeshResultInfo, MeshStateInfo } from "../net/mesh";
import { setMeshFixtureOpener, type MeshFlowClient } from "../ui/screens/meshFlow";
import { setBridgeMeshOpener } from "../ui/screens/bridgeMeshFlow";
import { BRIDGE_FIRMWARE } from "../net/mesh";
import { toHex } from "../net/meshKeys";
import type { BridgeMeshStatus } from "../net/bridgeMeshJoin";

interface SimFixture {
  name: string;
  at: [number, number, number];
  node: number;
  rssi: number;
  deviceKey: Uint8Array;
  keyHash: Uint8Array;
  on: boolean;
  meshId: number;
  /** 2 waiting to be admitted, 3 member. */
  phase: number;
  memberSince: number;
  session: number;
  blocked: boolean;
  /** Its provisioner token: with it, or on an unlocked connection, it can be taken out. */
  token?: Uint8Array;
  /** `mesholdkey`: it was off while the mesh changed its key, and hears nobody with its own. */
  oldKey?: number;
  /** `meshrejoin`: it has no site secret, so someone has to let it in. */
  asks?: boolean;
  /** `meshsilent`: the mesh doesn't hear it until then (Date.now()). */
  silentUntil?: number;
  /** A Splanc bridge (BRIDGE_FIRMWARE); fixtures leave it out. */
  firmware?: number;
  /** Not heard by the gateway before this (ms; a join takes a moment to go out). */
  heardFrom?: number;
  /** `meshjoinlow`: too many LEDs to join with room to spare: a provision is refused with
   * NO_MEMORY unless it says force (the app's "Join anyway"), as the firmware does. */
  lowMemory?: boolean;
  /** In no mesh (`meshnearby`): how the mesh hears it, and whether it can be invited. */
  nearby?: { heardBy: number; via: number; rssi: number; invitable: boolean; nonce: number; kind: number; touch?: boolean;
    /** Not heard lately enough to invite it (Date.now() until then; `meshrecheck`). */
    unheardUntil?: number;
    /** The gateway refuses the first invite: its nonce is too old. */
    refuseOnce?: boolean };
}

const FIXTURES: [string, string, number, number, [number, number, number]][] = [
  // [name, wss url, mesh node, signal at the gateway, room position (m)]
  ["Living Room", "wss://living-room.local:8443/ws", 0x3a41, -38, [0, 0.9, 0]],
  ["Kitchen", "wss://kitchen.local:8443/ws", 0x7c02, -44, [2.4, 1.1, -0.6]],
  ["Porch Arch", "wss://porch-arch.local:8443/ws", 0x91e4, -57, [0.3, 2.2, -2.8]],
  ["Stair Rail", "wss://stair-rail.local:8443/ws", 0x52c7, -63, [-1.8, 1.4, -1.5]],
];

const sims: SimFixture[] = [];
let keyEpoch = 1;
/** The mesh's mode (MeshMode: 0 closed, 2 open = show mode). */
let meshMode = 0;
/** The gateway's Nearby list is open (mesh_admin.nearby). */
let nearbyOn = false;
/** The gateway's invites (MeshState.invites). */
const invites = new Map<number, { state: number; at: number; tries: number }>();
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function makeSim(name: string, node: number, rssi: number, at: [number, number, number]): Promise<SimFixture> {
  // A device key shaped like an uncompressed P-256 point (only its hash matters here).
  const deviceKey = new Uint8Array(65);
  deviceKey[0] = 4;
  for (let i = 1; i < 65; i++) deviceKey[i] = (node * 31 + i * 17) & 0xff;
  return { name, at, node, rssi, deviceKey, keyHash: await keyHash(deviceKey), on: false, meshId: 0, phase: 0, memberSince: 0, session: 0, blocked: false };
}

function syncOf(f: SimFixture): number {
  return Date.now() - f.memberSince < 900 ? 1 : 2;
}

function stateOf(f: SimFixture): MeshStateInfo {
  if (!f.on) return { on: false, phase: 0, deviceKey: f.deviceKey };
  const member = f.phase === 3;
  const peers = sims.filter((o) => o !== f && o.on && o.phase === 3 && o.meshId === f.meshId && o.oldKey === f.oldKey);
  return {
    on: true,
    member,
    node: f.node,
    meshId: f.meshId,
    channel: 6,
    gateway: member,
    phase: f.phase,
    adminKey: true,
    siteSecret: member || (!!f.token && !f.asks),
    deviceKey: f.deviceKey,
    keyEpoch: f.oldKey ?? keyEpoch,
    mode: meshMode,
    session: f.session,
    roster: member && f.session ? peers.length : 0,
    meshS: Math.floor(Date.now() / 1000),
    sync: member ? syncOf(f) : 0,
    timeErrUs: 38,
    members: member
      ? peers.map((o) => ({ node: o.node, rssi: o.rssi, seenMsAgo: (o.silentUntil ?? 0) > Date.now() ? 95_000 : 400, ...(o.firmware ? { firmware: o.firmware } : { fps: 80, firmware: versionHash("1.20.0") }), sync: syncOf(o), timeErrUs: 41 }))
      : [],
    ...(member && f.session && nearbyOn
      ? {
          nearby: sims
            .filter((o) => !o.on && o.nearby)
            .map((o) => ({ node: o.node, ...((o.nearby!.unheardUntil ?? 0) > Date.now() ? {} : { keyHash: o.keyHash, nonce: o.nearby!.nonce }), firmware: 0x011400, heardBy: o.nearby!.heardBy, rssi: o.nearby!.rssi, via: o.nearby!.via, kind: o.nearby!.kind, invitable: o.nearby!.invitable, touch: !!o.nearby!.touch, ageS: 2 })),
          invites: [...invites].map(([node, i]) => ({ node, state: i.state, ageS: Math.round((Date.now() - i.at) / 1000) })),
          nearbyMeshes: [{ meshId: 0x2c91d004, tag: 0xd004, channel: 11, members: 3, rssi: -71 }],
        }
      : {}),
    pending: member && f.session
      ? sims
          .filter((o) => o.on && o.phase === 2 && o.meshId === f.meshId && Date.now() >= (o.heardFrom ?? 0))
          .map((o) => ({ node: o.node, keyHash: o.keyHash, heardBy: f.node, ...(o.firmware ? { firmware: o.firmware } : {}) }))
      : [],
  };
}

/** `get_mesh{topology}`: every member placed in the room, with its radio neighbours (signal
 * falls off with distance). */
function topologyOf(f: SimFixture): MeshStateInfo {
  const s = stateOf(f);
  if (!s.member) return s;
  const inMesh = sims.filter((o) => o.on && o.phase === 3 && o.meshId === f.meshId);
  const pose = (o: SimFixture) => ({ room: "Living Room", translation: o.at, rotation: [0, 0, 0, 1] });
  const rssi = (a: SimFixture, b: SimFixture): number => Math.round(-34 - 7 * Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]));
  const nbs = (o: SimFixture) => inMesh.filter((x) => x !== o).map((x) => ({ node: x.node, rssi: rssi(o, x), txOkPct: 97 + (x.node % 3) }));
  return {
    ...s,
    pose: pose(f),
    poseState: "MESH_POSE_SET",
    neighbours: nbs(f),
    members: (s.members ?? []).map((m) => {
      const o = inMesh.find((x) => x.node === m.node)!;
      return { ...m, hops: 1, pose: pose(o), poseState: "MESH_POSE_SET", neighbours: nbs(o), topologyMsAgo: 2100, firmware: o.firmware ?? versionHash("1.20.0"), uptimeS: 7260, heapFree: 61_000, heapMin: 38_000, brightness: 255 };
    }),
  };
}

async function admin(f: SimFixture, op: MeshAdminOp): Promise<MeshAdminResultInfo> {
  await sleep(250);
  if ("provision" in op) {
    if (f.blocked) return { error: "MESH_ADMIN_REVOKED" };
    if (f.lowMemory && !op.provision.force) return { error: "MESH_ADMIN_NO_MEMORY", value: 81376 };
    f.on = true;
    f.meshId = op.provision.meshId >>> 0;
    f.phase = op.provision.siteSecret ? 3 : 2;
    f.memberSince = Date.now();
    delete f.oldKey;
    delete f.asks;
    const tok = new Uint8Array(16);
    crypto.getRandomValues(tok);
    if (op.provision.siteSecret) f.token = tok.slice();
    return { provisionerToken: tok };
  }
  if ("unlock" in op) {
    f.session = (Math.random() * 0xffffffff) >>> 0 || 1;
    return { value: f.session };
  }
  const byNode = (n: number): SimFixture | undefined => sims.find((o) => o.node === n && o.on && o.meshId === f.meshId);
  if ("admit" in op) {
    const o = byNode(op.admit.node);
    if (!o || o.phase !== 2) return { error: "MESH_ADMIN_NOT_FOUND" };
    o.phase = 3;
    o.memberSince = Date.now();
    return {};
  }
  if ("eject" in op) {
    const o = byNode(op.eject.node);
    if (o) o.on = false;
    return {};
  }
  if ("nearby" in op) {
    nearbyOn = op.nearby.on;
    return {};
  }
  if ("invite" in op) {
    const o = sims.find((x) => x.node === op.invite.node && !x.on && x.nearby);
    if (!o) return { error: "MESH_ADMIN_NOT_FOUND" };
    if (o.nearby!.refuseOnce) {
      o.nearby!.refuseOnce = false;
      o.nearby!.nonce++;
      o.nearby!.unheardUntil = Date.now() + 8000;
      return { error: "MESH_ADMIN_STALE_NONCE" };
    }
    // The members deliver it; the fixture checks the owner's signature and joins. The one with
    // the weak signal misses the first invite (the gateway gives up; sooner than for real).
    const inv = { state: 1, at: Date.now(), tries: (invites.get(o.node)?.tries ?? 0) + 1 };
    invites.set(o.node, inv);
    if (o.rssi < -70 && inv.tries === 1) {
      setTimeout(() => (inv.state = 3), 6000);
      return {};
    }
    setTimeout(() => {
      inv.state = 2;
      o.on = true;
      o.meshId = f.meshId;
      o.phase = 3;
      o.memberSince = Date.now();
      delete o.nearby;
    }, 5000);
    return {};
  }
  if ("setMode" in op) {
    meshMode = op.setMode.mode;
    return {};
  }
  if ("leave" in op) {
    const tok = op.leave.provisionerToken;
    if (!f.session && !(tok && f.token && toHex(tok) === toHex(f.token))) return { error: "MESH_ADMIN_LOCKED" };
    delete f.token;
    delete f.oldKey;
    f.on = false;
    f.session = 0;
    return {};
  }
  if ("revoke" in op) {
    await sleep(500);
    for (const n of op.revoke.exclude ?? []) {
      const o = byNode(n);
      if (o) {
        o.on = false;
        o.blocked = true;
      }
    }
    keyEpoch = (keyEpoch + 1) & 0xff || 1;
    return {};
  }
  return {};
}

/** A stand-in connection to one simulated fixture (the flow's opener for the ones the app
 * isn't connected to). */
function simClient(f: SimFixture): MeshFlowClient {
  return {
    welcome: { features: ["mesh"] },
    getMesh: async () => {
      await sleep(60);
      return stateOf(f);
    },
    meshAdmin: (op) => admin(f, op),
  };
}

/** `meshsim`: Living Room (the demo's connected controller), Kitchen, Porch Arch and Stair Rail,
 * all on mesh firmware and in no mesh. `meshadmin`: Living Room, Kitchen and Porch Arch are
 * already in a mesh this app created ("Home mesh"), and Stair Rail is asking to join it.
 * `meshall`: those three only (no joiner), with "Control the whole mesh" on: effect changes
 * report every member's answer. Both answer the mesh map's topology read. `away`: the
 * connected fixture was off while the mesh changed its key ("oldkey": alone on the old one;
 * "joining": still asking to be let in again; "cantjoin": it doesn't get in, and nobody has to
 * let it in). `miss`: Kitchen doesn't answer an effect change. */
export async function setupMeshSim(opts: { admin: boolean; all: boolean; bridge?: "ok" | "noradio" | "deaf" | null; p4?: boolean; nearby?: boolean; silent?: boolean; recheck?: boolean; lowMemory?: boolean; away?: "oldkey" | "joining" | "cantjoin" | null; miss?: boolean }): Promise<void> {
  const client = appState.client;
  if (!client) return;
  for (const [name, , node, rssi, at] of FIXTURES) sims.push(await makeSim(name, node, rssi, at));
  // `meshjoinlow`: Porch Arch has 1024 LEDs, too many to join with room to spare.
  if (opts.lowMemory) sims[2]!.lowMemory = true;
  const devs: KnownDevice[] = FIXTURES.map(([name, url], i) => (i === 0 ? deviceStore.get(deviceStore.activeId() ?? "") : null) ?? deviceStore.upsert(url, name));
  // The others are on the network (mDNS), so the device list shows them as reachable.
  const { discovery } = await import("../net/discovery");
  devs.forEach((d, i) => {
    if (i === 0) return;
    const mac = `AA:BB:CC:5E:1F:${(0x10 + i).toString(16).toUpperCase()}`;
    const host = new URL(d.wssUrl).host;
    deviceStore.applyWelcome(d.id, { mac, deviceName: d.label });
    discovery.report({ source: "mdns", seenAt: Date.now(), fw: "1.21.0", key: mac, id: mac, name: d.label, host, url: d.wssUrl });
  });
  const simFor = (dev: KnownDevice): SimFixture | undefined => sims[devs.findIndex((d) => d.id === dev.id)];
  const gw = sims[0]!;

  // The connected controller is the first simulated fixture.
  const base = client.welcome;
  // `p4`: an ESP32-P4 lamp on firmware before its front end was the gateway (1.19): "mesh"
  // without "mesh_gw", so it can't pass whole-mesh control on (net/mesh.ts deviceCanGateway).
  const welcome = { ...base, fwVersion: opts.p4 ? "1.19.0" : "1.20.0", features: [...(base?.features ?? []), ...(opts.p4 ? ["ota_inapp"] : []), "mesh"] };
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });
  const c = client as unknown as Record<string, unknown>;
  if (opts.p4) c["welcome_"] = welcome;
  c["getMesh"] = async () => {
    await sleep(60);
    const s = stateOf(gw);
    c["meshState_"] = s;
    return s;
  };
  c["getMeshTopology"] = async () => {
    await sleep(60);
    const s = topologyOf(gw);
    c["meshState_"] = s;
    return s;
  };
  c["meshAdmin"] = (op: MeshAdminOp) => admin(gw, op);
  setMeshFixtureOpener(async (dev) => {
    if (dev.id === deviceStore.activeId()) return { client: client as unknown as MeshFlowClient, release: () => undefined };
    const f = simFor(dev);
    if (!f) throw new Error("Couldn't reach it on Wi-Fi. Is it on?");
    return { client: simClient(f), release: () => undefined };
  });

  // Whole-mesh effect changes (mesh M6): every member answers after its fetch + switch.
  const load = c["loadEffect"] as ((...a: unknown[]) => Promise<unknown>) | undefined;
  // What each deck holds, for a screen that reads it back (Show Mode).
  const decks = ["", ""];
  c["getEffectUniforms"] = async (_id?: string, deck = 0) => {
    await sleep(30);
    if (!decks[deck]) throw new ServerErrorReply("no_effect", "no active effect to describe");
    return { type: "effect_uniforms", effectId: decks[deck], manifest: new Uint8Array(), current: [] };
  };
  c["setEffect"] = async (effectId: string, deck = 0) => {
    if (!effectId) decks[deck] = "";
    return { type: "playback_state" };
  };
  // (Under the client's own queue, net/effectLane.ts: what it says about the lamps is the app's.)
  let op = 0;
  c["loadEffect"] = async (effectId: string, fxb: unknown, activate: boolean, deck: number, hold: boolean, shared?: (op: number) => void) => {
    decks[deck === 1 ? 1 : 0] = effectId;
    if (!client.meshAll) return load ? load.call(client, effectId, fxb, activate, deck, hold, shared) : { type: "result_ready", id: effectId };
    const opId = ++op;
    shared?.(opId);
    await sleep(250);
    const peers = sims.filter((o) => o !== gw && o.on && o.phase === 3 && o.meshId === gw.meshId);
    setTimeout(() => {
      const r: MeshResultInfo = {
        opId, complete: true, gatewayStatus: 0,
        members: peers.map((o, i) => ({ node: o.node, status: opts.miss && i === 0 ? "MESH_MEMBER_MISSING" : "MESH_MEMBER_OK", latencyMs: 160 + 45 * i })),
      };
      (c["lane"] as { onResult(r: MeshResultInfo): void }).onResult(r);
      for (const fn of c["meshSubs"] as Set<(r: MeshResultInfo) => void>) fn(r);
    }, opts.miss ? 3000 : 900);
    return { type: "result_ready", id: effectId };
  };
  unlockMeshOnConnect(client, () => appState.client === client);

  if (!opts.admin) return;
  const rec = await meshStore.create("Home mesh");
  // With whole-mesh control on (`meshall`), a bridge to add or fixtures nearby to invite
  // (`meshnearby`), nobody is waiting to join.
  for (let i = 0; i < (opts.all || opts.bridge || opts.nearby || opts.silent || opts.away ? 3 : 4); i++) {
    const f = sims[i]!;
    const conn = i === 0 ? (client as unknown as MeshFlowClient) : simClient(f);
    // Stair Rail gets only the admin key: it asks to join and the gateway lists it.
    const site = i < 3 ? await meshStore.siteSecret(rec.meshId) : null;
    try {
      const res = await provisionFixture(conn, rec, site);
      if (i < 3) await meshStore.putMember(rec.meshId, { deviceId: devs[i]!.id, label: f.name, ...res.member }, res.provisionerToken);
    } finally {
      site?.fill(0);
    }
    f.memberSince -= 5000;
  }
  if (opts.away) {
    const site = await meshStore.siteSecret(rec.meshId);
    if (site) await meshStore.rotated(rec.meshId, { keyEpoch: 2, revVersion: 1, siteSecret: site, revoked: [], nodes: [] });
    site?.fill(0);
    keyEpoch = 2;
    gw.session = 0;
    if (opts.away === "oldkey") gw.oldKey = 1;
    else {
      gw.phase = 2;
      gw.asks = opts.away === "joining";
    }
  }
  if (opts.all) {
    client.setMeshAll(true);
    // Two of them have a map, so Show mode previews each on its own shape.
    const learn = (): void => void mapStore.list().then((maps) => {
      for (const [i, mapId] of [[1, "sample-tenere"], [2, "sample-maxa"]] as const) {
        const map = maps.find((m) => m.deviceMapId === mapId);
        if (map) learnDeviceMap(devs[i]!.id, map.id);
      }
    });
    learn();
    mapStore.subscribe(learn); // the samples may still be seeding
  }
  if (opts.silent) {
    // Porch Arch is switched off and comes back after 40 s; Ana holds access to revoke.
    sims[2]!.silentUntil = Date.now() + 40_000;
    const key = new Uint8Array(65).fill(9);
    key[0] = 4;
    await meshStore.certifyKey(rec.meshId, key, "Ana");
  }
  if (opts.nearby) {
    // Stair Rail is in no mesh, heard by Kitchen over Wi-Fi; two more fixtures nobody has
    // named: one heard by Porch Arch over Bluetooth, one switched on too long ago to join
    // without a touch.
    sims[3]!.nearby = { heardBy: sims[1]!.node, via: 1, rssi: -52, invitable: true, nonce: 0x51a7e001, kind: 0 };
    const ble = await makeSim("", 0x6d10, -74, [3.2, 0.4, -4.1]);
    ble.nearby = { heardBy: sims[2]!.node, via: 2, rssi: -74, invitable: true, nonce: 0x6d10a002, kind: 1 };
    const late = await makeSim("", 0x2b77, -61, [-2.6, 0.9, 1.2]);
    late.nearby = { heardBy: sims[0]!.node, via: 1, rssi: -61, invitable: false, nonce: 0x2b77a003, kind: 0 };
    // A sealed lamp with a touch sensor, also on too long: a touch confirms instead.
    const touch = await makeSim("", 0x4e05, -58, [1.6, 1.0, 2.2]);
    touch.nearby = { heardBy: sims[1]!.node, via: 1, rssi: -58, invitable: false, nonce: 0x4e05a004, kind: 0, touch: true };
    if (opts.recheck) {
      sims[3]!.nearby.refuseOnce = true;
      ble.nearby.unheardUntil = Infinity;
    }
    sims.push(ble, late, touch);
  }
  if (opts.bridge) await setupBridge(opts.bridge);
  // The app's view of the connection's mesh (the device card, the effect sheet's status).
  await client.getMesh();
}

/** `meshjoinbridge[-noradio|-deaf]`: a paired Splanc bridge in no mesh, answering the live
 * `mesh` query the way agent/src/bridge/live.ts does (join by approval: it waits in the
 * gateway's pending list until admitted; `deaf`: no fixture ever hears it). */
async function setupBridge(variant: "ok" | "noradio" | "deaf"): Promise<void> {
  const b = await makeSim("Splanc bridge", 0x6b10, -49, [1.2, 0.4, -1.4]);
  b.firmware = BRIDGE_FIRMWARE;
  if (variant !== "deaf") sims.push(b);
  const delegateKey = new Uint8Array(65);
  delegateKey[0] = 4;
  for (let i = 1; i < 65; i++) delegateKey[i] = (i * 29 + 7) & 0xff;
  let delegated = false;
  let joinedAt = 0;
  const status = (): BridgeMeshStatus => {
    if (variant === "noradio") return { available: false, text: "Mesh: not running on this bridge" };
    // The join goes out a moment after the request (pimesh searches, then asks).
    const phase = !joinedAt ? "off" : b.phase === 3 ? "member" : Date.now() < (b.heardFrom ?? 0) ? "searching" : "joining";
    const n = phase === "member" ? sims.filter((o) => o !== b && o.on && o.phase === 3).length : 0;
    return {
      available: true,
      node: b.node,
      phase,
      mesh_id: b.meshId,
      channel_ok: true,
      channel: 6,
      neighbours: n,
      delegated,
      text: phase === "off" ? "Mesh: not joined (add the bridge from the app)" : phase === "member" ? `Mesh: member, ${n} radio neighbours` : "Mesh: waiting for approval in the app",
      key_hash: toHex(b.keyHash),
      device_key: toHex(b.deviceKey),
      delegate_key: toHex(delegateKey),
    };
  };
  setBridgeMeshOpener(async () => {
    await sleep(500);
    return {
      name: "your bridge",
      release: () => undefined,
      link: {
        mesh: async (action, args = {}) => {
          await sleep(300);
          if (action === "join") {
            if (variant === "noradio") throw new Error("this bridge has no mesh radio (pimesh is not running here)");
            b.meshId = Number(args["mesh_id"]) >>> 0;
            b.phase = 2;
            b.on = true;
            joinedAt = Date.now();
            b.heardFrom = joinedAt + 1200;
          } else if (action === "delegate") {
            delegated = true;
          }
          return status();
        },
      },
    };
  });
}
