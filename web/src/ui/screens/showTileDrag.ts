/**
 * Dragging a tile from Show Mode's list onto a deck. The list also scrolls, so a
 * finger picks a tile up by holding it a moment, or at once by moving sideways (or any
 * way, when the list has nowhere to scroll); a mouse by moving it.
 */

const HOLD_MS = 220;
const MOUSE_SLOP_PX = 5;
const TOUCH_SLOP_PX = 8;

/** The deck under a point: `area` holds deck A on the left and B on the right. */
export function deckAt(x: number, y: number, area: { left: number; right: number; top: number; bottom: number }): 0 | 1 | null {
  if (x < area.left || x > area.right || y < area.top || y > area.bottom) return null;
  return x < (area.left + area.right) / 2 ? 0 : 1;
}

/** What a press that has moved by (dx, dy) without being held turns into. */
export function pressBecomes(dx: number, dy: number, mouse: boolean, scrolls: boolean): "press" | "drag" | "scroll" {
  if (Math.hypot(dx, dy) < (mouse ? MOUSE_SLOP_PX : TOUCH_SLOP_PX)) return "press";
  return mouse || !scrolls || Math.abs(dx) > Math.abs(dy) ? "drag" : "scroll";
}

export interface TileDrag {
  /** The decks' row. */
  decks: HTMLElement;
  /** A tile dropped on either deck goes to both: they light up together. */
  whole?: boolean;
  onDrop: (tile: HTMLElement, deck: 0 | 1) => void;
}

/** Make the `.show-tile`s in `list` draggable. Returns a stop function. */
export function installTileDrag(list: HTMLElement, opts: TileDrag): () => void {
  let press: { id: number; tile: HTMLElement; x: number; y: number; mouse: boolean; hold?: ReturnType<typeof setTimeout> } | null = null;
  let ghost: HTMLElement | null = null;
  let over: 0 | 1 | null = null;
  let touch = false;
  let swallowClick = false;

  function moveTo(x: number, y: number): void {
    if (!ghost) return;
    ghost.style.transform = `translate(${x}px, ${y}px) translate(-50%, -60%)`;
    over = deckAt(x, y, opts.decks.getBoundingClientRect());
    opts.decks.dataset["drop"] = over === null ? "none" : opts.whole ? "all" : String(over);
  }

  function pickUp(x: number, y: number): void {
    if (!press || ghost) return;
    clearTimeout(press.hold);
    ghost = ghostOf(press.tile);
    document.body.append(ghost);
    press.tile.classList.add("show-tile--held");
    // On a short screen the decks may have scrolled away.
    opts.decks.scrollIntoView?.({ block: "nearest" });
    moveTo(x, y);
  }

  function stop(): void {
    if (press) {
      clearTimeout(press.hold);
      press.tile.classList.remove("show-tile--held");
    }
    ghost?.remove();
    ghost = null;
    press = null;
    over = null;
    delete opts.decks.dataset["drop"];
  }

  const down = (e: PointerEvent): void => {
    touch = e.pointerType !== "mouse";
    swallowClick = false;
    if (press) {
      stop(); // a second finger: a pinch
      return;
    }
    const tile = (e.target as Element).closest<HTMLElement>(".show-tile");
    if (!tile || e.button !== 0) return;
    const { clientX: x, clientY: y } = e;
    press = { id: e.pointerId, tile, x, y, mouse: !touch };
    if (touch) press.hold = setTimeout(() => pickUp(x, y), HOLD_MS);
  };
  const move = (e: PointerEvent): void => {
    if (press?.id !== e.pointerId) return;
    if (!ghost) {
      const what = pressBecomes(e.clientX - press.x, e.clientY - press.y, press.mouse, list.scrollHeight > list.clientHeight + 1);
      if (what === "scroll") stop();
      else if (what === "drag") pickUp(e.clientX, e.clientY);
    }
    moveTo(e.clientX, e.clientY);
  };
  const up = (e: PointerEvent): void => {
    if (press?.id !== e.pointerId) return;
    const { tile } = press;
    const deck = ghost ? over : null;
    swallowClick = ghost !== null;
    stop();
    if (deck !== null) opts.onDrop(tile, deck);
  };
  const cancel = (e: PointerEvent): void => {
    if (press?.id === e.pointerId) stop();
  };
  const key = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || !ghost) return;
    e.preventDefault();
    stop();
  };
  // Runs after pointermove: keeps the list from scrolling under a tile being carried.
  const hold = (e: TouchEvent): void => {
    if (ghost && e.cancelable) e.preventDefault();
  };
  const click = (e: Event): void => {
    if (!swallowClick) return;
    swallowClick = false;
    e.stopPropagation();
    e.preventDefault();
  };
  // A held finger would open the browser's menu.
  const menu = (e: Event): void => {
    if (touch && (e.target as Element).closest(".show-tile")) e.preventDefault();
  };
  // The browser's own drag (of a link or image) would end this one.
  const native = (e: Event): void => e.preventDefault();

  list.addEventListener("pointerdown", down);
  list.addEventListener("touchmove", hold, { passive: false });
  list.addEventListener("click", click, true);
  list.addEventListener("contextmenu", menu);
  list.addEventListener("dragstart", native);
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
  window.addEventListener("keydown", key, true);
  return () => {
    stop();
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("keydown", key, true);
  };
}

/** A copy of the tile to carry, with what its previews show right now. */
function ghostOf(tile: HTMLElement): HTMLElement {
  const copy = tile.cloneNode(true) as HTMLElement;
  copy.removeAttribute("id");
  copy.setAttribute("aria-hidden", "true");
  copy.classList.add("show-tile--ghost");
  copy.querySelector(".show-tile-cues")?.remove();
  copy.style.width = `${Math.max(72, tile.offsetWidth)}px`;
  const from = tile.querySelectorAll("canvas");
  copy.querySelectorAll("canvas").forEach((canvas, i) => {
    const source = from[i];
    if (!source?.width) return;
    canvas.width = source.width;
    canvas.height = source.height;
    canvas.getContext("2d")?.drawImage(source, 0, 0);
  });
  return copy;
}
