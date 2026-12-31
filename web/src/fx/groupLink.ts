/**
 * Linking group effects to fixtures (docs/design/led-groups.md §5), shared by the
 * agent and the app: plan each target's group module for a core, send the modules
 * (direct, or through a mesh gateway), read a device's groups, and relink the loaded
 * decks after a groups change.
 *
 * The core (`.fxb` format 6) is the same for every fixture; each fixture gets a small
 * group module (`.fxm`) built from ITS groups by the compiler's generator (PR-2,
 * fx/preview.ts generateGroupModule). A module goes to its fixture BEFORE the core, so
 * the load links on the first frame. A group a fixture lacks reads as empty there
 * (D-702): the deploy goes on and warns, naming the fixtures.
 */

import { fnv1a32, groupsHash as hostGroupsHash } from "../net/ledGroupsWire";
import type { LedMapperClient } from "../net/client";
import type { MeshResultInfo } from "../net/mesh";
import { MESH_MEMBER_BAD_MODULE, MESH_MEMBER_MODULE_TOO_LARGE, MESH_MEMBER_STALE_MODULE } from "../net/meshEffect";
import type { LedGroupsDoc } from "../geom/ledGroups";
import { GROUP_MODULE_MAX_BYTES_WIDE, generateGroupModule, type FxGroupModule, type FxGroups, type FxPreview } from "./preview";

/** What the link steps need of a device connection (LedMapperClient has it all; tests
 * pass a fake). */
export type DeviceClient = Pick<
  LedMapperClient,
  "submitModule" | "pullStoredMap" | "listEffects" | "getFxSnapshot" | "meshShareModule" | "welcome"
>;

/** One slot of a generated module (fx/preview.ts generateGroupModule's report). */
export interface GroupSlotOut {
  slot: number;
  sym: string;
  state: "ok" | "missing" | "dropped";
  encoding: string;
  bytes: number;
  laneBits: number;
}

/** A generated group module. */
export interface GroupModuleOut {
  /** The `.fxm` (empty: no query resolves here, nothing to send). */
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
  /** The DEVICE's groups_hash (StoredMapChunk.groups_hash; 0 = none). */
  groupsHash: number;
  groups: LedGroupsDoc | null;
}
export interface LinkTarget {
  id: string;
  name: string;
  /** null: this host doesn't know the fixture's groups (a mesh member never connected). */
  groups: DeviceGroupsInfo | null;
  /** Mesh node id: a member reached through a gateway (absent: direct). */
  node?: number;
  maxModuleBytes: number;
}
export interface TargetLink {
  target: LinkTarget;
  /** null: the core has no imports, or the generator failed (see the plan's warnings). */
  module: GroupModuleOut | null;
  missing: string[];
  dropped: string[];
}
export interface LinkPlan {
  coreFxb: Uint8Array;
  /** FNV-1a of the core's import table (0: no group queries). */
  importHash: number;
  perTarget: TargetLink[];
  /** Aggregated, one line per missing group (naming the fixtures) + per-fixture notes. */
  warnings: string[];
}
/** What sending a plan's modules through a mesh gateway did. */
export interface MeshModuleReport {
  /** Module sends made (one per distinct module and batch of <= 8 nodes; the gateway's
   * own direct send included). */
  sends: number;
  /** Members that answered stale_module (0xb020): their groups changed. */
  stale: string[];
  /** Members that failed otherwise, with the reason. */
  failed: { member: string; error: string }[];
  /** One line per stale / failed member, for a deploy result. */
  warnings: string[];
}
export interface RelinkReport {
  decks: { deck: number; effectId: string; link: string }[];
  skipped?: string;
}

/** The module generator (fx/preview.ts generateGroupModule, through whichever compiler
 * is installed; the agent passes one bound to the player's toolchain). */
export type ModuleGenerator = (
  coreFxb: Uint8Array,
  groups: FxGroups | null,
  ledCount: number,
  groupsHash: number,
  maxBytes: number,
) => Promise<FxGroupModule>;

// -- the core's import table (pure: no wasm) --------------------------------------

/** The `.fxb` format that carries an import table (format 6 is stamped only on a core
 * with at least one group query). */
export const FXB_FORMAT_LINK = 6;
/** Members one mesh_send names at most. */
export const MESH_MODULE_MAX_NODES = 8;

export interface CoreImport {
  slot: number;
  /** "in_group" | "group_index" | "group_count" | "group_t" | "group_child_t". */
  fn: string;
  group: string;
  class: number;
  ret: number;
  default: number;
  sym: string;
}

/** The core's IMPORTS table (§3.2) and its import_hash; empty for a core without one. */
export function coreImports(fxb: Uint8Array): { importHash: number; imports: CoreImport[] } {
  const none = { importHash: 0, imports: [] as CoreImport[] };
  if (fxb.length < 24 || fxb[0] !== 0x46 || fxb[1] !== 0x58 || fxb[2] !== 0x42 || fxb[3] !== 0x31) return none;
  if (fxb[4]! < FXB_FORMAT_LINK) return none;
  const extLen = fxb[22]! | (fxb[23]! << 8);
  const end = Math.min(fxb.length, 24 + extLen);
  for (let o = 24; o + 3 <= end; ) {
    const tag = fxb[o]!;
    const len = fxb[o + 1]! | (fxb[o + 2]! << 8);
    const v = fxb.subarray(o + 3, Math.min(end, o + 3 + len));
    o += 3 + len;
    if (tag !== 0x01 || v.length < 1) continue;
    const imports: CoreImport[] = [];
    const n = v[0]!;
    let p = 1;
    for (let slot = 0; slot < n && p + 7 <= v.length; slot++) {
      const cls = v[p]!;
      const ret = v[p + 1]!;
      const def = (v[p + 2]! | (v[p + 3]! << 8) | (v[p + 4]! << 16) | (v[p + 5]! << 24)) | 0;
      const symLen = v[p + 6]!;
      const sym = new TextDecoder().decode(v.subarray(p + 7, p + 7 + symLen));
      p += 7 + symLen;
      const colon = sym.indexOf(":");
      imports.push({
        slot,
        fn: colon < 0 ? sym : sym.slice(0, colon),
        group: colon < 0 ? "" : sym.slice(colon + 1),
        class: cls,
        ret,
        default: def,
        sym,
      });
    }
    return { importHash: fnv1a32(v) || 1, imports };
  }
  return none;
}

/** Whether `fxb` queries LED groups (it has an import table). */
export function usesGroups(fxb: Uint8Array): boolean {
  return coreImports(fxb).imports.length > 0;
}

/** Whether a device with these features links group effects (D-705). */
export function canLink(features: Iterable<string>): boolean {
  for (const f of features) if (f === "fx_link") return true;
  return false;
}

/** A device's module size cap: its FX_MAX_BYTES (16 KiB with "fx_wide", else 4 KiB). */
export function maxModuleBytesFor(features: Iterable<string>): number {
  for (const f of features) if (f === "fx_wide") return GROUP_MODULE_MAX_BYTES_WIDE;
  return 4096;
}

/** D-705: a group effect on firmware that can't link it is refused on that lamp. */
export function linkUnsupportedMessage(name: string): string {
  return `${name}: update firmware to use groups (this firmware can't run effects that use LED groups)`;
}

/** Bind a fixture's groups into a host preview VM running `fxb`, so its group queries
 * answer as they do on the lamp; without groups they read their defaults. `live` says
 * whether the VM is still wanted once the module is generated (it may be disposed by
 * then). Effects without group queries are left alone. */
export async function linkPreview(
  vm: Pick<FxPreview, "linkModule" | "clearLink">,
  fxb: Uint8Array,
  groups: LedGroupsDoc | null,
  ledCount: number,
  live: () => boolean = () => true,
  gen: ModuleGenerator = generateGroupModule,
): Promise<void> {
  if (!usesGroups(fxb)) return;
  const m = groups && groups.groups.length > 0 ? await gen(fxb, toFxGroups(groups), ledCount, 0, GROUP_MODULE_MAX_BYTES_WIDE) : null;
  if (!live()) return;
  if (m?.ok && m.fxm.length > 0) vm.linkModule(m.fxm, ledCount);
  else vm.clearLink();
}

/** {@link linkPreview} for a preview drawn on a saved layout. A preview is still worth
 * showing with empty groups, so this never throws. */
export async function linkLayoutGroups(
  vm: Pick<FxPreview, "linkModule" | "clearLink">,
  fxb: Uint8Array,
  layout: { map: { leds: readonly unknown[]; ledCount?: number }; groups?: LedGroupsDoc | undefined } | null | undefined,
  live?: () => boolean,
): Promise<void> {
  if (!layout?.groups) return;
  try {
    await linkPreview(vm, fxb, layout.groups, Math.max(layout.map.leds.length, layout.map.ledCount ?? 0), live);
  } catch (e) {
    console.warn("[groups] not linked in the preview:", e);
  }
}

/** An `.fxm` with every slot empty: binding it puts every group query of the core at its
 * default (what a fixture whose groups no longer have any queried path should show). */
export function emptyModule(importHash: number, nSlots: number, groupsHash: number): Uint8Array {
  const b = new Uint8Array(24 + 4 * nSlots);
  b.set([0x46, 0x58, 0x4d, 0x31, 1, 0, nSlots & 0xff, 0]);
  const dv = new DataView(b.buffer);
  dv.setUint32(8, importHash >>> 0, true);
  dv.setUint32(12, groupsHash >>> 0, true);
  for (let i = 0; i < nSlots; i++) dv.setUint16(24 + 4 * i, 0xffff, true);
  return b;
}

// -- planning ----------------------------------------------------------------------

const FN_DEFAULTS = "in_group() is false, group_index() -1, group_count() 0 and group_t() 0 there";

function toFxGroups(doc: LedGroupsDoc): FxGroups {
  return { map_id: doc.mapId, groups: doc.groups.map((g) => ({ path: g.path, ranges: [...g.ranges], color: g.color ?? 0 })) };
}

function toModuleOut(m: FxGroupModule, importHash: number): GroupModuleOut {
  const r = m.report;
  return {
    fxm: m.fxm,
    moduleHash: (r.module_hash ?? (m.fxm.length ? fnv1a32(m.fxm) : 0)) >>> 0,
    importHash: (r.import_hash ?? importHash) >>> 0,
    slots: (r.slots ?? []).map((s) => ({
      slot: s.slot,
      sym: s.sym,
      state: s.state as GroupSlotOut["state"],
      encoding: s.encoding,
      bytes: s.bytes,
      laneBits: s.lane_bits,
    })),
    missing: r.missing ?? [],
    warnings: r.warnings ?? [],
  };
}

const groupOfSym = (sym: string) => sym.slice(sym.indexOf(":") + 1);

/** Plan each target's module for `coreFxb` (§5.1/§5.2). A core without group queries
 * plans nothing. A target whose groups are unknown runs with empty groups (warned). */
export async function planLinks(
  coreFxb: Uint8Array,
  targets: LinkTarget[],
  gen: ModuleGenerator = generateGroupModule,
): Promise<LinkPlan> {
  const { importHash, imports } = coreImports(coreFxb);
  if (imports.length === 0) {
    return { coreFxb, importHash: 0, perTarget: targets.map((target) => ({ target, module: null, missing: [], dropped: [] })), warnings: [] };
  }
  const queried = [...new Set(imports.map((i) => i.group))];
  const perTarget: TargetLink[] = [];
  const notes: string[] = [];
  for (const target of targets) {
    const g = target.groups;
    if (g === null) {
      notes.push(
        `groups of ${target.name} are unknown to this host: connect to it once (or open its map in the app) so group effects use them`,
      );
      perTarget.push({ target, module: null, missing: queried, dropped: [] });
      continue;
    }
    const m = await gen(coreFxb, g.groups ? toFxGroups(g.groups) : null, g.ledCount, g.groupsHash >>> 0, target.maxModuleBytes);
    if (!m.ok) {
      notes.push(`${target.name}: no group module (${m.report.error ?? "the generator failed"}): its groups read as empty`);
      perTarget.push({ target, module: null, missing: queried, dropped: [] });
      continue;
    }
    const module = toModuleOut(m, importHash);
    const dropped = [...new Set(module.slots.filter((s) => s.state === "dropped").map((s) => groupOfSym(s.sym)))];
    for (const w of module.warnings) notes.push(`${target.name}: ${w}`);
    perTarget.push({ target, module, missing: module.missing, dropped });
  }
  const warnings = [
    ...missingGroupWarnings(perTarget.filter((t) => t.target.groups !== null).map((t) => ({ name: t.target.name, missing: t.missing }))),
    ...notes,
  ];
  return { coreFxb, importHash, perTarget, warnings };
}

/** One line per missing group, naming every fixture that lacks it (D-702, §5.3), e.g.
 * "group 'core.face1' is missing on lamp-2, lamp-3: in_group() is false, …". */
export function missingGroupWarnings(entries: { name: string; missing: readonly string[] }[]): string[] {
  const lacking = new Map<string, string[]>();
  for (const e of entries) for (const p of e.missing) lacking.set(p, [...(lacking.get(p) ?? []), e.name]);
  return [...lacking.entries()].map(([p, names]) => `group '${p}' is missing on ${names.join(", ")}: ${FN_DEFAULTS}`);
}

/** The aggregated per-group warning lines of §5.3. */
export function groupWarnings(plan: LinkPlan): string[] {
  return [...plan.warnings];
}

// -- sending -------------------------------------------------------------------------

/** Send one target's module straight to it (before submit_effect). Nothing to send when
 * the module is empty (no query resolves there: the core's defaults are what it runs). */
export async function sendModuleDirect(client: Pick<DeviceClient, "submitModule">, l: TargetLink): Promise<void> {
  if (l.module && l.module.fxm.length > 0) await client.submitModule(l.module.fxm);
}

function memberCode(r: MeshResultInfo, node: number): { ok: boolean; code: number; status: string } | null {
  const m = r.members?.find((x) => x.node === node);
  if (!m) return null;
  const status = String(m.status ?? "MESH_MEMBER_OK");
  return { ok: status === "MESH_MEMBER_OK" || status === "0", code: m.code ?? 0, status };
}

/** Send a plan's modules through a mesh gateway (§5.2): the gateway's own (the target
 * without a node) directly; members' grouped by module hash, one mesh_send per distinct
 * module and batch of <= 8 nodes. Members with an empty module get nothing. A member that
 * answers stale_module (0xb020) is reported; its slots stay at their defaults. */
export async function sendModulesViaMesh(gateway: DeviceClient, plan: LinkPlan): Promise<MeshModuleReport> {
  const rep: MeshModuleReport = { sends: 0, stale: [], failed: [], warnings: [] };
  const byHash = new Map<number, { fxm: Uint8Array; members: LinkTarget[] }>();
  for (const t of plan.perTarget) {
    const m = t.module;
    if (!m || m.fxm.length === 0) continue;
    if (t.target.node === undefined) {
      await gateway.submitModule(m.fxm);
      rep.sends++;
      continue;
    }
    const e = byHash.get(m.moduleHash) ?? { fxm: m.fxm, members: [] };
    e.members.push(t.target);
    byHash.set(m.moduleHash, e);
  }
  for (const { fxm, members } of byHash.values()) {
    for (let i = 0; i < members.length; i += MESH_MODULE_MAX_NODES) {
      const batch = members.slice(i, i + MESH_MODULE_MAX_NODES);
      rep.sends++;
      let r: MeshResultInfo;
      try {
        r = await gateway.meshShareModule(fxm, { nodes: batch.map((t) => t.node!), skipGateway: true });
      } catch (e) {
        for (const t of batch) rep.failed.push({ member: t.name, error: (e as Error).message });
        continue;
      }
      for (const t of batch) {
        const a = memberCode(r, t.node!);
        if (a === null) rep.failed.push({ member: t.name, error: "no answer" });
        else if (a.code === MESH_MEMBER_STALE_MODULE) rep.stale.push(t.name);
        else if (a.code === MESH_MEMBER_BAD_MODULE) rep.failed.push({ member: t.name, error: "bad_module" });
        else if (a.code === MESH_MEMBER_MODULE_TOO_LARGE) rep.failed.push({ member: t.name, error: "module_too_large" });
        else if (!a.ok) rep.failed.push({ member: t.name, error: a.status });
      }
    }
  }
  for (const n of rep.stale) rep.warnings.push(`${n}'s groups changed since this host last saw them: reconnect to refresh`);
  for (const f of rep.failed) rep.warnings.push(`${f.member} didn't take its group module (${f.error}): its groups read as empty`);
  return rep;
}

/** Skip re-sending a module a target already holds (§5.1): keyed by target, import hash
 * and the target's groups hash. "If unsure, send": a cache only remembers what it saw
 * succeed in this process. */
export class ModuleSendCache {
  private readonly sent = new Map<string, number>();
  private key(target: string, importHash: number, groupsHash: number): string {
    return `${target}|${importHash >>> 0}|${groupsHash >>> 0}`;
  }
  /** Whether `l`'s module must go out (non-empty and not known to be held). */
  needsSend(l: TargetLink): boolean {
    const m = l.module;
    if (!m || m.fxm.length === 0) return false;
    return this.sent.get(this.key(l.target.id, m.importHash, l.target.groups?.groupsHash ?? 0)) !== m.moduleHash;
  }
  noteSent(l: TargetLink): void {
    const m = l.module;
    if (m && m.fxm.length > 0) this.sent.set(this.key(l.target.id, m.importHash, l.target.groups?.groupsHash ?? 0), m.moduleHash);
  }
  /** Forget a target (its groups changed, or it lost its modules). */
  forget(target: string): void {
    for (const k of [...this.sent.keys()]) if (k.startsWith(`${target}|`)) this.sent.delete(k);
  }
}

// -- reading / relinking -------------------------------------------------------------

/** A connected device's groups, as get_stored_map echoes them (feature "led_groups"),
 * with the device's own groups_hash. */
export async function readDeviceGroups(client: Pick<DeviceClient, "pullStoredMap">): Promise<DeviceGroupsInfo> {
  const b = await client.pullStoredMap();
  const g = b.groups;
  return {
    mapId: b.map?.mapId ?? "",
    ledCount: b.map?.ledCount ?? 0,
    groupsHash: b.groupsHash,
    groups: g && g.groups.length > 0 ? { mapId: g.mapId, groups: g.groups.map((x) => ({ ...x, ranges: [...x.ranges] })) } : null,
  };
}

const LINK_NAMES: Record<string, string> = {
  FX_LINK_NONE: "none",
  FX_LINK_OK: "ok",
  FX_LINK_NO_MODULE: "no_module",
  FX_LINK_PARTIAL: "partial",
  FX_LINK_STALE: "stale",
  "0": "none",
  "1": "ok",
  "2": "no_module",
  "3": "partial",
  "4": "stale",
};

/** A StoredEffect.link value (enum name or number) as the short name results use. */
export function linkStateName(v: unknown): string {
  return v === undefined || v === null ? "none" : (LINK_NAMES[String(v)] ?? String(v).toLowerCase());
}

/** Read one deck's loaded core (GetFxSnapshot SECTION_PROGRAM; feature "fx_debug"). */
export async function deckProgram(client: Pick<DeviceClient, "getFxSnapshot">, deck: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let at = 0;
  let total = Infinity;
  while (at < total) {
    const r = await client.getFxSnapshot({ section: 5, deck, offset: at, maxLen: 1024 });
    const c = r.chunk;
    if (!c) throw new Error("get_fx_snapshot: no chunk in the reply");
    total = c.totalLen ?? 0;
    const data = typeof c.data === "string" ? b64(c.data) : (c.data as unknown as Uint8Array);
    if (data.length === 0) break;
    parts.push(data);
    at += data.length;
  }
  const out = new Uint8Array(at);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function b64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** After set/submit groups (D-708): fetch each loaded deck's core (GetFxSnapshot
 * SECTION_PROGRAM), regenerate its module for the new groups and submit it, so the running
 * effect relinks between frames. A core whose queries no longer resolve gets an all-empty
 * module (its queries go to their defaults). Stored-but-unloaded effects are relinked when
 * next deployed (§13 risk R6). `ledCount` defaults to the device's map. */
export async function relinkAfterGroupsChange(
  client: DeviceClient,
  doc: LedGroupsDoc,
  gen: ModuleGenerator = generateGroupModule,
  ledCount?: number,
): Promise<RelinkReport> {
  const features = client.welcome?.features ?? [];
  if (!canLink(features)) return { decks: [], skipped: "the firmware doesn't link group effects (no fx_link)" };
  const list = await client.listEffects();
  const linked = (list.effects ?? []).filter((e) => (e.importHash ?? 0) !== 0);
  if (linked.length === 0) return { decks: [] };
  if (!features.includes("fx_debug")) {
    return {
      decks: linked.map((e) => ({ deck: e.deck ?? 0, effectId: e.effectId, link: linkStateName(e.link) })),
      skipped: "the firmware can't hand back the loaded effect (no fx_debug): redeploy it to relink",
    };
  }
  const leds: number = ledCount ?? ((await client.pullStoredMap()).map?.ledCount ?? 0);
  const gh = doc.groups.length > 0 ? hostGroupsHash(doc) : 0;
  const maxBytes = maxModuleBytesFor(features);
  const done = new Set<number>();
  for (const e of linked) {
    const ih = (e.importHash ?? 0) >>> 0;
    if (done.has(ih)) continue;
    done.add(ih);
    const core = await deckProgram(client, e.deck ?? 0);
    const { importHash, imports } = coreImports(core);
    if (importHash !== ih) continue;
    const m = await gen(core, doc.groups.length ? toFxGroups(doc) : null, leds, gh, maxBytes);
    const fxm = m.ok && m.fxm.length > 0 ? m.fxm : emptyModule(importHash, imports.length, gh);
    await client.submitModule(fxm);
  }
  const after = await client.listEffects();
  return {
    decks: (after.effects ?? [])
      .filter((e) => (e.importHash ?? 0) !== 0)
      .map((e) => ({ deck: e.deck ?? 0, effectId: e.effectId, link: linkStateName(e.link) })),
  };
}
