/**
 * LED groups on the wire (docs/design/led-groups.md §2.5): the exact `LedGroups`
 * bytes a host sends in submit_groups, and their FNV-1a 32 `groups_hash`.
 *
 * The device hashes the bytes it receives, verbatim. A host computes the hash from
 * the bytes it encodes here; after a pull it must use the hash the device reports
 * (StoredMapChunk.groupsHash), never one recomputed from a decode + re-encode.
 */

import { create, toBinary } from "@bufbuild/protobuf";
import { LedGroupSchema, LedGroupsSchema } from "../gen/ledmapper_pb";
import type { LedGroups } from "./proto";

/** FNV-1a 32 (offset 0x811c9dc5, prime 0x01000193), as `Program::layout_hash`. */
export function fnv1a32(b: Uint8Array): number {
  let h = 0x811c9dc5;
  for (const x of b) {
    h ^= x;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** `g` encoded as a `LedGroups` message: the bytes submit_groups carries. */
export function encodeLedGroups(g: LedGroups): Uint8Array {
  return toBinary(
    LedGroupsSchema,
    create(LedGroupsSchema, {
      mapId: g.mapId,
      groups: g.groups.map((x) =>
        create(LedGroupSchema, { path: x.path, ranges: [...x.ranges], color: (x.color ?? 0) >>> 0 }),
      ),
    }),
  );
}

/** The `groups_hash` of `g` as this host encodes it. */
export function groupsHash(g: LedGroups): number {
  return fnv1a32(encodeLedGroups(g));
}
