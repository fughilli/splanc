/**
 * How a library lists its items: rows with their names ("list"), or a grid of
 * previews only ("tiles"). Remembered per library on this device.
 */

import { IconButton, icon } from "../kit";
import { installTilePinch } from "./tilePinch";

export type LibraryView = "list" | "tiles";
export type LibraryScope = "effects" | "maps" | "show";

const viewKey = (scope: LibraryScope): string => `splanc.library-view.${scope}`;

const sizeKey = (scope: LibraryScope): string => `splanc.library-tile-size.${scope}`;

function readTileSize(scope: LibraryScope): number | undefined {
  try {
    return Number(localStorage.getItem(sizeKey(scope))) || undefined;
  } catch {
    return undefined;
  }
}

export function readLibraryView(scope: LibraryScope): LibraryView {
  try {
    return localStorage.getItem(viewKey(scope)) === "tiles" ? "tiles" : "list";
  } catch {
    return "list";
  }
}

export interface LibraryViewControl {
  button: HTMLButtonElement;
  view: () => LibraryView;
}

/** The toolbar button that switches between the two; each of `lists` gets the tile layout's
 * class, and a pinch on its tiles changes their size (`onTileSize` runs after).
 * `ownScroll`: the lists scroll themselves, not the page. */
export function libraryViewControl(
  scope: LibraryScope, target: HTMLElement | readonly HTMLElement[], onChange: () => void, onTileSize?: () => void,
  ownScroll = false,
): LibraryViewControl {
  const lists = target instanceof Array ? target : [target as HTMLElement];
  let view = readLibraryView(scope);
  const button = IconButton("tiles", {
    className: "library-view-toggle",
    onClick: () => {
      view = view === "tiles" ? "list" : "tiles";
      try {
        localStorage.setItem(viewKey(scope), view);
      } catch { /* Storage can be unavailable in a private context. */ }
      sync();
      onChange();
    },
  });
  // The button shows, and names, the view a tap switches to.
  function sync(): void {
    const tiles = view === "tiles";
    const label = tiles ? "Show as list" : "Show as tiles";
    for (const list of lists) list.classList.toggle("maps-list--tiles", tiles);
    button.replaceChildren(icon(tiles ? "list" : "tiles"));
    button.title = label;
    button.setAttribute("aria-label", label);
  }
  sync();
  for (const list of lists) installTilePinch(list, {
    enabled: () => view === "tiles",
    size: readTileSize(scope),
    ...(ownScroll ? { scroller: list } : {}),
    onSize: (size) => {
      for (const other of lists) other.style.setProperty("--tile-size", `${size}px`);
      try {
        localStorage.setItem(sizeKey(scope), String(size));
      } catch { /* Storage can be unavailable in a private context. */ }
      onTileSize?.();
    },
  });
  return { button, view: () => view };
}
