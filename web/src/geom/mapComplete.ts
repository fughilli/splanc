/**
 * Is a map whole: does it list every one of its `ledCount` LEDs?
 *
 * A lamp lists each LED of its map either with a position (`leds`) or as
 * `unmapped`, and so does the solver (every id below `ledCount` is placed or
 * unmapped). Lamps up to firmware 1.19.6 rebuild the map they hand out from
 * what they drive at this start, so when the map is longer than that (the LED
 * count was lowered after mapping, a safe start) they name the full
 * `ledCount` but list only the first LEDs. Such a copy must never be stored
 * as the map, nor sent back to a lamp: it would replace the full map there.
 *
 * Pure: used by the library import, the device map card, "Send to device"
 * and the supplementary scan.
 */

/** The fields this needs (OutputMap, or its plain-object shape). */
export interface MapLike {
  ledCount: number;
  leds: readonly { id: number }[];
  unmapped?: readonly number[];
}

/** Distinct LED ids below `ledCount` the map lists (with a position or as unmapped). */
export function listedLeds(map: MapLike): number {
  const n = map.ledCount | 0;
  const seen = new Set<number>();
  for (const l of map.leds) if (l.id >= 0 && l.id < n) seen.add(l.id);
  for (const id of map.unmapped ?? []) if (id >= 0 && id < n) seen.add(id);
  return seen.size;
}

/** True when the map names more LEDs than it lists: part of it is missing. */
export function isPartialMap(map: MapLike | null | undefined): boolean {
  if (!map) return false;
  return (map.ledCount | 0) > 0 && listedLeds(map) < (map.ledCount | 0);
}

/** Shown wherever a partial map from a lamp is viewed. */
export const PARTIAL_MAP_TEXT = "Part of this map couldn't be loaded from the lamp.";

/** Why a partial map isn't saved to the library. */
export const PARTIAL_MAP_SAVE_TEXT = `${PARTIAL_MAP_TEXT} It isn't saved to your library, so it can't replace the map on a lamp.`;

/** Why a partial map isn't sent to a lamp. */
export const PARTIAL_MAP_SEND_TEXT =
  "Part of this map is missing, so it isn't sent: it would replace the full map on the lamp. " +
  "Delete this copy, then save the map from the lamp again.";

/** Why groups made on a partial map aren't sent to a lamp. */
export const PARTIAL_MAP_GROUPS_TEXT = "Part of this map is missing, so its groups aren't sent: they would replace the lamp's groups.";

/** Thrown by the library import for a partial map. */
export class PartialMapError extends Error {
  constructor() {
    super(PARTIAL_MAP_SAVE_TEXT);
    this.name = "PartialMapError";
  }
}
