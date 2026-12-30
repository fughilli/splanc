/**
 * New-fixture onboarding state (D-259): the name the user gave a fixture while
 * flashing or setting it up (applied once the app connects to it), and which
 * devices have already been through (or skipped) the new-fixture setup flow.
 *
 * Pure decisions are exported for tests/newFixture.test.ts; storage is
 * best-effort (sessionStorage for the pending name, localStorage for "seen").
 */

import type { LedMapperClient } from "../net/client";
import type { SafeStartFields } from "../net/safeStart";

/** The firmware keeps a device name of at most this many UTF-8 bytes. */
export const MAX_NAME_BYTES = 32;

/** A name the user typed, trimmed and cut to the firmware's limit (on a whole
 * character). Empty when nothing usable was typed. */
export function normalizeFixtureName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  const enc = new TextEncoder();
  if (enc.encode(name).length <= MAX_NAME_BYTES) return name;
  let out = "";
  for (const ch of name) {
    if (enc.encode(out + ch).length > MAX_NAME_BYTES) break;
    out += ch;
  }
  return out.trim();
}

/** A name waiting for its fixture. `mac` (from the flasher) pins it to one board;
 * without it, the next fixture the app connects to within the window takes it. */
export interface PendingName {
  name: string;
  mac?: string;
  at: number;
}

/** How long a name waits for its fixture (flash, then set up Wi-Fi, then connect). */
export const PENDING_TTL_MS = 30 * 60 * 1000;

function normMac(mac: string | undefined): string {
  return (mac ?? "").replace(/[^0-9a-f]/gi, "").toLowerCase();
}

/** Does the pending name belong to the fixture that just connected? */
export function pendingMatches(p: PendingName | null, welcomeMac: string | undefined, now: number): boolean {
  if (!p || !p.name) return false;
  if (now - p.at > PENDING_TTL_MS || now < p.at) return false;
  if (!p.mac) return true;
  return normMac(p.mac) !== "" && normMac(p.mac) === normMac(welcomeMac);
}

const PENDING_KEY = "splanc.newFixture.pendingName";
const SEEN_KEY = "splanc.newFixture.seen";
const NAMED_KEY = "splanc.newFixture.named";

function store(kind: "session" | "local"): Storage | null {
  try {
    return kind === "session" ? globalThis.sessionStorage ?? null : globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export const pendingName = {
  get(): PendingName | null {
    try {
      const raw = store("session")?.getItem(PENDING_KEY);
      if (!raw) return null;
      const p = JSON.parse(raw) as PendingName;
      return typeof p?.name === "string" && typeof p.at === "number" ? p : null;
    } catch {
      return null;
    }
  },
  set(name: string, mac?: string, now = Date.now()): void {
    const n = normalizeFixtureName(name);
    try {
      if (!n) store("session")?.removeItem(PENDING_KEY);
      else store("session")?.setItem(PENDING_KEY, JSON.stringify({ name: n, ...(mac ? { mac } : {}), at: now }));
    } catch {
      // storage off: the name is simply not carried over
    }
  },
  clear(): void {
    try {
      store("session")?.removeItem(PENDING_KEY);
    } catch {
      // nothing to clear
    }
  },
};

/** A remembered list of devices, by stable device id. */
const deviceList = (key: string) => ({
  has(deviceId: string): boolean {
    return this.all().includes(deviceId);
  },
  all(): string[] {
    try {
      const v = JSON.parse(store("local")?.getItem(key) ?? "[]") as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  },
  mark(deviceId: string): void {
    const all = this.all();
    if (all.includes(deviceId)) return;
    try {
      store("local")?.setItem(key, JSON.stringify([...all, deviceId].slice(-200)));
    } catch {
      // storage off: the flow may be offered again next time
    }
  },
});

/** Devices that have had the new-fixture setup offered. */
export const setupSeen = deviceList(SEEN_KEY);

/** Devices whose name was typed while adding them: still new until the setup was offered. */
export const namedWhenAdded = deviceList(NAMED_KEY);

/** Should connecting to this fixture open the new-fixture setup? Only for a
 * fixture nobody has set up yet (fixtureIsNew), never twice for the same device, and
 * never while the user is in the middle of something that owns the screen. */
export function shouldOfferSetup(o: {
  deviceId: string | null;
  isNew: boolean | null;
  seen: boolean;
  route: string;
}): boolean {
  if (!o.deviceId || o.seen) return false;
  if (o.isNew !== true) return false; // set up, or unknown (old firmware, error)
  return OFFER_ROUTES.some((r) => o.route === r || o.route.startsWith(`${r}?`));
}

/** Routes where an automatic jump into setup is welcome (home, browsing, setup). */
const OFFER_ROUTES = ["", "/", "/onboard", "/effects", "/maps", "/settings"];

// -- the flow's steps ---------------------------------------------------------

export type SetupStep = "name" | "leds" | "order" | "done";

/** The flow's screens: the name, the LED count of every output (one screen),
 * the colour order of each output that has LEDs (one screen each), then done. */
export function setupSteps(usedPorts: readonly number[]): { step: SetupStep; port: number }[] {
  const out: { step: SetupStep; port: number }[] = [
    { step: "name", port: 0 },
    { step: "leds", port: 0 },
  ];
  const ports = usedPorts.length > 0 ? usedPorts : [0];
  for (const p of ports) out.push({ step: "order", port: p });
  out.push({ step: "done", port: 0 });
  return out;
}

/** A name somebody gave the fixture, not the factory's "Led Widget <6 hex digits>". */
export function isGivenName(name: string | undefined): boolean {
  return !!name && !/^Led Widget( [0-9A-F]{6})?$/i.test(name);
}

/** Nobody has set this fixture up yet: no map, no LED count, no name of its own (`named`:
 * the app just gave it the one typed while adding it, which doesn't count). Being in a mesh
 * says nothing: a new lamp can join an open one by itself. Null when it can't tell. Also a phone that never saw the fixture must know: a lamp set up
 * elsewhere, but never mapped, was taken for new (#2421). */
export async function fixtureIsNew(
  c: Pick<LedMapperClient, "welcome" | "peekStoredMap" | "getHardwareConfig">,
  named: boolean,
): Promise<boolean | null> {
  if (!named && isGivenName(c.welcome?.deviceName)) return false;
  const noMap = await fixtureHasNoMap(c);
  if (noMap !== true) return noMap === null ? null : false;
  try {
    const hw = await c.getHardwareConfig();
    if ((hw.channels ?? []).some((ch) => (ch.ledCount ?? 0) > 0)) return false; // 0 = never set
  } catch {
    return null;
  }
  return true;
}

/** True when the fixture has no stored map; null when it can't tell. */
export async function fixtureHasNoMap(
  c: Pick<LedMapperClient, "welcome" | "peekStoredMap">,
): Promise<boolean | null> {
  // A lamp in a safe start doesn't load its saved map: whatever it answers, it is not a new
  // fixture, and offering setup there could map over the saved map.
  if ((c.welcome as SafeStartFields | null)?.safeStart) return null;
  try {
    const r = await c.peekStoredMap(16, 6000);
    return r.totalLen <= 0;
  } catch (e) {
    const code = (e as { code?: string }).code;
    const text = e instanceof Error ? e.message : String(e);
    if (code === "no_map" || /no stored map|no_map/i.test(text)) return true;
    return null; // old firmware, timeout: don't guess
  }
}
