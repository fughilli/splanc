/**
 * Find a saved lamp again after it stopped answering at its saved address (soak finding
 * F3): a power cut, a reboot onto a new DHCP lease, and the app kept dialing the old
 * IP ("connecting (3)…", then "trust needed") forever.
 *
 * A lamp is identified by its MAC (welcome.mac, KnownDevice.bleMac), never by its IP:
 * an IP can move between fixtures. So this module only *proposes* addresses, dials
 * them, and adopts one only when the welcome there carries the saved
 * MAC (and, when the lamp reports it and a pin exists, the pinned certificate).
 *
 * Where a lamp can be now, in the order tried:
 *   1. the saved address itself (a slow reboot, or a lamp that was briefly busy), and for a
 *      lamp saved under its name the last address before that (KnownDevice.lastAddr);
 *   2. what discovery heard for this MAC (net/discovery.ts): the iOS app's native
 *      Bonjour browse (`_splanc._tcp`, TXT id = MAC) and a paired bridge's player list
 *      (it browses mDNS and sweeps the LAN itself);
 *   3. the lamp's own mDNS host name, `splanc-<last 6 hex of the MAC>.local`
 *      (firmware/mdns host_label). Its certificate's only SAN is that name
 *      (docs/design/per-device-cert.md), so a browser's trust in it survives every
 *      later address change: once a lamp is reached by its name, F3 cannot recur.
 *      Not by itself on a phone or tablet ({@link nameOnTapOnly}): one lookup while the
 *      lamp is off can make the phone lose that name, for every app on it, until its Wi-Fi
 *      reconnects (#2168). There the user is offered the page under the name instead.
 *
 * Not tried, on purpose:
 *   - a sweep of the /24: in a browser, a lamp whose certificate this browser has not
 *     trusted at that IP fails exactly like an absent host, so a sweep cannot verify
 *     anything there; and every probe of another lamp takes one of its one or two TLS
 *     slots. The bridge sweeps from a process that can pin, so (2) covers it.
 *   - asking a mesh gateway for the member's address: the lamp being looked for is
 *     the app's one connection, so no other lamp is connected to ask.
 *
 * Never two sockets to one host: addresses are dialed one after another, and only the
 * lamp's name beside them (the caller pauses its own retries of the saved address, or
 * skips that address), a
 * host that has a live client (connectionRegistry) is read from that client instead of
 * dialed, and each probe registers itself there while it runs so the background prober
 * multiplexes onto it rather than opening a second handshake. The search stops at the
 * first match.
 */

import { LedMapperClient, ConnectFailedError, type SocketFactory } from "./client";
import { connectionRegistry, deviceHostKey } from "./connectionRegistry";
import { decideCert } from "./deviceTrust";
import { normalizeMac, type FoundFixture } from "./discovery";
import { isNativePlatform } from "./native";
import { isLocalName, type KnownDevice } from "../store/deviceStore";

/** How a candidate address was proposed. */
export type RedialSource = "saved" | "last_addr" | "discovery" | "mdns_name";

export interface RedialCandidate {
  url: string;
  source: RedialSource;
}

/** What dialing one candidate gave. */
export type ProbeOutcome =
  | {
      kind: "welcome";
      mac: string;
      deviceName: string;
      /** The certificate SHA-256 the lamp reports (get_tls_info), when it does. */
      certSha256?: string;
    }
  /** Closed or refused before a welcome: an untrusted certificate (a browser), the
   * lamp refusing a second client, or nothing listening. */
  | { kind: "failed" }
  /** Nothing answered within the connect bound. */
  | { kind: "timeout" }
  /** Another client of this app is mid-handshake to that host: not dialed. */
  | { kind: "busy" };

export interface RedialAttempt extends RedialCandidate {
  outcome: ProbeOutcome["kind"];
  /** How long the attempt took (ms). */
  ms: number;
  /** Why a welcome there was not adopted. */
  rejected?: "other_mac" | "cert_changed";
  /** The MAC that answered (on a mismatch). */
  mac?: string;
}

export type RedialResult =
  | { kind: "found"; url: string; source: RedialSource; deviceName: string; tried: RedialAttempt[] }
  | {
      kind: "not_found";
      tried: RedialAttempt[];
      /** The lamp's mDNS name, when the trust prompt should point there (https://<name>/): it
       * failed fast (not a timeout), which in a browser is what a certificate not yet trusted
       * under that name looks like, or it was left to the user ({@link RedialDeps.nameOnTap}). */
      nameUntrusted: string | null;
      /** The lamp answered (its MAC) with a certificate other than the pinned one: only the
       * user can say whether it was reset, so the caller asks. */
      certChanged: { url: string; reported: string } | null;
    };

export interface RedialDeps {
  /** Dial one address and read its welcome (see {@link probeIdentity}). */
  probe(url: string, signal?: AbortSignal): Promise<ProbeOutcome>;
  /** Fixtures discovery currently knows (native mDNS, the bridge). */
  found(): readonly FoundFixture[] | Promise<readonly FoundFixture[]>;
  /** The certificate pin remembered for a MAC (net/deviceTrust.ts certPins). */
  pinFor(mac: string): string | undefined;
  /** Each attempt as it completes (the app log). */
  onAttempt?(a: RedialAttempt): void;
  /** Don't dial the saved address (the app's own client keeps retrying it). */
  skipSaved?: boolean;
  /** The user just confirmed the certificate under the lamp's own name: try that early, and
   * a few times. The browser keeps spare connections to the page they confirmed it on, and
   * each holds the lamp's one connection for seconds: a try is refused or not answered. */
  nameConfirmed?: boolean;
  /** Look up no `.local` name unless the user just opened the lamp's page under it
   * ({@link nameOnTapOnly}); a lamp saved under its name is still dialed there. */
  nameOnTap?: boolean;
}

/** Whether this is a phone or tablet, where a lamp's `.local` name is looked up only when the
 * user asks for it: Android's system remembers a name it once didn't find, and iOS is treated
 * alike until measured. A touch screen on plain Linux counts too: that is how an Android
 * tablet's browser presents itself when it asks for desktop pages. */
export function nameOnTapOnly(
  nav: { userAgent?: string; platform?: string; maxTouchPoints?: number } | undefined = globalThis.navigator,
  native = isNativePlatform(),
): boolean {
  const ua = nav?.userAgent ?? "";
  const touch = (nav?.maxTouchPoints ?? 0) > 1;
  return native || /Android|iP(hone|ad|od)/i.test(ua) || (touch && (nav?.platform === "MacIntel" || /X11; Linux/.test(ua)));
}

const NAME_TRIES = 4;
const NAME_RETRY_MS = 1_500;
/** What the known addresses get before a name the user just confirmed is tried beside them. */
const NAME_HEAD_START_MS = 3_000;
/** Pause between passes over the addresses while the name is still being looked for. */
const ADDRESS_RETRY_MS = 5_000;

/** The lamp's mDNS host name, from its MAC ("splanc-ddeeff.local"), "" without one.
 * Matches firmware/mdns host_label and the certificate's DNS SAN. */
export function mdnsHostName(mac: string | undefined): string {
  const n = normalizeMac(mac).replace(/:/g, "").toLowerCase();
  return n ? `splanc-${n.slice(-6)}.local` : "";
}

/** The control socket at the address a lamp gave in its greeting (Welcome.address, packed
 * 192.168.50.1 = 0xC0A83201). Null when it gave none (firmware up to 1.19.5, any path but the
 * direct Wi-Fi one) or something that isn't an address in a home network. */
export function addressUrl(packed: number | undefined): string | null {
  const [a, b, c, d] = [24, 16, 8, 0].map((n) => ((packed ?? 0) >>> n) & 255) as [number, number, number, number];
  const home = a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254);
  return home ? wssFor(`${a}.${b}.${c}.${d}`) : null;
}

function wssFor(host: string): string {
  return `wss://${host}/ws`;
}

/** Where to look for `dev`, in order, one per host. Pure. */
export function redialCandidates(dev: Pick<KnownDevice, "wssUrl" | "bleMac" | "lastAddr">, found: readonly FoundFixture[]): RedialCandidate[] {
  const mac = normalizeMac(dev.bleMac);
  const out: RedialCandidate[] = [];
  const seen = new Set<string>();
  const add = (url: string, source: RedialSource): void => {
    const key = deviceHostKey(url).toLowerCase();
    if (!url || seen.has(key)) return;
    seen.add(key);
    out.push({ url, source });
  };
  add(dev.wssUrl, "saved");
  if (dev.lastAddr) add(dev.lastAddr, "last_addr");
  if (mac) {
    for (const f of [...found].sort((a, b) => b.seenAt - a.seenAt)) if (f.id === mac) add(f.url, "discovery");
    add(wssFor(mdnsHostName(mac)), "mdns_name");
  }
  return out;
}

/**
 * Look for `dev` and stop at the first address whose welcome carries its MAC and whose
 * reported certificate, when there is a pin to compare, is the pinned one. A different MAC
 * there is another fixture: not adopted.
 *
 * Two lanes. The addresses go first, one after another, and are tried again for as long as
 * the lamp's own name is being looked for: whether a phone finds a `.local` name is up to
 * its network and its system, so that lookup must never keep a known address waiting.
 */
export async function findDevice(dev: Pick<KnownDevice, "wssUrl" | "bleMac" | "lastAddr">, deps: RedialDeps): Promise<RedialResult> {
  const mac = normalizeMac(dev.bleMac);
  const tried: RedialAttempt[] = [];
  let nameUntrusted: string | null = null;
  let certChanged: { url: string; reported: string } | null = null;
  if (!mac) return { kind: "not_found", tried, nameUntrusted, certChanged };

  const byName = (c: RedialCandidate): boolean => deviceHostKey(c.url).toLowerCase() === mdnsHostName(mac);
  const noName = !!deps.nameOnTap && !deps.nameConfirmed;
  const wanted = (c: RedialCandidate): boolean =>
    !(deps.skipSaved && c.source === "saved") && !(noName && c.source !== "saved" && isLocalName(c.url));
  const known = redialCandidates(dev, []).filter(wanted);
  const names = known.filter(byName);
  const stop = new AbortController();
  let hit: Extract<RedialResult, { kind: "found" }> | null = null;

  /** Dial one candidate; true when the search is over. */
  const look = async (c: RedialCandidate, last = true): Promise<boolean> => {
    if (stop.signal.aborted) return true;
    const from = Date.now();
    const o = await deps.probe(c.url, stop.signal).catch((): ProbeOutcome => ({ kind: "failed" }));
    if (stop.signal.aborted) return true;
    if (!last && (o.kind === "failed" || o.kind === "timeout")) return false;
    const a: RedialAttempt = { ...c, outcome: o.kind, ms: Date.now() - from };
    if (o.kind === "welcome") {
      if (normalizeMac(o.mac) !== mac) {
        a.rejected = "other_mac";
        a.mac = o.mac;
      } else if (decideCert(deps.pinFor(mac), o.certSha256 ? { certSha256: o.certSha256 } : null).kind === "changed") {
        a.rejected = "cert_changed";
        certChanged ??= { url: c.url, reported: o.certSha256! };
      }
    }
    tried.push(a);
    deps.onAttempt?.(a);
    if (o.kind === "welcome" && !a.rejected) {
      hit = { kind: "found", url: c.url, source: c.source, deviceName: o.deviceName, tried };
      stop.abort();
      return true;
    }
    if (c.source === "mdns_name" && o.kind === "failed") nameUntrusted = deviceHostKey(c.url);
    return false;
  };

  let namesDone = names.length === 0;
  let firstPassDone: () => void = () => undefined;
  const firstPass = new Promise<void>((r) => (firstPassDone = r));

  const addressLane = async (): Promise<void> => {
    // The known addresses before anything is waited for, discovery included.
    for (const c of known) if (!byName(c) && (await look(c))) return;
    const seen = new Set(known.map((c) => c.url));
    const heard = redialCandidates(dev, await deps.found()).filter((c) => wanted(c) && !byName(c) && !seen.has(c.url));
    for (const c of heard) if (await look(c)) return;
    firstPassDone();
    const all = [...known.filter((c) => !byName(c)), ...heard].filter((c) => !tried.some((t) => t.url === c.url && t.rejected));
    while (all.length > 0 && !namesDone) {
      await pause(ADDRESS_RETRY_MS, stop.signal);
      for (const c of all) {
        if (namesDone || stop.signal.aborted) return;
        if (await look(c, false)) return;
      }
    }
  };

  const nameLane = async (): Promise<void> => {
    // Just confirmed under its name: the user is waiting, so only a short head start.
    await (deps.nameConfirmed ? Promise.race([firstPass, pause(NAME_HEAD_START_MS, stop.signal)]) : Promise.race([firstPass, aborted(stop.signal)]));
    const tries = deps.nameConfirmed ? NAME_TRIES : 1;
    for (const c of names) {
      for (let i = 1; i <= tries; i++) {
        const before = tried.length;
        if (await look(c, i === tries)) return;
        if (tried.slice(before).some((t) => t.url === c.url)) break; // it answered, or that was the last try
        await pause(NAME_RETRY_MS, stop.signal);
      }
    }
    namesDone = true;
  };

  await Promise.all([addressLane(), nameLane()]);
  // Not looked up: the user can still try it, with one tap.
  if (noName && !isLocalName(dev.wssUrl)) nameUntrusted = mdnsHostName(mac);
  return hit ?? { kind: "not_found", tried, nameUntrusted, certChanged };
}

function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((r) => (signal.aborted ? r() : signal.addEventListener("abort", () => r(), { once: true })));
}

/** Wait `ms`, or less when the search ends. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return Promise.race([new Promise<void>((r) => setTimeout(r, ms)), aborted(signal)]);
}

/** Bound on reading the certificate report after the welcome (ms). */
const TLS_INFO_TIMEOUT_MS = 3_000;

/**
 * Dial `url` once and read who answers: the welcome's MAC and name, and the
 * certificate it reports (when it has get_tls_info). A host that already has a client
 * of this app is read from that client (or skipped while it is mid-handshake), never
 * dialed beside it. `socketFactory`: the native cert-pinning bridge, when there is one.
 */
export async function probeIdentity(
  url: string,
  opts: { socketFactory?: SocketFactory; connectTimeoutMs?: number; signal?: AbortSignal } = {},
): Promise<ProbeOutcome> {
  const live = connectionRegistry.clientFor(url);
  if (live) {
    const w = live.welcome;
    return w ? { kind: "welcome", mac: w.mac, deviceName: w.deviceName } : { kind: "busy" };
  }
  const client = new LedMapperClient(url, {
    ...(opts.socketFactory ? { socketFactory: opts.socketFactory, certTrustPossible: false } : {}),
    ...(opts.connectTimeoutMs ? { connectTimeoutMs: opts.connectTimeoutMs } : {}),
  });
  connectionRegistry.register(client);
  const { signal } = opts;
  const gone = signal ? aborted(signal).then((): never => { throw new Error("search over"); }) : null;
  try {
    const w = await (gone ? Promise.race([client.connect(), gone]) : client.connect());
    let certSha256: string | undefined;
    if (client.certSha256) certSha256 = client.certSha256;
    else if ((w.features ?? []).includes("tls_info")) {
      const timeout = new Promise<null>((r) => setTimeout(() => r(null), TLS_INFO_TIMEOUT_MS));
      const info = await Promise.race([client.getTlsInfo().catch(() => null), timeout]);
      if (info?.certSha256) certSha256 = info.certSha256;
    }
    return { kind: "welcome", mac: w.mac, deviceName: w.deviceName, ...(certSha256 ? { certSha256 } : {}) };
  } catch (e) {
    const r = e instanceof ConnectFailedError ? e.refusal : null;
    // It answered and wasn't used: the caller compares who it is and which certificate it has.
    if (r?.reported) return { kind: "welcome", mac: r.mac, deviceName: r.deviceName, certSha256: r.reported };
    return e instanceof ConnectFailedError && e.kind === "timeout" ? { kind: "timeout" } : { kind: "failed" };
  } finally {
    connectionRegistry.unregister(client);
    client.close("closed");
  }
}
