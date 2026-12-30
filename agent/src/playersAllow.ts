/**
 * The players a hub may touch at all: an allow-list of addresses (and MACs), for a bridge
 * on a network it shares with players that aren't its own.
 *
 * Why: a bridge opens a session to every player it discovers (lanBridge.ts warms them all),
 * and on a heap-starved C6 an unexpected TLS session can break whoever else is using it.
 * The HITL rig's bridge (docs/design/hitl-bridge-unit.md §6) sits on a provisioning AP
 * shared by every reservation's C6s, so it must leave every player outside its reservation
 * alone: no mDNS-triggered session, no sweep SYN, no manifest read, no "remembered" retry.
 *
 * Entries (comma/space/newline separated):
 *   10.42.0.17         an address (any port)
 *   10.42.0.17:8443    an address and port
 *   lamp-1.local       a host name, exactly as discovery or --host spells it
 *   AA:BB:CC:DD:EE:FF  a player id, matched ONLY against a fresh mDNS advert's TXT id
 *                      (the player saying who it is from that address). It never admits a
 *                      host by a remembered claim: the address may belong to another
 *                      device by now, and checking would mean connecting to it.
 *
 * Unset or empty: no limit (today's behaviour). `@/path/file` reads the list from a file,
 * re-read at each discovery pass, so a test rig can change it without restarting the bridge.
 * A file that can't be read allows nothing (fail closed: the list exists to keep the bridge
 * off other players).
 */

import { readFileSync } from "node:fs";

/** May the hub touch `host`? `id` is a device id the player itself announced (mDNS TXT). */
export type PlayerAllow = (host: string, id?: string) => boolean;

export const PLAYERS_ALLOW_ENV = "SPLANC_BRIDGE_PLAYERS";

const MAC = /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/;

export function parseAllowList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

const norm = (h: string): string => h.toLowerCase().replace(/\.$/, "");

/** `host` without a trailing `:port` (an IPv6 literal is left alone). */
function hostPart(h: string): string {
  const m = /^(.*):(\d+)$/.exec(h);
  return m && !m[1]!.includes(":") ? m[1]! : h;
}

export function allowFrom(entries: string[]): PlayerAllow {
  const ids = new Set<string>();
  const exact = new Set<string>();
  const anyPort = new Set<string>();
  for (const e of entries) {
    const u = e.toUpperCase();
    if (MAC.test(u)) ids.add(u);
    else if (/:\d+$/.test(e) && !hostPart(e).includes(":")) exact.add(norm(e));
    else anyPort.add(norm(e));
  }
  return (host, id) => {
    const h = norm(host);
    if (exact.has(h) || anyPort.has(norm(hostPart(host)))) return true;
    return id !== undefined && ids.has(id.toUpperCase());
  };
}

/**
 * The allow-list from `value` (default: $SPLANC_BRIDGE_PLAYERS) as a snapshot factory: call
 * it once per discovery pass. undefined = no limit.
 */
export function allowFromEnv(
  value: string | undefined = process.env[PLAYERS_ALLOW_ENV],
  read: (path: string) => string = (p) => readFileSync(p, "utf8"),
): (() => PlayerAllow) | undefined {
  const v = value?.trim();
  if (!v) return undefined;
  if (!v.startsWith("@")) {
    const allow = allowFrom(parseAllowList(v));
    return () => allow;
  }
  const path = v.slice(1);
  return () => {
    try {
      return allowFrom(parseAllowList(read(path)));
    } catch {
      return () => false;
    }
  };
}

/** One line for the log: what the bridge is limited to. */
export function describeAllow(value: string | undefined = process.env[PLAYERS_ALLOW_ENV]): string | null {
  const v = value?.trim();
  if (!v) return null;
  return v.startsWith("@") ? `players limited to the list in ${v.slice(1)}` : `players limited to ${parseAllowList(v).join(", ")}`;
}
