/**
 * How full a lamp's own storage is, app side (firmware feature "storage", get_storage /
 * storage_info). The lamp keeps its map, saved effects, keypoints, groups and settings in
 * a small filesystem. The device card shows one plain line about it and warns only when
 * saving something new is about to stop working: the owner wants nobody bothered with
 * implementation limits otherwise.
 */

import type { StorageInfoMessage } from "./proto";

/** Whether the lamp reports its storage. */
export function deviceHasStorage(w: { features?: string[] } | null | undefined): boolean {
  return (w?.features ?? []).includes("storage");
}

/** Room left (bytes) below which the card warns: about five saved effects on a C6. */
export const STORAGE_WARN_ROOM = 24 * 1024;

export interface StorageNote {
  tone: "warn";
  title: string;
  body: string;
}

export interface StorageSummary {
  /** The device card's value, e.g. "41% full". */
  text: string;
  /** How full the space for saved things is, 0..1 (the reserve kept for the map excluded). */
  fraction: number;
  /** Set only when saving new effects or keypoints is about to stop working. */
  note: StorageNote | null;
}

/**
 * The card's line for a storage_info reply, or null when the lamp has not measured its
 * storage (no filesystem). The percentage is of the space saved things can use: the lamp
 * keeps `reserveBytes` free for replacing its map and refuses a save that would eat into
 * it, so 100% here is exactly "nothing more can be saved".
 */
export function storageSummary(m: Partial<StorageInfoMessage> | null | undefined): StorageSummary | null {
  const total = m?.totalBytes ?? 0;
  if (total <= 0) return null;
  const used = Math.max(0, m?.usedBytes ?? 0);
  const usable = Math.max(1, total - (m?.reserveBytes ?? 0));
  const fraction = Math.min(1, used / usable);
  const room = usable - used;
  const pct = Math.min(100, Math.round(fraction * 100));
  // Never claim "100% full" while a little room is left, nor "0%" with anything stored.
  const shown = room > 0 ? Math.min(pct, 99) : 100;
  const text = shown === 0 && used > 0 ? "Almost empty" : `${shown}% full`;
  let note: StorageNote | null = null;
  if (room <= 0) {
    note = {
      tone: "warn",
      title: "Storage full",
      body: "This lamp can't save new effects or keypoints until you delete some you no longer use.",
    };
  } else if (room < STORAGE_WARN_ROOM) {
    note = {
      tone: "warn",
      title: "Storage almost full",
      body: "There's room for only a few more saved effects or keypoints. Delete ones you no longer use to make room.",
    };
  }
  return { text, fraction, note };
}
