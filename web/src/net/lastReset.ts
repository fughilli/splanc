/**
 * "This lamp restarted N min ago because …" (welcome.uptime_s + welcome.last_reset).
 *
 * A lamp that crashes (a firmware fault, a hang the watchdog caught, a supply dip)
 * reboots in a few seconds and the app simply reconnects, so the owner only saw the
 * connection drop and never learned why. The welcome now says how long the lamp has
 * been up and why it last restarted; on every (re)connection the app tells the owner
 * once per boot when that restart was not a normal one (or, after a drop it just saw,
 * any restart), and the device sheet shows it.
 *
 * Pure: the caller passes the welcome, the time and the set of boots already told.
 */

export type LastResetKind =
  | "unknown"
  | "power_on"
  | "software"
  | "crash"
  | "watchdog"
  | "brownout"
  | "external"
  | "deep_sleep";

const KINDS: readonly LastResetKind[] = [
  "unknown",
  "power_on",
  "software",
  "crash",
  "watchdog",
  "brownout",
  "external",
  "deep_sleep",
];

/** The welcome fields this reads (absent on older firmware). */
export interface BootFields {
  mac?: string;
  uptimeS?: number;
  /** proto LastReset as protobuf JSON gives it ("LAST_RESET_CRASH") or its number. */
  lastReset?: string | number;
}

export interface BootInfo {
  kind: LastResetKind;
  uptimeS: number;
  /** When the lamp booted (ms, this phone's clock), from the uptime. */
  bootedAtMs: number;
}

/** The welcome's boot info, or null from firmware that doesn't report it. */
export function bootInfo(w: BootFields | null | undefined, nowMs: number): BootInfo | null {
  if (!w) return null;
  const raw = w.lastReset;
  let kind: LastResetKind = "unknown";
  if (typeof raw === "number") kind = KINDS[raw] ?? "unknown";
  else if (typeof raw === "string") {
    const k = raw.replace(/^LAST_RESET_/, "").toLowerCase() as LastResetKind;
    kind = KINDS.includes(k) ? k : "unknown";
  }
  const up = typeof w.uptimeS === "number" && Number.isFinite(w.uptimeS) ? Math.max(0, w.uptimeS) : 0;
  if (kind === "unknown" && up === 0) return null; // older firmware
  return { kind, uptimeS: up, bootedAtMs: nowMs - up * 1000 };
}

/** A restart the owner should hear about without asking: the lamp went down on its own. */
export function abnormal(kind: LastResetKind): boolean {
  return kind === "crash" || kind === "watchdog" || kind === "brownout";
}

/** Why, in words (after "because"). */
export function resetCause(kind: LastResetKind): string {
  switch (kind) {
    case "power_on":
      return "its power was off (unplugged or a power cut)";
    case "software":
      return "it was told to (a firmware update or a settings change)";
    case "crash":
      return "its firmware crashed";
    case "watchdog":
      return "its firmware stopped responding and the watchdog restarted it";
    case "brownout":
      return "its supply voltage dipped (a weak power supply or a long, thin cable)";
    case "external":
      return "its reset button or USB cable reset it";
    case "deep_sleep":
      return "it woke from sleep";
    default:
      return "of something it couldn't tell";
  }
}

export function agoLabel(s: number): string {
  if (s < 90) return `${Math.max(1, Math.round(s))} s`;
  if (s < 90 * 60) return `${Math.round(s / 60)} min`;
  if (s < 36 * 3600) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} days`;
}

/** The device sheet's rows: ["Running for", "3 h"] and, when the lamp says why,
 * ["Last restart", "firmware crash"]. Two short rows, so neither wraps on a phone. */
export function uptimeRows(b: BootInfo): [string, string][] {
  const rows: [string, string][] = [["Running for", agoLabel(b.uptimeS)]];
  if (b.kind !== "unknown") rows.push(["Last restart", resetShort(b.kind)]);
  return rows;
}

function resetShort(kind: LastResetKind): string {
  switch (kind) {
    case "power_on":
      return "power on";
    case "software":
      return "update or settings";
    case "crash":
      return "firmware crash";
    case "watchdog":
      return "firmware hang";
    case "brownout":
      return "power dip";
    case "external":
      return "reset button";
    case "deep_sleep":
      return "woke from sleep";
    default:
      return "unknown";
  }
}

/** Only recent restarts are news: an hour-old crash on first connect still is. */
export const RESTART_NEWS_S = 60 * 60;

/** Boots already told about (per lamp MAC, boot time to the nearest 30 s, so the
 * same boot seen again with clock jitter is not told twice). */
export class RestartNotices {
  private readonly told = new Set<string>();

  /**
   * The notice to show for this welcome, or null. `name` is the lamp's display name;
   * `droppedAtMs` is when this app lost its connection to the lamp (a reconnect), or
   * null on a first connection.
   */
  notice(name: string, w: BootFields | null | undefined, nowMs: number, droppedAtMs: number | null): string | null {
    const b = bootInfo(w, nowMs);
    if (!b || b.uptimeS > RESTART_NEWS_S) return null;
    // A reconnect to a lamp that booted after the drop (with a few seconds' slack for
    // the drop being noticed late): it restarted under us, whatever the reason.
    const restartedUnderUs = droppedAtMs !== null && b.bootedAtMs >= droppedAtMs - 15_000;
    if (!restartedUnderUs && !abnormal(b.kind)) return null;
    const key = `${w?.mac ?? ""}@${Math.round(b.bootedAtMs / 30_000)}`;
    if (this.told.has(key)) return null;
    this.told.add(key);
    return `${name} restarted ${agoLabel(b.uptimeS)} ago because ${resetCause(b.kind)}.`;
  }
}
