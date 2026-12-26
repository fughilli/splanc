/**
 * The bridge in the Splanc mesh (issue #697; docs/design/mesh-pi-transport.md §7).
 *
 * Two halves:
 *
 * - **The bridge's own membership.** On the Pi bridge image, `pimesh serve` (the
 *   splanc-mesh service, pi/mesh_radio/src/bridge.rs) runs the mesh stack on the Pi's
 *   radio. {@link PimeshClient} speaks its control socket (one line in, one JSON line
 *   out); {@link BridgeMesh} polls it for the status file, the app's live session and the
 *   tools, and carries the app's `join` / `leave`. Joining is by approval only: the bridge
 *   gets the mesh id and the admin's PUBLIC key, never a site secret, so a gateway lists it
 *   as pending and the admin admits it in the app, like any fixture (mesh.md §7). The
 *   provisioner token pimesh issues stays here (0600), so only this bridge's own owner path
 *   can move it to another mesh.
 *
 * - **Mesh traffic through a fixture on the LAN** (the "C6 gateway over the LAN" path): the
 *   bridge already holds a session to every fixture, so a mesh fixture it reaches is a
 *   gateway for its tools. Reading the mesh (`get_mesh`, the topology) needs nothing.
 *   Relaying control (`mesh_send`) on a mesh with an admin key needs the gateway unlocked,
 *   and the bridge does that only as a **delegate**: it holds a P-256 key of its own; the
 *   app (which holds the admin key) certifies it with a Delegation (docs/design/
 *   share-links.md, "Revocable access"; firmware/mesh/src/admin.rs), and the bridge signs
 *   delegated grants with it. Members enforce the delegate rules (a grant never outlives
 *   its certificate; a delegate cannot sign rotations), and a key rotation that lists the
 *   key revokes it. The bridge never holds the admin secret.
 */

import { webcrypto } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";

import {
  BRIDGE_FIRMWARE,
  deviceHasMesh,
  MESH_FIRMWARE_RELAYED,
  MESH_SEND_OWN_PATH,
  meshResultError,
  type MeshResultInfo,
  type MeshStateInfo,
} from "../../../web/src/net/mesh";
import { getMeshMember, MESH_TOPICS_FEATURE, ORIGIN_CONTROL, type MeshMemberInfo, type MemberTopic } from "../../../web/src/net/meshMember";
import { isMemberOf, unlockFixture } from "../../../web/src/net/meshAdmin";
import { getMeshTelemetry, type MeshTelemetry } from "../../../web/src/net/meshTelemetry";
import { deviceHasLog } from "../../../web/src/net/deviceLog";
import { decodeDelegation, fromHex, toHex, webCryptoSigner, type MeshAdminSigner } from "../../../web/src/net/meshKeys";
import type { Hub } from "../hub";
import type { DeviceSession } from "../session";
import { ToolError } from "../session";

export const DEFAULT_MESH_SOCKET = "/run/splanc-mesh/mesh.sock";
/** What a bridge sends as its status `firmware` (pimesh bridge::BRIDGE_FIRMWARE). */
export { BRIDGE_FIRMWARE };

/** One radio neighbour as pimesh reports it. */
export interface MemberNeighbour {
  node: number;
  /** dBm; 0 = not measured. */
  rssi: number;
  tx_ok_pct?: number;
}

/** `pimesh serve`'s `status` (pi/mesh_radio/src/bridge.rs status_json). */
export interface MemberStatus {
  v: 1;
  node: number;
  phase: "off" | "searching" | "joining" | "member";
  member: boolean;
  mesh_id: number;
  admin_key: boolean;
  key_hash: string;
  device_key: string;
  firmware: number;
  channel: number | null;
  heard_channel: number | null;
  channel_ok: boolean;
  sync: number;
  neighbours: MemberNeighbour[];
  members_heard: number;
  via: string;
  uptime_s: number;
  log: string[];
}

/** The member status, or null when `x` isn't one (an old or broken pimesh). */
export function parseMemberStatus(x: unknown): MemberStatus | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  if (o["v"] !== 1 || typeof o["node"] !== "number" || typeof o["phase"] !== "string") return null;
  if (!["off", "searching", "joining", "member"].includes(o["phase"] as string)) return null;
  const nb = Array.isArray(o["neighbours"]) ? (o["neighbours"] as unknown[]) : [];
  return {
    v: 1,
    node: o["node"] as number,
    phase: o["phase"] as MemberStatus["phase"],
    member: o["member"] === true,
    mesh_id: Number(o["mesh_id"] ?? 0) >>> 0,
    admin_key: o["admin_key"] === true,
    key_hash: String(o["key_hash"] ?? ""),
    device_key: String(o["device_key"] ?? ""),
    firmware: Number(o["firmware"] ?? 0) >>> 0,
    channel: typeof o["channel"] === "number" ? (o["channel"] as number) : null,
    heard_channel: typeof o["heard_channel"] === "number" ? (o["heard_channel"] as number) : null,
    channel_ok: o["channel_ok"] !== false,
    sync: Number(o["sync"] ?? 0),
    neighbours: nb
      .filter((n): n is Record<string, unknown> => !!n && typeof n === "object" && typeof (n as Record<string, unknown>)["node"] === "number")
      .map((n) => ({ node: n["node"] as number, rssi: Number(n["rssi"] ?? 0), ...(typeof n["tx_ok_pct"] === "number" ? { tx_ok_pct: n["tx_ok_pct"] as number } : {}) })),
    members_heard: Number(o["members_heard"] ?? 0),
    via: String(o["via"] ?? ""),
    uptime_s: Number(o["uptime_s"] ?? 0),
    log: Array.isArray(o["log"]) ? (o["log"] as unknown[]).map(String) : [],
  };
}

/** The bridge's mesh in the status file, the live welcome and the tools: no keys, no log. */
export interface MeshSummary {
  /** pimesh answers (false: no splanc-mesh service, or it is down). */
  available: boolean;
  node?: number;
  phase?: MemberStatus["phase"];
  mesh_id?: number;
  /** The bridge's Wi-Fi is on the channel the mesh's adverts announce. */
  channel_ok?: boolean;
  channel?: number | null;
  neighbours?: number;
  /** This bridge holds a delegation for its mesh (it may relay control). */
  delegated?: boolean;
  /** What the screens say, one line. */
  text: string;
}

export function meshSummary(s: MemberStatus | null, delegated: boolean): MeshSummary {
  if (!s) return { available: false, text: "Mesh: not running on this bridge" };
  const out: MeshSummary = {
    available: true,
    node: s.node,
    phase: s.phase,
    mesh_id: s.mesh_id,
    channel_ok: s.channel_ok,
    channel: s.channel,
    neighbours: s.neighbours.length,
    delegated,
    text: "",
  };
  const n = s.neighbours.length;
  if (s.phase === "off") out.text = "Mesh: not joined (add the bridge from the app)";
  else if (s.phase === "searching") out.text = "Mesh: looking for the mesh";
  else if (s.phase === "joining") out.text = "Mesh: waiting for approval in the app";
  else out.text = `Mesh: member, ${n} radio neighbour${n === 1 ? "" : "s"}`;
  if (s.phase !== "off" && !s.channel_ok) {
    out.text = `Mesh: on channel ${s.channel ?? "?"}, the lamps are on ${s.heard_channel ?? "?"}: put the bridge on their 2.4 GHz Wi-Fi`;
  }
  return out;
}

/** One request/response on pimesh's control socket. */
export class PimeshClient {
  constructor(
    readonly path: string,
    private readonly timeoutMs = 2000,
  ) {}

  call(line: string): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection(this.path);
      let buf = "";
      const t = setTimeout(() => {
        sock.destroy();
        reject(new Error(`pimesh: no answer in ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      sock.setEncoding("utf8");
      sock.on("connect", () => sock.write(`${line}\n`));
      sock.on("data", (d: string) => {
        buf += d;
        const i = buf.indexOf("\n");
        if (i < 0) return;
        clearTimeout(t);
        sock.end();
        try {
          resolve(JSON.parse(buf.slice(0, i)) as Record<string, unknown>);
        } catch {
          reject(new Error("pimesh: unreadable answer"));
        }
      });
      sock.on("error", (e) => {
        clearTimeout(t);
        reject(e);
      });
    });
  }

  async status(): Promise<MemberStatus> {
    const s = parseMemberStatus(await this.call("status"));
    if (!s) throw new Error("pimesh: unexpected status");
    return s;
  }
}

/** What the bridge keeps (0600): its delegate key, the delegation the app gave it, and
 * pimesh's provisioner token. */
interface MeshFile {
  v: 1;
  delegate?: { jwk: JsonWebKey; public: string };
  /** Hex of the 138-byte certificate, and the mesh it is for. */
  delegation?: { mesh_id: number; cert: string };
  token?: string;
}

export interface BridgeMeshOptions {
  /** pimesh's socket (SPLANC_MESH_SOCKET, else the image's default). */
  socket?: string;
  /** Where the bridge keeps mesh.json (its config dir). */
  stateDir: string;
  pollMs?: number;
  log?: (...a: unknown[]) => void;
  /** Tests: the client to use instead of a socket. */
  client?: Pick<PimeshClient, "call" | "status">;
}

export class BridgeMesh {
  private readonly client: Pick<PimeshClient, "call" | "status">;
  private readonly file: string;
  private readonly log: (...a: unknown[]) => void;
  private data: MeshFile = { v: 1 };
  private signer_: MeshAdminSigner | null = null;
  private last: MemberStatus | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Called when the member status changed (the status file, the live session). */
  onChange: (() => void) | null = null;

  constructor(private readonly opts: BridgeMeshOptions) {
    this.client = opts.client ?? new PimeshClient(opts.socket ?? process.env["SPLANC_MESH_SOCKET"] ?? DEFAULT_MESH_SOCKET);
    this.file = join(opts.stateDir, "mesh.json");
    this.log = opts.log ?? (() => undefined);
    try {
      const d = JSON.parse(readFileSync(this.file, "utf8")) as MeshFile;
      if (d && d.v === 1) this.data = d;
    } catch {
      // first start
    }
  }

  /** Whether this host runs pimesh at all (the Pi image does; a laptop agent doesn't). */
  static present(socket = process.env["SPLANC_MESH_SOCKET"] ?? DEFAULT_MESH_SOCKET): boolean {
    return existsSync(socket);
  }

  start(): void {
    void this.poll();
    this.timer = setInterval(() => void this.poll(), this.opts.pollMs ?? 5000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async poll(): Promise<MemberStatus | null> {
    let s: MemberStatus | null = null;
    try {
      s = await this.client.status();
    } catch {
      s = null;
    }
    const was = JSON.stringify(this.last === null ? null : { ...this.last, uptime_s: 0, log: [] });
    this.last = s;
    if (JSON.stringify(s === null ? null : { ...s, uptime_s: 0, log: [] }) !== was) this.onChange?.();
    return s;
  }

  get member(): MemberStatus | null {
    return this.last;
  }

  /** This bridge holds a delegation for the mesh it is in. */
  get delegated(): boolean {
    const d = this.data.delegation;
    return !!d && !!this.last && this.last.mesh_id === d.mesh_id && d.mesh_id !== 0;
  }

  summary(): MeshSummary {
    return meshSummary(this.last, this.delegated);
  }

  private save(): void {
    mkdirSync(this.opts.stateDir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.data)}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  /** Join `meshId` by approval (the admin then admits the bridge in the app). `adminKey`:
   * the mesh's admin public key (65 B), absent only on a dev mesh. */
  async join(meshId: number, adminKey: Uint8Array | null, channel = 0): Promise<MemberStatus | null> {
    if (!Number.isInteger(meshId) || meshId <= 0 || meshId > 0xffffffff) throw new ToolError("bad mesh id");
    if (adminKey && (adminKey.length !== 65 || adminKey[0] !== 0x04)) throw new ToolError("the admin key must be 65 bytes, uncompressed P-256");
    if (!Number.isInteger(channel) || channel < 0 || channel > 14) throw new ToolError("bad channel");
    const args = [meshId.toString(16), adminKey ? toHex(adminKey) : "-", String(channel)];
    if (this.data.token) args.push(this.data.token);
    const r = await this.client.call(`provision ${args.join(" ")}`);
    if (r["ok"] !== true) throw new ToolError(`the bridge's mesh refused: ${String(r["error"] ?? "unknown error")}`);
    this.data.token = String(r["token"] ?? "");
    // A certificate for another mesh is no use now.
    if (this.data.delegation && this.data.delegation.mesh_id !== meshId >>> 0) delete this.data.delegation;
    this.save();
    this.log(`mesh: joining ${meshId.toString(16)} (waiting for the admin's approval)`);
    return this.poll();
  }

  /** Join the mesh the fixtures on this network are in, knowing only its id (a meshed
   * fixture's get_mesh; no unlock): the admin key comes with the admit, authenticated. */
  async joinLan(hub: Hub): Promise<MemberStatus | null> {
    const g = await pickGateway(hub);
    const id = (g.state.meshId ?? 0) >>> 0;
    if (!id) throw new ToolError(`${g.name} reports no mesh id`);
    return this.join(id, null, 0);
  }

  async leave(): Promise<MemberStatus | null> {
    const r = await this.client.call(this.data.token ? `leave ${this.data.token}` : "leave");
    if (r["ok"] !== true) throw new ToolError(`the bridge's mesh refused: ${String(r["error"] ?? "unknown error")}`);
    delete this.data.token;
    delete this.data.delegation;
    this.save();
    this.log("mesh: left");
    return this.poll();
  }

  /** The bridge's delegate key (made on first use): what the app certifies. */
  async delegateKey(): Promise<Uint8Array> {
    return (await this.signer()).publicKey;
  }

  private async signer(): Promise<MeshAdminSigner> {
    if (this.signer_) return this.signer_;
    const subtle = webcrypto.subtle;
    let d = this.data.delegate;
    if (!d) {
      const kp = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      const jwk = await subtle.exportKey("jwk", kp.privateKey);
      const pub = new Uint8Array(await subtle.exportKey("raw", kp.publicKey));
      d = { jwk, public: toHex(pub) };
      this.data.delegate = d;
      this.save();
    }
    const key = await subtle.importKey("jwk", d.jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    this.signer_ = webCryptoSigner(key as unknown as CryptoKey, fromHex(d.public));
    return this.signer_;
  }

  /** Keep the app's certificate for this bridge's delegate key. */
  async setDelegation(cert: Uint8Array): Promise<void> {
    const c = decodeDelegation(cert);
    if (!c) throw new ToolError("not a delegation certificate");
    const mine = await this.delegateKey();
    if (toHex(c.key) !== toHex(mine)) throw new ToolError("that certificate is for another key, not this bridge's");
    this.data.delegation = { mesh_id: c.meshId >>> 0, cert: toHex(cert) };
    this.save();
    this.log(`mesh: delegated for mesh ${c.meshId.toString(16)}`);
    this.onChange?.();
  }

  /** The signer and certificate for `meshId`, if this bridge is a delegate there. */
  async delegateFor(meshId: number): Promise<{ signer: MeshAdminSigner; delegation: Uint8Array } | null> {
    const d = this.data.delegation;
    if (!d || d.mesh_id !== meshId >>> 0) return null;
    return { signer: await this.signer(), delegation: fromHex(d.cert) };
  }
}

// -- the LAN gateway ------------------------------------------------------------------

/** A connected mesh fixture to act as the gateway: `name` (a player selector) if given,
 * else the first connected player that advertises the mesh and is a member. */
export async function pickGateway(hub: Hub, name?: string): Promise<{ session: DeviceSession; name: string; state: MeshStateInfo }> {
  await hub.ready();
  const tried: string[] = [];
  for (const p of hub.registry.list()) {
    if (name && p.name !== name && p.id !== name && p.host !== name) continue;
    let s: DeviceSession;
    try {
      s = await hub.session(p);
    } catch (e) {
      tried.push(`${p.name}: ${(e as Error).message}`);
      continue;
    }
    if (!deviceHasMesh(s.client.welcome as unknown as { features?: string[] })) {
      tried.push(`${p.name}: no mesh firmware`);
      continue;
    }
    const state = await s.run(() => s.client.getMesh());
    if (isMemberOf(state)) return { session: s, name: p.name, state };
    tried.push(`${p.name}: not in a mesh`);
  }
  throw new ToolError(`no fixture on this network can be the mesh gateway${tried.length ? ` (${tried.join("; ")})` : ""}`);
}

/** The mesh's topology through a gateway, with this bridge's own membership. */
export async function meshView(
  hub: Hub,
  mesh: BridgeMesh | null,
  gateway?: string,
  opts: {
    telemetry?: boolean;
    readTelemetry?: (node: number, source: number) => Promise<MeshTelemetry>;
    /** Each fixture's records (name, version, capabilities, programs, topics); default true. */
    details?: boolean;
    readMember?: (node: number) => Promise<MeshMemberInfo>;
  } = {},
): Promise<Record<string, unknown>> {
  const bridge = mesh ? mesh.summary() : null;
  const g = await pickGateway(hub, gateway);
  const state = await g.session.run(() => g.session.client.getMeshTopology());
  const bridgeNode = bridge?.available && bridge.phase === "member" ? bridge.node : undefined;
  const members = (state.members ?? []).map((m) => ({
    node: m.node,
    kind: m.firmware === BRIDGE_FIRMWARE || m.node === bridgeNode ? "bridge" : "fixture",
    ...(m.firmware ? { firmware: hex32(m.firmware) } : {}),
    ...(poseView(m.pose) ? { pose: poseView(m.pose) } : {}),
    ...(m.rssi ? { rssi: m.rssi } : {}),
    seen_ms_ago: m.seenMsAgo ?? 0,
    ...(m.fps !== undefined ? { fps: m.fps } : {}),
    sync: m.sync ?? 0,
    hops: m.hops ?? 0,
    neighbours: (m.neighbours ?? []).map((n) => ({ node: n.node, rssi: n.rssi ?? 0, ...(n.txOkPct !== undefined ? { tx_ok_pct: n.txOkPct } : {}), ...(n.rangeM !== undefined ? { range_m: n.rangeM } : {}) })),
  })) as Record<string, unknown>[];
  // Each fixture's health (#1424): read one after the other through the gateway, behind
  // its controls (a busy gateway is waited out, up to the read's budget).
  if (opts.telemetry) {
    const client = g.session.client as unknown as Parameters<typeof getMeshTelemetry>[0] & { welcome?: unknown };
    const can = deviceHasLog(client.welcome as never);
    const read = opts.readTelemetry ?? ((node: number, source: number) => g.session.run(() => getMeshTelemetry(client, node, { source })));
    for (const m of members) {
      if (m["kind"] !== "fixture") continue;
      if (!can) {
        m["telemetry"] = { error: "the gateway's firmware can't read members' telemetry" };
        continue;
      }
      try {
        const t = await read(m["node"] as number, 0);
        m["telemetry"] = t.p4 ? { c6: t, p4: await read(m["node"] as number, 1).catch((e: Error) => ({ error: e.message })) } : t;
      } catch (e) {
        m["telemetry"] = { error: (e as Error).message };
      }
    }
  }
  // What each fixture is and runs (feature mesh_topics): read one after the other through
  // the gateway, a few pages each; the gateway's own too.
  let gatewayInfo: Record<string, unknown> | undefined;
  if (opts.details ?? true) {
    const read = memberReader(g, opts.readMember);
    if (!read) {
      gatewayInfo = { error: "the gateway's firmware can't read members' names, programs and topics (it needs mesh_topics)" };
    } else {
      gatewayInfo = await read(0).then(memberDetails, (e: Error) => ({ error: e.message }));
      for (const m of members) {
        if (m["kind"] !== "fixture") continue;
        Object.assign(m, await read(m["node"] as number).then(memberDetails, (e: Error) => ({ details_error: e.message })));
      }
    }
  }
  return {
    gateway: g.name,
    ...(gatewayInfo ? { gateway_info: gatewayInfo } : {}),
    mesh_id: state.meshId ?? 0,
    gateway_node: state.node ?? 0,
    admin_key: !!state.adminKey,
    sync: state.sync ?? 0,
    gateway_neighbours: (state.neighbours ?? []).map((n) => ({ node: n.node, rssi: n.rssi ?? 0, ...(n.txOkPct !== undefined ? { tx_ok_pct: n.txOkPct } : {}) })),
    members,
    pending: (state.pending ?? []).map((p) => ({ node: p.node, kind: p.firmware === BRIDGE_FIRMWARE ? "bridge" : "fixture" })),
    // The gateway runs its mesh short of memory (many LEDs; MeshState.listen state 7): it
    // stays in the mesh, but a phone and the app connected together may not reach it.
    ...(state.listen?.state === 7
      ? { gateway_low_memory: { free: state.listen.free ?? 0, floor: state.listen.needs ?? 0, leds: state.listen.leds ?? 0, max_leds: state.listen.maxLeds ?? 0 } }
      : {}),
    ...(bridge ? { bridge } : {}),
  };
}

function hex32(v: number): string {
  return (v >>> 0).toString(16).padStart(8, "0");
}

function poseView(p: { room?: string; translation?: number[]; rotation?: number[] } | undefined): Record<string, unknown> | undefined {
  if (!p || (!p.room && !p.translation?.length && !p.rotation?.length)) return undefined;
  return {
    ...(p.room ? { room: p.room } : {}),
    ...(p.translation?.length ? { position_m: p.translation } : {}),
    ...(p.rotation?.length ? { rotation_xyzw: p.rotation } : {}),
  };
}

type Gateway = Awaited<ReturnType<typeof pickGateway>>;

/** Reads one member's records through `g` (node 0: the gateway itself); null when the
 * gateway's firmware has no member records. */
function memberReader(g: Gateway, override?: (node: number) => Promise<MeshMemberInfo>): ((node: number) => Promise<MeshMemberInfo>) | null {
  if (override) return override;
  const features = ((g.session.client.welcome as unknown as { features?: string[] } | null)?.features ?? []) as string[];
  if (!features.includes(MESH_TOPICS_FEATURE)) return null;
  const client = g.session.client as unknown as Parameters<typeof getMeshMember>[0];
  return (node) => g.session.run(() => getMeshMember(client, node));
}

/** A topic's origin, as a tool says it. */
function originView(o: number): number | "local" | "control" {
  return o === 0 ? "local" : o === ORIGIN_CONTROL ? "control" : o;
}

/** get_mesh's view of a member's records. */
export function memberDetails(i: MeshMemberInfo): Record<string, unknown> {
  const pub = i.topics.filter((t) => t.role === "publishes").map((t) => t.name);
  const sub = i.topics.filter((t) => t.role === "subscribed").map((t) => t.name);
  const heard = i.topics.filter((t) => t.role === "heard").map((t) => t.name);
  return {
    name: i.name,
    version: i.version,
    leds: i.leds,
    capabilities: i.caps,
    programs: i.programs.map((p) => ({
      slot: p.slot,
      id: p.id,
      hash: hex32(p.hash),
      ...(p.slot !== "driver" ? { renders: p.renders, ...(p.slot === "deck_b" || p.mix > 0 ? { mix: +p.mix.toFixed(2) } : {}) } : {}),
    })),
    topics: {
      ...(pub.length ? { publishes: pub } : {}),
      ...(sub.length ? { subscribes: sub } : {}),
      ...(heard.length ? { hears: heard } : {}),
      ...(i.publisher ? { publish: { hz: i.publisher.hz, scope: i.publisher.meshScope ? "mesh" : "neighbours", ...(i.publisher.prefix ? { prefix: i.publisher.prefix } : {}) } } : {}),
    },
  };
}

/** One topic as list_topics shows it: who publishes it, who binds it, who hears it. */
export interface TopicView {
  name: string;
  publishers: Record<string, unknown>[];
  subscribers: Record<string, unknown>[];
  heard_at: Record<string, unknown>[];
}

/** The topics on a mesh from its members' records: per topic, its publishers (rate,
 * scope), the members whose effects bind it (deck, effect) and where it is heard (rate,
 * loss, latency). Pure (list_topics' core; tests feed it records). */
export function topicGraph(infos: { node: number; info: MeshMemberInfo }[]): { topics: TopicView[]; publishers: Record<string, unknown>[] } {
  const byName = new Map<string, TopicView>();
  const nameOf = new Map(infos.map((x) => [x.node, x.info.name || `node ${x.node.toString(16).padStart(4, "0")}`]));
  const topic = (n: string): TopicView => {
    let t = byName.get(n);
    if (!t) byName.set(n, (t = { name: n, publishers: [], subscribers: [], heard_at: [] }));
    return t;
  };
  const age = (t: MemberTopic) => (t.ageMs === null ? {} : { age_ms: t.ageMs });
  const publishers: Record<string, unknown>[] = [];
  for (const { node, info } of infos) {
    const who = { node, name: nameOf.get(node) };
    if (info.publisher && (info.publisher.hz > 0 || info.topics.some((t) => t.role === "publishes"))) {
      publishers.push({
        ...who,
        hz: info.publisher.hz,
        scope: info.publisher.meshScope ? "mesh" : "neighbours",
        ...(info.publisher.prefix ? { prefix: info.publisher.prefix } : {}),
        ...(info.publisher.synthetic ? { synthetic: true } : {}),
        sent: info.publisher.sent,
        ...(info.publisher.refused ? { refused: info.publisher.refused } : {}),
      });
    }
    for (const t of info.topics) {
      if (t.role === "publishes") {
        topic(t.name).publishers.push({ ...who, width: t.width, rate_hz: t.rateHz, scope: t.meshScope ? "mesh" : "neighbours", ...age(t) });
      } else if (t.role === "subscribed") {
        const effects = info.programs.filter((p) => t.decks.includes(p.slot === "deck_a" ? "A" : p.slot === "deck_b" ? "B" : ("-" as never))).map((p) => p.id);
        const o = originView(t.origin);
        topic(t.name).subscribers.push({ ...who, decks: t.decks, effects, width: t.width, ...(t.ageMs === null ? { value: "none yet (the effect's default)" } : { from: typeof o === "number" ? (nameOf.get(o) ?? o) : o, ...age(t) }) });
      } else {
        const from = t.origin;
        topic(t.name).heard_at.push({
          ...who,
          from: nameOf.get(from) ?? from,
          rate_hz: t.rateHz,
          ...(t.lost ? { lost: t.lost } : {}),
          ...(t.latencyP50Ms !== null ? { latency_p50_ms: t.latencyP50Ms } : {}),
          ...age(t),
        });
      }
    }
  }
  const topics = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  return { topics, publishers };
}

/** list_topics: every fixture's records through the gateway, as a topic graph. */
export async function meshTopics(
  hub: Hub,
  gateway?: string,
  opts: { readMember?: (node: number) => Promise<MeshMemberInfo> } = {},
): Promise<Record<string, unknown>> {
  const g = await pickGateway(hub, gateway);
  const read = memberReader(g, opts.readMember);
  if (!read) throw new ToolError(`the gateway ${g.name}'s firmware can't list topics (it needs mesh_topics; update_firmware)`);
  const state = await g.session.run(() => g.session.client.getMeshTopology());
  const nodes = [0, ...(state.members ?? []).filter((m) => (m.firmware ?? 0) >>> 0 !== BRIDGE_FIRMWARE).map((m) => m.node)];
  const infos: { node: number; info: MeshMemberInfo }[] = [];
  const unreadable: Record<string, unknown>[] = [];
  for (const n of nodes) {
    try {
      infos.push({ node: n === 0 ? (state.node ?? 0) : n, info: await read(n) });
    } catch (e) {
      unreadable.push({ node: n === 0 ? (state.node ?? 0) : n, error: (e as Error).message });
    }
  }
  const graph = topicGraph(infos);
  return { gateway: g.name, ...graph, ...(unreadable.length ? { unreadable } : {}) };
}

/** What mesh_send relays: the firmware's relay list (members dispatch these), less the arms
 * with their own path (an effect, driver or module share; a catch-up's state). */
export const MESH_SEND_TYPES: readonly string[] = [...MESH_FIRMWARE_RELAYED.keys()].filter((t) => !MESH_SEND_OWN_PATH.has(t));

/** A gateway this bridge may command: on a mesh with an admin key the connection is
 * unlocked with a grant it signs as a delegate (refused without a delegation); a dev mesh's
 * session is open already (get_mesh). */
export async function commandGateway(hub: Hub, mesh: BridgeMesh | null, gateway?: string): Promise<Gateway> {
  const g = await pickGateway(hub, gateway);
  const s = g.session;
  const meshId = (g.state.meshId ?? 0) >>> 0;
  // `gateway`: this connection already holds the gateway session (a live grant, or a dev
  // mesh's envelope trust opened by get_mesh).
  if (g.state.adminKey && !g.state.gateway) {
    const k = mesh ? await mesh.delegateFor(meshId) : null;
    if (!k) throw new ToolError("this mesh has an admin key: the bridge needs the app's permission (a delegation) to control it");
    await s.run(() => unlockFixture(s.client, k.signer, meshId, g.state, { delegation: k.delegation }));
  }
  return g;
}

/** A member's publish rate until told otherwise (splanc_mesh::topic::DEFAULT_HZ). */
export const TOPIC_DEFAULT_HZ = 20;

/** Topic names the firmware takes: [a-z0-9_/], 1..23 bytes (uniform_pool.rs topic_name_ok). */
export const TOPIC_NAME_RE = /^[a-z0-9_/]{1,23}$/;

/** The set_topic publish_topic sends (proto SetTopic). */
export function setTopicMessage(a: {
  name?: string | undefined;
  values?: number[] | undefined;
  hz?: number | undefined;
  scope?: "neighbours" | "mesh" | undefined;
  prefix?: string | undefined;
}): { type: "set_topic" } & Record<string, unknown> {
  const publish = a.hz !== undefined || a.scope !== undefined || a.prefix !== undefined;
  if (!a.values?.length && !publish) throw new ToolError("pass values (set the topic) and/or hz / scope / prefix (how members publish)");
  if (a.values?.length && !a.name) throw new ToolError("values need the topic's name");
  if (a.name !== undefined && !TOPIC_NAME_RE.test(a.name)) throw new ToolError(`bad topic name "${a.name}": [a-z0-9_/], 1-23 bytes`);
  if (a.values && (a.values.length > 16 || a.values.some((v) => !Number.isFinite(v)))) throw new ToolError("values: 1-16 finite numbers");
  if (a.prefix !== undefined && !/^[a-z0-9_/]{0,11}$/.test(a.prefix)) throw new ToolError(`bad prefix "${a.prefix}": [a-z0-9_/], at most 11 bytes`);
  return {
    type: "set_topic",
    ...(a.name ? { name: a.name } : {}),
    ...(a.values?.length ? { values: a.values } : {}),
    // The settings replace each other whole: one not given goes back to its default.
    ...(publish ? { publish: { set: true, hz: a.hz ?? TOPIC_DEFAULT_HZ, meshScope: a.scope === "mesh", prefix: a.prefix ?? "" } } : {}),
  };
}

/** Relay one ClientMessage to the mesh through a LAN gateway. On a mesh with an admin key
 * the gateway is unlocked with a grant this bridge signs as a delegate (refused without a
 * delegation); on a dev mesh get_mesh opened the session already. */
export async function meshRelay(
  hub: Hub,
  mesh: BridgeMesh | null,
  msg: { type: string } & Record<string, unknown>,
  opts: {
    gateway?: string;
    nodes?: number[];
    group?: number;
    leadMs?: number;
    timeoutMs?: number;
    /** With `nodes`: the gateway applies it only if its own node is named (mesh_send's
     * gateway always applies it too). */
    onlyNodes?: boolean;
  } = {},
): Promise<MeshResultInfo & { gateway: string; gateway_applied?: boolean }> {
  if (!MESH_SEND_TYPES.includes(msg.type)) {
    const own = MESH_SEND_OWN_PATH.has(msg.type) ? ` (${msg.type} has its own tool: deploy_effect, deploy_driver or crossfade_to)` : "";
    throw new ToolError(`${msg.type} cannot be sent over the mesh${own}; allowed: ${MESH_SEND_TYPES.join(", ")}`);
  }
  const g = await commandGateway(hub, mesh, opts.gateway);
  const s = g.session;
  let nodes = opts.nodes;
  let skipGateway = false;
  if (opts.onlyNodes && nodes?.length) {
    const own = (g.state.node ?? 0) >>> 0;
    const named = nodes.includes(own);
    nodes = nodes.filter((n) => n !== own);
    skipGateway = !named;
    if (nodes.length === 0) {
      // The gateway alone: directly (an empty node list would mean every member).
      if (msg.type !== "set_topic") {
        throw new ToolError(`only the gateway's own node was named: send ${msg.type} to it directly`);
      }
      const { type: _t, ...body } = msg;
      if (!s.client.setTopic(body as never)) throw new ToolError(`the gateway ${g.name} is not connected`);
      return { gateway: g.name, gateway_applied: true, members: [] } as MeshResultInfo & { gateway: string; gateway_applied: boolean };
    }
  }
  const r = await s.run(() =>
    s.client.meshSend(msg as never, {
      ...(nodes ? { nodes } : {}),
      ...(skipGateway ? { skipGateway: true } : {}),
      ...(opts.group ? { group: opts.group } : {}),
      // A message that carries its own instant (applyAtMs) is left alone (lead 0).
      ...(opts.leadMs !== undefined ? { leadMs: opts.leadMs } : { leadMs: msg["applyAtMs"] !== undefined ? 0 : 150 }),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    }),
  );
  const err = meshResultError(r);
  if (err) throw new ToolError(`the mesh gateway ${g.name}: ${err}`);
  return { ...r, gateway: g.name, ...(opts.onlyNodes && opts.nodes?.length ? { gateway_applied: !skipGateway } : {}) };
}
