/**
 * The live (VJ) protocol between the Splanc app and a Splanc bridge
 * (docs/design/live-vj-relay.md). One JSON object per WebSocket text message,
 * the same on both paths:
 *
 *   app ──wss──▶ relay  /live  ──(the bridge's outbound socket)──▶ bridge   (from anywhere)
 *   app ──wss──▶ bridge :8443/live                                          (direct, on the LAN)
 *
 * The bridge owns the one /ws session per player and fans each command out to
 * the selected players. Continuous controls (`c`: uniforms, crossfade,
 * brightness, keypoint morphs) are fire-and-forget and coalesced at both ends;
 * everything else is a query (`q`) with one reply (`r`).
 *
 * Shared by the app (web/src/net/bridgeLive.ts) and the bridge
 * (agent/src/bridge/live.ts): types and constants only, no runtime imports.
 */

export const LIVE_VERSION = 1;
/** The subprotocol a live socket negotiates. */
export const LIVE_SUBPROTOCOL = "splanc-live.v1";
/** The credential rides in the subprotocol list: `["splanc-live.v1", "bearer.<token>"]`. */
export const LIVE_BEARER_PREFIX = "bearer.";

/** App-side coalescing tick: one `c` frame per tick at most, carrying every
 * control that changed. Via the relay each frame is a billed message (20:1). */
export const TICK_RELAY_MS = 33; // ~30 Hz
export const TICK_LAN_MS = 16; // ~60 Hz (free: never leaves the LAN)

/** A player selector: ids (MACs), names, room names, or "all". */
export type Selector = string[];

export type UniformInput = number | boolean | string | number[];

// -- app -> bridge --------------------------------------------------------------------

export interface HelloMsg {
  t: "hello";
  v: number;
  /** Stable per app install (lock ownership survives a reconnect). */
  client_id: string;
  /** Shown to other clients as the lock holder ("Kevin's iPhone"). */
  name: string;
  app?: string;
}

/** Continuous controls: fire-and-forget, last value wins, coalesced per player. */
export interface ControlMsg {
  t: "c";
  to: Selector;
  /** Deck for `u` (0 = A, 1 = B). */
  deck?: number;
  /** Uniform values by name (per player, resolved against its active effect). */
  u?: Record<string, UniformInput>;
  /** Persist `u` (send on release; false/absent while dragging). */
  commit?: boolean;
  /** Crossfade between decks: 0 = all A .. 1 = all B; mode 0 RGB, 1 HSV. */
  xf?: { pos: number; mode?: number };
  /** Output brightness 0..1. */
  bri?: number;
  /** Morph a deck toward a weighted mix of its stored keypoints. */
  kb?: { w: Record<string, number>; seconds?: number; deck?: number };
}

export type QueryOp =
  | "players" // {refresh?: boolean}
  | "effect" // {deck?} -> per player {effect_id, uniforms[], keypoints?}
  | "deploy" // {effect_id, source, deck?, activate?, align?}
  | "set_effect" // {effect_id, deck?}
  | "keypoints" // {deck?}
  | "align" // shared time base
  | "lock" // {on: boolean}: the Show Mode lock
  | "probe" // per player device round trip, through the same queue as controls
  | "identify"
  | "trust" // the user reset these lamps: accept the certificate each has now
  // Multi-fixture localization (docs/design/multi-fixture-localization.md §4):
  // {action: "prepare"|"start"|"stop"|"set_pose", ...} — see web/src/net/groupCapture.ts.
  | "group_capture"
  // The bridge's own mesh membership (issue #697; agent/src/bridge/mesh.ts):
  // {action: "status"|"join"|"leave"|"delegate", mesh_id?, admin_key?, channel?, cert?}.
  | "mesh";

export interface QueryMsg {
  t: "q";
  id: number;
  op: QueryOp;
  to?: Selector;
  [arg: string]: unknown;
}

export interface PingMsg {
  t: "ping";
  id: number;
}

/** Lamp frames (the bridge's welcome says `frames`): the app's session with one player,
 * carried over this socket. `ch` is the app's own number for it. */
export interface OpenMsg {
  t: "open";
  ch: number;
  /** The player's id. */
  to: string;
}

/** Ends a channel, either side. `code` is a WebSocket close code (4001: another client took
 * the lamp over; 4404: no such fixture). */
export interface ShutMsg {
  t: "shut";
  ch: number;
  code?: number;
  reason?: string;
}

/** One lamp-protocol message from the app: `d` its bytes (base64), `r` the reply type the
 * app waits for, if any. */
export interface AppFrame {
  c: number;
  d: string;
  r?: string;
}

/** One from the player. */
export interface PlayerFrame {
  c: number;
  d: string;
}

/** Every frame of a tick, over all channels, in one message (the relay counts messages). */
export interface FramesMsg {
  t: "f";
  f: AppFrame[];
}

export type AppMsg = HelloMsg | ControlMsg | QueryMsg | PingMsg | OpenMsg | ShutMsg | FramesMsg;

// -- bridge -> app --------------------------------------------------------------------

export interface LiveLock {
  by: string;
  mine: boolean;
}

export interface LivePlayer {
  id: string;
  name: string;
  host: string;
  /** A /ws session to it is up (and its heartbeat says alive). */
  connected: boolean;
  /** Nobody has used it through the bridge for a while: the bridge let its session go (and
   * opens it again when needed), so a direct connection takes it away from nobody. */
  idle?: true;
  /** Whether the bridge actually reached it lately ({@link LiveReach}). Absent on an
   * older bridge: the app then trusts only `connected` and shows the rest as unknown
   * (never as reachable). */
  reach?: LiveReach;
  /** When the bridge last heard from it (ms since the epoch; 0 = never this run). */
  last_seen?: number;
  /** Why it is unreachable (the bridge's last failure for it), when `reach` says so. */
  reach_error?: string;
  /** Its certificate isn't the one the bridge remembers: it was reset, or something else
   * answers in its place. The bridge doesn't use it until the user says it was reset
   * (query `trust`). */
  new_identity?: true;
  fw?: string;
  /** Live-relevant firmware features (decks, crossfade, keypoints, time_base, uniform_commit). */
  features: string[];
  room?: string;
  lock: LiveLock | null;
  /** Deck A's active effect id as last seen by the bridge (null = none/unknown). */
  effect: string | null;
  /** The framerate autoscaler (FUG-82) as last reported: the rate the player renders
   * at now (0 = unknown), and whether the effect is `lagging` (too heavy for the
   * floor or a pinned rate: it keeps playing, slower — never parked) with the rate
   * it `achieved` (0 = not measured). Absent on firmware without it. */
  fps?: { current: number; target: number; auto: boolean; lagging: boolean; achieved: number };
}

/** A player's reachability as the bridge knows it:
 *  - `connected`:   its /ws session is up and answering heartbeats;
 *  - `seen`:        no session right now, but it answered the bridge recently
 *                   (manifest / TCP / mDNS, within the bridge's freshness window);
 *  - `unreachable`: the bridge tried and it didn't answer (`reach_error` says why);
 *  - `unknown`:     only remembered (config cache) or last heard too long ago. */
export type LiveReach = "connected" | "seen" | "unreachable" | "unknown";

export interface LanInfo {
  /** wss://<ip>:<port>/live */
  url: string;
  /** https://<ip>:<port>/ (open once in a browser to trust the certificate). */
  page: string;
  /** SHA-256 of the bridge's certificate (hex): pin it, or compare it. */
  sha256: string;
}

/** `GET https://<bridge LAN IP>:8443/healthz` (unauthenticated, CORS *): what the app's
 * bridge setup flow (#698) reads right after the bridge joins Wi-Fi, before it is paired.
 * `ok`/`live`/`sha256` are in every bridge since the direct LAN path; the rest came with
 * #698 (absent: an older bridge, so the app checks the relay link when it pairs).
 * It never carries the pairing code: reading the code off the bridge's own screen is
 * the proof that the person pairing is standing at it. */
export interface LanHealth {
  ok: boolean;
  live: number;
  /** The certificate this endpoint serves (= the welcome's `lan.sha256`). */
  sha256: string;
  /** The bridge's state (status.json `state`): starting | offline | unpaired | pairing | paired | error. */
  state?: string;
  /** The relay origin it registers with (the one to pair at). */
  relay?: string;
  /** Connected to the relay right now. */
  relay_online?: boolean;
  /** Why it isn't (the relay link's last error), when it isn't. */
  relay_error?: string | null;
  /** A pairing code is on the bridge's screen until this time (unix s); null: none. */
  code_expires_at?: number | null;
}

export interface WelcomeMsg {
  t: "welcome";
  v: number;
  /** `version`: its software (absent: an older bridge). */
  bridge: { id: string; version?: string };
  via: "relay" | "lan";
  /** The bridge's direct LAN endpoint (null: disabled, or no LAN address). */
  lan: LanInfo | null;
  /** A ticket for the LAN endpoint, minted when connected via the relay. */
  lan_token?: string;
  players: LivePlayer[];
  rooms: Record<string, string[]>;
  /** The coalescing tick the bridge suggests for this path. */
  tick_ms: number;
  /** The bridge passes lamp frames on (absent: an older bridge, which needs its update
   * before its fixtures work everywhere in the app). */
  frames?: number;
}

export interface PlayersMsg {
  t: "players";
  players: LivePlayer[];
  rooms: Record<string, string[]>;
}

export interface PerPlayer<T = unknown> {
  player: { id: string; name: string };
  ok: boolean;
  result?: T;
  error?: string;
}

export interface ReplyMsg {
  t: "r";
  id: number;
  ok: boolean;
  error?: string;
  results?: PerPlayer[];
  data?: unknown;
}

export interface PongMsg {
  t: "pong";
  id: number;
}

/** An asynchronous failure (a control couldn't be applied), rate-limited. */
export interface ErrMsg {
  t: "err";
  code: string;
  message: string;
  player?: string;
}

/** A player's effect started or stopped lagging (fps_state{lagging}, FUG-82): it
 * can't hold the floor / pinned rate and runs at `achieved_fps` instead — it keeps
 * playing (advisory). Pushed at once on a change; the steady fps rides `players`. */
export interface FpsMsg {
  t: "fps";
  player: string;
  name: string;
  current_fps: number;
  target_fps: number;
  min_fps: number;
  auto: boolean;
  lagging: boolean;
  achieved_fps: number;
}

/** From the relay itself (not the bridge). */
export interface RelayNotice {
  t: "relay";
  bridge?: "online" | "offline";
  error?: string;
}

export interface PlayerFramesMsg {
  t: "f";
  f: PlayerFrame[];
}

export type BridgeMsg = ShutMsg | PlayerFramesMsg | WelcomeMsg | PlayersMsg | ReplyMsg | PongMsg | ErrMsg | FpsMsg | RelayNotice;

/** Live-relevant firmware features, as listed in LivePlayer.features. */
export const LIVE_FEATURES = ["decks", "crossfade", "keypoints", "time_base", "uniform_commit"];
