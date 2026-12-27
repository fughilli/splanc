/**
 * An ESP32-P4 lamp has a tracker set up but no memory to run it with the rest of its settings
 * (feature "tracker_off", firmware/p4/tracker/tracker_start.h): the lamp left it off. Lamps
 * without a tracker never say so. The app says what to do instead of failing quietly.
 *
 * Pure.
 */

import type { LampNote } from "./safeStart";

export function trackerOffNote(w: { features?: string[] } | null | undefined): LampNote | null {
  if (!(w?.features ?? []).includes("tracker_off")) return null;
  return {
    title: "The tracker is off",
    body:
      "This lamp can't run it with its current LED count and Ethernet setting. " +
      "Turn off Ethernet or use fewer LEDs, then restart the lamp.",
    action: { label: "Check hardware settings", hash: "#/settings/hardware" },
  };
}
