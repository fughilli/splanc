/**
 * The Schedule flow (route /device/schedule; firmware feature "schedule",
 * docs/design/schedule.md): the lamp's wall-clock rules ("07:00 Mon–Fri · Turn
 * on"), each with an on/off switch, and a stepped editor, one decision per
 * screen:
 *
 *   when      — a time of day, sunrise or sunset.
 *   time      — the time, or the offset from the sun event.
 *   days      — every day / weekdays / weekends / picked days.
 *   action    — turn on, turn off, brightness, an effect, a trigger, or play a
 *               loop (firmware feature "loop", docs/design/loop-mode.md).
 *   detail    — that action's settings (fade, level + ramp, stored effect +
 *               crossfade, trigger name).
 *   loop      — a loop only: which loop, or "New loop…" (the loop builder, in its
 *               own sheet, then back here).
 *   until     — a loop only: an end time, sunrise, or "keep playing".
 *   power     — a loop only: turn the lamp on at the start and off at the end.
 *   location  — only for the first sun rule on a lamp with no location: the
 *               phone's position, rounded to 0.1°, after an explicit prompt.
 *   review    — the rule in one line, an optional name, Save (and Delete when
 *               editing).
 *
 * The rules live on the lamp; this screen reads them on mount and after each
 * change. The logic is in net/schedule.ts and scheduleModel.ts.
 *
 * A loop "from X to Y" is two rules sharing a `block` (X starts it, Y stops it); the list
 * shows them as one row and edits, switches and deletes them together. With whole-mesh
 * control on (net/groupWrite.ts) every write goes to each fixture of the mesh, and a sheet
 * lists each fixture's answer (the group schedule editor).
 */

import { Button, Field, Sheet, Slider, Switch, confirmDialog, toast } from "../kit";
import type { Router, Screen } from "../app/router";
import { editorLamp } from "../app/editorLamp";
import { appState } from "../app/state";
import { effectStore } from "../../store/effectStore";
import type { StoredEffectInfoFlat } from "../../net/proto";
import type { ClockState } from "../../net/wallClock";
import {
  DAY_NAMES,
  MAX_FADE_MS,
  WEEKDAYS_MASK,
  WEEKENDS_MASK,
  actionLabel,
  clampLabel,
  daysLabel,
  dayShort,
  deviceHasSchedule,
  hhmm,
  locationLabel,
  locationRequest,
  nextFreeId,
  readSchedule,
  ruleSummary,
  ruleToWire,
  saveRule,
  scheduleResultError,
  scheduleStatus,
  secondsLabel,
  skipLabel,
  whenLabel,
  blockSummary,
  loopBlockRules,
  nextFreeBlock,
  scheduleRows,
  untilLabel,
  untilOf,
  validateRule,
  type RuleActionKind,
  type ScheduleRule,
  type ScheduleState,
  type UntilSpec,
} from "../../net/schedule";
import { deviceHasLoops, durationWords, readLoop, summaryDetail, type Loop, type LoopSummary } from "../../net/loop";
import { GroupOutcome, readyForGroup, sendToGroup, targetWords, writeTarget, type GroupClient } from "../../net/groupWrite";
import { meshStore } from "../../store/meshStore";
import { noteMissed } from "./missedWrites";
import { ruleSum } from "../../net/catchUp";
import type { DeviceLogClient } from "../../net/deviceLog";
import { getMeshMember } from "../../net/meshMember";
import type { MissedRule } from "../../store/deviceEvents";
import { nodeLabel } from "./meshModel";
import { memberList, openLoopBuilderSheet, type LoopBuilderClient } from "./loopBuilder";
import { installLoopStyles } from "./loop.css";
import { MESH_SCENES_FEATURE } from "../../net/scenes";
import { sceneStore } from "../../store/sceneStore";
import type { ClientMessage } from "@ledmapper/protocol";
import {
  actionFor,
  daysPreset,
  defaultUntil,
  detailComplete,
  flowSteps,
  newRule,
  stepAfter,
  stepBefore,
  toggleDay,
  type FlowStep,
} from "./scheduleModel";
import { MapPicker, type MapPickerHandle } from "./mapPicker";
import { installPowerStyles } from "./power.css";
import { installScheduleStyles } from "./schedule.css";

type Step = "list" | FlowStep;

/** The phone's position (degrees), or a reason it isn't available. */
function phonePosition(): Promise<{ lat: number; lon: number }> {
  return new Promise((resolve, reject) => {
    const g = typeof navigator !== "undefined" ? navigator.geolocation : undefined;
    if (!g) {
      reject(new Error("this browser can't share its location"));
      return;
    }
    g.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }),
      (e) =>
        reject(
          new Error(
            e.code === 1
              ? "location access was denied; allow it in the browser or phone settings"
              : "couldn't find this phone's location",
          ),
        ),
      // Coarse is plenty (it is rounded to ~11 km), and quick.
      { enableHighAccuracy: false, timeout: 20_000, maximumAge: 30 * 60_000 },
    );
  });
}

export function ScheduleScreen(_router: Router): Screen {
  installPowerStyles();
  installScheduleStyles();
  installLoopStyles();
  const el = document.createElement("div");
  el.className = "screen screen--pw";

  let sched: ScheduleState | null = null;
  let clock: ClockState | null = null;
  let stored: StoredEffectInfoFlat[] | null = null;
  const libNames = new Map<string, string>();
  let loadError = "";
  let step: Step = "list";
  let draft: ScheduleRule = newRule(1);
  /** Editing an existing rule (vs adding one). */
  let editing = false;
  /** The review has been reached: a change from it takes the short way back. */
  let fromReview = false;
  /** The location picked in this flow (1e-4 degrees), sent with Save. */
  let pickedLoc: { latE4: number; lonE4: number } | null = null;
  /** The location step shows the map picker ("Choose on map", or after a denial). */
  let locMap = false;
  /** Why the phone's location wasn't used (shown above the map). */
  let locNote = "";
  /** The map picker, kept across re-renders while the step is open. */
  let picker: MapPickerHandle | null = null;
  /** The location step was opened from the list (Change location), not a rule. */
  let relocating = false;
  let busy = false;
  let unsubApp: (() => void) | null = null;
  let bound: ReturnType<typeof client> = null;
  /** The lamp this screen's rules and draft belong to (its wss URL). A drop and
   * reconnect to the SAME lamp keeps the flow; another lamp starts over. */
  let lampUrl: string | null = null;
  /** Save (or Delete) was pressed while the lamp was away, or the link dropped while
   * it was in flight: run it once the lamp is back (an upsert / delete by rule id, so
   * a repeat of one that did land is harmless). */
  let pending: "save" | "delete" | null = null;
  /** The flow is open (not the list): keep the lamp's session (appState.holdFlow). */
  let releaseHold: (() => void) | null = null;
  /** What the away note last said (re-render only when it changes). */
  let noteKey = "";
  /** The lamp's loops (feature "loop"); null until read. */
  let loops: LoopSummary[] | null = null;
  /** A loop block's end (the "Until" step). */
  let until: UntilSpec = { kind: "none" };
  /** The block being edited: its stop rule (null: it keeps playing). */
  let editStop: ScheduleRule | null = null;
  /** The "Until" step has been shown (before that, the end follows the start time). */
  let untilSet = false;
  /** Mesh member names (node -> the label this phone gave it). */
  const memberNames = new Map<number, string>();
  /** Scene names (this phone's scene store) and the ids the lamp keeps (null: unread). */
  const sceneNames = new Map<string, string>();
  let lampScenes: string[] | null = null;

  const client = () => {
    const c = appState.client;
    return c?.isConnected ? c : null;
  };

  /** The lamp is away mid-session (rebooting, a Wi-Fi blip, another client took it):
   * the flow stays, with a note, while the app reconnects. */
  const away = (): boolean => lampUrl !== null && client() === null;
  /** …and the app is reconnecting by itself (vs offline: the user disconnected, or
   * another client kept the lamp; Save then reconnects). */
  const autoReconnecting = (): boolean => appState.status.state === "connecting";

  /** A request failed because the link went, not because the lamp said no. */
  const linkLost = (): boolean => client() === null;

  const effectName = (id: string): string | undefined =>
    stored?.find((e) => e.effectId === id)?.name || libNames.get(id) || undefined;
  const loopName = (id: number): string | undefined => loops?.find((l) => l.id === id)?.name || undefined;
  const loopDetailFor = (id: number): string | undefined => {
    const l = loops?.find((x) => x.id === id);
    return l ? summaryDetail(l) : undefined;
  };
  const hasLoops = (): boolean => deviceHasLoops(client()?.welcome ?? null);
  const hasScenes = (): boolean => (client()?.welcome?.features ?? []).includes(MESH_SCENES_FEATURE);
  const sceneName = (id: string): string | undefined => sceneNames.get(id);
  const isLoop = (): boolean => draft.action?.kind === "loop";
  const memberName = (node: number): string =>
    node === (client()?.meshState?.node ?? -1) ? `${client()?.welcome?.deviceName || "This lamp"} (connected)` : memberNames.get(node) || nodeLabel(node);

  const lampHasLocation = (): boolean => Boolean(clock?.hasLocation || sched?.hasLocation || pickedLoc);

  // -- small builders ---------------------------------------------------------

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

  function steps(): FlowStep[] {
    // In this flow, a picked location counts: the location step stays in the list
    // (so its number doesn't jump) once it has been passed.
    return flowSteps(draft, Boolean(clock?.hasLocation || sched?.hasLocation), isLoop() ? until : undefined);
  }

  function stepLine(): HTMLElement {
    const order = steps();
    const s = document.createElement("div");
    s.className = "pw-steps";
    const what = isLoop() ? (editing ? "Editing a loop time" : "Play a loop") : editing ? "Editing a rule" : "New rule";
    s.textContent = `${what} · step ${order.indexOf(step as FlowStep) + 1} of ${order.length}`;
    if (!away()) return s;
    const wrap = document.createElement("div");
    wrap.className = "sc-stepline";
    wrap.append(s, reconnectNote());
    return wrap;
  }

  /** The non-blocking "lamp is away" line: the flow carries on underneath it. */
  function reconnectNote(): HTMLElement {
    const n = document.createElement("div");
    n.className = "sc-reconnect";
    n.setAttribute("role", "status");
    const dot = document.createElement("span");
    dot.className = "sc-reconnect-dot";
    dot.setAttribute("aria-hidden", "true");
    const t = document.createElement("span");
    const lead = autoReconnecting() || pending !== null ? "Reconnecting to the lamp…" : "Not connected to the lamp.";
    if (step === "list") {
      t.textContent = `${lead} These are the rules it had a moment ago.`;
      n.append(dot, t);
      return n;
    }
    t.textContent =
      pending === "save"
        ? `${lead} The rule will be saved as soon as it's back.`
        : pending === "delete"
          ? `${lead} The rule will be deleted as soon as it's back.`
          : autoReconnecting()
            ? `${lead} Your changes are kept.`
            : `${lead} Your changes are kept; Save reconnects.`;
    n.append(dot, t);
    return n;
  }

  function footer(primary: HTMLButtonElement | null, back: () => void, backLabel = "Back"): HTMLElement {
    const f = document.createElement("div");
    f.className = "pw-footer";
    f.append(Button({ label: backLabel, variant: "quiet", onClick: back }));
    if (primary) f.append(primary);
    return f;
  }

  function next(label = "Next", disabled = false): HTMLButtonElement {
    return Button({
      label,
      variant: "primary",
      disabled: busy || disabled,
      onClick: () => {
        const n = fromReview ? shortNext(step as FlowStep) : stepAfter(steps(), step as FlowStep);
        if (n) go(n);
      },
    });
  }

  /** From the review, a change takes only the steps it needs, then returns. */
  function shortNext(s: FlowStep): FlowStep {
    if (s === "when") return "time";
    if (s === "action") return isLoop() ? "loop" : "detail";
    if ((s === "time" || s === "detail" || s === "until") && steps().includes("location") && !pickedLoc) return "location";
    return "review";
  }

  function back(): void {
    if (fromReview && step !== "review") {
      go("review");
      return;
    }
    const b = stepBefore(steps(), step as FlowStep);
    go(b ?? "list");
  }

  function tile(opts: { name: string; hint: string; pressed: boolean; onClick: () => void; glyph?: string }): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "pw-tile";
    b.setAttribute("aria-pressed", String(opts.pressed));
    if (opts.glyph) {
      const g = document.createElement("div");
      g.className = "pw-thumb pw-thumb--style";
      g.textContent = opts.glyph;
      b.append(g);
    }
    const t = document.createElement("div");
    t.className = "pw-tile-text";
    const n = document.createElement("span");
    n.className = "pw-tile-name";
    n.textContent = opts.name;
    const h = document.createElement("span");
    h.className = "pw-tile-hint";
    h.textContent = opts.hint;
    t.append(n, h);
    b.append(t);
    b.addEventListener("click", opts.onClick);
    return b;
  }

  function list(...children: HTMLElement[]): HTMLElement {
    const d = document.createElement("div");
    d.className = "pw-list";
    d.append(...children);
    return d;
  }

  function empty(text: string): HTMLElement {
    const p = document.createElement("p");
    p.className = "pw-empty";
    p.textContent = text;
    return p;
  }

  // -- the rule list ----------------------------------------------------------

  function listStep(): HTMLElement[] {
    const c = client();
    const parts = headline(
      "Lamp schedule",
      "Rules the lamp runs on its own clock, even with this phone away: wake up at 07:00, fade down at sunset.",
    );
    if (away() && sched) {
      // Keep the last rules read on screen while the lamp comes back (no blip).
      parts.push(reconnectNote());
    } else if (!c || !deviceHasSchedule(c.welcome)) {
      parts.push(
        empty(
          c
            ? "This lamp's firmware doesn't support schedules yet. Update it from the device sheet."
            : "Connect a lamp to see its schedule.",
        ),
      );
      return parts;
    }
    if (!sched) {
      parts.push(empty(loadError || "Reading the lamp's schedule…"));
      return parts;
    }
    const target = writeTarget(c as Partial<GroupClient> | null);
    if (target.kind === "mesh") {
      const g = document.createElement("div");
      g.className = "lp-group";
      g.textContent = `Group schedule: changes go to ${targetWords(target)} (Control the whole mesh is on). These are the rules on the lamp you're connected to.`;
      parts.push(g);
    }
    if (hasLoops()) {
      const h = document.createElement("div");
      h.className = "sc-head-actions";
      h.append(
        Button({
          label: loops && loops.length > 0 ? `Loops (${loops.length})` : "Loops",
          icon: "play",
          variant: "quiet",
          onClick: () => (location.hash = "#/device/loops"),
        }),
      );
      parts.push(h);
    }
    const status = document.createElement("div");
    status.className = "sc-status";
    status.dataset["warn"] = String(!sched.clockValid && sched.count > 0);
    let text = scheduleStatus(sched, clock?.tz ?? "", Date.now(), effectName, loopName, sceneName);
    const skip = skipLabel(sched.lastSkip);
    if (skip && sched.lastSkippedId) {
      const r = sched.rules.find((x) => x.id === sched!.lastSkippedId);
      text += ` · Last ${skip}${r ? ` (${whenLabel(r)})` : ""}`;
    }
    status.textContent = text;
    parts.push(status);

    const rows = document.createElement("div");
    rows.className = "pw-list";
    const sorted = [...sched.rules].sort((a, b) => sortKey(a) - sortKey(b));
    for (const row of scheduleRows(sorted)) rows.append(row.kind === "rule" ? ruleRow(row.rule) : blockRow(row.start, row.stop));
    if (sorted.length === 0) rows.append(empty("No rules yet. Add one to start."));
    parts.push(rows);

    if (sched.rules.some((r) => r.when !== "time")) {
      const loc = document.createElement("div");
      loc.className = "pw-summary";
      const t = document.createElement("div");
      t.className = "pw-summary-title";
      t.textContent = "Location for sunrise and sunset";
      const v = document.createElement("div");
      v.className = "pw-summary-val";
      v.textContent =
        clock?.hasLocation
          ? `${locationLabel(clock.latE4, clock.lonE4)} (rounded, stored on the lamp)`
          : sched.hasLocation
            ? "Stored on the lamp"
            : "Not set: sun rules won't run until the lamp knows roughly where it is.";
      loc.append(
        t,
        v,
        Button({
          label: sched.hasLocation ? "Change location" : "Set location",
          variant: "quiet",
          disabled: busy,
          onClick: () => updateLocation(),
        }),
      );
      parts.push(loc);
    }

    const full = sched.capacity > 0 && sched.count >= sched.capacity;
    const f = document.createElement("div");
    f.className = "pw-footer";
    f.append(
      Button({
        label: full ? `Schedule full (${sched.capacity} rules)` : "Add a rule",
        icon: "plus",
        variant: "primary",
        disabled: busy || full,
        onClick: () => begin(null),
      }),
    );
    parts.push(f);
    return parts;
  }

  /** Rules sort by their time of day; sun rules by a rough 06:00 / 18:00. */
  function sortKey(r: ScheduleRule): number {
    if (r.when === "time") return r.minuteOfDay;
    return (r.when === "sunrise" ? 360 : 1080) + r.offsetMin;
  }

  function ruleRow(r: ScheduleRule): HTMLElement {
    const row = document.createElement("div");
    row.className = "sc-rule";
    row.dataset["enabled"] = String(r.enabled);
    const open = document.createElement("button");
    open.type = "button";
    open.className = "sc-rule-open";
    open.setAttribute("aria-label", `Edit: ${ruleSummary(r, effectName, loopName, sceneName)}`);
    const n = document.createElement("span");
    n.className = "pw-tile-name";
    n.textContent = r.label ? `${r.label} · ${whenLabel(r)}` : whenLabel(r);
    const h = document.createElement("span");
    h.className = "pw-tile-hint";
    h.textContent = `${daysLabel(r.daysMask)} · ${actionLabel(r.action, effectName, loopName, sceneName)}`;
    open.append(n, h);
    open.addEventListener("click", () => begin(r));
    const sw = Switch({
      on: r.enabled,
      label: `Rule ${whenLabel(r)} ${r.enabled ? "on" : "off"}`,
      onChange: (on) => void setEnabled(r, on, sw),
    });
    sw.el.disabled = busy;
    row.append(open, sw.el);
    return row;
  }

  /** A loop block (start + stop) as one row: "19:00–23:30 · Every day · Loop "Evening" (…)". */
  function blockRow(start: ScheduleRule, stop: ScheduleRule | null): HTMLElement {
    const row = document.createElement("div");
    row.className = "sc-rule sc-block";
    row.dataset["enabled"] = String(start.enabled);
    const a = start.action?.kind === "loop" ? start.action : null;
    const sum = blockSummary(start, stop, loopName, a ? loopDetailFor(a.loopId) : undefined);
    const open = document.createElement("button");
    open.type = "button";
    open.className = "sc-rule-open";
    open.setAttribute("aria-label", `Edit: ${sum.title} · ${sum.hint}`);
    const n = document.createElement("span");
    n.className = "pw-tile-name";
    n.textContent = sum.title;
    const h = document.createElement("span");
    h.className = "pw-tile-hint";
    h.textContent = sum.hint;
    open.append(n, h);
    open.addEventListener("click", () => beginBlock(start, stop));
    const sw = Switch({
      on: start.enabled,
      label: `Loop time ${sum.title} ${start.enabled ? "on" : "off"}`,
      onChange: (on) => void setBlockEnabled(start, stop, on, sw),
    });
    sw.el.disabled = busy;
    row.append(open, sw.el);
    return row;
  }

  // -- steps ------------------------------------------------------------------

  function whenStep(): HTMLElement[] {
    const parts = [stepLine(), ...headline("When should it run?")];
    const pick = (when: ScheduleRule["when"]) => () => {
      if (draft.when !== when) {
        draft.when = when;
        if (when !== "time") draft.offsetMin = 0;
      }
      render();
    };
    parts.push(
      list(
        tile({ name: "At a time of day", hint: "07:00, 22:30…", pressed: draft.when === "time", glyph: "◷", onClick: pick("time") }),
        tile({
          name: "At sunrise",
          hint: "Follows the seasons, with an offset if you like.",
          pressed: draft.when === "sunrise",
          glyph: "◓",
          onClick: pick("sunrise"),
        }),
        tile({
          name: "At sunset",
          hint: "Lights up as it gets dark, all year.",
          pressed: draft.when === "sunset",
          glyph: "◒",
          onClick: pick("sunset"),
        }),
      ),
    );
    parts.push(footer(next(), back));
    return parts;
  }

  function timeStep(): HTMLElement[] {
    if (draft.when === "time") {
      const parts = [stepLine(), ...headline("What time?", "The lamp's local time, in its own time zone.")];
      const input = document.createElement("input");
      input.type = "time";
      input.className = "sc-time-input";
      input.value = hhmm(draft.minuteOfDay);
      input.setAttribute("aria-label", "Time of day");
      input.addEventListener("input", () => {
        const m = /^(\d{1,2}):(\d{2})/.exec(input.value);
        if (m) draft.minuteOfDay = Math.min(1439, Number(m[1]) * 60 + Number(m[2]));
      });
      parts.push(input, footer(next(), back));
      return parts;
    }
    const ev = draft.when === "sunrise" ? "sunrise" : "sunset";
    const parts = [
      stepLine(),
      ...headline(`Exactly at ${ev}, or before or after?`, "Drag left for before, right for after."),
    ];
    const card = document.createElement("div");
    card.className = "pw-summary";
    const slider = Slider({
      label: "Offset",
      min: -180,
      max: 180,
      step: 5,
      value: Math.max(-180, Math.min(180, draft.offsetMin)),
      format: (v) => whenLabel({ when: draft.when, minuteOfDay: 0, offsetMin: v }),
      onInput: (v) => (draft.offsetMin = v),
    });
    card.append(slider.el);
    parts.push(card, footer(next(), back));
    return parts;
  }

  function daysStep(): HTMLElement[] {
    const parts = [stepLine(), ...headline("Which days?", "Days on the lamp's own calendar.")];
    const preset = daysPreset(draft.daysMask);
    const set = (mask: number) => () => {
      draft.daysMask = mask;
      render();
    };
    parts.push(
      list(
        tile({ name: "Every day", hint: "All week.", pressed: preset === "every", onClick: set(0) }),
        tile({ name: "Weekdays", hint: "Monday to Friday.", pressed: preset === "weekdays", onClick: set(WEEKDAYS_MASK) }),
        tile({ name: "Weekends", hint: "Saturday and Sunday.", pressed: preset === "weekends", onClick: set(WEEKENDS_MASK) }),
        tile({
          name: "Pick days",
          hint: preset === "custom" ? daysLabel(draft.daysMask) : "Choose the days below.",
          pressed: preset === "custom",
          onClick: () => {
            // Start from a pickable set (Monday) unless already custom.
            if (daysPreset(draft.daysMask) !== "custom") draft.daysMask = 0b0000010;
            render();
          },
        }),
      ),
    );
    if (preset === "custom") {
      const grid = document.createElement("div");
      grid.className = "sc-days";
      for (const d of [1, 2, 3, 4, 5, 6, 0]) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "sc-day";
        b.textContent = dayShort(d).slice(0, 2);
        b.setAttribute("aria-label", DAY_NAMES[d] ?? "");
        const on = ((draft.daysMask & 0x7f) === 0 ? 0x7f : draft.daysMask) & (1 << d);
        b.setAttribute("aria-pressed", String(Boolean(on)));
        b.addEventListener("click", () => {
          draft.daysMask = toggleDay(draft.daysMask, d);
          // Picking every day by hand is just "every day".
          render();
        });
        grid.append(b);
      }
      parts.push(grid);
    }
    parts.push(footer(next(), back));
    return parts;
  }

  function actionStep(): HTMLElement[] {
    const parts = [stepLine(), ...headline("What should the lamp do?")];
    const a = draft.action;
    const pick = (k: RuleActionKind | "power_on" | "power_off") => () => {
      draft.action = actionFor(k, draft.action);
      render();
    };
    parts.push(
      list(
        tile({
          name: "Turn on",
          hint: "With its on transition, or a fade you pick.",
          glyph: "⏻",
          pressed: a?.kind === "power" && a.on,
          onClick: pick("power_on"),
        }),
        tile({
          name: "Turn off",
          hint: "With its off transition, or a fade you pick.",
          glyph: "○",
          pressed: a?.kind === "power" && !a.on,
          onClick: pick("power_off"),
        }),
        tile({
          name: "Change brightness",
          hint: "A slow ramp up or down: a sunrise wake-up, an evening dim.",
          glyph: "◐",
          pressed: a?.kind === "brightness",
          onClick: pick("brightness"),
        }),
        tile({
          name: "Switch effect",
          hint: "Crossfade to an effect stored on the lamp.",
          glyph: "✦",
          pressed: a?.kind === "effect",
          onClick: pick("effect"),
        }),
        tile({
          name: "Fire a trigger",
          hint: "Pokes the running effect (an effect that listens for a named trigger).",
          glyph: "⚡",
          pressed: a?.kind === "trigger",
          onClick: pick("trigger"),
        }),
        ...(hasScenes()
          ? [
              tile({
                name: "Cue a scene",
                hint: "Every lamp of the mesh crossfades to its own part of a saved scene.",
                glyph: "◈",
                pressed: a?.kind === "scene",
                onClick: pick("scene"),
              }),
            ]
          : []),
        ...(hasLoops()
          ? [
              tile({
                name: "Play a loop",
                hint: "Effects that take turns, a few minutes each, from this time until an end you pick.",
                glyph: "↻",
                pressed: a?.kind === "loop",
                onClick: pick("loop"),
              }),
            ]
          : []),
      ),
    );
    parts.push(footer(next("Next", !a), back));
    return parts;
  }

  function fadeSlider(label: string, ms: number, onInput: (ms: number) => void, zeroText: string): HTMLElement {
    // 0..10 min in 1 s steps up to a minute, coarser after (the slider runs in seconds).
    return Slider({
      label,
      min: 0,
      max: MAX_FADE_MS / 1000,
      step: 1,
      value: Math.round(ms / 1000),
      format: (v) => (v === 0 ? zeroText : secondsLabel(v * 1000)),
      onInput: (v) => onInput(Math.round(v) * 1000),
    }).el;
  }

  function detailStep(): HTMLElement[] {
    const a = draft.action;
    const parts: HTMLElement[] = [stepLine()];
    const card = document.createElement("div");
    card.className = "pw-summary";
    let nextBtn = next("Next", !detailComplete(a));
    if (a?.kind === "power") {
      parts.push(...headline(a.on ? "How should it turn on?" : "How should it turn off?"));
      card.append(
        fadeSlider("Fade", a.durationMs, (v) => (a.durationMs = v), "The lamp's own transition"),
      );
      parts.push(card);
    } else if (a?.kind === "brightness") {
      parts.push(...headline("Which brightness, and how slowly?"));
      card.append(
        Slider({
          label: "Brightness",
          min: 0,
          max: 100,
          step: 1,
          value: Math.round(a.level * 100),
          format: (v) => `${v}%`,
          onInput: (v) => (a.level = v / 100),
        }).el,
        fadeSlider("Ramp", a.rampMs, (v) => (a.rampMs = v), "At once"),
      );
      parts.push(card);
    } else if (a?.kind === "effect") {
      parts.push(
        ...headline("Which effect?", "Effects stored on this lamp, so the rule runs even with this phone away."),
      );
      const l = document.createElement("div");
      l.className = "pw-list";
      if (stored === null) l.append(empty("Reading the lamp's stored effects…"));
      else if (stored.length === 0) {
        l.append(
          empty("No effects are stored on this lamp yet. Store one from the effect editor (Save to lamp), then come back."),
        );
      } else {
        for (const e of stored) {
          l.append(
            tile({
              name: e.name || libNames.get(e.effectId) || e.effectId,
              hint: a.effectId === e.effectId ? "Selected" : "Stored on the lamp",
              pressed: a.effectId === e.effectId,
              onClick: () => {
                a.effectId = e.effectId;
                render();
              },
            }),
          );
        }
      }
      card.append(fadeSlider("Crossfade", a.crossfadeMs, (v) => (a.crossfadeMs = v), "Cut (no fade)"));
      parts.push(l, card);
    } else if (a?.kind === "scene") {
      parts.push(
        ...headline("Which scene?", "Scenes saved to the lamps, so the rule runs even with this phone away."),
      );
      const l = document.createElement("div");
      l.className = "pw-list";
      const ids = [...new Set([...(lampScenes ?? []), ...(a.sceneId ? [a.sceneId] : [])])];
      if (lampScenes === null) l.append(empty("Reading the lamp's scenes…"));
      else if (ids.length === 0) {
        l.append(empty("No scenes are saved to this lamp yet. Make one in the library (Effects ▸ Scenes) and save it, then come back."));
      } else {
        for (const id of ids) {
          l.append(
            tile({
              name: sceneNames.get(id) || id,
              hint: a.sceneId === id ? "Selected" : lampScenes.includes(id) ? "Saved on the lamp" : "Not on the lamp any more",
              pressed: a.sceneId === id,
              onClick: () => {
                a.sceneId = id;
                render();
              },
            }),
          );
        }
      }
      parts.push(l);
    } else if (a?.kind === "trigger") {
      parts.push(
        ...headline(
          "Which trigger?",
          "The name an effect listens for (uniform trigger <name>;). It fires once; a missed one isn't replayed.",
        ),
      );
      const f = Field({
        label: "Trigger name",
        value: a.name,
        placeholder: "alarm",
        onInput: (v) => {
          a.name = v.trim();
          nextBtn.disabled = busy || !detailComplete(a);
        },
      });
      card.append(f.el);
      parts.push(card);
    }
    parts.push(footer(nextBtn, back));
    return parts;
  }

  function locationStep(): HTMLElement[] {
    if (locMap) return locationMapStep();
    const ev = draft.when === "sunrise" ? "sunrise" : "sunset";
    const parts: HTMLElement[] = relocating
      ? headline("Where is the lamp?", "Sunrise and sunset rules use the lamp's rough location.")
      : [stepLine(), ...headline(`The lamp needs to know when ${ev} is`, "Sunrise and sunset depend on where the lamp is.")];
    const box = document.createElement("div");
    box.className = "sc-loc";
    const ul = document.createElement("ul");
    for (const t of [
      "Use this phone's location (asked once, now), or choose the spot on a map.",
      "Either way it is rounded to 0.1° (about 10 km), and only the lamp stores it.",
      "The map shows OpenStreetMap pictures; the spot you pick isn't sent to them.",
      "You can change it later from the Schedule screen.",
    ]) {
      const li = document.createElement("li");
      li.textContent = t;
      ul.append(li);
    }
    box.append(ul);
    if (locNote) {
      const p = document.createElement("div");
      p.className = "pw-summary-val";
      p.textContent = locNote;
      box.append(p);
    }
    if (pickedLoc) {
      const p = document.createElement("div");
      p.className = "pw-summary-val";
      p.textContent = `Got it: ${locationLabel(pickedLoc.latE4, pickedLoc.lonE4)}`;
      box.append(p);
    }
    parts.push(box);
    const f = document.createElement("div");
    f.className = "pw-footer";
    f.append(
      Button({ label: "Back", variant: "quiet", onClick: () => (relocating ? go("list") : back()) }),
      Button({ label: "Choose on map", variant: "quiet", disabled: busy, onClick: () => openMap() }),
    );
    f.append(
      pickedLoc
        ? Button({
            label: relocating ? (busy ? "Saving…" : "Save location") : "Next",
            variant: "primary",
            disabled: busy,
            onClick: () => void locationChosen(),
          })
        : Button({
            label: busy ? "Asking for the location…" : "Use this phone's location",
            variant: "primary",
            disabled: busy,
            onClick: () => void usePhoneLocation(),
          }),
    );
    parts.push(f);
    return parts;
  }

  function locationMapStep(): HTMLElement[] {
    const parts: HTMLElement[] = [
      ...(relocating ? [] : [stepLine()]),
      ...headline("Choose the lamp's area", "Move the map so the pin is roughly where the lamp is."),
    ];
    if (locNote) {
      const p = document.createElement("div");
      p.className = "sc-status";
      p.textContent = locNote;
      parts.push(p);
    }
    if (!picker) {
      const from = pickedLoc ?? (clock?.hasLocation ? { latE4: clock.latE4, lonE4: clock.lonE4 } : null);
      picker = MapPicker({ initial: from ? { lat: from.latE4 / 1e4, lon: from.lonE4 / 1e4 } : null });
    }
    parts.push(picker.el);
    const f = document.createElement("div");
    f.className = "pw-footer";
    f.append(
      Button({
        label: "Back",
        variant: "quiet",
        onClick: () => {
          locMap = false;
          render();
        },
      }),
      Button({
        label: relocating ? (busy ? "Saving…" : "Save this spot") : "Use this spot",
        variant: "primary",
        disabled: busy,
        onClick: () => {
          pickedLoc = picker!.value();
          void locationChosen();
        },
      }),
    );
    parts.push(f);
    return parts;
  }

  // -- the loop steps (feature "loop") ------------------------------------------

  function loopStep(): HTMLElement[] {
    const a = draft.action?.kind === "loop" ? draft.action : null;
    const parts = [stepLine(), ...headline("Which loop?", "A loop is a playlist of effects stored on the lamp; it plays them in turn by itself.")];
    const l = document.createElement("div");
    l.className = "pw-list";
    if (loops === null) l.append(empty("Reading the lamp's loops…"));
    for (const x of loops ?? []) {
      l.append(
        tile({
          name: x.name || `Loop ${x.id}`,
          hint: summaryDetail(x),
          pressed: a?.loopId === x.id,
          glyph: "↻",
          onClick: () => {
            if (a) a.loopId = x.id;
            render();
          },
        }),
      );
    }
    const full = (loops?.length ?? 0) >= 4;
    l.append(
      tile({
        name: "New loop…",
        hint: full ? "The lamp holds 4 loops; delete one from Loops first." : "Pick effects, how long each plays and the fades.",
        pressed: false,
        glyph: "+",
        onClick: () => {
          if (!full) newLoopSheet();
        },
      }),
    );
    parts.push(l, footer(next("Next", !a || a.loopId === 0), back));
    return parts;
  }

  /** "New loop…": the loop builder in its own sheet; back here with the new loop picked. */
  function newLoopSheet(): void {
    const c = client();
    if (!c) return;
    openLoopBuilderSheet({
      client: c as unknown as LoopBuilderClient,
      lamp: editorLamp() as unknown as () => Promise<LoopBuilderClient>,
      loop: null,
      usedIds: (loops ?? []).map((x) => x.id),
      memberName,
      onDone: (saved: Loop | null) => {
        if (!saved) return;
        const a = draft.action;
        if (a?.kind === "loop") a.loopId = saved.id;
        void readLoops().then(render);
      },
    });
  }

  function untilStep(): HTMLElement[] {
    if (!untilSet) {
      untilSet = true;
      if (!editing) until = defaultUntil(draft);
    }
    const parts = [stepLine(), ...headline("Until when?", "The loop stops then; with lamp power on, the lamp turns off too.")];
    const set = (u: UntilSpec) => () => {
      until = u;
      render();
    };
    const timeTile = tile({
      name: "Until a time",
      hint: until.kind === "time" ? `Until ${hhmm(until.minuteOfDay)} (the next day if that's earlier than the start)` : "23:30, 02:00…",
      pressed: until.kind === "time",
      glyph: "◷",
      onClick: set(until.kind === "time" ? until : defaultUntil(draft)),
    });
    parts.push(
      list(
        timeTile,
        tile({ name: "Until sunrise", hint: "All night, whatever the season.", pressed: until.kind === "sunrise", glyph: "◓", onClick: set({ kind: "sunrise", offsetMin: 0 }) }),
        tile({ name: "Keep playing", hint: "No end: it plays until another rule changes the effect.", pressed: until.kind === "none", glyph: "∞", onClick: set({ kind: "none" }) }),
      ),
    );
    if (until.kind === "time") {
      const input = document.createElement("input");
      input.type = "time";
      input.className = "sc-time-input";
      input.value = hhmm(until.minuteOfDay);
      input.setAttribute("aria-label", "End time");
      input.addEventListener("input", () => {
        const m = /^(\d{1,2}):(\d{2})/.exec(input.value);
        if (m) until = { kind: "time", minuteOfDay: Math.min(1439, Number(m[1]) * 60 + Number(m[2])) };
      });
      parts.push(input);
    }
    parts.push(footer(next(), back));
    return parts;
  }

  function powerStep(): HTMLElement[] {
    const a = draft.action?.kind === "loop" ? draft.action : null;
    const parts = [stepLine(), ...headline("Lamp power")];
    const set = (on: boolean) => () => {
      if (a) a.power = on;
      render();
    };
    parts.push(
      list(
        tile({
          name: until.kind === "none" ? "Turn the lamp on at the start" : "Turn the lamp on at the start and off at the end",
          hint: "With its own on and off transitions. No separate power rules needed.",
          pressed: a?.power ?? true,
          glyph: "⏻",
          onClick: set(true),
        }),
        tile({
          name: "Leave the power alone",
          hint: until.kind === "none" ? "The loop plays if the lamp is on." : "At the end the lamp stays on the last effect.",
          pressed: !(a?.power ?? true),
          glyph: "○",
          onClick: set(false),
        }),
      ),
      footer(next(), back),
    );
    return parts;
  }

  function reviewRow(title: string, value: string, change: FlowStep): HTMLElement {
    const row = document.createElement("div");
    row.className = "pw-summary sc-review-row";
    const t = document.createElement("div");
    t.className = "pw-tile-text";
    const n = document.createElement("span");
    n.className = "pw-tile-name";
    n.textContent = title;
    const h = document.createElement("span");
    h.className = "pw-tile-hint";
    h.textContent = value;
    t.append(n, h);
    row.append(t, Button({ label: `Change ${title.toLowerCase()}`, variant: "quiet", disabled: busy, onClick: () => go(change) }));
    return row;
  }

  function loopReview(): HTMLElement[] {
    const a = draft.action?.kind === "loop" ? draft.action : null;
    const parts = [stepLine(), ...headline(editing ? "Edit the loop time" : "Check and save")];
    const [start, stop] = previewBlock();
    const sum = document.createElement("div");
    sum.className = "sc-status";
    const b = blockSummary(start!, stop ?? null, loopName, a ? loopDetailFor(a.loopId) : undefined);
    sum.textContent = `${b.title} · ${b.hint}`;
    parts.push(
      sum,
      reviewRow("Start", whenLabel(draft), editing ? "when" : "time"),
      reviewRow("Until", untilLabel(until), "until"),
      reviewRow("Days", daysLabel(draft.daysMask), "days"),
      reviewRow("Loop", a ? loopName(a.loopId) ?? `Loop ${a.loopId}` : "", "loop"),
      reviewRow("Power", a?.power ? (until.kind === "none" ? "Turns the lamp on" : "Turns the lamp on, then off") : "Left alone", "power"),
    );
    const target = writeTarget(client() as Partial<GroupClient> | null);
    if (target.kind === "mesh") parts.push(empty(`Saved on ${targetWords(target)}: every fixture starts the loop in step.`));
    const free = (sched?.capacity ?? 24) - (sched?.count ?? 0) + (editing ? 1 + (editStop ? 1 : 0) : 0);
    const needs = until.kind === "none" ? 1 : 2;
    if (free < needs) parts.push(empty(`The schedule needs ${needs} free places for this and has ${Math.max(0, free)}. Delete a rule first.`));
    const name = Field({
      label: "Name (optional)",
      value: draft.label,
      placeholder: "e.g. Evening",
      onInput: (v) => (draft.label = clampLabel(v)),
    });
    name.input.maxLength = 24;
    parts.push(name.el);
    if ((draft.when !== "time" || until.kind === "sunrise") && !lampHasLocation()) {
      parts.push(empty("This lamp has no location yet, so sunrise and sunset times won't run until one is set."));
    }
    const save = Button({
      label: busy || pending === "save" ? "Saving…" : "Save",
      variant: "primary",
      disabled: busy || pending !== null || !detailComplete(draft.action) || free < needs,
      onClick: () => void saveDraft(),
    });
    parts.push(footer(save, () => go("list"), "Cancel"));
    if (editing) {
      const d = document.createElement("div");
      d.className = "sc-danger";
      d.append(
        Button({ label: "Delete this loop time", icon: "trash", variant: "danger", disabled: busy || pending !== null, onClick: () => void del() }),
      );
      parts.push(d);
    }
    return parts;
  }

  /** The rules this loop block would write (start, and its stop unless it keeps playing). */
  function previewBlock(): ScheduleRule[] {
    const rules = sched?.rules ?? [];
    const block = draft.block || nextFreeBlock(rules);
    const taken = rules.filter((r) => r.id !== draft.id && r.id !== editStop?.id);
    const stopId = editStop?.id ?? nextFreeId([...taken, { id: draft.id }]);
    return loopBlockRules(draft, until, { block, stopId });
  }

  function reviewStep(): HTMLElement[] {
    if (isLoop()) return loopReview();
    const parts = [stepLine(), ...headline(editing ? "Edit the rule" : "Check and save")];
    const sum = document.createElement("div");
    sum.className = "sc-status";
    sum.textContent = ruleSummary(draft, effectName, loopName, sceneName);
    parts.push(
      sum,
      reviewRow("Time", whenLabel(draft), editing ? "when" : "time"),
      reviewRow("Days", daysLabel(draft.daysMask), "days"),
      reviewRow("Action", actionLabel(draft.action, effectName, loopName, sceneName), editing ? "action" : "detail"),
    );
    const name = Field({
      label: "Name (optional)",
      value: draft.label,
      placeholder: draft.when === "time" ? "e.g. Wake up" : "e.g. Evening",
      onInput: (v) => (draft.label = clampLabel(v)),
    });
    name.input.maxLength = 24;
    parts.push(name.el);
    if (draft.when !== "time" && !lampHasLocation()) {
      parts.push(empty("This lamp has no location yet, so this rule won't run until one is set."));
    }
    const save = Button({
      label: busy || pending === "save" ? "Saving…" : "Save",
      variant: "primary",
      disabled: busy || pending !== null || !detailComplete(draft.action),
      onClick: () => void saveDraft(),
    });
    parts.push(footer(save, () => go("list"), "Cancel"));
    if (editing) {
      const d = document.createElement("div");
      d.className = "sc-danger";
      d.append(
        Button({
          label: "Delete this rule",
          icon: "trash",
          variant: "danger",
          disabled: busy || pending !== null,
          onClick: () => void del(),
        }),
      );
      parts.push(d);
    }
    return parts;
  }

  // -- actions ----------------------------------------------------------------

  function go(s: Step): void {
    setStep(s);
    if (s === "review") fromReview = true;
    render();
    el.scrollIntoView?.({ block: "start" });
  }

  /** Every step change goes through here: a flow step holds the lamp's session. */
  function setStep(s: Step): void {
    step = s;
    if (s === "list") {
      pending = null;
      releaseHold?.();
      releaseHold = null;
    } else if (!releaseHold) {
      releaseHold = appState.holdFlow("schedule rule");
    }
  }

  function begin(r: ScheduleRule | null): void {
    relocating = false;
    resetLocation();
    fromReview = false;
    editStop = null;
    until = { kind: "none" };
    untilSet = false;
    if (r) {
      editing = true;
      draft = { ...r, action: r.action ? { ...r.action } : null };
      go("review");
    } else {
      editing = false;
      draft = newRule(nextFreeId(sched?.rules ?? []));
      go("when");
    }
    void loadStored();
    void loadScenes();
  }

  /** The scenes the lamp keeps (the "Which scene?" step). */
  async function loadScenes(): Promise<void> {
    const c = client();
    if (!c || !hasScenes()) return;
    try {
      lampScenes = (await c.getScenes()).ids;
    } catch {
      lampScenes = lampScenes ?? [];
    }
    if (step === "detail") render();
  }

  /** Edit a loop block: its start rule is the draft, its stop says where it ends. */
  function beginBlock(start: ScheduleRule, stop: ScheduleRule | null): void {
    begin(start);
    editStop = stop;
    until = untilOf(stop);
    untilSet = true;
  }

  /** The loops on the lamp (names for rules, the "Which loop?" step). */
  async function readLoops(): Promise<void> {
    const c = client();
    if (!c || !deviceHasLoops(c.welcome)) return;
    try {
      loops = (await c.getLoops(0)).loops;
    } catch {
      loops = loops ?? [];
    }
  }

  /** The rules' fingerprints on the connected lamp as last read (a lamp that is off still has
   * the version from before the next change); null: not known. */
  let sums: ReadonlyMap<number, number> | null = null;

  function readSums(c: NonNullable<ReturnType<typeof client>>): void {
    sums = null;
    if (!(c as Partial<GroupClient>).meshAll) return;
    void getMeshMember(c as unknown as DeviceLogClient, 0)
      .then((m) => {
        if (client() === c) sums = m.rules;
      })
      .catch(() => undefined);
  }

  const touched = (ids: number[]): MissedRule[] => ids.map((id) => ({ id, before: ruleSum(sums, id) }));

  async function refresh(): Promise<void> {
    const c = client();
    if (!c || !deviceHasSchedule(c.welcome)) {
      render();
      return;
    }
    try {
      const [s, k] = await Promise.all([readSchedule(c), c.getClock().catch(() => null), readLoops()]);
      sched = s;
      readSums(c);
      if (k) clock = k;
      loadError = "";
      // Effect rules show the stored effect's name.
      if (s.rules.some((r) => r.action?.kind === "effect")) void loadStored().then(render);
    } catch (e) {
      loadError = `Couldn't read the schedule: ${e instanceof Error ? e.message : String(e)}`;
    }
    render();
  }

  async function loadStored(): Promise<void> {
    const c = client();
    if (!c || stored !== null) return;
    try {
      stored = (await c.listStoredEffects()).effects ?? [];
    } catch {
      stored = [];
    }
    if (step === "detail") render();
  }

  function openMap(): void {
    locMap = true;
    render();
  }

  /** "Use this phone's location": the geolocation prompt; on a denial or failure,
   * the map picker opens instead (it never needs the permission). */
  async function usePhoneLocation(): Promise<void> {
    busy = true;
    render();
    let ok = false;
    try {
      const p = await phonePosition();
      const req = locationRequest(p.lat, p.lon);
      pickedLoc = { latE4: req.latE4 ?? 0, lonE4: req.lonE4 ?? 0 };
      locNote = "";
      ok = true;
    } catch (e) {
      locNote = `No location from this phone (${e instanceof Error ? e.message : String(e)}). Choose the spot on the map instead.`;
      locMap = true;
    } finally {
      busy = false;
      render();
    }
    if (ok && relocating) await locationChosen();
  }

  /** A location was picked (phone or map): back to the rule's review, or saved
   * straight away when changing the lamp's location from the list. */
  async function locationChosen(): Promise<void> {
    locMap = false;
    if (!relocating) {
      go("review");
      return;
    }
    busy = true;
    render();
    try {
      await sendLocation();
      toast("Location saved on the lamp");
      relocating = false;
      setStep("list");
      await refresh();
    } catch (e) {
      toast(`Couldn't save the location: ${e instanceof Error ? e.message : String(e)}`, { error: true });
    } finally {
      busy = false;
      render();
    }
  }

  async function sendLocation(): Promise<void> {
    if (!pickedLoc) return;
    const c = client();
    if (!c) throw new Error("the lamp is reconnecting; try again in a moment");
    clock = await c.setClockConfig(pickedLoc);
    pickedLoc = null;
  }

  /** "Change location" on the list: the same location step, saved on its own. */
  function updateLocation(): void {
    relocating = true;
    resetLocation();
    go("location");
  }

  function resetLocation(): void {
    pickedLoc = null;
    locMap = false;
    locNote = "";
    picker = null;
  }

  /** Save / Delete pressed while the app is NOT reconnecting by itself (the user
   * disconnected, or another client kept the lamp): pressing it is the user asking for
   * the lamp, so connect to it again. */
  function reconnectIfIdle(): void {
    if (lampUrl !== null && !autoReconnecting() && appState.client === null) {
      appState.connect(lampUrl, undefined, { coldRetryLimit: 6 });
    }
  }

  async function saveDraft(retry = false): Promise<void> {
    const c = client();
    if (!c) {
      if (lampUrl === null) {
        toast("Connect the lamp first", { error: true });
        return;
      }
      pending = "save"; // runs when the lamp is back (bind)
      reconnectIfIdle();
      render();
      return;
    }
    pending = null;
    busy = true;
    render();
    try {
      // The location first (D-565: sent only when a sun rule is created, after the
      // prompt), so the rule's first next-fire already has it.
      if ((draft.when !== "time" || (isLoop() && until.kind === "sunrise")) && pickedLoc) await sendLocation();
      draft.label = clampLabel(draft.label);
      const group = writeTarget(c as Partial<GroupClient>).kind === "mesh" ? new GroupOutcome() : null;
      if (group) await readyForGroup(c);
      const ids = [...(isLoop() ? previewBlock() : [draft]).map((r) => r.id), ...(editStop ? [editStop.id] : [])];
      const rules = touched([...new Set(ids)]);
      if (isLoop()) await saveBlock(c, group);
      else {
        // An edited loop time that became another action: its stop goes, and it leaves the block.
        delete draft.block;
        if (group) await groupRules(c, [draft], editStop ? [editStop.id] : [], group);
        else {
          await saveRule(c, draft);
          if (editStop) await c.deleteSchedule({ id: editStop.id });
        }
      }
      // A group write shows its per-fixture result sheet instead (no toast on top of it).
      const shown = await noteMissed(c as Partial<GroupClient>, group, { item: "schedule", itemId: draft.id, name: draft.label, rules });
      if (shown) showGroupResult(shown);
      else toast(isLoop() ? (editing ? "Loop time saved" : "Loop time added") : editing ? "Rule saved" : "Rule added");
      setStep("list");
      await refresh();
    } catch (e) {
      // The link went mid-save: keep the review and save again once the lamp is
      // back (once; a second loss is reported).
      if (linkLost() && !retry) pending = "save";
      else toast(`Couldn't save: ${e instanceof Error ? e.message : String(e)}`, { error: true });
    } finally {
      busy = false;
      render();
    }
  }

  /** Write a loop block: its rules (one upsert frame), and drop a stop it no longer has. */
  async function saveBlock(c: NonNullable<ReturnType<typeof client>>, group: GroupOutcome | null): Promise<void> {
    const rules = previewBlock();
    for (const r of rules) {
      const err = validateRule(r);
      if (err) throw new Error(err);
    }
    const drop = editStop && !rules.some((r) => r.id === editStop!.id) ? [editStop.id] : [];
    if (group) {
      await groupRules(c, rules, drop, group);
      return;
    }
    const st = await c.setSchedule({ rules: rules.map(ruleToWire) });
    const why = scheduleResultError(st.result);
    if (why) throw new Error(why);
    for (const id of drop) await c.deleteSchedule({ id });
  }

  /** The group schedule: each rule (and each delete) to every fixture of the mesh, one
   * mesh packet each; the members' answers fold into `out`. */
  async function groupRules(
    c: NonNullable<ReturnType<typeof client>>,
    rules: ScheduleRule[],
    deletes: number[],
    out: GroupOutcome,
  ): Promise<void> {
    for (const r of rules) {
      const err = validateRule(r);
      if (err) throw new Error(err);
      await sendToGroup(c as unknown as GroupClient, { type: "set_schedule", rules: [ruleToWire(r)] } as unknown as ClientMessage, out);
    }
    for (const id of deletes) {
      await sendToGroup(c as unknown as GroupClient, { type: "delete_schedule", id } as unknown as ClientMessage, out);
    }
  }

  /** Which fixtures took a group change (a sheet; quiet when every one did). */
  function showGroupResult(out: GroupOutcome): void {
    const sheet = Sheet(out.allOk ? "Saved on every fixture" : "Not every fixture took it");
    const p = document.createElement("p");
    p.className = "screen-sub";
    p.textContent = out.line();
    sheet.body.append(p, memberList(out.rows(), memberName));
    const f = document.createElement("div");
    f.className = "pw-footer";
    f.append(Button({ label: "OK", variant: "primary", onClick: () => sheet.close() }));
    sheet.body.append(f);
  }

  async function del(retry = false): Promise<void> {
    if (!retry) {
      const ok = await confirmDialog({
        title: isLoop() ? "Delete this loop time?" : "Delete this rule?",
        message: isLoop()
          ? `${blockSummary(draft, editStop, loopName).title}. The loop itself stays on the lamp.`
          : ruleSummary(draft, effectName, loopName, sceneName),
        confirmLabel: "Delete",
        danger: true,
      });
      if (!ok) return;
    }
    const c = client();
    if (!c) {
      if (lampUrl !== null) {
        pending = "delete";
        reconnectIfIdle();
        render();
      }
      return;
    }
    pending = null;
    busy = true;
    render();
    try {
      const ids = [draft.id, ...(editStop ? [editStop.id] : [])];
      const missedRule = { item: "schedule", itemId: draft.id, name: draft.label, deleted: true, rules: touched(ids) } as const;
      if (writeTarget(c as Partial<GroupClient>).kind === "mesh") {
        const out = new GroupOutcome();
        await groupRules(c, [], ids, out);
        showGroupResult((await noteMissed(c as Partial<GroupClient>, out, missedRule)) ?? out);
      } else {
        for (const id of ids) {
          const st = await c.deleteSchedule({ id });
          const why = scheduleResultError(st.result);
          if (why && st.result !== "not_found") throw new Error(why);
        }
        const missed = await noteMissed(c as Partial<GroupClient>, null, missedRule);
        if (missed) showGroupResult(missed);
      }
      toast(isLoop() ? "Loop time deleted" : "Rule deleted");
      setStep("list");
      await refresh();
    } catch (e) {
      if (linkLost() && !retry) pending = "delete";
      else toast(`Couldn't delete: ${e instanceof Error ? e.message : String(e)}`, { error: true });
    } finally {
      busy = false;
      render();
    }
  }

  /** A loop block's switch turns both its rules on or off. */
  async function setBlockEnabled(start: ScheduleRule, stop: ScheduleRule | null, on: boolean, sw: { set: (on: boolean) => void }): Promise<void> {
    const c = client();
    if (!c) {
      sw.set(start.enabled);
      toast("The lamp is reconnecting; try again in a moment");
      return;
    }
    try {
      const rules = [start, ...(stop ? [stop] : [])].map((r) => ({ ...r, enabled: on }));
      const before = touched(rules.map((r) => r.id));
      if (writeTarget(c as Partial<GroupClient>).kind === "mesh") {
        const out = new GroupOutcome();
        await groupRules(c, rules, [], out);
        await noteMissed(c as Partial<GroupClient>, out, { item: "schedule", itemId: start.id, name: start.label, rules: before });
        if (!out.allOk) showGroupResult(out);
      } else {
        const st = await c.setSchedule({ rules: rules.map(ruleToWire) });
        const why = scheduleResultError(st.result);
        if (why) throw new Error(why);
      }
      await refresh();
    } catch (e) {
      sw.set(start.enabled);
      toast(`Couldn't ${on ? "enable" : "pause"} the loop time: ${e instanceof Error ? e.message : String(e)}`, { error: true });
    }
  }

  async function setEnabled(r: ScheduleRule, on: boolean, sw: { set: (on: boolean) => void }): Promise<void> {
    const c = client();
    if (!c) {
      sw.set(r.enabled);
      toast("The lamp is reconnecting; try again in a moment");
      return;
    }
    try {
      const rule = { ...r, enabled: on };
      const before = touched([r.id]);
      if (writeTarget(c as Partial<GroupClient>).kind === "mesh") {
        const out = new GroupOutcome();
        await groupRules(c, [rule], [], out);
        await noteMissed(c as Partial<GroupClient>, out, { item: "schedule", itemId: r.id, name: r.label, rules: before });
        if (!out.allOk) showGroupResult(out);
      } else {
        await saveRule(c, rule);
      }
      await refresh();
    } catch (e) {
      sw.set(r.enabled);
      toast(`Couldn't ${on ? "enable" : "pause"} the rule: ${e instanceof Error ? e.message : String(e)}`, {
        error: true,
      });
    }
  }

  function render(): void {
    let parts: HTMLElement[];
    switch (step) {
      case "when":
        parts = whenStep();
        break;
      case "time":
        parts = timeStep();
        break;
      case "days":
        parts = daysStep();
        break;
      case "action":
        parts = actionStep();
        break;
      case "detail":
        parts = detailStep();
        break;
      case "loop":
        parts = loopStep();
        break;
      case "until":
        parts = untilStep();
        break;
      case "power":
        parts = powerStep();
        break;
      case "location":
        parts = locationStep();
        break;
      case "review":
        parts = reviewStep();
        break;
      default:
        parts = listStep();
    }
    el.replaceChildren(...parts);
  }

  render();

  return {
    el,
    onMount: () => {
      void effectStore.list({ sort: "name" }).then((l) => {
        for (const e of l) libNames.set(e.id, e.name);
        render();
      });
      void sceneStore.list().then((l) => {
        for (const sc of l) sceneNames.set(sc.id, sc.name);
        render();
      });
      void meshStore
        .list()
        .then((ms) => {
          for (const m of ms) for (const x of m.members) if (x.label) memberNames.set(x.node, x.label);
        })
        .catch(() => undefined);
      // (Re)bind to whichever client is connected: a deep link mounts before the
      // connection is up, and a reconnect brings a new session.
      //
      // A drop (the lamp rebooting, a Wi-Fi blip, another client taking the session)
      // keeps the flow, its draft and the last rules read: the step shows a
      // "reconnecting" note and the app reconnects by itself. Back on the SAME lamp,
      // the rules are re-read underneath and a Save pressed meanwhile (or cut off in
      // flight) runs. Only a different lamp starts the screen over.
      const bind = (): void => {
        const c = client();
        if (!c) {
          // The note (reconnecting vs not connected); nothing else changes. Only on a
          // change, so typing in the form isn't re-rendered under the user's finger.
          const k = `${autoReconnecting()}`;
          if (bound === null && noteKey === k) return;
          bound = null;
          noteKey = k;
          render();
          return;
        }
        noteKey = "";
        if (c === bound) return;
        bound = c;
        const sameLamp = lampUrl !== null && c.url === lampUrl;
        lampUrl = c.url;
        if (!sameLamp) {
          sched = null;
          stored = null;
          pending = null;
          if (step !== "list") setStep("list");
          void refresh();
          return;
        }
        const todo = pending;
        void refresh().then(() => {
          if (client() !== c || pending !== todo) return;
          if (todo === "save") void saveDraft(true);
          else if (todo === "delete") void del(true);
        });
      };
      unsubApp = appState.subscribe(bind);
      bind();
    },
    onUnmount: () => {
      unsubApp?.();
      releaseHold?.();
      releaseHold = null;
    },
  };
}
