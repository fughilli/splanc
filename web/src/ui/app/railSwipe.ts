/**
 * Swipe a side column open and closed (touch and pen): the desktop navigation
 * rail on the left, and the details panel on the right (mirrored).
 *
 * A swipe right on the collapsed rail expands it; a swipe left on the open rail
 * collapses it. The rail follows the finger while it moves, then snaps open or
 * closed by how far it travelled and how fast the finger was moving when it
 * lifted. The decisions are pure functions here (unit-tested in
 * tests/railSwipe.test.ts); `attachRailSwipe` wires them to pointer events.
 *
 * It never takes a gesture that belongs to something else:
 * - vertical drags scroll the rail (the axis locks once the finger has moved
 *   SLOP_PX, horizontal only within MAX_ANGLE_DEG of the horizontal; the rail is
 *   `touch-action: pan-y`, so the browser keeps the vertical pan);
 * - a touch that starts within EDGE_GUARD_PX of the screen's left edge is left
 *   to the browser's or system's back swipe;
 * - a swipe the wrong way (right on an open rail, left on a collapsed one) does
 *   nothing, so it can't fight the content's own horizontal gestures.
 */

export type Axis = "pending" | "horizontal" | "vertical";

/** Movement before the gesture picks an axis (px). */
export const SLOP_PX = 10;
/** Furthest from horizontal that still counts as a horizontal swipe (degrees). */
export const MAX_ANGLE_DEG = 30;
/** Touches starting this close to the left screen edge belong to back navigation (px). */
export const EDGE_GUARD_PX = 20;
/** A lift faster than this (px/ms) snaps in its direction, whatever the distance. */
export const FLING_PX_PER_MS = 0.4;
/** Velocity is measured over the last this-many ms of the drag. */
export const VELOCITY_WINDOW_MS = 100;

const TAN_MAX_ANGLE = Math.tan((MAX_ANGLE_DEG * Math.PI) / 180);

/** Which way the gesture is going, once it has moved far enough to tell. */
export function lockAxis(dx: number, dy: number): Axis {
  if (Math.hypot(dx, dy) < SLOP_PX) return "pending";
  return Math.abs(dy) <= Math.abs(dx) * TAN_MAX_ANGLE ? "horizontal" : "vertical";
}

export type Side = "left" | "right";

/** Whether a touch at `clientX` is left to the browser's own swipe from that edge. */
export function inEdgeGuard(clientX: number, side: Side = "left", viewportWidth = 0): boolean {
  return side === "left" ? clientX < EDGE_GUARD_PX : clientX > viewportWidth - EDGE_GUARD_PX;
}

/** `clientX` measured so that growing always means opening the column. */
export function openingX(clientX: number, side: Side): number {
  return side === "left" ? clientX : -clientX;
}

/** Whether a horizontal swipe `dx` moves the rail at all from where it started. */
export function swipeMovesRail(startCollapsed: boolean, dx: number): boolean {
  return startCollapsed ? dx > 0 : dx < 0;
}

/** How open the rail is (0 collapsed .. 1 open) after a drag of `dx` px, where
 * `travel` is the width difference between the open and the collapsed rail. */
export function openProgress(startCollapsed: boolean, dx: number, travel: number): number {
  if (!(travel > 0)) return startCollapsed ? 0 : 1;
  const p = (startCollapsed ? dx : travel + dx) / travel;
  return Math.min(1, Math.max(0, p));
}

/** Whether the rail ends up collapsed when the finger lifts. A fast lift snaps in
 * its direction; otherwise the rail goes to whichever state is nearer. */
export function releaseCollapsed(startCollapsed: boolean, dx: number, travel: number, velocity: number): boolean {
  if (Math.abs(velocity) >= FLING_PX_PER_MS) return velocity < 0;
  return openProgress(startCollapsed, dx, travel) < 0.5;
}

export interface Sample {
  t: number;
  x: number;
}

/** Horizontal velocity (px/ms) over the last VELOCITY_WINDOW_MS of samples. */
export function velocity(samples: readonly Sample[]): number {
  const last = samples.at(-1);
  if (!last) return 0;
  let first = last;
  for (let i = samples.length - 1; i >= 0; i--) {
    const s = samples[i]!;
    if (last.t - s.t > VELOCITY_WINDOW_MS) break;
    first = s;
  }
  const dt = last.t - first.t;
  return dt > 0 ? (last.x - first.x) / dt : 0;
}

export interface RailSwipeHost {
  /** The rail element the gesture starts on. */
  rail: HTMLElement;
  /** Which edge of the window the rail is on (default left). */
  side?: Side;
  /** Whether swiping applies now (the sidebar layout is showing). */
  enabled: () => boolean;
  collapsed: () => boolean;
  /** The open rail's width minus the collapsed rail's (px), measured at drag start. */
  travel: () => number;
  /** The drag began: show the open layout if it was collapsed (the width stays put). */
  begin: (startCollapsed: boolean) => void;
  /** Follow the finger: 0 collapsed .. 1 open. Not called under reduced motion. */
  follow: (progress: number) => void;
  /** The finger lifted (or the gesture was cancelled): settle into `collapsed`. */
  end: (collapsed: boolean) => void;
  reducedMotion: () => boolean;
}

/** Wire the swipe to the rail's pointer events. Returns a detach function. */
export function attachRailSwipe(host: RailSwipeHost): () => void {
  const { rail, side = "left" } = host;
  let g: {
    id: number;
    x0: number;
    y0: number;
    startCollapsed: boolean;
    axis: Axis;
    travel: number;
    samples: Sample[];
  } | null = null;

  const suppressClick = (): void => {
    // The lift after a drag is not a tap on whatever link the finger is over.
    const stop = (e: Event): void => {
      e.preventDefault();
      e.stopPropagation();
    };
    rail.addEventListener("click", stop, { capture: true, once: true });
    setTimeout(() => rail.removeEventListener("click", stop, { capture: true }), 400);
  };

  const onDown = (e: PointerEvent): void => {
    if (e.pointerType === "mouse" || !e.isPrimary || !host.enabled() || inEdgeGuard(e.clientX, side, side === "right" ? window.innerWidth : 0)) return;
    g = { id: e.pointerId, x0: openingX(e.clientX, side), y0: e.clientY, startCollapsed: host.collapsed(), axis: "pending", travel: 0, samples: [] };
  };

  const onMove = (e: PointerEvent): void => {
    if (!g || e.pointerId !== g.id) return;
    const dx = openingX(e.clientX, side) - g.x0;
    const dy = e.clientY - g.y0;
    if (g.axis === "pending") {
      const axis = lockAxis(dx, dy);
      if (axis === "pending") return;
      if (axis === "vertical" || !swipeMovesRail(g.startCollapsed, dx)) {
        g = null; // the rail's own scroll, or a swipe the wrong way
        return;
      }
      g.axis = "horizontal";
      g.travel = host.travel();
      try {
        rail.setPointerCapture(e.pointerId);
      } catch { /* the pointer is already gone */ }
      host.begin(g.startCollapsed);
    }
    e.preventDefault();
    g.samples.push({ t: e.timeStamp, x: openingX(e.clientX, side) });
    if (g.samples.length > 32) g.samples.splice(0, g.samples.length - 32);
    if (!host.reducedMotion()) host.follow(openProgress(g.startCollapsed, dx, g.travel));
  };

  const onEnd = (e: PointerEvent): void => {
    if (!g || e.pointerId !== g.id) return;
    const done = g;
    g = null;
    if (done.axis !== "horizontal") return;
    const dx = openingX(e.clientX, side) - done.x0;
    const collapsed = e.type === "pointercancel"
      ? done.startCollapsed
      : releaseCollapsed(done.startCollapsed, dx, done.travel, velocity(done.samples));
    host.end(collapsed);
    suppressClick();
  };

  rail.addEventListener("pointerdown", onDown);
  rail.addEventListener("pointermove", onMove);
  rail.addEventListener("pointerup", onEnd);
  rail.addEventListener("pointercancel", onEnd);
  return () => {
    rail.removeEventListener("pointerdown", onDown);
    rail.removeEventListener("pointermove", onMove);
    rail.removeEventListener("pointerup", onEnd);
    rail.removeEventListener("pointercancel", onEnd);
  };
}
