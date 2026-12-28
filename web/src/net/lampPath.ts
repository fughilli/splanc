/**
 * Two ways to one lamp: its own address, and through the paired bridge. The app's client
 * gets one socket factory for both; every (re)connect picks a way:
 *
 *   - the first attempt takes the better one (see `directFirst`);
 *   - an attempt that fails, or a link that drops, is followed by the other one.
 *
 * A link that works is never changed: the lamp serves one session, so that would be a gap.
 */

import type { SocketFactory, SocketLike } from "./client";

export type LampPathName = "direct" | "bridge";

/** A lamp that answers does so well within this; then the bridge has its turn. */
export const DIRECT_TIMEOUT_MS = 3000;

const CONNECTING = 0;

export interface LampPathOptions {
  /** Opens the lamp's own address; null: this browser can't (its certificate isn't trusted). */
  direct: SocketFactory | null;
  bridge: () => SocketLike;
  directFirst: () => boolean;
  directTimeoutMs?: number;
}

export class LampPath {
  /** The way the current (or last) attempt took. */
  current: LampPathName | null = null;

  constructor(private readonly o: LampPathOptions) {}

  get hasDirect(): boolean {
    return this.o.direct !== null;
  }

  /** The client's idle check is for the direct link. Through the bridge its pings would keep a
   * lamp nobody uses connected; the bridge checks its lamps itself and closes the socket. */
  readonly idleCheck = (): boolean => this.current !== "bridge";

  readonly factory: SocketFactory = (url) => {
    const { direct } = this.o;
    const next: LampPathName =
      direct === null ? "bridge" : this.current === null ? (this.o.directFirst() ? "direct" : "bridge") : this.current === "direct" ? "bridge" : "direct";
    this.current = next;
    if (next === "bridge") return this.o.bridge();
    const s = direct!(url);
    setTimeout(() => {
      if (s.readyState === CONNECTING) s.close();
    }, this.o.directTimeoutMs ?? DIRECT_TIMEOUT_MS);
    return s;
  };
}
