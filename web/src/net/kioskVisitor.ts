/**
 * The visitor's kiosk screen (`#/kiosk?...`, loop/kiosk spec §3.4–§3.6; D-715..D-720),
 * pure parts: no DOM, unit-tested in tests/kioskVisitor.test.ts.
 *
 *  - the route -> the fixture to reach (a kiosk QR link, an old Halloween `#/play?f=` QR,
 *    or nothing: "Find the installation near me"), and the pass kept for the tab only;
 *  - which platform path the visitor gets (connect, "Get the Splanc app", "Scan this with
 *    your phone");
 *  - the screen's state from the connect attempt, the hello and the kiosk status;
 *  - the BLE kiosk marker (scan response manufacturer data 0xFFFF 'K' flags);
 *  - the "now playing" lines (loop position, countdown);
 *  - the kiosk effects from kiosk_effect_mask;
 *  - the install handoff stash (`splanc.kiosk.pending`, 30 min) the installed app takes.
 */

import { b64urlDecode, b64urlEncode, clampLabel, GUEST_PASS_BYTES, parseKioskLink, KIOSK_LINK_VERSION } from "./kioskLink";
import { formatCountdown } from "./kiosk";
import type { LoopNow } from "./loop";

export const KIOSK_PATH = "/kiosk";
/** The Halloween route: old printed QR codes (`#/play?f=SpookySplanc1`) still work. */
export const LEGACY_PLAY_PATH = "/play";
/** The tab's kiosk target (the pass stays in memory and this tab only). */
export const KIOSK_SESSION_KEY = "splanc.kiosk.target";
/** The install handoff (spec §3.4): Chrome and the installed web app share this origin's
 * storage, so the tab leaves the target here before it offers the install. */
export const KIOSK_PENDING_KEY = "splanc.kiosk.pending";
export const KIOSK_PENDING_TTL_MS = 30 * 60_000;
/** The visitor's own effect draft (sessionStorage only, D-717). */
export const KIOSK_SCRATCH_KEY = "splanc.kiosk.scratch";
/** Device records the visitor route made, forgotten when the visit ends (the route never
 * adds a fixture to the phone's own list). */
export const KIOSK_VISITOR_DEVICES_KEY = "splanc.kiosk.visitorDevices";
/** The iPhone app (the public TestFlight used for the Halloween install). */
export const SPLANC_IOS_APP_URL = "https://testflight.apple.com/join/kcqZErAG";
/** The crossfade to a visitor's pick (spec §3.6 step 3). */
export const KIOSK_CROSSFADE_MS = 1500;
/** Manufacturer data company id of the kiosk marker (the reserved test id) and its first byte. */
export const KIOSK_MARKER_COMPANY = 0xffff;
export const KIOSK_MARKER_BYTE = 0x4b; // 'K'

/** Who the visitor came for. */
export interface KioskTarget {
  /** BLE advertised name, or (`prefix`) the mesh kiosk's shared name prefix. */
  fixture: string;
  /** `fixture` is a name prefix: pick the strongest matching fixture. */
  prefix: boolean;
  /** Last 3 MAC bytes (hex) to check against welcome.mac, or "". */
  mac3: string;
  /** The guest pass (16 bytes), or null (an old QR, or the scrubbed address after a reload). */
  pass: Uint8Array | null;
  gen: number;
  label: string;
}

export type RouteTarget = { kind: "target"; target: KioskTarget } | { kind: "damaged" } | { kind: "none" };

/** Printable BLE names only (they go straight into a Bluetooth filter). */
export function parseFixtureName(raw: string | null | undefined): string | undefined {
  const s = (raw ?? "").trim();
  if (!s || s.length > 29 || !/^[\w .-]+$/.test(s)) return undefined;
  return s;
}

/**
 * The fixture a `#/kiosk` (or legacy `#/play`) query asks for:
 *  - a kiosk link (`v=1`): parsed whole when it carries the pass; without `p` (the address
 *    after the scrub, on a reload) the rest is still read and the pass comes from the tab;
 *  - an old Halloween QR (`f=` only, no `v`): that exact name, no pass;
 *  - nothing: no target ("Find the installation near me").
 * A link that is there but broken (wrong version, a bad pass, gen or MAC) is "damaged".
 */
export function kioskTargetFromQuery(query: URLSearchParams | string): RouteTarget {
  const q = typeof query === "string" ? new URLSearchParams(query.replace(/^\?/, "")) : query;
  const v = q.get("v");
  if (v === null) {
    if (!q.has("f")) return { kind: "none" };
    const name = parseFixtureName(q.get("f"));
    return name ? { kind: "target", target: { fixture: name, prefix: false, mac3: "", pass: null, gen: 0, label: "" } } : { kind: "damaged" };
  }
  if (q.has("p")) {
    const l = parseKioskLink(`?${q.toString()}`);
    if (!l) return { kind: "damaged" };
    return { kind: "target", target: { fixture: l.fixture, prefix: !l.mac3, mac3: l.mac3, pass: l.pass, gen: l.gen, label: l.label } };
  }
  // The scrubbed address: everything but the pass.
  if (v !== String(KIOSK_LINK_VERSION)) return { kind: "damaged" };
  const fixture = (q.get("f") ?? "").trim();
  const g = q.get("g") ?? "0";
  const m = (q.get("m") ?? "").toLowerCase();
  if (!fixture || !/^\d{1,10}$/.test(g) || (m && !/^[0-9a-f]{6}$/.test(m))) return { kind: "damaged" };
  return { kind: "target", target: { fixture, prefix: !m, mac3: m, pass: null, gen: Number(g), label: clampLabel(q.get("n") ?? "") } };
}

/** The `#/kiosk?...` route for a target, WITHOUT the pass (what the address bar keeps). */
export function kioskRoute(t: KioskTarget | null): string {
  if (!t) return KIOSK_PATH;
  const q = new URLSearchParams();
  if (t.pass || t.gen || t.mac3 || t.prefix) {
    q.set("v", String(KIOSK_LINK_VERSION));
    q.set("f", t.fixture);
    if (t.mac3) q.set("m", t.mac3);
    q.set("g", String(t.gen));
    if (t.label) q.set("n", t.label);
  } else {
    q.set("f", t.fixture);
  }
  return `${KIOSK_PATH}?${q.toString().replace(/\+/g, "%20")}`;
}

/** The legacy `#/play?f=X` -> the kiosk route for the same fixture (no pass). */
export function legacyPlayRoute(query: URLSearchParams | string): string {
  const q = typeof query === "string" ? new URLSearchParams(query.replace(/^\?/, "")) : query;
  const name = parseFixtureName(q.get("f"));
  return name ? `${KIOSK_PATH}?f=${encodeURIComponent(name)}` : KIOSK_PATH;
}

/** A location hash is the visitor screen (or the old play mode, or a route entered from it
 * with `?play=1`): the app skips the splash, onboarding, the tour and owner features. */
export function isKioskHash(hash: string): boolean {
  const raw = hash.replace(/^#/, "");
  const [path, query] = raw.split("?");
  if (path === KIOSK_PATH || path === LEGACY_PLAY_PATH) return true;
  return new URLSearchParams(query ?? "").get("play") === "1";
}

// ---- the tab's target (sessionStorage) and the install stash (localStorage) ------------

/** What we keep of a target (the pass as base64url). */
interface StoredTarget {
  f: string;
  x: boolean;
  m: string;
  p: string;
  g: number;
  n: string;
}

function toStored(t: KioskTarget): StoredTarget {
  return { f: t.fixture, x: t.prefix, m: t.mac3, p: t.pass ? b64urlEncode(t.pass) : "", g: t.gen, n: t.label };
}

function fromStored(raw: unknown): KioskTarget | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Partial<StoredTarget>;
  if (typeof s.f !== "string" || !s.f) return null;
  const pass = s.p ? b64urlDecode(s.p) : null;
  if (s.p && (!pass || pass.length !== GUEST_PASS_BYTES)) return null;
  return {
    fixture: s.f,
    prefix: s.x === true,
    mac3: typeof s.m === "string" ? s.m : "",
    pass,
    gen: typeof s.g === "number" && Number.isFinite(s.g) ? s.g : 0,
    label: typeof s.n === "string" ? s.n : "",
  };
}

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function read(store: KV | null, key: string): unknown {
  try {
    const raw = store?.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}
function write(store: KV | null, key: string, v: unknown): void {
  try {
    store?.setItem(key, JSON.stringify(v));
  } catch {
    // private mode / quota: memory only
  }
}

/** Keep the target for this tab (a reload, or the editor sheet and back, keep the pass). */
export function rememberTarget(session: KV | null, t: KioskTarget): void {
  write(session, KIOSK_SESSION_KEY, toStored(t));
}

/** The tab's target, when it is the same fixture (and generation) the route names. */
export function recallTarget(session: KV | null, route: KioskTarget | null): KioskTarget | null {
  const t = fromStored(read(session, KIOSK_SESSION_KEY));
  if (!t) return null;
  if (route && (route.fixture !== t.fixture || (route.gen && t.gen && route.gen !== t.gen))) return null;
  return t;
}

/** The route's target with the pass filled in from the tab when the address lost it. */
export function mergeTarget(route: KioskTarget, kept: KioskTarget | null): KioskTarget {
  if (route.pass || !kept?.pass) return route;
  return { ...route, pass: kept.pass, gen: route.gen || kept.gen, mac3: route.mac3 || kept.mac3, label: route.label || kept.label };
}

/** Leave the target for the installed app (it starts at `start_url`; the fragment is lost). */
export function stashPending(local: KV | null, t: KioskTarget, now = Date.now()): void {
  write(local, KIOSK_PENDING_KEY, { ...toStored(t), exp: now + KIOSK_PENDING_TTL_MS });
}

/** Take the stashed target once (it is removed whatever happens); null when there is none
 * or it is older than 30 minutes. */
export function takePending(local: KV | null, now = Date.now()): KioskTarget | null {
  const raw = read(local, KIOSK_PENDING_KEY) as (StoredTarget & { exp?: number }) | null;
  try {
    local?.removeItem(KIOSK_PENDING_KEY);
  } catch {
    // ignore
  }
  if (!raw || typeof raw.exp !== "number" || raw.exp <= now || raw.exp > now + KIOSK_PENDING_TTL_MS) return null;
  return fromStored(raw);
}

// ---- the visitor's device records ------------------------------------------------------

/** Note a device record the visitor route made (so it can be forgotten). */
export function noteVisitorDevice(local: KV | null, id: string): void {
  const ids = visitorDevices(local);
  if (!ids.includes(id)) write(local, KIOSK_VISITOR_DEVICES_KEY, [...ids, id]);
}
export function visitorDevices(local: KV | null): string[] {
  const v = read(local, KIOSK_VISITOR_DEVICES_KEY);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}
export function clearVisitorDevices(local: KV | null): void {
  try {
    local?.removeItem(KIOSK_VISITOR_DEVICES_KEY);
  } catch {
    // ignore
  }
}

// ---- platform --------------------------------------------------------------------------

/**
 *  - "native": the iPhone app (CoreBluetooth, no chooser);
 *  - "ble": a browser with Web Bluetooth (Android Chrome, desktop Chrome / Edge);
 *  - "ios-web": Safari or any iPhone browser (no Web Bluetooth): "Get the Splanc app";
 *  - "mobile-nobt": another phone browser without Bluetooth: "Open this page in Chrome";
 *  - "desktop-nobt": Safari / Firefox on a computer: "Scan this with your phone".
 */
export type KioskPlatform = "native" | "ble" | "ios-web" | "mobile-nobt" | "desktop-nobt";

export function kioskPlatform(env: {
  native: boolean;
  webBluetooth: boolean;
  ua: string;
  platform?: string;
  maxTouchPoints?: number;
}): KioskPlatform {
  if (env.native) return "native";
  const ios = /iP(hone|ad|od)/.test(env.ua) || (env.platform === "MacIntel" && (env.maxTouchPoints ?? 0) > 1);
  if (ios) return "ios-web";
  if (env.webBluetooth) return "ble";
  return /Android|Mobile/i.test(env.ua) ? "mobile-nobt" : "desktop-nobt";
}

// ---- the BLE kiosk marker --------------------------------------------------------------

export interface KioskAdvert {
  on: boolean;
  passRequired: boolean;
  /** A visitor is connected (advertising then stops, so it is the last one seen). */
  busy: boolean;
  /** Visitors control the mesh group. */
  mesh: boolean;
}

/** The marker's bytes AFTER the company id ('K', flags) -> flags; null when it isn't one. */
export function parseKioskMarker(data: DataView | Uint8Array | ArrayLike<number> | null | undefined): KioskAdvert | null {
  if (!data) return null;
  const at = (i: number): number | undefined =>
    data instanceof DataView ? (i < data.byteLength ? data.getUint8(i) : undefined) : (data as ArrayLike<number>)[i];
  const len = data instanceof DataView ? data.byteLength : (data as ArrayLike<number>).length;
  if (len < 2 || at(0) !== KIOSK_MARKER_BYTE) return null;
  const f = at(1) ?? 0;
  return { on: (f & 1) !== 0, passRequired: (f & 2) !== 0, busy: (f & 4) !== 0, mesh: (f & 8) !== 0 };
}

/** The marker in a scan result's manufacturer data (Web Bluetooth's Map keyed by number, or
 * the native plugin's record keyed by the decimal company id). */
export function kioskAdvertFrom(
  mfr: Map<number, DataView> | Record<string, DataView | Uint8Array> | null | undefined,
): KioskAdvert | null {
  if (!mfr) return null;
  if (mfr instanceof Map) return parseKioskMarker(mfr.get(KIOSK_MARKER_COMPANY));
  return parseKioskMarker(mfr[String(KIOSK_MARKER_COMPANY)] ?? mfr["0xffff"] ?? mfr["ffff"]);
}

// ---- errors -> what the visitor sees ---------------------------------------------------

export type VisitorRefusal = "pass-refused" | "pass-needed" | "not-allowed";

/** A device error code (ServerErrorReply.code) -> the visitor state it means, or null. */
export function visitorRefusal(code: string | undefined | null): VisitorRefusal | null {
  switch (code) {
    case "kiosk_bad_pass":
    case "kiosk_pass_expired":
      return "pass-refused";
    case "kiosk_pass_required":
      return "pass-needed";
    case "kiosk_not_allowed":
      return "not-allowed";
    default:
      return null;
  }
}

// ---- the screen's state ----------------------------------------------------------------

export type ConnectStage = "idle" | "picking" | "connecting" | "cancelled" | "failed" | "busy" | "connected" | "dropped";

export interface VisitorInput {
  platform: KioskPlatform;
  route: RouteTarget;
  connect: ConnectStage;
  /** The hello / a Play op was refused this way (null = fine or not tried). */
  refusal: VisitorRefusal | null;
  /** welcome.mac does not end in the QR's `m`. */
  wrongFixture: boolean;
  /** The visitor chain (hello, status, effects) has finished. */
  ready: boolean;
  status: VisitorStatus | null;
  /** The visitor moved a control since the last return to the show. */
  touched: boolean;
  /** The visitor's own effect is what they put on the light. */
  ownEffect: boolean;
}

/** The kiosk status fields this screen reads (net/kiosk.ts + net/kioskSetup.ts shapes). */
export interface VisitorStatus {
  enabled: boolean;
  idleTimeoutS: number;
  attractActive: boolean;
  guestPassRequired: boolean;
  visitorOk: boolean;
  scratchActive: boolean;
  loop: Pick<LoopNow, "loopId" | "entryIndex" | "nEntries" | "effectId" | "showingDeck" | "endsInMs" | "paused">;
}

export type VisitorView =
  | { kind: "get-app" }
  | { kind: "scan-with-phone" }
  | { kind: "open-in-chrome" }
  | { kind: "damaged" }
  | { kind: "find" }
  | { kind: "connect" }
  | { kind: "connecting" }
  | { kind: "busy" }
  | { kind: "not-found" }
  | { kind: "failed" }
  | { kind: "dropped" }
  | { kind: "wrong-fixture" }
  | { kind: "pass-refused" }
  | { kind: "pass-needed" }
  | { kind: "loading" }
  | { kind: "playing"; mode: PlayMode };

/** What the "now playing" card says: the show (attract or nothing in particular), a loop
 * part, a paused loop, the visitor in control, or the visitor's own effect. */
export type PlayMode = "show" | "looping" | "paused" | "control" | "scratch";

export function playMode(s: VisitorStatus | null, touched: boolean, ownEffect: boolean): PlayMode {
  if (ownEffect && (s?.scratchActive ?? true)) return "scratch";
  if (touched) return "control";
  if (s && s.loop.loopId > 0) return s.loop.paused !== "none" ? "paused" : "looping";
  return "show";
}

/** The visitor screen's state machine (one view at a time). */
export function visitorView(i: VisitorInput): VisitorView {
  // A broken link is the same on every platform: scan the QR again.
  if (i.route.kind === "damaged") return { kind: "damaged" };
  if (i.platform === "ios-web") return { kind: "get-app" };
  if (i.platform === "desktop-nobt") return { kind: "scan-with-phone" };
  if (i.platform === "mobile-nobt") return { kind: "open-in-chrome" };
  if (i.connect === "connected") {
    if (i.wrongFixture) return { kind: "wrong-fixture" };
    if (i.refusal === "pass-refused") return { kind: "pass-refused" };
    if (!i.ready) return { kind: "loading" };
    // Reads stay open without the pass: the fixture shows, playing needs the QR.
    if (i.refusal === "pass-needed" || (i.status?.guestPassRequired && !i.status.visitorOk)) return { kind: "pass-needed" };
    return { kind: "playing", mode: playMode(i.status, i.touched, i.ownEffect) };
  }
  switch (i.connect) {
    case "picking":
    case "connecting":
      return { kind: "connecting" };
    case "busy":
      return { kind: "busy" };
    case "cancelled":
      return { kind: "not-found" };
    case "failed":
      return { kind: "failed" };
    case "dropped":
      return { kind: "dropped" };
    default:
      return i.route.kind === "none" ? { kind: "find" } : { kind: "connect" };
  }
}

// ---- lines -----------------------------------------------------------------------------

/** "Part 3 of 5 of Evening · next in 2:41" (`sinceMs`: time since the status arrived). */
export function loopLine(
  now: Pick<LoopNow, "entryIndex" | "nEntries" | "endsInMs" | "paused">,
  loopName: string,
  sinceMs = 0,
): string {
  const part = `Part ${now.entryIndex + 1} of ${Math.max(now.nEntries, now.entryIndex + 1)}${loopName ? ` of ${loopName}` : ""}`;
  if (now.paused !== "none") return `${part} · paused`;
  const left = Math.max(0, now.endsInMs - sinceMs) / 1000;
  return `${part} · next in ${formatCountdown(left)}`;
}

/** "You're in control · returns to the show 2:00 after you leave". */
export function controlLine(idleTimeoutS: number): string {
  return `You're in control · returns to the show ${formatCountdown(idleTimeoutS)} after you leave`;
}

export const BUSY_LINE = "Someone else is playing. You're next in about a minute";
export const PASS_REFUSED_LINE = "This QR code is out of date; scan the one at the installation";
export const PASS_NEEDED_LINE = "Scan the QR code at the installation to play";
export const DAMAGED_LINE = "This link is damaged. Scan the QR code again";

/** The deck that isn't showing (where a visitor's pick loads before the fade). */
export function hiddenDeck(showingDeck: number): number {
  return showingDeck === 1 ? 0 : 1;
}

/** The crossfade position that shows `deck` (0 = all deck A, 1 = all deck B). */
export function crossfadeTo(deck: number): number {
  return deck === 1 ? 1 : 0;
}

// ---- kiosk effects ---------------------------------------------------------------------

/** The stored effects visitors may pick: bit i of `mask` = the i-th entry of the device's
 * list_stored_effects reply IN WIRE ORDER (the store lists its slots in order); 0 = all. */
export function kioskEffects<T>(mask: number, stored: readonly T[]): T[] {
  if (!mask) return stored.slice();
  return stored.filter((_, i) => i < 32 && ((mask >>> i) & 1) === 1);
}

/** Does the welcome MAC match the QR's `m` (last 3 bytes)? True when either is missing. */
export function macMatches(mac: string | null | undefined, mac3: string): boolean {
  if (!mac3) return true;
  const hex = (mac ?? "").replace(/[^0-9a-fA-F]/g, "").toLowerCase();
  if (hex.length < 6) return true;
  return hex.endsWith(mac3.toLowerCase());
}

// ---- the visitor's own effect (D-717) --------------------------------------------------

export interface ScratchDraft {
  name: string;
  source: string;
}

export function loadScratch(session: KV | null): ScratchDraft | null {
  const v = read(session, KIOSK_SCRATCH_KEY) as Partial<ScratchDraft> | null;
  return v && typeof v.source === "string" ? { name: typeof v.name === "string" ? v.name : "", source: v.source } : null;
}
export function saveScratch(session: KV | null, d: ScratchDraft): void {
  write(session, KIOSK_SCRATCH_KEY, d);
}

/** What putting a visitor's own effect on the light needs from the client. */
export interface VisitorEffectClient {
  submitEffect(effectId: string, fxb: Uint8Array, activate: boolean, deck: number): Promise<unknown>;
}

/** Load a visitor's own effect onto `deck` (the hidden one; the caller crossfades to it), then
 * link it to the lamp's LED groups (D-832: visitors use the groups read-only). The lamp never
 * keeps a visitor's group module, so it can't be in its store when the effect loads: it goes
 * AFTER the effect and relinks the loaded deck. `link` is the app's group link
 * (fx/groupSend.ts linkGroupsBeforeSend: nothing at all for an effect without groups). A
 * failed link (firmware before D-832 refuses the module) leaves the effect running with
 * empty groups: it is reported, never thrown. Returns the warnings to show. */
export async function playVisitorEffect(
  c: VisitorEffectClient,
  effectId: string,
  fxb: Uint8Array,
  deck: number,
  link: (fxb: Uint8Array) => Promise<string[]>,
): Promise<string[]> {
  // Never `store`: a visitor's effect is wiped from the lamp after the visit (D-717).
  await c.submitEffect(effectId, fxb, true, deck);
  try {
    return await link(fxb);
  } catch (e) {
    return [`This light couldn't use its LED groups for your effect (${e instanceof Error ? e.message : String(e)})`];
  }
}

/** The device effect id for a visitor's own effect (never stored; the lamp wipes it). */
export function scratchEffectId(now = Date.now()): string {
  return `visitor-${(now >>> 0).toString(36)}`;
}

/** A visitor may use AI: their own configured provider always (their phone, their key);
 * the shared free relay only while the owner allows it (kiosk_status.visitor_ai, D-718). */
export function visitorAiRoute(ownProvider: boolean, visitorAi: boolean): "own" | "free" | "none" {
  if (ownProvider) return "own";
  return visitorAi ? "free" : "none";
}
