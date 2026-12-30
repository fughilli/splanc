/**
 * "Clean up saved looks": the looks a lamp keeps for effects this app doesn't know
 * (net/savedLooks.ts). There is no fixed button for it: it is offered where saving a look is
 * refused for lack of room, and with the lamp's storage while there is something to clean
 * up. The sheet lists what would go and is itself the one confirmation.
 */

import { effectStore } from "../../store/effectStore";
import {
  countLooks,
  deviceHasLookCleanup,
  lookSetText,
  looksText,
  readSavedLooks,
  removeLooks,
  unknownLooks,
  type SavedLooksClient,
  type SavedLookSet,
} from "../../net/savedLooks";
import { Button, Sheet, toast } from "../kit";

let styled = false;
function installStyles(): void {
  if (styled) return;
  styled = true;
  const s = document.createElement("style");
  s.textContent = `
.sl-text { margin: 0 0 var(--sp-4); color: var(--text-dim); font-size: 0.875rem; line-height: 1.5; }
.sl-list { display: flex; flex-direction: column; gap: var(--sp-3); }
.sl-row { display: flex; align-items: center; gap: var(--sp-4); min-height: 44px; cursor: pointer; }
.sl-row input { width: 20px; height: 20px; flex: none; accent-color: var(--accent); }
.sl-row > span { min-width: 0; display: flex; flex-direction: column; gap: 2px; overflow-wrap: anywhere; }
.sl-row small { color: var(--text-dim); font-size: 0.875rem; }
`;
  document.head.append(s);
}

/**
 * The looks to offer, or [] when there are none, the lamp can't (older firmware), won't
 * (a visitor on a kiosk) or didn't answer. Also [] when the app's own library can't be read:
 * then every effect would look unknown.
 */
export async function looksToCleanUp(client: SavedLooksClient): Promise<SavedLookSet[]> {
  if (!deviceHasLookCleanup(client.welcome)) return [];
  try {
    const known = await effectStore.list();
    if (known.length === 0) return [];
    return unknownLooks(await readSavedLooks(client), known.map((e) => e.id));
  } catch {
    return [];
  }
}

/** Opens the list. `onRemoved` runs once something was removed. */
export function openSavedLooksSheet(client: SavedLooksClient, sets: SavedLookSet[], onRemoved: () => void): void {
  installStyles();
  const sheet = Sheet("Clean up saved looks");
  const picked = new Set(sets.map((s) => s.key));
  let busy = false;
  let done = 0;

  const text = document.createElement("p");
  text.className = "sl-text";
  text.textContent =
    "This lamp keeps looks for effects this app doesn't know. They may have been saved from another phone or computer. Removed looks can't be brought back.";
  const list = document.createElement("div");
  list.className = "sl-list";
  const boxes = sets.map((s) => {
    const row = document.createElement("label");
    row.className = "sl-row";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = true;
    box.addEventListener("change", () => {
      if (box.checked) picked.add(s.key);
      else picked.delete(s.key);
      paint();
    });
    const what = document.createElement("span");
    const title = document.createElement("strong");
    title.textContent = "Unknown effect";
    const looks = document.createElement("small");
    looks.textContent = lookSetText(s);
    what.append(title, looks);
    row.append(box, what);
    list.append(row);
    return box;
  });
  sheet.body.append(text, list);

  const go = Button({ label: "", variant: "danger", block: true, onClick: () => void remove() });
  sheet.footer.append(go);

  function paint(): void {
    const n = countLooks(sets.filter((s) => picked.has(s.key)));
    go.querySelector("span")!.textContent = busy ? `Removing… ${Math.min(done, n)} of ${n}` : n > 0 ? `Remove ${looksText(n)}` : "Nothing selected";
    go.disabled = busy || n === 0;
    for (const b of boxes) b.disabled = busy;
  }

  async function remove(): Promise<void> {
    if (busy || picked.size === 0) return;
    busy = true;
    done = 0;
    paint();
    try {
      const r = await removeLooks(client, [...picked], (n) => {
        done = n;
        paint();
      });
      toast(
        r.left > 0
          ? `Removed ${looksText(r.removed)}. ${looksText(r.left)} couldn't be removed.`
          : `Removed ${looksText(r.removed)}`,
        r.left > 0 ? { error: true } : {},
      );
      sheet.close();
      onRemoved();
    } catch (e) {
      busy = false;
      paint();
      toast(
        (e as { code?: string } | null)?.code === "kiosk_locked"
          ? "The lamp is locked. Unlock it under Kiosk mode in its details, then try again."
          : "The lamp didn't answer. Some looks may already be gone; try again.",
        { error: true },
      );
    }
  }
  paint();
}
