/**
 * LED groups editor (docs/design/led-groups.md §7): the pure selection and tree
 * model behind groupSelect.ts / groupsPanel.ts. No DOM, so it is unit-tested
 * directly (web/tests/groupSelectModel.test.ts).
 *
 * Screen points come from MapView.screenPositions(): CSS px, with `depth` the
 * distance along the view axis (larger = farther from the camera).
 */

import type { LedAssociation } from "@ledmapper/protocol";

export interface ScreenPt {
  id: number;
  x: number;
  y: number;
  depth: number;
}

export interface Pt2 {
  x: number;
  y: number;
}

export type SelectOp = "add" | "remove" | "toggle";
export type SelectTool = "tap" | "lasso" | "box" | "segment" | "range";

// -- geometry -----------------------------------------------------------------

/** Even-odd point-in-polygon (the polygon is closed implicitly). */
export function pointInPolygon(x: number, y: number, poly: readonly Pt2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** The view depth of the fixture's centroid: the mean LED depth. */
export function centroidDepth(pts: readonly ScreenPt[]): number {
  if (pts.length === 0) return 0;
  let s = 0;
  for (const p of pts) s += p.depth;
  return s / pts.length;
}

/** "Nearest side only": the LEDs no farther from the camera than the centroid
 * (the near half of a shell, so a lasso over one face doesn't take the far one). */
export function nearestSide(pts: readonly ScreenPt[], centroid = centroidDepth(pts)): ScreenPt[] {
  return pts.filter((p) => p.depth <= centroid);
}

export interface AreaOpts {
  nearestSide?: boolean;
}

/** Ids of the points inside a lasso polygon (fewer than 3 vertices: none). */
export function lassoSelect(pts: readonly ScreenPt[], poly: readonly Pt2[], opts: AreaOpts = {}): number[] {
  if (poly.length < 3) return [];
  const src = opts.nearestSide ? nearestSide(pts) : pts;
  return sortedUnique(src.filter((p) => pointInPolygon(p.x, p.y, poly)).map((p) => p.id));
}

/** Ids of the points inside the box spanned by two corners (any order). */
export function boxSelect(pts: readonly ScreenPt[], a: Pt2, b: Pt2, opts: AreaOpts = {}): number[] {
  const x0 = Math.min(a.x, b.x);
  const x1 = Math.max(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const y1 = Math.max(a.y, b.y);
  const src = opts.nearestSide ? nearestSide(pts) : pts;
  return sortedUnique(src.filter((p) => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1).map((p) => p.id));
}

/** The id of the point nearest (x, y) within `maxPx`, or null. Ties go to the
 * point nearer the camera, so a tap takes what is drawn on top. */
export function pickNearest(pts: readonly ScreenPt[], x: number, y: number, maxPx = 14): number | null {
  let best: ScreenPt | null = null;
  let bestD = maxPx;
  for (const p of pts) {
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bestD || (best !== null && d === bestD && p.depth < best.depth)) {
      bestD = d;
      best = p;
    }
  }
  return best ? best.id : null;
}

// -- selection set ops ----------------------------------------------------------

export function applyOp(sel: ReadonlySet<number>, ids: readonly number[], op: SelectOp): Set<number> {
  const out = new Set(sel);
  for (const id of ids) {
    if (op === "add") out.add(id);
    else if (op === "remove") out.delete(id);
    else if (out.has(id)) out.delete(id);
    else out.add(id);
  }
  return out;
}

/** The complement of `sel` within `all` (the map's LED ids). */
export function invertSelection(sel: ReadonlySet<number>, all: readonly number[]): Set<number> {
  const out = new Set<number>();
  for (const id of all) if (!sel.has(id)) out.add(id);
  return out;
}

/** Inclusive id range [from, to] (either order) clipped to 0..ledCount-1. */
export function rangeIds(from: number, to: number, ledCount: number): number[] {
  if (!Number.isFinite(from) || !Number.isFinite(to) || ledCount <= 0) return [];
  const lo = Math.max(0, Math.min(Math.floor(from), Math.floor(to)));
  const hi = Math.min(ledCount - 1, Math.max(Math.floor(from), Math.floor(to)));
  const out: number[] = [];
  for (let i = lo; i <= hi; i++) out.push(i);
  return out;
}

/** Every LED on the topology segment `ledId` is associated with (sorted), or
 * just [ledId] when it has no association. */
export function segmentIds(assoc: readonly LedAssociation[], ledId: number): number[] {
  const seg = assoc.find((a) => a.ledId === ledId)?.segmentId;
  if (seg === undefined) return [ledId];
  return sortedUnique(assoc.filter((a) => a.segmentId === seg).map((a) => a.ledId));
}

/** Count of maximal runs of consecutive ids (the module grows with runs, §13 R4). */
export function runCount(ids: Iterable<number>): number {
  const s = sortedUnique([...ids]);
  let runs = 0;
  for (let i = 0; i < s.length; i++) if (i === 0 || s[i]! !== s[i - 1]! + 1) runs++;
  return runs;
}

function sortedUnique(ids: number[]): number[] {
  return [...new Set(ids)].sort((a, b) => a - b);
}

// -- tree edits on path prefixes -------------------------------------------------

interface PathItem {
  path: string;
}

/** `p` itself or one of its descendants. */
export function isUnder(path: string, p: string): boolean {
  return path === p || path.startsWith(p + ".");
}

/** The parent path ("" = top level). */
export function parentPath(path: string): string {
  const i = path.lastIndexOf(".");
  return i < 0 ? "" : path.slice(0, i);
}

/** The last segment. */
export function leafName(path: string): string {
  return path.slice(path.lastIndexOf(".") + 1);
}

export function depthOf(path: string): number {
  return path.split(".").length - 1;
}

/** Listed groups strictly under `p` (its subgroups at any depth). */
export function descendants<G extends PathItem>(groups: readonly G[], p: string): G[] {
  return groups.filter((g) => g.path !== p && isUnder(g.path, p));
}

/**
 * Rename or move `from` (and every descendant) to `to`, keeping list order.
 * Returns null when `to` is `from` itself or one of its descendants (a cycle),
 * or when a moved path would collide with a group outside the subtree.
 */
export function renamePrefix<G extends PathItem>(groups: readonly G[], from: string, to: string): G[] | null {
  if (to === from) return groups.slice();
  if (isUnder(to, from)) return null;
  const moved = new Set(groups.filter((g) => isUnder(g.path, from)).map((g) => g.path));
  const rewrite = (p: string): string => (isUnder(p, from) ? to + p.slice(from.length) : p);
  const others = new Set(groups.filter((g) => !moved.has(g.path)).map((g) => g.path));
  for (const p of moved) if (others.has(rewrite(p))) return null;
  return groups.map((g) => (moved.has(g.path) ? { ...g, path: rewrite(g.path) } : g));
}

/** Remove `p` and all its descendants. */
export function deleteSubtree<G extends PathItem>(groups: readonly G[], p: string): G[] {
  return groups.filter((g) => !isUnder(g.path, p));
}

/** Every path that exists (listed or implied by a listed descendant), in order
 * of first appearance: the parent picker's choices. */
export function allPaths(groups: readonly PathItem[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const g of groups) {
    const segs = g.path.split(".");
    for (let i = 1; i <= segs.length; i++) {
      const p = segs.slice(0, i).join(".");
      if (!seen.has(p)) {
        seen.add(p);
        out.push(p);
      }
    }
  }
  return out;
}

export interface GroupsDiff {
  added: string[];
  removed: string[];
  changed: string[];
}

/** What sending `next` over `prev` changes, by path (for the Send sheet). */
export function diffGroups(
  prev: readonly { path: string; ranges: readonly number[]; color?: number }[],
  next: readonly { path: string; ranges: readonly number[]; color?: number }[],
): GroupsDiff {
  const key = (g: { ranges: readonly number[]; color?: number }): string => `${g.ranges.join(",")}|${g.color ?? 0}`;
  const before = new Map(prev.map((g) => [g.path, key(g)]));
  const after = new Map(next.map((g) => [g.path, key(g)]));
  const added = [...after.keys()].filter((p) => !before.has(p));
  const removed = [...before.keys()].filter((p) => !after.has(p));
  const changed = [...after.keys()].filter((p) => before.has(p) && before.get(p) !== after.get(p));
  return { added, removed, changed };
}
