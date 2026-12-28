/**
 * Find a saved lamp again after it stopped answering at its saved address (soak finding
 * F3): a power cut, a reboot onto a new DHCP lease, and the app kept dialing the old
 * IP ("connecting (3)…", then "trust needed") forever.
 *
 * A lamp is identified by its MAC (welcome.mac, KnownDevice.bleMac), never by its IP:
 * an IP can move between fixtures. So this module only *proposes* addresses, dials
 * them one at a time, and adopts one only when the welcome there carries the saved
 * MAC (and, when the lamp reports it and a pin exists, the pinned certificate).
 *
 * Where a lamp can be now, in the order tried:
 *   1. the saved address itself (a slow reboot, or a lamp that was briefly busy);
 *   2. what discovery heard for this MAC (net/discovery.ts): the iOS app's native
 *      Bonjour browse (`_splanc._tcp`, TXT id = MAC) and a paired bridge's player list
 *      (it browses mDNS and sweeps the LAN itself);
 *   3. the lamp's own mDNS host name, `splanc-<last 6 hex of the MAC>.local`
 *      (firmware/mdns host_label). Its certificate's only SAN is that name
 *      (docs/design/per-device-cert.md), so a browser's trust in it survives every
 *      later address change: once a lamp is reached by its name, F3 cannot recur.
 *
 * Not tried, on purpose:
 *   - a sweep of the /24: in a browser, a lamp whose certificate this browser has not
 *     trusted at that IP fails exactly like an absent host, so a sweep cannot verify
 *     anything there; and every probe of another lamp takes one of its one or two TLS
 *     slots. The bridge sweeps from a process that can pin, so (2) covers it.
 *   - asking a mesh gateway for the member's address: the lamp being looked for is
 *     the app's one connection, so no other lamp is connected to ask.
 *
 * Never two sockets to one host: candidates are dialed strictly one after another (the
 * caller pauses its own retries of the saved address, or skips that address), a
 * host that has a live client (connectionRegistry) is read from that client instead of
 * dialed, and each probe registers itself there while it runs so the background prober
 * multiplexes onto it rather than opening a second handshake. The search stops at the
 * first match.
 */

import { LedMapperClient, ConnectFailedError, type SocketFactory } from "./client";
import { connectionRegistry, deviceHostKey } from "./connectionRegistry";
import { decideCert } from "./deviceTrust";
import { normalizeMac, type FoundFixture } from "./discovery";
import type { KnownDevice } from "../store/deviceStore";

/** How a candidate address was proposed. */
export type RedialSource = "saved" | "discovery" | "mdns_name";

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
      /** The lamp's mDNS name failed fast (not a timeout): in a browser that is what a
       * certificate not yet trusted under that name looks like, so the trust prompt
       * should point there (https://<name>/). */
      nameUntrusted: string | null;
      /** The lamp answered (its MAC) with a certificate other than the pinned one: only the
       * user can say whether it was reset, so the caller asks. */
      certChanged: { url: string; reported: string } | null;
    };

export interface RedialDeps {
  /** Dial one address and read its welcome (see {@link probeIdentity}). */
  probe(url: string): Promise<ProbeOutcome>;
  /** Fixtures discovery currently knows (native mDNS, the bridge). */
  found(): readonly FoundFixture[];
  /** The certificate pin remembered for a MAC (net/deviceTrust.ts certPins). */
  pinFor(mac: string): string | undefined;
  /** Each attempt as it completes (the app log). */
  onAttempt?(a: RedialAttempt): void;
  /** Don't dial the saved address (the app's own client keeps retrying it). */
  skipSaved?: boolean;
  /** The user just confirmed the certificate under the lamp's own name: try that first, and
   * a few times. The browser keeps spare connections to the page they confirmed it on, and
   * each holds the lamp's one connection for seconds: a try is refused or not answered. */
  nameConfirmed?: boolean;
}

const NAME_TRIES = 4;
const NAME_RETRY_MS = 1_500;

/** The lamp's mDNS host name, from its MAC ("splanc-ddeeff.local"), "" without one.
 * Matches firmware/mdns host_label and the certificate's DNS SAN. */
export function mdnsHostName(mac: string | undefined): string {
  const n = normalizeMac(mac).replace(/:/g, "").toLowerCase();
  return n ? `splanc-${n.slice(-6)}.local` : "";
}

function wssFor(host: string): string {
  return `wss://${host}/ws`;
}

/** Where to look for `dev`, in order, one per host. Pure. */
export function redialCandidates(dev: Pick<KnownDevice, "wssUrl" | "bleMac">, found: readonly FoundFixture[]): RedialCandidate[] {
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
  if (mac) {
    for (const f of [...found].sort((a, b) => b.seenAt - a.seenAt)) if (f.id === mac) add(f.url, "discovery");
    add(wssFor(mdnsHostName(mac)), "mdns_name");
  }
  return out;
}

/**
 * Look for `dev` at each candidate in turn (never two at once) and stop at the first
 * whose welcome carries its MAC and whose reported certificate, when there is a pin to
 * compare, is the pinned one. A different MAC there is another fixture: not adopted.
 */
export async function findDevice(dev: Pick<KnownDevice, "wssUrl" | "bleMac">, deps: RedialDeps): Promise<RedialResult> {
  const mac = normalizeMac(dev.bleMac);
  const tried: RedialAttempt[] = [];
  let nameUntrusted: string | null = null;
  let certChanged: { url: string; reported: string } | null = null;
  if (!mac) return { kind: "not_found", tried, nameUntrusted, certChanged };
  const list = redialCandidates(dev, deps.found());
  if (deps.nameConfirmed) list.sort((a, b) => Number(b.source === "mdns_name") - Number(a.source === "mdns_name"));
  const look = (url: string): Promise<ProbeOutcome> => deps.probe(url).catch((): ProbeOutcome => ({ kind: "failed" }));
  for (const c of list) {
    if (deps.skipSaved && c.source === "saved") continue;
    let o = await look(c.url);
    for (let i = 1; deps.nameConfirmed && c.source === "mdns_name" && (o.kind === "failed" || o.kind === "timeout") && i < NAME_TRIES; i++) {
      await new Promise((done) => setTimeout(done, NAME_RETRY_MS));
      o = await look(c.url);
    }
    const a: RedialAttempt = { ...c, outcome: o.kind };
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
      return { kind: "found", url: c.url, source: c.source, deviceName: o.deviceName, tried };
    }
    if (c.source === "mdns_name" && o.kind === "failed") nameUntrusted = deviceHostKey(c.url);
  }
  return { kind: "not_found", tried, nameUntrusted, certChanged };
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
  opts: { socketFactory?: SocketFactory; connectTimeoutMs?: number } = {},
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
  try {
    const w = await client.connect();
    let certSha256: string | undefined;
    if ((w.features ?? []).includes("tls_info")) {
      const timeout = new Promise<null>((r) => setTimeout(() => r(null), TLS_INFO_TIMEOUT_MS));
      const info = await Promise.race([client.getTlsInfo().catch(() => null), timeout]);
      if (info?.certSha256) certSha256 = info.certSha256;
    }
    return { kind: "welcome", mac: w.mac, deviceName: w.deviceName, ...(certSha256 ? { certSha256 } : {}) };
  } catch (e) {
    return e instanceof ConnectFailedError && e.kind === "timeout" ? { kind: "timeout" } : { kind: "failed" };
  } finally {
    connectionRegistry.unregister(client);
    client.close("closed");
  }
}
