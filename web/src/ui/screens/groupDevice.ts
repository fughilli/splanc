/**
 * LED groups editor ↔ the connected fixture (docs/design/led-groups.md §7):
 * whether it stores groups, what it holds (cheaply: one small get_stored_map
 * window carries the map id and the device's groups hash), and Send: submit
 * the groups, remember them in the host cache, and relink any running group
 * effect (D-708: between frames, no restart).
 */

import { idsToRanges, normalizeGroups, rangesToIds, type LedGroupsDoc } from "../../geom/ledGroups";
import { relinkAfterGroupsChange, type RelinkReport } from "../../fx/groupLink";
import type { LedMapperClient } from "../../net/client";
import { groupsHash } from "../../net/ledGroupsWire";
import { deviceGroups } from "../../store/deviceGroups";
import { parseBundleHeader } from "../../store/deviceMap";
import { mapStore } from "../../store/mapStore";
import { toast } from "../kit";

/** What the device holds (groups only once pulled). */
export interface DeviceGroupsState {
  mapId: string;
  ledCount: number;
  /** The device-reported hash (0 = no groups). */
  groupsHash: number;
  /** Null until {@link DeviceGroupsLink.pull}. */
  groups: LedGroupsDoc | null;
}

export interface DeviceGroupsLink {
  supported: (c: LedMapperClient) => boolean;
  /** Map id + groups hash (one small request). */
  read: (c: LedMapperClient) => Promise<DeviceGroupsState>;
  /** The device's groups themselves (pulls the stored bundle). */
  pull: (c: LedMapperClient) => Promise<DeviceGroupsState>;
  /** Submit, cache, relink; the lines for the Send sheet. */
  send: (c: LedMapperClient, doc: LedGroupsDoc, ledCount: number) => Promise<string[]>;
}

export const DECK_NAMES = ["A", "B"];

/** The Send sheet's report for a relink. */
export function relinkLines(r: RelinkReport, groupCount: number): string[] {
  const out = [`Stored ${groupCount} group${groupCount === 1 ? "" : "s"} on the device.`];
  for (const d of r.decks) {
    const deck = DECK_NAMES[d.deck] ?? String(d.deck);
    out.push(
      d.link === "ok"
        ? `Relinked '${d.effectId}' on deck ${deck}.`
        : `'${d.effectId}' on deck ${deck}: ${d.link.replace(/_/g, " ")}.`,
    );
  }
  if (r.decks.length === 0 && r.skipped === undefined) out.push("No running effect uses groups.");
  if (r.skipped !== undefined) out.push("Running effects pick the new groups up the next time they're sent.");
  return out;
}

/** Keep the host cache (store/deviceGroups.ts) in step after a pull or a push. */
function remember(c: LedMapperClient, st: DeviceGroupsState): void {
  const mac = c.welcome?.mac;
  if (!mac) return;
  void deviceGroups
    .put({
      deviceId: mac,
      mapId: st.mapId,
      ledCount: st.ledCount,
      groupsHash: st.groupsHash,
      groups: st.groups ?? { mapId: st.mapId, groups: [] },
      seenAt: new Date().toISOString(),
    })
    .catch(() => {});
}

export function deviceGroupsLink(): DeviceGroupsLink {
  return {
    supported: (c) => (c.welcome?.features ?? []).includes("led_groups"),
    read: async (c) => {
      const peek = await c.peekStoredMap(192);
      const h = parseBundleHeader(peek.prefix);
      return { mapId: h?.mapId ?? "", ledCount: h?.ledCount ?? 0, groupsHash: peek.groupsHash, groups: null };
    },
    pull: async (c) => {
      const b = await c.pullStoredMap();
      const groups = b.groups ? { mapId: b.groups.mapId, groups: b.groups.groups.map((g) => ({ ...g })) } : null;
      const st = { mapId: b.map.mapId, ledCount: b.map.ledCount, groupsHash: groups ? b.groupsHash : 0, groups };
      remember(c, st);
      return st;
    },
    send: async (c, doc, ledCount) => {
      await c.submitGroups(doc);
      remember(c, { mapId: doc.mapId, ledCount, groupsHash: doc.groups.length ? groupsHash(doc) : 0, groups: doc });
      const rep = await relinkAfterGroupsChange(c, doc).catch(
        (e: unknown): RelinkReport => ({ decks: [], skipped: e instanceof Error ? e.message : String(e) }),
      );
      return relinkLines(rep, doc.groups.length);
    },
  };
}

// -- re-map carry-over (D-704) -----------------------------------------------------

/**
 * The groups the device holds now, read BEFORE a new map replaces its map (the
 * device drops its groups then). The library copy is used when its hash
 * matches the device's; otherwise the stored bundle is pulled. Null when the
 * device has no groups or can't store them.
 */
export async function readGroupsForRemap(c: LedMapperClient): Promise<DeviceGroupsState | null> {
  const link = deviceGroupsLink();
  if (!link.supported(c)) return null;
  const st = await link.read(c);
  if (st.groupsHash === 0) return null;
  const ref = st.mapId ? await mapStore.findByMapId(st.mapId) : undefined;
  const rec = ref ? await mapStore.get(ref.id) : undefined;
  if (rec?.groups && rec.groups.groups.length > 0 && groupsHash({ ...rec.groups, mapId: st.mapId }) === st.groupsHash) {
    return { ...st, groups: { ...rec.groups, mapId: st.mapId } };
  }
  const full = await link.pull(c);
  return full.groups && full.groups.groups.length > 0 ? full : null;
}

/** Keep `prior` groups on a new map: ids at or past `ledCount` are dropped. */
export function rekeyGroups(prior: LedGroupsDoc, mapId: string, ledCount: number): LedGroupsDoc {
  const groups = prior.groups.map((g) => ({
    ...g,
    ranges: idsToRanges(rangesToIds(g.ranges).filter((id) => id < ledCount)),
  }));
  return normalizeGroups({ mapId, groups });
}

/**
 * After a new capture's map went to the device (D-704): with the same LED count
 * the previous groups are re-sent with the new map id and saved on the new
 * library map ("Kept 18 LED groups"); with a different count they are saved
 * there for review (ids past the end dropped) and the user is asked to check
 * them in the Groups editor.
 */
export async function carryGroupsToNewMap(
  c: LedMapperClient,
  prior: DeviceGroupsState | null,
  libraryId: string,
  map: { mapId: string; ledCount: number },
  openEditor: () => void,
): Promise<"kept" | "review" | "none"> {
  if (!prior?.groups || prior.groups.groups.length === 0) return "none";
  const n = prior.groups.groups.length;
  const doc = rekeyGroups(prior.groups, map.mapId, map.ledCount);
  await mapStore.setGroups(libraryId, doc.groups.length ? doc : null);
  if (prior.ledCount === map.ledCount) {
    await deviceGroupsLink().send(c, doc, map.ledCount);
    toast(`Kept ${n} LED group${n === 1 ? "" : "s"}`);
    return "kept";
  }
  toast(
    `Your ${n} LED group${n === 1 ? " was" : "s were"} made for ${prior.ledCount} LEDs; this map has ${map.ledCount}. Check them before sending.`,
    { ms: 12000, action: { label: "Review", onClick: openEditor } },
  );
  return "review";
}
