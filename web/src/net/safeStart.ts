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
  safeStart?: { reason?: string | number; off?: string[]; failedStarts?: number } | null;
}

export interface SafeStartNote {
  title: string;
  body: string;
  /** Where the setting that is most likely to blame lives. */
  action: { label: string; hash: string };
}

/** What is off, in words. A word this app doesn't know is left out. */
const OFF: Record<string, string> = {
  leds: "all but the first LEDs",
  led_pins: "your LED pins",
  ethernet: "Ethernet",
  network_outputs: "the network outputs",
  tracker: "the hand tracker",
  driver: "the sensor driver",
  effect: "the saved effect",
};

function list(words: string[]): string {
  if (words.length < 2) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** What to tell the owner, or null for a lamp that started normally (or older firmware). */
export function safeStartNote(w: SafeStartFields | null | undefined): SafeStartNote | null {
  const s = w?.safeStart;
  if (!s) return null;
  const why =
    s.reason === 1 || s.reason === "NO_FRONT_END"
      ? "With its saved settings this lamp couldn't be reached"
      : s.reason === 2 || s.reason === "CRASH_LOOP"
        ? "With its saved settings this lamp kept crashing"
        : "This lamp couldn't start with its saved settings";
  const off = s.off ?? [];
  const words = off.map((x) => OFF[x]).filter((x): x is string => x !== undefined);
  const kept = words.length > 0 ? ` Off for now: ${list(words)}.` : "";
  // The hardware settings are behind every lock-out we know; without one of them left off, the
  // effect or the driver is what remains.
  const hardware = off.length === 0 || off.some((x) => x !== "effect" && x !== "driver");
  return {
    title: "Started with safe settings",
    body:
      `${why}, so it started without some of them.${kept} Nothing was deleted. ` +
      "Correct the setting you changed last, and the lamp restarts normally.",
    action: hardware
      ? { label: "Check hardware settings", hash: "#/settings/hardware" }
      : { label: "Choose another effect", hash: "#/effects" },
  };
}
