/**
 * How a library lists its items: rows with their names ("list"), or a grid of
 * previews only ("tiles"). Remembered per library on this device.
 */

import { IconButton, icon } from "../kit";

export type LibraryView = "list" | "tiles";
export type LibraryScope = "effects" | "maps";

const viewKey = (scope: LibraryScope): string => `splanc.library-view.${scope}`;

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

/** The toolbar button that switches between the two; `list` gets the tile layout's class. */
export function libraryViewControl(scope: LibraryScope, list: HTMLElement, onChange: () => void): LibraryViewControl {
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
    list.classList.toggle("maps-list--tiles", tiles);
    button.replaceChildren(icon(tiles ? "list" : "tiles"));
    button.title = label;
    button.setAttribute("aria-label", label);
  }
  sync();
  return { button, view: () => view };
}
