/**
 * Kiosk setup, owner side (loop/kiosk spec §3.9; D-715, D-718, D-720): the v2 status
 * fields, the draft defaults (code required, AI on, whole group on in a mesh), the
 * set_kiosk_config it sends (through the real proto codec), and the setup sheet on the
 * fake DOM: a fresh kiosk is set up end to end, library effects are stored first, the QR
 * appears with the lamp's pass, and "Make a new code" rotates it.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { after, before, beforeEach } from "node:test";
import { type FakeDomHandle, asFake, installFakeDom, textOf } from "./fakeDom";
import { button, clearOverlays, settle } from "./deviceFakes";
import { encodeClient, decodeClient } from "../src/net/proto";
import type { ClientMessage } from "@ledmapper/protocol";
import {
  draftFrom,
  draftSummary,
  effectsFromMask,
  expiryUnixS,
  kioskSetupFields,
  kioskV2From,
  validateDraft,
} from "../src/net/kioskSetup";
import { b64urlEncode, parseKioskLink } from "../src/net/kioskLink";

const STORED = [
  { effectId: "fx-embers", name: "Embers" },
  { effectId: "fx-aurora", name: "Aurora" },
  { effectId: "fx-rain", name: "Soft rain" },
];

test("v2 status fields read from proto3 JSON (pass as base64)", () => {
  const pass = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
  const v = kioskV2From({
    guestPassRequired: true,
    guestPassGen: 4,
    guestPass: btoa(String.fromCharCode(...pass)),
    kioskEffectMask: 0b101,
    loopOnIdle: true,
    visitorMesh: true,
    visitorAi: false,
  });
  assert.equal(v.guestPassGen, 4);
  assert.deepEqual(v.guestPass, pass);
  assert.deepEqual(effectsFromMask(v.kioskEffectMask, STORED), ["fx-embers", "fx-rain"]);
  assert.equal(v.visitorAi, false);
  assert.equal(kioskV2From({}).guestPass, null);
});

test("the effect mask indexes the reply's order, not name order", () => {
  // Reply order: Embers, Aurora, Soft rain. Name order would be Aurora, Embers, Soft rain.
  assert.deepEqual(effectsFromMask(0b001, STORED), ["fx-embers"]);
  assert.deepEqual(effectsFromMask(0b110, STORED), ["fx-aurora", "fx-rain"]);
  const d = draftFrom({ enabled: true, idleTimeoutS: 120, hasAttract: true }, kioskV2From({ kioskEffectMask: 0b001 }), {
    replyOrder: STORED,
    hasLoop: false,
    inMesh: false,
    label: "",
  });
  assert.deepEqual(d.effects, ["fx-embers"]);
});

test("a fresh kiosk: code required, AI on, whole group in a mesh, back to the loop", () => {
  const d = draftFrom(null, kioskV2From({}), { replyOrder: STORED, hasLoop: true, inMesh: true, label: "Lobby" });
  assert.equal(d.guestPassRequired, true);
  assert.equal(d.visitorAi, true);
  assert.equal(d.visitorMesh, true);
  assert.equal(d.idle, "loop");
  assert.equal(d.idleTimeoutS, 120);
  const solo = draftFrom(null, kioskV2From({}), { replyOrder: STORED, hasLoop: false, inMesh: false, label: "" });
  assert.equal(solo.visitorMesh, false);
  assert.equal(solo.idle, "effect");
  assert.equal(solo.capture, true);
});

test("set_kiosk_config fields go through the real codec; a first code is made", () => {
  const d = draftFrom(null, kioskV2From({}), { replyOrder: STORED, hasLoop: true, inMesh: true, label: "" });
  d.enabled = true;
  d.effects = ["fx-aurora"];
  d.visitorAi = false;
  d.expiry = "week";
  const now = Date.UTC(2026, 11, 13, 12);
  const f = kioskSetupFields(d, { ownerSecret: "s3cret", hasPass: false, inMesh: true, now });
  assert.equal(f["rotateGuestPass"], true, "no pass yet: make one");
  assert.equal(f["guestPassNotAfterS"], now / 1000 + 7 * 86_400);
  const wire = decodeClient(encodeClient({ type: "set_kiosk_config", ...f } as unknown as ClientMessage)) as unknown as Record<string, unknown>;
  assert.equal(wire["visitorAi"], false);
  assert.equal(wire["visitorMesh"], true);
  assert.equal(wire["loopOnIdle"], true);
  assert.deepEqual((wire["kioskEffects"] as { effectIds: string[] }).effectIds, ["fx-aurora"]);
  assert.equal(wire["rotateGuestPass"], true);
  // With a pass already and no rotate asked for, the old signs keep working.
  assert.equal(kioskSetupFields(d, { ownerSecret: "s", hasPass: true, inMesh: false })["rotateGuestPass"], undefined);
  assert.equal(kioskSetupFields(d, { ownerSecret: "s", hasPass: true, inMesh: false })["visitorMesh"], undefined);
});

test("the power rhythm's switch: kept as the lamp has it, sent only to lamps that know it", () => {
  const opts = { replyOrder: STORED, hasLoop: true, inMesh: false, label: "" };
  const on = { enabled: true, idleTimeoutS: 120, hasAttract: true };
  const sent = (d: ReturnType<typeof draftFrom>) => kioskSetupFields(d, { ownerSecret: "s", hasPass: true, inMesh: false });
  const rows = (d: ReturnType<typeof draftFrom>) =>
    draftSummary(d, { effectName: (id) => id, storedCount: 3, meshSize: 0 }).find((r) => r.label === "Way back in")?.value;
  // Older firmware doesn't report it: no switch, nothing sent, nothing promised.
  const old = draftFrom(on, kioskV2From({}), opts);
  assert.equal(old.powerUnlock, undefined);
  assert.equal("powerUnlock" in sent(old), false);
  assert.equal(rows(old), undefined);
  for (const v of [true, false]) {
    for (const v1 of [on, null]) {
      const d = draftFrom(v1, kioskV2From({ powerUnlock: v }), opts);
      d.enabled = true;
      assert.equal(d.powerUnlock, v);
      const f = { type: "set_kiosk_config", ...sent(d) } as unknown as ClientMessage;
      assert.equal((decodeClient(encodeClient(f)) as unknown as Record<string, unknown>)["powerUnlock"], v);
      assert.match(rows(d) ?? "", v ? /off and on/ : /USB/);
    }
  }
});

test("validation and the summary say what visitors get", () => {
  const d = draftFrom(null, kioskV2From({}), { replyOrder: STORED, hasLoop: false, inMesh: true, label: "" });
  d.enabled = true;
  d.expiry = "date";
  d.expiryDate = "2020-01-01";
  assert.match(validateDraft(d), /passed/);
  d.expiryDate = "2999-01-01";
  assert.equal(validateDraft(d), "");
  assert.ok(expiryUnixS(d) > Date.now() / 1000);
  d.idleTimeoutS = 5;
  assert.match(validateDraft(d), /10 seconds/);
  d.idleTimeoutS = 120;
  const rows = draftSummary(d, { effectName: (id) => id, storedCount: 3, meshSize: 3 });
  const byLabel = new Map(rows.map((r) => [r.label, r.value]));
  assert.match(byLabel.get("Visitors control") ?? "", /whole group: all 3 fixtures/);
  assert.match(byLabel.get("Guest code") ?? "", /Needed to play/);
  assert.match(byLabel.get("Visitors can pick") ?? "", /Any of the 3/);
});

// -- the sheet on the fake DOM -----------------------------------------------------------

interface Sent {
  type: string;
  [k: string]: unknown;
}

function fakeLamp(opts: { inMesh?: boolean; enabled?: boolean; mask?: number; memberDown?: number } = {}) {
  const sent: Sent[] = [];
  /** Group writes (mesh_send inners), and how many more times a member misses one. */
  const meshSends: Record<string, unknown>[] = [];
  let downFor = opts.memberDown ?? 0;
  let gen = 0;
  let pass = new Uint8Array(16);
  let enabled = opts.enabled ?? false;
  let unlocked = false;
  const stored = STORED.map((e) => ({ ...e }));
  const status = () => ({
    type: "kiosk_status",
    enabled,
    idleTimeoutS: 120,
    ownerUnlocked: unlocked,
    hasSecret: enabled,
    guestPassRequired: gen > 0,
    guestPassGen: gen,
    // Only an owner-unlocked reply carries the pass (proto3 JSON: base64).
    ...(unlocked && gen ? { guestPass: btoa(String.fromCharCode(...pass)) } : {}),
    loopOnIdle: true,
    visitorAi: true,
    kioskEffectMask: opts.mask ?? 0,
  });
  const client = {
    welcome: { mac: "aa:bb:cc:dd:ee:ff", deviceName: "Lobby Lamp", features: ["kiosk", "kiosk_pass", "effect_store", ...(opts.inMesh ? ["mesh"] : [])] },
    // A 3-lamp mesh: this lamp (0x3a41, the gateway) and two members.
    meshState: opts.inMesh ? { on: true, member: true, node: 0x3a41, members: [{ node: 0x3a41 }, { node: 0x7c02 }, { node: 0x91e4 }] } : null,
    meshAll: !!opts.inMesh,
    async meshSend(inner: Record<string, unknown>) {
      sent.push({ type: "mesh_send", inner: inner["type"] });
      meshSends.push(inner);
      // The codec must take it, and it must fit one mesh packet.
      assert.ok(encodeClient(inner as unknown as ClientMessage).length <= 160, "fits one mesh packet");
      const down = downFor > 0;
      if (down) downFor -= 1;
      return {
        opId: meshSends.length,
        complete: true,
        members: [
          { node: 0x7c02, status: "MESH_MEMBER_OK" },
          { node: 0x91e4, status: down ? "MESH_MEMBER_MISSING" : "MESH_MEMBER_OK" },
        ],
      };
    },
    async getKioskStatus() {
      sent.push({ type: "get_kiosk_status" });
      return status() as never;
    },
    async kioskUnlock(secret: string) {
      sent.push({ type: "kiosk_unlock", secret });
      unlocked = true;
      return status() as never;
    },
    async setKioskConfig(cfg: Record<string, unknown>) {
      sent.push({ type: "set_kiosk_config", ...cfg });
      // The codec must take it.
      encodeClient({ type: "set_kiosk_config", ...cfg } as unknown as ClientMessage);
      if (cfg["enabled"] !== undefined) enabled = cfg["enabled"] === true;
      if (cfg["rotateGuestPass"]) {
        gen += 1;
        pass = Uint8Array.from({ length: 16 }, (_, i) => (i * 7 + gen) & 0xff);
      }
      unlocked = true;
      return status() as never;
    },
    async listStoredEffects() {
      return { type: "stored_effect_list", effects: stored, capacity: 16 } as never;
    },
    async storeEffect(effectId: string, name: string) {
      sent.push({ type: "store", effectId });
      stored.push({ effectId, name });
      return {};
    },
  };
  return { client, sent, meshSends, pass: () => pass, gen: () => gen };
}

let dom: FakeDomHandle;
let KioskSetup: typeof import("../src/ui/screens/kioskSetup").KioskSetup;
let setKioskSecret: typeof import("../src/halloween/kioskSecrets").setKioskSecret;
before(async () => {
  dom = installFakeDom();
  ({ KioskSetup } = await import("../src/ui/screens/kioskSetup"));
  ({ setKioskSecret } = await import("../src/halloween/kioskSecrets"));
});
after(async () => {
  // A closed sheet removes its layer (and, since #718, restores focus via the global
  // `document`) on a 320 ms timer: let those fire before the fake DOM goes away, or
  // they throw "document is not defined" after the test ended.
  clearOverlays();
  await new Promise((r) => setTimeout(r, 400));
  dom.uninstall();
});
beforeEach(() => {
  clearOverlays();
  localStorage.clear();
});

const flush = (n = 8) => settle(n);

function click(root: unknown, text: string, sel = "button"): void {
  const b = asFake(root)
    .querySelectorAll(sel)
    .find((x) => textOf(x).includes(text));
  assert.ok(b, `no ${sel} with "${text}" in: ${textOf(root as HTMLElement)}`);
  assert.ok(!(b as unknown as HTMLButtonElement).disabled, `"${text}" is disabled`);
  b.click();
}

test("setup end to end: library effect stored first, then the QR with the lamp's pass", async () => {
  const lamp = fakeLamp({ inMesh: true });
  let opened = "";
  const flow = KioskSetup({
    client: lamp.client as never,
    onDone: () => undefined,
    library: async () => [{ id: "lib-comet", name: "Comet", source: "comet-src" }],
    compile: async (src) => ({ ok: src === "comet-src", bytecode: new Uint8Array([1, 2, 3]) }),
    appBase: "http://localhost/app/",
    open: (u) => (opened = u),
  });
  document.body.append(flow.el);
  await flush();
  const el = flow.el;
  // 1. on
  asFake(el).querySelector(".ks-switch .k-switch")!.click();
  await flush();
  button("Next", el).click();
  await flush();
  // 2. idle: no loop on this lamp -> "This effect"
  await flush();
  assert.ok(textOf(el).includes("When nobody's playing"), textOf(el));
  button("Next", el).click();
  await flush();
  // 3. effects: pick Aurora + one from the library
  click(el, "Aurora", ".pw-tile");
  click(el, "Add from your library");
  await flush();
  click(document.body, "Comet", ".k-sheet .pw-tile");
  button("Next", el).click();
  await flush();
  // 4. visitors: the group switch is there and on (D-720); turn visitor AI off (D-718)
  await flush();
  const group = asFake(el).querySelector(".ks-group");
  assert.ok(group, "the whole-group switch shows in a mesh");
  assert.match(textOf(group), /all 3 fixtures/);
  const ai = asFake(el)
    .querySelectorAll(".ks-switch")
    .find((r) => textOf(r).includes("AI for visitors"))!;
  ai.querySelector(".k-switch")!.click();
  await flush();
  button("Next", el).click();
  await flush();
  // 5. review + save
  await flush();
  assert.match(textOf(el), /The whole group/);
  click(el, "Save and make the QR code");
  await flush(12);
  const order = lamp.sent.filter((s) => s.type === "store" || s.type === "set_kiosk_config").map((s) => s.type);
  assert.deepEqual(order, ["store", "set_kiosk_config"], "store the library effect first");
  const cfg = lamp.sent.find((s) => s.type === "set_kiosk_config")!;
  assert.equal(cfg["enabled"], true);
  assert.equal(cfg["guestPassRequired"], true);
  assert.equal(cfg["visitorAi"], false);
  assert.equal(cfg["visitorMesh"], true);
  assert.equal(cfg["rotateGuestPass"], true);
  assert.deepEqual((cfg["kioskEffects"] as { effectIds: string[] }).effectIds, ["fx-aurora", "lib-comet"]);
  // 6. the QR
  assert.ok(asFake(el).querySelector(".ks-qr [role=img]"), `QR drawn: ${textOf(el)}`);
  click(el, "Open as a visitor");
  const link = parseKioskLink(opened);
  assert.ok(link, opened);
  assert.equal(link.fixture, "Lobby Lamp");
  assert.equal(link.mac3, "ddeeff");
  assert.equal(link.gen, 1);
  assert.equal(b64urlEncode(link.pass), b64urlEncode(lamp.pass()));
  assert.ok(opened.startsWith("http://localhost/app/#/kiosk?"));
  flow.destroy();
  el.remove();
});

test("Make a new code rotates the pass (old QRs stop working)", async () => {
  const lamp = fakeLamp();
  // An existing kiosk with a code, set up from this phone.
  await lamp.client.setKioskConfig({ enabled: true, rotateGuestPass: true, ownerSecret: "x" });
  setKioskSecret("aa:bb:cc:dd:ee:ff", "x");
  const flow = KioskSetup({ client: lamp.client as never, onDone: () => undefined, library: async () => [] });
  document.body.append(flow.el);
  await flush();
  assert.ok(asFake(flow.el).querySelector(".ks-qr [role=img]"), "a running kiosk opens on its QR");
  const before = lamp.gen();
  click(flow.el, "Make a new code");
  await flush();
  click(document.body, "Make a new code", ".k-confirm button");
  await flush(10);
  assert.equal(lamp.gen(), before + 1);
  assert.match(textOf(flow.el), /old QR codes no longer work/);
  flow.destroy();
  flow.el.remove();
});

test("the sheet reads the effect mask in reply order (the store list is shown by name)", async () => {
  // Kiosk on, no code yet, mask bit 0 = the reply's first effect (Embers), not the first
  // by name (Aurora).
  const lamp = fakeLamp({ enabled: true, mask: 0b001 });
  setKioskSecret("aa:bb:cc:dd:ee:ff", "x");
  const flow = KioskSetup({ client: lamp.client as never, onDone: () => undefined, library: async () => [] });
  document.body.append(flow.el);
  await flush();
  button("Next", flow.el).click();
  await flush();
  button("Next", flow.el).click();
  await flush();
  assert.match(textOf(flow.el), /Effects visitors can pick/);
  const picked = asFake(flow.el)
    .querySelectorAll(".pw-tile")
    .filter((t) => t.getAttribute("aria-pressed") === "true")
    .map((t) => textOf(t));
  assert.equal(picked.length, 1, picked.join("|"));
  assert.match(picked[0]!, /Embers/);
  // Saving sends the ids, not a mask: nothing to get wrong on the way back.
  button("Next", flow.el).click();
  await flush();
  button("Next", flow.el).click();
  await flush();
  click(flow.el, "Save and make the QR code");
  await flush(12);
  const cfg = lamp.sent.find((x) => x.type === "set_kiosk_config")!;
  assert.deepEqual((cfg["kioskEffects"] as { effectIds: string[] }).effectIds, ["fx-embers"]);
  flow.destroy();
  flow.el.remove();
});

test("D-742: a 3-lamp mesh kiosk turns kiosk mode on for every lamp; each answer shows; the QR stays on this lamp", async () => {
  const lamp = fakeLamp({ inMesh: true, memberDown: 1 });
  let opened = "";
  const flow = KioskSetup({ client: lamp.client as never, onDone: () => undefined, library: async () => [], appBase: "http://localhost/app/", open: (u) => (opened = u) });
  document.body.append(flow.el);
  await flush();
  const el = flow.el;
  asFake(el).querySelector(".ks-switch .k-switch")!.click();
  await flush();
  for (let i = 0; i < 4; i++) {
    button("Next", el).click();
    await flush();
  }
  assert.match(textOf(el), /turns kiosk mode on for all 3 lamps/);
  click(el, "Save and make the QR code");
  await flush(14);
  // This lamp first (it makes the pass), then one group write to the others.
  const order = lamp.sent.filter((x) => x.type === "set_kiosk_config" || x.type === "mesh_send").map((x) => x.type);
  assert.deepEqual(order, ["set_kiosk_config", "mesh_send"]);
  const own = lamp.sent.find((x) => x.type === "set_kiosk_config")!;
  const member = lamp.meshSends[0]!;
  assert.equal(member["type"], "set_kiosk_config");
  assert.equal(member["enabled"], true);
  assert.equal(member["visitorMesh"], true);
  assert.equal(member["ownerSecret"], own["ownerSecret"], "the same owner secret on every lamp");
  assert.equal(member["rotateGuestPass"], undefined, "no guest pass on members");
  assert.equal(member["guestPass"], undefined);
  // Each lamp's answer: one member missed it.
  const rows = asFake(el).querySelectorAll(".ks-group-result .lp-member");
  assert.equal(rows.length, 3, textOf(el));
  assert.match(textOf(el), /Saved on 2 of 3 fixtures/);
  assert.ok(rows.some((r) => textOf(r).includes("Lobby Lamp (the QR's lamp)") && textOf(r).includes("Saved")));
  assert.ok(rows.some((r) => textOf(r).includes("Didn't answer in time")));
  // Try again reaches it.
  click(el, "Try those lamps again");
  await flush(10);
  assert.equal(lamp.meshSends.length, 2);
  assert.match(textOf(el), /Saved on all 3 fixtures/);
  assert.ok(!textOf(el).includes("Try those lamps again"));
  // The QR still names this lamp.
  click(el, "Open as a visitor");
  const link = parseKioskLink(opened);
  assert.equal(link?.fixture, "Lobby Lamp");
  assert.equal(link?.mac3, "ddeeff");
  flow.destroy();
  el.remove();
});
