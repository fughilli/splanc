/**
 * Dragging for the Show Mode crossfader. A native range only moves when its thumb
 * is grabbed (iOS), which is easy to miss mid-show, so the whole strip is the
 * target: a finger anywhere on it moves the fader by how far it travels, never
 * jumping to where it landed. A mouse press off the thumb still jumps there.
 */

/** Whether `deck` reaches the lights with the fader at `crossfade` (0 = A, 1 = B). Within
 * half a percent of the other end it doesn't: the readout says A or B there too. */
export function deckIsLive(deck: 0 | 1, crossfade: number): boolean {
  return deck === 0 ? crossfade < 0.995 : crossfade > 0.005;
}

export interface DragStart {
  /** Fader position (0..1) when the drag began. */
  value: number;
  x: number;
}

/** The fader position for a pointer now at `x`; `travel` is the thumb's range in px. */
export function dragValue(start: DragStart, x: number, travel: number): number {
  if (travel <= 0) return start.value;
  return Math.min(1, Math.max(0, start.value + (x - start.x) / travel));
}

/** Where a drag starts: the current position, or for a mouse press off the thumb,
 * the position that centers the thumb under it. */
export function dragStart(
  value: number, x: number, track: { left: number; width: number }, thumb: number, mouse: boolean,
): DragStart {
  const travel = track.width - thumb;
  const center = track.left + thumb / 2 + value * travel;
  if (!mouse || travel <= 0 || Math.abs(x - center) <= thumb / 2) return { value, x };
  return { value: Math.min(1, Math.max(0, (x - track.left - thumb / 2) / travel)), x };
}

/** Make all of `area` drag `input` (a range in it, which keeps the keyboard). */
export function attachCrossfaderDrag(
  area: HTMLElement,
  input: HTMLInputElement,
  opts: { value: () => number; onGrab: () => void; onMove: (value: number) => void },
): void {
  let drag: { id: number; start: DragStart; travel: number } | null = null;
  area.addEventListener("pointerdown", (e) => {
    if (drag || e.button !== 0) return;
    e.preventDefault();
    opts.onGrab();
    const track = input.getBoundingClientRect();
    const thumb = parseFloat(getComputedStyle(input).getPropertyValue("--xf-thumb-px")) || 48;
    const before = opts.value();
    const start = dragStart(before, e.clientX, track, thumb, e.pointerType === "mouse");
    drag = { id: e.pointerId, start, travel: track.width - thumb };
    area.setPointerCapture(e.pointerId);
    input.focus({ preventScroll: true });
    if (start.value !== before) opts.onMove(start.value);
  });
  area.addEventListener("pointermove", (e) => {
    if (drag?.id === e.pointerId) opts.onMove(dragValue(drag.start, e.clientX, drag.travel));
  });
  const end = (e: PointerEvent): void => {
    if (drag?.id === e.pointerId) drag = null;
  };
  area.addEventListener("pointerup", end);
  area.addEventListener("pointercancel", end);
  area.addEventListener("lostpointercapture", end);
}
