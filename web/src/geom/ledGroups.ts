/**
 * LED groups (docs/design/led-groups.md §1): named, nested sets of LED ids on one
 * fixture, and the four (five, with group_child_t: D-706) queries effects make on
 * them. Pure: no DOM, no protobuf runtime. Used by the agent, the app and the plots.
 *
 * The same rules are implemented in Rust (fx_compiler/src/groups.rs) and checked on
 * the device (firmware/store/src/groups.rs); the shared conformance cases in
 * shared/testdata/ledgroups pin all three together.
 *
 * Ranges are flat `[start, count, start, count, ...]` lists of LED ids (the global
 * output index: wiring order, channel 0's LEDs first).
 */

export interface LedGroupDef {
  path: string;
  ranges: number[];
  color?: number;
}
export interface LedGroupsDoc {
  mapId: string;
  groups: LedGroupDef[];
}
export const GROUP_LIMITS = { maxGroups: 128, maxDepth: 4, maxSegment: 24, maxPath: 63, maxEncodedBytes: 4096 } as const;
/** The group built-ins. `group_child_t` (D-706): the 0..1 position within whichever
 * child of the path the LED is in (the child `group_index` picks). */
export type GroupFn = "in_group" | "group_index" | "group_count" | "group_t" | "group_child_t";
export interface GroupIssue {
  path?: string;
  code: "bad_path" | "duplicate" | "out_of_range" | "too_many" | "too_large" | "empty_range";
  msg: string;
}

const SEGMENT = /^[a-z0-9_]{1,24}$/;

/** Whether `path` is a valid group path (§1.1): 1..4 dot-separated segments of
 * `[a-z0-9_]{1,24}`, at most 63 bytes. */
export function isValidGroupPath(path: string): boolean {
  if (path.length === 0 || path.length > GROUP_LIMITS.maxPath) return false;
  const segs = path.split(".");
  return segs.length <= GROUP_LIMITS.maxDepth && segs.every((s) => SEGMENT.test(s));
}

// -- encoded size (exact protobuf length of the LedGroups message) -------------

function varintLen(v: number): number {
  let n = 1;
  let x = Math.floor(v / 128);
  while (x > 0) {
    n++;
    x = Math.floor(x / 128);
  }
  return n;
}
function utf8Len(s: string): number {
  return new TextEncoder().encode(s).length;
}
function ldLen(fieldTag: number, payload: number): number {
  return varintLen(fieldTag) + varintLen(payload) + payload;
}

/** The exact length of `doc` encoded as a `LedGroups` message (what the device
 * checks against the 4096-byte limit). Equals `encodeLedGroups(doc).length`. */
export function encodedGroupsSize(doc: LedGroupsDoc): number {
  let n = doc.mapId ? ldLen(0x0a, utf8Len(doc.mapId)) : 0;
  for (const g of doc.groups) {
    let body = g.path ? ldLen(0x0a, utf8Len(g.path)) : 0;
    if (g.ranges.length > 0) {
      let packed = 0;
      for (const v of g.ranges) packed += varintLen(v >>> 0);
      body += ldLen(0x12, packed);
    }
    if (g.color) body += 1 + varintLen(g.color >>> 0);
    n += ldLen(0x12, body);
  }
  return n;
}

// -- validation / normalization -------------------------------------------------

/** Everything wrong with `doc` for a map of `ledCount` LEDs; empty = valid (the
 * device would accept it, given the same map id). */
export function validateGroups(doc: LedGroupsDoc, ledCount: number): GroupIssue[] {
  const out: GroupIssue[] = [];
  if (doc.groups.length > GROUP_LIMITS.maxGroups) {
    out.push({
      code: "too_many",
      msg: `${doc.groups.length} groups: at most ${GROUP_LIMITS.maxGroups} per fixture`,
    });
  }
  const seen = new Set<string>();
  for (const g of doc.groups) {
    const path = g.path;
    if (!isValidGroupPath(path)) {
      out.push({
        path,
        code: "bad_path",
        msg: `group name '${path}': use 1-4 dot-separated names of a-z, 0-9 and _ (e.g. "tips.tip3")`,
      });
    }
    if (seen.has(path)) out.push({ path, code: "duplicate", msg: `two groups are named '${path}'` });
    seen.add(path);
    const r = g.ranges;
    if (r.length % 2 !== 0) {
      out.push({ path, code: "empty_range", msg: `group '${path}': ranges must be [start, count] pairs` });
    }
    for (let i = 0; i + 1 < r.length; i += 2) {
      const start = r[i]!;
      const count = r[i + 1]!;
      if (!Number.isInteger(count) || count < 1) {
        out.push({ path, code: "empty_range", msg: `group '${path}': a range of ${count} LEDs` });
      } else if (!Number.isInteger(start) || start < 0 || start + count > ledCount) {
        out.push({
          path,
          code: "out_of_range",
          msg: `group '${path}': LEDs ${start}..${start + count - 1} are past the map's ${ledCount} LEDs`,
        });
      }
    }
  }
  const size = encodedGroupsSize(doc);
  if (size > GROUP_LIMITS.maxEncodedBytes) {
    out.push({
      code: "too_large",
      msg: `the groups take ${size} bytes: at most ${GROUP_LIMITS.maxEncodedBytes} (use fewer, longer LED runs)`,
    });
  }
  return out;
}

/** Sorted, merged ranges (no overlap, no adjacency) for every group, in the same
 * group order. Colour 0 / undefined stays as it is. */
export function normalizeGroups(doc: LedGroupsDoc): LedGroupsDoc {
  return {
    mapId: doc.mapId,
    groups: doc.groups.map((g) => {
      const out: LedGroupDef = { path: g.path, ranges: mergeRanges(g.ranges) };
      if (g.color !== undefined) out.color = g.color;
      return out;
    }),
  };
}

function mergeRanges(ranges: number[]): number[] {
  const pairs: [number, number][] = [];
  for (let i = 0; i + 1 < ranges.length; i += 2) {
    const s = ranges[i]!;
    const c = ranges[i + 1]!;
    if (c > 0) pairs.push([s, s + c]);
  }
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: number[] = [];
  let cur: [number, number] | null = null;
  for (const p of pairs) {
    if (cur && p[0] <= cur[1]) {
      cur[1] = Math.max(cur[1], p[1]);
    } else {
      if (cur) out.push(cur[0], cur[1] - cur[0]);
      cur = [p[0], p[1]];
    }
  }
  if (cur) out.push(cur[0], cur[1] - cur[0]);
  return out;
}

/** Natural order of two segments: digit runs compare by value ("tip2" < "tip10"). */
function naturalCompare(a: string, b: string): number {
  const re = /(\d+|\D+)/g;
  const ta = a.match(re) ?? [];
  const tb = b.match(re) ?? [];
  for (let i = 0; i < Math.min(ta.length, tb.length); i++) {
    const x = ta[i]!;
    const y = tb[i]!;
    if (x === y) continue;
    const dx = /^\d/.test(x);
    const dy = /^\d/.test(y);
    if (dx && dy) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d;
      return x.length - y.length; // "01" after "1"
    }
    return x < y ? -1 : 1;
  }
  return ta.length - tb.length;
}

/** Order two paths segment by segment, naturally; a parent before its children. */
export function comparePaths(a: string, b: string): number {
  const sa = a.split(".");
  const sb = b.split(".");
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    const c = naturalCompare(sa[i]!, sb[i]!);
    if (c !== 0) return c;
  }
  return sa.length - sb.length;
}

/** The groups in natural path order (`tip2` before `tip10`, a parent before its
 * children): the default order the app and the agent write. */
export function naturalSortGroups(doc: LedGroupsDoc): LedGroupsDoc {
  return { mapId: doc.mapId, groups: [...doc.groups].sort((x, y) => comparePaths(x.path, y.path)) };
}

/** A typed label as one valid path segment: "Face 1" -> "face_1". Lowercased,
 * accents dropped, every run of other characters one "_", trimmed to 24. "" when
 * nothing usable is left. */
export function slugSegment(label: string): string {
  const s = label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return s.slice(0, GROUP_LIMITS.maxSegment).replace(/_+$/, "");
}

// -- resolution and queries -----------------------------------------------------

export interface ResolvedGroup {
  path: string;
  /** Sorted LED ids of the group and all its descendants. */
  members: Uint32Array;
  /** Child paths (one more segment), in order of first appearance. */
  children: string[];
  /** Sorted LED ids listed directly on this group (empty for an implicit one). */
  direct: Uint32Array;
}
export interface ResolvedGroups {
  ledCount: number;
  /** Every existing path: listed and implicit (a prefix of a listed one). */
  byPath: Map<string, ResolvedGroup>;
  /** Top-level paths in order of first appearance. */
  roots: string[];
  /** The listed paths, in list order. */
  order: string[];
}

function rangeIds(ranges: number[], ledCount: number, mark: Uint8Array): void {
  for (let i = 0; i + 1 < ranges.length; i += 2) {
    const s = Math.max(0, ranges[i]!);
    const e = Math.min(ledCount, ranges[i]! + ranges[i + 1]!);
    for (let id = s; id < e; id++) mark[id] = 1;
  }
}

function marked(mark: Uint8Array): Uint32Array {
  let n = 0;
  for (const m of mark) n += m;
  const out = new Uint32Array(n);
  let k = 0;
  for (let i = 0; i < mark.length; i++) if (mark[i]) out[k++] = i;
  return out;
}

/** Resolve `doc` (§1.2) for a map of `ledCount` LEDs. Ids past the map are ignored
 * (validateGroups reports them). */
export function resolveGroups(doc: LedGroupsDoc, ledCount: number): ResolvedGroups {
  const directMark = new Map<string, Uint8Array>();
  const memberMark = new Map<string, Uint8Array>();
  const children = new Map<string, string[]>();
  const roots: string[] = [];
  const order: string[] = [];
  const touch = (p: string): void => {
    if (!memberMark.has(p)) {
      memberMark.set(p, new Uint8Array(ledCount));
      children.set(p, []);
    }
  };
  for (const g of doc.groups) {
    if (!g.path) continue;
    order.push(g.path);
    const segs = g.path.split(".");
    const own = directMark.get(g.path) ?? new Uint8Array(ledCount);
    directMark.set(g.path, own);
    rangeIds(g.ranges, ledCount, own);
    for (let d = 1; d <= segs.length; d++) {
      const p = segs.slice(0, d).join(".");
      touch(p);
      if (d === 1 && !roots.includes(p)) roots.push(p);
      if (d > 1) {
        const parent = segs.slice(0, d - 1).join(".");
        const kids = children.get(parent)!;
        if (!kids.includes(p)) kids.push(p);
      }
      const m = memberMark.get(p)!;
      for (let i = 0; i < ledCount; i++) if (own[i]) m[i] = 1;
    }
  }
  const byPath = new Map<string, ResolvedGroup>();
  for (const [path, m] of memberMark) {
    const dm = directMark.get(path);
    byPath.set(path, {
      path,
      members: marked(m),
      children: children.get(path) ?? [],
      direct: dm ? marked(dm) : new Uint32Array(0),
    });
  }
  return { ledCount, byPath, roots, order };
}

/** Index of `led` in the sorted `ids`, or -1. */
function rankOf(ids: Uint32Array, led: number): number {
  let lo = 0;
  let hi = ids.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = ids[mid]!;
    if (v === led) return mid;
    if (v < led) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** `group_t`'s integer form: q in 0..65535 for rank `rank` of `n` members. */
export function groupTq(rank: number, n: number): number {
  if (n <= 1) return 0;
  return Math.floor((rank * 65535 + Math.floor((n - 1) / 2)) / (n - 1));
}

/** The default (missing group / not a member) encoded value of each query. */
export const GROUP_DEFAULTS: Record<GroupFn, number> = {
  in_group: 0,
  group_index: -1,
  group_count: 0,
  group_t: 0,
  group_child_t: 0,
};

function childIndex(res: ResolvedGroups, g: ResolvedGroup, led: number): number {
  for (let k = 0; k < g.children.length; k++) {
    const c = res.byPath.get(g.children[k]!);
    if (c && rankOf(c.members, led) >= 0) return k;
  }
  return -1;
}

function tOf(g: ResolvedGroup, led: number): number {
  const r = rankOf(g.members, led);
  return r < 0 ? 0 : groupTq(r, g.members.length);
}

/** A query's ENCODED value for LED `led` (§1.3): in_group 0/1, group_index and
 * group_count ints, group_t / group_child_t the integer q (0..65535). A missing
 * path gives the defaults: 0, -1, 0, 0, 0. */
export function groupQuery(res: ResolvedGroups, fn: GroupFn, path: string, led: number): number {
  const g = res.byPath.get(path);
  if (!g) return GROUP_DEFAULTS[fn];
  switch (fn) {
    case "in_group":
      return rankOf(g.members, led) >= 0 ? 1 : 0;
    case "group_index":
      return childIndex(res, g, led);
    case "group_count":
      return g.children.length;
    case "group_t":
      return tOf(g, led);
    case "group_child_t": {
      const k = childIndex(res, g, led);
      if (k < 0) return 0;
      return tOf(res.byPath.get(g.children[k]!)!, led);
    }
  }
}

/** A query's value as the effect sees it: bools 0/1, ints, and the t values as
 * the f32 `q / 65535`. */
export function groupValue(res: ResolvedGroups, fn: GroupFn, path: string, led: number): number {
  const v = groupQuery(res, fn, path, led);
  return fn === "group_t" || fn === "group_child_t" ? Math.fround(Math.fround(v) / 65535) : v;
}

/** Every LED's encoded value of one query (index = LED id). */
export function groupQueryAll(res: ResolvedGroups, fn: GroupFn, path: string): Int32Array {
  const out = new Int32Array(res.ledCount);
  for (let i = 0; i < res.ledCount; i++) out[i] = groupQuery(res, fn, path, i);
  return out;
}

/** The deepest listed group with `led` directly on it (first in list order on
 * ties), or null: what a map view colours the LED by. */
export function leafGroupOf(res: ResolvedGroups, led: number): string | null {
  let best: string | null = null;
  let bestDepth = 0;
  for (const p of res.order) {
    const g = res.byPath.get(p);
    if (!g || rankOf(g.direct, led) < 0) continue;
    const depth = p.split(".").length;
    if (depth > bestDepth) {
      best = p;
      bestDepth = depth;
    }
  }
  return best;
}

/** {@link leafGroupOf} for every LED at once (index = LED id). */
export function leafGroups(res: ResolvedGroups): (string | null)[] {
  const out: (string | null)[] = new Array<string | null>(res.ledCount).fill(null);
  const depth = new Int32Array(res.ledCount);
  for (const p of res.order) {
    const g = res.byPath.get(p);
    if (!g) continue;
    const d = p.split(".").length;
    for (const id of g.direct) {
      if (d > depth[id]!) {
        depth[id] = d;
        out[id] = p;
      }
    }
  }
  return out;
}

// -- ranges ---------------------------------------------------------------------

/** LED ids as sorted, merged flat `[start, count, ...]` ranges. */
export function idsToRanges(ids: Iterable<number>): number[] {
  const sorted = [...new Set(ids)].filter((v) => Number.isInteger(v) && v >= 0).sort((a, b) => a - b);
  const out: number[] = [];
  let start = -1;
  let prev = -2;
  for (const v of sorted) {
    if (v === prev + 1) {
      prev = v;
      continue;
    }
    if (start >= 0) out.push(start, prev - start + 1);
    start = v;
    prev = v;
  }
  if (start >= 0) out.push(start, prev - start + 1);
  return out;
}

/** The sorted, distinct LED ids of flat `[start, count, ...]` ranges. */
export function rangesToIds(ranges: number[]): number[] {
  const set = new Set<number>();
  for (let i = 0; i + 1 < ranges.length; i += 2) {
    const s = ranges[i]!;
    for (let k = 0; k < ranges[i + 1]!; k++) set.add(s + k);
  }
  return [...set].sort((a, b) => a - b);
}

/** Number of id runs in flat ranges after merging (what drives a group module's
 * size: the editor shows it as "12 runs"). */
export function runCount(ranges: number[]): number {
  return mergeRanges(ranges).length / 2;
}

/** 12 distinct colours (0xRRGGBB) for groups without one, by position. */
const PALETTE = [
  0xe6194b, 0x3cb44b, 0xffe119, 0x4363d8, 0xf58231, 0x911eb4, 0x42d4f4, 0xf032e6, 0xbfef45, 0xfabed4, 0x469990,
  0xdcbeff,
] as const;

/** The automatic colour of the group at `index` (0xRRGGBB, a 12-colour palette). */
export function autoColor(index: number): number {
  const n = PALETTE.length;
  return PALETTE[((Math.trunc(index) % n) + n) % n]!;
}
