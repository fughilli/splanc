/**
 * "Device log" (docs/design/device-log.md, App L4): read a lamp's retained diagnostics
 * and hand them out as one plain-text file. Opened from the device sheet (the connected
 * lamp; a P4 lamp's P4 too) or from a mesh member's sheet (read through the gateway).
 *
 * It reads the session-close records and counters, the incidents, then the log text,
 * with progress (a mesh member is read slowly: the gateway answers "busy" while controls
 * flow, and the app backs off). Then: a summary per chip, the text itself, and Copy /
 * Share or save. Firmware without "device_log" gets a plain sentence instead.
 */

import { appBuildInfo } from "../../buildInfo";
import {
  NO_DEVICE_LOG,
  collectDeviceLog,
  deviceHasLog,
  logPlan,
  type CollectProgress,
  type DeviceLogClient,
} from "../../net/deviceLog";
import {
  bundleFileName,
  closeReasonLabel,
  deviceLogBundle,
  incidentAbnormal,
  type DeviceLogChip,
} from "../../net/deviceLogRecords";
import { deviceBoard, boardLabel } from "../../net/otaUpdate";
import type { WelcomeMessage } from "@ledmapper/protocol";
import { chipLabel } from "../../store/deviceLogEvents";
import { saveFile } from "../saveFile";
import { Button, Sheet, toast } from "../kit";

export interface DeviceLogTarget {
  /** The connected lamp (for a mesh member: the gateway it is read through). */
  client: DeviceLogClient & { readonly welcome: WelcomeMessage | null };
  /** The lamp's name (the member's, for a mesh member). */
  name: string;
  /** A mesh member's node, read through `client` (the gateway); 0 / absent = the lamp. */
  node?: number;
  /** The gateway's name, for a mesh member. */
  via?: string;
}

const STYLE_ID = "device-log-styles";

function installStyles(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const s = document.createElement("style");
  s.id = STYLE_ID;
  s.textContent = `
.devlog { display: flex; flex-direction: column; gap: var(--sp-4); padding-bottom: var(--sp-4); }
.devlog-status { display: flex; flex-direction: column; gap: var(--sp-2); }
.devlog-status-line { color: var(--text-dim); font-size: var(--f-caption); line-height: 1.4; }
.devlog-bar { height: 6px; border-radius: 3px; background: var(--surface-2); overflow: hidden; }
.devlog-bar > span { display: block; height: 100%; width: 0; background: var(--accent); transition: width var(--motion-micro) var(--ease); }
.devlog-bar--busy > span { background: var(--warn); }
.devlog-chips { display: flex; flex-direction: column; gap: var(--sp-3); }
.devlog-chip { display: flex; flex-direction: column; gap: var(--sp-2); padding: var(--sp-3);
  border: 1px solid var(--border); border-radius: var(--r-card); background: var(--surface); }
.devlog-chip-title { font-weight: 600; }
.devlog-kv { display: grid; grid-template-columns: max-content 1fr; gap: var(--sp-1) var(--sp-3); font-size: var(--f-caption); }
.devlog-kv > :nth-child(odd) { color: var(--text-dim); }
.devlog-kv > :nth-child(even) { min-width: 0; overflow-wrap: anywhere; }
.devlog-warn { color: var(--warn); }
.devlog-note { color: var(--text-dim); font-size: var(--f-caption); margin: 0; line-height: 1.4; }
.devlog-pre { margin: 0; max-height: 40vh; overflow: auto; padding: var(--sp-3); white-space: pre-wrap; word-break: break-word;
  font-family: var(--font-mono); font-size: 0.72rem; line-height: 1.45; background: var(--surface-2);
  border: 1px solid var(--border); border-radius: var(--r-ctrl); }
.devlog-actions { display: flex; flex-wrap: wrap; gap: var(--sp-3); }
.devlog-actions > .k-btn { flex: 1 1 180px; justify-content: center; }
.devlog-empty { color: var(--text-dim); margin: 0; line-height: 1.5; }
`;
  document.head.appendChild(s);
}

function kb(n: number): string {
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`;
}

const PART_WORDS = {
  closes: "session closes",
  incidents: "incidents",
  text: "log text",
  telemetry: "health",
  member: "programs and topics",
  records: "log",
} as const;

/** The progress line: "Reading the P4's log text: 1.2 of 3.0 KB (step 6 of 6)". */
export function progressLine(p: CollectProgress, label: (source: number) => string): string {
  const what = `${label(p.current.source)}: ${PART_WORDS[p.current.part]}`;
  const amount = p.total ? `${kb(p.got)} of ${kb(p.total)}` : p.got ? kb(p.got) : "";
  const wait = p.waitingMs ? ` · the gateway is busy, trying again in ${Math.ceil(p.waitingMs / 1000)} s` : "";
  return `Reading ${what}${amount ? ` (${amount})` : ""} · step ${p.step + 1} of ${p.steps}${wait}`;
}

/** A chip's summary rows: [label, value]. */
export function chipSummary(c: DeviceLogChip): [string, string][] {
  const rows: [string, string][] = [];
  if (c.closes) {
    const last = c.closes.records[c.closes.records.length - 1];
    rows.push(["Session closes", `${c.closes.records.length} kept${last ? `, last: ${closeReasonLabel(last.reason)}` : ""}`]);
    const total = c.closes.counters.reduce((a, n, code) => a + (code ? n : 0), 0);
    rows.push(["Closes counted", total ? `${total} since power-on` : "none"]);
  }
  if (c.incidents) {
    const bad = c.incidents.records.filter((r) => r.valid && incidentAbnormal(r)).length;
    rows.push(["Incidents", `${c.incidents.records.length} kept${bad ? `, ${bad} abnormal` : ""}`]);
  }
  if (c.text) rows.push(["Log", `${kb(c.text.text.length)}, boot ${c.text.bootCount}${c.text.complete ? "" : " (incomplete)"}`]);
  return rows;
}

export function openDeviceLogSheet(t: DeviceLogTarget): void {
  installStyles();
  let closed = false;
  const sheet = Sheet("Device log", { onClose: () => (closed = true) });
  sheet.subtitle.textContent = t.via ? `${t.name}, through ${t.via}` : t.name;
  const root = document.createElement("div");
  root.className = "devlog";
  sheet.body.appendChild(root);

  const w = t.client.welcome;
  const node = t.node ?? 0;
  if (!deviceHasLog(w)) {
    const p = document.createElement("p");
    p.className = "devlog-empty";
    p.textContent = node ? `${t.via ?? "The gateway"}: ${NO_DEVICE_LOG.replace("This", "its")}` : NO_DEVICE_LOG;
    root.append(p);
    return;
  }
  const p4Lamp = !node && deviceBoard(w) === "esp32p4";
  const label = (source: number): string => chipLabel(source, p4Lamp, node ? t.name : undefined);

  const status = document.createElement("div");
  status.className = "devlog-status";
  const line = document.createElement("span");
  line.className = "devlog-status-line";
  line.textContent = node ? "Reading through the gateway, slowly, so the lamps keep their priority…" : "Reading the lamp's log…";
  const bar = document.createElement("div");
  bar.className = "devlog-bar";
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", "Reading the device log");
  const fill = document.createElement("span");
  bar.append(fill);
  status.append(line, bar);
  root.append(status);

  const plan = logPlan(w, node);
  const startedAt = Date.now();
  void collectDeviceLog(t.client, plan, {
    label,
    cancelled: () => closed,
    onProgress: (p) => {
      const within = p.total ? Math.min(1, p.got / p.total) : 0.5;
      const frac = (p.step + within) / p.steps;
      fill.style.width = `${Math.round(frac * 100)}%`;
      bar.setAttribute("aria-valuenow", String(Math.round(frac * 100)));
      bar.classList.toggle("devlog-bar--busy", p.waitingMs > 0);
      line.textContent = progressLine(p, label);
    },
  }).then(
    (chips) => {
      if (closed) return;
      const fw = w?.fwVersion ? `${w.fwVersion}${w.fwGitCommit ? ` (${w.fwGitCommit.slice(0, 7)})` : ""}` : null;
      const text = deviceLogBundle({
        device: t.name,
        firmware: node ? `${fw ?? "unknown"} (the gateway's)` : fw,
        board: node ? null : boardLabel(deviceBoard(w)),
        via: t.via ? `through ${t.via}` : null,
        at: startedAt,
        appVersion: appBuildInfo.version || null,
        chips,
      });
      showResult(chips, text);
    },
    (e: unknown) => {
      if (closed) return;
      fill.style.width = "0";
      line.textContent = `Couldn't read the log: ${(e as Error).message}`;
    },
  );

  function showResult(chips: DeviceLogChip[], text: string): void {
    fill.style.width = "100%";
    const anyData = chips.some((c) => c.closes || c.incidents || c.text);
    line.textContent = anyData
      ? `Read in ${Math.max(1, Math.round((Date.now() - startedAt) / 1000))} s.`
      : "Nothing could be read.";
    const list = document.createElement("div");
    list.className = "devlog-chips";
    for (const c of chips) {
      const card = document.createElement("div");
      card.className = "devlog-chip";
      const title = document.createElement("span");
      title.className = "devlog-chip-title";
      title.textContent = c.label;
      const kv = document.createElement("div");
      kv.className = "devlog-kv";
      for (const [k, v] of chipSummary(c)) {
        const a = document.createElement("span");
        a.textContent = k;
        const b = document.createElement("span");
        b.textContent = v;
        kv.append(a, b);
      }
      card.append(title, kv);
      for (const err of c.errors) {
        const p = document.createElement("span");
        p.className = "devlog-note devlog-warn";
        p.textContent = err;
        card.append(p);
      }
      list.append(card);
    }
    const pre = document.createElement("pre");
    pre.className = "devlog-pre";
    pre.textContent = text;
    pre.tabIndex = 0;
    pre.setAttribute("aria-label", "The device log");

    const actions = document.createElement("div");
    actions.className = "devlog-actions";
    const copy = Button({
      label: "Copy",
      icon: "duplicate",
      onClick: () => {
        void (navigator.clipboard?.writeText(text) ?? Promise.reject(new Error("no clipboard"))).then(
          () => toast("Device log copied."),
          () => toast("Couldn't copy: use Share or save.", { error: true }),
        );
      },
    });
    const share = Button({
      label: "Share or save file",
      icon: "share",
      variant: "quiet",
      onClick: () => void shareOrSave(text, bundleFileName(t.name, startedAt)),
    });
    actions.append(copy, share);
    const note = document.createElement("p");
    note.className = "devlog-note";
    note.textContent = "The file holds the lamp's own log lines; check it before posting it anywhere public.";
    root.append(list, actions, note, pre);
  }
}

/** Share the file (a phone's share sheet: Files, Mail, a chat) or, where that's not
 * offered, download it. Straight from the click (Safari needs the user's gesture). */
async function shareOrSave(text: string, name: string): Promise<void> {
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (typeof File !== "undefined" && typeof nav.share === "function") {
    const file = new File([text], name, { type: "text/plain" });
    if (nav.canShare?.({ files: [file] }) ?? false) {
      try {
        await nav.share({ files: [file], title: name });
        return;
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return;
      }
    }
  }
  await saveFile(text, name, "text/plain");
}
