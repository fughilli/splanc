/**
 * Is a fixture the bridge knows actually reachable? (Live via bridge + discovery.)
 *
 * The bridge lists every player it knows, including ones it only REMEMBERS (from
 * its config) and ones that left the network. A fixture shows as reachable only
 * when the bridge reached it lately:
 *
 *   - a newer bridge says so per player (`reach`: connected / seen / unreachable /
 *     unknown, agent/src/bridge/live.ts playerReach);
 *   - an older bridge only has `connected` (a live session): true = reachable,
 *     false = UNKNOWN — never reachable;
 *   - either way, a failed send the app saw (net/bridgeIssues.ts) that is newer than
 *     the fixture's last answer makes it unreachable for a while.
 *
 * The screen shows that through {@link ReachDebouncer}, so a status that flips
 * back and forth doesn't blink the fixture chips.
 *
 * Pure TS: unit-tested in tests/bridgeReach.test.ts.
 */

import type { LivePlayer } from "./liveProtocol";

export type FixtureReach = "reachable" | "unreachable" | "unknown";

/** What the bridge alone says (no app-side failures). */
export function bridgeReach(p: Pick<LivePlayer, "connected" | "reach">): FixtureReach {
  switch (p.reach) {
    case "connected":
    case "seen":
      return "reachable";
    case "unreachable":
      return "unreachable";
    case "unknown":
      return "unknown";
    default:
      // An older bridge: a live session is real contact; anything else is not known.
      return p.connected ? "reachable" : "unknown";
  }
}

/** The bridge's view, overridden by a failure the app saw just now ({@link BridgeIssueLog.isFailing}). */
export function fixtureReach(p: Pick<LivePlayer, "connected" | "reach">, failingNow: boolean): FixtureReach {
  return failingNow ? "unreachable" : bridgeReach(p);
}

/** Discovery: may a bridge-listed player be offered as "on this network"? */
export function bridgeSaysReachable(p: Pick<LivePlayer, "connected" | "reach">): boolean {
  return bridgeReach(p) === "reachable";
}

/** Hold a changed status this long before showing it (a flapping fixture doesn't blink). */
export const REACH_HOLD_MS = 3000;

/**
 * Per-fixture displayed status with a hold: the first status shows at once; a change
 * shows only after the new raw status has held for `holdMs`. Feed it every raw
 * status as it is computed; ask {@link nextChangeAt} when to look again.
 */
export class ReachDebouncer {
  private readonly shown = new Map<string, FixtureReach>();
  private readonly pending = new Map<string, { reach: FixtureReach; since: number }>();

  constructor(private readonly holdMs = REACH_HOLD_MS) {}

  /** The status to show for `id` now, given its raw status. */
  update(id: string, raw: FixtureReach, now: number): FixtureReach {
    const cur = this.shown.get(id);
    if (cur === undefined) {
      this.shown.set(id, raw);
      return raw;
    }
    if (raw === cur) {
      this.pending.delete(id);
      return cur;
    }
    const p = this.pending.get(id);
    if (!p || p.reach !== raw) {
      this.pending.set(id, { reach: raw, since: now });
      if (this.holdMs > 0) return cur;
    } else if (now - p.since < this.holdMs) {
      return cur;
    }
    this.pending.delete(id);
    this.shown.set(id, raw);
    return raw;
  }

  /** The earliest time a pending change could show (null: nothing pending). */
  nextChangeAt(): number | null {
    let t: number | null = null;
    for (const p of this.pending.values()) {
      const at = p.since + this.holdMs;
      if (t === null || at < t) t = at;
    }
    return t;
  }

  /** Forget fixtures no longer listed. */
  retain(ids: Iterable<string>): void {
    const keep = new Set(ids);
    for (const id of [...this.shown.keys()]) if (!keep.has(id)) this.shown.delete(id);
    for (const id of [...this.pending.keys()]) if (!keep.has(id)) this.pending.delete(id);
  }
}
