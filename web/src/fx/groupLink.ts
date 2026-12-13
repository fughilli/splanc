/**
 * Linking group effects to fixtures (docs/design/led-groups.md §5.4), shared by the
 * agent and the app: plan each target's group module for a core, send the modules
 * (direct or through a mesh gateway), read a device's groups, and relink the loaded
 * decks after a groups change.
 *
 * PR-1 STUB: final signatures, no linking yet. planLinks plans no modules (every
 * target runs with empty groups), the senders send nothing, and relinking reports
 * `skipped`. PR-4 implements it on PR-2's module generator (fx/preview.ts).
 */

import type { LedGroupsDoc } from "../geom/ledGroups";
import type { LedMapperClient } from "../net/client";

/** The device connection the link steps drive. */
export type DeviceClient = LedMapperClient;

/** One slot of a generated module (PR-2's fx/preview.ts generateGroupModule report). */
export interface GroupSlotOut {
  slot: number;
  sym: string;
  state: "ok" | "missing" | "dropped";
  encoding: string;
  bytes: number;
  laneBits: number;
}

/** A generated group module (the shape of PR-2's fx/preview.ts GroupModuleOut). */
export interface GroupModuleOut {
  fxm: Uint8Array;
  moduleHash: number;
  importHash: number;
  slots: GroupSlotOut[];
  missing: string[];
  warnings: string[];
}

export interface DeviceGroupsInfo {
  mapId: string;
  ledCount: number;
  groupsHash: number;
  groups: LedGroupsDoc | null;
}
export interface LinkTarget {
  id: string;
  name: string;
  groups: DeviceGroupsInfo | null;
  node?: number;
  maxModuleBytes: number;
}
export interface TargetLink {
  target: LinkTarget;
  module: GroupModuleOut | null;
  missing: string[];
  dropped: string[];
}
export interface LinkPlan {
  coreFxb: Uint8Array;
  importHash: number;
  perTarget: TargetLink[];
  warnings: string[];
}
/** What sending a plan's modules through a mesh gateway did. */
export interface MeshModuleReport {
  /** Module sends made (one per distinct module and batch of <= 8 nodes). */
  sends: number;
  /** Members that answered stale_module (0xb020): their groups changed. */
  stale: string[];
  /** Members that failed otherwise, with the reason. */
  failed: { member: string; error: string }[];
}
export interface RelinkReport {
  decks: { deck: number; effectId: string; link: string }[];
  skipped?: string;
}

/** Plan each target's module for `coreFxb`. Stub: no modules (empty groups). */
export function planLinks(coreFxb: Uint8Array, targets: LinkTarget[]): LinkPlan {
  return {
    coreFxb,
    importHash: 0,
    perTarget: targets.map((target) => ({ target, module: null, missing: [], dropped: [] })),
    warnings: [],
  };
}

/** The aggregated per-group warning lines of §5.3. */
export function groupWarnings(plan: LinkPlan): string[] {
  return [...plan.warnings];
}

/** Send one target's module straight to it (before submit_effect). Stub: nothing to send. */
export async function sendModuleDirect(client: DeviceClient, l: TargetLink): Promise<void> {
  if (l.module && l.module.fxm.length > 0) await client.submitModule(l.module.fxm);
}

/** Send a plan's modules through a mesh gateway. Stub: sends nothing. */
export async function sendModulesViaMesh(gateway: DeviceClient, plan: LinkPlan): Promise<MeshModuleReport> {
  void gateway;
  void plan;
  return { sends: 0, stale: [], failed: [] };
}

/** A connected device's groups, as get_stored_map echoes them (feature
 * "led_groups"), with the device's own groups_hash. */
export async function readDeviceGroups(client: DeviceClient): Promise<DeviceGroupsInfo> {
  const b = await client.pullStoredMap();
  const g = b.groups;
  return {
    mapId: b.map?.mapId ?? "",
    ledCount: b.map?.ledCount ?? 0,
    groupsHash: b.groupsHash,
    groups: g && g.groups.length > 0 ? { mapId: g.mapId, groups: g.groups } : null,
  };
}

/** After set/submit groups: fetch each loaded deck's core (GetFxSnapshot
 * SECTION_PROGRAM), regenerate its module for the new groups and submit it.
 * Stored-but-unloaded effects are relinked when next deployed (§13 risk R6).
 * Stub: relinks nothing. */
export async function relinkAfterGroupsChange(client: DeviceClient, doc: LedGroupsDoc): Promise<RelinkReport> {
  void client;
  void doc;
  return { decks: [], skipped: "not implemented" };
}
