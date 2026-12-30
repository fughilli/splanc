// The desktop rail's swipe (ui/app/railSwipe.ts): axis lock, the back-swipe
// edge, follow progress, snap by distance and velocity, and the wiring to
// pointer events (reduced motion, wrong-way and vertical drags, cancel).

import assert from "node:assert/strict";
import { test } from "node:test";

import { slimPose } from "../src/ui/app/detailsMotion";
import { EDGE_FADE_PX, fadeLengths } from "../src/ui/app/edgeFade";
import {
  EDGE_GUARD_PX,
  FLING_PX_PER_MS,
  SLOP_PX,
  attachRailSwipe,
  inEdgeGuard,
  lockAxis,
  openingX,
  openProgress,
  releaseCollapsed,
  swipeMovesRail,
  velocity,
  type RailSwipeHost,
} from "../src/ui/app/railSwipe";

test("the axis waits for the slop, then locks horizontal only near the horizontal", () => {
  assert.equal(lockAxis(SLOP_PX - 1, 0), "pending");
  assert.equal(lockAxis(4, 4), "pending");
  assert.equal(lockAxis(20, 0), "horizontal");
  assert.equal(lockAxis(-20, 5), "horizontal");
  assert.equal(lockAxis(20, 11), "horizontal", "29 degrees still counts");
  assert.equal(lockAxis(20, 12), "vertical", "31 degrees is a scroll");
  assert.equal(lockAxis(3, 30), "vertical");
});

test("touches at the left screen edge are left to the back swipe", () => {
  assert.equal(inEdgeGuard(0), true);
  assert.equal(inEdgeGuard(EDGE_GUARD_PX - 1), true);
  assert.equal(inEdgeGuard(EDGE_GUARD_PX), false);
  assert.equal(inEdgeGuard(40), false);
});

test("a column on the right mirrors the swipe and guards its own edge", () => {
  assert.equal(inEdgeGuard(700 - EDGE_GUARD_PX, "right", 700), false);
  assert.equal(inEdgeGuard(699, "right", 700), true);
  assert.equal(inEdgeGuard(5, "right", 700), false);
  const dx = (from: number, to: number): number => openingX(to, "right") - openingX(from, "right");
  assert.equal(swipeMovesRail(false, dx(500, 560)), true, "right on open closes");
  assert.equal(swipeMovesRail(true, dx(680, 600)), true, "left on collapsed opens");
  assert.equal(releaseCollapsed(false, dx(500, 620), 200, 0), true);
  assert.equal(openingX(12, "left"), 12);
});

test("only a swipe toward the other state moves the rail", () => {
  assert.equal(swipeMovesRail(true, 30), true, "right on collapsed opens");
  assert.equal(swipeMovesRail(true, -30), false);
  assert.equal(swipeMovesRail(false, -30), true, "left on open closes");
  assert.equal(swipeMovesRail(false, 30), false);
});

test("the rail follows the finger, clamped to its two widths", () => {
  assert.equal(openProgress(true, 0, 160), 0);
  assert.equal(openProgress(true, 80, 160), 0.5);
  assert.equal(openProgress(true, 400, 160), 1);
  assert.equal(openProgress(true, -40, 160), 0);
  assert.equal(openProgress(false, 0, 160), 1);
  assert.equal(openProgress(false, -40, 160), 0.75);
  assert.equal(openProgress(false, -400, 160), 0);
  assert.equal(openProgress(true, 50, 0), 0, "no travel: stays where it was");
  assert.equal(openProgress(false, -50, 0), 1);
});

test("release snaps by distance, and a fling wins over distance", () => {
  // Slow lifts: past half way goes, short of it returns.
  assert.equal(releaseCollapsed(true, 90, 160, 0.1), false);
  assert.equal(releaseCollapsed(true, 60, 160, 0.1), true);
  assert.equal(releaseCollapsed(false, -90, 160, -0.1), true);
  assert.equal(releaseCollapsed(false, -60, 160, -0.1), false);
  // Flings: a short fast flick still goes; a long drag flung back returns.
  assert.equal(releaseCollapsed(true, 25, 160, FLING_PX_PER_MS), false);
  assert.equal(releaseCollapsed(false, -25, 160, -FLING_PX_PER_MS), true);
  assert.equal(releaseCollapsed(true, 150, 160, -1), true);
});

test("velocity uses only the last 100 ms of the drag", () => {
  assert.equal(velocity([]), 0);
  assert.equal(velocity([{ t: 5, x: 10 }]), 0);
  assert.equal(velocity([{ t: 0, x: 0 }, { t: 50, x: 50 }, { t: 100, x: 100 }]), 1);
  // An early slow stretch, then a quick final flick.
  const v = velocity([{ t: 0, x: 0 }, { t: 500, x: 10 }, { t: 560, x: 10 }, { t: 600, x: 50 }]);
  assert.equal(v, 0.4);
});

// -- wiring ---------------------------------------------------------------------

type Listener = (e: unknown) => void;

function fakeRail() {
  const listeners = new Map<string, Listener[]>();
  const captured: number[] = [];
  const rail = {
    addEventListener: (type: string, fn: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    removeEventListener: (type: string, fn: Listener) =>
      listeners.set(type, (listeners.get(type) ?? []).filter((f) => f !== fn)),
    setPointerCapture: (id: number) => captured.push(id),
  };
  let defaultPrevented = 0;
  const fire = (type: string, init: { x: number; y?: number; t: number; pointerType?: string | undefined; id?: number }): void => {
    const e = {
      type,
      pointerId: init.id ?? 1,
      pointerType: init.pointerType ?? "touch",
      isPrimary: true,
      clientX: init.x,
      clientY: init.y ?? 300,
      timeStamp: init.t,
      preventDefault: () => { defaultPrevented++; },
      stopPropagation: () => {},
    };
    for (const fn of listeners.get(type) ?? []) fn(e);
  };
  return { rail: rail as unknown as HTMLElement, fire, captured, prevented: () => defaultPrevented, listeners };
}

function host(rail: HTMLElement, opts: { collapsed: boolean; reduced?: boolean }) {
  const log: string[] = [];
  let collapsed = opts.collapsed;
  const h: RailSwipeHost = {
    rail,
    enabled: () => true,
    collapsed: () => collapsed,
    travel: () => 160,
    begin: (c) => log.push(`begin ${c ? "collapsed" : "open"}`),
    follow: (p) => log.push(`follow ${p.toFixed(2)}`),
    end: (c) => {
      collapsed = c;
      log.push(`end ${c ? "collapsed" : "open"}`);
    },
    reducedMotion: () => opts.reduced === true,
  };
  return { h, log, state: () => collapsed };
}

/** A drag from x0 by `steps` moves of `step` px, `dt` ms apart, then a lift. */
function drag(f: ReturnType<typeof fakeRail>, x0: number, step: number, steps: number, dt: number, extra: { pointerType?: string; dy?: number } = {}) {
  let t = 1000;
  f.fire("pointerdown", { x: x0, t, pointerType: extra.pointerType });
  let x = x0;
  let y = 300;
  for (let i = 0; i < steps; i++) {
    x += step;
    y += extra.dy ?? 0;
    t += dt;
    f.fire("pointermove", { x, y, t, pointerType: extra.pointerType });
  }
  f.fire("pointerup", { x, y, t: t + 1, pointerType: extra.pointerType });
}

test("a slow swipe right past half way opens the collapsed rail, following the finger", () => {
  const f = fakeRail();
  const { h, log, state } = host(f.rail, { collapsed: true });
  attachRailSwipe(h);
  drag(f, 30, 10, 12, 40); // 120 px at 0.25 px/ms
  assert.equal(log[0], "begin collapsed");
  assert.ok(log.includes("follow 0.50"), "follows the finger");
  assert.equal(log.at(-1), "end open");
  assert.equal(state(), false);
  assert.deepEqual(f.captured, [1], "keeps the pointer for the drag");
  assert.ok(f.prevented() > 0);
});

test("a short slow swipe snaps back; a short fast flick goes", () => {
  const slow = fakeRail();
  const a = host(slow.rail, { collapsed: true });
  attachRailSwipe(a.h);
  drag(slow, 30, 10, 5, 40); // 50 px, slow
  assert.equal(a.log.at(-1), "end collapsed");

  const fast = fakeRail();
  const b = host(fast.rail, { collapsed: true });
  attachRailSwipe(b.h);
  drag(fast, 30, 10, 5, 8); // 50 px at 1.25 px/ms
  assert.equal(b.log.at(-1), "end open");
});

test("a swipe left closes the open rail", () => {
  const f = fakeRail();
  const { h, log } = host(f.rail, { collapsed: false });
  attachRailSwipe(h);
  drag(f, 200, -12, 10, 30);
  assert.equal(log[0], "begin open");
  assert.equal(log.at(-1), "end collapsed");
});

test("vertical drags, wrong-way swipes, the edge and mice are left alone", () => {
  const cases: Array<[string, (f: ReturnType<typeof fakeRail>) => void, boolean]> = [
    ["vertical scroll", (f) => drag(f, 30, 2, 10, 30, { dy: 12 }), true],
    ["right on an open rail", (f) => drag(f, 60, 12, 10, 30), false],
    ["from the back-swipe edge", (f) => drag(f, EDGE_GUARD_PX - 5, 12, 10, 30), true],
    ["a mouse drag", (f) => drag(f, 30, 12, 10, 30, { pointerType: "mouse" }), true],
  ];
  for (const [name, run, collapsed] of cases) {
    const f = fakeRail();
    const { h, log } = host(f.rail, { collapsed });
    attachRailSwipe(h);
    run(f);
    assert.deepEqual(log, [], name);
    assert.equal(f.prevented(), 0, `${name}: the browser keeps the gesture`);
  }
});

test("under reduced motion the rail doesn't follow the finger, it just settles", () => {
  const f = fakeRail();
  const { h, log } = host(f.rail, { collapsed: true, reduced: true });
  attachRailSwipe(h);
  drag(f, 30, 10, 12, 40);
  assert.deepEqual(log, ["begin collapsed", "end open"]);
});

test("a cancelled drag returns to where it started", () => {
  const f = fakeRail();
  const { h, log } = host(f.rail, { collapsed: true });
  attachRailSwipe(h);
  f.fire("pointerdown", { x: 30, t: 0 });
  f.fire("pointermove", { x: 150, t: 50 });
  f.fire("pointercancel", { x: 150, t: 60 });
  assert.equal(log.at(-1), "end collapsed");
});

test("detaching removes every listener", () => {
  const f = fakeRail();
  const { h } = host(f.rail, { collapsed: true });
  const detach = attachRailSwipe(h);
  detach();
  for (const [type, fns] of f.listeners) assert.equal(fns.length, 0, type);
});

test("an edge fades only while there is more past it", () => {
  assert.deepEqual(fadeLengths(0, 400, 400), { top: 0, bottom: 0 }, "nothing to scroll");
  assert.deepEqual(fadeLengths(0, 400, 401), { top: 0, bottom: 0 }, "rounding");
  assert.deepEqual(fadeLengths(0, 400, 600), { top: 0, bottom: EDGE_FADE_PX });
  assert.deepEqual(fadeLengths(12, 400, 600), { top: 12, bottom: EDGE_FADE_PX }, "grows with the scroll");
  assert.deepEqual(fadeLengths(200, 400, 600), { top: EDGE_FADE_PX, bottom: 0 });
});

test("a panel button starts as the square around its icon, on the icon's spot", () => {
  const full = { left: 16, top: 200, width: 240, height: 48 };
  const icon = { left: 32, top: 215, width: 18, height: 18 };
  const slim = { left: 4, top: 60, width: 48, height: 48 };
  const slimIcon = { left: 19, top: 75, width: 18, height: 18 };
  assert.deepEqual(slimPose(full, icon, slim, slimIcon), {
    transform: "translate(-13px, -140px)",
    // 48 px square around the icon's centre (25, 24) of the full button.
    clipPath: "inset(0px 191px 0px 1px round 8px)",
  });
});
