/**
 * "Report" on an abnormal device event (owner request on #801): a feedback report
 * about what went wrong with a lamp, sent through the same relay intake and outbox
 * as the AI reports (appFeedback.ts sendOrQueue; the relay validates it with
 * agentTrace.validateFeedbackReport, surface "web-device").
 *
 * By default it carries what helps find the cause: the event (the reset reason,
 * when, how long the lamp had run, the firmware it ran), the lamp (board,
 * firmware version + build, features, LED count), its memory since this boot
 * (free, lowest; when the lamp is connected), the app's recent connection log
 * around the event, and the app version + browser. Every section can be left
 * out. Names, addresses, MACs, Wi-Fi names, passwords, keys and tokens are
 * masked or scrubbed (the AI report's redactor); API keys and Wi-Fi
 * credentials are never read here at all.
 *
 * The lamp's firmware keeps no crash record it can send (no core dump over the
 * protocol), so the report says so instead of guessing.
 */

import {
  DEVICE_SECTIONS,
  FEEDBACK_LIMITS,
  TRACE_SCHEMA,
  feedbackSignature,
  fitReport,
  redactor,
  type FeedbackDevice,
  type FeedbackReport,
  type FeedbackSectionId,
  type FeedbackSignal,
} from "./agentTrace";
import { agoLabel, resetCause } from "../net/lastReset";
import type { AppLogEntry } from "../store/appLog";
import type { ConnectionEvent, DeviceEvent, IncidentEvent } from "../store/deviceEvents";
import { fwLabel } from "../net/deviceLogRecords";
import { closeTitle } from "../net/closeReason";

export type DeviceSectionId = (typeof DEVICE_SECTIONS)[number]["id"];

/** The lamp's memory since this boot (perf_report), when it could be read. */
export interface HeapInfo {
  freeBytes: number;
  minFreeBytes: number;
  largestFreeBytes: number;
}

export interface DeviceReportInput {
  id: string;
  createdAt?: string;
  event: DeviceEvent;
  note?: string;
  app: { version: string; commit: string | null; browser: string };
  /** The lamp as connected now (null: not connected; the event's firmware is used). */
  device: FeedbackDevice | null;
  /** The firmware build (commit) of the connected lamp. */
  firmwareBuild?: string | null;
  heap: HeapInfo | null;
  /** The app log (all of it; the window around the event is kept). */
  applog: AppLogEntry[];
  /** The lamp's other events: its incidents near this one go into the event section. */
  related?: readonly DeviceEvent[];
  /** Strings to mask (device names / hosts → opaque ids). */
  known?: Readonly<Record<string, string>>;
  omit?: readonly DeviceSectionId[];
}

/** The app log kept: from this long before the event to this long after it was seen. */
export const LOG_BEFORE_MS = 15 * 60_000;
export const LOG_AFTER_MS = 5 * 60_000;

/** The event in words: "Restarted because its firmware crashed". */
export function eventSummary(e: DeviceEvent): string {
  switch (e.kind) {
    case "restart":
      return `Restarted because ${resetCause(e.reason)}`;
    case "connection":
      return closeTitle(e.close) + (e.count > 1 ? ` (${e.count}x)` : "");
    case "address":
      return `Found at a new address (${e.to}, was ${e.from})`;
    case "incident":
      return e.line;
    case "scene":
      return `Scene ${e.sceneName || e.sceneId} ${e.action}: ${e.line}`;
    case "change":
      return `A whole-mesh change didn't get through: ${e.line}`;
    case "missed":
      return `Missed a ${e.item} ${e.deleted ? "deleted" : "saved"} for its mesh`;
  }
}

/** Incidents the lamp recorded within {@link INCIDENTS_NEAR_MS} of the event (not itself). */
export const INCIDENTS_NEAR_MS = 10 * 60_000;
function nearbyIncidents(e: DeviceEvent, related: readonly DeviceEvent[]): Record<string, unknown> {
  const near = related
    .filter((x): x is IncidentEvent => x.kind === "incident" && x.id !== e.id && Math.abs(x.at - e.at) <= INCIDENTS_NEAR_MS)
    .slice(0, 12)
    .map((x) => ({ at: new Date(x.at).toISOString(), time_from: x.atFrom, line: x.line, record: x.incident }));
  return near.length ? { lamp_incidents_nearby: near } : {};
}

/** The event section's fields for a lamp incident: the line and the whole decoded record. */
function incidentFields(e: IncidentEvent): Record<string, unknown> {
  const { valid, ...record } = e.incident;
  return {
    line: e.line,
    chip: e.source === 1 ? "p4" : "main",
    ...(e.node ? { mesh_node: e.node } : {}),
    time_from: e.atFrom,
    firmware_in_record: fwLabel(e.incident.fw),
    record_valid: valid,
    record,
  };
}

/** The event section's fields for a lost connection: the whole close record. */
function connectionFields(e: ConnectionEvent): Record<string, unknown> {
  const c = e.close;
  return {
    close_code: c.code,
    close_reason: c.reason,
    was_clean: c.wasClean,
    closed_by: c.closedBy,
    cause: c.cause,
    timeout: c.timeout,
    ...(c.timeoutDetail ? { timeout_detail: c.timeoutDetail } : {}),
    phase: c.phase,
    session_ms: c.sessionMs,
    socket_ms: c.socketMs,
    recent_sends: c.recent,
    in_flight: c.inFlight,
    buffered_bytes: c.bufferedAmount,
    attempt: c.attempt,
    retry_in_ms: c.retryInMs,
    stopped: c.stopped,
    app_in_background: e.background,
    repeats: e.count,
    first_at: new Date(e.firstAt).toISOString(),
    ...(c.transport ? { transport: c.transport } : {}),
    // The lamp's own account of the close (a later firmware query fills it in).
    device_reason: c.deviceReason ?? null,
  };
}

export function buildDeviceReport(input: DeviceReportInput): FeedbackReport {
  const red = redactor(input.known ?? {});
  const omit = new Set<FeedbackSectionId>(input.omit ?? []);
  const e = input.event;
  const truncated: string[] = [];
  const firmware = input.device?.firmware ?? e.firmware?.version ?? null;
  const signal: FeedbackSignal = {
    tool: `device:${e.kind}`,
    error:
      e.kind === "restart"
        ? e.reason
        : e.kind === "address"
          ? "readdressed"
          : e.kind === "incident"
            ? e.incident.kindName
            : e.kind === "scene"
              ? `scene_${e.action}`
              : e.kind === "change"
                ? "mesh_change_lost"
                : e.kind === "missed"
                  ? `missed_${e.item}`
                  : e.close.cause,
    flags: "",
    firmware: firmware ?? "none",
  };
  const sections: FeedbackReport["sections"] = {};

  if (!omit.has("event")) {
    sections.event = {
      kind: e.kind,
      summary: eventSummary(e),
      at: new Date(e.at).toISOString(),
      seen_at: new Date(e.seenAt).toISOString(),
      ...(e.kind === "restart"
        ? {
            reset_reason: e.reason,
            uptime_when_seen_s: e.uptimeS,
            ...(e.ranForS !== undefined ? { previous_boot_ran_s: e.ranForS } : {}),
          }
        : e.kind === "address"
          ? { from: e.from, to: e.to, via: e.via }
          : e.kind === "incident"
            ? incidentFields(e)
            : e.kind === "scene"
              ? { action: e.action, scene_id: e.sceneId, ok: e.ok, line: e.line, members: e.members ?? [] }
              : e.kind === "change"
                ? { line: e.line }
                : e.kind === "missed"
                  ? { item: e.item, deleted: e.deleted }
                  : connectionFields(e)),
      firmware_then: e.firmware ?? null,
      ...nearbyIncidents(e, input.related ?? []),
      // The firmware has no crash record to send (no core dump over the protocol).
      ...(e.kind === "restart" ? { crash_record: "not available from this firmware" } : {}),
    };
  }
  if (!omit.has("device")) {
    // Not connected now: the firmware it ran at the event (the board needs the lamp).
    const d: FeedbackDevice = input.device ?? {
      board: null,
      firmware: e.firmware?.version ?? null,
      features: [],
      channels: null,
      led_count: null,
    };
    const build = input.device ? input.firmwareBuild : (e.firmware?.build ?? null);
    sections.device = [{ ...d, ...(build ? { build } : {}), ...(input.device ? {} : { connected: false }) } as FeedbackDevice];
  }
  if (!omit.has("heap")) {
    sections.heap = input.heap
      ? {
          available: true,
          since: "this boot",
          free_bytes: input.heap.freeBytes,
          min_free_bytes: input.heap.minFreeBytes,
          largest_free_block_bytes: input.heap.largestFreeBytes,
        }
      : { available: false, why: "the lamp is not connected, or its memory monitor is off" };
  }
  if (!omit.has("applog")) {
    const from = e.at - LOG_BEFORE_MS;
    const to = Math.max(e.seenAt, e.at) + LOG_AFTER_MS;
    const near = input.applog.filter((x) => {
      const t = Date.parse(x.t);
      return Number.isFinite(t) && t >= from && t <= to;
    });
    const log = near.slice(-FEEDBACK_LIMITS.applogEntries);
    if (near.length > log.length) truncated.push(`applog: kept the last ${log.length} of ${near.length} events`);
    sections.applog = log.map((x) => ({ ...x, msg: red.text(x.msg) }));
  }

  const reasons = ["device_fault"] as FeedbackReport["reasons"];
  const report: FeedbackReport = {
    schema: TRACE_SCHEMA,
    id: input.id,
    createdAt: input.createdAt ?? new Date().toISOString(),
    surface: "web-device",
    reasons,
    note: red.text((input.note ?? "").slice(0, FEEDBACK_LIMITS.note)),
    turn: 0,
    app: input.app,
    ai: {},
    signature: feedbackSignature(signal, reasons, input.app.version),
    signal,
    flags: [],
    sections: red.value(sections) as FeedbackReport["sections"],
    omitted: DEVICE_SECTIONS.map((s) => s.id).filter((id) => omit.has(id)),
    truncated,
    redactions: 0,
  };
  report.redactions = red.count();
  fitReport(report);
  return report;
}

/** "2 min" / "3 h" ago label for the sheet (re-export for the screens). */
export { agoLabel };
