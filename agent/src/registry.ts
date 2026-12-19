/**
 * The hub's live set of players (docs/design/agent-multi-fixture.md §1). Sources,
 * merged by player id (the MAC):
 *
 * - explicit hosts (`--host`, repeatable, or the add_player tool);
 * - players remembered from earlier runs (hub config);
 * - mDNS `_splanc._tcp` adverts (TXT id/name/fw name a player with no round trip);
 * - a bounded sweep of the local /24s for `GET /.well-known/splanc.json`, for
 *   networks that drop multicast: on request, or automatically when nothing else
 *   finds a player. 254 hosts per subnet, at most two subnets, a short TCP probe
 *   on :443 first, so it finishes in a couple of seconds and touches only hosts
 *   that serve TLS.
 *
 * Fast by default (every TLS handshake costs the ESP32 ~0.7 s of ECDHE, and it
 * serves one at a time): a remembered player is taken from the cache after a
 * bare TCP check — no TLS until a tool needs its session; an unknown explicit host
 * is identified by opening its /ws session ({@link RegistryDeps.identify}, which
 * the hub keeps for the tool) instead of a separate manifest GET; mDNS is skipped
 * when hosts are given, and otherwise runs alongside, returning as soon as answers
 * stop arriving. `fresh` (refresh_players) re-reads every reachable player's
 * manifest the slow, thorough way.
 */

import net from "node:net";
import { networkInterfaces } from "node:os";

import type { HubConfig, RememberedPlayer } from "./config";
import {
  advertHost,
  browse,
  knownTarget,
  resolveTarget,
  type Advert,
  type BrowseOptions,
  type Manifest,
  type ResolveOptions,
  type Target,
} from "./discovery";
import type { PlayerAllow } from "./playersAllow";
import { ms, progress } from "./progress";
import { decideTrust, trusted, type TrustVerdict } from "./trust";

export type Source = "host" | "remembered" | "mdns" | "sweep";

export interface PlayerRecord {
  /** The player's MAC (upper case), or `host:<host>` until a Welcome names it. */
  id: string;
  name: string;
  host: string;
  fw?: string;
  manifest: Manifest | null;
  manifestError?: string;
  target: Target | null;
  sources: Source[];
  lastSeen: number;
  /** How this run last confirmed the player: its /ws session, its manifest, a TCP
   * answer on :443 (identity from the cache), an mDNS advert, not yet (cached:
   * taken from the cache for a tool whose session will confirm it), or not at all. */
  checked?: "session" | "manifest" | "tcp" | "mdns" | "cached" | "unreachable";
  /** The TOFU decision on its certificate (trust.ts), once a connection showed one.
   * A "changed"/"mismatch" verdict makes the hub refuse the player. */
  trust?: TrustVerdict;
  /** When it last refused a connection (Date.now()): busy with another client. */
  busyAt?: number;
}

/** What a probe learned about the player at a host. */
export interface Identity {
  id: string;
  name: string;
  fw?: string;
  /** SHA-256 of its TLS certificate (trust on first use). */
  pin?: string;
}

export interface RegistryDeps {
  browse?: (ms: number, opts?: BrowseOptions) => Promise<Advert[]>;
  resolve?: (host: string, opts: ResolveOptions) => Promise<Target>;
  /** Identify an unknown host by opening its session (the hub keeps the session).
   * Without it, unknown hosts are identified by their manifest. */
  identify?: (host: string, pin?: string) => Promise<Identity>;
  /** Hosts to sweep instead of the local /24s (tests). */
  sweepHosts?: () => string[];
  /** TCP check of host:port: true = it accepted, "refused" = it answered with a reset
   * (a Splanc player does that only while busy with another client), false = nothing. */
  probePort?: (host: string, port: number, ms: number) => Promise<boolean | "refused">;
  /** The players this hub may touch at all (playersAllow.ts): a snapshot is taken per
   * discovery pass. A host outside it is never probed, swept, read or connected to, even
   * when it is remembered, named with --host or announced over mDNS. Unset = no limit. */
  allow?: () => PlayerAllow;
}

const ALLOW_ALL: PlayerAllow = () => true;

export interface RefreshOptions {
  mdns?: boolean;
  /** The longest mDNS listens (it returns early once answers stop). */
  mdnsMs?: number;
  /** "auto" sweeps only when nothing else found a player. */
  sweep?: "auto" | "on" | "off";
  /** Re-read every reachable player's manifest and browse mDNS even with hosts
   * given (refresh_players), instead of trusting the cache. */
  fresh?: boolean;
  /** For a device tool: take remembered players from the cache with no network
   * at all (the tool's session is the check — a TCP probe right before it would
   * only delay it, and can cost the session's SYN a 1 s retransmit while the
   * player's listener re-arms), and skip mDNS when any are remembered. */
  lazy?: boolean;
}

/** TCP answer on :443 within this, or the player is taken as gone. */
const REACH_MS = 1500;
/** The sweep's TCP probe. Generous: an unresolved neighbour costs an ARP round
 * first, and an ESP32 in Wi-Fi modem sleep (or just after joining) answers ARP and
 * SYN only at its next DTIM wake-up — 350 ms missed live players. 254 hosts, 128 at
 * a time, still finish in ~2 s. */
export const SWEEP_PROBE_MS = 1000;
/** The sweep's manifest read (one TLS handshake: ~0.7 s on a C6, 3 s at worst). */
const SWEEP_MANIFEST_MS = 6000;

/** A player id that is a MAC (not a `host:` placeholder). */
export const isMacId = (id: string): boolean => /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/.test(id);

export class Registry {
  private readonly players = new Map<string, PlayerRecord>();
  private readonly explicit: string[];
  /** Hosts whose mDNS advert says tls=generating (a first-boot player still
   * generating its key + certificate): their manifest read waits for it. */
  private readonly generating = new Set<string>();
  /** Explicit hosts that turned out to be a known player (host -> its id): when the
   * player shows up elsewhere, the old address is dropped instead of lingering as a
   * `host:` entry that never answers. */
  private readonly owners = new Map<string, string>();

  constructor(
    hosts: string[],
    private readonly config: HubConfig,
    private readonly persist: () => void,
    private readonly deps: RegistryDeps = {},
  ) {
    this.explicit = [...hosts];
  }

  list(): PlayerRecord[] {
    return [...this.players.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  get(id: string): PlayerRecord | undefined {
    return this.players.get(id);
  }

  /** Insert a known record without probing (a pre-connected session). */
  put(rec: PlayerRecord): void {
    this.players.set(rec.id, rec);
  }

  addHost(host: string): void {
    if (!this.explicit.includes(host)) this.explicit.push(host);
  }

  get hasExplicitHosts(): boolean {
    return this.explicit.length > 0;
  }

  /** Re-discover. Hosts in `live` (connected sessions) are not re-probed — the
   * device has two TLS slots, and its session already holds one. */
  async refresh(opts: RefreshOptions = {}, live: Set<string> = new Set()): Promise<PlayerRecord[]> {
    const t0 = performance.now();
    const candidates = new Map<string, Source>();
    for (const h of this.explicit) candidates.set(h, "host");
    for (const r of Object.values(this.config.players)) if (!candidates.has(r.host)) candidates.set(r.host, "remembered");
    const lazy = opts.lazy === true && opts.fresh !== true;
    const cached = [...candidates.keys()].some((h) => this.rememberedByHost(h));
    const useMdns =
      opts.mdns !== false && (opts.fresh === true || (this.explicit.length === 0 && !(lazy && cached)));
    const sweep = opts.sweep ?? "auto";
    const todo = [...candidates].filter(([h]) => !live.has(h));
    const sweepNow = sweep === "on" || (sweep === "auto" && candidates.size === 0 && live.size === 0);
    // A lazy pass over remembered players only touches no network: say nothing.
    const silent = lazy && !useMdns && !sweepNow && todo.every(([h]) => this.rememberedByHost(h));
    if (!silent) progress(
      todo.length === 0 && !useMdns && !sweepNow
        ? "players: none to check"
        : `discovering (${[
            todo.length ? `${todo.length} known` : "",
            useMdns ? "mDNS" : "",
            sweepNow ? "LAN sweep" : "",
          ]
            .filter(Boolean)
            .join(" + ")})…`,
    );

    const handled = new Set<string>([...live]);
    const work: Promise<void>[] = [];
    let allKnownUp = true;
    const allowed = this.allowGate();
    const refused = new Set<string>();
    const handle = (host: string, source: Source, advert?: Advert) => {
      if (!allowed(host, advert?.txt["id"])) {
        // Someone else's player on a shared network: leave it alone (no probe, no session).
        if (!refused.has(host)) progress(`${host}: not in the players allow-list; left alone`);
        refused.add(host);
        return;
      }
      if (advert?.txt["tls"] === "generating") this.generating.add(host);
      if (handled.has(host)) {
        if (advert) this.noteAdvert(host, advert);
        return;
      }
      handled.add(host);
      work.push(
        this.probe(host, source, advert, opts.fresh === true, lazy).then(
          (up) => {
            if (!up && source !== "mdns") allKnownUp = false;
          },
          () => undefined,
        ),
      );
    };
    for (const [h, s] of todo) handle(h, s);

    // mDNS alongside the known players: stop listening once answers dry up, or —
    // when every known player already answered — shortly after they did.
    const mdnsCtl = new AbortController();
    const mdnsDone = useMdns
      ? (this.deps.browse ?? browse)(opts.mdnsMs ?? 1500, {
          signal: mdnsCtl.signal,
          onAdvert: (a) => handle(advertHost(a), "mdns", a),
        })
          .catch(() => [] as Advert[])
          .then((ads) => {
            for (const a of ads) handle(advertHost(a), "mdns", a);
            return ads;
          })
      : Promise.resolve([] as Advert[]);
    if (useMdns && todo.length > 0) {
      void Promise.all(work.slice()).then(() => {
        if (allKnownUp) setTimeout(() => mdnsCtl.abort(), 300).unref();
      });
    }

    const sweepCtl = new AbortController();
    let swept: Promise<void> = Promise.resolve();
    if (sweepNow) {
      swept = this.sweep(candidates, sweepCtl.signal);
      // In auto mode an mDNS answer makes the sweep moot: stop probing (whatever
      // it already found is kept).
      if (sweep === "auto") void mdnsDone.then((ads) => ads.length > 0 && sweepCtl.abort());
    }
    const ads = await mdnsDone;
    // Adverts may have queued probes after the first snapshot of `work`.
    for (let n = 0; n !== work.length; ) {
      n = work.length;
      await Promise.all(work.slice());
    }
    await swept;
    const missing = this.list().filter((p) => p.checked === "unreachable" && isMacId(p.id));
    if (sweep === "auto" && !sweepNow && !lazy && ads.length === 0 && this.list().every((p) => p.checked === "unreachable")) {
      progress("nothing answered: sweeping the LAN…");
      await this.sweep(candidates, new AbortController().signal);
    } else if (sweep === "auto" && !sweepNow && !lazy && missing.length > 0) {
      // A known player stopped answering at its address (a reboot onto a new DHCP
      // lease): look for it by id across the LAN.
      progress(`${missing.map((p) => p.name).join(", ")} not at ${missing.length === 1 ? "its" : "their"} last address: sweeping the LAN…`);
      await this.sweep(candidates, new AbortController().signal);
    }
    this.remember();
    const found = this.list().filter((p) => p.checked !== "unreachable");
    if (!silent) progress(`found ${found.length} player${found.length === 1 ? "" : "s"} (${ms(t0)})`);
    return this.list();
  }

  /** Check one host; true when it answered. */
  private async probe(
    host: string,
    source: Source,
    advert: Advert | undefined,
    fresh: boolean,
    lazy = false,
  ): Promise<boolean> {
    const rem = this.rememberedByHost(host);
    const pin = rem?.[1].pin;
    if (lazy && rem && !advert) {
      this.upsertIdentity(host, { id: rem[0], name: rem[1].name ?? host, ...(rem[1].fw ? { fw: rem[1].fw } : {}) }, source, rem[1], "cached");
      return true;
    }
    if (fresh) {
      const t = await (this.deps.resolve ?? resolveTarget)(host, this.resolveOpts(host, 6000));
      // Gone: keep what was asked for explicitly, and known players (as unreachable).
      if (!t.reachable && source !== "host" && !rem) return false;
      this.upsert(host, t, source, t.manifest ? "manifest" : t.reachable ? "tcp" : "unreachable");
      return t.reachable;
    }
    const txtId = advert?.txt["id"];
    if (advert && txtId) {
      // The advert names the player: nothing to ask it.
      const r = this.upsertIdentity(host, { id: txtId, name: advert.txt["name"] ?? rem?.[1].name ?? host, ...(advert.txt["fw"] ? { fw: advert.txt["fw"] } : {}) }, source, rem?.[1], "mdns");
      progress(`mDNS: ${r.name} (${host})`);
      return true;
    }
    const [h, port] = splitHost(host);
    const t0 = performance.now();
    // For a tool, an unknown explicit host goes straight to its session (which
    // fails fast enough on a dead host); the TCP probe is for listings.
    const skipProbe = lazy && source === "host" && !rem && this.deps.identify !== undefined;
    const answer = skipProbe ? true : await (this.deps.probePort ?? probePort)(h, port, REACH_MS);
    if (answer === "refused" && rem) {
      // A known player that refused: it is there, busy with another client (its one Wi-Fi
      // session is in use). Alive, not lost: keep it, and never go looking elsewhere.
      const r = this.upsertIdentity(host, { id: rem[0], name: rem[1].name ?? host, ...(rem[1].fw ? { fw: rem[1].fw } : {}) }, source, rem[1], "tcp");
      r.busyAt = Date.now();
      progress(`${r.name}: busy with another client (${ms(t0)})`);
      return true;
    }
    if (answer !== true) {
      const owner = this.owners.get(host) ?? rem?.[0];
      const elsewhere = owner ? this.players.get(owner) : undefined;
      if (elsewhere && elsewhere.host !== host && elsewhere.checked !== "unreachable") {
        // That player answers at its new address: this one is just where it was.
        this.dropStaleHost(host, owner!);
        return false;
      }
      if (source === "host" || rem) {
        const why = `no answer on :443 at ${host} within ${REACH_MS / 1000} s`;
        this.upsert(host, { ...knownTarget(host, { ...(pin ? { pin } : {}), reachable: false }), manifestError: why }, source, "unreachable");
        progress(`${rem?.[1].name ?? host}: no answer (${ms(t0)})`);
      }
      return false;
    }
    if (rem) {
      // Known: identity, pin and manifest from the cache; the session (if a tool
      // needs one) confirms it — a Welcome with another MAC re-keys the record.
      this.upsertIdentity(host, { id: rem[0], name: rem[1].name ?? host, ...(rem[1].fw ? { fw: rem[1].fw } : {}) }, source, rem[1], "tcp");
      return true;
    }
    if (this.deps.identify) {
      try {
        const who = await this.deps.identify(host, pin);
        this.upsertIdentity(host, who, source, undefined, "session");
        return true;
      } catch (e) {
        if (source === "host" || source === "mdns") {
          const rec = this.upsert(host, { ...knownTarget(host, { reachable: false }), manifestError: (e as Error).message }, source, "unreachable");
          progress(`${rec.name}: ${(e as Error).message}`);
        }
        return false;
      }
    }
    const t = await (this.deps.resolve ?? resolveTarget)(host, this.resolveOpts(host, 6000));
    if (!t.reachable && source !== "host") return false;
    this.upsert(host, t, source, t.manifest ? "manifest" : t.reachable ? "tcp" : "unreachable");
    return t.reachable;
  }

  /** Manifest-read options: the pin is looked up by the DEVICE ID the manifest names
   * (TOFU, trust.ts) — never by host, since an IP can move to another device. */
  private resolveOpts(host: string, timeoutMs: number): ResolveOptions {
    return {
      timeoutMs,
      knownPin: (id) => this.config.players[id]?.pin,
      ...(this.generating.has(host) ? { waitGeneratingMs: 30000 } : {}),
    };
  }

  /** Judge a certificate a session presented for device `id` against the pin
   * remembered for that id (trust.ts). */
  private judge(id: string, presented: string | undefined): TrustVerdict {
    return decideTrust({ id, presented, known: this.config.players[id]?.pin });
  }

  /** Record a trust verdict found outside discovery (the hub's session dial). */
  markTrust(id: string, v: TrustVerdict): void {
    const rec = this.players.get(id);
    if (rec) rec.trust = v;
  }

  /** The /24 sweep: TCP :443 first (wide), then the manifest of each host that
   * answered; only manifest-serving hosts count. A manifest naming a known player that
   * stopped answering moves that player's record here (identity is the device id, never
   * the host).
   *
   * The sweep never touches a known player (Dec 5 show postmortem, fix 5): every host
   * that is a known player's address (answering or not, remembered or not) is skipped.
   * A probe's SYN alone makes a C6 hand an idle session to "the newcomer", evicting
   * whoever was using it, and a refused probe proves nothing about who is there. Known
   * players are confirmed by their sessions, their mDNS adverts, or {@link locate}'s
   * check at their own last address. Nor does a sweep move a known player that still
   * answers where it is. */
  private async sweep(skip: Map<string, Source>, signal: AbortSignal): Promise<void> {
    const t0 = performance.now();
    const known = this.knownHosts();
    const answering = (h: string) => {
      const r = this.byHost(h);
      return r !== undefined && r.checked !== "unreachable";
    };
    const allowed = this.allowGate();
    const hosts = (this.deps.sweepHosts ?? localSweepHosts)().filter(
      (h) => allowed(h) && !skip.has(h) && !known.has(h) && !answering(h),
    );
    const open: string[] = [];
    await pool(
      hosts,
      128,
      async (h) => {
        const [host, port] = splitHost(h);
        if ((await (this.deps.probePort ?? probePort)(host, port, SWEEP_PROBE_MS)) === true) open.push(h);
      },
      signal,
    );
    let found = 0;
    await pool(open, 16, async (host) => {
      if (answering(host)) return;
      const t = await (this.deps.resolve ?? resolveTarget)(host, this.resolveOpts(host, SWEEP_MANIFEST_MS));
      if (!t.manifest) {
        if (t.manifestError) progress(`sweep: ${host} serves :443 but no Splanc manifest (${t.manifestError})`);
        return;
      }
      const mid = t.manifest.device?.id?.toUpperCase();
      const have = mid ? this.players.get(mid) : undefined;
      if (have && have.host !== host && have.checked !== "unreachable") {
        // A known player answering at its own address: the sweep doesn't replace that.
        progress(`sweep: ${host} names ${have.name}, which answers at ${have.host}; kept there`);
        return;
      }
      const r = this.upsert(host, t, "sweep", "manifest");
      found++;
      progress(`sweep: ${r.name} (${host})`);
    });
    progress(`LAN sweep: ${hosts.length} hosts, ${open.length} serve :443, ${found} player${found === 1 ? "" : "s"} (${ms(t0)})`);
  }

  /** Every known player's address (records keyed by device id, and remembered players). */
  private knownHosts(): Set<string> {
    const out = new Set<string>();
    for (const p of this.players.values()) if (isMacId(p.id)) out.add(p.host);
    for (const r of Object.values(this.config.players)) out.add(r.host);
    return out;
  }

  /** The player refused a connection: it is there, busy with another client. That is a
   * sign of life (never "unreachable"); its record stays where it is. */
  noteBusy(id: string): void {
    const rec = this.players.get(id);
    if (!rec) return;
    const t = Date.now();
    rec.busyAt = t;
    rec.lastSeen = t;
    if (rec.checked === "unreachable" || rec.checked === undefined || rec.checked === "cached") {
      rec.checked = "tcp";
      delete rec.manifestError;
    }
  }

  /** Mark a player unreachable (its session died, a dial failed), with why. */
  markUnreachable(id: string, why: string): void {
    const rec = this.players.get(id);
    if (!rec) return;
    rec.checked = "unreachable";
    rec.manifestError = why;
  }

  /**
   * Find players that stopped answering at their last address (a reboot onto a new
   * DHCP lease — firmware that picks a random Wi-Fi MAC per boot never gets the
   * same IP back): their mDNS adverts (TXT id), then a sweep of the local /24s for
   * a manifest naming them. Found records move to the new host. Returns the ids
   * found.
   */
  async locate(ids: string[], opts: { mdns?: boolean; mdnsMs?: number; sweep?: boolean; keepReach?: boolean } = {}): Promise<string[]> {
    const want = new Set(ids.map((i) => i.toUpperCase()));
    // Where each was: found again means found at ANOTHER address (keepReach: mDNS only,
    // for a player that is busy at its address, so its record isn't marked unreachable).
    const was = new Map([...want].map((id) => [id, this.players.get(id)?.host]));
    if (!opts.keepReach) {
      for (const id of want) {
        const r = this.players.get(id);
        if (r && r.checked !== "unreachable") this.markUnreachable(id, r.manifestError ?? "not answering");
      }
    }
    const found = () => [...want].filter((id) => {
      const r = this.players.get(id);
      if (r === undefined) return false;
      return opts.keepReach ? r.host !== was.get(id) : r.checked !== "unreachable";
    });
    const allowed = this.allowGate();
    if (opts.mdns !== false) {
      const ctl = new AbortController();
      await (this.deps.browse ?? browse)(opts.mdnsMs ?? 1500, {
        signal: ctl.signal,
        onAdvert: (a) => {
          const id = a.txt["id"]?.toUpperCase();
          if (!id || !want.has(id)) return;
          const host = advertHost(a);
          if (!allowed(host, id)) return;
          const r = this.upsertIdentity(host, { id, name: a.txt["name"] ?? this.players.get(id)?.name ?? host, ...(a.txt["fw"] ? { fw: a.txt["fw"] } : {}) }, "mdns", this.config.players[id], "mdns");
          progress(`mDNS: ${r.name} is at ${host}`);
          if (found().length === want.size) ctl.abort();
        },
      }).catch(() => []);
    }
    if (opts.sweep !== false && found().length < want.size) {
      // The sweep skips known players' addresses, so check each one's own last address
      // here: back where it was (open), or there and busy with another client (refused).
      await this.checkLastHosts([...want].filter((id) => !found().includes(id)), allowed);
      if (found().length < want.size) await this.sweep(new Map(), new AbortController().signal);
    }
    this.remember();
    return found();
  }

  /** One TCP check at each lost player's last address: open -> its manifest (is it still
   * that player?); refused -> it is there, busy with another client. */
  private async checkLastHosts(ids: string[], allowed: PlayerAllow): Promise<void> {
    await Promise.all(
      ids.map(async (id) => {
        const r = this.players.get(id);
        if (!r || !allowed(r.host)) return;
        const [h, port] = splitHost(r.host);
        const answer = await (this.deps.probePort ?? probePort)(h, port, REACH_MS).catch(() => false as const);
        if (answer === "refused") {
          this.noteBusy(id);
          progress(`${r.name}: at ${r.host}, busy with another client`);
          return;
        }
        if (answer !== true) return;
        const t = await (this.deps.resolve ?? resolveTarget)(r.host, this.resolveOpts(r.host, SWEEP_MANIFEST_MS)).catch(() => null);
        if (t?.manifest?.device?.id?.toUpperCase() === id) {
          this.upsert(r.host, t, r.sources[0] ?? "remembered", "manifest");
          progress(`${r.name}: back at ${r.host}`);
        }
      }),
    );
  }

  /** This pass's allow-list (everything, when none is set). */
  private allowGate(): PlayerAllow {
    return this.deps.allow?.() ?? ALLOW_ALL;
  }

  private rememberedByHost(host: string): [string, RememberedPlayer] | undefined {
    return Object.entries(this.config.players).find(([, p]) => p.host === host);
  }

  /** An mDNS advert for a host already handled: add the source, refresh the name. */
  private noteAdvert(host: string, a: Advert): void {
    const rec = this.byHost(host);
    if (!rec) return;
    if (!rec.sources.includes("mdns")) rec.sources.push("mdns");
    if (a.txt["name"] && rec.checked !== "session") rec.name = a.txt["name"];
  }

  private upsertIdentity(
    host: string,
    who: Identity,
    source: Source,
    rem: RememberedPlayer | undefined,
    checked: NonNullable<PlayerRecord["checked"]>,
  ): PlayerRecord {
    const id = who.id.toUpperCase();
    const prevHost = this.supersede(host, id);
    const prev = this.players.get(id);
    if (prev && prev.host !== host) this.moved(prev, host);
    const manifest = prev?.manifest ?? rem?.manifest ?? this.config.players[id]?.manifest ?? null;
    // A session's certificate is judged against the pin remembered for THIS id: a
    // different one (factory reset / impostor) never replaces it.
    const trust = who.pin ? this.judge(id, who.pin) : prev?.trust;
    const pin = trust && !trusted(trust) ? this.config.players[id]?.pin : (who.pin ?? rem?.pin ?? this.config.players[id]?.pin);
    const rec: PlayerRecord = {
      id,
      name: who.name || prev?.name || host,
      host,
      ...(who.fw ? { fw: who.fw } : prev?.fw ? { fw: prev.fw } : {}),
      manifest,
      target: knownTarget(host, { ...(pin ? { pin } : {}), manifest }),
      sources: [...new Set([...(prev?.sources ?? []), ...(prevHost && !isMacId(prevHost.id) ? prevHost.sources : []), source])],
      // Taken from the cache, nothing answered: it was last seen when the cache says
      // (the bridge's screens would otherwise call every remembered player "ok" for
      // a while after each restart).
      lastSeen: checked === "cached" ? prev?.lastSeen || rememberedSeen(rem ?? this.config.players[id]) : Date.now(),
      checked,
      ...(trust ? { trust } : {}),
    };
    this.players.set(id, rec);
    this.own(host, id);
    return rec;
  }

  private upsert(host: string, t: Target, source: Source, checked: NonNullable<PlayerRecord["checked"]>): PlayerRecord {
    const mid = t.manifest?.device?.id?.toUpperCase();
    const remembered = this.rememberedByHost(host);
    const id = mid ?? this.byHost(host)?.id ?? this.owners.get(host) ?? remembered?.[0] ?? `host:${host}`;
    // Another record at this host (a `host:` placeholder, or a player that used to
    // have this IP) is superseded by what answers here now.
    const atHost = this.byHost(host);
    if (atHost && atHost.id !== id && (mid !== undefined || atHost.id.startsWith("host:"))) this.supersede(host, id);
    const prev = this.players.get(id) ?? (atHost?.id === id ? atHost : undefined);
    if (prev && prev.host !== host && t.reachable) this.moved(prev, host);
    const rec: PlayerRecord = {
      id,
      name: t.manifest?.device?.name ?? prev?.name ?? remembered?.[1].name ?? host,
      host,
      ...(t.manifest?.firmware?.version
        ? { fw: t.manifest.firmware.version }
        : prev?.fw
          ? { fw: prev.fw }
          : remembered?.[1].fw
            ? { fw: remembered[1].fw }
            : {}),
      manifest: t.manifest ?? prev?.manifest ?? remembered?.[1].manifest ?? null,
      ...(t.manifestError ? { manifestError: t.manifestError } : {}),
      target: t,
      sources: [...new Set([...(prev?.sources ?? []), source])],
      lastSeen: t.reachable ? Date.now() : (prev?.lastSeen ?? 0),
      checked,
      ...(t.trust ? { trust: t.trust } : prev?.trust ? { trust: prev.trust } : {}),
    };
    // An unreachable player keeps the address it was last seen at, not the one
    // that just failed (unless that is all there is).
    if (!t.reachable && prev && prev.host !== host && isMacId(id)) return prev;
    this.players.set(id, rec);
    if (t.reachable) this.own(host, id);
    return rec;
  }

  /** `host` (if explicit) is player `id`'s address. */
  private own(host: string, id: string): void {
    if (isMacId(id) && this.explicit.includes(host)) this.owners.set(host, id);
  }

  /** Player `rec` answered at `host`, not at its old address: forget the old one. */
  private moved(rec: PlayerRecord, host: string): void {
    const from = rec.host;
    if (from === host) return;
    progress(`${rec.name} moved: ${from} -> ${host}`);
    this.dropStaleHost(from, rec.id);
  }

  /** Drop `host` as an address of player `id`: from the explicit hosts (when it was
   * this player's) and any placeholder record still there. */
  private dropStaleHost(host: string, id: string): void {
    if (this.owners.get(host) === id || this.config.players[id]?.host === host) {
      const i = this.explicit.indexOf(host);
      if (i >= 0) this.explicit.splice(i, 1);
      this.owners.delete(host);
    }
    const stale = this.players.get(`host:${host}`);
    if (stale) this.players.delete(stale.id);
  }

  /** The record at `host` — the one that answers there, when a player that used
   * to have that address is still listed (unreachable) too. */
  private byHost(host: string): PlayerRecord | undefined {
    const at = [...this.players.values()].filter((p) => p.host === host);
    return at.find((p) => p.checked !== "unreachable") ?? at[0];
  }

  /** Another record at `host` than player `id`'s now answering there: a `host:`
   * placeholder is merged away; another player (its old address, reused) is kept,
   * as unreachable, for the search to find where it went. */
  private supersede(host: string, id: string): PlayerRecord | undefined {
    const other = [...this.players.values()].find((p) => p.host === host && p.id !== id);
    if (!other) return undefined;
    if (isMacId(other.id)) this.markUnreachable(other.id, `not at ${host} any more (${id} answers there now)`);
    else this.players.delete(other.id);
    return other;
  }

  /** A /ws session reached `host` and its Welcome named it: key the record by
   * MAC, folding duplicates (the same player reached by two hosts). Returns the
   * surviving record. `pin` is the session's certificate (trust on first use). */
  identify(host: string, w: { mac: string; deviceName: string; fwVersion: string }, pin?: string): PlayerRecord | undefined {
    const at = this.byHost(host);
    if (!at || !w.mac) return at;
    const id = w.mac.toUpperCase();
    // Another player's record at this address (its IP reused): it stays that
    // player's (unreachable); this one gets its own record.
    const rec: PlayerRecord =
      isMacId(at.id) && at.id !== id
        ? (this.supersede(host, id),
          this.players.get(id) ?? { id, name: w.deviceName || host, host, manifest: null, sources: [...at.sources], target: knownTarget(host), lastSeen: Date.now() })
        : at;
    rec.checked = "session";
    if (pin) {
      const v = this.judge(id, pin);
      rec.trust = v;
      // Trusted (first sight / known / legacy re-pin): pin to what it presented.
      if (trusted(v) && rec.target) rec.target = { ...rec.target, tls: { pinSha256: v.pin } };
    }
    const dup = this.players.get(id);
    if (dup && dup !== rec) {
      // The player's own record (by id) wins, at the host that just answered: a
      // session there is the freshest word on where it is.
      dup.sources = [...new Set([...dup.sources, ...rec.sources])];
      this.players.delete(rec.id);
      if (dup.host !== host) {
        this.moved(dup, host);
        dup.host = host;
        dup.target = rec.target ?? knownTarget(host, { manifest: dup.manifest });
      }
      if (rec.trust) dup.trust = rec.trust;
      dup.checked = "session";
      delete dup.manifestError;
      dup.name = w.deviceName || dup.name;
      if (w.fwVersion) dup.fw = w.fwVersion;
      dup.lastSeen = Date.now();
      this.own(host, id);
      this.remember();
      return dup;
    }
    this.players.delete(rec.id);
    rec.id = id;
    delete rec.manifestError;
    if (rec.host !== host) {
      this.moved(rec, host);
      rec.host = host;
      rec.target = { ...knownTarget(host, { manifest: rec.manifest }), ...(rec.target?.tls.pinSha256 ? { tls: rec.target.tls } : {}) };
    }
    this.own(host, id);
    rec.name = w.deviceName || rec.name;
    if (w.fwVersion) rec.fw = w.fwVersion;
    rec.lastSeen = Date.now();
    this.players.set(id, rec);
    this.remember();
    return rec;
  }

  /** A remembered player didn't answer at its last host (a new DHCP lease?): look
   * for its mDNS advert (TXT id = its MAC) and move the record there. Returns the
   * moved record, or undefined when mDNS doesn't see it. */
  async relocate(id: string, opts: { mdns?: boolean; mdnsMs?: number; sweep?: boolean; keepReach?: boolean } = {}): Promise<PlayerRecord | undefined> {
    const rec = this.players.get(id);
    if (!rec) return undefined;
    const from = rec.host;
    const hit = (await this.locate([id], opts)).includes(id) ? this.players.get(id) : undefined;
    if (!hit || hit.host === from) return undefined;
    return hit;
  }

  /** Keep a manifest read later (a toolchain lookup), so it isn't read again. */
  noteManifest(id: string, manifest: Manifest): void {
    const rec = this.players.get(id);
    if (rec) rec.manifest = manifest;
    this.remember();
  }

  private remember(): void {
    let changed = false;
    for (const p of this.players.values()) {
      if (p.id.startsWith("host:")) continue;
      const old = this.config.players[p.id];
      // Only a trusted verdict moves the remembered pin; a changed/mismatched
      // certificate never overwrites it (trust_player does, on the user's word).
      const pin = p.trust && !trusted(p.trust) ? old?.pin : p.target?.tls.pinSha256;
      const manifest = p.manifest ?? old?.manifest;
      const next: RememberedPlayer = {
        host: p.host,
        name: p.name,
        ...(p.fw ? { fw: p.fw } : {}),
        ...(pin ? { pin } : {}),
        lastSeen: new Date(p.lastSeen || Date.now()).toISOString(),
        ...(manifest ? { manifest } : {}),
        ...(old?.used ? { used: old.used } : {}),
      };
      if (
        !old ||
        old.host !== next.host ||
        old.name !== next.name ||
        old.fw !== next.fw ||
        old.pin !== next.pin ||
        (!!next.manifest && JSON.stringify(old.manifest) !== JSON.stringify(next.manifest))
      ) {
        this.config.players[p.id] = next;
        changed = true;
      }
    }
    if (changed) this.persist();
  }

  /** Re-trust a player whose certificate changed (the user confirmed a factory
   * reset): accept the certificate it presents now. Returns the new pin, or null
   * when there is nothing to re-trust. */
  retrust(id: string): string | null {
    const rec = this.players.get(id);
    if (!rec?.trust || rec.trust.kind !== "changed") return null;
    const pin = rec.trust.presented;
    rec.trust = { kind: "known", pin };
    if (rec.target) rec.target = { ...rec.target, tls: { pinSha256: pin } };
    const old = this.config.players[id];
    this.config.players[id] = { ...(old ?? { host: rec.host }), pin };
    this.persist();
    return pin;
  }

  forget(id: string): boolean {
    const had = this.players.delete(id) || id in this.config.players;
    delete this.config.players[id];
    this.persist();
    return had;
  }
}

/** When a remembered player was last seen (ms since the epoch; 0 = unknown). */
function rememberedSeen(rem: RememberedPlayer | undefined): number {
  const t = rem?.lastSeen ? Date.parse(rem.lastSeen) : NaN;
  return Number.isFinite(t) ? t : 0;
}

export function splitHost(h: string): [string, number] {
  const m = /^(.*):(\d+)$/.exec(h);
  return m && !m[1]!.includes(":") ? [m[1]!, Number(m[2])] : [h, 443];
}

/** Interfaces that are never the players' LAN: VPN / overlay tunnels (Tailscale,
 * WireGuard, macOS utun, ZeroTier, PPP). */
const TUNNEL_IFACE = /^(tailscale|utun|tun|tap|wg|zt|ppp|ipsec)/i;
/** Host-internal virtual networks (container / VM bridges): never the players' LAN,
 * and must not use up the two-LAN cap before the real Wi-Fi/Ethernet is reached. */
const VIRTUAL_IFACE = /^(docker|br-|veth|virbr|vnet|lxc|lxd|cni|flannel|podman|vboxnet|vmnet|kube)/i;

type Iface = { address: string; netmask: string; family: string | number; internal: boolean };

const ipv4 = (a: string): number => a.split(".").reduce((n, o) => n * 256 + (Number(o) & 255), 0);
const dotted = (n: number): string => [24, 16, 8, 0].map((b) => (n >>> b) & 255).join(".");

/**
 * Every host of this machine's local IPv4 LANs (at most two), excluding its own addresses:
 * the interface's subnet when it is a /24 or smaller, else the /24 around the
 * address. Only on-link LANs: tunnels, Tailscale's CGNAT range (100.64.0.0/10)
 * and point-to-point /31-/32 addresses are skipped. Sweeping the /24 "around" a
 * Tailscale /32 sent 254 SYNs into the tailnet, after which EVERY new outbound TCP
 * connection on the machine went unanswered for ~70 s (the bridge's relay
 * reconnects, and any client on it: SYN backoff made it a 134 s list_players).
 * Container/VM bridges (docker0, br-*, virbr*…) are skipped too. 169.254.0.0/16 is
 * NOT skipped: some home networks use part of it as an ordinary routed subnet, and
 * an address reported with a /16 mask sweeps the /24 around it.
 */
export function localSweepHosts(ifaces: NodeJS.Dict<Iface[]> = networkInterfaces()): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const mine = new Set(Object.values(ifaces).flatMap((as) => (as ?? []).map((a) => a.address)));
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (TUNNEL_IFACE.test(name) || VIRTUAL_IFACE.test(name)) continue;
    for (const a of addrs ?? []) {
      if ((a.family !== "IPv4" && a.family !== 4) || a.internal) continue;
      const ip = ipv4(a.address);
      if (ip >>> 22 === ipv4("100.64.0.0") >>> 22) continue; // 100.64.0.0/10: CGNAT / Tailscale
      const mask = ipv4(a.netmask);
      const prefix = Math.clz32(~mask); // leading one bits (a contiguous netmask)
      if (prefix >= 31) continue; // point-to-point: no neighbours to find
      const net = prefix >= 24 ? (ip & mask) >>> 0 : (ip & 0xffffff00) >>> 0;
      const size = prefix >= 24 ? 2 ** (32 - prefix) : 256;
      const key = `${dotted(net)}/${size}`;
      if (seen.has(key) || seen.size >= 2) continue;
      seen.add(key);
      for (let i = 1; i < size - 1; i++) {
        const h = dotted(net + i);
        if (!mine.has(h)) out.push(h);
      }
    }
  }
  return out;
}

/**
 * Does `host:port` accept a TCP connection within `ms`? Closed gracefully (FIN,
 * then wait for the peer's close) rather than reset: the player's single listener
 * must be back in LISTEN before the session's SYN arrives, or that SYN is dropped
 * and costs a 1 s retransmit.
 */
export function probePort(host: string, port: number, ms: number): Promise<boolean | "refused"> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    let up = false;
    let settled = false;
    const done = (ok: boolean | "refused") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      s.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(up), ms);
    s.once("connect", () => {
      up = true;
      s.end();
      // The peer's FIN (or a short grace) ends the probe.
      setTimeout(() => done(true), 150).unref();
    });
    s.on("data", () => undefined);
    s.once("close", () => done(up));
    // A reset to the SYN: something is there and said no. On a Splanc player that means
    // its one Wi-Fi session is busy with another client (it never closes its listener).
    s.once("error", (e: NodeJS.ErrnoException) => done(up || (e.code === "ECONNREFUSED" ? "refused" : false)));
  });
}

/** Run `fn` over `items`, at most `width` at a time (stops taking new items on `signal`). */
export async function pool<T>(items: T[], width: number, fn: (t: T) => Promise<void>, signal?: AbortSignal): Promise<void> {
  let i = 0;
  const worker = async () => {
    while (i < items.length && !signal?.aborted) {
      const t = items[i++]!;
      await fn(t).catch(() => undefined);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
}
