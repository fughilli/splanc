/**
 * Folders in the Show Mode effects list: one folder at a time, so a set's effects
 * are the whole list and an encoder stays inside it. Folders are the library's own
 * (folders.ts): implicit, one per effect.
 */

/** "all", "none" (effects in no folder), or a folder by name. */
export type FolderView = "all" | "none" | `folder:${string}`;

export interface FolderTab {
  view: FolderView;
  label: string;
  count: number;
}

type Foldered = { folder?: string };
const nameOf = (e: Foldered): string => (e.folder ?? "").trim();
const viewOf = (e: Foldered): FolderView => (nameOf(e) ? `folder:${nameOf(e)}` : "none");

/** The folder tabs, alphabetical between All and Ungrouped; none without folders. */
export function folderTabs(library: Foldered[]): FolderTab[] {
  const counts = new Map<string, number>();
  for (const e of library) if (nameOf(e)) counts.set(nameOf(e), (counts.get(nameOf(e)) ?? 0) + 1);
  if (counts.size === 0) return [];
  const tabs: FolderTab[] = [{ view: "all", label: "All", count: library.length }];
  for (const name of [...counts.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) {
    tabs.push({ view: `folder:${name}`, label: name, count: counts.get(name)! });
  }
  const loose = library.filter((e) => !nameOf(e)).length;
  if (loose) tabs.push({ view: "none", label: "Ungrouped", count: loose });
  return tabs;
}

export function inFolder<T extends Foldered>(library: T[], view: FolderView): T[] {
  return view === "all" ? library : library.filter((e) => viewOf(e) === view);
}

/** `view` if it still has a tab, else "all" (its last effect moved out or was deleted). */
export function validView(tabs: FolderTab[], view: string | null): FolderView {
  return tabs.find((t) => t.view === view)?.view ?? "all";
}

const KEY = "ledmapper.showFolder";
export function savedFolderView(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
export function saveFolderView(view: FolderView): void {
  try {
    localStorage.setItem(KEY, view);
  } catch {
    // Storage unavailable: the choice lasts until the screen closes.
  }
}
