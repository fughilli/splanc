/**
 * Screen space (PR-4): the workspace spends the viewport on content — on
 * phones and desktops alike — for 3D previews, panes, menus and workspace
 * controls.
 *
 *  - FxLayout (src/effects/editor/layout.ts): a vertical dock stack below the
 *    720px breakpoint, edge docks around one center pane above it; docked panes
 *    carry their title + controls in a single tab strip (no second header row,
 *    FUG-55); the center takes exactly what the docks leave and empty docks
 *    reserve nothing; closed panes leave the workspace but stay recallable; the
 *    pane menu flips/clamps to stay on screen; a collapsed toolbar drawer puts
 *    its expand control inside an existing corner strip (FUG-58).
 *  - MapView: the 3D preview tracks its pane's box and frames the fixture to
 *    the box's short side, so a bigger pane shows a bigger fixture (FUG-34).
 *  - Map Detail: view toggles overlay the 3D stage; a row of panel tabs opens
 *    bounded editor panels between the preview and the tools, and the map's
 *    actions get a row of their own.
 *  - App shell: tab-specific actions fold into the ⋯ menu; immersive screens
 *    hide the tab bar.
 *
 * Runs against the fake DOM (tests/fakeDom.ts): assertions are on structure,
 * classes, inline sizes and positions — what the TS code controls (the CSS
 * that styles them is not loadable under node:test).
 */

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import type { OutputMap } from "@ledmapper/protocol";
import { recordCanvas, type CanvasRecorder } from "./canvasRecorder";
import { asFake, fire, installFakeDom, textOf, FakeElement, type FakeNode } from "./fakeDom";
import { resetAppearance } from "../src/store/appearance";
import { mapStore, type StoredMap } from "../src/store/mapStore";
import { generateFixture } from "../src/effects/fixtures";
import { FxLayout, type PaneSpec } from "../src/effects/editor/layout";
import { MapView } from "../src/ui/mapview";
import type { Router } from "../src/ui/app/router";
import { Shell } from "../src/ui/app/shell";
import { setTabMenuItems } from "../src/ui/app/tabMenu";
import { MapDetailScreen } from "../src/ui/screens/mapDetail";
import { libraryCard } from "../src/ui/screens/libraryCard";
import { libraryViewControl, readLibraryView } from "../src/ui/screens/libraryView";
import { Sheet } from "../src/ui/kit";
import { WIDE_NAV_QUERY } from "../src/ui/kit/details";

const dom = installFakeDom();
const router = { navigate: () => undefined, path: () => "/", back: () => undefined } as unknown as Router;
const LAYOUT_KEY = "fxedit.layout.v2";

/** Size the viewport; `(max-width: Npx)` media queries answer against it. */
function viewport(width: number, height = 800): void {
  dom.window.innerWidth = width;
  dom.window.innerHeight = height;
  dom.window.mediaMatcher = (q) => {
    const m = /\(max-width:\s*(\d+)px\)/.exec(q);
    return m !== null && width <= Number(m[1]);
  };
}

function editorPanes(): PaneSpec[] {
  const pane = (id: string, title: string, primary = false): PaneSpec => ({
    id,
    title,
    primary,
    node: document.createElement("div") as unknown as HTMLElement,
  });
  return [
    pane("code", "Code", true),
    pane("uniforms", "Uniforms", true),
    pane("preview", "Preview"),
    pane("diagnostics", "Device"),
    pane("disasm", "Disassembly"),
    pane("chat", "AI chat"),
    pane("midi", "MIDI"),
    pane("video", "Video"),
  ];
}

interface Workspace {
  layout: FxLayout;
  root: FakeElement;
  panes: PaneSpec[];
}

/** A freshly-mounted effects workspace (default arrangement) at the current viewport. */
function openWorkspace(collapseToggle?: { collapsed: () => boolean; onExpand: () => void }): Workspace {
  localStorage.removeItem(LAYOUT_KEY);
  const panes = editorPanes();
  const layout = new FxLayout(
    collapseToggle ? { panes, onRelayout: () => undefined, collapseToggle } : { panes, onRelayout: () => undefined },
  );
  document.body.appendChild(layout.root);
  layout.mount();
  return { layout, root: asFake(layout.root), panes };
}

function closeWorkspace(ws: Workspace): void {
  ws.layout.unmount();
  ws.layout.root.remove();
  localStorage.removeItem(LAYOUT_KEY);
}

/** Pane ids with a tab in a strip, in order. */
const tabs = (strip: FakeElement): string[] =>
  strip.querySelectorAll(".fxlayout-tablist [data-pane]").map((b) => b.dataset["pane"]!);
/** The `Nfr` shares of a grid template (dividers skipped). */
const shares = (template: string): number[] =>
  template
    .split(" ")
    .filter((t) => t.endsWith("fr"))
    .map(parseFloat);
const near = (a: number, b: number, eps = 1e-9): boolean => Math.abs(a - b) < eps;

// -- workspace modes ------------------------------------------------------------------

test("phones get a vertical dock stack and wider screens edge docks, switching at 720px [rr:PR-4]", () => {
  for (const [width, narrow] of [
    [390, true],
    [719, true],
    [720, false],
    [1280, false],
  ] as const) {
    viewport(width);
    const ws = openWorkspace();
    try {
      assert.equal(ws.root.classList.contains("fxlayout--narrow"), narrow, `${width}px`);
      assert.equal(ws.root.classList.contains("fxlayout--wide"), !narrow, `${width}px`);
      assert.equal(ws.root.querySelector(".fxlayout-nstack") !== null, narrow, `${width}px stack`);
      assert.equal(ws.root.querySelector(".fxlayout-dock") !== null, !narrow, `${width}px docks`);
    } finally {
      closeWorkspace(ws);
    }
  }
  viewport(1280);
});

test("on a phone the preview sits on top and every other pane shares one tabbed bottom strip, uniforms first [rr:PR-4]", () => {
  viewport(390, 760);
  const ws = openWorkspace();
  try {
    const regions = ws.root.querySelectorAll(".fxlayout-nregion");
    assert.deepEqual(
      regions.map((r) => r.className),
      ["fxlayout-nregion fxlayout-nregion--top", "fxlayout-nregion fxlayout-nregion--bottom"],
      "an empty center region takes no space at all",
    );
    const [top, bottom] = regions;
    assert.deepEqual(tabs(top!), ["preview"]);
    assert.deepEqual(tabs(bottom!), ["uniforms", "code", "chat", "diagnostics", "disasm", "midi", "video"]);
    // Only the fronted pane of the strip is mounted; the rest are a tab away.
    assert.deepEqual(
      bottom!.querySelectorAll(".fxpane").map((p) => p.dataset["pane"]),
      ["uniforms"],
    );
    assert.ok(!asFake(ws.panes.find((p) => p.id === "code")!.node).isConnected);
    // Two tracks + one divider, sharing the full height.
    const rows = ws.root.querySelector(".fxlayout-nstack")!.style.getPropertyValue("grid-template-rows");
    assert.equal(rows.split(" ").length, 3);
    assert.ok(near(shares(rows).reduce((a, b) => a + b, 0), 1), rows);
  } finally {
    closeWorkspace(ws);
    viewport(1280);
  }
});

test("pane tabs show overflow on the side that can still be scrolled", () => {
  viewport(390);
  const ws = openWorkspace();
  try {
    const strip = ws.root.querySelector(".fxlayout-nregion--bottom .fxlayout-tablist")!;
    strip.rect.width = 200;
    strip.scrollWidth = 400;
    fire(strip, "scroll");
    assert.equal(strip.hasAttribute("data-scroll-left"), false);
    assert.equal(strip.hasAttribute("data-scroll-right"), true);
    strip.scrollLeft = 100;
    fire(strip, "scroll");
    assert.equal(strip.hasAttribute("data-scroll-left"), true);
    assert.equal(strip.hasAttribute("data-scroll-right"), true);
    strip.scrollLeft = 200;
    fire(strip, "scroll");
    assert.equal(strip.hasAttribute("data-scroll-left"), true);
    assert.equal(strip.hasAttribute("data-scroll-right"), false);
    strip.querySelector('button[data-pane="video"]')!.click();
    assert.equal(ws.root.querySelector(".fxlayout-nregion--bottom .fxlayout-tablist")!.scrollLeft, 200);
    assert.equal(ws.root.querySelector('button[data-pane="video"]')!.getAttribute("aria-pressed"), "true");
  } finally {
    closeWorkspace(ws);
    viewport(1280);
  }
});

test("a keyboard resize adjusts two phone panes and updates the adjacent handle", () => {
  viewport(390);
  const ws = openWorkspace();
  try {
    ws.layout.relocateNarrow("code", "center");
    const stack = ws.root.querySelector(".fxlayout-nstack")!;
    const [upper, lower] = stack.querySelectorAll(".fxlayout-divider");
    const sizes = (): number[] => shares(stack.style.getPropertyValue("grid-template-rows"));
    const original = sizes();
    const previousLower = Number(lower!.getAttribute("aria-valuenow"));
    assert.equal(upper!.tabIndex, 0);
    assert.equal(upper!.getAttribute("aria-orientation"), "horizontal");
    fire(upper!, "keydown", { key: "End" });
    assert.ok(sizes()[0]! > original[0]!);
    assert.ok(near(sizes()[2]!, original[2]!));
    assert.equal(upper!.getAttribute("aria-valuenow"), upper!.getAttribute("aria-valuemax"));
    assert.ok(Number(lower!.getAttribute("aria-valuenow")) < previousLower);
    const afterUpper = sizes();
    fire(lower!, "keydown", { key: "ArrowDown" });
    assert.ok(near(sizes()[0]!, afterUpper[0]!));
    assert.ok(sizes()[1]! > afterUpper[1]!);
    assert.ok(near(sizes().reduce((sum, size) => sum + size, 0), 1));
  } finally {
    closeWorkspace(ws);
    viewport(1280);
  }
});

// -- panes ----------------------------------------------------------------------------

test("a docked pane's title and controls live in its tab strip, with no second header row [rr:PR-4]", () => {
  viewport(1280);
  const ws = openWorkspace();
  try {
    const right = ws.root.querySelector(".fxlayout-edge--right")!;
    assert.deepEqual(tabs(right), ["uniforms", "preview"]);
    const ctl = right.querySelector(".fxlayout-edgetabs > .fxlayout-tabctl")!;
    assert.deepEqual(
      ctl.querySelectorAll("button").map((b) => b.getAttribute("title")),
      ["Move pane", "Hide pane"],
    );
    const head = (id: string): FakeElement => ws.root.querySelector(`.fxpane[data-pane="${id}"] > .fxpane-head`)!;
    assert.equal(head("uniforms").style.getPropertyValue("display"), "none", "fronted docked pane: no header row");
    assert.equal(head("code").style.getPropertyValue("display"), "", "the center pane (no tab strip) keeps its header");
    // A lone pane on an edge still gets the single strip and no header.
    ws.layout.relocate("chat", "left");
    const left = ws.root.querySelector(".fxlayout-edge--left")!;
    assert.deepEqual(tabs(left), ["chat"]);
    assert.ok(left.querySelector(".fxlayout-tabctl"));
    assert.equal(head("chat").style.getPropertyValue("display"), "none");
  } finally {
    closeWorkspace(ws);
  }
});

test("the center pane takes exactly the space the docks leave, and empty docks reserve none [rr:PR-4]", () => {
  viewport(1280);
  const ws = openWorkspace();
  const grid = (): FakeElement => ws.root.querySelector(".fxlayout-dock")!;
  const cols = (): string => grid().style.getPropertyValue("grid-template-columns");
  const rows = (): string => grid().style.getPropertyValue("grid-template-rows");
  try {
    // Default: right + bottom docks only — no tracks or dividers for left/top.
    assert.deepEqual(shares(cols()), [0.7, 0.3]);
    assert.equal(shares(rows()).length, 2);
    assert.ok(near(shares(rows()).reduce((a, b) => a + b, 0), 1));
    assert.equal(ws.root.querySelectorAll(".fxlayout-divider--v").length, 1);
    assert.equal(ws.root.querySelectorAll(".fxlayout-divider--h").length, 1);
    // Close both right-dock panes: the dock and its divider vanish; the center widens.
    ws.layout.setVisible("uniforms", false);
    ws.layout.setVisible("preview", false);
    assert.ok(ws.root.querySelector(".fxlayout-edge--right") === null, "no strip for an empty dock");
    assert.deepEqual(shares(cols()), [1]);
    assert.equal(ws.root.querySelectorAll(".fxlayout-divider--v").length, 0);
  } finally {
    closeWorkspace(ws);
  }
});

test("closed panes leave the workspace entirely but stay recallable from a list [rr:PR-4]", () => {
  viewport(1280);
  const ws = openWorkspace();
  const node = (id: string): FakeElement => asFake(ws.panes.find((p) => p.id === id)!.node);
  try {
    ws.root.querySelector('.fxlayout-edge--right .fxlayout-tabctl button[title="Hide pane"]')!.click();
    assert.equal(node("uniforms").isConnected, false, "a closed pane takes no space");
    assert.deepEqual(ws.layout.hiddenPanes(), [{ id: "uniforms", title: "Uniforms" }]);
    assert.deepEqual(tabs(ws.root.querySelector(".fxlayout-edge--right")!), ["preview"]);
    ws.layout.setVisible("uniforms", true); // the ⋯ "Show Uniforms" recall
    assert.deepEqual(ws.layout.hiddenPanes(), []);
    assert.equal(node("uniforms").isConnected, true);
    const front = ws.root.querySelector(".fxlayout-edge--right .fxlayout-edgetab--active")!;
    assert.equal(front.dataset["pane"], "uniforms", "a recalled pane comes back to the front of its dock");
  } finally {
    closeWorkspace(ws);
  }
});

// -- menus ----------------------------------------------------------------------------

/** Open a strip's "Move pane" menu with the button at `anchor` and the menu
 * measuring `size` (the fake DOM has no layout), returning the menu element. */
function openPaneMenu(
  ws: Workspace,
  stripSel: string,
  anchor: { x: number; y: number },
  size: { width: number; height: number },
): FakeElement {
  const body = asFake(document.body);
  const realAppend = body.appendChild.bind(body);
  body.appendChild = <T extends FakeNode>(n: T): T => {
    if (n instanceof FakeElement && n.classList.contains("fxlayout-relo")) n.rect = { x: 0, y: 0, ...size };
    return realAppend(n);
  };
  try {
    const move = ws.root.querySelector(`${stripSel} .fxlayout-tabctl button[title="Move pane"]`)!;
    move.rect = { ...anchor, width: 24, height: 24 };
    move.click();
  } finally {
    Reflect.deleteProperty(body, "appendChild");
  }
  return body.querySelector(".fxlayout-relo")!;
}

test("the pane menu flips and clamps so it stays fully on screen at the viewport edges [rr:PR-4]", () => {
  mock.timers.enable({ apis: ["setTimeout"] }); // the menu's deferred outside-click listener
  const place = (m: FakeElement): { left: number; top: number } => ({
    left: parseFloat(m.style.getPropertyValue("left")),
    top: parseFloat(m.style.getPropertyValue("top")),
  });
  /** Open a workspace at `width`×`height`, run `fn` on it, always close it. */
  const at = (width: number, height: number, fn: (ws: Workspace) => void): void => {
    viewport(width, height);
    const ws = openWorkspace();
    try {
      fn(ws);
    } finally {
      closeWorkspace(ws);
    }
  };
  try {
    // Desktop: a button in the bottom-right corner → the menu opens up and leftward.
    at(1280, 800, (ws) => {
      const menu = openPaneMenu(ws, ".fxlayout-edge--bottom", { x: 1240, y: 770 }, { width: 180, height: 220 });
      assert.equal(menu.style.getPropertyValue("position"), "fixed");
      const p = place(menu);
      assert.deepEqual(p, { left: 1084, top: 548 });
      assert.ok(p.left >= 0 && p.left + 180 <= 1280 && p.top >= 0 && p.top + 220 <= 800, "fully on screen");
      assert.ok(p.top + 220 <= 770, "opens above the button instead of covering it");
    });
    // Phone: room below the button, but not to its right → right-aligned, below.
    at(390, 640, (ws) => {
      const menu = openPaneMenu(ws, ".fxlayout-nregion--top", { x: 360, y: 40 }, { width: 180, height: 220 });
      assert.deepEqual(place(menu), { left: 204, top: 66 });
    });
    // A menu wider than the room on either side is clamped to the screen margin.
    at(320, 640, (ws) => {
      const menu = openPaneMenu(ws, ".fxlayout-nregion--top", { x: 100, y: 40 }, { width: 280, height: 220 });
      assert.equal(place(menu).left, 4);
    });
  } finally {
    viewport(1280);
    mock.timers.reset();
  }
});

// -- workspace controls -----------------------------------------------------------------

test("a collapsed toolbar's expand control docks into an existing corner strip, not over panes [rr:PR-4]", () => {
  let collapsed = true;
  let expanded = 0;
  const toggle = { collapsed: () => collapsed, onExpand: () => void expanded++ };
  const hostOf = (ws: Workspace): FakeElement => {
    const t = ws.root.querySelectorAll(".fxlayout-expand-toggle");
    assert.equal(t.length, 1, "exactly one expand control");
    return t[0]!.parentElement!;
  };
  viewport(1280);
  let ws = openWorkspace(toggle);
  try {
    // Default desktop arrangement: no top dock, so the right dock's strip owns the corner.
    const host = hostOf(ws);
    assert.ok(host.matches(".fxlayout-edge--right > .fxlayout-edgetabs > .fxlayout-tabctl"), host.className);
    assert.deepEqual(
      host.querySelectorAll("button").map((b) => b.getAttribute("title")),
      ["Move pane", "Hide pane", "Show toolbar"],
      "a sibling of the strip's own controls",
    );
    host.querySelector(".fxlayout-expand-toggle")!.click();
    assert.equal(expanded, 1);
    // With a top dock, the top strip owns the corner.
    ws.layout.relocate("chat", "top");
    assert.ok(hostOf(ws).matches(".fxlayout-edge--top > .fxlayout-edgetabs > .fxlayout-tabctl"));
    // Expanded: no in-strip control.
    collapsed = false;
    ws.layout.refresh();
    assert.equal(ws.root.querySelectorAll(".fxlayout-expand-toggle").length, 0);
  } finally {
    closeWorkspace(ws);
  }
  // Phone: the topmost region's strip.
  collapsed = true;
  viewport(390);
  ws = openWorkspace(toggle);
  try {
    assert.ok(hostOf(ws).matches(".fxlayout-nregion--top > .fxlayout-tabs > .fxlayout-tabctl"));
  } finally {
    closeWorkspace(ws);
    viewport(1280);
  }
});

// -- 3D previews ----------------------------------------------------------------------

test("the 3D preview tracks its pane's box and frames the fixture to fill it [rr:PR-4]", () => {
  resetAppearance();
  const map: OutputMap = generateFixture("ring", { count: 16, seed: 1, jitterFrac: 0 });
  const start = (w: number, h: number): { canvas: FakeElement; rec: CanvasRecorder; view: MapView } => {
    const canvas = asFake(document.createElement("canvas"));
    canvas.rect = { x: 0, y: 0, width: w, height: h };
    const rec = recordCanvas(canvas);
    const view = new MapView(canvas as unknown as HTMLCanvasElement, map);
    view.start();
    return { canvas, rec, view };
  };
  /** LED dot centres relative to the box centre. */
  const offsets = (rec: CanvasRecorder, w: number, h: number): number[][] =>
    rec.of("arc").map((c) => [(c.args[0] as number) - w / 2, (c.args[1] as number) - h / 2]);
  const small = start(300, 200);
  const big = start(640, 360);
  try {
    // Framed to the short side: a 360px-tall pane shows the fixture 1.8× a 200px one.
    const a = offsets(small.rec, 300, 200);
    const b = offsets(big.rec, 640, 360);
    assert.equal(a.length, 16);
    a.forEach(([x, y], i) => {
      assert.ok(near(b[i]![0]!, x! * 1.8, 1e-6) && near(b[i]![1]!, y! * 1.8, 1e-6), `LED ${i}`);
    });
    small.rec.clear();
    big.rec.clear();
    // Layout notifications leave the previous bitmap intact until it can be
    // replaced with a complete frame at the new size.
    dom.resize(small.canvas, 640, 360);
    assert.deepEqual([small.canvas.width, small.canvas.height], [300, 200]);
    assert.equal(small.rec.calls.length, 0);
    dom.flushAnimationFrames();
    assert.deepEqual([small.canvas.width, small.canvas.height], [640, 360]);
    assert.deepEqual(small.rec.of("fillRect")[0]!.args, [0, 0, 640, 360], "the background fills the new box");
    assert.deepEqual(offsets(small.rec, 640, 360), offsets(big.rec, 640, 360));
  } finally {
    small.view.stop();
    big.view.stop();
  }
});

// -- Map Detail ----------------------------------------------------------------------

async function openMapDetail(): Promise<{ el: FakeElement; dispose: () => void }> {
  const rec = {
    id: "m1",
    name: "Ring",
    map: generateFixture("ring", { count: 12, seed: 1, jitterFrac: 0 }),
    rmsReprojPx: 0.3,
    updatedAt: new Date(0).toISOString(),
  } as unknown as StoredMap;
  const store = mapStore as unknown as { get: (id: string) => Promise<StoredMap | undefined> };
  const realGet = store.get;
  store.get = () => Promise.resolve(rec);
  const screen = MapDetailScreen(router, "m1");
  const el = asFake(screen.el);
  document.body.appendChild(screen.el);
  screen.onMount?.();
  for (let i = 0; i < 5 && el.querySelector(".viewtoggle") === null; i++) {
    await new Promise((r) => setImmediate(r));
  }
  return {
    el,
    dispose: () => {
      screen.onUnmount?.();
      el.remove();
      store.get = realGet;
    },
  };
}

test("Map Detail overlays its 3D-view toggles on the viewport instead of adding a control row [rr:PR-4]", async () => {
  const { el, dispose } = await openMapDetail();
  try {
    const stage = el.querySelector(".screen--detail > .detail-stage")!;
    const toggles = el.querySelector(".detail-viewtoggles")!;
    const canvas = el.querySelector("canvas.detail-canvas")!;
    assert.ok(
      toggles.parentElement === stage && canvas.parentElement === stage,
      "the toggles share the stage with the 3D canvas",
    );
    assert.deepEqual(
      toggles.querySelectorAll(".viewtoggle").map((b) => b.getAttribute("title")),
      ["Grid", "World triad", "Camera path"],
    );
    assert.ok(el.querySelector(".detail-dock .viewtoggle") === null, "not in the action row below");
  } finally {
    dispose();
  }
});

test("Map Detail expands controls between the preview and the tool row [rr:PR-4]", async () => {
  const { el, dispose } = await openMapDetail();
  try {
    assert.deepEqual(el.children.map((node) => node.className), ["detail-stage", "detail-unsent", "detail-controls"]);
    const dock = el.querySelector(".detail-dock")!;
    assert.deepEqual(dock.children.map((node) => node.className), ["detail-panelregion", "detail-toolrow", "detail-toolrow detail-actionrow"]);
    const region = dock.querySelector(".detail-panelregion")!;
    const transform = el.querySelector("#map-tool-xform")!;
    const panel = el.querySelector("#map-panel-xform")! as unknown as HTMLElement;
    const content = asFake(panel).querySelector(".detail-panel-content")!;
    dom.resize(content, 390, 220);
    transform.click();
    const height = (): string => region.style.getPropertyValue("--detail-panel-content-height");
    assert.equal(height(), "220px");
    assert.equal(transform.getAttribute("aria-controls"), panel.id);
    assert.equal(transform.getAttribute("aria-expanded"), "true");
    assert.equal(panel.inert, false);
    dom.resize(content, 320, 260);
    assert.equal(height(), "260px");
    transform.click();
    assert.equal(height(), "0px");
    assert.equal(transform.getAttribute("aria-expanded"), "false");
    assert.equal(panel.inert, true);
  } finally {
    dispose();
  }
});

test("Map Detail puts its panel tabs (Groups among them) and its actions in a row each, has no Pull, and activates one editor panel at a time [rr:PR-4]", async () => {
  const { el, dispose } = await openMapDetail();
  try {
    const toolRow = el.querySelector(".detail-toolrow > .detail-tools")!;
    const labels = toolRow.querySelectorAll(".k-actiontile").map((t) => textOf(t));
    assert.deepEqual(labels, ["Transform", "Topology", "Groups", "Digital twin"]);
    // Export and Push lead their own row, so a phone shows them without scrolling.
    const actionRow = el.querySelector(".detail-actionrow > .detail-actions")!;
    const actionLabels = actionRow.querySelectorAll(".k-actiontile").map((t) => textOf(t));
    assert.deepEqual(actionLabels, ["Export", "Push", "Add scan"]);
    assert.ok(![...labels, ...actionLabels].includes("Pull"), "copying the device's map lives on the Maps tab's device card");

    const tile = (label: string): FakeElement =>
      toolRow.querySelectorAll(".k-actiontile").find((t) => textOf(t) === label)!;
    const transformTool = tile("Transform");
    const meshTool = tile("Digital twin");
    transformTool.rect.width = 64;
    meshTool.rect.width = 80;
    Object.defineProperty(transformTool, "offsetLeft", { value: 2 });
    Object.defineProperty(meshTool, "offsetLeft", { value: 138 });
    const highlight = toolRow.querySelector(".tab-highlight")!;
    const mesh = el.querySelector(".detail-panelregion > #map-panel-mesh")!;
    const xform = el.querySelector(".detail-panelregion > #map-panel-xform")!;
    assert.ok(textOf(mesh).includes("Digital twin"), "the mesh controls live in the editor-panel region");
    assert.ok(!mesh.classList.contains("detail-panel--show"));

    transformTool.click();
    assert.equal(highlight.style.getPropertyValue("transform"), "translateX(2px)");
    assert.equal(highlight.style.getPropertyValue("width"), "64px");
    meshTool.click();
    assert.equal(highlight.style.getPropertyValue("transform"), "translateX(138px)");
    assert.equal(highlight.style.getPropertyValue("width"), "80px");
    assert.ok(mesh.classList.contains("detail-panel--show"));
    assert.ok(!xform.classList.contains("detail-panel--show"));
    assert.ok(tile("Digital twin").classList.contains("k-actiontile--on"));
    assert.equal(tile("Transform").getAttribute("aria-expanded"), "false");

    tile("Digital twin").click(); // toggles closed
    assert.ok(!mesh.classList.contains("detail-panel--show"));
    assert.ok(!tile("Digital twin").classList.contains("k-actiontile--on"));
  } finally {
    dispose();
  }
});

test("Map Detail fades the sides with more tools, even at a full-tool boundary", async () => {
  const { el, dispose } = await openMapDetail();
  try {
    const row = el.querySelector(".detail-toolrow")!;
    const tools = row.querySelector(".detail-tools")!;
    const firstTool = tools.querySelector("button")!;
    Object.defineProperty(firstTool, "offsetLeft", { value: 2 });
    const sides = (): boolean[] => [
      row.hasAttribute("data-scroll-left"), row.hasAttribute("data-scroll-right"),
    ];
    row.scrollWidth = 288;
    dom.resize(row, 288, 48);
    assert.deepEqual(sides(), [false, false]);

    row.scrollWidth = 432;
    dom.resize(tools, 432, 48);
    assert.deepEqual(sides(), [false, true]);
    row.scrollLeft = 2;
    fire(row, "scroll");
    assert.deepEqual(sides(), [false, true]);
    row.scrollLeft = 72;
    fire(row, "scroll");
    assert.deepEqual(sides(), [true, true]);
    row.scrollLeft = 142;
    fire(row, "scroll");
    assert.deepEqual(sides(), [true, false]);

    row.scrollLeft = 0;
    dom.resize(row, 432, 48);
    assert.deepEqual(sides(), [false, false]);

    // The action row fades on its own.
    const actionRow = el.querySelector(".detail-actionrow")!;
    actionRow.scrollWidth = 400;
    dom.resize(actionRow, 300, 48);
    assert.equal(actionRow.hasAttribute("data-scroll-right"), true);
    assert.equal(row.hasAttribute("data-scroll-right"), false);
  } finally {
    dispose();
  }
});

// -- app shell ----------------------------------------------------------------------

test("tab-specific actions fold into the app menu instead of taking screen space [rr:PR-4]", () => {
  const shell = new Shell();
  const root = asFake(shell.root);
  document.body.appendChild(shell.root);
  try {
    const menu = shell.root.querySelector<HTMLElement>(".appbar-menu")!;
    const layer = shell.root.querySelector<HTMLElement>(".appbar-menu-layer")!;
    const trigger = root.querySelector('.app-bar-leading button[aria-controls="appbar-menu"]')!;
    const page = root.querySelector(".shell-page")!;
    assert.ok(page.contains(trigger));
    assert.equal(page.contains(asFake(layer)), false);
    const labels = (): string[] => asFake(menu).querySelectorAll(".appbar-menu-item").map((b) => textOf(b));
    const assertOpen = (open: boolean): void => {
      assert.equal(trigger.getAttribute("aria-expanded"), String(open));
      assert.equal(trigger.getAttribute("aria-label"), open ? "Close menu" : "Menu");
      assert.equal(layer.classList.contains("appbar-menu-layer--open"), open);
      assert.equal(menu.inert, !open);
      assert.equal(Boolean(shell.outlet.inert), open);
    };
    const appWide = labels();
    assertOpen(false);
    let imported = 0;
    setTabMenuItems([
      { icon: "upload", label: "Import…", onClick: () => void imported++ },
      { icon: "download", label: "Export library", onClick: () => undefined },
    ]);
    assert.deepEqual(labels(), [...appWide, "Import…", "Export library"]);
    assert.ok(menu.querySelector(".appbar-menu-divider"), "set apart from the app-wide items");
    const desktopActions = root.querySelector(".desktop-details-actions")!;
    assert.deepEqual(
      desktopActions.querySelectorAll(".desktop-details-action").map((b) => textOf(b)),
      ["Import…", "Export library"],
    );
    trigger.click();
    assertOpen(true);
    trigger.click();
    assertOpen(false);
    trigger.click();
    assertOpen(true);
    page.click();
    assertOpen(false);
    trigger.click();
    assertOpen(true);
    asFake(menu).querySelectorAll(".appbar-menu-item").find((b) => textOf(b) === "Import…")!.click();
    assert.equal(imported, 1);
    assertOpen(false);
    setTabMenuItems([]); // leaving the tab drops them
    assert.deepEqual(labels(), appWide);
    assert.ok(menu.querySelector(".appbar-menu-divider") === null, "no empty section left behind");
    assert.equal(desktopActions.childElementCount, 0);
  } finally {
    setTabMenuItems([]);
    shell.root.remove();
  }
});

test("desktop navigation marks the current section and remembers the collapsed rail", () => {
  const key = "splanc.desktop-nav.collapsed";
  const initialHash = location.hash;
  localStorage.removeItem(key);
  try {
    const shell = new Shell();
    const rail = shell.root.querySelector<HTMLElement>(".desktop-rail")!;
    const toggle = rail.querySelector<HTMLButtonElement>(".desktop-rail-toggle")!;
    assert.ok(rail.querySelector(".desktop-rail-header .appbar-menu-brand img"));
    assert.equal(toggle.querySelector("img"), null, "the brand is outside the toggle hit area");
    const current = () => rail.querySelector("a[aria-current=page]")?.getAttribute("href");
    location.hash = "#/map/example/topology";
    shell.setChrome({ title: "Topology", view: "subpage" });
    assert.equal(current(), "#/maps");
    location.hash = "#/settings/midi";
    shell.setChrome({ title: "MIDI", view: "subpage" });
    assert.equal(current(), "#/settings/midi");
    location.hash = "#/about?tab=docs";
    shell.setChrome({ title: "About", view: "subpage" });
    assert.equal(current(), "#/about?tab=docs");

    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    toggle.click();
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(toggle.getAttribute("aria-label"), "Expand navigation");
    assert.ok(shell.root.classList.contains("shell--rail-collapsed"));
    assert.ok(new Shell().root.classList.contains("shell--rail-collapsed"));
    toggle.click();
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
  } finally {
    location.hash = initialHash;
    localStorage.removeItem(key);
  }
});

test("sidebar navigation stays in place as the current library changes", () => {
  const shell = new Shell();
  const root = asFake(shell.root);
  const links = root.querySelectorAll(".desktop-rail .desktop-nav-link");
  const showMode = root.querySelector('.desktop-rail a[href="#/show"]');
  try {
    shell.setChrome({ title: "Effects", view: "tab", activeTab: "effects", search: document.createElement("input") });
    assert.ok(root.querySelectorAll(".appbar-menu-items button").some((button) => textOf(button) === "Show mode"));
    assert.ok(showMode);
    shell.setChrome({ title: "Maps", view: "tab", activeTab: "maps", search: document.createElement("input") });
    setTabMenuItems([
      { icon: "upload", label: "Import…", onClick() {} },
    ]);
    assert.deepEqual(root.querySelectorAll(".desktop-rail .desktop-nav-link"), links);
    assert.equal(textOf(root.querySelector(".desktop-details-actions button")!), "Import…");
    assert.equal(root.querySelector(".desktop-nav-secondary")!.children.at(-1)!.className, "desktop-nav-install");
  } finally {
    setTabMenuItems([]);
  }
});

test("Tab add actions share one button at the top of the details column", () => {
  dom.window.mediaMatcher = (query) => query === WIDE_NAV_QUERY;
  const shell = new Shell();
  const root = asFake(shell.root);
  const desktop = root.querySelector(".desktop-add")!;
  const mobile = root.querySelector(".tab-add")!;
  let newEffects = 0;
  shell.setChrome({
    title: "Effects",
    view: "tab",
    activeTab: "effects",
    search: document.createElement("input"),
    add: { label: "New effect", run: () => { newEffects++; } },
  });
  assert.equal(root.querySelector(".desktop-details-body")!.children[0], desktop);
  assert.equal(root.querySelector(".desktop-rail .desktop-add"), null);
  assert.equal(desktop.getAttribute("aria-label"), "New effect");
  desktop.click();
  mobile.click();
  assert.equal(newEffects, 2);

  shell.setChrome({
    title: "Maps",
    view: "tab",
    activeTab: "maps",
    search: document.createElement("input"),
    add: { label: "New map", run: () => undefined },
  });
  assert.equal(root.querySelector(".desktop-details-body > .desktop-add"), desktop);
  assert.equal(desktop.getAttribute("aria-label"), "New map");

  shell.setChrome({
    title: "Devices",
    view: "tab",
    activeTab: "device",
    search: document.createElement("input"),
    add: { label: "Connect a fixture", run: () => undefined },
  });
  assert.equal(root.querySelector(".desktop-details-body > .desktop-add"), desktop);
  assert.equal(desktop.hidden, false);
  assert.equal(desktop.getAttribute("aria-label"), "Connect a fixture");
  shell.setChrome({ title: "Settings", view: "subpage" });
  assert.equal(desktop.hidden, true);
  viewport(1280);
});

test("the details panel collapses to icons, remembers it, and widens for an open tool", () => {
  const key = "splanc.desktop-details.collapsed";
  localStorage.removeItem(key);
  dom.window.mediaMatcher = (query) => query === WIDE_NAV_QUERY;
  try {
    const shell = new Shell();
    const toggle = shell.root.querySelector<HTMLButtonElement>(".desktop-details-toggle")!;
    const slim = (s = shell): boolean => s.root.classList.contains("shell--details-slim");
    assert.equal(slim(), false);
    toggle.click();
    assert.equal(slim(), true);
    assert.equal(toggle.getAttribute("aria-label"), "Expand panel");
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(localStorage.getItem(key), "true");
    assert.equal(slim(new Shell()), true);

    const details = document.createElement("div");
    const tools = document.createElement("div");
    tools.className = "detail-tools";
    const tool = document.createElement("button");
    tool.setAttribute("aria-expanded", "true");
    tool.addEventListener("click", () => tool.setAttribute("aria-expanded", "false"));
    tools.append(tool);
    details.append(tools);
    document.createElement("div").append(details);
    shell.setChrome({ title: "Map", view: "subpage", backTo: "/maps", details: { title: "Map tools", el: details } });
    assert.equal(slim(), false, "an open tool needs the full width");
    toggle.click();
    assert.equal(tool.getAttribute("aria-expanded"), "false", "collapsing puts the tool away");
    assert.equal(slim(), true);
    toggle.click();
    assert.equal(localStorage.getItem(key), "false");
  } finally {
    localStorage.removeItem(key);
    viewport(1280);
  }
});

test("a library remembers list or tile view on its own", () => {
  const refreshed: string[] = [];
  const effects = document.createElement("div");
  const control = libraryViewControl("effects", effects, () => refreshed.push(control.view()));
  assert.equal(control.view(), "list");
  assert.equal(control.button.getAttribute("aria-label"), "Show as tiles");
  control.button.click();
  assert.deepEqual(refreshed, ["tiles"]);
  assert.ok(effects.classList.contains("maps-list--tiles"));
  assert.equal(control.button.getAttribute("aria-label"), "Show as list");
  assert.equal(readLibraryView("effects"), "tiles");
  assert.equal(readLibraryView("maps"), "list");
  control.button.click();
  assert.equal(readLibraryView("effects"), "list");
  assert.equal(effects.classList.contains("maps-list--tiles"), false);
});

test("desktop selections replace the previous panel and close on navigation", () => {
  dom.window.mediaMatcher = (query) => query === WIDE_NAV_QUERY;
  const shell = new Shell();
  const root = asFake(shell.root);
  shell.setChrome({ title: "Effects", view: "tab", activeTab: "effects", search: document.createElement("input") });
  document.body.append(shell.root);
  const closed: string[] = [];
  try {
    const first = Sheet("First effect", { desktop: "details", onClose: () => closed.push("first") });
    const second = Sheet("Second effect", { desktop: "details", onClose: () => closed.push("second") });
    first.close();
    assert.deepEqual(closed, ["first"]);
    assert.equal(root.querySelector(".desktop-details-selection h2")!.textContent, "Second effect");
    assert.equal(document.querySelector(".k-sheet-layer"), null);
    shell.setChrome({ title: "Settings", view: "subpage" });
    second.close();
    assert.deepEqual(closed, ["first", "second"]);
    assert.equal(root.querySelector(".desktop-details-selection")!.childElementCount, 0);
  } finally {
    shell.root.remove();
    viewport(1280);
  }
});

test("an open details panel survives crossing the wide breakpoint both ways", () => {
  let wide = true;
  dom.window.mediaMatcher = (query) => wide && query === WIDE_NAV_QUERY;
  const shell = new Shell();
  const root = asFake(shell.root);
  shell.setChrome({ title: "Devices", view: "tab", activeTab: "device", search: document.createElement("input") });
  document.body.append(shell.root);
  const closed: string[] = [];
  try {
    const details = Sheet("Lamp", { desktop: "details", onClose: () => closed.push("lamp") });
    const rename = document.createElement("input");
    rename.value = "Desk lam";
    details.body.append(rename);
    rename.focus();
    const panel = root.querySelector(".desktop-details-selection .desktop-detail-panel")!;
    assert.ok(panel);

    // Fold / narrow the window: the same panel becomes a bottom sheet in place.
    wide = false;
    dom.mediaChanged();
    assert.deepEqual(closed, [], "not discarded");
    assert.equal(root.querySelector(".desktop-details-selection")!.childElementCount, 0);
    const layer = document.querySelector(".k-sheet-layer")!;
    assert.equal(asFake(layer).querySelector(".k-sheet"), panel, "same element, state intact");
    assert.ok(panel.classList.contains("k-sheet--in"), "shown without sliding in again");
    assert.equal(panel.getAttribute("aria-modal"), "true");
    assert.equal(asFake(rename).value, "Desk lam");
    assert.equal(document.activeElement, rename, "focus stays in the rename field");

    // Unfold again: back in the details column.
    wide = true;
    dom.mediaChanged();
    assert.equal(document.querySelector(".k-sheet-layer"), null);
    assert.equal(root.querySelector(".desktop-details-selection .desktop-detail-panel"), panel);
    assert.equal(panel.hasAttribute("aria-modal"), false);
    assert.equal(document.activeElement, rename);
    assert.deepEqual(closed, []);

    // Escape still closes it exactly once, in whichever form it is.
    fire(panel, "keydown", { key: "Escape" });
    assert.deepEqual(closed, ["lamp"]);
    assert.equal(root.querySelector(".desktop-details-selection")!.childElementCount, 0);
    wide = false;
    dom.mediaChanged();
    assert.equal(document.querySelector(".k-sheet-layer"), null, "a closed panel never comes back");
  } finally {
    shell.root.remove();
    document.querySelectorAll(".k-sheet-layer").forEach((l) => l.remove());
    viewport(1280);
    dom.mediaChanged();
  }
});

test("a details panel with a sheet stacked on it is back in the column after a narrow-and-wide round trip", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  let wide = true;
  dom.window.mediaMatcher = (query) => wide && query === WIDE_NAV_QUERY;
  const shell = new Shell();
  const root = asFake(shell.root);
  shell.setChrome({ title: "Devices", view: "tab", activeTab: "device", search: document.createElement("input") });
  document.body.append(shell.root);
  const closed: string[] = [];
  let details: ReturnType<typeof Sheet> | undefined;
  try {
    details = Sheet("Lamp", { desktop: "details", onClose: () => closed.push("lamp") });
    const panel = root.querySelector(".desktop-details-selection .desktop-detail-panel")!;
    const member = Sheet("Fixture 0324");
    const remove = document.createElement("button");
    member.body.append(remove);
    remove.focus();

    wide = false;
    dom.mediaChanged();
    const layers = () => [...document.querySelectorAll(".k-sheet-layer")].map((l) => textOf(l.querySelector("h2")!));
    assert.deepEqual(layers(), ["Lamp", "Fixture 0324"], "the details go beneath the stacked sheet");

    wide = true;
    dom.mediaChanged();
    assert.ok(root.querySelector(".desktop-details-selection .desktop-detail-panel") === panel,
      "the panel is back in the column, not a second modal");
    assert.deepEqual(layers(), ["Fixture 0324"]);
    assert.ok(document.activeElement === remove, "focus stays in the stacked sheet");
    assert.deepEqual(closed, []);

    member.close();
    mock.timers.tick(320);
    assert.ok(root.querySelector(".desktop-details-selection .desktop-detail-panel") === panel);
    assert.deepEqual(closed, []);
  } finally {
    details?.close();
    mock.timers.tick(320);
    mock.timers.reset();
    shell.root.remove();
    document.querySelectorAll(".k-sheet-layer").forEach((l) => l.remove());
    viewport(1280);
    dom.mediaChanged();
  }
});

test("a details sheet opened on a phone moves into the column when the window widens", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  let wide = false;
  dom.window.mediaMatcher = (query) => wide && query === WIDE_NAV_QUERY;
  const shell = new Shell();
  const root = asFake(shell.root);
  shell.setChrome({ title: "Maps", view: "tab", activeTab: "maps", search: document.createElement("input") });
  document.body.append(shell.root);
  let kitchen: ReturnType<typeof Sheet> | undefined;
  try {
    const details = Sheet("Kitchen map", { desktop: "details" });
    const sheet = document.querySelector(".k-sheet-layer .k-sheet")!;
    wide = true;
    dom.mediaChanged();
    assert.equal(root.querySelector(".desktop-details-selection .desktop-detail-panel"), sheet);
    assert.equal(document.querySelector(".k-sheet-layer"), null);
    details.close();
    assert.equal(root.querySelector(".desktop-details-selection")!.childElementCount, 0);

    // A sheet stacked on the details (a rename) stays on top as a modal while the
    // details go to the column, as they would have opened there on a wide screen.
    wide = false;
    dom.mediaChanged();
    kitchen = Sheet("Kitchen map", { desktop: "details" });
    const kitchenSheet = asFake(document.querySelector(".k-sheet-layer .k-sheet")!);
    const rename = Sheet("Rename");
    const field = document.createElement("input");
    rename.body.append(field);
    field.focus();
    wide = true;
    dom.mediaChanged();
    assert.ok(root.querySelector(".desktop-details-selection .desktop-detail-panel") === kitchenSheet,
      "the details are back in the column");
    assert.equal(document.querySelectorAll(".k-sheet-layer").length, 1);
    assert.equal(textOf(document.querySelector(".k-sheet-layer h2")!), "Rename", "the rename stays on top");
    assert.ok(document.activeElement === field, "focus stays in the stacked sheet");
    rename.close();
    mock.timers.tick(320);
    assert.equal(document.querySelectorAll(".k-sheet-layer").length, 0);
    assert.ok(root.querySelector(".desktop-details-selection .desktop-detail-panel") === kitchenSheet);
    kitchen.close();
    kitchen = undefined;

    // A stacked flow stays modal: a details sheet opened over another sheet keeps
    // its layer until the sheet under it is gone.
    wide = false;
    dom.mediaChanged();
    const flow = Sheet("Set up");
    kitchen = Sheet("Kitchen map", { desktop: "details" });
    wide = true;
    dom.mediaChanged();
    assert.equal(document.querySelectorAll(".k-sheet-layer").length, 2);
    assert.equal(textOf([...document.querySelectorAll(".k-sheet-layer")].at(-1)!.querySelector("h2")!), "Kitchen map",
      "the details stay on top of the flow they were opened from");
    assert.equal(root.querySelector(".desktop-details-selection")!.childElementCount, 0);
    // Once the sheet under it is gone, the details return to the column.
    flow.close();
    mock.timers.tick(320);
    assert.equal(document.querySelectorAll(".k-sheet-layer").length, 0);
    assert.equal(root.querySelector(".desktop-details-selection")!.childElementCount, 1);
  } finally {
    // Close what is still open: an open sheet keeps following the layout.
    kitchen?.close();
    mock.timers.tick(320);
    mock.timers.reset();
    shell.root.remove();
    document.querySelectorAll(".k-sheet-layer").forEach((l) => l.remove());
    viewport(1280);
    dom.mediaChanged();
  }
});

test("Escape returns focus to a library card rebuilt behind a sheet", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const shell = new Shell();
  document.body.append(shell.root);
  const open = () => Sheet("Saved map", { desktop: "details" });
  const card = libraryCard("map-row", "map-a", open);
  try {
    shell.outlet.append(card);
    card.click();
    const dialog = document.querySelector(".k-sheet")!;
    const replacement = libraryCard("map-row", "map-a", open);
    shell.outlet.replaceChildren(replacement);
    const close = dialog.querySelector("button")!;
    close.focus();
    fire(close, "keydown", { key: "Escape", isComposing: true });
    assert.equal(document.querySelector(".k-sheet-layer--closing"), null);
    fire(close, "keydown", { key: "Escape" });
    mock.timers.tick(320);
    dom.flushAnimationFrames();
    assert.equal(document.querySelector(".k-sheet-layer"), null);
    assert.equal(document.activeElement, replacement);
  } finally {
    shell.root.remove();
    mock.timers.reset();
  }
});

test("desktop destinations can omit the header and nested flows link back to their section", () => {
  dom.window.mediaMatcher = (query) => query === WIDE_NAV_QUERY;
  const initialHash = location.hash;
  try {
    const shell = new Shell();
    const visits: string[] = [];
    let origin: string | null = null;
    shell.attach({
      origin: () => origin,
      back: () => visits.push("history"),
      replace: (path: string) => visits.push(path),
    } as unknown as Router);
    const bar = shell.root.querySelector(".app-bar")!;
    const back = bar.querySelector<HTMLButtonElement>(".app-bar-back")!;
    shell.setChrome({ title: "Performance", view: "subpage" });
    assert.ok(bar.classList.contains("app-bar--desktop-idle"));
    assert.equal(back.hidden, false, "compact layout still has its back button");

    location.hash = "#/perf/profiles";
    shell.setChrome({ title: "Profiles", view: "subpage", desktopParent: { to: "/perf", label: "Performance" } });
    assert.ok(bar.classList.contains("app-bar--desktop-context"));
    assert.equal(back.getAttribute("aria-label"), "Back to Performance");
    assert.equal(shell.root.querySelector('.desktop-rail [aria-current="page"]')?.getAttribute("href"), "#/perf");
    back.click();
    origin = "/perf";
    back.click();
    assert.deepEqual(visits, ["/perf", "history"]);
  } finally {
    location.hash = initialHash;
    viewport(1280);
  }
});

test("a narrow or touch sidebar starts collapsed and honors an explicit expansion", () => {
  const key = "splanc.desktop-nav.collapsed";
  localStorage.removeItem(key);
  dom.window.mediaMatcher = (query) => query === WIDE_NAV_QUERY || query === "(width < 720px), (pointer: coarse)";
  try {
    const shell = new Shell();
    const toggle = shell.root.querySelector<HTMLButtonElement>(".desktop-rail-toggle")!;
    assert.equal(toggle.getAttribute("aria-label"), "Expand navigation");
    assert.equal(localStorage.getItem(key), null, "the automatic default is not a saved preference");
    toggle.click();
    assert.equal(toggle.getAttribute("aria-label"), "Collapse navigation");
    assert.equal(localStorage.getItem(key), "false");
    assert.equal(new Shell().root.classList.contains("shell--rail-collapsed"), false);
  } finally {
    localStorage.removeItem(key);
    viewport(1280);
  }
});

test("subpages and immersive screens hide the dock while the main tabs restore it [rr:PR-4]", () => {
  const shell = new Shell();
  const dock = shell.root.querySelector<HTMLElement>(".bottom-dock")!;
  const back = shell.root.querySelector<HTMLButtonElement>('.app-bar-leading button[title="Back"]')!;
  const menu = shell.root.querySelector<HTMLButtonElement>('.app-bar-leading button[title="Menu"]')!;
  assert.ok(dock.querySelector(".tab-bar"));
  assert.ok(dock.querySelector(":scope > .tab-add"));
  let origin: string | null = null;
  const navigation: string[] = [];
  shell.attach({ origin: () => origin, back: () => navigation.push("back"), replace: (p: string) => navigation.push(p) } as unknown as Router);
  const mapTitle = document.createElement("span");
  mapTitle.textContent = "Map";
  shell.setChrome({ title: mapTitle, view: "subpage", backTo: "/maps" });
  assert.equal(shell.root.querySelector(".app-bar-title > span"), mapTitle);
  assert.equal(dock.hidden, true);
  assert.equal(back.hidden, false);
  assert.equal(menu.hidden, true);
  back.click();
  origin = "/maps";
  back.click();
  assert.deepEqual(navigation, ["/maps", "back"]);
  const title = document.createElement("button");
  title.textContent = "My effect";
  const action = document.createElement("button");
  action.textContent = "Editor menu";
  const status = shell.root.querySelector<HTMLButtonElement>(".app-bar-status")!;
  shell.setChrome({ title, action, view: "subpage", backTo: "/effects", workspace: true, hideStatus: true });
  assert.equal(mapTitle.parentElement, null);
  assert.ok(shell.root.classList.contains("shell--workspace"));
  assert.equal(shell.root.querySelector(".app-bar-title button"), title);
  assert.equal(action.parentElement, shell.root.querySelector(".app-bar-trailing"));
  assert.equal(status.hidden, true);
  assert.equal(dock.hidden, true);
  assert.equal(back.hidden, false);
  assert.equal(menu.hidden, true);
  shell.setChrome({ title: "Capture", view: "immersive" });
  assert.ok(!shell.root.classList.contains("shell--workspace"));
  assert.equal(title.parentElement, null);
  assert.equal(action.parentElement, null);
  assert.equal(dock.hidden, true);
  assert.ok(shell.root.classList.contains("shell--overlay"));
  const search = document.createElement("input");
  shell.setChrome({ title: "Maps", view: "tab", activeTab: "maps", search });
  assert.equal(dock.hidden, false);
  assert.equal(back.hidden, true);
  assert.equal(menu.hidden, false);
  assert.equal(status.hidden, false);
  assert.equal(shell.root.querySelector(".app-bar input"), search);
  assert.ok(dock.querySelector('.tab[data-tab="maps"][aria-current="page"]'));
  assert.ok(!shell.root.classList.contains("shell--overlay"));
});
