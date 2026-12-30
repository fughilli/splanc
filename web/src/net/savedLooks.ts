/**
 * The looks (keypoints) stored on a lamp, by effect, and removing the ones nothing here
 * uses (firmware feature "look_cleanup": get_saved_looks / remove_saved_looks). A lamp
 * keeps a look until someone deletes it, also when the effect itself is long gone from
 * every library, and it only remembers the effect by a hash of its id. So the app compares
 * that with the effects it knows; the rest is "Unknown effect" with the looks' names.
 */

import { fnv1a32 } from "./ledGroupsWire";
import { looksCleanUp } from "./meshResend";

/** proto SavedLookSet as decoded (proto3 leaves defaults out). */
export interface SavedLookSetMessage {
  key?: number;
  count?: number;
  looks?: string[];
  inUse?: boolean;
}

/** proto SavedLooks as decoded. */
export interface SavedLooksMessage {
  type: "saved_looks";
  sets?: SavedLookSetMessage[];
  next?: number;
  totalSets?: number;
  totalLooks?: number;
  removed?: number;
  remaining?: number;
}

export interface SavedLookSet {
  key: number;
  count: number;
  /** The first few names only. */
  looks: string[];
  inUse: boolean;
}

/** What this needs from a client (net/client.ts). */
export interface SavedLooksClient {
  getSavedLooks(after: number): Promise<SavedLooksMessage>;
  removeSavedLooks(keys: number[]): Promise<SavedLooksMessage>;
  readonly welcome: { features?: string[] } | null;
}

/** The most effects one remove_saved_looks may name. */
export const REMOVE_KEYS_MAX = 16;

/** Between a lamp's answer and the next removal: time for the lamp to catch up on what
 * else it was sent meanwhile. */
export const REMOVE_PAUSE_MS = 1000;

/** The save was refused because the lamp has no room for another look. */
export const NO_ROOM_CODE = "keypoint_no_space";

export function deviceHasLookCleanup(w: { features?: string[] } | null | undefined): boolean {
  return (w?.features ?? []).includes("look_cleanup");
}

/** How a lamp remembers an effect id. */
export function lookKey(effectId: string): number {
  return fnv1a32(new TextEncoder().encode(effectId));
}

/** Every effect with looks on the lamp, all pages. */
export async function readSavedLooks(c: SavedLooksClient): Promise<SavedLookSet[]> {
  const out: SavedLookSet[] = [];
  let after = 0;
  for (;;) {
    const m = await c.getSavedLooks(after);
    for (const s of m.sets ?? []) {
      out.push({ key: s.key ?? 0, count: s.count ?? 0, looks: s.looks ?? [], inUse: s.inUse ?? false });
    }
    const next = m.next ?? 0;
    if (next === 0) return out;
    if (next <= after) throw new Error("the lamp's list of saved looks doesn't end");
    after = next;
  }
}

/** The sets that may be offered for removal: not in use on the lamp, and of no effect this
 * app knows. */
export function unknownLooks(sets: SavedLookSet[], knownEffectIds: Iterable<string>): SavedLookSet[] {
  const known = new Set([...knownEffectIds].map(lookKey));
  return sets.filter((s) => s.count > 0 && !s.inUse && !known.has(s.key));
}

export function countLooks(sets: SavedLookSet[]): number {
  return sets.reduce((n, s) => n + s.count, 0);
}

export function looksText(n: number): string {
  return n === 1 ? "1 look" : `${n} looks`;
}

/** "3 looks: Warm, Dim, Party"; "7 looks: Warm, Dim, Party and 4 more". */
export function lookSetText(s: SavedLookSet): string {
  const more = s.count - s.looks.length;
  const names = s.looks.join(", ");
  if (!names) return looksText(s.count);
  return `${looksText(s.count)}: ${names}${more > 0 ? ` and ${more} more` : ""}`;
}

/**
 * Removes the looks of these effects. The lamp removes a few per request, so each request is
 * repeated until none are left, with a pause in between; repeating one whose reply got lost is
 * safe. `left` > 0: the lamp stopped getting anywhere. `onProgress` gets the number removed so
 * far (a full lamp takes a few minutes).
 */
export async function removeLooks(
  c: SavedLooksClient,
  keys: number[],
  onProgress?: (removed: number) => void,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<{ removed: number; left: number }> {
  let removed = 0;
  let left = 0;
  let first = true;
  const over = looksCleanUp.begin();
  try {
    for (let i = 0; i < keys.length; i += REMOVE_KEYS_MAX) {
      const part = keys.slice(i, i + REMOVE_KEYS_MAX);
      for (;;) {
        if (!first) await pause(REMOVE_PAUSE_MS);
        first = false;
        const m = await c.removeSavedLooks(part);
        removed += m.removed ?? 0;
        onProgress?.(removed);
        const remaining = m.remaining ?? 0;
        if (remaining === 0) break;
        if ((m.removed ?? 0) === 0) {
          left += remaining;
          break;
        }
      }
    }
  } finally {
    over();
  }
  return { removed, left };
}
