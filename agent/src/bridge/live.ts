/**
 * The live multiplexer (docs/design/live-vj-relay.md): app sessions (the Splanc
 * PWA, via the relay or directly on the LAN) drive every player through the
 * bridge's ONE /ws session per player — the device serves one TLS session at a
 * time, so the bridge is the only thing that talks to it.
 *
 * - Continuous controls (`c`: uniforms, crossfade, brightness, keypoint morphs)
 *   are coalesced per player: the latest value of each control is kept, and a
 *   flush loop sends at most one frame per `minGapMs` per player, through the
 *   session's serialized queue (so they interleave safely with agents' MCP calls).
 *   Nothing is acknowledged (acks would be billed relay messages); failures come
 *   back as rate-limited `err` messages.
 * - Queries (`q`) fan out with Hub.each and answer once, per player.
 * - Arbitration: last writer wins, unless a client holds a player's Show Mode
 *   lock; then every other writer (other live clients AND MCP agents, via
 *   DeviceSession.liveLock) is refused with the holder's name. A lock survives
 *   its holder's disconnect for `lockGraceMs` (a phone switching networks).
 * - Yielding (Dec 5 show postmortem, fix 3): an attached app does NOT keep every
 *   player's session open. A C6 lamp serves one Wi-Fi client, and a bridge that held
 *   every lamp for as long as any app was attached left the lamps the app wasn't
 *   using busy for everyone else. A player's session is kept only while it is used:
 *   controls and queries are activity, the hub releases it after its idle period
 *   (hub.ts IDLE_RELEASE_MS), and the next control reopens it (one TLS handshake).
 *   A Show Mode lock is an explicit claim, so a locked player's session is kept
 *   (DeviceSession.keepReason) AND kept busy on the lamp: a quiet locked session gets a
 *   get_status every LOCK_KEEPALIVE_MS (10 s), because the firmware hands a session
 *   with no client message for 15 s to a newcomer and heartbeat pings don't count.
 *   Nothing re-dials a player the app isn't using.
 */

import {
  LIVE_FEATURES,
  LIVE_VERSION,
  TICK_LAN_MS,
  TICK_RELAY_MS,
  type AppMsg,
  type ControlMsg,
  type HelloMsg,
  type LanInfo,
  type LivePlayer,
  type LiveReach,
  type PlayerFrame,
  type PerPlayer,
  type QueryMsg,
  type UniformInput,
} from "../../../web/src/net/liveProtocol";
import { profileForMap } from "../../../web/src/capture/captureProfile";
import { decodeClient, encodeClient, type UniformValueFlat } from "../../../web/src/net/proto";
import { IDLE_RELEASE_MS, type Hub, type PlayerResult } from "../hub";
import type { PlayerRecord } from "../registry";
import { LOCK_KEEPALIVE_MS, ToolError, type DeviceSession } from "../session";
import { currentByName, describe, parseManifest, resolve, type ManifestUniform } from "../uniforms";
import { fromHex, toHex } from "../../../web/src/net/meshKeys";
import type { BridgeMesh } from "./mesh";
import { FrameMux, type FrameOwner } from "./frames";
import { controlKey, HeldMoves, HOLD_MS, type Control, type Held, type Move } from "./heldMoves";

/** One app connection, whichever path it came by. */
export interface LiveConn {
  readonly id: string;
  readonly via: "relay" | "lan";
  /** The credential's label (relay) or the ticket's (LAN). */
  readonly label: string;
  /** The relay grant the credential belongs to (LAN tickets carry their minting grant). */
  readonly grant: string;
  /** A LAN connection is bound to the client id its ticket was minted for. */
  readonly clientId?: string;
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

/** Mints LAN tickets for clients connected via the relay (liveLan.ts). */
export interface TicketMinter {
  mint(clientId: string, label: string, grant: string): string;
  revokeGrants(grants: string[]): void;
}

export interface LiveMuxOptions {
  hub: Hub;
  bridgeId: () => string;
  /** The bridge's software version, for the app. */
  version?: string;
  /** The direct LAN endpoint, when enabled. */
  lan?: () => LanInfo | null;
  tickets?: TicketMinter;
  log?: (...a: unknown[]) => void;
  /** Minimum gap between two control flushes to one player (default 16 ms). */
  minGapMs?: number;
  /** Player-list poll (default 2 s): pushes `players` when it changed. */
  pollMs?: number;
  /** A lock outlives its holder's disconnect this long (default 30 s). */
  lockGraceMs?: number;
  /** Re-dial a player whose session has been down this long (default 20 s), if an app is
   * using it. */
  reopenAfterMs?: number;
  /** A locked player's session gets a real request (get_status) after this much
   * silence, so the firmware never sees it idle (default LOCK_KEEPALIVE_MS, 10 s). */
  lockKeepaliveMs?: number;
  /** A player counts as in use this long after an app's last control or query for it
   * (default: the hub's idle release, IDLE_RELEASE_MS). */
  useWindowMs?: number;
  /** The bridge's own mesh membership (pimesh; bridge/mesh.ts): the `mesh` query and the
   * welcome's `mesh`. */
  mesh?: BridgeMesh;
  /** The clock of the live controls (tests): their pacing, how long a move is kept, and the
   * error rate limit. Default: Date.now and setTimeout. */
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => void;
  /** What became of each move of a control (tests): each ends once, except one
   * that a newer move replaced before it left the bridge. */
  onMoveEnd?: (player: string, control: Control, value: unknown, how: MoveEnd) => void;
}

interface ConnState {
  conn: LiveConn;
  clientId: string;
  name: string;
  hello: boolean;
  lastPlayers: string;
  /** (player|code) -> last time this error was sent. */
  errAt: Map<string, number>;
  /** Its lamp-frame channels (bridge/frames.ts), and frames for it waiting to go together. */
  frames: FrameOwner;
  outbox: PlayerFrame[];
}

interface Pending {
  u: Map<number, Map<string, Move<ConnState>>>;
  xf?: Move<ConnState>;
  bri?: Move<ConnState>;
  kb?: { w: Record<string, number>; seconds: number; deck: number };
  owner: ConnState | null;
}

interface PlayerQueue {
  pending: Pending;
  flushing: boolean;
  last: number;
  /** The last moves made while the player was away (heldMoves.ts). */
  held: HeldMoves<ConnState, Seen>;
  expiryArmed: boolean;
}

/** The player as the bridge knew it when a move was kept: an effect changed since means the
 * move was about another one. */
interface Seen {
  session: DeviceSession | null;
  gen: number;
  /** Per deck. */
  manifests: (CachedManifest | undefined)[];
}
type HeldMove = Held<ConnState, Seen>;

/** How a move ended: on the lamp; refused with an error; the lamp stayed away; or a newer
 * value, someone's Show Mode lock or another effect came first. */
export type MoveEnd = "sent" | "refused" | "offline" | "newer" | "locked" | "effect";

/** Writes that decide a control anew. */
const OVERWRITES = new Set(["set_brightness", "set_crossfade", "set_uniforms", "blend_keypoints"]);

const sameEffect = (a: CachedManifest, b: CachedManifest): boolean =>
  a.effectId === b.effectId && (a.unavailable || b.unavailable || JSON.stringify(a.uniforms) === JSON.stringify(b.uniforms));

/** The slots `name`'s value goes to (none when the effect has no such control). */
function writes(m: CachedManifest, name: string, value: unknown): number[] {
  try {
    return resolve(m.uniforms, { [name]: value as UniformInput }).map((v) => v.slot);
  } catch {
    return [];
  }
}

interface Lock {
  clientId: string;
  by: string;
  key: object;
  /** Set while the holder is disconnected: released at this time (ms). */
  until?: number;
}

interface CachedManifest {
  gen: number;
  welcome: unknown;
  effectId: string;
  uniforms: ManifestUniform[];
  /** The lamp's firmware can't list them (#2368). */
  unavailable: boolean;
}

const NO_LOCK = {};
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
/** Frames for one app go together at most this often (each message costs at the relay). */
const FRAMES_EVERY_MS = 8;
/** One message to an app carries at most about this much. */
const FRAMES_MAX_CHARS = 128 * 1024;
/** An `err` for the same player + code at most this often per connection. */
const ERR_EVERY_MS = 1000;

/** A player the bridge heard from (manifest / TCP / mDNS) this recently counts as
 * `seen` in the live player list; older than that it is `unknown`. */
export const REACH_FRESH_MS = 5 * 60_000;
/** Re-confirm the players' reachability on an app's hello at most this often. */
const REACH_RECHECK_MS = 60_000;

/** The live player list's reachability for one player (pure; unit-tested). `connected`
 * is the hub's view (session up, heartbeat alive), which wins over the registry. */
export function playerReach(
  rec: Pick<PlayerRecord, "checked" | "lastSeen" | "manifestError">,
  connected: boolean,
  now: number,
): { reach: LiveReach; reach_error?: string } {
  if (connected) return { reach: "connected" };
  if (rec.checked === "unreachable") return { reach: "unreachable", ...(rec.manifestError ? { reach_error: rec.manifestError } : {}) };
  // A session that is open but down (reconnecting), or one released on purpose:
  // the last contact decides.
  if (rec.checked && rec.checked !== "cached" && rec.lastSeen > 0 && now - rec.lastSeen <= REACH_FRESH_MS) return { reach: "seen" };
  return { reach: "unknown" };
}

const emptyPending = (): Pending => ({ u: new Map(), owner: null });
const isEmpty = (p: Pending) => p.u.size === 0 && !p.xf && !p.bri && !p.kb;

export class LiveMux {
  private readonly conns = new Map<string, ConnState>();
  private readonly locks = new Map<string, Lock>();
  private readonly queues = new Map<string, PlayerQueue>();
  private readonly manifests = new Map<string, CachedManifest>();
  private readonly downSince = new Map<string, number>();
  /** Sessions whose fps_state we forward (re-subscribed when a session is re-dialed). */
  private readonly fpsWatched = new WeakSet<DeviceSession>();
  /** Sessions whose reconnects and writes we follow (watch). */
  private readonly watched = new WeakSet<DeviceSession>();
  private readonly reopening = new Set<string>();
  /** When an app last controlled or queried each player (Date.now()): see inUse. */
  private readonly usedAt = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private reachCheckedAt = -Infinity;

  /** An app attached: confirm who is actually there (the hub's cheap TCP check of
   * cache-only records, and sessions that died since), at most once a minute, so the
   * player list's `reach` is real rather than remembered. The poll pushes the change. */
  private recheckReach(): void {
    const t = Date.now();
    if (t - this.reachCheckedAt < REACH_RECHECK_MS) return;
    this.reachCheckedAt = t;
    void Promise.resolve()
      .then(() => this.hub.players())
      .then(() => {
        for (const c of this.conns.values()) this.pushPlayers(c);
      })
      .catch(() => undefined);
  }
  private readonly log: (...a: unknown[]) => void;
  private readonly hub: Hub;
  private readonly frames: FrameMux;

  /** Frames flushed to players (tests and the design doc's numbers). */
  readonly stats = { controls: 0, flushes: 0, uniformsSent: 0 };

  constructor(private readonly opts: LiveMuxOptions) {
    this.hub = opts.hub;
    this.log = opts.log ?? (() => undefined);
    this.frames = new FrameMux(this.hub, {}, this.log);
  }

  /** Live connections now (the status file's `live.clients`). */
  get clients(): number {
    return this.conns.size;
  }

  /** The grants with a live connection open now (the status file's paired clients). */
  get grants(): Set<string> {
    return new Set([...this.conns.values()].map((c) => c.conn.grant));
  }

  // -- connections -----------------------------------------------------------------------

  attach(conn: LiveConn): void {
    const old = this.conns.get(conn.id);
    if (old) {
      old.conn.close(1000, "replaced");
      this.frames.shutAll(old.frames);
    }
    const cs: ConnState = {
      conn,
      clientId: conn.clientId ?? conn.id,
      name: conn.label,
      hello: false,
      lastPlayers: "",
      errAt: new Map(),
      outbox: [],
      frames: {
        frame: (f) => this.queueFrame(cs, f),
        shut: (ch, code, reason) => {
          this.flushFrames(cs);
          this.send(cs, { t: "shut", ch, code, reason });
        },
        lockedBy: (pid) => this.lockedOut(pid, cs)?.by ?? null,
        used: (pid) => this.noteUse([pid]),
      },
    };
    this.conns.set(conn.id, cs);
    this.log(`live: ${conn.via} session ${conn.id.slice(0, 8)} opened (${conn.label})`);
    if (!this.timer) {
      this.timer = setInterval(() => void this.poll(), this.opts.pollMs ?? 2000);
      this.timer.unref?.();
    }
  }

  detach(id: string): void {
    const cs = this.conns.get(id);
    if (!cs) return;
    this.conns.delete(id);
    this.frames.shutAll(cs.frames);
    this.log(`live: session ${id.slice(0, 8)} closed`);
    const still = [...this.conns.values()].some((c) => c.clientId === cs.clientId);
    if (!still) {
      for (const l of this.locks.values()) if (l.clientId === cs.clientId) l.until = Date.now() + (this.opts.lockGraceMs ?? 30_000);
    }
    if (this.conns.size === 0 && this.locks.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Close every connection whose grant was revoked ("*" = all) and drop their tickets. */
  revoke(grants: string[]): void {
    const all = grants.includes("*");
    for (const cs of [...this.conns.values()]) {
      if (all || grants.includes(cs.conn.grant)) {
        cs.conn.close(4003, "credential revoked");
        this.detach(cs.conn.id);
      }
    }
    // Also of an app that had gone already.
    for (const q of this.queues.values()) q.held.take((h) => all || grants.includes(h.by.conn.grant));
    this.opts.tickets?.revokeGrants(grants);
  }

  /** Drop the connections that came by one path (the relay link went down). */
  detachVia(via: "relay" | "lan"): void {
    for (const cs of [...this.conns.values()]) if (cs.conn.via === via) this.detach(cs.conn.id);
  }

  close(): void {
    for (const cs of [...this.conns.values()]) {
      cs.conn.close(1001, "bridge stopping");
      this.detach(cs.conn.id);
    }
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const [pid] of this.locks) this.unlock(pid);
    for (const q of this.queues.values()) q.held.take(() => true);
  }

  /** One text message from a connection. */
  async message(id: string, text: string): Promise<void> {
    const cs = this.conns.get(id);
    if (!cs) return;
    let m: AppMsg;
    try {
      m = JSON.parse(text) as AppMsg;
    } catch {
      this.err(cs, "bad_message", "expected one JSON object per message");
      return;
    }
    if (m.t === "ping") {
      this.send(cs, { t: "pong", id: m.id });
      return;
    }
    if (m.t === "hello") {
      this.hello(cs, m);
      return;
    }
    if (!cs.hello) {
      this.err(cs, "no_hello", "send hello first");
      return;
    }
    if (m.t === "c") {
      await this.control(cs, m);
      return;
    }
    if (m.t === "f") {
      for (const f of Array.isArray(m.f) ? m.f : []) this.frames.push(cs.frames, f);
      return;
    }
    if (m.t === "open") {
      this.frames.open(cs.frames, m.ch, m.to);
      return;
    }
    if (m.t === "shut") {
      this.frames.shut(cs.frames, m.ch);
      return;
    }
    if (m.t === "q") {
      let reply: Record<string, unknown>;
      try {
        reply = { t: "r", id: m.id, ok: true, ...(await this.query(cs, m)) };
      } catch (e) {
        reply = { t: "r", id: m.id, ok: false, error: (e as Error).message };
      }
      this.send(cs, reply);
      return;
    }
    this.err(cs, "bad_message", `unknown message type ${JSON.stringify((m as { t?: unknown }).t)}`);
  }

  private queueFrame(cs: ConnState, f: PlayerFrame): void {
    cs.outbox.push(f);
    if (cs.outbox.length === 1) setTimeout(() => this.flushFrames(cs), FRAMES_EVERY_MS);
  }

  private flushFrames(cs: ConnState): void {
    let batch: PlayerFrame[] = [];
    let size = 0;
    for (const f of cs.outbox.splice(0)) {
      if (batch.length && size + f.d.length > FRAMES_MAX_CHARS) {
        this.send(cs, { t: "f", f: batch });
        batch = [];
        size = 0;
      }
      batch.push(f);
      size += f.d.length;
    }
    if (batch.length) this.send(cs, { t: "f", f: batch });
  }

  private send(cs: ConnState, msg: unknown): void {
    try {
      cs.conn.send(JSON.stringify(msg));
    } catch {
      // gone: its close detaches it
    }
  }

  /** A rate-limited asynchronous error. */
  private err(cs: ConnState | null, code: string, message: string, player?: PlayerRecord): void {
    if (!cs) return;
    const k = `${player?.id ?? ""}|${code}`;
    const t = this.now();
    if (t - (cs.errAt.get(k) ?? -Infinity) < ERR_EVERY_MS) return;
    cs.errAt.set(k, t);
    this.send(cs, { t: "err", code, message, ...(player ? { player: player.id } : {}) });
  }

  private hello(cs: ConnState, m: HelloMsg): void {
    // A LAN ticket is bound to the client it was minted for.
    if (!cs.conn.clientId && typeof m.client_id === "string" && CLIENT_ID_RE.test(m.client_id)) cs.clientId = m.client_id;
    cs.name = (typeof m.name === "string" && m.name.trim() ? m.name.trim() : cs.conn.label).slice(0, 60);
    cs.hello = true;
    // Back within the grace period: the locks are this client's again.
    for (const l of this.locks.values()) if (l.clientId === cs.clientId) delete l.until;
    const lan = this.opts.lan?.() ?? null;
    const players = this.players(cs);
    cs.lastPlayers = JSON.stringify(players);
    this.send(cs, {
      t: "welcome",
      v: LIVE_VERSION,
      bridge: { id: this.opts.bridgeId(), ...(this.opts.version ? { version: this.opts.version } : {}) },
      via: cs.conn.via,
      lan,
      ...(lan && cs.conn.via === "relay" && this.opts.tickets
        ? { lan_token: this.opts.tickets.mint(cs.clientId, cs.name, cs.conn.grant) }
        : {}),
      players: players.players,
      rooms: players.rooms,
      tick_ms: cs.conn.via === "lan" ? TICK_LAN_MS : TICK_RELAY_MS,
      frames: 1,
      ...(this.opts.mesh ? { mesh: this.opts.mesh.summary() } : {}),
    });
    if (!this.hub.registry.list().length) void this.hub.ready().catch(() => undefined);
    this.recheckReach();
  }

  // -- the player list -----------------------------------------------------------------

  private players(cs: ConnState): { players: LivePlayer[]; rooms: Record<string, string[]> } {
    const now = Date.now();
    const players = this.hub.registry.list().map((p): LivePlayer => {
      const s = this.hub.openSession(p.id);
      const lock = this.locks.get(p.id);
      const feats = s ? [...s.features()].filter((f) => LIVE_FEATURES.includes(f)).sort() : [];
      const room = this.hub.roomOf(p.id);
      if (s) this.watchFps(s, p);
      const st = s?.fpsState;
      // An idle-released session is still this player's, reopened by the next control: the
      // app shows it as connected (the bridge only stopped holding its one Wi-Fi slot).
      const connected = this.hub.isConnected(p.id) || s?.released === "idle";
      const reach = playerReach(p, connected, now);
      const fps = s && (st || s.renderFps > 0)
        ? {
            current: st?.currentFps || s.renderFps,
            target: st?.targetFps ?? 0,
            auto: st?.auto ?? true,
            lagging: st?.lagging ?? false,
            achieved: st?.achievedFps ?? 0,
          }
        : null;
      return {
        id: p.id,
        name: p.name,
        host: p.host,
        // The hub's view: a session whose heartbeat declared it dead is not connected,
        // even before its socket notices.
        connected,
        ...(s?.released === "idle" ? { idle: true as const } : {}),
        ...reach,
        ...(p.trust?.kind === "changed" ? { new_identity: true as const } : {}),
        ...(p.lastSeen > 0 ? { last_seen: p.lastSeen } : {}),
        ...(p.fw || s?.client.welcome?.fwVersion ? { fw: s?.client.welcome?.fwVersion || p.fw } : {}),
        features: feats,
        ...(room ? { room } : {}),
        lock: lock ? { by: lock.by, mine: lock.clientId === cs.clientId } : null,
        effect: this.manifests.get(`${p.id}:0`)?.effectId || null,
        ...(fps ? { fps } : {}),
      };
    });
    return { players, rooms: { ...this.hub.config.groups } };
  }

  /** Forward this session's fps_state: the effect starting/stopping to lag (it runs
   * below the floor / pinned rate, still playing) goes to every app at once; any
   * change also refreshes the player lists (coalesced by the 2 s poll's change
   * check, so autoscaler steps cost one message each). */
  private watchFps(s: DeviceSession, p: PlayerRecord): void {
    if (this.fpsWatched.has(s)) return;
    this.fpsWatched.add(s);
    let wasLagging = false;
    s.onFps((st) => {
      if (st.lagging !== wasLagging) {
        wasLagging = st.lagging;
        for (const cs of this.conns.values()) {
          if (!cs.hello) continue;
          this.send(cs, {
            t: "fps",
            player: p.id,
            name: p.name,
            current_fps: st.currentFps,
            target_fps: st.targetFps,
            min_fps: st.minFps,
            auto: st.auto,
            lagging: st.lagging,
            achieved_fps: st.achievedFps,
          });
        }
      }
    });
  }

  /** Periodic: expire locks, re-dial dead sessions, push changed player lists. */
  private async poll(): Promise<void> {
    const t = Date.now();
    for (const [pid, l] of [...this.locks]) if (l.until !== undefined && l.until <= t) this.unlock(pid);
    this.syncLocks();
    this.keepLocksBusy();
    // No blanket hold on the players' sessions while an app is attached (see the header:
    // yielding). Only a player the app is using is re-dialed when its session drops.
    if (this.conns.size > 0) {
      for (const p of this.hub.registry.list()) {
        const s = this.hub.openSession(p.id);
        // Released on purpose (idle, or another client took it over): reopened by the next
        // call, never re-dialed here — that would take the player back from its new client.
        if (s?.released) continue;
        // Not in use (no recent control, no lock): let it go. Its next control reopens it.
        if (!this.inUse(p.id, t)) {
          this.downSince.delete(p.id);
          continue;
        }
        if (s?.client.isConnected) {
          this.downSince.delete(p.id);
          // Someone else dialed it again: moves still kept for it go out now.
          if (this.queues.get(p.id)?.held.size) void this.flush(p);
          continue;
        }
        if (!s) continue;
        const since = this.downSince.get(p.id) ?? t;
        this.downSince.set(p.id, since);
        if (t - since >= (this.opts.reopenAfterMs ?? 20_000) && !this.reopening.has(p.id)) {
          this.reopening.add(p.id);
          this.log(`live: ${p.name} has been unreachable ${Math.round((t - since) / 1000)} s; reconnecting`);
          void this.hub
            .reopen(p.id)
            .then(() => this.syncLocks())
            .catch(() => undefined)
            .finally(() => {
              this.reopening.delete(p.id);
              this.downSince.set(p.id, Date.now());
            });
        }
      }
    }
    for (const cs of this.conns.values()) this.pushPlayers(cs);
  }

  /** Show Mode locks keep their lamps' sessions busy on the firmware (see the header):
   * a locked session silent for lockKeepaliveMs gets one get_status (one at a time). */
  private readonly keepingBusy = new Set<DeviceSession>();
  private keepLocksBusy(): void {
    const every = this.opts.lockKeepaliveMs ?? LOCK_KEEPALIVE_MS;
    for (const pid of this.locks.keys()) {
      const s = this.hub.openSession(pid);
      if (!s || s.released || !s.client.isConnected || this.keepingBusy.has(s)) continue;
      if (s.idleMs < every) continue;
      this.keepingBusy.add(s);
      void s
        .keepBusy()
        .catch((e: Error) => this.log(`live: keeping ${pid}'s locked session busy failed: ${e.message}`))
        .finally(() => this.keepingBusy.delete(s));
    }
  }

  /** Is an app using this player: a Show Mode lock on it, or a control or query for it
   * within the hub's idle-release period? Only those are re-dialed when their session
   * drops; the rest are left to whoever else wants the lamp. */
  private inUse(pid: string, now = Date.now()): boolean {
    if (this.locks.has(pid)) return true;
    const at = this.usedAt.get(pid);
    return at !== undefined && now - at < this.useWindowMs();
  }

  private useWindowMs(): number {
    return this.opts.useWindowMs ?? IDLE_RELEASE_MS;
  }

  /** An app sent a control or query for these players just now. */
  private noteUse(ids: Iterable<string>): void {
    const t = Date.now();
    for (const id of ids) this.usedAt.set(id, t);
  }

  private pushPlayers(cs: ConnState, force = false): void {
    if (!cs.hello) return;
    const p = this.players(cs);
    const key = JSON.stringify(p);
    if (!force && key === cs.lastPlayers) return;
    cs.lastPlayers = key;
    this.send(cs, { t: "players", ...p });
  }

  // -- locks -----------------------------------------------------------------------------

  /** Mirror the locks onto the sessions (a re-dialed session starts unlocked). A held
   * lock also holds the lamp's own schedule (D-567): the session renews a
   * set_schedule{hold_s} lease while it is held, so no rule fires mid-show. */
  private syncLocks(): void {
    for (const p of this.hub.registry.list()) {
      const s = this.hub.openSession(p.id);
      if (!s) continue;
      const l = this.locks.get(p.id);
      s.liveLock = l ? { by: l.by, key: l.key } : null;
      s.syncScheduleHold(l !== undefined);
    }
  }

  private unlock(pid: string): void {
    this.locks.delete(pid);
    const s = this.hub.openSession(pid);
    if (s) {
      s.liveLock = null;
      s.syncScheduleHold(false);
    }
  }

  private keyFor(pid: string, cs: ConnState): object {
    const l = this.locks.get(pid);
    return l && l.clientId === cs.clientId ? l.key : NO_LOCK;
  }

  private lockedOut(pid: string, cs: ConnState): Lock | null {
    const l = this.locks.get(pid);
    return l && l.clientId !== cs.clientId ? l : null;
  }

  // -- controls ----------------------------------------------------------------------------

  private async control(cs: ConnState, m: ControlMsg): Promise<void> {
    const at = this.now();
    let targets: PlayerRecord[];
    try {
      targets = await this.hub.select(m.to);
    } catch (e) {
      this.err(cs, "bad_target", (e as Error).message);
      return;
    }
    this.stats.controls++;
    this.noteUse(targets.map((p) => p.id));
    for (const p of targets) {
      const l = this.lockedOut(p.id, cs);
      if (l) {
        this.err(cs, "locked", `${p.name} is locked by ${l.by} (Show Mode)`, p);
        continue;
      }
      const q = this.queue(p.id);
      const pend = q.pending;
      /** The newest move of a control: nothing older of it is kept. */
      const move = (control: Control, value: unknown, commit = false): Move<ConnState> => {
        const old = q.held.drop(control);
        if (old) this.ended(p, old, "newer");
        return { control, value, at, by: cs, commit };
      };
      if (m.u && typeof m.u === "object") {
        const deck = m.deck === 1 ? 1 : 0;
        const d = pend.u.get(deck) ?? new Map<string, Move<ConnState>>();
        for (const [name, v] of Object.entries(m.u)) d.set(name, move({ kind: "u", deck, name }, v, m.commit === true || d.get(name)?.commit === true));
        pend.u.set(deck, d);
      }
      if (m.xf && Number.isFinite(m.xf.pos)) pend.xf = move({ kind: "xf" }, { pos: clamp01(m.xf.pos), mode: m.xf.mode === 1 ? 1 : 0 });
      if (typeof m.bri === "number" && Number.isFinite(m.bri)) pend.bri = move({ kind: "bri" }, clamp01(m.bri));
      if (m.kb && m.kb.w && typeof m.kb.w === "object") {
        pend.kb = { w: m.kb.w, seconds: Number(m.kb.seconds) || 0, deck: m.kb.deck === 1 ? 1 : 0 };
      }
      pend.owner = cs;
      void this.flush(p);
    }
  }

  private queue(pid: string): PlayerQueue {
    let q = this.queues.get(pid);
    if (!q) {
      q = { pending: emptyPending(), flushing: false, last: 0, held: new HeldMoves(), expiryArmed: false };
      this.queues.set(pid, q);
    }
    return q;
  }

  /** Drain a player's pending controls: one frame per kind per flush, spaced by minGapMs.
   * Moves kept through a dropped connection go first, once, with whatever is newer. */
  private async flush(p: PlayerRecord): Promise<void> {
    const q = this.queue(p.id);
    if (q.flushing) return;
    q.flushing = true;
    try {
      while (!isEmpty(q.pending) || (q.held.size > 0 && this.isUp(p.id))) {
        // Never faster than the player renders (FUG-82 autoscaler: a C6 that dropped
        // to 25 fps gets a frame per 40 ms; more would only queue on its wss).
        const fps = this.hub.openSession(p.id)?.renderFps ?? 0;
        const gap = Math.max(this.opts.minGapMs ?? 16, fps > 0 ? 1000 / fps : 0);
        const wait = q.last + gap - this.now();
        if (wait > 0) await new Promise<void>((r) => this.schedule(r, wait));
        this.expireHeld(p, q);
        const pend = q.pending;
        q.pending = emptyPending();
        const owner = pend.owner;
        let s = this.hub.openSession(p.id);
        if (s?.released) {
          // Another client has used the lamp since: what was kept is older than that.
          this.dropHeld(p, q, () => true, "offline");
          if (isEmpty(pend)) continue;
          // Released while the app wasn't using it (idle, or another client took it over):
          // a control is a use, so reopen it now. The latest values wait meanwhile.
          try {
            s = await this.hub.session(p);
          } catch (e) {
            this.err(owner, "offline", `${p.name}: ${(e as Error).message}`, p);
            q.last = this.now();
            continue;
          }
        }
        if (!s || !s.client.isConnected) {
          this.keep(p, q, pend, s);
          if (pend.kb) this.offline(owner, p);
          q.last = this.now();
          continue;
        }
        const conn = s.client.welcome;
        this.watch(s, p);
        this.hub.markUsed(p.id);
        try {
          await this.sendMoves(s, p, q, pend);
          this.stats.flushes++;
        } catch (e) {
          if (s.client.welcome !== conn) {
            // The connection went: what wasn't confirmed waits for the next one.
            this.keep(p, q, pend, s);
            if (pend.kb) this.err(owner, "failed", `${p.name}: ${(e as Error).message}`, p);
          } else {
            const code = e instanceof ToolError ? "refused" : "failed";
            this.err(owner ?? q.held.list()[0]?.by ?? null, code, `${p.name}: ${(e as Error).message}`, p);
            for (const m of [...this.moves(pend), ...q.held.take(() => true)]) this.ended(p, m, "refused");
          }
        }
        q.last = this.now();
      }
    } finally {
      q.flushing = false;
    }
  }

  /** One pass over a connected player: the kept moves that still count and `pend`. What has
   * gone out is taken off both, so the caller knows what a dropped connection left over. */
  private async sendMoves(s: DeviceSession, p: PlayerRecord, q: PlayerQueue, pend: Pending): Promise<void> {
    const conn = s.client.welcome;
    /** The connection the values went out on is still there: they arrived. */
    const arrived = (): void => {
      if (s.client.welcome !== conn) throw new ToolError("the player connection is down");
    };
    // Someone else's lock, or another effect since: decided anew at sending, not when kept.
    const stillCounts = (h: HeldMove): boolean => {
      if (h.at + HOLD_MS <= this.now()) return this.dropHeld(p, q, (x) => x === h, "offline");
      if (this.lockedOut(p.id, h.by)) return this.dropHeld(p, q, (x) => x === h, "locked");
      if (h.control.kind !== "bri" && h.seen.session === s && h.seen.gen !== s.effectGen) return this.dropHeld(p, q, (x) => x === h, "effect");
      return true;
    };
    const key = (by: ConnState | null): object => (by ? this.keyFor(p.id, by) : NO_LOCK);
    const kept = (f: (h: HeldMove) => boolean): HeldMove[] => q.held.list().filter((h) => f(h) && stillCounts(h));
    /** It goes out now: a connection that drops from here on doesn't get it a third time. */
    const going = (h: HeldMove): Move<ConnState> => {
      q.held.drop(h.control);
      return { ...h, resent: true };
    };

    const decks = new Set([...pend.u.keys(), ...q.held.list().flatMap((h) => (h.control.kind === "u" ? [h.control.deck] : []))]);
    for (const deck of decks) {
      const ofDeck = (h: HeldMove): boolean => h.control.kind === "u" && h.control.deck === deck;
      if (!pend.u.get(deck)?.size && kept(ofDeck).length === 0) continue;
      const m = await this.manifest(s, p.id, deck);
      const vals = pend.u.get(deck) ?? new Map<string, Move<ConnState>>();
      pend.u.set(deck, vals);
      for (const h of kept(ofDeck)) {
        const name = (h.control as { name: string }).name;
        const was = h.seen.manifests[deck];
        if (was && !sameEffect(was, m)) {
          this.dropHeld(p, q, (x) => x === h, "effect");
        } else if (h.written.size && writes(m, name, h.value).some((slot) => h.written.has(slot))) {
          this.dropHeld(p, q, (x) => x === h, "newer");
        } else {
          vals.set(name, going(h));
        }
      }
      if (vals.size === 0) continue;
      const moves = [...vals.values()];
      if (m.unavailable) {
        this.err(moves.at(-1)!.by, "bad_uniform", `${p.name}: ${s.controlsUnavailable}`, p);
        pend.u.delete(deck);
        for (const v of moves) this.ended(p, v, "refused");
        continue;
      }
      const wire: UniformValueFlat[] = [];
      for (const [name, v] of vals) {
        const l = this.lockedOut(p.id, v.by);
        if (l) {
          this.err(v.by, "locked", `${p.name} is locked by ${l.by} (Show Mode)`, p);
          vals.delete(name);
          this.ended(p, v, "locked");
          continue;
        }
        try {
          wire.push(...resolve(m.uniforms, { [name]: v.value as UniformInput }));
        } catch (e) {
          this.err(v.by, "bad_uniform", `${p.name}: ${(e as Error).message}`, p);
          vals.delete(name);
          this.ended(p, v, "refused");
        }
      }
      if (wire.length) {
        const commit = [...vals.values()].some((v) => v.commit);
        await s.asLive(key([...vals.values()].at(-1)!.by), () => s.sendLiveUniforms(wire, commit, deck === 1 ? 1 : 0));
        arrived();
        this.stats.uniformsSent += wire.length;
      }
      pend.u.delete(deck);
      for (const v of vals.values()) this.ended(p, v, "sent");
    }
    for (const h of kept((x) => x.control.kind === "xf")) pend.xf = going(h);
    if (pend.xf) {
      const v = pend.xf;
      const xf = v.value as { pos: number; mode: number };
      // Through the session's deck model, so crossfade_to / rollback_effect
      // see the same live deck the performer's fader is on.
      const ok = await s.asLive(key(v.by), () => s.liveCrossfade(xf.pos, xf.mode));
      if (ok) arrived();
      else this.err(v.by, "unsupported", `${p.name}: firmware ${s.fwVersion} has no crossfade (decks)`, p);
      delete pend.xf;
      this.ended(p, v, ok ? "sent" : "refused");
    }
    for (const h of kept((x) => x.control.kind === "bri")) pend.bri = going(h);
    if (pend.bri) {
      const v = pend.bri;
      await s.asLive(key(v.by), () => s.setBrightness(v.value as number, undefined, false));
      delete pend.bri;
      this.ended(p, v, "sent");
    }
    if (pend.kb) {
      const kb = pend.kb;
      await s.asLive(key(pend.owner), () => s.blendKeypoints(kb.w, { seconds: kb.seconds, deck: kb.deck }));
    }
  }

  // -- moves kept through a dropped connection (heldMoves.ts) --------------------------------

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  /** `quiet`: nothing waits for it, so it doesn't keep the bridge from stopping. */
  private schedule(fn: () => void, ms: number, quiet = false): void {
    if (this.opts.schedule) return this.opts.schedule(fn, ms);
    const t = setTimeout(fn, ms);
    if (quiet) t.unref?.();
  }

  private isUp(pid: string): boolean {
    const s = this.hub.openSession(pid);
    return s !== undefined && !s.released && s.client.isConnected;
  }

  private ended(p: PlayerRecord, m: Move<ConnState>, how: MoveEnd): void {
    this.opts.onMoveEnd?.(p.id, m.control, m.value, how);
  }

  /** The error for a control of a player that isn't there. */
  private offline(to: ConnState | null, p: PlayerRecord): void {
    // The hub's specific reason when its heartbeat declared the player lost (#323).
    const rec = this.hub.registry.get(p.id);
    const why = rec?.checked === "unreachable" && rec.manifestError ? `: ${rec.manifestError}` : " right now";
    this.err(to, "offline", `${p.name} isn't connected to the bridge${why}`, p);
  }

  /** The moves in `pend` that say where a control is (a keypoint morph doesn't). */
  private moves(pend: Pending): Move<ConnState>[] {
    return [...[...pend.u.values()].flatMap((d) => [...d.values()]), ...(pend.xf ? [pend.xf] : []), ...(pend.bri ? [pend.bri] : [])];
  }

  /** The player went away: its last moves wait for it to come back, up to HOLD_MS each. */
  private keep(p: PlayerRecord, q: PlayerQueue, pend: Pending, s: DeviceSession | undefined): void {
    const manifests = [0, 1].map((deck) => this.manifests.get(`${p.id}:${deck}`));
    const seen: Seen = { session: s ?? null, gen: s?.effectGen ?? 0, manifests };
    const newer = new Set(this.moves(q.pending).map((m) => controlKey(m.control)));
    for (const m of this.moves(pend)) {
      if (newer.has(controlKey(m.control))) {
        this.ended(p, m, "newer");
        continue;
      }
      for (const lost of q.held.keep(m, seen)) {
        this.offline(lost.by, p);
        this.ended(p, lost, "offline");
      }
    }
    if (q.held.size === 0) return;
    if (s) this.watch(s, p);
    // Its session is gone altogether: dial it. (One that is only cut off redials itself.)
    if (!this.hub.openSession(p.id)) void this.hub.session(p).then(() => this.flush(p), () => undefined);
    this.armExpiry(p, q);
  }

  /** Forget kept moves and tell the app where it matters. Always false (see stillCounts). */
  private dropHeld(p: PlayerRecord, q: PlayerQueue, f: (h: HeldMove) => boolean, how: MoveEnd): false {
    for (const h of q.held.take(f)) {
      if (how === "offline") this.offline(h.by, p);
      const l = how === "locked" ? this.lockedOut(p.id, h.by) : null;
      if (l) this.err(h.by, "locked", `${p.name} is locked by ${l.by} (Show Mode)`, p);
      this.ended(p, h, how);
    }
    return false;
  }

  private expireHeld(p: PlayerRecord, q: PlayerQueue): void {
    const t = this.now();
    this.dropHeld(p, q, (h) => h.at + HOLD_MS <= t, "offline");
  }

  private armExpiry(p: PlayerRecord, q: PlayerQueue): void {
    const t = q.held.nextExpiry();
    if (t === null || q.expiryArmed) return;
    q.expiryArmed = true;
    this.schedule(() => {
      q.expiryArmed = false;
      this.expireHeld(p, q);
      this.armExpiry(p, q);
    }, Math.max(0, t - this.now()), true);
  }

  /** Hear of this session's reconnects, and of everything written to the player: any write
   * while a move is kept is newer than it, whoever made it (an agent, an app's own frames). */
  private watch(s: DeviceSession, p: PlayerRecord): void {
    if (this.watched.has(s)) return;
    this.watched.add(s);
    // After the hub's own handlers: another player may answer at this address now.
    s.onUp(() => queueMicrotask(() => void this.flush(p)));
    s.onWire((type, data) => {
      const q = this.queues.get(p.id);
      if (!q?.held.size || !OVERWRITES.has(type) || typeof data === "string") return;
      for (const h of q.held.wrote(decodeClient(data) as unknown as { type: string } & Record<string, unknown>)) this.ended(p, h, "newer");
    });
  }

  /** The active effect's uniform manifest on `deck`, cached until the effect changes. */
  private async manifest(s: DeviceSession, pid: string, deck: number, fresh = false): Promise<CachedManifest> {
    const k = `${pid}:${deck}`;
    const c = this.manifests.get(k);
    if (!fresh && c && c.gen === s.effectGen && c.welcome === s.client.welcome) return c;
    const gen = s.effectGen;
    const welcome = s.client.welcome;
    const raw = await s.run(() => s.client.getEffectUniforms(undefined, deck));
    const m: CachedManifest = { gen, welcome, effectId: raw.effectId ?? "", uniforms: parseManifest(raw.manifest ?? new Uint8Array(0)), unavailable: raw.unavailable !== undefined };
    this.manifests.set(k, m);
    return m;
  }

  // -- queries -----------------------------------------------------------------------------

  private sel(m: QueryMsg): string[] {
    return Array.isArray(m.to) && m.to.length ? m.to : ["all"];
  }

  /** The bridge's own mesh (pimesh): `action` status | join {mesh_id, admin_key hex,
   * channel?} (no mesh_id: the mesh of the fixtures on this network) | leave | delegate
   * {cert hex}. Join is by approval: the app admits the bridge
   * from the gateway's pending list afterwards. The delegation is the app's certificate for
   * the bridge's delegate key (`delegate_key` in the status), so the bridge may relay
   * control on that mesh (bridge/mesh.ts). */
  private async mesh(m: QueryMsg): Promise<Record<string, unknown>> {
    const mesh = this.opts.mesh;
    if (!mesh) throw new Error("this bridge has no mesh radio (pimesh is not running here)");
    const action = String(m["action"] ?? "status");
    if (action === "join" && m["mesh_id"] === undefined) {
      // The mesh the fixtures on this network are in (the admin key comes with the admit).
      await mesh.joinLan(this.hub);
    } else if (action === "join") {
      const id = Number(m["mesh_id"]);
      const key = typeof m["admin_key"] === "string" && m["admin_key"] ? fromHex(m["admin_key"]) : null;
      await mesh.join(id, key, Number(m["channel"] ?? 0));
    } else if (action === "leave") {
      await mesh.leave();
    } else if (action === "delegate") {
      if (typeof m["cert"] !== "string") throw new Error("delegate: give the certificate (hex)");
      await mesh.setDelegation(fromHex(m["cert"]));
    } else if (action === "status") {
      await mesh.poll();
    } else {
      throw new Error(`unknown mesh action ${JSON.stringify(action)}`);
    }
    const s = mesh.member;
    return {
      ...mesh.summary(),
      ...(s ? { key_hash: s.key_hash, device_key: s.device_key } : {}),
      delegate_key: toHex(await mesh.delegateKey()),
    };
  }

  private async each<T>(
    cs: ConnState,
    m: QueryMsg,
    fn: (s: DeviceSession, p: PlayerRecord, key: object) => Promise<T>,
    mutates = true,
  ): Promise<PlayerResult<T>[]> {
    return this.hub.each(this.sel(m), async (s, p) => {
      this.noteUse([p.id]);
      const l = mutates ? this.lockedOut(p.id, cs) : null;
      if (l) throw new ToolError(`${p.name} is locked by ${l.by} (Show Mode)`);
      return fn(s, p, this.keyFor(p.id, cs));
    });
  }

  private async query(cs: ConnState, m: QueryMsg): Promise<{ results?: PerPlayer[]; data?: unknown }> {
    const deck = m["deck"] === 1 ? 1 : 0;
    switch (m.op) {
      case "mesh":
        return { data: await this.mesh(m) };
      case "players": {
        if (m["refresh"] === true) await this.hub.refresh({ sweep: "auto" });
        else await this.hub.ready();
        const data = this.players(cs);
        cs.lastPlayers = JSON.stringify(data);
        return { data };
      }
      case "effect":
        return {
          results: await this.each(
            cs,
            m,
            async (s, p) => {
              const man = await this.manifest(s, p.id, deck, true);
              const raw = await s.run(() => s.client.getEffectUniforms(undefined, deck));
              // Wide uniforms (mat3/mat4) arrive as ≤4-float slot chunks.
              const cur = currentByName(man.uniforms, raw.current ?? []);
              let keypoints: unknown = null;
              if (man.effectId && s.keypointsUsable()) keypoints = await s.listKeypoints(deck).then((k) => k.keypoints, () => null);
              return {
                effect_id: man.effectId || null,
                uniforms: man.uniforms.map((u) => describe(u, cur.get(u.name))),
                ...(man.unavailable ? { note: s.controlsUnavailable } : {}),
                keypoints,
              };
            },
            false,
          ),
        };
      case "deploy": {
        const id = String(m["effect_id"] ?? "").trim();
        const source = String(m["source"] ?? "");
        if (!id || !source) throw new Error("deploy needs effect_id and source");
        const activate = m["activate"] !== false;
        // Cue onto the deck without touching the crossfade (Show Mode), in the
        // session's deck model (cueDeck); activate:false only uploads (deck A).
        const results = await this.each(cs, m, (s, _p, key) =>
          s.asLive(key, () => (activate ? s.cueDeck(id, source, deck) : s.deployEffect(id, source, false))),
        );
        const ok = results.filter((r) => r.ok).map((r) => r.player.id);
        let align: unknown;
        if (activate && ok.length > 1 && m["align"] !== false) align = await this.hub.alignTime(ok).catch((e: Error) => ({ error: e.message }));
        for (const c of this.conns.values()) this.pushPlayers(c);
        return { results, ...(align ? { data: { align } } : {}) };
      }
      case "set_effect": {
        const id = String(m["effect_id"] ?? "");
        // The session finds the deck an id is loaded on (and snaps to it), as for agents.
        const results = await this.each(cs, m, (s, _p, key) => s.asLive(key, () => s.setEffect(id || "off")));
        return { results };
      }
      case "keypoints":
        return { results: await this.each(cs, m, (s) => s.listKeypoints(deck), false) };
      case "align":
        return { data: await this.hub.alignTime(this.sel(m)) };
      case "lock": {
        const on = m["on"] === true;
        const results = await this.hub.each(this.sel(m), async (_s, p) => {
          const l = this.locks.get(p.id);
          if (on) {
            if (l && l.clientId !== cs.clientId) throw new ToolError(`${p.name} is locked by ${l.by}`);
            this.locks.set(p.id, l ?? { clientId: cs.clientId, by: cs.name, key: {} });
            // The show is this client's from here, also after it lets go again.
            this.dropHeld(p, this.queue(p.id), (h) => h.by.clientId !== cs.clientId, "locked");
          } else if (l && l.clientId === cs.clientId) {
            this.unlock(p.id);
          }
          return { locked: this.locks.has(p.id), by: this.locks.get(p.id)?.by ?? null };
        });
        this.syncLocks();
        if (on && !this.timer) {
          this.timer = setInterval(() => void this.poll(), this.opts.pollMs ?? 2000);
          this.timer.unref?.();
        }
        for (const c of this.conns.values()) this.pushPlayers(c);
        return { results };
      }
      case "probe":
        return {
          results: await this.each(
            cs,
            m,
            async (s) => {
              const t0 = performance.now();
              const r = await s.run(() => s.client.syncClock(1));
              return { device_rtt_ms: round1(r.rttMs), bridge_ms: round1(performance.now() - t0) };
            },
            false,
          ),
        };
      case "identify":
        return { results: await this.each(cs, m, (s, _p, key) => s.asLive(key, () => s.identify())) };
      case "trust": {
        // Only lamps named one by one: nobody confirms a reset of "all".
        if (!Array.isArray(m.to) || m.to.length === 0) throw new ToolError("say which fixtures were reset");
        const players = await this.hub.select(this.sel(m));
        const said = new Map<string, string>();
        const accept = (): boolean => {
          let some = false;
          for (const p of players) {
            const v = this.hub.registry.get(p.id)?.trust;
            // Only the certificate it had when the user said so.
            if (v?.kind !== "changed" || (said.has(p.id) && said.get(p.id) !== v.presented)) continue;
            if (!said.has(p.id)) this.log(`live: ${cs.name} confirmed that ${p.name} was reset; its new certificate is trusted`);
            said.set(p.id, v.presented);
            this.hub.registry.retrust(p.id);
            some = true;
          }
          return some;
        };
        accept();
        let results = await this.each(cs, m, async () => ({ trusted: true }), false);
        // A dial that was under way still judged it by the old certificate: once more.
        if (results.some((r) => !r.ok) && accept()) results = await this.each(cs, m, async () => ({ trusted: true }), false);
        for (const c of this.conns.values()) this.pushPlayers(c);
        return { results };
      }
      case "group_capture":
        return this.groupCapture(cs, m);
      default:
        throw new Error(`unknown op ${JSON.stringify(m.op)}`);
    }
  }

  /**
   * Multi-fixture localization through the bridge (docs/design/
   * multi-fixture-localization.md §4; app side web/src/net/groupCapture.ts).
   * The bridge already holds every player's one socket, so the app arms the
   * whole group in one query: the bridge picks a shared epoch on ITS clock (a
   * little in the past), converts it with a fresh LAN clock sync per player and
   * starts each player's group pattern on it; the reply carries the hub clock so
   * the app can express the epoch on its own.
   */
  private async groupCapture(cs: ConnState, m: QueryMsg): Promise<{ results?: PerPlayer[]; data?: unknown }> {
    const action = String(m["action"] ?? "");
    switch (action) {
      case "prepare":
        return {
          results: await this.each(
            cs,
            m,
            async (s, p) => {
              const w = s.client.welcome as (Record<string, unknown> & { features?: string[]; codeParams?: { ledCount?: number } }) | null;
              const bundle = await s.mappingBundle().catch(() => null);
              // The map's capture profile (#320) — only if it belongs to this map.
              const profile =
                (w?.features ?? []).includes("capture_profile") && bundle?.map
                  ? await s
                      .run(() => s.client.getCaptureProfile())
                      .then((p) => profileForMap(p, bundle.map!.mapId), () => null)
                  : null;
              return {
                name: p.name,
                features: w?.features ?? [],
                led_count: bundle?.map?.ledCount ?? w?.codeParams?.ledCount ?? 0,
                map: bundle?.map ?? null,
                pose: this.hub.pose(p.id) ?? (w?.["pose"] as unknown) ?? null,
                profile,
              };
            },
            false,
          ),
        };
      case "start": {
        const plans = (Array.isArray(m["members"]) ? m["members"] : []) as GroupMemberPlan[];
        if (plans.length === 0) throw new Error("group_capture start needs members");
        const lead = typeof m["epoch_lead_ms"] === "number" ? (m["epoch_lead_ms"] as number) : 1000;
        const hubEpoch = Math.round(performance.now() - lead);
        const results: PerPlayer[] = [];
        for (const plan of plans) {
          const [r] = await this.each(cs, { ...m, to: [plan.to] }, async (s) => {
            const c = await s.syncClock(8);
            const { ledCount, ...rest } = plan.options;
            const n = Number(ledCount);
            const config = { ...rest, epochMs: Math.round(hubEpoch + c.offsetMs) };
            try {
              encodeClient({ type: "start_mapping", options: { ledCount: n, ...config } } as never);
            } catch (e) {
              throw new ToolError(`this bridge can't encode the group capture (${(e as Error).message}): update it`);
            }
            const started = await s.groupCaptureScope(() => s.client.startMapping(n, config));
            return { code_params: started.codeParams, skew_bound_ms: round1(Math.max(0, c.rttMs) / 2) };
          });
          if (r) results.push(r);
        }
        return { results, data: { hub_epoch_ms: hubEpoch, hub_now_ms: performance.now() } };
      }
      case "stop":
        return {
          results: await this.each(cs, m, (s) => s.groupCaptureScope(() => s.client.stopMappingNoSolve()).then(() => ({ stopped: true }))),
        };
      case "set_pose": {
        const poses = (Array.isArray(m["poses"]) ? m["poses"] : []) as { to: string; pose: Record<string, unknown> | null }[];
        const results: PerPlayer[] = [];
        for (const e of poses) {
          const [r] = await this.each(cs, { ...m, to: [e.to] }, async (s, p) => {
            if (!e.pose) return { stored: false };
            const pose = {
              room: String(e.pose["room"] ?? ""),
              translation: (e.pose["translation"] as [number, number, number]) ?? [0, 0, 0],
              rotation: (e.pose["rotation"] as [number, number, number, number]) ?? [0, 0, 0, 1],
              scale: Number(e.pose["scale"] ?? 1) || 1,
            };
            this.hub.setPose(p.id, pose);
            return { stored: true, on_device: await s.setFixturePose(pose) };
          });
          if (r) results.push(r);
        }
        return { results };
      }
      default:
        throw new Error(`unknown group_capture action ${JSON.stringify(action)}`);
    }
  }
}

export interface GroupMemberPlan {
  to: string;
  options: Record<string, number>;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const round1 = (x: number) => Math.round(x * 10) / 10;
