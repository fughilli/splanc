/**
 * LED groups editor: selection mode (docs/design/led-groups.md §7, step 1 of
 * "New group" / "Edit LEDs"). The 3D view takes the whole screen; a bottom
 * toolbar holds the tools (Tap, Lasso, Box, Segment, Range), Add / Remove,
 * Invert, Clear and Next. One finger (or the left mouse button) selects; two
 * fingers (or the right mouse button) orbit. Desktop keys: T tap, L lasso,
 * B box, I invert, Esc cancel, Enter next.
 *
 * The selection logic is pure (groupSelectModel.ts); this file is the DOM.
 */

import type { OutputMap, Topology } from "@ledmapper/protocol";
import { icon, toast, type IconName } from "../kit";
import type { MapView, SelectionOp } from "../mapview";
import { openRangeSheet } from "./groupSheets";
import { applyOp, invertSelection, rangeIds, runCount, segmentIds, type SelectTool } from "./groupSelectModel";
import { installGroupsStyles } from "./groupsPanel.css";

export interface GroupSelectOpts {
  /** The Map Detail screen (gets `detail--selecting`: the view goes full screen). */
  screenEl: HTMLElement;
  /** The viewport container the toolbar overlays. */
  stage: HTMLElement;
  view: MapView;
  map: OutputMap;
  topology: Topology | null;
  /** "New group" / "Edit LEDs". */
  title: string;
  subtitle?: string;
  /** Starting selection (an edited group's direct members). */
  initial?: Iterable<number>;
  /** Members inherited from child groups: ringed, not editable here. */
  locked?: Iterable<number>;
  nextLabel: string;
  /** Next needs at least one LED (a new group); an edit may clear its LEDs. */
  requireSome?: boolean;
  onNext: (ids: number[]) => void;
  onCancel: () => void;
}

export interface GroupSelectHandle {
  close: () => void;
  /** The current selection (sorted ids). */
  ids: () => number[];
  /** Resume after a sheet (e.g. Back from the name step). */
  el: HTMLElement;
}

const TOOLS: { id: SelectTool; label: string; icon: IconName; key?: string }[] = [
  { id: "tap", label: "Tap", icon: "tap", key: "t" },
  { id: "lasso", label: "Lasso", icon: "lasso", key: "l" },
  { id: "box", label: "Box", icon: "box-select", key: "b" },
  { id: "segment", label: "Segment", icon: "segment" },
  { id: "range", label: "Range", icon: "range" },
];

export function openGroupSelect(o: GroupSelectOpts): GroupSelectHandle {
  installGroupsStyles();
  const all = o.map.leds.map((l) => l.id);
  let sel = new Set<number>(o.initial ?? []);
  const locked = new Set<number>(o.locked ?? []);
  let tool: SelectTool = "lasso";
  let remove = false;
  let nearest = true;
  const assoc = o.topology?.associations ?? [];

  const root = document.createElement("div");
  root.className = "gsel";

  // Top: Cancel, the title + live counter.
  const topBar = document.createElement("div");
  topBar.className = "gsel-top";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "k-btn k-btn--quiet gsel-cancel";
  cancel.append(icon("close"));
  const cancelLbl = document.createElement("span");
  cancelLbl.textContent = "Cancel";
  cancel.append(cancelLbl);
  const titleEl = document.createElement("div");
  titleEl.className = "gsel-title";
  const t = document.createElement("b");
  t.textContent = o.subtitle ? `${o.title}: ${o.subtitle}` : o.title;
  const count = document.createElement("span");
  count.className = "gsel-count";
  count.setAttribute("aria-live", "polite");
  titleEl.append(t, count);
  topBar.append(cancel, titleEl);

  // Bottom toolbar: row 1 tools; row 2 Add/Remove, Invert, Clear, Next; the
  // "Nearest side only" chip with the gesture hint.
  const bar = document.createElement("div");
  bar.className = "gsel-bar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Select LEDs");

  const tile = (label: string, name: IconName, onClick: () => void): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "gsel-tool";
    b.append(icon(name));
    const s = document.createElement("span");
    s.textContent = label;
    b.append(s);
    b.addEventListener("click", onClick);
    return b;
  };

  const toolRow = document.createElement("div");
  toolRow.className = "gsel-row gsel-tools";
  const toolBtns = new Map<SelectTool, HTMLButtonElement>();
  for (const def of TOOLS) {
    const b = tile(def.label, def.icon, () => pickTool(def.id));
    b.dataset["tool"] = def.id;
    b.title = def.key ? `${def.label} (${def.key.toUpperCase()})` : def.label;
    if (def.id === "segment" && assoc.length === 0) {
      b.setAttribute("aria-disabled", "true");
      b.title = "Segment needs the fixture's topology: open Topology and save one first.";
    }
    toolBtns.set(def.id, b);
    toolRow.append(b);
  }

  const actRow = document.createElement("div");
  actRow.className = "gsel-row gsel-actions";
  const seg = document.createElement("div");
  seg.className = "gsel-seg";
  seg.setAttribute("role", "radiogroup");
  seg.setAttribute("aria-label", "Add or remove");
  seg.setAttribute("data-layout-joined", "");
  const segBtn = (label: string, isRemove: boolean): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "radio");
    b.textContent = label;
    b.addEventListener("click", () => {
      remove = isRemove;
      sync();
    });
    return b;
  };
  const addBtn = segBtn("Add", false);
  const remBtn = segBtn("Remove", true);
  seg.append(addBtn, remBtn);
  const invertBtn = tile("Invert", "invert", () => {
    sel = invertSelection(sel, all);
    sync();
  });
  invertBtn.title = "Invert (I)";
  const clearBtn = tile("Clear", "eraser", () => {
    sel = new Set();
    sync();
  });
  const next = document.createElement("button");
  next.type = "button";
  next.className = "k-btn gsel-next";
  next.textContent = o.nextLabel;
  next.title = `${o.nextLabel} (Enter)`;
  next.addEventListener("click", () => {
    if (next.disabled) return;
    const ids = [...sel].sort((a, b) => a - b);
    close();
    o.onNext(ids);
  });
  actRow.append(seg, invertBtn, clearBtn, next);

  const optRow = document.createElement("div");
  optRow.className = "gsel-opts";
  const near = document.createElement("button");
  near.type = "button";
  near.className = "gsel-near";
  near.setAttribute("role", "switch");
  const nearLbl = document.createElement("span");
  nearLbl.textContent = "Nearest side only";
  near.append(icon("eye"), nearLbl);
  near.title = "Lasso and box take only the LEDs facing you";
  near.addEventListener("click", () => {
    nearest = !nearest;
    sync();
  });
  const hint = document.createElement("span");
  hint.className = "gsel-hint";
  hint.textContent =
    typeof matchMedia === "function" && matchMedia("(pointer: fine)").matches
      ? "Right-drag turns the view · scroll zooms"
      : "Two fingers turn the view";
  optRow.append(near, hint);

  bar.append(toolRow, actRow, optRow);
  root.append(topBar, bar);

  function pickTool(id: SelectTool): void {
    if (id === "segment" && assoc.length === 0) {
      toast("Segment needs the fixture's topology: open Topology and save one first.");
      return;
    }
    if (id === "range") {
      openRangeSheet(o.map.ledCount, remove, (a, b) => {
        sel = applyOp(sel, rangeIds(a, b, o.map.ledCount), remove ? "remove" : "add");
        sync();
      });
      return;
    }
    tool = id;
    sync();
  }

  const onSelect = (ids: number[], op: SelectionOp): void => {
    if (tool === "segment") {
      const id = ids[0];
      if (id === undefined) return;
      sel = applyOp(sel, segmentIds(assoc, id), remove ? "remove" : "add");
    } else if (op === "toggle") {
      sel = applyOp(sel, ids, "toggle");
    } else {
      sel = applyOp(sel, ids, remove || op === "remove" ? "remove" : "add");
    }
    sync();
  };

  function sync(): void {
    for (const [id, b] of toolBtns) {
      const on = id === tool;
      b.classList.toggle("gsel-tool--on", on);
      b.setAttribute("aria-pressed", String(on));
    }
    addBtn.setAttribute("aria-checked", String(!remove));
    remBtn.setAttribute("aria-checked", String(remove));
    near.setAttribute("aria-pressed", String(nearest));
    near.setAttribute("aria-checked", String(nearest));
    const viewTool = tool === "lasso" || tool === "box" ? tool : "tap";
    o.view.setSelectionTool(viewTool, onSelect);
    o.view.selectionNearestSide = nearest;
    o.view.setSelectedLeds(sel);
    o.view.setLockedLeds(locked.size ? locked : null);
    const n = sel.size;
    const runs = runCount(sel);
    count.textContent =
      `${n} LED${n === 1 ? "" : "s"}` +
      (runs > 1 ? ` · ${runs} runs` : "") +
      (locked.size ? ` · ${locked.size} from subgroups` : "");
    next.disabled = (o.requireSome ?? true) && n === 0;
  }

  const onKey = (e: KeyboardEvent): void => {
    const tgt = e.target as HTMLElement | null;
    if (tgt && (tgt.tagName === "INPUT" || tgt.tagName === "SELECT" || tgt.tagName === "TEXTAREA")) return;
    if (document.querySelector(".k-sheet.k-sheet--in")) return; // a sheet is up
    const k = e.key.toLowerCase();
    if (k === "escape") {
      e.preventDefault();
      doCancel();
    } else if (k === "enter") {
      e.preventDefault();
      next.click();
    } else if (k === "i") {
      invertBtn.click();
    } else {
      const def = TOOLS.find((d) => d.key === k);
      if (def) pickTool(def.id);
    }
  };

  let open = true;
  function close(): void {
    if (!open) return;
    open = false;
    document.removeEventListener("keydown", onKey);
    o.view.setSelectionTool("off", () => {});
    o.view.setSelectedLeds(null);
    o.view.setLockedLeds(null);
    o.screenEl.classList.remove("detail--selecting");
    root.remove();
  }
  function doCancel(): void {
    close();
    o.onCancel();
  }
  cancel.addEventListener("click", doCancel);

  o.screenEl.classList.add("detail--selecting");
  o.stage.append(root);
  document.addEventListener("keydown", onKey);
  sync();
  return { close, ids: () => [...sel].sort((a, b) => a - b), el: root };
}
