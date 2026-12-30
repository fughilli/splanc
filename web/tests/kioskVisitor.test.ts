/**
 * The visitor screen's pure parts (net/kioskVisitor.ts; loop/kiosk spec §3.4–§3.6): the
 * link -> target (with the pass, scrubbed, an old Halloween QR, damaged), the address
 * scrub, the tab's pass and the install stash (30 min, taken once), the platform paths,
 * the BLE kiosk marker, the error -> state mapping (busy, pass refused / needed), the
 * screen's state machine and its lines, and the kiosk effects from the mask.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { GUEST_PASS_BYTES, buildKioskLink, stripPassFromHash } from "../src/net/kioskLink";
import {
  BUSY_LINE,
  KIOSK_PENDING_KEY,
  KIOSK_PENDING_TTL_MS,
  PASS_REFUSED_LINE,
  controlLine,
  crossfadeTo,
  hiddenDeck,
  isKioskHash,
  kioskAdvertFrom,
  kioskEffects,
  kioskPlatform,
  kioskRoute,
  kioskTargetFromQuery,
  legacyPlayRoute,
  loopLine,
  macMatches,
  mergeTarget,
  parseFixtureName,
  parseKioskMarker,
  playMode,
  recallTarget,
  rememberTarget,
  stashPending,
  takePending,
  visitorAiRoute,
  visitorRefusal,
  visitorView,
  type KioskTarget,
  type VisitorInput,
  type VisitorStatus,
  playVisitorEffect,
} from "../src/net/kioskVisitor";
import { bleRequestOptions, PLAYER_SERVICE_UUID } from "../src/net/bleTransport";
import { IMPROV_SERVICE } from "../src/net/improv";
import { pickPlayer } from "../src/net/nativeBlePlayer";
import { NO_LOOP_NOW } from "../src/net/loop";
import { MESH_VISITOR_EXTRA_TYPES, meshRoute } from "../src/net/mesh";
import { encodeClient } from "../src/net/proto";
import type { ClientMessage } from "@ledmapper/protocol";

const PASS = Uint8Array.from({ length: GUEST_PASS_BYTES }, (_, i) => (i * 29 + 7) & 0xff);
const LINK = buildKioskLink({ fixture: "Lobby Lamp", mac3: "a1b2c3", pass: PASS, gen: 4, label: "Lobby lights" });
const queryOf = (url: string): string => url.slice(url.indexOf("?") + 1);

function memStore(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

test("a kiosk link carries the fixture, the MAC tail, the pass, its generation and the label", () => {
  const r = kioskTargetFromQuery(queryOf(LINK));
  assert.equal(r.kind, "target");
  const t = (r as { target: KioskTarget }).target;
  assert.equal(t.fixture, "Lobby Lamp");
  assert.equal(t.prefix, false, "with m: an exact name");
  assert.equal(t.mac3, "a1b2c3");
  assert.deepEqual([...t.pass!], [...PASS]);
  assert.equal(t.gen, 4);
  assert.equal(t.label, "Lobby lights");
});

test("a mesh kiosk link (no m) is a name prefix", () => {
  const url = buildKioskLink({ fixture: "Lobby", mac3: "", pass: PASS, gen: 1, label: "" });
  const r = kioskTargetFromQuery(queryOf(url)) as { kind: "target"; target: KioskTarget };
  assert.equal(r.target.prefix, true);
});

test("the address keeps no pass: the scrubbed route reads back without it, the tab fills it in", () => {
  const hash = LINK.slice(LINK.indexOf("#"));
  const scrubbed = stripPassFromHash(hash);
  assert.doesNotMatch(scrubbed, /[?&]p=/);
  const r = kioskTargetFromQuery(queryOf(scrubbed)) as { kind: "target"; target: KioskTarget };
  assert.equal(r.kind, "target");
  assert.equal(r.target.pass, null);
  assert.equal(r.target.fixture, "Lobby Lamp");
  // kioskRoute never writes the pass either.
  const full = (kioskTargetFromQuery(queryOf(LINK)) as { target: KioskTarget }).target;
  assert.doesNotMatch(kioskRoute(full), /p=/);
  assert.match(kioskRoute(full), /^\/kiosk\?v=1&f=Lobby%20Lamp&m=a1b2c3&g=4&n=Lobby%20lights$/);

  const tab = memStore();
  rememberTarget(tab, full);
  const merged = mergeTarget(r.target, recallTarget(tab, r.target));
  assert.deepEqual([...merged.pass!], [...PASS], "a reload keeps the pass from this tab");
  // Another fixture's QR doesn't inherit it.
  const other = (kioskTargetFromQuery("v=1&f=Kitchen&g=4") as { target: KioskTarget }).target;
  assert.equal(recallTarget(tab, other), null);
  // ...nor a newer generation.
  const newer = (kioskTargetFromQuery("v=1&f=Lobby%20Lamp&m=a1b2c3&g=5") as { target: KioskTarget }).target;
  assert.equal(recallTarget(tab, newer), null);
});

test("an old Halloween QR (#/play?f=X) is that fixture with no pass; #/play aliases to #/kiosk", () => {
  const r = kioskTargetFromQuery("f=SpookySplanc1") as { kind: "target"; target: KioskTarget };
  assert.deepEqual(r.target, { fixture: "SpookySplanc1", prefix: false, mac3: "", pass: null, gen: 0, label: "" });
  assert.equal(legacyPlayRoute("f=SpookySplanc1"), "/kiosk?f=SpookySplanc1");
  assert.equal(legacyPlayRoute(""), "/kiosk");
  assert.equal(kioskRoute(r.target), "/kiosk?f=SpookySplanc1");
  assert.equal(kioskTargetFromQuery("").kind, "none");
  assert.equal(parseFixtureName("  SpookySplanc2 "), "SpookySplanc2");
  assert.equal(parseFixtureName("<script>"), undefined);
  assert.equal(parseFixtureName("x".repeat(40)), undefined);
});

test("a damaged link is rejected, not half-read", () => {
  const q = new URLSearchParams(queryOf(LINK));
  const broken = (edit: (u: URLSearchParams) => void): string => {
    const c = new URLSearchParams(q);
    edit(c);
    return c.toString();
  };
  assert.equal(kioskTargetFromQuery(broken((c) => c.set("p", "short"))).kind, "damaged");
  assert.equal(kioskTargetFromQuery(broken((c) => c.set("v", "9"))).kind, "damaged");
  assert.equal(kioskTargetFromQuery(broken((c) => c.set("m", "zz"))).kind, "damaged");
  assert.equal(kioskTargetFromQuery(broken((c) => c.set("g", "x"))).kind, "damaged");
  assert.equal(kioskTargetFromQuery(broken((c) => c.delete("f"))).kind, "damaged");
  assert.equal(kioskTargetFromQuery("v=1&g=1").kind, "damaged", "scrubbed but no fixture");
  assert.equal(kioskTargetFromQuery("f=<bad>").kind, "damaged");
});

test("isKioskHash: the visitor screen, the old play mode and routes entered from it", () => {
  assert.equal(isKioskHash("#/kiosk?v=1&f=A"), true);
  assert.equal(isKioskHash("#/kiosk"), true);
  assert.equal(isKioskHash("#/play?f=SpookySplanc1"), true);
  assert.equal(isKioskHash("#/acid?play=1"), true);
  assert.equal(isKioskHash("#/acid"), false);
  assert.equal(isKioskHash("#/maps"), false);
  assert.equal(isKioskHash(""), false);
});

test("the install stash: taken once, gone after 30 minutes", () => {
  const ls = memStore();
  const t = (kioskTargetFromQuery(queryOf(LINK)) as { target: KioskTarget }).target;
  const t0 = 1_000_000;
  stashPending(ls, t, t0);
  assert.ok(ls.getItem(KIOSK_PENDING_KEY));
  const got = takePending(ls, t0 + KIOSK_PENDING_TTL_MS - 1);
  assert.equal(got?.fixture, "Lobby Lamp");
  assert.deepEqual([...got!.pass!], [...PASS]);
  assert.equal(ls.getItem(KIOSK_PENDING_KEY), null, "consumed");
  assert.equal(takePending(ls, t0), null, "only once");

  stashPending(ls, t, t0);
  assert.equal(takePending(ls, t0 + KIOSK_PENDING_TTL_MS), null, "expired at 30 min");
  assert.equal(ls.getItem(KIOSK_PENDING_KEY), null, "an expired stash is removed too");

  // A stash claiming to live longer than 30 min (clock skew / tampering) is refused.
  ls.setItem(KIOSK_PENDING_KEY, JSON.stringify({ f: "X", x: false, m: "", p: "", g: 0, n: "", exp: t0 + 10 * KIOSK_PENDING_TTL_MS }));
  assert.equal(takePending(ls, t0), null);
  ls.setItem(KIOSK_PENDING_KEY, "{not json");
  assert.equal(takePending(ls, t0), null);
});

test("platform paths: the iPhone app, Web Bluetooth, iPhone browsers, other phones, desktops", () => {
  const ua = {
    iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
    criOS: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/131.0 Mobile/15E148 Safari/604.1",
    android: "Mozilla/5.0 (Linux; Android 14; SM-A115U) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36",
    firefoxAndroid: "Mozilla/5.0 (Android 14; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0",
    mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
  };
  assert.equal(kioskPlatform({ native: true, webBluetooth: false, ua: ua.iphone }), "native");
  assert.equal(kioskPlatform({ native: false, webBluetooth: false, ua: ua.iphone }), "ios-web");
  assert.equal(kioskPlatform({ native: false, webBluetooth: false, ua: ua.criOS }), "ios-web", "Chrome on iPhone has no Bluetooth either");
  assert.equal(kioskPlatform({ native: false, webBluetooth: false, ua: ua.mac, platform: "MacIntel", maxTouchPoints: 5 }), "ios-web", "iPadOS");
  assert.equal(kioskPlatform({ native: false, webBluetooth: true, ua: ua.android }), "ble");
  assert.equal(kioskPlatform({ native: false, webBluetooth: false, ua: ua.firefoxAndroid }), "mobile-nobt");
  assert.equal(kioskPlatform({ native: false, webBluetooth: false, ua: ua.mac, platform: "MacIntel", maxTouchPoints: 0 }), "desktop-nobt");
  assert.equal(kioskPlatform({ native: false, webBluetooth: true, ua: "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0" }), "ble");
});

test("the kiosk marker: 0xFFFF 'K' flags (on, pass needed, busy, mesh)", () => {
  assert.deepEqual(parseKioskMarker(Uint8Array.of(0x4b, 0b0111)), { on: true, passRequired: true, busy: true, mesh: false });
  assert.deepEqual(parseKioskMarker(new DataView(Uint8Array.of(0x4b, 0b1001).buffer)), {
    on: true,
    passRequired: false,
    busy: false,
    mesh: true,
  });
  assert.equal(parseKioskMarker(Uint8Array.of(0x4a, 1)), null, "not 'K'");
  assert.equal(parseKioskMarker(Uint8Array.of(0x4b)), null, "no flags byte");
  assert.equal(parseKioskMarker(null), null);
  // Native plugin: keyed by the decimal company id; Web Bluetooth: a Map keyed by number.
  assert.equal(kioskAdvertFrom({ "65535": new DataView(Uint8Array.of(0x4b, 5).buffer) })?.busy, true);
  assert.equal(kioskAdvertFrom(new Map([[0xffff, new DataView(Uint8Array.of(0x4b, 1).buffer)]]))?.on, true);
  assert.equal(kioskAdvertFrom({ "76": new DataView(Uint8Array.of(0x4b, 1).buffer) }), null, "another company");
});

test("the chooser filters: exact name, name prefix, the kiosk marker, or every Improv board", () => {
  assert.deepEqual(bleRequestOptions({ name: "Lobby Lamp", namePrefix: "Lob" }), {
    filters: [{ name: "Lobby Lamp" }],
    optionalServices: [PLAYER_SERVICE_UUID, IMPROV_SERVICE],
  });
  assert.deepEqual(bleRequestOptions({ namePrefix: "Lobby" }), {
    filters: [{ namePrefix: "Lobby" }],
    optionalServices: [PLAYER_SERVICE_UUID, IMPROV_SERVICE],
  });
  const k = bleRequestOptions({ kioskMarker: true });
  assert.deepEqual(k.optionalServices, [PLAYER_SERVICE_UUID, IMPROV_SERVICE]);
  const md = (k.filters[0] as { manufacturerData: { companyIdentifier: number; dataPrefix: Uint8Array }[] }).manufacturerData[0]!;
  assert.equal(md.companyIdentifier, 0xffff);
  assert.deepEqual([...md.dataPrefix], [0x4b]);
  assert.deepEqual(bleRequestOptions(), { filters: [{ services: [IMPROV_SERVICE] }], optionalServices: [PLAYER_SERVICE_UUID] });
});

test("iPhone 'near me': only fixtures advertising the kiosk marker, the strongest wins", () => {
  const on = { on: true, passRequired: true, busy: false, mesh: false };
  const pick = pickPlayer(
    [
      { deviceId: "a", name: "Kitchen", rssi: -40 },
      { deviceId: "b", name: "Lobby 1", rssi: -70, kiosk: on },
      { deviceId: "c", name: "Lobby 2", rssi: -55, kiosk: on },
    ],
    { namePrefix: "", kioskMarker: true },
  );
  assert.equal(pick?.deviceId, "c");
  assert.equal(pickPlayer([{ deviceId: "a", name: "Kitchen", rssi: -40 }], { namePrefix: "", kioskMarker: true }), null);
});

test("device errors -> what the visitor sees", () => {
  assert.equal(visitorRefusal("kiosk_bad_pass"), "pass-refused");
  assert.equal(visitorRefusal("kiosk_pass_expired"), "pass-refused");
  assert.equal(visitorRefusal("kiosk_pass_required"), "pass-needed");
  assert.equal(visitorRefusal("kiosk_not_allowed"), "not-allowed");
  assert.equal(visitorRefusal("kiosk_locked"), null);
  assert.equal(visitorRefusal(undefined), null);
  assert.match(BUSY_LINE, /^Someone else is playing\. You're next in about a minute$/);
  assert.match(PASS_REFUSED_LINE, /out of date; scan the one at the installation/);
});

const STATUS: VisitorStatus = {
  enabled: true,
  idleTimeoutS: 120,
  attractActive: true,
  guestPassRequired: true,
  visitorOk: true,
  scratchActive: false,
  loop: { ...NO_LOOP_NOW },
};
const BASE: VisitorInput = {
  platform: "ble",
  route: { kind: "target", target: { fixture: "Lobby Lamp", prefix: false, mac3: "", pass: PASS, gen: 1, label: "" } },
  connect: "idle",
  refusal: null,
  wrongFixture: false,
  ready: false,
  status: null,
  touched: false,
  ownEffect: false,
};
const v = (o: Partial<VisitorInput>): string => {
  const r = visitorView({ ...BASE, ...o });
  return r.kind === "playing" ? `playing:${r.mode}` : r.kind;
};

test("the screen's state machine", () => {
  // Platforms first (a broken link is broken everywhere).
  assert.equal(v({ platform: "ios-web" }), "get-app");
  assert.equal(v({ platform: "desktop-nobt" }), "scan-with-phone");
  assert.equal(v({ platform: "mobile-nobt" }), "open-in-chrome");
  assert.equal(v({ platform: "ios-web", route: { kind: "damaged" } }), "damaged");
  // Before and during the connect.
  assert.equal(v({}), "connect");
  assert.equal(v({ route: { kind: "none" } }), "find");
  assert.equal(v({ connect: "picking" }), "connecting");
  assert.equal(v({ connect: "connecting" }), "connecting");
  assert.equal(v({ connect: "busy" }), "busy");
  assert.equal(v({ connect: "cancelled" }), "not-found");
  assert.equal(v({ connect: "failed" }), "failed");
  assert.equal(v({ connect: "dropped" }), "dropped");
  // Connected.
  assert.equal(v({ connect: "connected" }), "loading");
  assert.equal(v({ connect: "connected", wrongFixture: true, ready: true }), "wrong-fixture");
  assert.equal(v({ connect: "connected", refusal: "pass-refused", ready: true }), "pass-refused");
  assert.equal(v({ connect: "connected", ready: true, status: STATUS }), "playing:show");
  // No pass (an old QR / "near me") and the lamp wants one: show it, "scan the QR".
  assert.equal(v({ connect: "connected", ready: true, status: { ...STATUS, visitorOk: false } }), "pass-needed");
  assert.equal(v({ connect: "connected", ready: true, refusal: "pass-needed", status: STATUS }), "pass-needed");
  // A lamp that doesn't ask for the pass plays without one.
  assert.equal(v({ connect: "connected", ready: true, status: { ...STATUS, visitorOk: false, guestPassRequired: false } }), "playing:show");
});

test("now playing: the show, a loop part, a paused loop, the visitor in control, their own effect", () => {
  const looping = { ...STATUS, loop: { ...NO_LOOP_NOW, loopId: 2, entryIndex: 2, nEntries: 5, endsInMs: 161_000 } };
  assert.equal(playMode(STATUS, false, false), "show");
  assert.equal(playMode(looping, false, false), "looping");
  assert.equal(playMode({ ...looping, loop: { ...looping.loop, paused: "visitor" } }, false, false), "paused");
  assert.equal(playMode(looping, true, false), "control");
  assert.equal(playMode({ ...STATUS, scratchActive: true }, true, true), "scratch");
  assert.equal(loopLine(looping.loop, "Evening"), "Part 3 of 5 of Evening · next in 2:41");
  assert.equal(loopLine(looping.loop, "Evening", 1000), "Part 3 of 5 of Evening · next in 2:40");
  assert.equal(loopLine(looping.loop, ""), "Part 3 of 5 · next in 2:41");
  assert.equal(loopLine({ ...looping.loop, paused: "visitor" }, "Evening"), "Part 3 of 5 of Evening · paused");
  assert.equal(controlLine(120), "You're in control · returns to the show 2:00 after you leave");
});

test("kiosk effects from the mask (wire order = store slot order; 0 = every stored effect)", () => {
  const stored = ["a", "b", "c", "d"];
  assert.deepEqual(kioskEffects(0, stored), stored);
  assert.deepEqual(kioskEffects(0b1010, stored), ["b", "d"]);
  assert.deepEqual(kioskEffects(1 << 31, stored), []);
});

test("decks, the MAC check and the AI route", () => {
  assert.equal(hiddenDeck(0), 1);
  assert.equal(hiddenDeck(1), 0);
  assert.equal(crossfadeTo(1), 1);
  assert.equal(crossfadeTo(0), 0);
  assert.equal(macMatches("58:E6:C5:A1:B2:C3", "a1b2c3"), true);
  assert.equal(macMatches("58:E6:C5:A1:B2:C4", "a1b2c3"), false);
  assert.equal(macMatches(undefined, "a1b2c3"), true, "no MAC to check");
  assert.equal(macMatches("58:E6:C5:A1:B2:C4", ""), true, "a mesh kiosk has no m");
  assert.equal(visitorAiRoute(true, false), "own", "their own provider is theirs");
  assert.equal(visitorAiRoute(false, true), "free");
  assert.equal(visitorAiRoute(false, false), "none", "the owner turned the free AI off");
});

test("D-720 routing: a visitor's load and 'Back to the show' relay, other loop actions don't; an owner relays every loop arm", () => {
  const m = (o: Record<string, unknown>): ClientMessage => o as unknown as ClientMessage;
  const kind = (o: Record<string, unknown>, extra?: ReadonlySet<string>): string => meshRoute(m(o), encodeClient, extra).kind;
  const load = { type: "load_stored_effect", effectId: "embers", deck: 1, activate: true };
  assert.equal(kind(load, MESH_VISITOR_EXTRA_TYPES), "wrap");
  // An owner's gateway relays the whole relay list, which carries every loop arm (#812).
  assert.equal(kind(load), "wrap");
  assert.equal(kind({ type: "loop_control", action: "LOOP_ACTION_STOP" }), "wrap");
  assert.equal(kind({ type: "loop_control", action: "LOOP_ACTION_RESUME" }, MESH_VISITOR_EXTRA_TYPES), "wrap");
  assert.equal(kind({ type: "loop_control", action: "LOOP_ACTION_STOP" }, MESH_VISITOR_EXTRA_TYPES), "direct");
  assert.equal(kind({ type: "set_crossfade", position: 1, mode: 0, durationMs: 1500, curve: 1 }, MESH_VISITOR_EXTRA_TYPES), "wrap");
  assert.equal(kind({ type: "get_kiosk_status" }, MESH_VISITOR_EXTRA_TYPES), "direct");
});

test("a visitor's effect loads first, then links to the lamp's groups (D-832)", async () => {
  const calls: string[] = [];
  const c = {
    async submitEffect(id: string, _fxb: Uint8Array, activate: boolean, deck: number) {
      calls.push(`submit ${id} activate=${activate} deck=${deck}`);
    },
  };
  const fxb = new Uint8Array([1, 2, 3]);
  const warns = await playVisitorEffect(c, "visitor-x", fxb, 1, async (b) => {
    calls.push(`link ${b.length}`);
    return ["missing group: wings"];
  });
  // The lamp never keeps a visitor's module, so the module goes after the effect is loaded.
  assert.deepEqual(calls, ["submit visitor-x activate=true deck=1", "link 3"]);
  assert.deepEqual(warns, ["missing group: wings"]);

  // Older firmware refuses the module: the effect still plays, the refusal is a warning.
  const w2 = await playVisitorEffect(c, "visitor-y", fxb, 0, async () => {
    throw new Error("kiosk_locked");
  });
  assert.equal(w2.length, 1);
  assert.match(w2[0]!, /LED groups.*kiosk_locked/);

  // A refused effect throws before any link.
  const bad = {
    async submitEffect() {
      throw new Error("effect_too_large");
    },
  };
  let linked = false;
  await assert.rejects(
    playVisitorEffect(bad, "visitor-z", fxb, 0, async () => {
      linked = true;
      return [];
    }),
    /effect_too_large/,
  );
  assert.equal(linked, false);
});
