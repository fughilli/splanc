/**
 * The connected lamp was away when the group changed its look, and says so
 * (MeshState.newer_look). It takes the change only from a lamp whose user may administer the
 * mesh, so the app opens a second connection to the lamp that knows it, unlocks the mesh there
 * and waits until that lamp has passed it on: effect, scene and settings, with nothing changed
 * on the others. Only after SETTLE_MS: an app connected to that lamp already would have done it
 * by then, and a lamp serves one Wi-Fi client at a time.
 */

import { ensureUnlocked, type MeshAdminClient } from "../net/meshAdmin";
import { memberLanUrl, type MeshNewerLookInfo, type MeshStateInfo } from "../net/mesh";
import { deviceEvents, missedEvent, missedEventId } from "./deviceEvents";
import { deviceStore } from "./deviceStore";
import { meshSignerLookup } from "./meshSession";
import { meshStore } from "./meshStore";

export interface LookClient {
  readonly isConnected: boolean;
  readonly meshState: MeshStateInfo | null;
  getMesh(): Promise<MeshStateInfo>;
}
export interface LookPeer {
  client: MeshAdminClient & { readonly isConnected: boolean };
  close: () => void;
}
export type OpenPeer = (dev: { id: string; wssUrl: string }) => LookPeer | null;

export const NEWER_LOOK_EVERY_MS = 10_000;
/** With nobody using the app, the lamp is asked only this often. Each question counts as use,
 * and a lamp hands its one Wi-Fi session to a newcomer (another phone, the bridge) only after
 * 15 s without any (firmware session_takeover.h). */
export const UNUSED_EVERY_MS = 5 * 60_000;
/** Nobody touched the app for this long: unused. */
export const IN_USE_MS = 15_000;
/** May a question nobody is waiting for go to the lamp now? */
export function backgroundAskDue(now: number, usedAt: number, askedAt: number): boolean {
  return now - usedAt < IN_USE_MS || now - askedAt >= UNUSED_EVERY_MS;
}
/** The same look has to be missing this long: an app on that lamp settles it at this one's next
 * announcement (every 45-60 s), and must not lose its connection to this one. */
export const SETTLE_MS = 70_000;
/** The other lamp passes it on at this one's next announcement (every 45-60 s); two of them. */
export const PASS_ON_MS = 150_000;
const CONNECT_MS = 20_000;
const POLL_MS = 5_000;
/** The next try for a look that didn't come. */
export const TRY_AGAIN_MS = 10 * 60_000;
/** Then it is left alone until the next change or connection: the other lamp may refuse for
 * good, as when this one shows an effect picked for it since. */
export const MAX_TRIES = 2;

/** A lamp that shows an effect of its own can't pass the group's on; another may be named in
 * its place within this. */
export const OWN_WAIT_MS = 5 * 60_000;

/** Lamps that name the same look may give it different times: one that restarted keeps the time
 * from before mesh time moved on. The report is whichever announced last, so only a later time
 * than any so far is a new change. */
const SAME_S = 2;

export class MeshNewerLook {
  private client: LookClient | null = null;
  private seen: { id: string; atS: number; since: number; tried: number | null; tries: number; told: boolean } | null = null;
  private busy = false;
  private askedAt = -Infinity;

  constructor(
    private readonly open: OpenPeer,
    private readonly now: () => number = () => Date.now(),
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    private readonly unlock: (c: MeshAdminClient) => Promise<boolean> = (c) => ensureUnlocked(c, meshSignerLookup),
    /** When the user last touched the app. */
    private readonly usedAt: () => number = now,
  ) {}

  /** The connected lamp (null: none). */
  use(c: LookClient | null): void {
    if (c !== this.client) {
      this.seen = null;
      this.askedAt = -Infinity;
    }
    this.client = c;
  }

  /** Ask now? At every tick while the app is used or a missed look is waited for. */
  private due(): boolean {
    const now = this.now();
    const waiting = this.seen !== null && this.seen.tries === 0 && now - this.seen.since < SETTLE_MS + 2 * NEWER_LOOK_EVERY_MS;
    return waiting || backgroundAskDue(now, this.usedAt(), this.askedAt);
  }

  async tick(): Promise<void> {
    const c = this.client;
    if (this.busy || !c?.isConnected || !c.meshState?.member || !this.due()) return;
    this.busy = true;
    this.askedAt = this.now();
    try {
      const s = await c.getMesh();
      const rec = await meshStore.get((s.meshId ?? 0) >>> 0);
      const me = rec?.members.find((m) => m.node === s.node)?.deviceId;
      // Only in a mesh this app administers.
      if (!rec || !me) return;
      const look = s.newerLook;
      if (!look?.node) {
        this.seen = null;
        await deviceEvents.drop(me, missedEventId(me, { item: "look", itemId: 0 }));
        return;
      }
      const id = look.id ?? "";
      const atS = look.atS ?? 0;
      if (this.seen?.id !== id) this.seen = { id, atS, since: this.now(), tried: null, tries: 0, told: false };
      const seen = this.seen;
      if (atS > seen.atS + SAME_S) Object.assign(seen, { tried: null, tries: 0, told: false });
      seen.atS = Math.max(seen.atS, atS);
      if (this.now() - seen.since < SETTLE_MS) return;
      if (seen.tried !== null && this.now() - seen.tried < TRY_AGAIN_MS) return;
      if (look.own) {
        if (this.now() - seen.since >= OWN_WAIT_MS) await this.tell(me, seen);
        return;
      }
      if (seen.tries >= MAX_TRIES) return;
      seen.tries++;
      seen.tried = this.now();
      if (await this.passOn(c, s, look)) {
        this.seen = null;
        await deviceEvents.drop(me, missedEventId(me, { item: "look", itemId: 0 }));
      } else if (this.client === c && c.isConnected) {
        await this.tell(me, seen);
      }
    } catch {
      // The link went: the next connection looks again.
    } finally {
      this.busy = false;
    }
  }

  /** The lamp's Events: what the app couldn't correct, once. */
  private async tell(me: string, seen: { told: boolean }): Promise<void> {
    if (seen.told) return;
    seen.told = true;
    await deviceEvents.record(missedEvent(me, { item: "look", itemId: 0, name: "" }, this.now()));
  }

  /** Have `look.node` pass its look on to the connected lamp; whether it arrived. */
  private async passOn(c: LookClient, s: MeshStateInfo, look: MeshNewerLookInfo): Promise<boolean> {
    const rec = await meshStore.get((s.meshId ?? 0) >>> 0);
    const member = rec?.members.find((m) => m.node === look.node);
    if (!member?.deviceId || rec!.revoked.includes(member.keyHash)) return false;
    const heard = s.members?.find((m) => m.node === look.node);
    const urls = [deviceStore.get(member.deviceId)?.wssUrl, heard ? memberLanUrl(heard) : null];
    let peer: LookPeer | null = null;
    for (const wssUrl of urls) if (wssUrl && (peer = this.open({ id: member.deviceId, wssUrl }))) break;
    if (!peer) return false;
    try {
      let end = this.now() + CONNECT_MS;
      while (!peer.client.isConnected) {
        if (this.now() >= end || !this.current(c)) return false;
        await this.sleep(500);
      }
      if (!(await this.unlock(peer.client))) return false;
      end = this.now() + PASS_ON_MS;
      while (this.now() < end && this.current(c)) {
        await this.sleep(POLL_MS);
        // Someone else took that lamp's connection: theirs.
        if (!peer.client.isConnected) return false;
        const left = (await c.getMesh()).newerLook;
        if (!left?.node) return true;
        if (left.id !== look.id) return false;
      }
      return false;
    } finally {
      peer.close();
    }
  }

  private current(c: LookClient): boolean {
    return this.client === c && c.isConnected;
  }
}
