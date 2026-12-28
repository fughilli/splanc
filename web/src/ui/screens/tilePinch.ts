/**
 * Pinch a tile grid to fit more or fewer tiles across. The size kept is the tile's
 * width; the grid fits a whole number of those across whatever width it has, so the
 * choice carries over when the app's window (or a folding phone) changes size.
 */

const MIN_TILE = 40;
const MIN_COLUMNS = 2;
const GLIDE_MS = 200;

/** How many tiles of about `size` fit across `width`. */
export function columnsFor(width: number, gap: number, size: number): number {
  const most = Math.max(MIN_COLUMNS, Math.floor((width + gap) / (MIN_TILE + gap)));
  return Math.min(most, Math.max(MIN_COLUMNS, Math.round((width + gap) / (size + gap))));
}

/** The tile width that makes `columns` fill `width`, a hair under so rounding can't drop one. */
export function tileSize(width: number, gap: number, columns: number): number {
  return Math.floor(((width - gap * (columns - 1)) / columns) * 10) / 10 - 0.1;
}

export interface TilePinch {
  enabled: () => boolean;
  /** The size to start with, in px; undefined for the stylesheet's. */
  size: number | undefined;
  /** The pinch ended on a new size. */
  onSize: (size: number) => void;
  /** What scrolls the tiles (default: the page). */
  scroller?: HTMLElement;
}

export function installTilePinch(list: HTMLElement, opts: TilePinch): void {
  let size = opts.size;
  let resized = false;
  let pinch: { distance: number; tile: number; columns: number } | undefined;
  let wheelTimer: ReturnType<typeof setTimeout> | undefined;
  if (size !== undefined) list.style.setProperty("--tile-size", `${size}px`);

  const grid = () => {
    const style = getComputedStyle(list);
    const tracks = style.gridTemplateColumns.split(" ");
    return { width: list.clientWidth, gap: parseFloat(style.columnGap) || 0, columns: tracks.length, tile: parseFloat(tracks[0]!) };
  };

  /** Lay the grid out with `columns`, keeping the tile under the fingers in place while the rest glide. */
  function setColumns(columns: number, x: number, y: number): void {
    const { width, gap } = grid();
    const items = [...list.children] as HTMLElement[];
    const before = items.map((item) => item.getBoundingClientRect());
    const held = nearest(before, x, y);
    size = tileSize(width, gap, columns);
    resized = true;
    list.style.setProperty("--tile-size", `${size}px`);
    const scroller = opts.scroller ?? list.closest<HTMLElement>(".shell-outlet");
    if (scroller && held >= 0) {
      const now = items[held]!.getBoundingClientRect();
      scroller.scrollTop += now.top + now.height / 2 - (before[held]!.top + before[held]!.height / 2);
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const after = items.map((item) => item.getBoundingClientRect());
    items.forEach((item, i) => {
      const from = before[i]!;
      const to = after[i]!;
      if (!onScreen(from) && !onScreen(to)) return;
      const heading = item.classList.contains("library-section-head");
      const scale = heading || to.width === 0 ? 1 : from.width / to.width;
      for (const old of item.getAnimations()) if (old.id === "tile-pinch") old.cancel();
      item.animate(
        [{ transformOrigin: "0 0", transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${scale})` },
          { transformOrigin: "0 0", transform: "none" }],
        { id: "tile-pinch", duration: GLIDE_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" },
      );
    });
  }

  function begin(distance: number): void {
    const { tile, columns } = grid();
    pinch = { distance, tile, columns };
  }

  function move(distance: number, x: number, y: number): void {
    if (!pinch) return;
    const { width, gap } = grid();
    const want = pinch.tile * (distance / pinch.distance);
    const columns = columnsFor(width, gap, want);
    if (columns === pinch.columns) return;
    pinch.columns = columns;
    setColumns(columns, x, y);
  }

  function end(): void {
    if (!pinch) return;
    pinch = undefined;
    if (resized && size !== undefined) opts.onSize(size);
    resized = false;
  }

  const spread = (t: TouchList) => Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY);
  list.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 2 || !opts.enabled()) {
      end();
      return;
    }
    if (e.cancelable) e.preventDefault(); // neither a tap nor a scroll
    begin(Math.max(1, spread(e.touches)));
  }, { passive: false });
  list.addEventListener("touchmove", (e) => {
    if (!pinch || e.touches.length !== 2) return;
    if (e.cancelable) e.preventDefault();
    const [a, b] = [e.touches[0]!, e.touches[1]!];
    move(spread(e.touches), (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
  }, { passive: false });
  list.addEventListener("touchend", end);
  list.addEventListener("touchcancel", end);

  // A trackpad pinch arrives as wheel events with Ctrl held.
  let zoom = 1;
  list.addEventListener("wheel", (e) => {
    if (!e.ctrlKey || !opts.enabled()) return;
    e.preventDefault();
    if (!pinch) {
      zoom = 1;
      begin(1);
    }
    zoom *= Math.exp(-e.deltaY / 100);
    move(zoom, e.clientX, e.clientY);
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(end, 200);
  }, { passive: false });
}

function onScreen(r: DOMRect): boolean {
  return r.bottom > 0 && r.top < innerHeight;
}

function nearest(rects: DOMRect[], x: number, y: number): number {
  let best = -1;
  let bestDistance = Infinity;
  rects.forEach((r, i) => {
    const d = Math.hypot(r.left + r.width / 2 - x, r.top + r.height / 2 - y);
    if (d < bestDistance) [best, bestDistance] = [i, d];
  });
  return best;
}
