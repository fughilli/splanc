/**
 * Automatic fixture discovery (D-72): fixtures already on the network show up in
 * the device list by themselves, with no pull-to-refresh and no address to type.
 *
 * Every fixture advertises itself over mDNS as `_splanc._tcp` (firmware/mdns: TXT
 * id = MAC, name, fw, path, tls; SRV → its wss port 443). Who can hear that
 * depends on the platform, so discovery merges whatever sources this one has:
 *
 *   - **iOS app** — native Bonjour browse through the WssBridge plugin
 *     (NetServiceBrowser; Info.plist declares `_splanc._tcp`). Continuous while a
 *     list is on screen; adverts that vanish drop out.
 *   - **Any platform with a paired Splanc bridge** — the bridge browses mDNS (and
 *     sweeps the LAN) itself; its welcome lists every player it found with its
 *     address, and keeps the list up to date while one is open here.
 *   - **Plain browser** (desktop or Android Chrome, the installed PWA) — a web
 *     page cannot send or receive mDNS, and it cannot sweep the LAN for wss
 *     servers either (each fixture's self-signed certificate fails the same way
 *     an absent host does). What remains is the background prober's view of the
 *     fixtures this browser already knows (net/deviceProber.ts), the address a
 *     fixture reports when set up over Bluetooth, and typing an address.
 *
 * `mergeDiscovered` (pure, unit-tested) folds what was found into the known
 * devices: a match by MAC (TXT id) or by address marks that device as on the
 * network (and gives its current address, which survives a DHCP change); the rest
 * are new fixtures the list offers to connect.
 */

import type { KnownDevice } from "../store/deviceStore";
import { deviceStore } from "../store/deviceStore";
import { isIosNative } from "./native";
import type { NativeMdnsEvent } from "./nativeSocket";
import type { LivePlayer } from "./liveProtocol";
import { bridgeHub } from "./bridgeHub";
import { bridgeSaysReachable } from "./bridgeReach";

export type FoundSource = "mdns" | "bridge";

export interface FoundFixture {
  /** Dedup key: the MAC when known, else the advert's instance name. */
  key: string;
  /** Uppercase MAC with colons ("AA:BB:CC:DD:EE:FF"), "" when not advertised. */
  id: string;
  /** Display name (TXT name, else the instance name, else the host). */
  name: string;
  /** IPv4 address or hostname. */
  host: string;
  /** The player's control socket. */
  url: string;
  fw?: string;
  source: FoundSource;
  /** When it was last heard (ms). */
  seenAt: number;
}

/** A MAC in canonical form ("AA:BB:CC:DD:EE:FF"), or "" if it isn't one. */
export function normalizeMac(s: string | undefined): string {
  const hex = (s ?? "").replace(/[^0-9a-f]/gi, "").toUpperCase();
  return hex.length === 12 ? hex.match(/../g)!.join(":") : "";
}

function wssUrl(host: string, port = 443): string {
  return port === 443 || !port ? `wss://${host}/ws` : `wss://${host}:${port}/ws`;
}

function hostOf(url: string | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** A resolved native mDNS advert as a found fixture (null for a loss/error). */
export function fixtureFromMdns(e: NativeMdnsEvent, now: number): FoundFixture | null {
  if (e.lost || e.error) return null;
  const host = (e.addresses?.[0] ?? e.host ?? "").replace(/\.$/, "");
  if (!host) return null;
  const id = normalizeMac(e.txt?.["id"]);
  const name = e.txt?.["name"] || e.name || host;
  const fw = e.txt?.["fw"];
  return {
    key: id || `name:${e.name ?? host}`,
    id,
    name,
    host,
    url: wssUrl(host, e.port ?? 443),
    ...(fw ? { fw } : {}),
    source: "mdns",
    seenAt: now,
  };
}

/** A player the paired bridge reports, as a found fixture. */
export function fixtureFromBridge(
  p: Pick<LivePlayer, "id" | "name" | "host" | "fw" | "connected" | "reach" | "last_seen">,
  now: number,
): FoundFixture | null {
  // Only what the bridge actually reached lately is "on the network": it also lists
  // fixtures it only remembers, or that left (net/bridgeReach.ts).
  if (!bridgeSaysReachable(p)) return null;
  const raw = (p.host ?? "").trim();
  if (!raw) return null;
  let host = raw;
  let port = 443;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
    host = u.hostname;
    port = u.port ? Number(u.port) : 443;
  } catch {
    return null;
  }
  const id = normalizeMac(p.id);
  return {
    key: id || `bridge:${host}`,
    id,
    name: p.name || host,
    host,
    url: wssUrl(host, port),
    ...(p.fw ? { fw: p.fw } : {}),
    source: "bridge",
    // A live session is contact now; otherwise when the bridge last heard from it.
    seenAt: p.reach === "seen" && p.last_seen && p.last_seen < now ? p.last_seen : now,
  };
}

export interface DiscoveryView {
  /** Known device id → the fixture found for it (it is on the network now). */
  matched: Map<string, FoundFixture>;
  /** Fixtures on the network the app doesn't know yet, by name. */
  fresh: FoundFixture[];
}

/** Fold found fixtures into the known devices (see the module doc). */
export function mergeDiscovered(known: readonly KnownDevice[], found: readonly FoundFixture[]): DiscoveryView {
  // One entry per fixture: the same MAC heard from two sources keeps the newest.
  const byKey = new Map<string, FoundFixture>();
  for (const f of found) {
    const prev = byKey.get(f.key);
    if (!prev || f.seenAt >= prev.seenAt) byKey.set(f.key, f);
  }
  const matched = new Map<string, FoundFixture>();
  const fresh: FoundFixture[] = [];
  for (const f of byKey.values()) {
    const host = f.host.toLowerCase();
    const dev =
      (f.id && known.find((d) => normalizeMac(d.bleMac) === f.id)) ||
      known.find((d) => hostOf(d.wssUrl) === host || hostOf(d.lanUrl) === host);
    if (dev) {
      const prev = matched.get(dev.id);
      if (!prev || f.seenAt >= prev.seenAt) matched.set(dev.id, f);
    } else {
      fresh.push(f);
    }
  }
  fresh.sort((a, b) => a.name.localeCompare(b.name) || a.host.localeCompare(b.host));
  return { matched, fresh };
}

/** The Wi-Fi address to connect a known device at (undefined: none known). Where it was heard
 * now, unless this browser trusts the lamp only at the saved address: the found one would be
 * refused there. (A saved address the lamp has left is handled by the redial.) Pure. */
export function wifiUrl(
  dev: Pick<KnownDevice, "wssUrl" | "lanUrl">,
  found: Pick<FoundFixture, "url"> | undefined,
  trusted: (url: string) => boolean,
): string | undefined {
  const saved = dev.wssUrl.startsWith("wss://") ? dev.wssUrl : dev.lanUrl;
  if (!found || (saved && trusted(saved) && !trusted(found.url))) return saved;
  return found.url;
}

// -- the live discovery service ---------------------------------------------

/** Bridge answers are a snapshot: forget them if not refreshed for this long. */
const BRIDGE_TTL_MS = 10 * 60_000;

/** What this platform can do on its own, for the list's one-line hint. */
export type DiscoveryReach = "native" | "bridge" | "browser";

type Listener = () => void;

class Discovery {
  private readonly found = new Map<string, FoundFixture>();
  private readonly listeners = new Set<Listener>();
  private users = 0;
  private nativeOn = false;
  private nativeSub: { remove(): Promise<void> } | null = null;
  private leaveBridge: (() => void) | null = null;

  /** Start discovering (refcounted: each open list holds one). Returns its stop. */
  start(): () => void {
    this.users++;
    if (this.users === 1) {
      void this.startNative();
      this.startBridge();
    }
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      this.users = Math.max(0, this.users - 1);
      if (this.users > 0) return;
      void this.stopNative();
      this.leaveBridge?.();
      this.leaveBridge = null;
    };
  }

  /** How this platform finds fixtures. */
  reach(): DiscoveryReach {
    if (isIosNative()) return "native";
    return bridgeHub.paired ? "bridge" : "browser";
  }

  /** Everything currently on the network, newest first. */
  list(): FoundFixture[] {
    const now = Date.now();
    for (const [k, f] of this.found) {
      if (f.source === "bridge" && now - f.seenAt > BRIDGE_TTL_MS) this.found.delete(k);
    }
    return [...this.found.values()].sort((a, b) => b.seenAt - a.seenAt);
  }

  /** The found fixtures folded into the known devices. */
  view(): DiscoveryView {
    return mergeDiscovered(deviceStore.list(), this.list());
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Record a fixture (sources, and the demo/test seam). */
  report(f: FoundFixture): void {
    this.found.set(f.key, f);
    this.emit();
  }

  /** Drop fixtures matching `pred` (an advert went away). */
  forget(pred: (f: FoundFixture) => boolean): void {
    let changed = false;
    for (const [k, f] of this.found) {
      if (pred(f)) {
        this.found.delete(k);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  /** Test seam: forget everything. */
  reset(): void {
    this.found.clear();
    this.emit();
  }

  private emit(): void {
    for (const fn of [...this.listeners]) fn();
  }

  private async startNative(): Promise<void> {
    if (!isIosNative() || this.nativeOn) return;
    this.nativeOn = true;
    try {
      const { wssBridge } = await import("./nativeSocket");
      const plugin = wssBridge();
      this.nativeSub = await plugin.addListener("mdnsService", (e) => this.onNative(e));
      await plugin.startDiscovery();
    } catch {
      // Older app build without the browse method: the other sources still work.
      this.nativeOn = false;
    }
  }

  private async stopNative(): Promise<void> {
    if (!this.nativeOn) return;
    this.nativeOn = false;
    try {
      const { wssBridge } = await import("./nativeSocket");
      await wssBridge().stopDiscovery();
      await this.nativeSub?.remove();
    } catch {
      // already gone
    }
    this.nativeSub = null;
    // Adverts are only trustworthy while browsing; a stale one would offer a
    // fixture that has left. The next browse re-finds the live ones in < 1 s.
    this.forget((f) => f.source === "mdns");
  }

  private onNative(e: NativeMdnsEvent): void {
    if (e.lost) {
      this.forget((f) => f.source === "mdns" && (f.key === `name:${e.name}` || f.name === e.name));
      return;
    }
    const f = fixtureFromMdns(e, Date.now());
    if (f) this.report(f);
  }

  /** Follow the paired bridge's list while a list is open here. */
  private startBridge(): void {
    let release: (() => void) | null = null;
    let last: readonly LivePlayer[] | null = null;
    const sync = (): void => {
      if (bridgeHub.paired && !release) release = bridgeHub.use();
      if (bridgeHub.state !== "live" || bridgeHub.players === last) return;
      last = bridgeHub.players;
      this.reportBridge(last);
    };
    const unsub = bridgeHub.subscribe(sync);
    this.leaveBridge = () => {
      unsub();
      release?.();
    };
    sync();
  }

  /** One bridge player list: its reachable players are found now; bridge-sourced
   * entries it no longer vouches for (left, or only remembered) drop out. */
  private reportBridge(players: readonly LivePlayer[]): void {
    const at = Date.now();
    const keep = new Set<string>();
    for (const p of players) {
      const f = fixtureFromBridge(p, at);
      if (!f) continue;
      keep.add(f.key);
      this.found.set(f.key, f);
    }
    this.forget((f) => f.source === "bridge" && !keep.has(f.key));
    this.emit();
  }
}

export const discovery = new Discovery();
