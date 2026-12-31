/**
 * Show Mode on more lamps than the connected one and its mesh: every other lamp in the show
 * has a client of its own (directly or through the bridge, net/lampPath.ts) and is kept at
 * what the show plays. What the show wants is state, not a list of commands: a lamp that
 * joins, reconnects or missed something is brought to the same decks, fader and values.
 *
 * Their effects run on the connected lamp's show clock (set_time_base), so they and the
 * previews are in the same phase.
 */

import type { LedMapperClient } from "../../net/client";
import type { UniformValueFlat } from "../../net/proto";

export type PeerClient = Pick<
  LedMapperClient,
  "isConnected" | "welcome" | "peekStoredMap" | "pullStoredMap" | "submitModule" | "submitEffect" | "setEffect" | "sendCrossfade" | "syncClock" | "setTimeBase"
> & { live: Pick<LedMapperClient["live"], "setUniform" | "setUniforms" | "commit"> };

/** What a deck should do. A paused one keeps its effect loaded and doesn't run. */
export interface PeerDeck {
  effectId: string;
  source: string;
  playing: boolean;
}

export interface PeerLink {
  client: PeerClient;
  close(): void;
}

export interface PeerHost {
  /** Open a connection to the lamp `key`; `changed` on every (dis)connect. */
  open(key: string, changed: () => void): PeerLink | null;
  compile(source: string): Promise<Uint8Array | null>;
  /** Send what `code` needs on the lamp first (its LED group module, fx/groupSend.ts). */
  beforeSend(client: PeerClient, code: Uint8Array): Promise<unknown>;
  /** Something about a lamp changed that the screen shows. */
  onChange(): void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
}

export type PeerState = "connecting" | "on" | "failed";

const RETRY_MS = 3000;
/** Read a lamp's clock again this often; crystals drift by a few ms in that time. */
const CLOCK_MS = 30_000;
/** Smaller than this isn't worth a step in the lamp's effects. */
const CLOCK_STEP_MS = 20;

const programOf = (d: PeerDeck): string => `${d.effectId} ${d.source}`;

class Peer {
  state: PeerState = "connecting";
  link: PeerLink | null = null;
  /** What each deck was last given: its program, "" for nothing, null: not known. */
  private given: [string | null, string | null] = [null, null];
  private running: [boolean, boolean] = [false, false];
  private epoch: number | null = null;
  private clockAt = -Infinity;
  private busy = false;
  private again = false;
  private wasConnected = false;
  closed = false;

  constructor(private readonly show: ShowPeers, readonly key: string) {}

  start(): void {
    this.link = this.show.host.open(this.key, () => this.changed());
    if (!this.link) this.state = "failed";
    this.changed();
  }

  get up(): PeerClient | null {
    const c = this.link?.client;
    return !this.closed && c?.isConnected ? c : null;
  }

  private changed(): void {
    const on = this.up !== null;
    if (on !== this.wasConnected) {
      this.wasConnected = on;
      // It may have restarted, or somebody else changed it meanwhile.
      this.forget();
      if (!on) this.state = "connecting";
      this.show.host.onChange();
    }
    if (on) void this.sync();
  }

  forgetDeck(deck: 0 | 1): void {
    this.given[deck] = null;
    this.running[deck] = false;
  }

  private forget(): void {
    this.forgetDeck(0);
    this.forgetDeck(1);
    this.epoch = null;
    this.clockAt = -Infinity;
  }

  /** The deck runs what the show wants, so its values mean something there. */
  ready(deck: 0 | 1): boolean {
    const want = this.show.decks[deck];
    return this.running[deck] && want !== null && this.given[deck] === programOf(want);
  }

  /** Bring the lamp to what the show plays; one run at a time, repeated while that moves. */
  async sync(): Promise<void> {
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    try {
      do {
        this.again = false;
        const c = this.up;
        if (!c) return;
        // The fader first, so that a deck's new effect doesn't show at the old position.
        c.sendCrossfade(this.show.fader, this.show.mode);
        // The deck that is off the lights first, for the same reason.
        const order: (0 | 1)[] = this.show.fader < 0.5 ? [1, 0] : [0, 1];
        for (const deck of order) await this.syncDeck(c, deck);
        await this.syncTime(c);
      } while (this.again);
      this.setState("on");
    } catch {
      if (!this.up) return; // the reconnect starts over
      this.setState("failed");
      this.forget();
      (this.show.host.setTimer ?? setTimeout)(() => {
        if (this.up) void this.sync();
      }, RETRY_MS);
    } finally {
      this.busy = false;
    }
  }

  private setState(s: PeerState): void {
    if (s === this.state) return;
    this.state = s;
    this.show.host.onChange();
  }

  private async syncDeck(c: PeerClient, deck: 0 | 1): Promise<void> {
    const want = this.show.decks[deck];
    if (!want || !want.playing) {
      if (this.running[deck] || (this.given[deck] === null && !want)) await c.setEffect("", deck);
      this.running[deck] = false;
      if (!want) this.given[deck] = "";
      return;
    }
    const program = programOf(want);
    if (this.given[deck] === program) {
      if (this.running[deck]) return;
      await c.setEffect(want.effectId, deck);
    } else {
      const code = await this.show.host.compile(want.source);
      if (!code) throw new Error("the effect doesn't compile");
      await this.show.host.beforeSend(c, code);
      await c.submitEffect(want.effectId, code, true, deck);
      this.given[deck] = program;
    }
    this.running[deck] = true;
    const values = this.show.values[deck];
    if (values.length > 0) c.live.setUniforms(values, { deck });
  }

  private async syncTime(c: PeerClient): Promise<void> {
    const { origin } = this.show;
    const now = (this.show.host.now ?? Date.now)();
    if (origin === null || now - this.clockAt < CLOCK_MS || !c.welcome?.features?.includes("time_base")) return;
    const s = await c.syncClock(5);
    const epoch = Math.round(origin + s.offsetMs);
    if (this.epoch === null || Math.abs(epoch - this.epoch) > Math.max(CLOCK_STEP_MS, s.rttMs)) {
      await c.setTimeBase(epoch);
      this.epoch = epoch;
    }
    this.clockAt = now;
  }

  timeMoved(): void {
    this.clockAt = -Infinity;
  }

  /** `clear`: take the effects of these decks off the lamp first. */
  close(clear: readonly (0 | 1)[] = []): void {
    const c = this.up;
    this.closed = true;
    const done = (): void => this.link?.close();
    if (!c || clear.length === 0) done();
    else void Promise.allSettled(clear.map((d) => c.setEffect("", d))).then(done);
  }
}

export class ShowPeers {
  readonly decks: [PeerDeck | null, PeerDeck | null] = [null, null];
  readonly values: [UniformValueFlat[], UniformValueFlat[]] = [[], []];
  fader = 0;
  mode = 0;
  /** When the connected lamp's show clock was 0, on the client clock (performance.now). */
  origin: number | null = null;
  private readonly peers = new Map<string, Peer>();
  /** The show isn't known yet: lamps connect, but aren't given anything. */
  private held = true;

  constructor(readonly host: PeerHost) {}

  /** The lamps in the show, besides the connected one and its mesh. */
  setLamps(keys: readonly string[]): void {
    for (const [key, p] of this.peers) {
      if (keys.includes(key)) continue;
      this.peers.delete(key);
      p.close();
    }
    if (this.held) return;
    for (const key of keys) {
      if (this.peers.has(key)) continue;
      const p = new Peer(this, key);
      this.peers.set(key, p);
      p.start();
    }
  }

  /** What the show plays is known (`true`), or not any more: nothing is sent until it is. */
  hold(held: boolean): void {
    this.held = held;
  }

  get holding(): boolean {
    return this.held;
  }

  state(key: string): PeerState | null {
    return this.peers.get(key)?.state ?? null;
  }

  client(key: string): PeerClient | null {
    return this.peers.get(key)?.up ?? null;
  }

  private each(fn: (c: PeerClient, p: Peer) => void): void {
    for (const p of this.peers.values()) {
      const c = p.up;
      if (c) fn(c, p);
    }
  }

  setDeck(deck: 0 | 1, next: PeerDeck | null): void {
    const was = this.decks[deck];
    if (was === next || (was && next && programOf(was) === programOf(next) && was.playing === next.playing)) return;
    if (!was || !next || programOf(was) !== programOf(next)) this.values[deck] = [];
    this.decks[deck] = next;
    this.sync();
  }

  /** The same effect cued again: it starts over from its defaults. */
  restart(deck: 0 | 1): void {
    this.values[deck] = [];
    for (const p of this.peers.values()) p.forgetDeck(deck);
    this.sync();
  }

  /** The values of the effect on `deck`; only what changed is sent on. */
  setValues(deck: 0 | 1, values: readonly UniformValueFlat[]): void {
    const was = new Map(this.values[deck].map((v) => [v.slot, v.value.join()]));
    const moved = values.filter((v) => was.get(v.slot) !== v.value.join());
    this.values[deck] = values.map((v) => ({ slot: v.slot, value: [...v.value] }));
    if (moved.length === 0) return;
    this.each((c, p) => {
      if (p.ready(deck)) c.live.setUniforms(moved, { deck });
    });
  }

  commit(deck: 0 | 1): void {
    this.each((c, p) => {
      if (p.ready(deck)) c.live.commit(deck);
    });
  }

  setFader(position: number, mode: number): void {
    if (position === this.fader && mode === this.mode) return;
    this.fader = position;
    this.mode = mode;
    if (!this.held) this.each((c) => c.sendCrossfade(position, mode));
  }

  /** The connected lamp's show clock, as just read. */
  setOrigin(origin: number): void {
    const moved = this.origin === null || Math.abs(origin - this.origin) > CLOCK_STEP_MS * 2;
    if (moved) {
      this.origin = origin;
      for (const p of this.peers.values()) p.timeMoved();
    }
    this.sync();
  }

  sync(): void {
    if (!this.held) this.each((_c, p) => void p.sync());
  }

  /** The show is over. `clear`: decks whose effect comes off the lamps. */
  dispose(clear: readonly (0 | 1)[] = []): void {
    for (const p of this.peers.values()) p.close(clear);
    this.peers.clear();
  }
}
