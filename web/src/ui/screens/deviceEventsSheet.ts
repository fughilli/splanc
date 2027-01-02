/**
 * A lamp's events (owner request on #801), opened from the device's card: what
 * happened to it, newest first — its restarts with the reason, when, how long it
 * had run and the firmware, and every lost connection with why (close code and
 * reason, who closed it, the timeout) — kept on this phone (store/deviceEvents.ts).
 * "Copy events" puts the whole list on the clipboard as text.
 *
 * Anything abnormal (a crash, a hang the watchdog caught, a power dip) has a
 * Report button: its own sheet, with every part of the report switchable, a
 * preview of exactly what is sent, and consent before it goes through the same
 * relay intake as the AI reports (feedback/deviceReport.ts).
 */

import { DEVICE_SECTIONS, sectionSummary, type FeedbackDevice, type FeedbackReport } from "../../feedback/agentTrace";
import { buildAppDeviceReport, sendOrQueue } from "../../feedback/appFeedback";
import { feedbackFile } from "../../feedback/feedbackClient";
import { eventSummary, type DeviceSectionId } from "../../feedback/deviceReport";
import { agoLabel, resetCause } from "../../net/lastReset";
import { closeDetailParts, closeTitle, durationLabel } from "../../net/closeReason";
import { uptimeLabel } from "../../net/deviceLogRecords";
import type { LedMapperClient } from "../../net/client";
import { deviceEvents, isAbnormal, type DeviceEvent, type MissedEvent, type SceneEvent } from "../../store/deviceEvents";
import { meshCatchUp } from "../../store/meshCatchUp";
import { Button, Sheet, Switch, toast } from "../kit";
import { installAgentFeedbackStyles } from "./agentFeedbackSheet";

const STYLE_ID = "device-events-styles";

function installStyles(): void {
  installAgentFeedbackStyles();
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const s = document.createElement("style");
  s.id = STYLE_ID;
  s.textContent = `
.dev-events { display: flex; flex-direction: column; gap: var(--sp-3); padding-bottom: var(--sp-4); }
.dev-events-empty { color: var(--text-dim); margin: 0; line-height: 1.5; }
.dev-event { display: flex; flex-direction: column; gap: var(--sp-2); padding: var(--sp-3);
  border: 1px solid var(--border); border-radius: var(--r-card); background: var(--surface); }
.dev-event-head { display: flex; align-items: flex-start; gap: var(--sp-2); }
.dev-event-dot { flex: none; width: 10px; height: 10px; border-radius: 50%; margin-top: 6px; background: var(--text-dim); }
.dev-event--abnormal .dev-event-dot { background: var(--warn); }
.dev-event-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.dev-event-title { font-weight: 600; }
.dev-event-meta { color: var(--text-dim); font-size: var(--f-caption); line-height: 1.4; }
.dev-event-actions { display: flex; justify-content: flex-end; }
.dev-report-event { padding: var(--sp-3); border: 1px solid var(--border); border-radius: var(--r-card);
  background: var(--surface-2); display: flex; flex-direction: column; gap: 2px; }
`;
  document.head.appendChild(s);
}

function when(ms: number): string {
  try {
    return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  } catch {
    return new Date(ms).toISOString();
  }
}

/** The sheet's line under each section (the AI sheet's wording, for a lamp). */
export function deviceSectionSummary(r: FeedbackReport, id: DeviceSectionId): string {
  const d = r.sections.device?.[0] as (FeedbackDevice & { connected?: boolean }) | undefined;
  if (id === "device" && d) {
    const fw = d.firmware ? `firmware ${d.firmware}` : "firmware unknown";
    return d.connected === false ? `${fw} (connect the lamp to add its board)` : `${d.board ?? "board unknown"}, ${fw}`;
  }
  if (id === "heap" && r.sections.heap && r.sections.heap["available"] === false) {
    return "not available (connect the lamp, with its performance monitor on)";
  }
  return sectionSummary(r, id);
}

/** Short title of an event in the list. */
export function eventTitle(e: DeviceEvent): string {
  switch (e.kind) {
    case "restart":
      return (e.member ? `${e.member.name}: ` : "") + {
        crash: "Crashed and restarted",
        watchdog: "Stopped responding and restarted",
        brownout: "Power dipped and it restarted",
        power_on: "Powered on",
        software: "Restarted (update or settings)",
        external: "Reset (button or USB)",
        deep_sleep: "Woke from sleep",
        unknown: "Restarted",
      }[e.reason];
    case "connection": {
      const title = closeTitle(e.close);
      return e.count > 1 ? `${title} (${e.count}x in ${durationLabel(e.at - e.firstAt)})` : title;
    }
    case "address":
      return "Found at a new address";
    case "incident":
      // "Lamp: reply write stalled 3 s (no ACK)" (the line's head; its detail is the meta).
      return e.line.split(" · ")[0]!;
    case "scene":
      return sceneEventTitle(e);
    case "change":
      return "A change didn't reach the other lamps";
    case "missed":
      return missedEventTitle(e);
  }
}

/** "Scene “Rock show” cued", or "… refused by 1 lamp" when a lamp didn't take it. */
export function sceneEventTitle(e: SceneEvent): string {
  const verb = { saved: "saved", cued: "cued", deleted: "deleted" }[e.action];
  const base = `Scene “${e.sceneName || e.sceneId}” ${verb}`;
  if (e.ok) return base;
  const bad = (e.members ?? []).filter((m) => !m.ok).length;
  if (bad > 0) return `${base}, refused by ${bad} lamp${bad === 1 ? "" : "s"}`;
  return `Scene “${e.sceneName || e.sceneId}” not ${verb}`;
}

const MISSED = {
  schedule: { noun: "schedule rule", open: "Open schedule", route: "#/device/schedule" },
  loop: { noun: "loop", open: "Open loops", route: "#/device/loops" },
  scene: { noun: "scene", open: "Open Show mode", route: "#/show" },
  look: { noun: "look", open: "Open effects", route: "#/effects" },
} as const;

/** "Didn't get the schedule rule “Tree on”", or that it was deleted. */
export function missedEventTitle(e: MissedEvent): string {
  if (e.item === "look") return "Shows an older effect than the other lamps";
  const what = `the ${MISSED[e.item].noun}${e.name ? ` “${e.name}”` : ""}`;
  return e.deleted ? `May still have ${what}` : `Didn't get ${what}`;
}

/** What helps, in one sentence. */
export function missedEventHelp(e: MissedEvent): string {
  if (e.item === "look") return "The app couldn't correct it. Choose the effect or scene again for the whole mesh.";
  if (e.ask === "differs") return `This lamp has a different version. ${e.deleted ? "Delete it here too?" : "Use the one from the other lamps?"}`;
  if (e.ask === "unknown") return `This lamp is back. ${e.deleted ? "Delete the rule here too?" : "Send it the rule?"}`;
  if (e.rules) return "The app catches this up once the lamp is back on and the app is connected to another lamp of this mesh.";
  if (!e.deleted) return "Turn it on and save again.";
  return `Deleted on the other lamps while this one was off: turn it on, connect to it and delete the ${MISSED[e.item].noun} there.`;
}

/** The event's detail line: when, why, how long the boot before ran, firmware. */
export function eventMeta(e: DeviceEvent, nowMs: number): string {
  const parts = [`${when(e.at)} (${agoLabel(Math.max(0, (nowMs - e.at) / 1000))} ago)`];
  if (e.kind === "restart") {
    if (e.reason !== "unknown") parts.push(`Because ${resetCause(e.reason)}`);
    if (e.ranForS !== undefined) parts.push(`Then ran ${agoLabel(e.ranForS)}`);
  }
  if (e.kind === "connection") {
    parts.push(...closeDetailParts(e.close));
    if (e.background) parts.push("App was in the background");
  }
  if (e.kind === "address") parts.push(`Now at ${e.to} (was ${e.from})`, `Found via ${e.via}`);
  if (e.kind === "incident") {
    parts.push(...e.line.split(" · ").slice(1));
    const i = e.incident;
    parts.push(`Boot ${i.bootCount}, up ${uptimeLabel(i.uptimeMs)}${e.atFrom === "seen" ? " (time unknown: read now)" : ""}`);
  }
  if (e.kind === "change") parts.push(`The mesh kept refusing it: ${e.line}`, "Move the control again to send it");
  if (e.kind === "missed") parts.push(missedEventHelp(e));
  if (e.kind === "scene") {
    parts.push(e.line);
    for (const m of e.members ?? []) parts.push(`${m.name}: ${m.text}`);
  }
  if (e.firmware?.version) parts.push(`Firmware ${e.firmware.version}${e.firmware.build ? ` (${e.firmware.build.slice(0, 7)})` : ""}`);
  return parts.join(" · ");
}

/** The whole list as plain text ("Copy events"): one entry per event, title then detail. */
export function eventsText(name: string, list: readonly DeviceEvent[], nowMs: number): string {
  const lines = [`Events: ${name} (copied ${new Date(nowMs).toISOString()})`];
  for (const e of list) {
    lines.push(`${isAbnormal(e) ? "!" : "-"} ${eventTitle(e)}`, `  ${eventMeta(e, nowMs)}`);
  }
  return lines.join("\n");
}

export interface EventsSheetDeps {
  /** The connected lamp when it is this device (memory, board, build), else null. */
  client: () => LedMapperClient | null;
  now?: () => number;
}

/** Open the Events sheet of device `deviceId` (`name` for the title). */
export function openDeviceEventsSheet(deviceId: string, name: string, deps: EventsSheetDeps): void {
  installStyles();
  const now = deps.now ?? Date.now;
  let unsub: (() => void) | null = null;
  const sheet = Sheet(`Events: ${name}`, { onClose: () => unsub?.() });
  const root = document.createElement("div");
  root.className = "dev-events";
  sheet.body.appendChild(root);
  let shown: DeviceEvent[] = [];
  const copyBtn = Button({
    label: "Copy events",
    icon: "duplicate",
    variant: "quiet",
    onClick: () => {
      const text = eventsText(name, shown, now());
      void (navigator.clipboard?.writeText(text) ?? Promise.reject(new Error("no clipboard"))).then(
        () => toast("Events copied."),
        () => toast("Couldn't copy the events.", { error: true }),
      );
    },
  });
  copyBtn.disabled = true;
  sheet.footer.append(copyBtn);

  const render = async (): Promise<void> => {
    const list = await deviceEvents.list(deviceId);
    shown = list;
    copyBtn.disabled = list.length === 0;
    root.replaceChildren();
    if (list.length === 0) {
      const p = document.createElement("p");
      p.className = "dev-events-empty";
      p.textContent =
        "Nothing yet. Restarts show up here, with the reason the lamp gives, each time this phone connects to it " +
        "(lamps on older firmware don't report them), and so does every lost connection, with why, and what " +
        "the lamp itself recorded (its incidents).";
      root.append(p);
      return;
    }
    for (const e of list) root.append(eventRow(e));
  };

  const openEditor = (route: string): void => {
    sheet.close();
    window.location.hash = route;
  };

  const eventRow = (e: DeviceEvent): HTMLElement => {
    const row = document.createElement("div");
    row.className = "dev-event";
    row.dataset["kind"] = e.kind;
    const bad = isAbnormal(e);
    if (bad) row.classList.add("dev-event--abnormal");
    const head = document.createElement("div");
    head.className = "dev-event-head";
    const dot = document.createElement("span");
    dot.className = "dev-event-dot";
    dot.setAttribute("aria-hidden", "true");
    const text = document.createElement("div");
    text.className = "dev-event-text";
    const title = document.createElement("span");
    title.className = "dev-event-title";
    title.textContent = eventTitle(e);
    const meta = document.createElement("span");
    meta.className = "dev-event-meta";
    meta.textContent = eventMeta(e, now());
    text.append(title, meta);
    head.append(dot, text);
    row.append(head);
    if (bad) {
      const actions = document.createElement("div");
      actions.className = "dev-event-actions";
      actions.append(
        Button({ label: "Report", icon: "alert", variant: "quiet", onClick: () => openDeviceReportSheet(e, deps) }),
      );
      row.append(actions);
    }
    if (e.kind === "missed") {
      const m = MISSED[e.item];
      const actions = document.createElement("div");
      actions.className = "dev-event-actions";
      if (e.ask) {
        const send = Button({
          label: e.deleted ? "Delete here" : "Send to this lamp",
          icon: e.deleted ? "trash" : "check",
          variant: "quiet",
          onClick: () => {
            send.disabled = true;
            void meshCatchUp
              .sendNow(e)
              .catch(() => "The lamp didn't answer")
              .then((why) => {
                send.disabled = false;
                toast(why ?? (e.deleted ? "Deleted on this lamp" : "Sent to this lamp"), why ? { error: true } : undefined);
              });
          },
        });
        actions.append(send);
      } else {
        actions.append(Button({ label: m.open, icon: "chevron", variant: "quiet", onClick: () => openEditor(m.route) }));
      }
      row.append(actions);
    }
    return row;
  };

  unsub = deviceEvents.subscribe((id) => {
    if (id === deviceId) void render();
  });
  void render();
}

/** "Report" on an abnormal event: switchable sections, an exact preview, consent, send. */
export function openDeviceReportSheet(e: DeviceEvent, deps: EventsSheetDeps): Promise<"sent" | "queued" | null> {
  installStyles();
  return new Promise((resolve) => {
    let outcome: "sent" | "queued" | null = null;
    const sheet = Sheet("Report this to Splanc", { onClose: () => resolve(outcome) });
    const root = document.createElement("div");
    root.className = "afb";
    sheet.body.appendChild(root);
    const omit = new Set<DeviceSectionId>();
    let report: FeedbackReport | null = null;
    let building = 0;

    const evBox = document.createElement("div");
    evBox.className = "dev-report-event";
    const evTitle = document.createElement("span");
    evTitle.className = "dev-event-title";
    evTitle.textContent = eventTitle(e);
    const evMeta = document.createElement("span");
    evMeta.className = "dev-event-meta";
    evMeta.textContent = eventMeta(e, (deps.now ?? Date.now)());
    evBox.append(evTitle, evMeta);

    const note = document.createElement("textarea");
    note.className = "afb-note";
    note.placeholder = "What was the lamp doing? (optional)";
    note.maxLength = 2000;
    let noteTimer: ReturnType<typeof setTimeout> | null = null;
    note.addEventListener("input", () => {
      if (noteTimer) clearTimeout(noteTimer);
      noteTimer = setTimeout(() => void rebuild(), 400);
    });

    const h2 = document.createElement("h3");
    h2.textContent = "What will be sent";
    const always = document.createElement("p");
    always.className = "afb-fine";
    always.textContent =
      "Always: the app version and your browser (no phone model). Never: Wi-Fi names or passwords, API keys, " +
      "tokens, or the lamp's name or address.";
    const secWrap = document.createElement("div");
    secWrap.className = "afb-sections";
    const sums = new Map<DeviceSectionId, HTMLElement>();
    const pres = new Map<DeviceSectionId, HTMLElement>();
    for (const s of DEVICE_SECTIONS) {
      const row = document.createElement("div");
      row.className = "afb-sec";
      row.dataset["section"] = s.id;
      const head = document.createElement("div");
      head.className = "afb-sec-head";
      const text = document.createElement("div");
      text.className = "afb-sec-text";
      const label = document.createElement("span");
      label.className = "afb-sec-label";
      label.textContent = s.label;
      const sum = document.createElement("span");
      sum.className = "afb-sec-sum";
      text.append(label, sum);
      const sw = Switch({
        on: true,
        label: `Include: ${s.label}`,
        onChange: (on) => {
          if (on) omit.delete(s.id);
          else omit.add(s.id);
          void rebuild();
        },
      });
      head.append(text, sw.el);
      const det = document.createElement("details");
      const ds = document.createElement("summary");
      ds.textContent = "Show exactly what's sent";
      const pre = document.createElement("pre");
      pre.className = "afb-pre";
      det.append(ds, pre);
      row.append(head, det);
      secWrap.appendChild(row);
      sums.set(s.id, sum);
      pres.set(s.id, pre);
    }
    const whole = document.createElement("details");
    const ws = document.createElement("summary");
    ws.className = "afb-fine";
    ws.textContent = "Show the whole report";
    const wholePre = document.createElement("pre");
    wholePre.className = "afb-pre";
    whole.append(ws, wholePre);
    const sizeLine = document.createElement("p");
    sizeLine.className = "afb-fine";

    const consent = document.createElement("label");
    consent.className = "afb-consent";
    const box = document.createElement("input");
    box.type = "checkbox";
    const ctext = document.createElement("span");
    ctext.textContent =
      "Send this to the Splanc team to help find what went wrong. It's stored privately (never posted publicly), " +
      "kept for 90 days, and you can ask for it to be deleted.";
    consent.append(box, ctext);
    const exportBtn = Button({ label: "Export instead", variant: "quiet", icon: "download", onClick: () => doExport() });
    const sendBtn = Button({ label: "Send report", onClick: () => void doSend() });
    const actions = document.createElement("div");
    actions.className = "afb-actions";
    actions.append(exportBtn, sendBtn);
    box.addEventListener("change", syncButtons);

    root.append(evBox, note, h2, always, secWrap, whole, sizeLine, consent, actions);

    function syncButtons(): void {
      sendBtn.disabled = !(report && box.checked);
      exportBtn.disabled = !report;
    }

    async function rebuild(): Promise<void> {
      const mine = ++building;
      const r = await buildAppDeviceReport(e, deps.client(), {
        note: note.value,
        omit: [...omit],
        ...(report ? { id: report.id } : {}),
      });
      if (mine !== building) return;
      report = r;
      for (const s of DEVICE_SECTIONS) {
        sums.get(s.id)!.textContent = deviceSectionSummary(r, s.id);
        const v = r.sections[s.id];
        pres.get(s.id)!.textContent = v === undefined ? "(left out)" : JSON.stringify(v, null, 2);
      }
      wholePre.textContent = JSON.stringify(r, null, 2);
      const kb = Math.ceil(JSON.stringify(r).length / 1024);
      sizeLine.textContent =
        `About ${kb} KB. ${r.redactions} private detail${r.redactions === 1 ? "" : "s"} masked.` +
        (r.truncated.length ? ` Shortened to fit: ${r.truncated.join("; ")}.` : "");
      syncButtons();
    }

    async function doSend(): Promise<void> {
      if (!report || !box.checked) return;
      sendBtn.disabled = true;
      const r = await sendOrQueue(report);
      if (r.state === "sent") {
        outcome = "sent";
        toast("Thanks: report sent.");
        sheet.close();
      } else if (r.state === "queued") {
        outcome = "queued";
        toast(r.message);
        sheet.close();
      } else {
        toast(r.message, { error: true });
        syncButtons();
      }
    }

    function doExport(): void {
      if (!report) return;
      const f = feedbackFile(report);
      const url = URL.createObjectURL(new Blob([f.text], { type: f.mime }));
      const a = document.createElement("a");
      a.href = url;
      a.download = f.name.replace("agent-feedback", "device-report");
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }

    syncButtons();
    void rebuild();
  });
}

export { eventSummary };
