/**
 * Live via bridge: what went wrong sending to the fixtures, kept quietly.
 *
 * The bridge answers a failed control with one rate-limited `err` frame per player
 * (and a query with a per-player result), so a slider drag with three fixtures off
 * the network produces a steady stream of failures. None of them needs the
 * performer's attention mid-show: the screen drops them silently and records them
 * here, ONE entry per fixture (latest error, first/last time, how many), bounded,
 * for an issues list behind a quiet chip. The app diagnostics log gets the first
 * failure per fixture + error and then at most one line per {@link LOG_EVERY_MS}
 * (with how many it folded), so support still sees them without a flood.
 *
 * Pure TS (no DOM, injectable clock and logger): unit-tested in tests/bridgeIssues.test.ts.
 */

import type { PerPlayer } from "./liveProtocol";

export interface BridgeIssue {
  /** The fixture's id, or {@link BRIDGE_KEY} for a failure not tied to one fixture. */
  key: string;
  /** Display name (the fixture's, or "Bridge"). */
  name: string;
  /** The latest failure's bridge error code ("offline", "failed", "query", …). */
  code: string;
  /** The latest failure's message. */
  message: string;
  /** The latest failure says the fixture couldn't be reached (vs. e.g. a refusal). */
  unreachable: boolean;
  firstAt: number;
  lastAt: number;
  count: number;
}

/** Entry key for failures not tied to one fixture (a whole request that failed). */
export const BRIDGE_KEY = "__bridge__";
/** At most this many entries (fixtures) are kept; the least recently failing go first. */
export const MAX_ISSUES = 64;
/** Per fixture + error, at most one diagnostics-log line this often. */
export const LOG_EVERY_MS = 30_000;
/** A failure this recent (and newer than the last success) counts as "failing now". */
export const FAILING_MS = 15_000;
/** Longest message kept. */
const MAX_MSG = 300;

/** Bridge error codes that mean the fixture itself couldn't be reached. */
const UNREACHABLE_CODES = new Set(["offline"]);
/** Failure text (a query's per-player error) that means the same. */
const UNREACHABLE_RE =
  /isn't connected|not connected|unreachable|timed out|no reply|didn't answer|not answering|connection (?:lost|closed|refused)|ECONN|EHOST|ENET|ETIMEDOUT/i;

/** Does this failure say the fixture couldn't be reached (rather than refused / unsupported)? */
export function isUnreachableFailure(code: string, message: string): boolean {
  if (UNREACHABLE_CODES.has(code)) return true;
  if (code === "locked" || code === "bad_uniform" || code === "unsupported" || code === "refused") return false;
  return UNREACHABLE_RE.test(message);
}

export interface IssueInput {
  /** The fixture id (null/absent: the bridge / a whole request). */
  playerId?: string | null;
  name?: string;
  code?: string;
  message: string;
}

export type IssueLogger = (msg: string, data: Record<string, string | number | boolean>) => void;

export interface BridgeIssueLogOptions {
  max?: number;
  logEveryMs?: number;
  now?: () => number;
  log?: IssueLogger;
}

export class BridgeIssueLog {
  private readonly byKey = new Map<string, BridgeIssue>();
  /** Last success per fixture (a query that it answered). */
  private readonly okAt = new Map<string, number>();
  /** Last unreachable-type failure per fixture. */
  private readonly failAt = new Map<string, number>();
  /** Diagnostics-log rate limit per fixture + code: when logged, and how many folded since. */
  private readonly logged = new Map<string, { at: number; folded: number }>();
  private readonly listeners = new Set<() => void>();
  private readonly max: number;
  private readonly logEveryMs: number;
  private readonly now: () => number;
  private readonly log: IssueLogger | undefined;

  constructor(opts: BridgeIssueLogOptions = {}) {
    this.max = Math.max(1, opts.max ?? MAX_ISSUES);
    this.logEveryMs = opts.logEveryMs ?? LOG_EVERY_MS;
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log;
  }

  /** Record one failure. Never throws. */
  record(f: IssueInput): void {
    const t = this.now();
    const key = f.playerId || BRIDGE_KEY;
    const code = f.code || "failed";
    const message = clip(f.message || "failed");
    const unreachable = isUnreachableFailure(code, message);
    const prev = this.byKey.get(key);
    if (prev) {
      prev.count++;
      prev.lastAt = t;
      prev.code = code;
      prev.message = message;
      prev.unreachable = unreachable;
      if (f.name) prev.name = f.name;
      // Most recent last in insertion order: eviction drops the stalest.
      this.byKey.delete(key);
      this.byKey.set(key, prev);
    } else {
      this.byKey.set(key, {
        key,
        name: f.name || (key === BRIDGE_KEY ? "Bridge" : key),
        code,
        message,
        unreachable,
        firstAt: t,
        lastAt: t,
        count: 1,
      });
      while (this.byKey.size > this.max) {
        const oldest = this.byKey.keys().next().value as string;
        this.byKey.delete(oldest);
      }
    }
    if (unreachable && key !== BRIDGE_KEY) this.failAt.set(key, t);
    this.maybeLog(key, code, message, f.name);
    this.notify();
  }

  /** A fixture answered (a query result came back ok): it is reachable again. */
  ok(playerId: string): void {
    const had = this.isFailing(playerId);
    this.okAt.set(playerId, this.now());
    if (had) this.notify();
  }

  /** Fold one query's per-player results in: failures recorded, successes noted. */
  noteResults(results: readonly PerPlayer[] | undefined, op: string): void {
    for (const r of results ?? []) {
      if (r.ok) this.ok(r.player.id);
      else this.record({ playerId: r.player.id, name: r.player.name, code: op, message: r.error ?? `${op} failed` });
    }
  }

  /** The fixture failed to be reached within {@link FAILING_MS} and hasn't answered since. */
  isFailing(playerId: string): boolean {
    const f = this.failAt.get(playerId);
    if (f === undefined || this.now() - f > FAILING_MS) return false;
    const o = this.okAt.get(playerId);
    return o === undefined || f > o;
  }

  lastFailAt(playerId: string): number | undefined {
    return this.failAt.get(playerId);
  }

  lastOkAt(playerId: string): number | undefined {
    return this.okAt.get(playerId);
  }

  /** Entries, most recently failing first. */
  list(): BridgeIssue[] {
    return [...this.byKey.values()].reverse().map((e) => ({ ...e }));
  }

  get size(): number {
    return this.byKey.size;
  }

  /** Empty the list (the reachability memory and the log rate limit stay). */
  clear(): void {
    if (this.byKey.size === 0) return;
    this.byKey.clear();
    this.notify();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    for (const fn of [...this.listeners]) {
      try {
        fn();
      } catch {
        /* a listener's problem */
      }
    }
  }

  private maybeLog(key: string, code: string, message: string, name: string | undefined): void {
    if (!this.log) return;
    const k = `${key}|${code}`;
    const t = this.now();
    const l = this.logged.get(k);
    if (l && t - l.at < this.logEveryMs) {
      l.folded++;
      return;
    }
    const data: Record<string, string | number | boolean> = { code, fixture: name || key };
    if (l?.folded) data["repeats"] = l.folded;
    this.logged.set(k, { at: t, folded: 0 });
    // Bounded: one entry per fixture + code in the map (a few dozen at most).
    try {
      this.log(`bridge live: ${message}`, data);
    } catch {
      /* never */
    }
  }
}

function clip(s: string): string {
  return s.length > MAX_MSG ? `${s.slice(0, MAX_MSG - 1)}…` : s;
}

/** The issues chip's text ("" = hide it): the fixtures unreachable right now when
 * there are any, else how many entries the list holds. */
export function issuesLabel(unreachableNow: number, entries: number): string {
  if (unreachableNow > 0) return `${unreachableNow} ${unreachableNow === 1 ? "fixture" : "fixtures"} unreachable`;
  return entries > 0 ? `Issues (${entries})` : "";
}
