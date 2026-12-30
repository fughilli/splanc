/**
 * A lamp in a safe start (docs/design/safe-start.md): it couldn't start with its saved
 * settings several times in a row, so it started with small, known-good ones instead. Its
 * welcome says why and what is off. The settings are kept, and changing the one that is to
 * blame makes the lamp restart normally, so the app says what happened and leads there.
 *
 * Pure.
 */

/** The welcome's safe_start as protobuf JSON (or a decoded message) gives it. */
export interface SafeStartFields {
  safeStart?: { reason?: string | number; off?: string[]; failedStarts?: number; waitingForUpdate?: boolean } | null;
}

export interface LampNote {
  title: string;
  body: string;
  /** Where the setting that is most likely to blame lives; no hash: the firmware update. */
  action: { label: string; hash: string | null };
}

/** The error code of a lamp that takes nothing but an update (a P4's bare start, #2435). */
export const WAITING_ERROR = "bare_start";
export const WAITING_TEXT = "This lamp couldn't start normally and is waiting for an update.";

/** It couldn't start normally, even without its settings: it answers hello, its update status
 * and an update, and refuses everything else with WAITING_ERROR. */
export function waitsForUpdate(w: unknown): boolean {
  return (w as SafeStartFields | null | undefined)?.safeStart?.waitingForUpdate === true;
}

/** The welcome as the app goes by it: a waiting lamp keeps only the features its update needs,
 * so nothing offers or asks for what it would refuse. */
export function usableWelcome<W extends { features?: string[] }>(w: W): W {
  if (!waitsForUpdate(w)) return w;
  return { ...w, features: (w.features ?? []).filter((f) => /^ota/.test(f) || f === "tls_rx16k") };
}

/** What is switched off, in words. The LEDs and their pins are said in lightsNow(). */
const OFF: Record<string, string> = {
  ethernet: "Ethernet",
  network_outputs: "the network outputs",
  tracker: "the tracker",
  driver: "the sensor driver",
  effect: "your saved effect",
};

function list(words: string[]): string {
  if (words.length < 2) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** How the LEDs run, when that differs from the settings. */
function lightsNow(off: string[]): string {
  const pins = off.includes("led_pins");
  if (off.includes("leds")) return `only the first LEDs light up${pins ? ", on the standard pins" : ""}`;
  return pins ? "the LEDs use the standard pins" : "";
}

/** " For now ...", from what the lamp says is off and nothing else; a word this app doesn't
 * know is left out. */
function forNow(off: string[]): string {
  const known = off.filter((x) => OFF[x] !== undefined);
  const plural = known.length > 1 || known[0] === "network_outputs";
  const switched = known.length > 0 ? `${list(known.map((x) => OFF[x] ?? ""))} ${plural ? "are" : "is"} off` : "";
  const parts = [lightsNow(off), switched].filter((x) => x !== "");
  return parts.length > 0 ? ` For now ${parts.join(", and ")}.` : "";
}

/** What to tell the owner, or null for a lamp that started normally (or older firmware). */
export function safeStartNote(w: SafeStartFields | null | undefined): LampNote | null {
  const s = w?.safeStart;
  if (!s) return null;
  if (s.waitingForUpdate) return { title: "Waiting for an update", body: WAITING_TEXT, action: { label: "Update", hash: null } };
  const why =
    s.reason === 1 || s.reason === "NO_FRONT_END"
      ? "With its saved settings this lamp couldn't be reached"
      : s.reason === 2 || s.reason === "CRASH_LOOP"
        ? "With its saved settings this lamp kept crashing"
        : "This lamp couldn't start with its saved settings";
  const off = s.off ?? [];
  // The hardware settings are behind every lock-out we know; without one of them left off, the
  // effect or the driver is what remains.
  const hardware = off.length === 0 || off.some((x) => x !== "effect" && x !== "driver");
  return {
    title: "Started with safe settings",
    body:
      `${why}, so it started without some of them.${forNow(off)} Nothing was deleted. ` +
      "Correct the setting you changed last, and the lamp restarts normally.",
    action: hardware
      ? { label: "Check hardware settings", hash: "#/settings/hardware" }
      : { label: "Choose another effect", hash: "#/effects" },
  };
}
