/**
 * Why a lamp connection closed (owner requirement: "connection drops must be logged so
 * we always know why"). LedMapperClient (client.ts) emits one {@link SocketCloseInfo}
 * per socket it loses, through `events.onSocketClosed`: the WebSocket close code,
 * reason and wasClean; who closed it (this app, and on which path, or the lamp /
 * network); which timeout fired, if any; how long the session had been up; what was
 * sent last and what was still awaited; and what the client does next (retry in N ms,
 * or stop). ui/app/state.ts records it in the app log and the lamp's Events list.
 *
 * Pure: classification and formatting only, so it is unit-testable.
 */

/** Who closed the socket. "app": this app called close() (see {@link CloseCause});
 * "peer": the socket closed without us asking (the lamp, or the network between). */
export type CloseBy = "app" | "peer";

/**
 * Why. App-side causes name the path that closed the socket:
 * - `user`: the user disconnected; `switch_device`: the user connected to another lamp;
 *   `closed`: some other flow released the client (a setup flow, a mesh join);
 * - `connect_timeout`: the socket never opened in time; `hello_timeout`: it opened but
 *   the lamp never answered `hello` with a welcome in time;
 * - `request_timeout`: a request with a deadline got no answer, the stalled socket was
 *   recycled; `liveness_check`: the foreground / back-online ping got no answer;
 *   `idle_check`: the app was open and idle, and the lamp left a ping unanswered (client.ts
 *   IDLE_CHECK_SILENCE_MS);
 * - `reply_watchdog`: while the app was in use, frames that expect an answer got none and
 *   nothing else came in either, and a confirming ping went unanswered (client.ts
 *   REPLY_WATCHDOG_SILENCE_MS); the detail says how many frames over how long;
 * - `expect_restart`: the lamp said it is restarting (an update), or an update step
 *   timed out, so the app dropped the half-open socket.
 * Peer-side causes:
 * - `taken_over`: the lamp handed the idle session to another client (close 4001);
 * - `server_closed`: the lamp closed it with a close frame;
 * - `network`: closed with no close frame (1006): the lamp restarted or vanished, Wi-Fi
 *   dropped, the phone slept or roamed;
 * - `refused`: never opened (refused, TLS/cert rejected, unreachable).
 */
export type CloseCause =
  | "user"
  | "switch_device"
  | "closed"
  | "connect_timeout"
  | "hello_timeout"
  | "request_timeout"
  | "liveness_check"
  | "idle_check"
  | "reply_watchdog"
  | "expect_restart"
  | "taken_over"
  | "server_closed"
  | "network"
  | "refused";

/** The causes an app caller may name when it closes the socket on purpose. */
export type AppCloseCause = "user" | "switch_device" | "closed";

/** The timeout that fired, if any. */
export type CloseTimeout = "connect" | "hello" | "request" | "liveness" | "reply_watchdog";

/** How far the socket got: never opened, opened but no welcome, or a live session. */
export type ClosePhase = "connecting" | "handshake" | "session";

/** A message the app sent shortly before the close: its type and how long before. */
export interface RecentSend {
  type: string;
  agoMs: number;
}

export interface SocketCloseInfo {
  /** WebSocket close code (1000 normal, 1001 going away, 1006 no close frame, 4001 taken
   * over...); null when the app dropped the socket itself (no close event). */
  code: number | null;
  /** The close frame's reason text ("" when none). */
  reason: string;
  /** CloseEvent.wasClean; null when unknown (the app dropped the socket itself). */
  wasClean: boolean | null;
  closedBy: CloseBy;
  cause: CloseCause;
  timeout: CloseTimeout | null;
  /** For a request timeout: the reply it waited for (e.g. "mapping_stopped"); for the reply
   * watchdog: what went unanswered ("no reply to 12 frames in 3.0 s, ping unanswered..."). */
  timeoutDetail?: string;
  phase: ClosePhase;
  /** How long the session had been up (since welcome), ms; null when it never got one. */
  sessionMs: number | null;
  /** How long since this socket was created, ms. */
  socketMs: number;
  /** The last few messages the app sent (newest last). */
  recent: RecentSend[];
  /** Replies still awaited when it closed (request types in flight). */
  inFlight: string[];
  /** Bytes queued but not yet sent; null when the transport can't tell. */
  bufferedAmount: number | null;
  /** The connect attempt this socket was (1-based, since the last welcome). */
  attempt: number;
  /** When the client retries by itself, ms from now; null when it does not. */
  retryInMs: number | null;
  /** Why it does not retry (or retries only slowly): the app closed it, the session was
   * taken over, or the cert-trust limit was reached. */
  stopped: "closed" | "taken_over" | "cert_trust" | null;
  /** Transport: "wss" or "ble" etc. (set by the app layer, optional). */
  transport?: string;
  /** The lamp's own account of why it closed (a later firmware query fills it in). */
  deviceReason?: string;
}

/** How many recent sends a record keeps. */
export const RECENT_SENDS = 5;

/** WebSocket close code without a close frame (the connection just went). */
export const WS_CLOSE_ABNORMAL = 1006;

/** Classify a close the app did not ask for (no intent recorded for the socket). */
export function peerCause(code: number | null, opened: boolean, takenOverCode: number): CloseCause {
  if (code === takenOverCode) return "taken_over";
  if (!opened) return "refused";
  if (code === null || code === WS_CLOSE_ABNORMAL || code === 1005) return "network";
  return "server_closed";
}

/** The timeout a cause stands for. */
export function timeoutOf(cause: CloseCause): CloseTimeout | null {
  switch (cause) {
    case "connect_timeout":
      return "connect";
    case "hello_timeout":
      return "hello";
    case "request_timeout":
      return "request";
    case "liveness_check":
    case "idle_check":
      return "liveness";
    case "reply_watchdog":
      return "reply_watchdog";
    default:
      return null;
  }
}

/** A deliberate close by the user or a flow: worth an app-log line, not a lamp event. */
export function isDeliberate(info: Pick<SocketCloseInfo, "cause">): boolean {
  return info.cause === "user" || info.cause === "switch_device" || info.cause === "closed";
}

/**
 * Should this close carry a Report button? Unexpected ones only: the lamp or network
 * closing a link the user was looking at (not while the app was in the background,
 * where the phone itself suspends sockets), any timeout, and a takeover. A deliberate
 * close and an update's planned restart are normal.
 */
export function isAbnormalClose(info: Pick<SocketCloseInfo, "cause" | "closedBy">, background: boolean): boolean {
  if (isDeliberate(info) || info.cause === "expect_restart") return false;
  if (info.cause === "taken_over") return true;
  if (timeoutOf(info.cause as CloseCause) !== null) return true;
  return info.closedBy === "peer" && !background;
}

/** Short, human title for the Events list. */
export function closeTitle(info: Pick<SocketCloseInfo, "cause" | "phase">): string {
  const reconnect = info.phase === "session";
  switch (info.cause) {
    case "user":
      return "Disconnected by you";
    case "switch_device":
      return "Disconnected (switched to another lamp)";
    case "closed":
      return "Connection closed by the app";
    case "connect_timeout":
      return "Couldn't connect: no answer in time";
    case "hello_timeout":
      return "Connected, but the lamp never finished the handshake";
    case "request_timeout":
      return "The lamp stopped answering (a request timed out)";
    case "liveness_check":
      return "The link was dead when the app came back";
    case "idle_check":
      return "The lamp stopped answering";
    case "reply_watchdog":
      return "The lamp stopped answering while in use";
    case "expect_restart":
      return "Dropped for the lamp's restart (update)";
    case "taken_over":
      return "Another client took over the connection";
    case "server_closed":
      return reconnect ? "The lamp closed the connection" : "The lamp closed the connection before it was ready";
    case "network":
      return reconnect ? "Connection lost" : "Connection lost while connecting";
    case "refused":
      return "Couldn't connect: refused or unreachable";
  }
}

/** "1.2 s" / "4 min" / "3 h 5 min". */
export function durationLabel(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 90) return `${Math.round(s)} s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}

/** Who closed it, in words. */
export function closedByLabel(info: Pick<SocketCloseInfo, "closedBy" | "cause">): string {
  if (info.closedBy === "app") return `closed by the app (${info.cause.replace(/_/g, " ")})`;
  if (info.cause === "network") return "closed by the network or the lamp (no close frame)";
  return "closed by the lamp";
}

/** The detail parts: code, who, timeout, uptime, last sends, in flight, buffer, next. */
export function closeDetailParts(info: SocketCloseInfo): string[] {
  const parts: string[] = [];
  if (info.code !== null) {
    const clean = info.wasClean === null ? "" : info.wasClean ? ", clean" : ", not clean";
    parts.push(`Code ${info.code}${info.reason ? ` "${info.reason}"` : ""}${clean}`);
  } else {
    parts.push("No close code (dropped by the app)");
  }
  parts.push(closedByLabel(info));
  if (info.timeout === "reply_watchdog") parts.push(`reply watchdog: ${info.timeoutDetail ?? "no reply"}`);
  else if (info.timeout) parts.push(`${info.timeout} timeout${info.timeoutDetail ? ` (${info.timeoutDetail})` : ""}`);
  if (info.deviceReason) parts.push(`Lamp says: ${info.deviceReason}`);
  parts.push(info.sessionMs !== null ? `Up ${durationLabel(info.sessionMs)}` : `No session (socket ${durationLabel(info.socketMs)})`);
  if (info.recent.length) parts.push(`Last sent: ${info.recent.map((r) => `${r.type} ${durationLabel(r.agoMs)} before`).join(", ")}`);
  if (info.inFlight.length) parts.push(`Awaiting: ${info.inFlight.join(", ")}`);
  if (info.bufferedAmount !== null && info.bufferedAmount > 0) parts.push(`${info.bufferedAmount} B unsent`);
  parts.push(nextLabel(info));
  return parts;
}

/** What the client did next. */
export function nextLabel(info: Pick<SocketCloseInfo, "attempt" | "retryInMs" | "stopped">): string {
  const att = info.attempt > 0 ? `Attempt ${info.attempt}, ` : "";
  if (info.stopped === "cert_trust") {
    return info.retryInMs !== null
      ? `${att}gave up (certificate?); slow retry in ${durationLabel(info.retryInMs)}`
      : `${att}gave up (certificate needs trusting)`;
  }
  if (info.retryInMs !== null) return `${att}retrying in ${durationLabel(info.retryInMs)}`;
  if (info.stopped === "taken_over") return `${att}not retrying (taken over)`;
  return `${att}not retrying`;
}

/** One line for the app log. */
export function closeSummary(info: SocketCloseInfo): string {
  return `${closeTitle(info)}: ${closeDetailParts(info).join("; ")}`;
}

/** Flat fields for the app log's `data` (strings / numbers / booleans only). */
export function closeLogData(info: SocketCloseInfo): Record<string, string | number | boolean> {
  const d: Record<string, string | number | boolean> = {
    code: info.code ?? -1,
    reason: info.reason,
    clean: info.wasClean ?? false,
    closedBy: info.closedBy,
    cause: info.cause,
    phase: info.phase,
    socketMs: Math.round(info.socketMs),
    attempt: info.attempt,
    recent: info.recent.map((r) => `${r.type}@-${Math.round(r.agoMs)}ms`).join(","),
    inFlight: info.inFlight.join(","),
    next: info.retryInMs !== null ? `retry ${Math.round(info.retryInMs)}ms` : `stop:${info.stopped ?? "none"}`,
  };
  if (info.timeout) d["timeout"] = info.timeoutDetail ? `${info.timeout}:${info.timeoutDetail}` : info.timeout;
  if (info.sessionMs !== null) d["sessionMs"] = Math.round(info.sessionMs);
  if (info.bufferedAmount !== null) d["buffered"] = info.bufferedAmount;
  if (info.transport) d["transport"] = info.transport;
  if (info.deviceReason) d["deviceReason"] = info.deviceReason;
  return d;
}

/** Same kind of close (for coalescing repeats): same cause, same code, same phase. */
export function closeSignature(info: Pick<SocketCloseInfo, "cause" | "code" | "phase">): string {
  return `${info.cause}|${info.code ?? "-"}|${info.phase}`;
}
