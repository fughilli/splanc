/**
 * Lamps left faded to black in Show Mode, wholly or partly. The dark is a black effect on
 * the empty deck (ui/screens/showEmptyDeck.ts), so nothing else in the app would say why a
 * lamp that plays something is dark. Kept across app starts: the phone may close mid-show.
 */

const KEY = "splanc.show-dark";

export interface ShowDark {
  /** The deck with the black on it. */
  deck: 0 | 1;
  /** Which mesh members were in the show with the lamp (null: the lamp alone). */
  members: "all" | readonly number[] | null;
}

const subs = new Set<() => void>();
let marks: Record<string, ShowDark> | null = null;

function load(): Record<string, ShowDark> {
  if (marks) return marks;
  try {
    marks = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, ShowDark>;
  } catch {
    marks = {};
  }
  return marks;
}

export function showDark(deviceId: string | null): ShowDark | null {
  return (deviceId !== null && load()[deviceId]) || null;
}

export function setShowDark(deviceId: string | null, dark: ShowDark | null): void {
  if (deviceId === null) return;
  const all = load();
  if (JSON.stringify(all[deviceId] ?? null) === JSON.stringify(dark)) return;
  if (dark) all[deviceId] = dark;
  else delete all[deviceId];
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* private mode: this session still knows */
  }
  for (const fn of subs) fn();
}

export function subscribeShowDark(fn: () => void): () => void {
  subs.add(fn);
  return () => subs.delete(fn);
}
