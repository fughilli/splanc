/**
 * Keep the lamp's session while the user is part-way through a multi-step flow.
 *
 * A netstack lamp serves one Wi-Fi session and hands an IDLE one (no client message for
 * 15 s, firmware session_takeover.h) to any newcomer: the bridge re-dialling a lamp it
 * holds for Matter, the agent's next tool call, another phone or tab. Filling in a
 * schedule rule easily takes longer than 15 s without a message, so the newcomer took
 * the session, this app got WS close 4001 ("taken over"), went offline, and the flow
 * reset. Two policies fix that, both bounded so an app left open doesn't hog the lamp:
 *
 *  - keepalive: while a flow is open, the page is visible and the user has touched the
 *    app within {@link FLOW_ACTIVE_MS}, send a cheap request (get_status, which counts as
 *    activity; a time_sync_ping does not) every {@link FLOW_KEEPALIVE_MS}. A busy
 *    session is refused to newcomers, so nobody takes it.
 *  - reclaim: if the session was taken over anyway (a keepalive that lost a race), and a
 *    flow is open with recent input, reconnect at once, at most once per
 *    {@link RECLAIM_MIN_GAP_MS}. The bridge backs off a minute or more after losing a
 *    lamp and the agent waits for its next tool call, so this doesn't start a fight.
 *
 * The policy is pure (now and visibility are passed in) and unit-tested.
 */

/** Well under the firmware's 15 s idle-takeover threshold (same margin as the agent's
 * LOCK_KEEPALIVE_MS). */
export const FLOW_KEEPALIVE_MS = 10_000;
/** A flow nobody has touched for this long stops holding the lamp. */
export const FLOW_ACTIVE_MS = 5 * 60_000;
/** At most one automatic take-back per this long. */
export const RECLAIM_MIN_GAP_MS = 30_000;

export class FlowHoldPolicy {
  private holds = new Map<number, string>();
  private nextId = 1;
  private lastInputMs = -Infinity;
  private lastReclaimMs = -Infinity;

  /** Open a hold for a flow (`what` names it for the log); returns its release. */
  hold(what: string, now: number): () => void {
    const id = this.nextId++;
    this.holds.set(id, what);
    this.lastInputMs = Math.max(this.lastInputMs, now);
    return () => {
      this.holds.delete(id);
    };
  }

  /** The user touched the app (a tap, a key, typing). */
  input(now: number): void {
    this.lastInputMs = now;
  }

  get held(): boolean {
    return this.holds.size > 0;
  }

  /** The flows holding the lamp now. */
  flows(): string[] {
    return [...this.holds.values()];
  }

  private active(now: number, visible: boolean): boolean {
    return this.held && visible && now - this.lastInputMs < FLOW_ACTIVE_MS;
  }

  /** Send a keepalive on this tick? */
  shouldKeepAlive(now: number, visible: boolean): boolean {
    return this.active(now, visible);
  }

  /** The session was taken over: reconnect now? Records the attempt when true. */
  shouldReclaim(now: number, visible: boolean): boolean {
    if (!this.active(now, visible) || now - this.lastReclaimMs < RECLAIM_MIN_GAP_MS) return false;
    this.lastReclaimMs = now;
    return true;
  }
}
