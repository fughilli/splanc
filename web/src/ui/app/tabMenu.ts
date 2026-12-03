/**
 * Per-tab actions for the compact app menu and the desktop shell. The tab
 * can put an action in the desktop sidebar. Other actions use the details
 * column.
 *
 * A screen sets its items in `onMount` and clears them (`setTabMenuItems([])`)
 * in `onUnmount`, so leaving the tab drops them.
 */

import type { IconName } from "../kit";

export interface TabMenuItem {
  icon: IconName;
  label: string;
  onClick: () => void;
  desktop?: "sidebar";
}

let current: TabMenuItem[] = [];
const listeners = new Set<(items: TabMenuItem[]) => void>();

export function setTabMenuItems(items: TabMenuItem[]): void {
  current = items;
  for (const fn of listeners) fn(current);
}

export function getTabMenuItems(): TabMenuItem[] {
  return current;
}

export function subscribeTabMenu(fn: (items: TabMenuItem[]) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
