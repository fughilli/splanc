/**
 * Fade a scroller's content out at an edge it can still scroll past (`.edge-fade`
 * in desktop.css masks by these two lengths). The fade grows with the distance
 * left, so it comes and goes with the scroll instead of switching on.
 */

export const EDGE_FADE_PX = 32;

/** Fade lengths for a scroll position. A pixel of rounding is not scrollable. */
export function fadeLengths(scrollTop: number, clientHeight: number, scrollHeight: number): { top: number; bottom: number } {
  const clamp = (left: number): number => (left > 1 ? Math.min(EDGE_FADE_PX, Math.round(left)) : 0);
  return { top: clamp(scrollTop), bottom: clamp(scrollHeight - clientHeight - scrollTop) };
}

export function attachEdgeFade(scroller: HTMLElement): void {
  scroller.classList.add("edge-fade");
  let shown = "";
  const update = (): void => {
    const { top, bottom } = fadeLengths(scroller.scrollTop, scroller.clientHeight, scroller.scrollHeight);
    if (shown === `${top} ${bottom}`) return;
    shown = `${top} ${bottom}`;
    scroller.style.setProperty("--fade-top", `${top}px`);
    scroller.style.setProperty("--fade-bottom", `${bottom}px`);
  };
  scroller.addEventListener("scroll", update, { passive: true });
  if (typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(update);
  observer.observe(scroller);
  for (const child of Array.from(scroller.children)) observer.observe(child);
}
