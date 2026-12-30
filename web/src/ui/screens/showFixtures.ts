/**
 * Show Mode's fixtures: which lamps the show controls, or (nothing connected) which ones the
 * previews are drawn on. Pure apart from the saved choice, so it is unit-tested.
 *
 * Connected, the lamp the app talks to is always in the show: every change goes through it to
 * the rest of its mesh, and its answer is what the app waits for. The others can be picked.
 */

import type { RoomPlace } from "../../fx/preview";
import { MESH_TARGET_NODES_MAX } from "../../net/mesh";

/** The other mesh members the show controls: every one, or these nodes. */
export type MeshPick = "all" | readonly number[];

export interface ShowFixture {
  key: string;
  name: string;
  /** Controlled by the show (or previewed, with nothing connected). */
  on: boolean;
  /** Why it can't be switched, or null when it can. */
  fixed: string | null;
  /** Its saved-device record, which knows its map. */
  deviceId: string | null;
  /** A bundled example's map id. */
  sampleMapId?: string;
  /** Its mesh node (other members only). */
  node?: number;
  /** The lamp the app is connected to. */
  connected?: boolean;
  /** A lamp with a connection of its own ({@link showPeers.ts}); its saved-choice key. */
  lamp?: string;
  /** What is wrong with it, or what a tap does. */
  note?: string | undefined;
  /** Where it is in the room, once it has been placed. */
  room?: RoomPlace | undefined;
}

export interface ShowMember {
  node: number;
  name: string;
  deviceId: string | null;
  /** The FNV-1a of its firmware's version (absent: not heard yet). */
  firmware?: number | undefined;
  room?: RoomPlace | undefined;
}

/** A fixture's pose as the lamp reports it: its own (with the room's box, if it was given
 * one) or a mesh member's. */
export interface ReportedPose {
  room?: string;
  translation?: number[] | undefined;
  rotation?: number[] | undefined;
  scale?: number;
  roomMin?: number[] | undefined;
  roomMax?: number[] | undefined;
}

/** Where the previews put a fixture. The mesh doesn't pass the room's box on, so a member
 * in the same room (`self`) takes the connected fixture's. */
export function roomPlace(pose: ReportedPose | null | undefined, self?: ReportedPose | null): RoomPlace | undefined {
  if (!pose) return undefined;
  const vec = (v: number[] | undefined, none: number[]): number[] => (v?.length === none.length ? v : none);
  const box = pose.roomMin ? pose : self && (self.room ?? "") === (pose.room ?? "") ? self : undefined;
  const bounds = [...(box?.roomMin ?? []), ...(box?.roomMax ?? [])];
  return {
    pose: [...vec(pose.translation, [0, 0, 0]), ...vec(pose.rotation, [0, 0, 0, 1]), pose.scale ?? 0],
    ...(bounds.length === 6 ? { bounds } : {}),
  };
}

/** The fixtures with a lamp connected. `cannot`: why the others can't be controlled from
 * here (null: they can). */
export function connectedFixtures(
  self: { key: string; name: string; deviceId: string | null; room?: RoomPlace | undefined },
  others: readonly ShowMember[],
  pick: MeshPick,
  cannot: string | null,
): ShowFixture[] {
  return [
    { ...self, on: true, connected: true, fixed: others.length > 0 ? "The connected fixture is always in the show: it passes changes on to the others." : "The connected fixture is always in the show." },
    ...others.map((m) => ({
      key: `node:${m.node}`,
      name: m.name,
      deviceId: m.deviceId,
      node: m.node,
      room: m.room,
      on: cannot === null && (pick === "all" || pick.includes(m.node)),
      fixed: cannot,
    })),
  ];
}

/** Another lamp the app can reach: at the paired bridge, or on the network. */
export interface OtherLamp {
  /** Its MAC, or its record's id (firmware that doesn't say). */
  key: string;
  name: string;
  deviceId: string | null;
  reachable: boolean;
  room?: RoomPlace | undefined;
  note?: string | undefined;
}

/** A mesh node's number: the last two bytes of its MAC. */
export function nodeOfMac(mac: string): number | null {
  const h = mac.replace(/[^0-9a-f]/gi, "");
  return h.length === 12 ? parseInt(h.slice(8), 16) : null;
}

/** The lamps beside the connected one and the mesh members it controls (`nodes`), which are
 * fixtures already. One that can't be reached is left out, unless it is in the show. */
export function otherFixtures(
  lamps: readonly OtherLamp[], self: string, selfId: string | null, nodes: readonly number[], pick: readonly string[],
): ShowFixture[] {
  return lamps
    .filter((l) => l.key !== self && (l.deviceId === null || l.deviceId !== selfId))
    .filter((l) => !nodes.includes(nodeOfMac(l.key) ?? -1))
    .filter((l) => l.reachable || pick.includes(l.key))
    .map((l) => ({
      key: `lamp:${l.key}`, name: l.name, deviceId: l.deviceId, room: l.room, lamp: l.key, note: l.note,
      on: pick.includes(l.key), fixed: null,
    }));
}

/** Switch one member in or out of the pick. Null: it can't be said to the mesh, which takes
 * either everyone or a short list. */
export function togglePick(pick: MeshPick, node: number, members: readonly number[]): MeshPick | null {
  const now = pick === "all" ? members : members.filter((n) => pick.includes(n));
  const next = now.includes(node) ? now.filter((n) => n !== node) : [...now, node];
  if (members.every((n) => next.includes(n))) return "all";
  return next.length > MESH_TARGET_NODES_MAX ? null : next;
}

/** What the client is told: only members that are there now (naming one that left would
 * hold every change up waiting for it). */
export function pickTargets(pick: MeshPick, members: readonly number[]): MeshPick {
  return pick === "all" ? "all" : pick.filter((n) => members.includes(n)).slice(0, MESH_TARGET_NODES_MAX);
}

/** What to tell the client, or null to leave it to the Mesh section's switch. `members` is
 * null until the mesh has been read. Lamps left out of a saved choice stay out all along:
 * before that first read, and while nobody else is there (they may come back). */
export function meshTargets(
  saved: MeshPick | null, pick: MeshPick, members: readonly number[] | null, canControl: boolean,
): MeshPick | null {
  if (members === null) return Array.isArray(saved) ? saved.slice(0, MESH_TARGET_NODES_MAX) : null;
  if (Array.isArray(saved) || (canControl && members.length > 0)) return canControl ? pickTargets(pick, members) : [];
  return null;
}

/** Bundled examples to play on when the app knows no fixture, lightest first. */
export const SAMPLE_FIXTURES: readonly { mapId: string; name: string }[] = [
  { mapId: "sample-maxa", name: "Resting Deer" },
  { mapId: "sample-tenere", name: "Tree of Light" },
  { mapId: "sample-primitive-obsession", name: "LED volume" },
];

/** The fixtures with nothing connected: the saved ones, or the examples. `picked` null: the
 * one used last. */
export function previewFixtures(
  saved: readonly { id: string; label: string }[],
  lastId: string | null,
  picked: readonly string[] | null,
): ShowFixture[] {
  const all: Omit<ShowFixture, "on">[] = saved.length > 0
    ? [...saved].sort((a, b) => Number(b.id === lastId) - Number(a.id === lastId))
      .map((d) => ({ key: `dev:${d.id}`, name: d.label, deviceId: d.id, fixed: null }))
    : SAMPLE_FIXTURES.map((s) => ({ key: s.mapId, name: s.name, deviceId: null, sampleMapId: s.mapId, fixed: null }));
  // A choice made of fixtures that are all gone counts as none.
  const valid = picked !== null && (picked.length === 0 || all.some((f) => picked.includes(f.key)));
  return all.map((f, i) => ({ ...f, on: valid ? picked!.includes(f.key) : i === 0 }));
}

// -- the saved choice ----------------------------------------------------------------------

const KEY = "ledmapper.showFixtures";

interface Saved {
  /** By the connected fixture's MAC (or its saved id). */
  mesh: Record<string, MeshPick>;
  preview: string[] | null;
  /** Lamps in the show beside the connected one and its mesh. */
  lamps: string[];
}

function read(): Saved {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Saved> | null;
    const keys = (l: unknown): string[] | null => (Array.isArray(l) ? l.filter((k) => typeof k === "string") : null);
    return { mesh: { ...(v?.mesh ?? {}) }, preview: keys(v?.preview), lamps: keys(v?.lamps) ?? [] };
  } catch {
    return { mesh: {}, preview: null, lamps: [] };
  }
}

function write(s: Saved): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Storage blocked: the choice lasts as long as the screen.
  }
}

export function savedMeshPick(mac: string): MeshPick | null {
  const p = read().mesh[mac.toUpperCase()];
  if (p === "all") return "all";
  return Array.isArray(p) ? p.filter((n) => Number.isInteger(n)) : null;
}

export function saveMeshPick(mac: string, pick: MeshPick): void {
  const s = read();
  s.mesh[mac.toUpperCase()] = pick;
  write(s);
}

export function savedPreviewPick(): string[] | null {
  return read().preview;
}

export function savePreviewPick(keys: readonly string[]): void {
  write({ ...read(), preview: [...keys] });
}

export function savedLampPick(): string[] {
  return read().lamps;
}

export function saveLampPick(keys: readonly string[]): void {
  write({ ...read(), lamps: [...keys] });
}
