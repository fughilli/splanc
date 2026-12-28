/**
 * The paired Splanc bridge, for the whole app: one shared live connection
 * (bridgeLive.ts) that is up while somebody uses it, the fixtures the bridge knows,
 * and sockets to them (bridgeSocket.ts).
 *
 * What the bridge last said (its fixtures, whether it passes lamp frames on) is kept in
 * the browser, so the devices list is there before the connection is, and also while the
 * bridge is off.
 */

import {
  BridgeLiveClient,
  forgetBridge,
  pairWithCode,
  type BridgeCreds,
  type LiveClientOptions,
  type LiveState,
} from "./bridgeLive";
import { bridgeReach, type FixtureReach } from "./bridgeReach";
import { BridgeSocket } from "./bridgeSocket";
import type { SocketLike } from "./client";
import type { LivePlayer } from "./liveProtocol";

const CREDS_KEY = "splanc.bridge.v1";
const SEEN_KEY = "splanc.bridge.seen.v1";
export const DEFAULT_RELAY = "https://splanc.pages.dev";
const DEFAULT_TITLE = "Splanc bridge";

/** The connection stays up this long after its last user (going from screen to screen). */
const LINGER_MS = 20_000;
const SEARCH_MS = 20_000;
const RETRY_MS = [1000, 2000, 4000, 8000, 15_000];

// -- the pairing ---------------------------------------------------------------------------

export function loadCreds(): BridgeCreds | null {
  try {
    const raw = globalThis.localStorage?.getItem(CREDS_KEY);
    const c = raw ? (JSON.parse(raw) as BridgeCreds) : null;
    return c && c.token && c.relay ? c : null;
  } catch {
    return null;
  }
}

export function saveCreds(c: BridgeCreds | null): void {
  try {
    if (c) localStorage.setItem(CREDS_KEY, JSON.stringify(c));
    else localStorage.removeItem(CREDS_KEY);
  } catch {
    /* private mode: this session only */
  }
  bridgeHub.credsChanged();
}

export function newClientId(): string {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** This device's name, as other people at the bridge see it. */
export function defaultName(): string {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const dev = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : "browser";
  return `Splanc app (${dev})`;
}

// -- the shared connection -----------------------------------------------------------------

/** What the bridge last said. */
interface Seen {
  frames: boolean;
  version?: string;
  players: LivePlayer[];
}

/** connecting | live | offline (we can't reach it) | revoked (its owner removed this app). */
export type BridgeState = "idle" | "connecting" | "live" | "offline" | "revoked";

const hex = (s: string | undefined): string => (s ?? "").replace(/[^0-9a-f]/gi, "").toUpperCase();

/** The host[:port] of a lamp, from its URL or from the bridge's address for it. */
function hostKey(s: string): string {
  try {
    return new URL(/^[a-z]+:\/\//i.test(s) ? s : `wss://${s}`).host.toLowerCase();
  } catch {
    return "";
  }
}

/** The lamp's own address, as the app would connect to it directly. */
export function lampUrl(p: Pick<LivePlayer, "host">): string {
  return `wss://${hostKey(p.host)}/ws`;
}

class BridgeHub {
  private client: BridgeLiveClient | null = null;
  private state_: BridgeState = "idle";
  private seen: Seen | null = null;
  private seenFor = "";
  private users = 0;
  private linger: ReturnType<typeof setTimeout> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private retries = 0;
  private searchedAt = -Infinity;
  private opts: LiveClientOptions | undefined;
  private readonly listeners = new Set<() => void>();
  private hooked = false;

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of [...this.listeners]) fn();
  }

  get paired(): boolean {
    return loadCreds() !== null;
  }

  /** The name the user gave the bridge (kept in this app). */
  get title(): string {
    return loadCreds()?.title || DEFAULT_TITLE;
  }

  rename(title: string): void {
    const c = loadCreds();
    if (c) saveCreds({ ...c, title: title.trim() });
  }

  get state(): BridgeState {
    return this.state_;
  }

  /** Straight to the bridge on this network, or over the internet. */
  get via(): "lan" | "relay" | null {
    return this.state_ === "live" ? (this.client?.via ?? null) : null;
  }

  /** The bridge's version, once it says one. */
  get version(): string {
    return this.last()?.version ?? "";
  }

  /** false: an older bridge, whose fixtures can't be used from here before its update.
   * null: it hasn't been asked yet. */
  get passesFrames(): boolean | null {
    return this.last()?.frames ?? null;
  }

  /** Every fixture the bridge knows. */
  get players(): readonly LivePlayer[] {
    return this.last()?.players ?? [];
  }

  /** The bridge's entry for a lamp: by its MAC, else by its address. */
  lamp(ref: { mac?: string | undefined; url?: string | undefined }): LivePlayer | undefined {
    const mac = hex(ref.mac);
    if (mac.length === 12) {
      const p = this.players.find((x) => hex(x.id) === mac);
      if (p) return p;
    }
    const host = ref.url ? hostKey(ref.url) : "";
    // An address alone may be another lamp's by now: only for one whose MAC isn't known.
    return host && mac.length !== 12 ? this.players.find((x) => hostKey(x.host) === host) : undefined;
  }

  /** Can this lamp be reached through the bridge, as far as is known now? */
  reach(p: LivePlayer): FixtureReach {
    if (this.state_ !== "live") return this.state_ === "offline" || this.state_ === "revoked" ? "unreachable" : "unknown";
    return bridgeReach(p);
  }

  /** The app can talk to this lamp through the bridge. */
  usable(p: LivePlayer | undefined): boolean {
    return !!p && this.paired && this.passesFrames === true && this.state_ !== "revoked";
  }

  /** The bridge has a session with this lamp right now: another Wi-Fi connection to the
   * lamp would take it away from everybody who uses it through the bridge. */
  holds(ref: { mac?: string | undefined; url?: string | undefined }): boolean {
    const p = this.lamp(ref);
    return this.state_ === "live" && p?.connected === true && !p.idle;
  }

  /** Keep the connection up until the returned function is called. */
  use(): () => void {
    this.users++;
    if (this.linger) clearTimeout(this.linger);
    this.linger = null;
    this.ensure();
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.users--;
      if (this.users > 0 || this.linger) return;
      this.linger = setTimeout(() => {
        this.linger = null;
        if (this.users === 0) this.drop();
      }, LINGER_MS);
      (this.linger as { unref?: () => void }).unref?.();
    };
  }

  /** The user reset this lamp: the bridge may use the certificate it has now. */
  async trust(p: LivePlayer): Promise<void> {
    if (!this.client || this.state_ !== "live") throw new Error("The bridge isn't connected.");
    const r = await this.client.query("trust", {}, [p.id]);
    const one = r.results?.[0];
    if (!r.ok || !one?.ok) throw new Error(r.error || one?.error || "The bridge couldn't connect to it.");
  }

  /** Have the bridge look for lamps on its network now, unless it just did: by itself it
   * looks every few minutes, too long for somebody who has just set one up. */
  search(): void {
    const c = this.client;
    const now = Date.now();
    if (!c || this.state_ !== "live" || now - this.searchedAt < SEARCH_MS) return;
    this.searchedAt = now;
    // (The answer isn't also pushed as a change.)
    c.query("players", { refresh: true })
      .then((r) => {
        const { players } = (r.data ?? {}) as { players?: LivePlayer[] };
        if (this.client !== c || !players) return;
        this.note({ players });
        this.emit();
      })
      .catch(() => undefined);
  }

  /** A socket to one of the bridge's lamps. Keeps the connection up while it is open. */
  socket(playerId: string): SocketLike {
    const release = this.use();
    const s = new BridgeSocket(this.client!, playerId);
    s.onEnd = release;
    return s;
  }

  /** Try to go straight to the bridge on this network. */
  async goDirect(): Promise<boolean> {
    const ok = (await this.client?.upgradeToLan()) ?? false;
    this.emit();
    return ok;
  }

  /** The bridge's page on this network, to trust it once in this browser. */
  get lanPage(): string | null {
    return this.client?.welcome?.lan?.page ?? loadCreds()?.lan?.page ?? null;
  }

  /** Lock fixtures to this app, or free them: others at the bridge can't change them then. */
  async lock(on: boolean, ids: readonly string[]): Promise<void> {
    if (!this.client || ids.length === 0) return;
    const r = await this.client.query("lock", { on }, [...ids]);
    if (!r.ok) throw new Error(r.error ?? "the bridge refused");
  }

  // -- pairing ---------------------------------------------------------------------------

  async pair(code: string, name: string, relay = DEFAULT_RELAY): Promise<void> {
    const base = relay.trim().replace(/\/+$/, "") || DEFAULT_RELAY;
    const label = name.trim() || defaultName();
    const token = await pairWithCode(base, code.trim(), label);
    const old = loadCreds();
    saveCreds({ relay: base, token, clientId: old?.clientId ?? newClientId(), name: label, ...(old?.title ? { title: old.title } : {}) });
  }

  /** Give up this app's access and forget the bridge. */
  async unpair(): Promise<void> {
    const c = loadCreds();
    saveCreds(null);
    if (c) await forgetBridge(c.relay, c.token);
  }

  /** The stored pairing changed (saveCreds). */
  credsChanged(): void {
    const c = loadCreds();
    if (this.client && this.client.creds.token !== c?.token) {
      this.drop();
      if (this.users > 0) this.ensure();
    }
    if (!c) {
      this.seen = null;
      try {
        localStorage.removeItem(SEEN_KEY);
      } catch {
        /* storage blocked */
      }
    }
    this.emit();
  }

  /** Demo/test seam: options for the connection, e.g. a scripted socket. */
  setOptions(o: LiveClientOptions | undefined): void {
    this.opts = o;
  }

  // -- the connection itself -------------------------------------------------------------

  private last(): Seen | null {
    const token = loadCreds()?.token ?? "";
    if (this.seen && this.seenFor === token) return this.seen;
    this.seen = null;
    this.seenFor = token;
    try {
      const raw = token ? localStorage.getItem(SEEN_KEY) : null;
      const s = raw ? (JSON.parse(raw) as Seen) : null;
      if (s && Array.isArray(s.players)) this.seen = { ...s, players: s.players.map((p) => ({ ...p, connected: false, lock: null })) };
    } catch {
      /* unreadable: as if never seen */
    }
    return this.seen;
  }

  private note(patch: Partial<Seen>): void {
    this.seen = { frames: false, players: [], ...this.last(), ...patch };
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify(this.seen));
    } catch {
      /* storage blocked: known for this session */
    }
  }

  private setState(s: BridgeState): void {
    if (s === this.state_) return;
    this.state_ = s;
    this.emit();
  }

  private ensure(): void {
    this.hookForeground();
    if (this.client) return;
    const creds = loadCreds();
    // Without a pairing there is still an object to hand to a socket, which it closes.
    const c = new BridgeLiveClient(creds ?? { relay: DEFAULT_RELAY, token: "", clientId: "", name: "" }, this.opts);
    this.client = c;
    this.searchedAt = -Infinity;
    if (!creds) return;
    this.retries = 0;
    c.events = {
      onState: (s) => {
        if (this.client === c) this.setState(fromLive(s, this.state_));
      },
      onWelcome: (w) => {
        this.retries = 0;
        const version = w.bridge.version;
        this.note({ frames: (w.frames ?? 0) >= 1, players: w.players, ...(version ? { version } : {}) });
        this.emit();
        this.search();
      },
      onPlayers: (players) => {
        this.note({ players });
        this.emit();
      },
      onLan: () => {
        const now = loadCreds();
        if (now?.token === creds.token) {
          saveCreds({ ...now, ...(c.creds.lan ? { lan: c.creds.lan } : {}), ...(c.creds.lanToken ? { lanToken: c.creds.lanToken } : {}) });
        }
      },
    };
    this.dial(c);
  }

  private dial(c: BridgeLiveClient): void {
    c.connect().catch((e: Error) => {
      if (this.client !== c) return;
      if (e.message === "revoked") {
        this.setState("revoked");
        return;
      }
      this.setState("offline");
      // (Once it was connected, the client reconnects by itself.)
      this.retry = setTimeout(() => {
        if (this.client === c) this.dial(c);
      }, RETRY_MS[Math.min(this.retries++, RETRY_MS.length - 1)]!);
    });
  }

  private drop(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const c = this.client;
    this.client = null;
    c?.close();
    this.setState("idle");
  }

  /** Back in the foreground or online: don't wait out a long retry. */
  private hookForeground(): void {
    if (this.hooked || typeof document === "undefined" || typeof window === "undefined") return;
    this.hooked = true;
    const again = (): void => {
      if (document.visibilityState === "hidden" || this.users === 0 || this.state_ !== "offline") return;
      this.drop();
      this.ensure();
    };
    document.addEventListener("visibilitychange", again);
    window.addEventListener?.("online", again);
  }
}

/** While it retries, "connecting" stays "offline" for the user: nothing changed for them. */
function fromLive(s: LiveState, was: BridgeState): BridgeState {
  if (s === "live" || s === "revoked" || s === "idle") return s;
  if (s === "connecting") return was === "offline" ? "offline" : "connecting";
  return "offline";
}

export const bridgeHub = new BridgeHub();
