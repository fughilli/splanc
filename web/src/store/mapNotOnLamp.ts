/**
 * Which library maps the lamp doesn't have yet, and why.
 *
 * A new or merged scan is saved in the library and then sent to the lamp. When the lamp
 * refuses the map, the connection drops on the way, or no lamp is connected, the map page
 * says so until the lamp has confirmed the map (ui/screens/mapDetail.ts). Kept in
 * localStorage, so it's still there after the app was closed.
 */

import type { OutputMap } from "@ledmapper/protocol";
import { RequestTimeoutError, ServerErrorReply } from "../net/client";
import { deviceStore } from "./deviceStore";

const KEY = "ledmapper.mapNotOnLamp";
/** Newest entries kept (each is a map waiting to be sent). */
const MAX_ENTRIES = 50;

export const MAP_NOT_ON_LAMP_TEXT = "The lamp doesn't have this map yet.";

export interface MapNotOnLamp {
  /** What kept the map from the lamp, in words. */
  reason: string;
  /** The lamp it was meant for (deviceStore id); null when none was chosen. */
  lamp: string | null;
  /** The upload may have arrived although its answer didn't, and the map's id is new: the
   * lamp holding a map of this id means it has it. */
  maybeThere?: boolean;
}

/** The parts of LedMapperClient the upload needs. */
export interface MapReceiver {
  readonly isConnected: boolean;
  submitMap(map: OutputMap): Promise<unknown>;
}

const OFFLINE = "It wasn't connected.";

/** Why an upload failed, in words. */
export function mapSendReason(e: unknown): string {
  if (e instanceof ServerErrorReply) {
    if (e.code === "map_too_large") return "The map is too big for it.";
    if (e.code === "storage_unavailable") return "Its storage can't be read, so it can't keep a map until the storage is reset.";
    if (e.code === "bad_message") return "It couldn't read the map.";
    return `It refused the map (${e.message}).`;
  }
  if (e instanceof RequestTimeoutError) return "It didn't answer while the map was being sent.";
  if (e instanceof Error && e.message.startsWith("request already pending")) return "It was still busy with another upload.";
  return "The connection was lost while the map was being sent.";
}

class MapNotOnLampStore {
  private readonly listeners = new Set<() => void>();

  private read(): Record<string, MapNotOnLamp> {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
      return v !== null && typeof v === "object" ? (v as Record<string, MapNotOnLamp>) : {};
    } catch {
      return {};
    }
  }

  private write(all: Record<string, MapNotOnLamp>): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-MAX_ENTRIES))));
    } catch {
      /* storage full or blocked: nothing to show later */
    }
    for (const fn of this.listeners) fn();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** The entry of a library map, if it's about the lamp in use now (or no lamp is chosen). */
  get(id: string): MapNotOnLamp | null {
    const e = this.read()[id];
    if (!e) return null;
    const lamp = deviceStore.activeId();
    return e.lamp === null || lamp === null || e.lamp === lamp ? e : null;
  }

  /** The lamp in use has the map (or the map is gone from the library, `always`). */
  clear(id: string, always = false): void {
    if (!always && this.get(id) === null) return;
    const all = this.read();
    if (!(id in all)) return;
    delete all[id];
    this.write(all);
  }

  /** Keep how sending a library map went: {@link trySend}'s result. */
  record(id: string, e: MapNotOnLamp | null): void {
    if (e === null) {
      this.clear(id);
      return;
    }
    const all = this.read();
    delete all[id]; // re-added as the newest
    all[id] = e;
    this.write(all);
  }

  /** Send a map to the lamp. Resolves with null once the lamp has confirmed it, else with what
   * to {@link record} for it. `fresh`: the map's id is new, so no lamp holds an earlier version
   * under it. */
  async trySend(client: MapReceiver | null, map: OutputMap, fresh = false): Promise<MapNotOnLamp | null> {
    const lamp = deviceStore.activeId();
    if (client === null || !client.isConnected) {
      return { reason: OFFLINE, lamp };
    }
    try {
      await client.submitMap(map);
    } catch (e) {
      const answered = e instanceof ServerErrorReply;
      return { reason: mapSendReason(e), lamp, ...(fresh && !answered ? { maybeThere: true } : {}) };
    }
    return null;
  }
}

export const mapNotOnLamp = new MapNotOnLampStore();
