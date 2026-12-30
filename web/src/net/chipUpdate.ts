/** An ESP32-P4 lamp that updates its Wi-Fi chip by itself is off the network (Wi-Fi and
 * Bluetooth) for a minute or two. It can't say so then, but the Welcome before it had
 * "fe_update" among its features. This remembers that, so that the device list doesn't call
 * such a lamp unreachable. Older firmware never sends the flag: nothing changes for it. */

import { normalizeMac } from "./discovery";

/** After this long away the lamp is a lost one like any other. */
export const CHIP_UPDATE_MAX_MS = 5 * 60_000;
/** The lamp must have been heard this recently before it went away: a flag from longer ago
 * says nothing about now. (The prober asks at most every 10 minutes.) */
export const FLAG_FRESH_MS = 12 * 60_000;
/** A dropped connection is mostly a blip; the update takes longer than this. */
export const DROP_SETTLE_MS = 15_000;

interface Due {
  /** Last heard from, with the flag. */
  seenAt: number;
  /** From when to when the list says it. */
  from?: number;
  until?: number;
}

class ChipUpdates {
  private due = new Map<string, Due>();
  private listeners = new Set<() => void>();

  /** The lamp was heard from just now: its Welcome. */
  seen(w: { mac?: string; features?: string[] } | null | undefined): void {
    const mac = normalizeMac(w?.mac);
    if (!mac) return;
    const was = this.due.get(mac);
    if (w?.features?.includes("fe_update")) this.due.set(mac, { seenAt: Date.now() });
    else this.due.delete(mac);
    if (was?.from !== undefined) this.emit();
  }

  /** The lamp didn't answer, or its connection dropped (then say so only after `settleMs`). */
  lost(mac: string | undefined, settleMs = 0): void {
    const d = this.due.get(normalizeMac(mac));
    if (!d || d.from !== undefined) return;
    const now = Date.now();
    if (now - d.seenAt > FLAG_FRESH_MS) return;
    d.from = now + settleMs;
    d.until = now + CHIP_UPDATE_MAX_MS;
    if (settleMs > 0) setTimeout(() => this.emit(), settleMs);
    else this.emit();
    setTimeout(() => this.emit(), CHIP_UPDATE_MAX_MS);
  }

  /** Away, and most likely because it updates its Wi-Fi chip. */
  updating(mac: string | undefined): boolean {
    const d = this.due.get(normalizeMac(mac));
    const now = Date.now();
    return d?.from !== undefined && d.until !== undefined && now >= d.from && now < d.until;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

export const chipUpdates = new ChipUpdates();

export const CHIP_UPDATING_TEXT = "Updating its Wi-Fi chip, back in a minute or two";
