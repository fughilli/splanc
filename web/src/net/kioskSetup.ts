/**
 * Kiosk v2, owner side (loop/kiosk spec §3.3, §3.9; D-715 guest code, D-718 visitor AI,
 * D-720 visitors control the whole group): the KioskStatus v2 fields, the setup draft the
 * owner's sheet edits, and the set_kiosk_config it sends.
 *
 * Pure (no DOM), unit-tested in tests/kioskSetup.test.ts. net/kiosk.ts keeps the v1
 * shape (countdown, revert); this adds the guest pass, kiosk effects, idle target and
 * visitor rights.
 */

import { b64urlDecode } from "./kioskLink";
import { KIOSK_DEFAULT_IDLE_S } from "./kiosk";

/** Visitors may switch between at most this many stored effects (KioskEffectSet). */
export const KIOSK_MAX_EFFECTS = 8;

/** Return-to-show choices (s); anything else is "custom". */
export const KIOSK_TIMEOUTS = [30, 120, 300] as const;

/** The v2 part of a kiosk_status (feature "kiosk_pass" and friends). */
export interface KioskV2 {
  guestPassRequired: boolean;
  /** 0 = no pass made yet. */
  guestPassGen: number;
  /** The pass (16 bytes), only in an owner-unlocked reply; null otherwise. */
  guestPass: Uint8Array | null;
  /** UTC seconds, 0 = never. */
  guestPassNotAfterS: number;
  /** Bit i = stored effect slot i is a kiosk effect (0 = every stored effect). */
  kioskEffectMask: number;
  loopOnIdle: boolean;
  visitorMesh: boolean;
  /** 0 = every member. */
  visitorMeshGroup: number;
  visitorAi: boolean;
  /** Switching the lamp off and on in a set rhythm turns kiosk mode off (the way back in
   * without the owner secret). undefined: firmware without it. */
  powerUnlock?: boolean | undefined;
}

/** The rhythm, in words that also work without seeing the lamp. The firmware counts a start
 * that lasted 1 to 10 s, and takes the last switch-off from 12 to 120 s after the sixth
 * (firmware/player_app/power_rhythm_core.h); these numbers leave room on both sides. */
export const POWER_UNLOCK_STEPS: readonly string[] = [
  "Switch the lamp off for 5 seconds, then on for 5 seconds. Do this six times; one more does no harm.",
  "Then leave it on for half a minute. It blinks three times, and its first light pulses.",
  "Switch it off for 5 seconds and on again, once. It blinks: kiosk mode is off.",
];
export const POWER_UNLOCK_NOTES: readonly string[] = [
  "No light to see? The times alone are enough.",
  "Everything else stays: effects, Wi-Fi and the lamp's name.",
  "Lamps on the same switch all leave kiosk mode together.",
  "If nothing happens, leave the lamp on for a minute and start again.",
];

function pick(r: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) if (r[k] !== undefined && r[k] !== null) return r[k];
  return undefined;
}
function flag(v: unknown): boolean | undefined {
  return typeof v === "boolean" ? v : undefined;
}
function num(v: unknown): number {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}
function bytes(v: unknown): Uint8Array | null {
  if (v instanceof Uint8Array) return v.length ? v : null;
  if (typeof v === "string" && v) {
    const b = b64urlDecode(v);
    return b && b.length ? b : null;
  }
  return null;
}

/** Wire (proto3 JSON, camel or snake) -> KioskV2. proto3 drops false/0 fields, so a
 * missing loop_on_idle / visitor_ai reads as false: the firmware reports them always
 * (they default true), so false here means the owner turned them off. */
export function kioskV2From(raw: unknown): KioskV2 {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    guestPassRequired: pick(r, "guestPassRequired", "guest_pass_required") === true,
    guestPassGen: num(pick(r, "guestPassGen", "guest_pass_gen")),
    guestPass: bytes(pick(r, "guestPass", "guest_pass")),
    guestPassNotAfterS: num(pick(r, "guestPassNotAfterS", "guest_pass_not_after_s")),
    kioskEffectMask: num(pick(r, "kioskEffectMask", "kiosk_effect_mask")) >>> 0,
    loopOnIdle: pick(r, "loopOnIdle", "loop_on_idle") === true,
    visitorMesh: pick(r, "visitorMesh", "visitor_mesh") === true,
    visitorMeshGroup: num(pick(r, "visitorMeshGroup", "visitor_mesh_group")),
    visitorAi: pick(r, "visitorAi", "visitor_ai") === true,
    powerUnlock: flag(pick(r, "powerUnlock", "power_unlock")),
  };
}

/** Expiry choices for the guest code. */
export type ExpiryChoice = "never" | "day" | "week" | "month" | "date";

/** What the owner's setup sheet edits. */
export interface KioskDraft {
  enabled: boolean;
  idleTimeoutS: number;
  /** "loop": back to the running loop's current entry; "effect": the captured attract show. */
  idle: "loop" | "effect";
  /** Capture what's playing now as the attract show (the "effect" idle target). */
  capture: boolean;
  /** Stored effect ids visitors may pick ([] = every stored effect). */
  effects: string[];
  guestPassRequired: boolean;
  expiry: ExpiryChoice;
  /** For "date": local YYYY-MM-DD; the code works through the end of that day. */
  expiryDate: string;
  visitorAi: boolean;
  /** Visitors' choices play on every fixture of the mesh (D-720). */
  visitorMesh: boolean;
  /** The power rhythm may turn kiosk mode off. undefined: the lamp doesn't have it. */
  powerUnlock?: boolean | undefined;
  /** Make a new code on save (retires old QRs). */
  rotate: boolean;
  /** Label printed on the sign / shown to visitors. */
  label: string;
}

/** Effect ids from the device's kiosk_effect_mask. Bit i is the i-th entry of the
 * list_stored_effects reply **in reply order** (so the mask stays right after a stored
 * effect is deleted). Pass the reply's list as it came, never the app's name-sorted
 * view (net/effectStore normalizeStoredEffects sorts by name). */
export function effectsFromMask(mask: number, replyOrder: readonly { effectId: string }[]): string[] {
  if (!mask) return [];
  return replyOrder.filter((_, i) => i < 32 && (mask >>> i) & 1).map((e) => e.effectId);
}

/** Today's draft, from the device. `hasLoop`: the lamp has a loop to return to. */
export function draftFrom(
  v1: { enabled: boolean; idleTimeoutS: number; hasAttract: boolean } | null,
  v2: KioskV2,
  /** `replyOrder`: the list_stored_effects reply's effects as they came (see effectsFromMask). */
  opts: { replyOrder: readonly { effectId: string }[]; hasLoop: boolean; inMesh: boolean; label: string },
): KioskDraft {
  const fresh = !v1?.enabled;
  return {
    enabled: v1?.enabled ?? false,
    idleTimeoutS: v1?.idleTimeoutS || KIOSK_DEFAULT_IDLE_S,
    idle: opts.hasLoop && (fresh || v2.loopOnIdle) ? "loop" : "effect",
    capture: fresh && !v1?.hasAttract,
    effects: effectsFromMask(v2.kioskEffectMask, opts.replyOrder),
    // D-715: the code is required by default.
    guestPassRequired: fresh ? true : v2.guestPassRequired,
    expiry: v2.guestPassNotAfterS ? "date" : "never",
    expiryDate: v2.guestPassNotAfterS ? isoDate(new Date(v2.guestPassNotAfterS * 1000)) : "",
    visitorAi: fresh ? true : v2.visitorAi,
    // D-720: on by default in a mesh.
    visitorMesh: opts.inMesh && (fresh || v2.visitorMesh),
    powerUnlock: v2.powerUnlock,
    rotate: false,
    label: opts.label,
  };
}

export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** UTC seconds the code stops working (0 = never). `now` in ms. */
export function expiryUnixS(d: Pick<KioskDraft, "expiry" | "expiryDate">, now = Date.now()): number {
  const day = 86_400;
  const s = Math.floor(now / 1000);
  switch (d.expiry) {
    case "day":
      return s + day;
    case "week":
      return s + 7 * day;
    case "month":
      return s + 30 * day;
    case "date": {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d.expiryDate);
      if (!m) return 0;
      // The end of that local day.
      return Math.floor(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59).getTime() / 1000);
    }
    default:
      return 0;
  }
}

export function expiryWords(notAfterS: number, now = Date.now()): string {
  if (!notAfterS) return "Never expires";
  if (notAfterS * 1000 <= now) return "Expired";
  const d = new Date(notAfterS * 1000);
  return `Works until ${d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
}

export function timeoutWords(s: number): string {
  if (s < 60) return `${s} s`;
  if (s % 60 === 0) return `${s / 60} min`;
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** Problems that block saving ("" = fine). */
export function validateDraft(d: KioskDraft, now = Date.now()): string {
  if (!Number.isFinite(d.idleTimeoutS) || d.idleTimeoutS < 10 || d.idleTimeoutS > 86_400) return "Return to the show after 10 seconds to 24 hours.";
  if (d.effects.length > KIOSK_MAX_EFFECTS) return `Pick at most ${KIOSK_MAX_EFFECTS} effects for visitors.`;
  if (d.expiry === "date") {
    const t = expiryUnixS(d, now);
    if (!t) return "Pick the day the code stops working.";
    if (t * 1000 <= now) return "That day has passed.";
  }
  return "";
}

/** The set_kiosk_config fields (camel proto3 JSON) for the draft. `hasPass`: the device
 * already has a guest pass (gen > 0); without one, a required code makes the first. */
export function kioskSetupFields(
  d: KioskDraft,
  opts: { ownerSecret: string; hasPass: boolean; inMesh: boolean; now?: number },
): Record<string, unknown> {
  const f: Record<string, unknown> = {
    enabled: d.enabled,
    idleTimeoutS: Math.round(d.idleTimeoutS),
    captureAttractFromCurrent: d.enabled && d.idle === "effect" && d.capture,
    ownerSecret: opts.ownerSecret,
    guestPassRequired: d.guestPassRequired,
    guestPassNotAfterS: expiryUnixS(d, opts.now),
    kioskEffects: { effectIds: d.effects.slice(0, KIOSK_MAX_EFFECTS) },
    loopOnIdle: d.idle === "loop",
    visitorAi: d.visitorAi,
  };
  if (d.rotate || (d.enabled && !opts.hasPass)) f["rotateGuestPass"] = true;
  if (d.powerUnlock !== undefined) f["powerUnlock"] = d.powerUnlock;
  if (opts.inMesh) {
    f["visitorMesh"] = d.visitorMesh;
    f["visitorMeshGroup"] = 0;
  }
  return f;
}

/** The plain-language summary rows of the review step. */
export function draftSummary(
  d: KioskDraft,
  opts: { effectName: (id: string) => string; storedCount: number; meshSize: number; now?: number },
): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  rows.push({ label: "Kiosk mode", value: d.enabled ? `On · back to the show after ${timeoutWords(d.idleTimeoutS)} idle` : "Off" });
  if (!d.enabled) return rows;
  rows.push({
    label: "When nobody's playing",
    value: d.idle === "loop" ? "The running loop" : d.capture ? "What's playing now" : "The show saved before",
  });
  rows.push({
    label: "Visitors can pick",
    value: d.effects.length ? d.effects.map(opts.effectName).join(", ") : `Any of the ${opts.storedCount} stored effects`,
  });
  rows.push({
    label: "Guest code",
    value: d.guestPassRequired
      ? `Needed to play · ${expiryWords(expiryUnixS(d, opts.now), opts.now).toLowerCase()}${d.rotate ? " · a new code (old QR codes stop working)" : ""}`
      : "Not needed: anyone nearby with the app can play",
  });
  rows.push({ label: "AI for visitors", value: d.visitorAi ? "On: visitors can write their own effect (it's wiped after)" : "Off" });
  if (d.powerUnlock !== undefined) {
    rows.push({
      label: "Way back in",
      value: d.powerUnlock ? "Switching the lamp off and on in a set rhythm turns kiosk mode off" : "Only this phone, or a USB cable",
    });
  }
  if (opts.meshSize > 1) {
    rows.push({
      label: "Visitors control",
      value: d.visitorMesh ? `The whole group: all ${opts.meshSize} fixtures in this mesh` : "Only this lamp",
    });
  }
  return rows;
}
