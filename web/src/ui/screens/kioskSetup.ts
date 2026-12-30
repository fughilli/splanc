/**
 * Kiosk setup (loop/kiosk spec §3.9; D-715 guest code, D-718 visitor AI, D-720 visitors
 * control the whole group): Device settings → Kiosk → "Set up kiosk…" opens this flow in
 * its own sheet:
 *
 *   1. on/off + return-to-show time      4. visitors: guest code (required, expiry),
 *   2. what it shows when idle              AI, whole group
 *   3. the kiosk effects (≤ 8, "add      5. check and save (owner-unlocked set_kiosk_config)
 *      from your library" stores them)   6. the QR: PNG / SVG / print sign / share /
 *                                           new code / open as a visitor
 *
 * The guest pass is made on the lamp; only an owner-unlocked reply carries it, which is
 * what the QR is built from (so a second owner phone makes the same QR). "Make a new code"
 * rotates it: every printed QR stops working.
 */

import { Button, Field, Sheet, Switch, confirmDialog, toast } from "../kit";
import { KIOSK_DEFAULT_IDLE_S, normalizeKioskStatus, type KioskStatus } from "../../net/kiosk";
import {
  KIOSK_MAX_EFFECTS,
  KIOSK_TIMEOUTS,
  draftFrom,
  draftSummary,
  expiryWords,
  kioskSetupFields,
  kioskV2From,
  timeoutWords,
  validateDraft,
  type ExpiryChoice,
  type KioskDraft,
  type KioskV2,
} from "../../net/kioskSetup";
import { buildKioskLink, mac3Of } from "../../net/kioskLink";
import { normalizeStoredEffects, storeErrorText, type StoredEffects } from "../../net/effectStore";
import { deviceHasLoops, storeLine, STORE_CAPACITY, type LoopState } from "../../net/loop";
import type { KioskStatusMessage, SetKioskConfigMessage, StoredEffectListMessage } from "../../net/proto";
import { downloadBlob, printSign, qrElement, qrFileStem, qrMatrix, qrPngBlob, qrSvgText, signHtml } from "../qr";
import { ensureKioskSecret, kioskSecretFor, setKioskSecret } from "../../halloween/kioskSecrets";
import { kioskStore } from "../../halloween/kioskStore";
import { loopCompile, loopLibrary, memberList, type CompileFn, type LibraryEffect } from "./loopBuilder";
import { GroupOutcome, sendToGroup, type GroupClient } from "../../net/groupWrite";
import { kioskHelpButton } from "./kioskHelp";
import { nodeLabel } from "./meshModel";
import type { ClientMessage } from "@ledmapper/protocol";
import { installPowerStyles } from "./power.css";
import { installScheduleStyles } from "./schedule.css";
import { installLoopStyles } from "./loop.css";

export interface KioskSetupClient {
  readonly welcome: { mac?: string; deviceName?: string; features?: string[] } | null;
  getKioskStatus(): Promise<KioskStatusMessage>;
  setKioskConfig(cfg: Omit<SetKioskConfigMessage, "type">): Promise<KioskStatusMessage>;
  kioskUnlock(secret: string): Promise<KioskStatusMessage>;
  listStoredEffects(): Promise<StoredEffectListMessage>;
  storeEffect(effectId: string, name: string, fxb: Uint8Array): Promise<unknown>;
  getLoops?(loopId?: number): Promise<LoopState>;
  readonly meshState?: { on?: boolean; node?: number; members?: unknown[] } | null;
  /** Whole-mesh writes (net/groupWrite.ts): D-742 turns kiosk mode on for every lamp. */
  meshSend?: GroupClient["meshSend"];
}

export interface KioskSetupOpts {
  client: KioskSetupClient;
  onDone: () => void;
  library?: () => Promise<LibraryEffect[]>;
  compile?: CompileFn;
  /** Where "Open as a visitor" points (default: this app). */
  appBase?: string;
  /** Opens a URL (tests stub it). */
  open?: (url: string) => void;
}

type Step = "power" | "idle" | "effects" | "visitors" | "review" | "qr";
const ORDER: Step[] = ["power", "idle", "effects", "visitors", "review", "qr"];

function errText(e: unknown): string {
  const code = (e as { code?: string } | null)?.code;
  if (code === "kiosk_locked") return "the lamp is locked to another owner phone";
  if (code === "kiosk_bad_secret") return "this phone's owner secret doesn't match the lamp";
  if (code === "kiosk_no_effect") return "nothing is playing to use as the show: start an effect first";
  if (code === "kiosk_bad_config") return "the lamp didn't accept these settings";
  return e instanceof Error ? e.message : String(e);
}

function appBase(): string {
  return `${location.origin}${location.pathname}`;
}

export function KioskSetup(opts: KioskSetupOpts): { el: HTMLElement; destroy: () => void } {
  installPowerStyles();
  installScheduleStyles();
  installLoopStyles();
  const c = opts.client;
  const el = document.createElement("div");
  el.className = "lp-builder ks-setup";
  const mac = c.welcome?.mac ?? "";
  const meshSize = c.meshState?.on ? (c.meshState.members?.length ?? 0) : 0;
  const inMesh = meshSize > 1 && (c.welcome?.features ?? []).includes("mesh");
  let step: Step = "power";
  let v1: KioskStatus | null = kioskStore.status;
  let v2: KioskV2 | null = null;
  let stored: StoredEffects | null = null;
  let hasLoop = false;
  const library = new Map<string, LibraryEffect>();
  let draft: KioskDraft | null = null;
  let busy = false;
  let status = "";
  let statusErr = false;
  let destroyed = false;
  let customTimeout = false;
  /** D-742: each lamp's answer to the group kiosk write (null: not in a mesh / not sent). */
  let group: GroupOutcome | null = null;

  const nameOf = (id: string): string => stored?.effects.find((e) => e.effectId === id)?.name || library.get(id)?.name || id;
  const onLamp = (id: string): boolean => stored?.effects.some((e) => e.effectId === id) ?? false;

  // -- builders -------------------------------------------------------------------------

  function headline(text: string, sub?: string): HTMLElement[] {
    const h = document.createElement("h1");
    h.className = "screen-headline";
    h.textContent = text;
    const out: HTMLElement[] = [h];
    if (sub) {
      const p = document.createElement("p");
      p.className = "screen-sub";
      p.textContent = sub;
      out.push(p);
    }
    return out;
  }
  function stepLine(): HTMLElement {
    const s = document.createElement("div");
    s.className = "pw-steps";
    s.textContent = `Step ${ORDER.indexOf(step) + 1} of ${ORDER.length}`;
    return s;
  }
  function note(text: string, warn = false): HTMLElement {
    const p = document.createElement("div");
    p.className = "sc-status";
    p.dataset["warn"] = String(warn);
    p.textContent = text;
    return p;
  }
  function tile(name: string, hint: string, glyph: string, on: boolean, onClick: () => void, disabled = false): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "pw-tile";
    b.setAttribute("aria-pressed", String(on));
    b.disabled = disabled;
    const g = document.createElement("span");
    g.className = "pw-tile-glyph";
    g.textContent = glyph;
    const t = document.createElement("div");
    t.className = "pw-tile-text";
    const n = document.createElement("span");
    n.className = "pw-tile-name";
    n.textContent = name;
    const h = document.createElement("span");
    h.className = "pw-tile-hint";
    h.textContent = hint;
    t.append(n, h);
    b.append(g, t);
    b.addEventListener("click", onClick);
    return b;
  }
  function list(...items: HTMLElement[]): HTMLElement {
    const l = document.createElement("div");
    l.className = "pw-list";
    l.append(...items);
    return l;
  }
  function switchRow(name: string, hint: string, on: boolean, onChange: (v: boolean) => void, cls = ""): HTMLElement {
    const row = document.createElement("div");
    row.className = `sc-rule ks-switch ${cls}`.trim();
    const t = document.createElement("div");
    t.className = "ks-switch-text";
    const n = document.createElement("div");
    n.className = "pw-tile-name";
    n.textContent = name;
    const h = document.createElement("div");
    h.className = "pw-tile-hint";
    h.textContent = hint;
    t.append(n, h);
    row.append(t, Switch({ on, label: name, onChange }).el);
    return row;
  }
  function footer(primary: HTMLButtonElement | null, backLabel = "Back"): HTMLElement {
    const f = document.createElement("div");
    f.className = "pw-footer";
    f.append(Button({ label: backLabel, variant: "quiet", disabled: busy, onClick: back }));
    if (primary) f.append(primary);
    return f;
  }
  function go(s: Step): void {
    step = s;
    status = "";
    render();
    // In the sheet: back to its top (title and close stay in view); on a page: the flow.
    const sheet = el.closest?.(".k-sheet") as HTMLElement | null;
    if (sheet) {
      sheet.scrollTop = 0; // compact (keyboard) mode scrolls the whole sheet
      const body = el.closest?.(".k-sheet > :nth-child(2)") as HTMLElement | null;
      if (body) body.scrollTop = 0;
    }
    else el.scrollIntoView?.({ block: "start" });
  }
  function next(label = "Next", disabled = false): HTMLButtonElement {
    let to = ORDER[ORDER.indexOf(step) + 1] ?? "review";
    // Kiosk off: nothing else to set.
    if (step === "power" && draft && !draft.enabled) to = "review";
    return Button({ label, variant: "primary", disabled: busy || disabled, onClick: () => go(to) });
  }
  function back(): void {
    const i = ORDER.indexOf(step);
    if (step === "review" && draft && !draft.enabled) go("power");
    else if (i <= 0 || step === "qr") opts.onDone();
    else go(ORDER[i - 1]!);
  }

  /** The way back in, while the lamp's settings are locked to a password. */
  function lockedHelp(): HTMLElement[] {
    return v1?.enabled && !v1.ownerUnlocked ? [kioskHelpButton(() => v2?.powerUnlock)] : [];
  }

  // -- steps ----------------------------------------------------------------------------

  function powerStep(d: KioskDraft): HTMLElement[] {
    const parts: HTMLElement[] = [
      stepLine(),
      ...headline("Kiosk mode", "For a public place: visitors play with the lights from their phones, and the lamp goes back to its show by itself."),
      switchRow(
        "Kiosk mode",
        d.enabled ? "On: visitors can play; your settings stay locked to this phone" : "Off: the lamp is yours alone",
        d.enabled,
        (v) => {
          d.enabled = v;
          render();
        },
      ),
    ];
    if (d.enabled) {
      const cap = document.createElement("div");
      cap.className = "pw-section-cap";
      cap.textContent = "Back to the show after nobody plays for";
      const isCustom = customTimeout || !(KIOSK_TIMEOUTS as readonly number[]).includes(d.idleTimeoutS);
      const tiles = KIOSK_TIMEOUTS.map((s) =>
        tile(timeoutWords(s), s === 120 ? "The usual" : s < 120 ? "Busy places" : "Slow visits", "◷", !isCustom && d.idleTimeoutS === s, () => {
          customTimeout = false;
          d.idleTimeoutS = s;
          render();
        }),
      );
      tiles.push(
        tile("Another time", "Type it in seconds", "…", isCustom, () => {
          customTimeout = true;
          render();
        }),
      );
      parts.push(cap, list(...tiles));
      if (isCustom) {
        const f = Field({ label: "Seconds (10 to 86400)", type: "number", value: String(d.idleTimeoutS) });
        f.input.inputMode = "numeric";
        f.input.min = "10";
        f.input.max = "86400";
        f.input.addEventListener("change", () => {
          d.idleTimeoutS = Math.round(Number(f.input.value) || KIOSK_DEFAULT_IDLE_S);
          render();
        });
        parts.push(f.el);
      }
      if (d.powerUnlock !== undefined) {
        parts.push(
          switchRow(
            "Way back in with the power switch",
            d.powerUnlock
              ? "If you lose this phone, switching the lamp off and on in a set rhythm turns kiosk mode off. Anyone who can reach the switch can do it."
              : "Off: a forgotten password can then only be removed over USB.",
            d.powerUnlock,
            (v) => {
              d.powerUnlock = v;
              render();
            },
          ),
        );
        if (!d.powerUnlock) parts.push(note("If you lose this phone, you'll need a USB cable and a computer to change this lamp's settings.", true));
      }
    }
    parts.push(...lockedHelp(), footer(next(), "Cancel"));
    return parts;
  }

  function idleStep(d: KioskDraft): HTMLElement[] {
    const parts: HTMLElement[] = [stepLine(), ...headline("When nobody's playing", "What the lamp goes back to after a visitor stops.")];
    parts.push(
      list(
        tile(
          "The running loop",
          hasLoop ? "Back to the loop, at the effect it would be playing by now." : "This lamp has no loop yet: make one under Schedule → Loops.",
          "↻",
          d.idle === "loop",
          () => {
            d.idle = "loop";
            render();
          },
          !hasLoop,
        ),
        tile(
          "This effect",
          v1?.hasAttract ? `The show saved before${v1.attractName ? ` (${v1.attractName})` : ""}, or what's playing now.` : "What's playing now, with its settings and brightness.",
          "✦",
          d.idle === "effect",
          () => {
            d.idle = "effect";
            render();
          },
        ),
      ),
    );
    if (d.idle === "effect" && v1?.hasAttract) {
      parts.push(
        switchRow("Use what's playing now", d.capture ? "Saves the current effect as the show" : "Keeps the show saved before", d.capture, (v) => {
          d.capture = v;
          render();
        }),
      );
    }
    parts.push(footer(next()));
    return parts;
  }

  function effectsStep(d: KioskDraft): HTMLElement[] {
    const parts: HTMLElement[] = [
      stepLine(),
      ...headline("Effects visitors can pick", `Up to ${KIOSK_MAX_EFFECTS} stored effects. Pick none to offer every stored effect.`),
    ];
    const cap = stored?.capacity || STORE_CAPACITY;
    parts.push(note(stored ? `Stored on the lamp: ${storeLine(stored.effects.length, cap)}` : "Reading the lamp's effect store…"));
    const tiles: HTMLElement[] = [];
    for (const e of stored?.effects ?? []) {
      const on = d.effects.includes(e.effectId);
      const full = !on && d.effects.length >= KIOSK_MAX_EFFECTS;
      tiles.push(
        tile(e.name || e.effectId, on ? "Visitors can pick this" : full ? `${KIOSK_MAX_EFFECTS} picked already` : "Tap to offer it", on ? "✓" : "○", on, () => toggle(d, e.effectId), full),
      );
    }
    for (const id of d.effects.filter((x) => !onLamp(x))) {
      tiles.push(tile(nameOf(id), "From your library · stored on the lamp when you save", "✓", true, () => toggle(d, id)));
    }
    if (tiles.length) parts.push(list(...tiles));
    else if (stored) parts.push(note("Nothing is stored on this lamp yet. Add effects from your library."));
    const free = Math.max(0, cap - (stored?.effects.length ?? 0) - d.effects.filter((x) => !onLamp(x)).length);
    const add = Button({
      label: "Add from your library",
      icon: "plus",
      block: true,
      disabled: busy || d.effects.length >= KIOSK_MAX_EFFECTS || free <= 0,
      onClick: () => openLibrary(d),
    });
    parts.push(add);
    if (free <= 0 && stored) parts.push(note("The lamp's store is full: delete a stored effect in Device settings → Stored effects to add another.", true));
    parts.push(footer(next()));
    return parts;
  }

  function toggle(d: KioskDraft, id: string): void {
    const i = d.effects.indexOf(id);
    if (i >= 0) d.effects.splice(i, 1);
    else if (d.effects.length < KIOSK_MAX_EFFECTS) d.effects.push(id);
    render();
  }

  function openLibrary(d: KioskDraft): void {
    const sheet = Sheet("Add from your library");
    const body = document.createElement("div");
    body.className = "pw-list";
    const items = [...library.values()].filter((e) => !onLamp(e.id) && !d.effects.includes(e.id));
    if (!items.length) {
      const p = document.createElement("p");
      p.className = "pw-empty";
      p.textContent = "Nothing else in your library. Save effects from the editor first.";
      body.append(p);
    }
    for (const e of items) {
      body.append(
        tile(e.name, "Stored on the lamp when you save", "+", false, () => {
          d.effects.push(e.id);
          sheet.close();
          render();
        }),
      );
    }
    sheet.body.append(body);
  }

  function visitorsStep(d: KioskDraft): HTMLElement[] {
    const parts: HTMLElement[] = [stepLine(), ...headline("Visitors", "Who can play, and what they can do.")];
    // D-720: in a mesh, what a visitor plays reaches the whole group. Said first, plainly.
    if (inMesh) {
      parts.push(
        switchRow(
          "Visitors control the whole group",
          d.visitorMesh
            ? `A visitor's choice plays on all ${meshSize} fixtures in this mesh, not just this lamp.`
            : "A visitor's choice plays on this lamp only.",
          d.visitorMesh,
          (v) => {
            d.visitorMesh = v;
            render();
          },
          "ks-group",
        ),
      );
    }
    const capCode = document.createElement("div");
    capCode.className = "pw-section-cap";
    capCode.textContent = "Guest code";
    parts.push(
      capCode,
      switchRow(
        "Require the QR code to play",
        d.guestPassRequired
          ? "Only phones that scanned your sign can play. Making a new code retires old signs."
          : "Anyone nearby with the Splanc app can play, sign or not.",
        d.guestPassRequired,
        (v) => {
          d.guestPassRequired = v;
          render();
        },
      ),
    );
    if (d.guestPassRequired) {
      const capExp = document.createElement("div");
      capExp.className = "pw-section-cap";
      capExp.textContent = "The code stops working";
      const choices: [ExpiryChoice, string, string][] = [
        ["never", "Never", "Until you make a new code"],
        ["day", "In a day", "A one-day event"],
        ["week", "In a week", ""],
        ["month", "In a month", ""],
        ["date", "On a day you pick", "Through the end of that day"],
      ];
      parts.push(
        capExp,
        list(
          ...choices.map(([k, n, h]) =>
            tile(n, h, k === "never" ? "∞" : "◷", d.expiry === k, () => {
              d.expiry = k;
              render();
            }),
          ),
        ),
      );
      if (d.expiry === "date") {
        const f = Field({ label: "Last day", type: "date", value: d.expiryDate });
        f.input.addEventListener("change", () => {
          d.expiryDate = f.input.value;
          render();
        });
        parts.push(f.el);
      }
      if (v2?.guestPassGen) {
        parts.push(
          switchRow(
            "Make a new code when I save",
            d.rotate ? "Old QR codes stop working: print the new sign." : "Keep the current code: printed signs keep working.",
            d.rotate,
            (v) => {
              d.rotate = v;
              render();
            },
          ),
        );
      }
    }
    const capMore = document.createElement("div");
    capMore.className = "pw-section-cap";
    capMore.textContent = "What visitors can do";
    parts.push(
      capMore,
      switchRow(
        "AI for visitors",
        d.visitorAi
          ? "Visitors can describe an effect and have AI write it (free). It plays only while they're here, then it's wiped."
          : "Off: visitors pick from your effects only.",
        d.visitorAi,
        (v) => {
          d.visitorAi = v;
          render();
        },
      ),
    );
    parts.push(footer(next()));
    return parts;
  }

  function reviewStep(d: KioskDraft): HTMLElement[] {
    const parts: HTMLElement[] = [stepLine(), ...headline("Check and save")];
    const card = document.createElement("dl");
    card.className = "ks-summary";
    for (const r of draftSummary(d, { effectName: nameOf, storedCount: stored?.effects.length ?? 0, meshSize: inMesh ? meshSize : 0 })) {
      const t = document.createElement("dt");
      t.textContent = r.label;
      const v = document.createElement("dd");
      v.textContent = r.value;
      card.append(t, v);
    }
    parts.push(card);
    if (inMesh) {
      const g = document.createElement("div");
      g.className = "lp-group";
      const name = c.welcome?.deviceName ?? "this lamp";
      g.textContent = d.enabled
        ? `Saving turns kiosk mode on for all ${meshSize} lamps in this group. The QR code points at ${name}` +
          (d.visitorMesh ? `, which passes what visitors play to the others.` : ".")
        : `Saving turns kiosk mode off on all ${meshSize} lamps in this group.`;
      parts.push(g);
    }
    const toStore = d.effects.filter((x) => !onLamp(x));
    if (d.enabled && toStore.length) parts.push(note(`Saving stores ${toStore.length} effect${toStore.length === 1 ? "" : "s"} from your library on the lamp first.`));
    if (!d.enabled) parts.push(...groupCard(d));
    const err = validateDraft(d);
    if (err) parts.push(note(err, true));
    if (status) parts.push(note(status, statusErr));
    if (statusErr) parts.push(...lockedHelp());
    parts.push(footer(Button({ label: busy ? "Saving…" : d.enabled ? "Save and make the QR code" : "Turn kiosk mode off", variant: "primary", disabled: busy || !!err, onClick: () => void save(d) })));
    return parts;
  }

  function qrStep(d: KioskDraft): HTMLElement[] {
    const parts: HTMLElement[] = [...headline("Your kiosk QR code", "Print it and put it by the lights. Scanning it lets a visitor play.")];
    const pass = v2?.guestPass;
    if (!pass || pass.length !== 16) {
      parts.push(note(v2?.guestPassRequired ? "The lamp didn't send its guest code. Close this and unlock the lamp again." : "This lamp's firmware doesn't make guest codes yet.", true));
      parts.push(footer(null, "Done"));
      return parts;
    }
    const name = c.welcome?.deviceName ?? "Splanc";
    const url = buildKioskLink({ fixture: name, mac3: mac3Of(mac), pass, gen: v2?.guestPassGen ?? 0, label: d.label });
    const m = qrMatrix(url);
    const card = document.createElement("div");
    card.className = "ks-qr-card";
    const head = document.createElement("div");
    head.className = "ks-qr-head";
    head.textContent = "Scan to play with the lights";
    const qr = document.createElement("div");
    qr.className = "ks-qr";
    qr.append(qrElement(m, `QR code for ${d.label || name}`));
    const lab = document.createElement("div");
    lab.className = "ks-qr-label";
    lab.textContent = d.label || name;
    const meta = document.createElement("div");
    meta.className = "pw-tile-hint";
    meta.textContent = `Code ${v2?.guestPassGen ?? 0} · ${expiryWords(v2?.guestPassNotAfterS ?? 0).toLowerCase()}${v2?.guestPassRequired ? "" : " · not needed to play"}`;
    card.append(head, qr, lab, meta);
    parts.push(card, ...groupCard(d));
    const f = Field({ label: "Name on the sign", value: d.label, placeholder: name });
    f.input.maxLength = 40;
    f.input.addEventListener("change", () => {
      d.label = f.input.value.trim();
      render();
    });
    parts.push(f.el);
    const stem = qrFileStem(d.label || name);
    const actions = document.createElement("div");
    actions.className = "ks-actions";
    actions.append(
      Button({ label: "Print the sign", variant: "primary", onClick: () => printSign(signHtml(m, { label: d.label || name })) }),
      Button({
        label: "Download PNG",
        icon: "download",
        variant: "quiet",
        onClick: () =>
          void qrPngBlob(m).then(
            (b) => downloadBlob(b, `${stem}.png`),
            () => toast("Couldn't make the PNG", { error: true }),
          ),
      }),
      Button({ label: "Download SVG", icon: "download", variant: "quiet", onClick: () => downloadBlob(new Blob([qrSvgText(m)], { type: "image/svg+xml" }), `${stem}.svg`) }),
    );
    if (typeof navigator !== "undefined" && "share" in navigator) {
      actions.append(
        Button({
          label: "Share",
          icon: "share",
          variant: "quiet",
          onClick: () => void navigator.share({ title: d.label || name, text: "Scan to play with the lights", url }).catch(() => undefined),
        }),
      );
    }
    actions.append(
      Button({
        label: "Open as a visitor on this phone",
        variant: "quiet",
        onClick: () => (opts.open ?? ((u: string) => window.open(u, "_blank")))(buildKioskLink({ fixture: name, mac3: mac3Of(mac), pass, gen: v2?.guestPassGen ?? 0, label: d.label }, opts.appBase ?? appBase())),
      }),
    );
    parts.push(actions);
    const rot = document.createElement("div");
    rot.className = "ks-rotate";
    rot.append(
      note("Lost a sign, or want to retire old ones? Making a new code means old QR codes stop working: print the new sign after."),
      Button({ label: "Make a new code", variant: "danger", block: true, disabled: busy, onClick: () => void rotate() }),
    );
    parts.push(rot);
    if (status) parts.push(note(status, statusErr));
    parts.push(footer(null, "Done"));
    return parts;
  }

  // -- device I/O -----------------------------------------------------------------------

  async function unlocked(): Promise<string> {
    if (!mac) throw new Error("connect once so the lamp's identity is known");
    const secret = kioskSecretFor(mac) ?? ensureKioskSecret(mac);
    if (v1?.enabled && !v1.ownerUnlocked) {
      const u = await c.kioskUnlock(secret);
      if (!u.ownerUnlocked) throw new Error("this phone's owner secret doesn't match the lamp");
      adopt(u);
    }
    setKioskSecret(mac, secret);
    return secret;
  }

  function adopt(m: KioskStatusMessage): void {
    const s = normalizeKioskStatus(m);
    if (s) {
      v1 = s;
      kioskStore.apply(s);
    }
    const next = kioskV2From(m);
    // Keep a pass we already have when a reply (not owner-unlocked) leaves it out.
    if (!next.guestPass && v2?.guestPass && next.guestPassGen === v2.guestPassGen) next.guestPass = v2.guestPass;
    v2 = next;
  }

  async function storeFromLibrary(ids: string[]): Promise<void> {
    const compile = opts.compile ?? loopCompile;
    for (const id of ids) {
      const e = library.get(id);
      if (!e) throw new Error(`"${id}" isn't in your library`);
      status = `Storing “${e.name}” on the lamp…`;
      render();
      const r = await compile(e.source);
      if (!r.ok || !r.bytecode) throw new Error(`“${e.name}” didn't compile`);
      try {
        await c.storeEffect(e.id, e.name.slice(0, 32), r.bytecode);
      } catch (err) {
        throw new Error(`couldn't store “${e.name}”: ${storeErrorText(err)}`);
      }
    }
    if (ids.length) stored = normalizeStoredEffects(await c.listStoredEffects());
  }

  /** The set_kiosk_config every other lamp in the group gets (D-742): kiosk mode on (or off)
   * with the same timing and visitor rights, so a member takes the visitors' plays the
   * setup lamp relays to it (#818 members only take them with their own kiosk on). No guest
   * pass: visitors connect to the setup lamp, which checks it. The owner secret is the same
   * one, so this phone can unlock each lamp later; no kiosk effect list (store order is per
   * lamp, and the setup lamp picks what visitors play). */
  function memberConfig(d: KioskDraft, secret: string): ClientMessage {
    const m: Record<string, unknown> = {
      type: "set_kiosk_config",
      enabled: d.enabled,
      idleTimeoutS: Math.round(d.idleTimeoutS),
      ownerSecret: secret,
      guestPassRequired: false,
      loopOnIdle: d.idle === "loop",
      visitorAi: d.visitorAi,
      visitorMesh: d.visitorMesh,
      visitorMeshGroup: 0,
    };
    if (d.powerUnlock !== undefined) m["powerUnlock"] = d.powerUnlock;
    if (d.enabled && d.idle === "effect" && d.capture) m["captureAttractFromCurrent"] = true;
    return m as unknown as ClientMessage;
  }

  /** Write the kiosk config to every lamp in the group; each lamp's answer lands in `group`. */
  async function writeGroup(d: KioskDraft, secret: string): Promise<void> {
    if (!inMesh || !c.meshSend) return;
    const out = new GroupOutcome();
    group = out;
    status = `Turning kiosk mode ${d.enabled ? "on" : "off"} on every lamp in the group…`;
    render();
    try {
      await sendToGroup(c as unknown as GroupClient, memberConfig(d, secret), out, 6000);
    } catch (e) {
      out.error = e instanceof Error ? e.message : String(e);
    }
  }

  async function retryGroup(d: KioskDraft): Promise<void> {
    if (busy) return;
    busy = true;
    render();
    try {
      await writeGroup(d, await unlocked());
      status = "";
    } catch (e) {
      status = `Couldn't reach the group: ${errText(e)}`;
      statusErr = true;
    } finally {
      busy = false;
      if (!destroyed) render();
    }
  }

  /** "Kiosk mode on each lamp": the group write's answers (D-742). */
  function groupCard(d: KioskDraft): HTMLElement[] {
    if (!group) return [];
    const cap = document.createElement("div");
    cap.className = "pw-section-cap";
    cap.textContent = d.enabled ? "Kiosk mode on each lamp" : "Kiosk mode off on each lamp";
    const self = c.meshState?.node ?? 0;
    const label = (n: number): string => (n === self ? `${c.welcome?.deviceName ?? "This lamp"} (the QR's lamp)` : nodeLabel(n));
    const out: HTMLElement[] = [cap, note(group.line(), !group.allOk), memberList(group.rows(), label)];
    out[2]!.classList.add("ks-group-result");
    if (!group.allOk) {
      out.push(
        note(
          "Visitors' choices only play on lamps with kiosk mode on. Check those lamps are powered and in range, then try again.",
          true,
        ),
        Button({ label: "Try those lamps again", block: true, disabled: busy, onClick: () => void retryGroup(d) }),
      );
    }
    return out;
  }

  async function save(d: KioskDraft): Promise<void> {
    if (busy) return;
    busy = true;
    statusErr = false;
    render();
    try {
      const secret = await unlocked();
      if (d.enabled) await storeFromLibrary(d.effects.filter((x) => !onLamp(x)));
      status = "Saving the kiosk settings…";
      render();
      const fields = kioskSetupFields(d, { ownerSecret: secret, hasPass: (v2?.guestPassGen ?? 0) > 0, inMesh });
      adopt(await c.setKioskConfig(fields as Omit<SetKioskConfigMessage, "type">));
      // The reply to an owner's write carries the pass; read it back if it didn't.
      if (d.enabled && !v2?.guestPass) adopt(await c.getKioskStatus());
      // D-742: the rest of the group gets kiosk mode too (the QR still points at this lamp).
      await writeGroup(d, secret);
      d.rotate = false;
      d.capture = false;
      status = "";
      busy = false;
      // On: the QR screen that follows says it worked, with each lamp's answer.
      if (d.enabled) go("qr");
      else if (group && !group.allOk) go("review");
      else {
        toast(group ? "Kiosk mode off on every lamp" : "Kiosk mode off");
        opts.onDone();
      }
    } catch (e) {
      status = `Couldn't save: ${errText(e)}`;
      statusErr = true;
    } finally {
      busy = false;
      if (!destroyed) render();
    }
  }

  async function rotate(): Promise<void> {
    const ok = await confirmDialog({
      title: "Make a new code?",
      message: "Every QR code you've printed or shared stops working. Print the new sign after.",
      confirmLabel: "Make a new code",
      cancelLabel: "Keep the old one",
      danger: true,
    });
    if (!ok || busy) return;
    busy = true;
    render();
    try {
      const secret = await unlocked();
      adopt(await c.setKioskConfig({ ownerSecret: secret, rotateGuestPass: true } as Omit<SetKioskConfigMessage, "type">));
      if (!v2?.guestPass) adopt(await c.getKioskStatus());
      status = "New code made: old QR codes no longer work. Print the new sign.";
      statusErr = false;
    } catch (e) {
      status = `Couldn't make a new code: ${errText(e)}`;
      statusErr = true;
    } finally {
      busy = false;
      if (!destroyed) render();
    }
  }

  // -- render ---------------------------------------------------------------------------

  function render(): void {
    if (destroyed) return;
    if (!draft) {
      el.replaceChildren(note(status || "Reading the lamp's kiosk settings…", statusErr));
      return;
    }
    const d = draft;
    const parts =
      step === "power"
        ? powerStep(d)
        : step === "idle"
          ? idleStep(d)
          : step === "effects"
            ? effectsStep(d)
            : step === "visitors"
              ? visitorsStep(d)
              : step === "review"
                ? reviewStep(d)
                : qrStep(d);
    el.replaceChildren(...parts);
  }

  async function load(): Promise<void> {
    try {
      const [st, eff, loops, lib] = await Promise.all([
        c.getKioskStatus(),
        c.listStoredEffects().catch(() => null),
        deviceHasLoops(c.welcome) && c.getLoops ? c.getLoops(0).catch(() => null) : Promise.resolve(null),
        (opts.library ?? loopLibrary)().catch(() => [] as LibraryEffect[]),
      ]);
      adopt(st);
      // The pass is only in an owner-unlocked reply: unlock now if this phone can.
      if (v1?.enabled && !v1.ownerUnlocked && mac && kioskSecretFor(mac)) {
        await c
          .kioskUnlock(kioskSecretFor(mac)!)
          .then(adopt)
          .catch(() => undefined);
      }
      stored = eff ? normalizeStoredEffects(eff) : { effects: [], capacity: STORE_CAPACITY };
      hasLoop = (loops?.loops.length ?? 0) > 0;
      for (const e of lib) library.set(e.id, e);
      // The mask indexes the reply's own order, not the name-sorted `stored` view.
      draft = draftFrom(v1, v2 ?? kioskV2From({}), { replyOrder: eff?.effects ?? [], hasLoop, inMesh, label: c.welcome?.deviceName ?? "" });
      // An owner reopening a running kiosk with a code goes straight to the QR.
      if (v1?.enabled && v2?.guestPass) step = "qr";
    } catch (e) {
      status = `Couldn't read the kiosk settings: ${errText(e)}`;
      statusErr = true;
    }
    render();
  }

  render();
  void load();
  return {
    el,
    destroy: () => {
      destroyed = true;
    },
  };
}

/** The setup in its own sheet (Device settings → Kiosk). */
export function openKioskSetupSheet(opts: Omit<KioskSetupOpts, "onDone"> & { onDone?: () => void }): void {
  let flow: { el: HTMLElement; destroy: () => void } | null = null;
  const sheet = Sheet("Kiosk setup", {
    onClose: () => {
      flow?.destroy();
      opts.onDone?.();
    },
  });
  flow = KioskSetup({ ...opts, onDone: () => sheet.close() });
  sheet.body.classList.add("lp-sheet-stack");
  sheet.body.append(flow.el);
}
