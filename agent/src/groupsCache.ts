/**
 * The host's copy of each fixture's LED groups (docs/design/led-groups.md §2.7, D-707):
 * `groups-cache.json` in the hub config directory, keyed by device id (MAC). Written
 * whenever this host reads or writes a fixture's groups; read for mesh members the host
 * isn't connected to (the gateway relays no bulk reads), so a group effect deployed
 * through a mesh still links each member's own groups. A member's stale copy is caught on
 * the device (its groups_hash differs: `stale_module`) and reported.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

import type { LedGroupsDoc } from "../../web/src/geom/ledGroups";
import { nodeOfMac } from "./meshDeploy";

export interface CachedGroups {
  /** The fixture's name when it was seen. */
  name?: string;
  mapId: string;
  ledCount: number;
  /** The device's groups_hash (0 = no groups). */
  groupsHash: number;
  groups: LedGroupsDoc;
  /** ISO time this host last saw them on the device. */
  seenAt: string;
}

export function groupsCachePath(): string {
  const dir = process.env["SPLANC_CONFIG_DIR"] ?? join(homedir(), ".config", "splanc");
  return join(dir, "groups-cache.json");
}

export class GroupsCache {
  private entries: Record<string, CachedGroups>;

  /** `path` null: in memory only (the single-player bridge, tests). */
  constructor(private readonly path: string | null = groupsCachePath()) {
    this.entries = {};
    if (path) {
      try {
        this.entries = JSON.parse(readFileSync(path, "utf8")) as Record<string, CachedGroups>;
      } catch {
        this.entries = {};
      }
    }
  }

  get(id: string): CachedGroups | undefined {
    return this.entries[id.toUpperCase()];
  }

  /** The entry of the fixture whose mesh node id is `node` (the low 16 bits of its MAC,
   * as the firmware derives it: meshDeploy.ts nodeOfMac). */
  byNode(node: number): { id: string; entry: CachedGroups } | undefined {
    for (const [id, entry] of Object.entries(this.entries)) if (nodeOfMac(id) === node) return { id, entry };
    return undefined;
  }

  put(id: string, e: Omit<CachedGroups, "seenAt"> & { seenAt?: string }): void {
    this.entries[id.toUpperCase()] = { ...e, seenAt: e.seenAt ?? new Date().toISOString() };
    this.save();
  }

  delete(id: string): void {
    delete this.entries[id.toUpperCase()];
    this.save();
  }

  private save(): void {
    if (!this.path) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const tmp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.entries, null, 2) + "\n");
      renameSync(tmp, this.path);
    } catch {
      // a read-only config dir: the cache stays in memory
    }
  }
}
