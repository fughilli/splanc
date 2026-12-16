/**
 * LED groups editor sheets (docs/design/led-groups.md §7): the name / nest /
 * colour step of a new group, rename and move, the colour picker, the delete
 * confirmation, the range picker, the group overflow menu, and the Send to
 * device sheet. Each multi-step flow gets its own sheet (owner rule): one
 * primary action per sheet, buttons on their own rows, >= 8 px apart.
 */

import { autoColor, slugSegment, validateGroups, type LedGroupDef, type LedGroupsDoc } from "../../geom/ledGroups";
import { rawDisplay } from "../../color/hsv";
import { ColorSwatch, prefersSheet } from "../kit/hsvPicker";
import { Button, Sheet, icon, type IconName } from "../kit";
import { allPaths, diffGroups, isUnder, renamePrefix, type GroupsDiff } from "./groupSelectModel";
import { installGroupsStyles } from "./groupsPanel.css";

/** 0xRRGGBB -> "#rrggbb". */
export function cssColor(c: number): string {
  return `#${(c & 0xffffff).toString(16).padStart(6, "0")}`;
}

/** The 12 automatic colours, offered as the palette. */
export const PALETTE: number[] = Array.from({ length: 12 }, (_, i) => autoColor(i));

// -- name / nest / colour ---------------------------------------------------------

export interface NameSheetOpts {
  title: string;
  /** "Step 2 of 2" for the new-group flow. */
  step?: string;
  doc: LedGroupsDoc;
  ledCount: number;
  initialName?: string;
  /** "" = top level. */
  initialParent?: string;
  initialColor?: number;
  /** Renaming / moving this path (and its subtree): it can't nest under itself
   * and doesn't collide with its own descendants. */
  moving?: string;
  showColor?: boolean;
  confirmLabel: string;
  backLabel?: string;
  onConfirm: (path: string, color: number) => void;
  onBack?: () => void;
  onClose?: () => void;
}

/** Why `path` can't be used (or null): the validator's messages, in words. */
export function nameError(doc: LedGroupsDoc, ledCount: number, path: string, moving?: string): string | null {
  if (path === "" || path.endsWith(".")) return "Type a name.";
  if (moving !== undefined) {
    if (path === moving) return null;
    if (isUnder(path, moving)) return "A group can't go inside itself.";
    if (renamePrefix(doc.groups, moving, path) === null) return `There's already a group called '${path}'.`;
    const moved = renamePrefix(doc.groups, moving, path)!;
    return firstPathIssue({ ...doc, groups: moved }, ledCount, path);
  }
  if (allPaths(doc.groups).includes(path)) return `There's already a group called '${path}'.`;
  return firstPathIssue({ ...doc, groups: [...doc.groups, { path, ranges: [0, 1] }] }, ledCount, path);
}

function firstPathIssue(doc: LedGroupsDoc, ledCount: number, path: string): string | null {
  const issues = validateGroups(doc, Math.max(1, ledCount)).filter(
    (i) => (i.path === undefined || isUnder(i.path, path)) && i.code !== "out_of_range" && i.code !== "empty_range",
  );
  const i = issues[0];
  if (!i) return null;
  if (i.code === "bad_path") return "Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).";
  return i.msg;
}

export function openNameSheet(o: NameSheetOpts): { close: () => void } {
  installGroupsStyles();
  let confirmed = false;
  const sheet = Sheet(o.title, {
    onClose: () => {
      if (!confirmed) o.onClose?.();
    },
  });
  const body = document.createElement("div");
  body.className = "gsheet gsheet--name";
  if (o.step) {
    const s = document.createElement("p");
    s.className = "gsheet-step";
    s.textContent = o.step;
    body.append(s);
  }

  // Name, with the live slug preview and the validator's error.
  const nameField = document.createElement("label");
  nameField.className = "gsheet-field";
  const nameCap = document.createElement("span");
  nameCap.textContent = "Name";
  const name = document.createElement("input");
  name.type = "text";
  name.autocomplete = "off";
  name.spellcheck = false;
  name.placeholder = "e.g. Tip 3";
  name.value = o.initialName ?? "";
  const slug = document.createElement("div");
  slug.className = "gsheet-slug";
  const err = document.createElement("div");
  err.className = "gsheet-err";
  err.setAttribute("role", "alert");
  nameField.append(nameCap, name, slug, err);

  // Parent: top level or any existing path (not the moved subtree).
  const parentField = document.createElement("label");
  parentField.className = "gsheet-field";
  const parentCap = document.createElement("span");
  parentCap.textContent = "Inside";
  const parent = document.createElement("select");
  const top = document.createElement("option");
  top.value = "";
  top.textContent = "Top level";
  parent.append(top);
  for (const p of allPaths(o.doc.groups)) {
    if (o.moving !== undefined && isUnder(p, o.moving)) continue;
    if (p.split(".").length >= 4) continue; // a child would be 5 deep
    const opt = document.createElement("option");
    opt.value = p;
    opt.textContent = p;
    parent.append(opt);
  }
  parent.value = o.initialParent ?? "";
  parentField.append(parentCap, parent);
  body.append(nameField, parentField);

  // Colour: the 12 palette swatches plus a custom picker.
  let color = o.initialColor ?? PALETTE[0]!;
  let colorEl: HTMLElement | null = null;
  if (o.showColor !== false) {
    colorEl = ColorField(color, (c) => (color = c)).el;
    body.append(colorEl);
  }

  const confirm = Button({ label: o.confirmLabel, variant: "primary", block: true });
  const btns = document.createElement("div");
  btns.className = "gsheet-btns";
  btns.append(confirm);
  if (o.onBack) {
    btns.append(
      Button({
        label: o.backLabel ?? "Back",
        variant: "quiet",
        block: true,
        onClick: () => {
          confirmed = true; // not a cancel: the caller resumes its flow
          sheet.close();
          o.onBack?.();
        },
      }),
    );
  }
  body.append(btns);
  sheet.body.append(body);

  const pathNow = (): string => {
    const s = slugSegment(name.value);
    return parent.value ? (s ? `${parent.value}.${s}` : `${parent.value}.`) : s;
  };
  const refresh = (): void => {
    const p = pathNow();
    const typed = name.value.trim() !== "";
    slug.textContent = typed ? `Saved as ${p}` : "";
    const e = typed ? nameError(o.doc, o.ledCount, p, o.moving) : null;
    err.textContent = e ?? "";
    name.setAttribute("aria-invalid", String(e !== null));
    confirm.disabled = !typed || e !== null;
  };
  name.addEventListener("input", refresh);
  parent.addEventListener("change", refresh);
  name.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !confirm.disabled) confirm.click();
  });
  confirm.addEventListener("click", () => {
    const p = pathNow();
    if (nameError(o.doc, o.ledCount, p, o.moving) !== null) return;
    confirmed = true;
    sheet.close();
    o.onConfirm(p, color);
  });
  refresh();
  if (!prefersSheet()) requestAnimationFrame(() => name.focus());
  return { close: sheet.close };
}

/** The palette swatches + "Custom…" (the HSV picker). */
function ColorField(initial: number, onPick: (c: number) => void): { el: HTMLElement } {
  const wrap = document.createElement("div");
  wrap.className = "gsheet-field";
  const cap = document.createElement("span");
  cap.textContent = "Colour";
  const grid = document.createElement("div");
  grid.className = "gsheet-swatches";
  grid.setAttribute("role", "radiogroup");
  grid.setAttribute("aria-label", "Colour");
  let cur = initial;
  const sw: HTMLButtonElement[] = [];
  const sync = (): void => {
    for (const b of sw) b.setAttribute("aria-checked", String(Number(b.dataset["c"]) === cur));
  };
  for (const c of PALETTE) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "gsheet-swatch";
    b.setAttribute("role", "radio");
    b.setAttribute("aria-label", cssColor(c));
    b.dataset["c"] = String(c);
    b.style.background = cssColor(c);
    b.addEventListener("click", () => {
      cur = c;
      sync();
      onPick(c);
    });
    sw.push(b);
    grid.append(b);
  }
  const custom = document.createElement("div");
  custom.className = "gsheet-custom";
  const rgb = (c: number): number[] => [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];
  const toNum = (v: number[]): number =>
    (Math.round((v[0] ?? 0) * 255) << 16) | (Math.round((v[1] ?? 0) * 255) << 8) | Math.round((v[2] ?? 0) * 255);
  const picker = ColorSwatch({
    value: rgb(cur),
    title: "Group colour",
    // The swatch shows the colour as typed (not through an LED profile).
    display: rawDisplay,
    onInput: (v) => {
      cur = toNum(v);
      sync();
      onPick(cur);
    },
  });
  const customLbl = document.createElement("span");
  customLbl.textContent = "Custom…";
  custom.append(picker.el, customLbl);
  sync();
  wrap.append(cap, grid, custom);
  return { el: wrap };
}

/** Just the colour (the row swatch / the overflow "Colour"). */
export function openColorSheet(title: string, initial: number, onPick: (c: number) => void): void {
  installGroupsStyles();
  const sheet = Sheet(title);
  const body = document.createElement("div");
  body.className = "gsheet";
  let cur = initial;
  body.append(ColorField(initial, (c) => (cur = c)).el);
  const btns = document.createElement("div");
  btns.className = "gsheet-btns";
  btns.append(
    Button({
      label: "Use this colour",
      block: true,
      onClick: () => {
        sheet.close();
        onPick(cur);
      },
    }),
  );
  body.append(btns);
  sheet.body.append(body);
}

// -- delete --------------------------------------------------------------------

/** "Delete 'tips' and its 12 subgroups (120 LEDs)?" */
export function deleteMessage(path: string, subgroups: number, leds: number): string {
  const sub = subgroups === 0 ? "" : ` and its ${subgroups} subgroup${subgroups === 1 ? "" : "s"}`;
  return `Delete '${path}'${sub} (${leds} LED${leds === 1 ? "" : "s"})?`;
}

export function openDeleteSheet(
  path: string,
  subgroups: number,
  leds: number,
  onDelete: () => void,
  message = deleteMessage(path, subgroups, leds),
): void {
  installGroupsStyles();
  const sheet = Sheet("Delete group");
  const body = document.createElement("div");
  body.className = "gsheet gsheet--delete";
  const msg = document.createElement("p");
  msg.className = "gsheet-msg";
  msg.style.margin = "0";
  msg.textContent = message;
  const note = document.createElement("p");
  note.className = "gsheet-note";
  note.textContent = "The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.";
  const btns = document.createElement("div");
  btns.className = "gsheet-btns";
  btns.append(
    Button({
      label: "Delete",
      icon: "trash",
      variant: "danger",
      block: true,
      onClick: () => {
        sheet.close();
        onDelete();
      },
    }),
    Button({ label: "Cancel", variant: "quiet", block: true, onClick: () => sheet.close() }),
  );
  body.append(msg, note, btns);
  sheet.body.append(body);
}

// -- range ---------------------------------------------------------------------

export function openRangeSheet(
  ledCount: number,
  remove: boolean,
  onApply: (from: number, to: number) => void,
): void {
  installGroupsStyles();
  const sheet = Sheet(remove ? "Remove a range" : "Add a range");
  const body = document.createElement("div");
  body.className = "gsheet";
  const note = document.createElement("p");
  note.className = "gsheet-note";
  note.textContent = `LED numbers follow the wiring order, 0 to ${Math.max(0, ledCount - 1)}.`;
  const grid = document.createElement("div");
  grid.className = "gsheet-range";
  const num = (label: string, v: number): HTMLInputElement => {
    const f = document.createElement("label");
    f.className = "gsheet-field";
    const c = document.createElement("span");
    c.textContent = label;
    const i = document.createElement("input");
    i.type = "number";
    i.inputMode = "numeric";
    i.min = "0";
    i.max = String(Math.max(0, ledCount - 1));
    i.value = String(v);
    f.append(c, i);
    grid.append(f);
    return i;
  };
  const from = num("From LED", 0);
  const to = num("To LED", Math.max(0, ledCount - 1));
  const btns = document.createElement("div");
  btns.className = "gsheet-btns";
  btns.append(
    Button({
      label: remove ? "Remove these LEDs" : "Add these LEDs",
      block: true,
      onClick: () => {
        sheet.close();
        onApply(Number(from.value), Number(to.value));
      },
    }),
  );
  body.append(note, grid, btns);
  sheet.body.append(body);
}

// -- overflow menu ---------------------------------------------------------------

export interface MenuItem {
  label: string;
  icon: IconName;
  danger?: boolean;
  onClick: () => void;
}

/** A Sheet on phones, a popover beside `anchor` on desktop. */
export function openMenu(title: string, items: MenuItem[], anchor: HTMLElement): void {
  installGroupsStyles();
  const make = (it: MenuItem, close: () => void): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "gmenu-item" + (it.danger ? " gmenu-item--danger" : "");
    b.append(icon(it.icon));
    const s = document.createElement("span");
    s.textContent = it.label;
    b.append(s);
    b.addEventListener("click", () => {
      close();
      it.onClick();
    });
    return b;
  };
  if (prefersSheet()) {
    const sheet = Sheet(title);
    const list = document.createElement("div");
    list.className = "gsheet gmenu-list";
    list.style.gap = "var(--sp-2)";
    for (const it of items) {
      const b = make(it, sheet.close);
      b.style.minHeight = "48px";
      list.append(b);
    }
    sheet.body.append(list);
    return;
  }
  const pop = document.createElement("div");
  pop.className = "gmenu-pop";
  pop.setAttribute("role", "menu");
  pop.setAttribute("aria-label", title);
  const ac = new AbortController();
  const close = (): void => {
    ac.abort();
    pop.remove();
  };
  for (const it of items) pop.append(make(it, close));
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  const pw = pop.offsetWidth;
  const ph = pop.offsetHeight;
  pop.style.left = `${Math.max(8, Math.min(r.right - pw, innerWidth - pw - 8))}px`;
  pop.style.top = `${r.bottom + ph + 8 > innerHeight ? Math.max(8, r.top - ph - 4) : r.bottom + 4}px`;
  setTimeout(() => {
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!pop.contains(e.target as Node)) close();
      },
      { signal: ac.signal },
    );
    document.addEventListener("keydown", (e) => e.key === "Escape" && close(), { signal: ac.signal });
  }, 0);
}

// -- send to device -----------------------------------------------------------------

export interface SendSheetOpts {
  deviceName: string;
  /** The device's current groups (null = not pulled: see `deviceHasGroups`). */
  before: LedGroupDef[] | null;
  /** With `before` null: whether the device holds groups (its hash is nonzero). */
  deviceHasGroups?: boolean;
  next: LedGroupsDoc;
  /** Send + relink; resolves to the report lines shown in the sheet. */
  send: () => Promise<string[]>;
}

export function diffLines(d: GroupsDiff): string[] {
  const out: string[] = [];
  if (d.added.length) out.push(`+ ${d.added.length} added: ${d.added.slice(0, 6).join(", ")}${d.added.length > 6 ? ", …" : ""}`);
  if (d.removed.length) out.push(`− ${d.removed.length} removed: ${d.removed.slice(0, 6).join(", ")}${d.removed.length > 6 ? ", …" : ""}`);
  if (d.changed.length) out.push(`~ ${d.changed.length} changed: ${d.changed.slice(0, 6).join(", ")}${d.changed.length > 6 ? ", …" : ""}`);
  return out;
}

export function openSendSheet(o: SendSheetOpts): void {
  installGroupsStyles();
  const sheet = Sheet("Send groups to device");
  const body = document.createElement("div");
  body.className = "gsheet gsheet--send";
  const intro = document.createElement("p");
  intro.className = "gsheet-msg";
  intro.style.margin = "0";
  intro.textContent = `${o.next.groups.length} group${o.next.groups.length === 1 ? "" : "s"} to ${o.deviceName}.`;
  const d = diffGroups(o.before ?? [], o.next.groups);
  const list = document.createElement("ul");
  list.className = "gsheet-diff";
  const lines = diffLines(d);
  const cls = ["add", "rem", "chg"];
  const kinds = [d.added.length, d.removed.length, d.changed.length];
  let li = 0;
  kinds.forEach((n, k) => {
    if (n === 0) return;
    const item = document.createElement("li");
    item.className = cls[k]!;
    item.textContent = lines[li++]!;
    list.append(item);
  });
  if (o.before === null && o.deviceHasGroups) {
    list.innerHTML = "";
    const item = document.createElement("li");
    item.className = "chg";
    item.textContent = "Replaces the groups the device has now.";
    list.append(item);
  } else if (lines.length === 0) {
    const item = document.createElement("li");
    item.textContent = "No changes: the device already has these groups.";
    list.append(item);
  }
  const note = document.createElement("p");
  note.className = "gsheet-note";
  note.textContent = "A running effect that uses groups switches to the new ones between frames.";
  const report = document.createElement("pre");
  report.className = "gsheet-report";
  report.style.display = "none";
  const send = Button({ label: "Send", icon: "map-to-device", block: true });
  const cancel = Button({ label: "Cancel", variant: "quiet", block: true, onClick: () => sheet.close() });
  send.addEventListener("click", () => {
    send.disabled = true;
    send.querySelector("span")!.textContent = "Sending…";
    void o
      .send()
      .then((rep) => {
        report.style.display = "";
        report.textContent = rep.join("\n") || "Sent.";
        send.style.display = "none";
        cancel.querySelector("span")!.textContent = "Done";
      })
      .catch((e: unknown) => {
        report.style.display = "";
        report.textContent = `Couldn't send: ${e instanceof Error ? e.message : String(e)}`;
        send.disabled = false;
        send.querySelector("span")!.textContent = "Try again";
      });
  });
  const btns = document.createElement("div");
  btns.className = "gsheet-btns";
  btns.append(send, cancel);
  body.append(intro, list, note, report, btns);
  sheet.body.append(body);
}
