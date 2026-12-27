/**
 * MapStore (design doc §5 / §7.5) — the map library, IndexedDB-backed.
 *
 * Two object stores in one DB (`ledmapper`):
 *   - `maps_index`   → StoredMapSummary (the browser list; no heavy payload)
 *   - `maps_payload` → { map, topology, groups? } keyed by id (lazy-loaded on open)
 *
 * Screens depend on this interface, never on IndexedDB directly, so the engine
 * can change later (OPFS/export sync) without touching the UI.
 */

import type { CaptureProfileFlat, ImuCalibrationRecord } from "../capture/captureProfile";
import { isPartialMap, PartialMapError } from "../geom/mapComplete";
import type { DetectionRecord, ImuSample, OutputMap, Topology } from "@ledmapper/protocol";
import { decodeMappingBundle, encodeMappingBundle, type MappingBundle } from "../net/proto";
import type { LedGroupsDoc } from "../geom/ledGroups";
import {
  base64ToBytes,
  bytesToBase64,
  decodeLibraryBundle,
  encodeLibraryBundle,
  planImport,
  type ConflictMode,
  type LibraryBundleEntry,
} from "./mapBundle";
import { validateMesh, type MeshOverlay } from "../geom/mesh";
import { MapView } from "../ui/mapview";

/**
 * The raw observations behind a captured map (FUG-112). Persisted so a later
 * "supplemental capture" can accumulate its measurements with these and
 * re-solve the map's low-confidence LEDs jointly (geom/fuseMaps). After a
 * supplement is accepted this holds every session concatenated on ONE
 * monotonic timeline (fuseMaps.concatObservations), so it stays a valid solver
 * input. Only maps that carry this can be supplemented.
 */
export interface CaptureObservations {
  detections: DetectionRecord[];
  imu: ImuSample[];
  ledCount: number;
}

/** Denormalized summary for the browser list (design doc §5.2). */
export interface StoredMapSummary {
  id: string;
  name: string;
  description: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  source: "capture" | "pull" | "import";
  ledCount: number;
  units: "meters";
  frame: OutputMap["frame"];
  rmsReprojPx: number;
  hasTopology: boolean;
  deviceMapId?: string;
  /** The OutputMap's own map_id (kept through a push: the device reports it back
   * in its stored-map header, so the Maps tab can tell a device's map is already
   * here). Absent on summaries written before it was stamped; findByMapId
   * backfills those from the payload. */
  mapId?: string;
  /** Optional folder for organizing the library; "" / absent = ungrouped. */
  folder?: string;
  /** True when the payload carries the raw capture observations, so a
   * supplemental capture can fuse into this map (FUG-112). */
  supplementable?: boolean;
  /** The capture parameters that produced this map (sensor-core.md §7.5). */
  captureProfile?: CaptureProfileFlat;
  /** The fixture IMU's extrinsic calibration against this map (§7). */
  imuCalibration?: ImuCalibrationRecord;
  /** Number of LED groups on the map (docs/design/led-groups.md); absent = none. */
  groupCount?: number;
  /** dataURL — small MapView snapshot; may be "" until first browser view. */
  thumbnail: string;
  /** Which thumbnail engine rendered `thumbnail` (see THUMBNAIL_ENGINE_VERSION).
   * Absent = a pre-versioning render (the old grid/triad framing); such
   * thumbnails are treated as stale and re-rendered lazily on next view. */
  thumbnailVersion?: number;
}

/** Full record = summary + payload. */
export interface StoredMap extends StoredMapSummary {
  map: OutputMap;
  mesh?: MeshOverlay;
  topology?: Topology;
  /** The map's LED groups (docs/design/led-groups.md). */
  groups?: LedGroupsDoc;
}

export interface CreateInput {
  map: OutputMap;
  mesh?: MeshOverlay;
  topology?: Topology;
  groups?: LedGroupsDoc;
  source?: StoredMapSummary["source"];
  name?: string;
  deviceMapId?: string;
  /** Raw observations to persist for later supplemental captures (FUG-112). */
  observations?: CaptureObservations;
}

export interface ListQuery {
  search?: string;
  tags?: string[];
  sort?: "updated" | "name" | "leds";
}

const DB_NAME = "ledmapper";
// Shared DB with effectStore (which added the `effects` store at v2). Both
// modules MUST open at the same version — an older version request throws
// VersionError once the DB has been upgraded. The upgrade below is additive.
const DB_VERSION = 2;
const IDX = "maps_index";
const PAYLOAD = "maps_payload";

type Listener = () => void;

function uuid(): string {
  return crypto.randomUUID();
}

function normTags(tags: string[]): string[] {
  return Array.from(new Set(tags.map((t) => t.trim().toLowerCase().replace(/^#/, "")).filter(Boolean)));
}

/** Default name e.g. "Ceiling · 12 Jul 14:03" (design doc §5.2). */
function defaultName(map: OutputMap): string {
  const d = map.createdAt ? new Date(map.createdAt) : new Date();
  const when = d.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  return `Map · ${when}`;
}

function summaryFromMap(input: CreateInput, id: string, now: string): StoredMapSummary {
  const { map } = input;
  const s: StoredMapSummary = {
    id,
    name: input.name ?? defaultName(map),
    description: "",
    tags: [],
    createdAt: map.createdAt || now,
    updatedAt: now,
    source: input.source ?? "capture",
    ledCount: map.ledCount,
    units: map.units,
    frame: map.frame,
    rmsReprojPx: map.stats?.rmsReprojPxGlobal ?? 0,
    hasTopology: (input.topology?.segments.length ?? 0) > 0,
    thumbnail: "",
  };
  if (input.deviceMapId !== undefined) s.deviceMapId = input.deviceMapId;
  s.mapId = map.mapId ?? "";
  if (input.observations !== undefined) s.supplementable = true;
  if (input.groups && input.groups.groups.length > 0) s.groupCount = input.groups.groups.length;
  return s;
}

/** The payload row stored in `maps_payload` (heavy, lazy-loaded). */
interface MapPayload {
  id: string;
  map: OutputMap;
  mesh?: MeshOverlay;
  topology?: Topology;
  observations?: CaptureObservations;
  groups?: LedGroupsDoc;
}

/** A bundle's groups as a library document (undefined when there are none). */
function groupsOf(bundle: MappingBundle): LedGroupsDoc | undefined {
  const g = bundle.groups;
  if (!g || g.groups.length === 0) return undefined;
  return {
    mapId: g.mapId,
    groups: g.groups.map((x) => (x.color ? { path: x.path, ranges: [...x.ranges], color: x.color } : { path: x.path, ranges: [...x.ranges] })),
  };
}

/** The MappingBundle a stored map exports as (its groups included when it has some). */
function bundleOf(rec: StoredMap): MappingBundle {
  const b: MappingBundle = { map: rec.map, topology: rec.topology ?? emptyTopology(rec.map.mapId) };
  if (rec.groups && rec.groups.groups.length > 0) b.groups = rec.groups;
  return b;
}

class MapStore {
  private dbp: Promise<IDBDatabase> | null = null;
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  private db(): Promise<IDBDatabase> {
    if (this.dbp === null) {
      this.dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDX)) {
            const store = db.createObjectStore(IDX, { keyPath: "id" });
            store.createIndex("updatedAt", "updatedAt");
            store.createIndex("tags", "tags", { multiEntry: true });
            store.createIndex("name", "name");
          }
          if (!db.objectStoreNames.contains(PAYLOAD)) {
            db.createObjectStore(PAYLOAD, { keyPath: "id" });
          }
          // effectStore's store (v2) — created here too so a fresh install that
          // opens the DB via mapStore first still reaches the v2 schema.
          if (!db.objectStoreNames.contains("effects")) {
            const e = db.createObjectStore("effects", { keyPath: "id" });
            e.createIndex("updatedAt", "updatedAt");
            e.createIndex("tags", "tags", { multiEntry: true });
            e.createIndex("name", "name");
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return this.dbp;
  }

  private async tx<T>(
    stores: string[],
    mode: IDBTransactionMode,
    fn: (tx: IDBTransaction) => Promise<T> | T,
  ): Promise<T> {
    const db = await this.db();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
      Promise.resolve(fn(tx)).then((r) => (result = r)).catch(reject);
    });
  }

  private static req<T>(r: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }

  /** Request persistent storage so the library isn't evicted under pressure
   * (design doc §9.6). Best-effort; safe to call repeatedly. */
  async requestPersistence(): Promise<boolean> {
    try {
      if (navigator.storage?.persist) return await navigator.storage.persist();
    } catch {
      /* ignore */
    }
    return false;
  }

  /** Estimate storage usage (design doc §9.6 — near-capacity warning). */
  async storageEstimate(): Promise<{ usage: number; quota: number } | null> {
    try {
      if (navigator.storage?.estimate) {
        const e = await navigator.storage.estimate();
        return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  async list(query: ListQuery = {}): Promise<StoredMapSummary[]> {
    const all = await this.tx([IDX], "readonly", (tx) =>
      MapStore.req(tx.objectStore(IDX).getAll() as IDBRequest<StoredMapSummary[]>),
    );
    let out = all;
    const search = query.search?.trim().toLowerCase();
    if (search) {
      out = out.filter(
        (m) =>
          m.name.toLowerCase().includes(search) ||
          m.description.toLowerCase().includes(search) ||
          m.tags.some((t) => t.includes(search.replace(/^#/, ""))),
      );
    }
    if (query.tags && query.tags.length > 0) {
      const want = normTags(query.tags);
      out = out.filter((m) => want.every((t) => m.tags.includes(t)));
    }
    const sort = query.sort ?? "updated";
    out = [...out].sort((a, b) => {
      if (sort === "name") return a.name.localeCompare(b.name);
      if (sort === "leds") return b.ledCount - a.ledCount;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    return out;
  }

  async getSummary(id: string): Promise<StoredMapSummary | undefined> {
    return this.tx([IDX], "readonly", (tx) =>
      MapStore.req(tx.objectStore(IDX).get(id) as IDBRequest<StoredMapSummary | undefined>),
    );
  }

  /** Full record incl. lazily-loaded map/topology payload. */
  async get(id: string): Promise<StoredMap | undefined> {
    const summary = await this.getSummary(id);
    if (!summary) return undefined;
    const payload = await this.tx([PAYLOAD], "readonly", (tx) =>
      MapStore.req(tx.objectStore(PAYLOAD).get(id) as IDBRequest<MapPayload | undefined>),
    );
    if (!payload) return undefined;
    const rec: StoredMap = { ...summary, map: payload.map };
    if (payload.topology) rec.topology = payload.topology;
    if (payload.mesh) rec.mesh = payload.mesh;
    if (payload.groups) rec.groups = payload.groups;
    return rec;
  }

  /** Load the raw observations behind a captured map, if it kept them — the
   * input to a supplemental capture (FUG-112). */
  async getObservations(id: string): Promise<CaptureObservations | undefined> {
    const payload = await this.tx([PAYLOAD], "readonly", (tx) =>
      MapStore.req(tx.objectStore(PAYLOAD).get(id) as IDBRequest<MapPayload | undefined>),
    );
    return payload?.observations;
  }

  /** The library entry holding the map with this map_id — a pulled copy
   * (deviceMapId) or a map captured/imported here and pushed to the device
   * (summary.mapId). Most recently updated wins. Summaries from before mapId
   * was stamped are checked against their payload once and backfilled. */
  async findByMapId(mapId: string): Promise<StoredMapSummary | undefined> {
    if (!mapId) return undefined;
    const all = await this.list(); // newest first
    const hit = all.find((m) => m.deviceMapId === mapId || m.mapId === mapId);
    if (hit) return hit;
    for (const m of all) {
      if (m.mapId !== undefined) continue;
      const rec = await this.get(m.id);
      const id = rec?.map.mapId ?? "";
      // Backfill quietly: no updatedAt bump (it would reorder the library) and
      // no change event (nothing visible changed).
      await this.tx([IDX], "readwrite", async (tx) => {
        const store = tx.objectStore(IDX);
        const cur = await MapStore.req(store.get(m.id) as IDBRequest<StoredMapSummary | undefined>);
        if (cur) store.put({ ...cur, mapId: id });
      });
      if (id === mapId) return { ...m, mapId: id };
    }
    return undefined;
  }

  async create(input: CreateInput): Promise<string> {
    const id = uuid();
    const now = new Date().toISOString();
    const summary = summaryFromMap(input, id, now);
    // Off-screen thumbnail render (design doc §5.4). Best-effort — a WebGL
    // failure just leaves an empty thumbnail (regenerated lazily on view).
    summary.thumbnail = await renderThumbnail(input.map, undefined, input.mesh).catch(() => "");
    if (summary.thumbnail) summary.thumbnailVersion = THUMBNAIL_ENGINE_VERSION;
    const payload: MapPayload = { id, map: input.map };
    if (input.topology) payload.topology = input.topology;
    if (input.mesh) payload.mesh = validateMesh(input.mesh);
    if (input.observations) payload.observations = input.observations;
    if (input.groups && input.groups.groups.length > 0) payload.groups = input.groups;
    await this.tx([IDX, PAYLOAD], "readwrite", (tx) => {
      tx.objectStore(IDX).put(summary);
      tx.objectStore(PAYLOAD).put(payload);
    });
    this.emit();
    return id;
  }

  private async patchSummary(id: string, patch: Partial<StoredMapSummary>): Promise<void> {
    await this.tx([IDX], "readwrite", async (tx) => {
      const store = tx.objectStore(IDX);
      const cur = await MapStore.req(store.get(id) as IDBRequest<StoredMapSummary | undefined>);
      if (!cur) return;
      const next: StoredMapSummary = { ...cur, ...patch, updatedAt: new Date().toISOString() };
      store.put(next);
    });
    this.emit();
  }

  async rename(id: string, name: string): Promise<void> {
    await this.patchSummary(id, { name });
  }

  async setCaptureProfile(id: string, p: CaptureProfileFlat): Promise<void> {
    await this.patchSummary(id, { captureProfile: p });
  }

  async setImuCalibration(id: string, r: ImuCalibrationRecord): Promise<void> {
    await this.patchSummary(id, { imuCalibration: r });
  }

  async setDescription(id: string, text: string): Promise<void> {
    await this.patchSummary(id, { description: text });
  }

  async setTags(id: string, tags: string[]): Promise<void> {
    await this.patchSummary(id, { tags: normTags(tags) });
  }

  /** Assign a library folder (empty string = ungrouped). */
  async setFolder(id: string, folder: string): Promise<void> {
    await this.patchSummary(id, { folder: folder.trim() });
  }

  /** Distinct non-empty folder names in the library, sorted. */
  async folders(): Promise<string[]> {
    const set = new Set<string>();
    for (const m of await this.list()) if (m.folder) set.add(m.folder);
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  /** Save the digital twin separately from the device map/topology payload. */
  async setMesh(id: string, mesh: MeshOverlay | null): Promise<void> {
    if (mesh) validateMesh(mesh);
    await this.tx([PAYLOAD, IDX], "readwrite", async tx => {
      const store = tx.objectStore(PAYLOAD);
      const cur = await MapStore.req(store.get(id));
      if (!cur) throw new Error("no such map");
      if (mesh) cur.mesh = mesh;
      else delete cur.mesh;
      store.put(cur);
      const index = tx.objectStore(IDX);
      const summary = await MapStore.req(index.get(id));
      if (summary) index.put({ ...summary, thumbnail: "", thumbnailVersion: 0, updatedAt: new Date().toISOString() });
    });
    this.emit();
  }

  /** Persist an updated topology for an existing map (from the cleanup panel). */
  async setTopology(id: string, topology: Topology): Promise<void> {
    await this.tx([IDX, PAYLOAD], "readwrite", async (tx) => {
      const pStore = tx.objectStore(PAYLOAD);
      const cur = await MapStore.req(pStore.get(id) as IDBRequest<MapPayload | undefined>);
      if (!cur) return;
      pStore.put({ ...cur, topology });
      const iStore = tx.objectStore(IDX);
      const s = await MapStore.req(iStore.get(id) as IDBRequest<StoredMapSummary | undefined>);
      if (s) iStore.put({ ...s, hasTopology: topology.segments.length > 0, updatedAt: new Date().toISOString() });
    });
    this.emit();
  }

  /** Save (or, with null / no groups, remove) the map's LED groups. The caller
   * validates and normalizes them (geom/ledGroups.ts) first. */
  async setGroups(id: string, groups: LedGroupsDoc | null): Promise<void> {
    await this.tx([IDX, PAYLOAD], "readwrite", async (tx) => {
      const pStore = tx.objectStore(PAYLOAD);
      const cur = await MapStore.req(pStore.get(id) as IDBRequest<MapPayload | undefined>);
      if (!cur) throw new Error("no such map");
      const next: MapPayload = { ...cur };
      if (groups && groups.groups.length > 0) next.groups = groups;
      else delete next.groups;
      pStore.put(next);
      const iStore = tx.objectStore(IDX);
      const s = await MapStore.req(iStore.get(id) as IDBRequest<StoredMapSummary | undefined>);
      if (s) {
        const ns: StoredMapSummary = { ...s, updatedAt: new Date().toISOString() };
        if (next.groups) ns.groupCount = next.groups.groups.length;
        else delete ns.groupCount;
        iStore.put(ns);
      }
    });
    this.emit();
  }

  /** Persist an edited map geometry (the editor's transform tools) — replaces
   * the stored map, and the topology when one is passed, then regenerates the
   * thumbnail from the new geometry. */
  async setMap(
    id: string,
    map: OutputMap,
    topology?: Topology,
    observations?: CaptureObservations,
  ): Promise<void> {
    const existing = await this.get(id);
    const thumbnail = await renderThumbnail(map, undefined, existing?.mesh).catch(() => "");
    await this.tx([IDX, PAYLOAD], "readwrite", async (tx) => {
      const pStore = tx.objectStore(PAYLOAD);
      const cur = await MapStore.req(pStore.get(id) as IDBRequest<MapPayload | undefined>);
      if (!cur) return;
      const next: MapPayload = { ...cur, map };
      if (topology !== undefined) next.topology = topology;
      if (observations !== undefined) next.observations = observations;
      pStore.put(next);
      const iStore = tx.objectStore(IDX);
      const s = await MapStore.req(iStore.get(id) as IDBRequest<StoredMapSummary | undefined>);
      if (s) {
        const ns: StoredMapSummary = { ...s, mapId: map.mapId ?? "", updatedAt: new Date().toISOString() };
        if (thumbnail) {
          ns.thumbnail = thumbnail;
          ns.thumbnailVersion = THUMBNAIL_ENGINE_VERSION;
        }
        if (topology !== undefined) ns.hasTopology = topology.segments.length > 0;
        if (observations !== undefined) ns.supplementable = true;
        iStore.put(ns);
      }
    });
    this.emit();
  }

  /** Store a freshly-rendered thumbnail (lazy replacement on first view),
   * stamped with the current engine version so it is no longer considered
   * stale. */
  async setThumbnail(id: string, dataUrl: string): Promise<void> {
    await this.tx([IDX], "readwrite", async (tx) => {
      const store = tx.objectStore(IDX);
      const cur = await MapStore.req(store.get(id) as IDBRequest<StoredMapSummary | undefined>);
      if (cur) store.put({ ...cur, thumbnail: dataUrl, thumbnailVersion: THUMBNAIL_ENGINE_VERSION });
    });
    this.emit();
  }

  async duplicate(id: string): Promise<string | undefined> {
    const rec = await this.get(id);
    if (!rec) return undefined;
    const input: CreateInput = {
      map: rec.map,
      source: "import",
      name: `${rec.name} (copy)`,
    };
    if (rec.topology) input.topology = rec.topology;
    if (rec.mesh) input.mesh = rec.mesh;
    if (rec.groups) input.groups = rec.groups;
    const newId = await this.create(input);
    // Copy over metadata the create() default wouldn't carry.
    await this.patchSummary(newId, { description: rec.description, tags: rec.tags });
    return newId;
  }

  async delete(id: string): Promise<void> {
    await this.tx([IDX, PAYLOAD], "readwrite", (tx) => {
      tx.objectStore(IDX).delete(id);
      tx.objectStore(PAYLOAD).delete(id);
    });
    this.emit();
  }

  /** Import a .binpb MappingBundle as a new library entry. Dedups a pulled map
   * by its device-provided mapId. Returns the (existing or new) id. */
  async importBundle(
    bytes: Uint8Array,
    opts: { source?: StoredMapSummary["source"] } = {},
  ): Promise<string> {
    return this.importBundleObject(decodeMappingBundle(bytes), opts);
  }

  /** Import an already-decoded MappingBundle (e.g. pulled off a device via the
   * wss client). Same dedup-by-device-mapId behaviour as {@link importBundle}. */
  async importBundleObject(
    bundle: ReturnType<typeof decodeMappingBundle>,
    opts: { source?: StoredMapSummary["source"] } = {},
  ): Promise<string> {
    if (!bundle.map || bundle.map.leds.length === 0) {
      throw new Error("bundle has no LEDs");
    }
    const deviceMapId = bundle.map.mapId || undefined;
    if (deviceMapId) {
      // Same map id = the map this library already holds (pulled earlier, or
      // captured here and pushed): open that instead of adding a copy.
      const existing = await this.findByMapId(deviceMapId);
      if (existing) {
        // A partial copy saved before this check existed: the whole map replaces it.
        if (!isPartialMap(bundle.map) && isPartialMap((await this.get(existing.id))?.map)) {
          await this.setMap(existing.id, bundle.map, bundle.topology);
        }
        return existing.id;
      }
    }
    // A map that names more LEDs than it lists (a lamp's partial copy) is never stored as
    // the map: from the library it could be sent back and replace the full one.
    if (isPartialMap(bundle.map)) throw new PartialMapError();
    const input: CreateInput = { map: bundle.map, source: opts.source ?? "import" };
    if (bundle.topology) input.topology = bundle.topology;
    const groups = groupsOf(bundle);
    if (groups) input.groups = groups;
    if (deviceMapId) input.deviceMapId = deviceMapId;
    return this.create(input);
  }

  /** Encode a stored map (+ its topology and LED groups) as a .binpb MappingBundle. */
  async exportBundle(id: string): Promise<Uint8Array> {
    const rec = await this.get(id);
    if (!rec) throw new Error("no such map");
    return encodeMappingBundle(bundleOf(rec));
  }

  /** Export every map (or the given subset) into a single portable library
   * bundle (FUG-77) — each map's .binpb payload plus its library metadata
   * (name, description, tags, folder). Round-trips through
   * {@link importLibraryBundle}. */
  async exportLibraryBundle(ids?: string[]): Promise<Uint8Array> {
    const summaries = await this.list();
    const want = ids ? summaries.filter((s) => ids.includes(s.id)) : summaries;
    const entries: LibraryBundleEntry[] = [];
    for (const s of want) {
      const rec = await this.get(s.id);
      if (!rec) continue;
      const binpb = encodeMappingBundle(bundleOf(rec));
      const entry: LibraryBundleEntry = {
        name: s.name,
        description: s.description,
        tags: s.tags,
        bundle: bytesToBase64(binpb),
      };
      if (rec.mesh) entry.mesh = rec.mesh;
      if (s.folder) entry.folder = s.folder;
      if (s.deviceMapId) entry.deviceMapId = s.deviceMapId;
      entries.push(entry);
    }
    return encodeLibraryBundle(entries);
  }

  /** Import a library bundle (FUG-77), resolving same-name collisions per
   * `opts.mode` (see {@link planImport}). Returns how many maps were added vs
   * overwritten in place. */
  async importLibraryBundle(
    bytes: Uint8Array,
    opts: { mode: ConflictMode; folder?: string },
  ): Promise<{ imported: number; overwritten: number }> {
    const entries = decodeLibraryBundle(bytes);
    const summaries = await this.list();
    const plan = planImport(
      summaries.map((s) => ({ id: s.id, name: s.name, folder: s.folder ?? "" })),
      entries,
      opts,
    );
    // Track device-map ids already spoken for, so a created copy never claims
    // an identity another library entry already holds (would break pull dedup).
    const usedDeviceIds = new Set(
      summaries.map((s) => s.deviceMapId).filter((x): x is string => !!x),
    );

    let imported = 0;
    let overwritten = 0;
    for (const p of plan) {
      const decoded = decodeMappingBundle(base64ToBytes(p.entry.bundle));
      if (!decoded.map || decoded.map.leds.length === 0) continue; // skip empty
      const hasTopo = !!decoded.topology && decoded.topology.segments.length > 0;
      const topology = hasTopo ? decoded.topology : emptyTopology(decoded.map.mapId);

      if (p.overwriteId !== undefined) {
        // Full replace in place (topology too — even to empty), keeping the id.
        await this.setMap(p.overwriteId, decoded.map, topology);
        await this.setMesh(p.overwriteId, p.entry.mesh ?? null);
        await this.setGroups(p.overwriteId, groupsOf(decoded) ?? null);
        const patch: Partial<StoredMapSummary> = {
          name: p.name,
          description: p.entry.description,
          tags: normTags(p.entry.tags),
          folder: p.folder,
        };
        if (p.entry.deviceMapId) patch.deviceMapId = p.entry.deviceMapId;
        await this.patchSummary(p.overwriteId, patch);
        overwritten++;
        continue;
      }

      const input: CreateInput = { map: decoded.map, source: "import", name: p.name };
      input.topology = topology;
      const groups = groupsOf(decoded);
      if (groups) input.groups = groups;
      if (p.entry.mesh) input.mesh = p.entry.mesh;
      let dev = p.entry.deviceMapId;
      if (dev && usedDeviceIds.has(dev)) dev = undefined;
      if (dev) {
        input.deviceMapId = dev;
        usedDeviceIds.add(dev);
      }
      const id = await this.create(input);
      await this.patchSummary(id, {
        description: p.entry.description,
        tags: normTags(p.entry.tags),
        folder: p.folder,
      });
      imported++;
    }
    return { imported, overwritten };
  }
}

/** Empty topology skeleton keyed to a map (unset-topology placeholder). */
function emptyTopology(mapId: string): Topology {
  return { mapId, branchPoints: [], segments: [], associations: [] };
}

/** Thumbnail engine version. Bump whenever renderThumbnail's output changes in
 * a way that should retire already-cached thumbnails: a stored thumbnail whose
 * `thumbnailVersion` differs (including absent, the pre-versioning grid/triad
 * era) is treated as stale and re-rendered on next view. v1 = grid/triad-free,
 * zoomed-to-fit framing (FUG-81). v2 = no LED halos, and
 * THUMBNAIL_PX up from 128, for the tile view. */
export const THUMBNAIL_ENGINE_VERSION = 2;
/** Edge of a rendered thumbnail, in pixels: sharp on a library tile at 2-3x. */
const THUMBNAIL_PX = 256;

/** Does this summary's cached thumbnail predate the current engine (or is it
 * missing)? Stale thumbnails are re-rendered lazily by the map browser. */
export function isThumbnailStale(m: Pick<StoredMapSummary, "thumbnailVersion">): boolean {
  return m.thumbnailVersion !== THUMBNAIL_ENGINE_VERSION;
}

/** Off-screen MapView snapshot → dataURL (design doc §5.4). Fixed orbit, LEDs
 * on black. Renders a couple frames so the scene settles, then reads back.
 * Thumbnail framing strips the grid/triad/stats overlays (regardless of the
 * user's Appearance defaults) and fits the fixture tight to the frame. */
async function renderThumbnail(map: OutputMap, size = THUMBNAIL_PX, mesh?: MeshOverlay): Promise<string> {
  if (map.leds.length === 0) return "";
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const view = new MapView(canvas, map).useThumbnailFraming();
  view.setMesh(mesh ?? null);
  // Bright dots on black, no halo: on a dense fixture the halos merge into a white blob.
  view.showLedGlow = false;
  view.setLedColors(new Uint8Array(map.leds.length * 3).fill(220));
  view.start();
  await new Promise((r) => setTimeout(r, 120));
  let url = "";
  try {
    url = canvas.toDataURL("image/webp", 0.7);
  } catch {
    url = "";
  }
  view.stop();
  return url;
}

export const mapStore = new MapStore();
export { renderThumbnail };
