/**
 * The host's copy of each device's LED groups (docs/design/led-groups.md §2.7,
 * D-707): what the last pull from, or push to, a device left there. Group-effect
 * deploys read it for mesh members this host is not connected to (the gateway
 * does not relay bulk reads). The agent keeps the same cache as groups-cache.json.
 *
 * IndexedDB store `device_groups`, keyed by device id (its MAC). It lives in its
 * own small database so adding it does not bump the shared `ledmapper` schema
 * version (mapStore / effectStore must open that at the same version).
 */

import type { LedGroupsDoc } from "../geom/ledGroups";
import type { MappingBundle } from "../net/proto";

export interface DeviceGroupsRecord {
  /** The device id (MAC). */
  deviceId: string;
  /** The map the groups were stored against. */
  mapId: string;
  ledCount: number;
  /** The device-reported groups_hash (0 = the device holds no groups). */
  groupsHash: number;
  groups: LedGroupsDoc;
  /** ISO time of the pull / push that wrote it. */
  seenAt: string;
}

const DB_NAME = "ledmapper_groups";
const DB_VERSION = 1;
const STORE = "device_groups";

/** The record a successful pull (pullStoredMap) leaves: the bundle's groups and the
 * device's own hash. A bundle without groups records an empty document, hash 0. */
export function recordFromPull(
  deviceId: string,
  bundle: MappingBundle & { groupsHash: number },
  now: Date = new Date(),
): DeviceGroupsRecord {
  const mapId = bundle.map?.mapId ?? "";
  const g = bundle.groups;
  return {
    deviceId,
    mapId,
    ledCount: bundle.map?.ledCount ?? 0,
    groupsHash: g && g.groups.length > 0 ? bundle.groupsHash : 0,
    groups: g ? { mapId: g.mapId, groups: g.groups.map((x) => ({ ...x, ranges: [...x.ranges] })) } : { mapId, groups: [] },
    seenAt: now.toISOString(),
  };
}

class DeviceGroupsStore {
  private dbp: Promise<IDBDatabase> | null = null;

  private db(): Promise<IDBDatabase> {
    if (this.dbp === null) {
      this.dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "deviceId" });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return this.dbp;
  }

  private async run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.db();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction([STORE], mode);
      const r = fn(tx.objectStore(STORE));
      let result: T;
      r.onsuccess = () => (result = r.result);
      r.onerror = () => reject(r.error);
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  /** The cached groups of `deviceId`, if this host has seen them. */
  async get(deviceId: string): Promise<DeviceGroupsRecord | undefined> {
    return this.run("readonly", (s) => s.get(deviceId) as IDBRequest<DeviceGroupsRecord | undefined>);
  }

  /** Record what a successful pull or push left on the device. */
  async put(rec: DeviceGroupsRecord): Promise<void> {
    await this.run("readwrite", (s) => s.put(rec));
  }

  async delete(deviceId: string): Promise<void> {
    await this.run("readwrite", (s) => s.delete(deviceId));
  }

  async list(): Promise<DeviceGroupsRecord[]> {
    return this.run("readonly", (s) => s.getAll() as IDBRequest<DeviceGroupsRecord[]>);
  }
}

export const deviceGroups = new DeviceGroupsStore();
