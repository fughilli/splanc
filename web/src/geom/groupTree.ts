/**
 * A fixture's LED groups as a short outline (docs/design/led-groups.md §6): the agent's
 * fixture summary (`groups.tree`) and get_groups' `tree_text`, and the web AI prompt's
 * FIXTURE GROUPS block. Pure.
 */

import { resolveGroups, type LedGroupsDoc } from "./ledGroups";

export interface GroupTreeEntry {
  path: string;
  /** Members (the group and its descendants). */
  leds: number;
  /** Child names: the last segment of each child path, in child order. */
  children: string[];
}

const last = (p: string) => p.slice(p.lastIndexOf(".") + 1);

/** The top two levels of the group tree: each top-level group, then each second-level
 * group that has children of its own; at most `maxEntries`. */
export function groupTreeLines(doc: LedGroupsDoc | null | undefined, ledCount: number, maxEntries = 64): GroupTreeEntry[] {
  if (!doc || doc.groups.length === 0) return [];
  const res = resolveGroups(doc, ledCount);
  const out: GroupTreeEntry[] = [];
  const entry = (p: string): GroupTreeEntry => {
    const g = res.byPath.get(p)!;
    return { path: p, leds: g.members.length, children: g.children.map(last) };
  };
  for (const r of res.roots) {
    if (out.length >= maxEntries) break;
    out.push(entry(r));
    for (const c of res.byPath.get(r)!.children) {
      if (out.length >= maxEntries) break;
      if (res.byPath.get(c)!.children.length > 0) out.push(entry(c));
    }
  }
  return out;
}

/** The whole tree as an indented outline with LED counts, for a model to read. */
export function groupTreeText(doc: LedGroupsDoc | null | undefined, ledCount: number, maxLines = 200): string {
  if (!doc || doc.groups.length === 0) return "(no groups)";
  const res = resolveGroups(doc, ledCount);
  const lines: string[] = [];
  const walk = (p: string, depth: number) => {
    const g = res.byPath.get(p)!;
    if (lines.length < maxLines) lines.push(`${"  ".repeat(depth)}${last(p)} (${g.members.length} LEDs)`);
    for (const c of g.children) walk(c, depth + 1);
  };
  for (const r of res.roots) walk(r, 0);
  const total = res.byPath.size;
  if (total > lines.length) lines.push(`… ${total - lines.length} more`);
  return lines.join("\n");
}
