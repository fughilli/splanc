/**
 * Shared UI kit (design doc §2.5 / §7.2) — plain DOM factories, no framework.
 * Each factory returns a live HTMLElement (plus a small handle where a control
 * needs imperative updates). Styling lives in tokens.css; these apply the
 * `k-*` classes and wire events.
 */

import { logToast } from "../../store/appLogStore";
import { icon, type IconName } from "./icons";
import { escapeBelongsToControl, isImeComposing, wantsKeyboard } from "./keyboard";
import { attachDiffractionBackdrop, type DiffractionHandle } from "./diffractionBackdrop";
import { WIDE_NAV_QUERY, mountDetails, sheetFocusTarget, type DetailsMount } from "./details";

export { icon, installIconSprite, type IconName } from "./icons";

// -- Button ------------------------------------------------------------------

export interface ButtonOpts {
  label: string;
  icon?: IconName;
  variant?: "primary" | "quiet" | "danger";
  block?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}

export function Button(opts: ButtonOpts): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "k-btn";
  if (opts.variant === "quiet") b.classList.add("k-btn--quiet");
  else if (opts.variant === "danger") b.classList.add("k-btn--danger");
  if (opts.block) b.classList.add("k-btn--block");
  if (opts.icon) b.appendChild(icon(opts.icon));
  const span = document.createElement("span");
  span.textContent = opts.label;
  b.appendChild(span);
  b.disabled = opts.disabled ?? false;
  if (opts.onClick) b.addEventListener("click", opts.onClick);
  return b;
}

// -- IconButton --------------------------------------------------------------

export function IconButton(
  name: IconName,
  opts: { title?: string; onClick?: () => void; className?: string } = {},
): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = opts.className ? `k-iconbtn ${opts.className}` : "k-iconbtn";
  if (opts.title) {
    b.title = opts.title;
    b.setAttribute("aria-label", opts.title);
  }
  b.appendChild(icon(name));
  if (opts.onClick) b.addEventListener("click", opts.onClick);
  return b;
}

/** Sliding selection behind a row of buttons in a positioned container. */
export function TabHighlight(): { el: HTMLElement; position: (button: HTMLElement | null) => void } {
  const el = document.createElement("span");
  el.className = "tab-highlight";
  el.setAttribute("aria-hidden", "true");
  el.hidden = true;
  return {
    el,
    position: (button) => {
      const width = button?.offsetWidth;
      if (!button || !width) return;
      el.style.transform = `translateX(${button.offsetLeft}px)`;
      el.style.width = `${width}px`;
      el.hidden = false;
    },
  };
}

// -- ActionGrid --------------------------------------------------------------

export interface ActionItem {
  label: string;
  icon: IconName;
  variant?: "danger";
  onClick: () => void;
}

/** A compact grid of icon+label action tiles — for context ("⋯") menus, where a
 * stack of full-width buttons is unwieldy. */
export function ActionGrid(items: ActionItem[]): HTMLDivElement {
  const grid = document.createElement("div");
  grid.className = "k-actiongrid";
  for (const it of items) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "k-actiontile" + (it.variant === "danger" ? " k-actiontile--danger" : "");
    b.append(icon(it.icon));
    const s = document.createElement("span");
    s.textContent = it.label;
    b.appendChild(s);
    b.addEventListener("click", it.onClick);
    grid.appendChild(b);
  }
  return grid;
}

// -- Card --------------------------------------------------------------------

export function Card(...children: (Node | string)[]): HTMLDivElement {
  const d = document.createElement("div");
  d.className = "k-card";
  d.append(...children);
  return d;
}

// -- Field -------------------------------------------------------------------

export interface FieldHandle {
  el: HTMLLabelElement;
  input: HTMLInputElement;
}

export function Field(opts: {
  label: string;
  type?: string;
  value?: string;
  placeholder?: string;
  onInput?: (v: string) => void;
}): FieldHandle {
  const label = document.createElement("label");
  label.className = "k-field";
  const cap = document.createElement("span");
  cap.className = "k-field-label";
  cap.textContent = opts.label;
  const input = document.createElement("input");
  input.type = opts.type ?? "text";
  input.value = opts.value ?? "";
  if (opts.placeholder) input.placeholder = opts.placeholder;
  if (opts.onInput) input.addEventListener("input", () => opts.onInput?.(input.value));
  label.append(cap, input);
  return { el: label, input };
}

// -- PasswordReveal ----------------------------------------------------------

export interface PasswordRevealHandle {
  /** The wrapper (input + eye button) to put in the layout instead of `input`. */
  el: HTMLDivElement;
  input: HTMLInputElement;
  toggle: HTMLButtonElement;
  /** Whether the secret is currently shown in cleartext. */
  shown: () => boolean;
  setShown: (on: boolean) => void;
}

/**
 * Wrap a secret `<input>` (Wi-Fi password, API key) with a "show password" eye
 * button inside its right end. Starts hidden (`type=password`); the button
 * flips the input between `password` and `text` without touching its value,
 * and keeps focus + caret in the input (the press never takes focus). The
 * input is also told not to autocorrect / autocapitalize / spellcheck — which
 * matters once it shows cleartext on a phone keyboard. Autocomplete defaults
 * to "off" for Wi-Fi credentials and API keys.
 */
export function PasswordReveal(
  input: HTMLInputElement,
  opts: { autocomplete?: string; className?: string } = {},
): PasswordRevealHandle {
  const wrap = document.createElement("div");
  wrap.className = opts.className ? `k-pw ${opts.className}` : "k-pw";
  input.classList.add("k-pw-input");
  input.type = "password";
  input.setAttribute("autocomplete", opts.autocomplete ?? "off");
  input.setAttribute("autocapitalize", "off");
  input.setAttribute("autocorrect", "off");
  input.setAttribute("spellcheck", "false");
  // Ask the common password-manager extensions not to decorate / autofill it.
  input.setAttribute("data-1p-ignore", "");
  input.setAttribute("data-lpignore", "true");
  input.setAttribute("data-bwignore", "");

  const b = document.createElement("button");
  b.type = "button";
  b.className = "k-pw-toggle";
  let on = false;
  const sync = (): void => {
    b.replaceChildren(icon(on ? "eye-off" : "eye"));
    const label = on ? "Hide password" : "Show password";
    b.setAttribute("aria-label", label);
    b.title = label;
    b.setAttribute("aria-pressed", String(on));
    wrap.classList.toggle("k-pw--shown", on);
  };
  const setShown = (v: boolean): void => {
    if (v === on) return;
    on = v;
    // Swapping `type` can reset the selection in some engines: restore the
    // caret / selection the user had.
    const start = input.selectionStart;
    const end = input.selectionEnd;
    input.type = on ? "text" : "password";
    if (typeof start === "number" && typeof end === "number" && typeof input.setSelectionRange === "function") {
      try {
        input.setSelectionRange(start, end);
      } catch {
        /* not a text-selectable state; nothing to restore */
      }
    }
    sync();
  };
  // Pressing the button must not steal focus from the input (that would close
  // the phone keyboard and lose the caret).
  const keepFocus = (ev: Event): void => ev.preventDefault();
  b.addEventListener("pointerdown", keepFocus);
  b.addEventListener("mousedown", keepFocus);
  b.addEventListener("click", () => setShown(!on));
  sync();
  wrap.append(input, b);
  return { el: wrap, input, toggle: b, shown: () => on, setShown };
}

// -- Slider ------------------------------------------------------------------

export interface SliderHandle {
  el: HTMLElement;
  input: HTMLInputElement;
  setValueText: (t: string) => void;
}

export function Slider(opts: {
  label: string;
  min: number;
  max: number;
  /** The grid; 0 = continuous (`step="any"`). */
  step: number;
  value: number;
  format?: (v: number) => string;
  onInput?: (v: number) => void;
  /** Fired on the native `change` event (drag release / commit), after the last
   * `input`. Use this for effects that are disruptive to apply continuously
   * (e.g. reflowing the whole UI) so the value is only committed once the user
   * settles. The numeric readout still previews live via `input`. */
  onChange?: (v: number) => void;
}): SliderHandle {
  const wrap = document.createElement("div");
  wrap.className = "k-slider";
  const head = document.createElement("div");
  head.className = "k-slider-head";
  const name = document.createElement("span");
  name.textContent = opts.label;
  const val = document.createElement("span");
  val.className = "k-slider-val";
  const fmt = opts.format ?? ((v: number) => String(v));
  val.textContent = fmt(opts.value);
  head.append(name, val);
  const input = document.createElement("input");
  input.type = "range";
  input.min = String(opts.min);
  input.max = String(opts.max);
  // step 0 = continuous (a float uniform's native precision); the HTML
  // default for a missing/zero step would be 1.
  input.step = opts.step > 0 ? String(opts.step) : "any";
  input.value = String(opts.value);
  input.addEventListener("input", () => {
    const v = parseFloat(input.value);
    val.textContent = fmt(v);
    opts.onInput?.(v);
  });
  if (opts.onChange) {
    input.addEventListener("change", () => opts.onChange?.(parseFloat(input.value)));
  }
  wrap.append(head, input);
  return { el: wrap, input, setValueText: (t) => (val.textContent = t) };
}

// -- Chip --------------------------------------------------------------------

export function Chip(opts: {
  label: string;
  on?: boolean;
  icon?: IconName;
  onClick?: () => void;
}): HTMLButtonElement {
  const c = document.createElement("button");
  c.type = "button";
  c.className = "k-chip";
  if (opts.on) c.classList.add("k-chip--on");
  if (opts.icon) c.appendChild(icon(opts.icon));
  const span = document.createElement("span");
  span.textContent = opts.label;
  c.appendChild(span);
  if (opts.onClick) c.addEventListener("click", opts.onClick);
  return c;
}

// -- Switch ------------------------------------------------------------------

export interface SwitchHandle {
  el: HTMLButtonElement;
  set: (on: boolean) => void;
}

/** A sliding on/off toggle (track + knob) — the app's on/off control. `label`
 * becomes the accessible name. `onChange` fires with the new state on tap. */
export function Switch(opts: {
  on: boolean;
  label?: string;
  onChange: (on: boolean) => void;
}): SwitchHandle {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "k-switch";
  b.setAttribute("role", "switch");
  if (opts.label) b.setAttribute("aria-label", opts.label);
  const knob = document.createElement("span");
  knob.className = "k-switch-knob";
  b.appendChild(knob);
  let on = opts.on;
  const sync = (): void => {
    b.classList.toggle("k-switch--on", on);
    b.setAttribute("aria-checked", String(on));
  };
  sync();
  b.addEventListener("click", () => {
    on = !on;
    sync();
    opts.onChange(on);
  });
  return { el: b, set: (v: boolean) => { on = v; sync(); } };
}

// -- StatusPill --------------------------------------------------------------

export type PillState = "connected" | "connecting" | "offline" | "error";

export interface PillHandle {
  el: HTMLButtonElement;
  set: (state: PillState, text: string) => void;
}

export function StatusPill(onClick?: () => void): PillHandle {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "k-pill";
  b.dataset["state"] = "offline";
  const dot = document.createElement("span");
  dot.className = "k-pill-dot";
  const label = document.createElement("span");
  label.textContent = "offline";
  b.append(dot, label);
  if (onClick) b.addEventListener("click", onClick);
  return {
    el: b,
    set: (state, text) => {
      b.dataset["state"] = state;
      label.textContent = text;
    },
  };
}

// -- EmptyState --------------------------------------------------------------

export function EmptyState(opts: {
  icon?: IconName;
  title: string;
  action?: HTMLElement | undefined;
}): HTMLElement {
  const d = document.createElement("div");
  d.className = "k-empty";
  if (opts.icon) d.appendChild(icon(opts.icon));
  const t = document.createElement("div");
  t.textContent = opts.title;
  d.appendChild(t);
  if (opts.action) d.appendChild(opts.action);
  return d;
}

// -- Sheet (bottom sheet / modal) --------------------------------------------

export interface SheetHandle {
  title: HTMLHeadingElement;
  subtitle: HTMLElement;
  actions: HTMLElement;
  fields: HTMLElement;
  body: HTMLElement;
  footer: HTMLElement;
  close: () => void;
  /** Keep this button reachable while the keyboard leaves little room. */
  setPrimaryAction: (button: HTMLButtonElement) => void;
}

let sheetTitleId = 0;

/** Fired on document after a modal sheet layer is removed. */
const SHEET_LAYERS_CHANGED = "k-sheet-layers-changed";

/** The desktop details column, when a details-capable sheet can go there now:
 * a wide layout with no modal sheet beneath it (a stacked flow stays modal).
 * A new sheet (no `own` layer) goes on top of every open sheet; an open one
 * (`own`) is blocked only by the sheets under it, so a details sheet with a
 * rename stacked on it returns to the column as it would have opened there. */
function detailsHost(own?: HTMLElement): HTMLElement | null {
  if (!window.matchMedia(WIDE_NAV_QUERY).matches) return null;
  const layers = Array.from(document.querySelectorAll<HTMLElement>(".k-sheet-layer:not(.k-sheet-layer--closing)"));
  const at = own ? layers.indexOf(own) : -1;
  const beneath = at >= 0 ? layers.slice(0, at) : layers;
  return beneath.length > 0
    ? null
    : document.querySelector<HTMLElement>(".shell--desktop-nav .desktop-details-selection");
}

/** Present a sheet, or place contextual content in the desktop details column.
 * A details sheet follows the layout while it is open: crossing the wide-layout
 * breakpoint (a resize, a foldable opening or closing) moves the same element
 * between the details column and a bottom sheet, so its state (an in-progress
 * rename, a scroll position, focus) survives. */
/** Does the sheet have more than it shows (its body, or itself when compact)? */
function sheetOverflows(sheet: HTMLElement, body: HTMLElement): boolean {
  return body.scrollHeight > body.clientHeight || sheet.scrollHeight > sheet.clientHeight;
}

export function Sheet(title: string, opts: { onClose?: () => void; desktop?: "details" } = {}): SheetHandle {
  const sheet = document.createElement("div");
  sheet.tabIndex = -1;
  const head = document.createElement("div");
  head.className = "k-sheet-head";
  const h = document.createElement("h2");
  h.textContent = title;
  h.id = `k-sheet-title-${++sheetTitleId}`;
  sheet.setAttribute("aria-labelledby", h.id);
  const subtitle = document.createElement("div");
  subtitle.className = "k-sheet-subtitle";
  const controls = document.createElement("div");
  controls.className = "k-sheet-controls";
  const actions = document.createElement("div");
  actions.className = "k-sheet-actions";
  const fields = document.createElement("div");
  fields.className = "k-sheet-fields";
  const x = IconButton("close", { title: "Close", onClick: () => close() });
  controls.append(actions, x);
  head.append(h, controls, subtitle, fields);
  const body = document.createElement("div");
  const footer = document.createElement("div");
  footer.className = "k-sheet-footer";
  sheet.append(head, body, footer);
  let primaryAction: HTMLButtonElement | undefined;
  const setPrimaryAction = (button: HTMLButtonElement): void => {
    primaryAction?.classList.remove("k-sheet-primary-action");
    primaryAction = button;
    button.classList.add("k-sheet-primary-action");
  };

  const layer = document.createElement("div");
  layer.className = "k-sheet-layer";
  const scrim = document.createElement("div");
  scrim.className = "k-sheet-scrim";
  scrim.addEventListener("click", () => close());
  // Where the focus goes back to on close (the opener, or its rebuilt card).
  const focusTarget = sheetFocusTarget();
  let mode: "panel" | "modal" | undefined;
  let panel: DetailsMount | undefined;
  let closed = false;

  function asPanel(host: HTMLElement): void {
    mode = "panel";
    layer.remove();
    sheet.className = "desktop-detail-panel";
    sheet.setAttribute("role", "region");
    sheet.removeAttribute("aria-modal");
    panel = mountDetails(host, sheet, () => {
      // Closed by the panel itself (Escape) or cleared by a route change.
      if (closed) return;
      closed = true;
      stopFollowing();
      opts.onClose?.();
    }, focusTarget);
  }

  function asModal(immediate: boolean): void {
    mode = "modal";
    panel?.detach();
    panel = undefined;
    sheet.className = "k-sheet";
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    layer.append(scrim, sheet);
    if (immediate) {
      // A panel moved out of the details column goes beneath any sheet already
      // stacked on it (e.g. a rename opened from the panel); a new sheet opens on top.
      document.body.insertBefore(layer, document.querySelector(".k-sheet-layer"));
    } else {
      document.body.append(layer);
    }
    if (immediate) {
      // Already on screen as a panel: show it in place, without sliding in.
      scrim.classList.add("k-sheet--in");
      sheet.classList.add("k-sheet--in");
    } else {
      requestAnimationFrame(() => {
        if (closed || mode !== "modal") return;
        scrim.classList.add("k-sheet--in");
        sheet.classList.add("k-sheet--in");
      });
    }
  }

  // Re-host on a breakpoint crossing, keeping focus where it was.
  const wide = opts.desktop === "details" ? window.matchMedia(WIDE_NAV_QUERY) : undefined;
  function stopFollowing(): void {
    wide?.removeEventListener("change", followLayout);
    if (wide) document.removeEventListener(SHEET_LAYERS_CHANGED, followLayout);
  }
  function followLayout(): void {
    if (closed) return;
    const focused = document.activeElement;
    const host = detailsHost(layer);
    if (mode === "modal" && host) asPanel(host);
    else if (mode === "panel" && !window.matchMedia(WIDE_NAV_QUERY).matches) asModal(true);
    else return;
    // Moving the element drops focus, and mounting a panel takes it: give it back,
    // whether it was in this sheet or in a sheet stacked on it.
    if (focused instanceof HTMLElement && focused !== document.body && focused.isConnected &&
        document.activeElement !== focused) {
      focused.focus({ preventScroll: true });
    }
  }

  sheet.addEventListener("keydown", (event) => {
    if (mode !== "modal" || event.defaultPrevented || isImeComposing(event)) return;
    if (event.key === "Escape") {
      // A control that uses Escape itself gets it instead of the sheet.
      if (escapeBelongsToControl(event.target, sheet)) return;
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== "Tab") return;
    const controls = Array.from(sheet.querySelectorAll<HTMLElement>(
      "button, input, select, textarea, a[href], summary, [tabindex], [contenteditable=true]",
    )).filter((el) =>
      el.tabIndex >= 0 && !el.matches(":disabled") &&
      el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible",
    );
    const edge = event.shiftKey ? controls[0] : controls.at(-1);
    if (edge && document.activeElement !== edge && !(event.shiftKey && document.activeElement === sheet)) return;
    event.preventDefault();
    (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
  });

  // Docking only changes the available space. Reveal the focused control
  // inside this sheet if that space actually clips it.
  const revealField = (): void => {
    const field = document.activeElement;
    if (mode !== "modal" || !layer.hasAttribute("data-ime-owner") ||
        !field?.matches("input, textarea, [contenteditable]") ||
        !body.contains(field) || !sheetOverflows(sheet, body)) return;
    const fieldRect = field.getBoundingClientRect();
    const sheetRect = sheet.getBoundingClientRect();
    const gap = 8;
    const bottomInset = parseFloat(getComputedStyle(sheet).paddingBottom);
    const actionHeight = primaryAction?.getBoundingClientRect().height ?? 0;
    const fieldAndActionHeight = fieldRect.height + actionHeight + gap * 2 + bottomInset;
    const compact = sheet.clientHeight < head.getBoundingClientRect().height + fieldAndActionHeight;
    const pinAction = compact && actionHeight > 0 && sheet.clientHeight >= fieldAndActionHeight;
    sheet.classList.toggle("k-sheet--compact", compact);
    sheet.classList.toggle("k-sheet--pin-action", pinAction);
    // Compact: the whole sheet scrolls (the head goes with it); else only the body.
    const scroller = compact ? sheet : body;
    if (scroller.scrollHeight <= scroller.clientHeight) return;
    const actionTop = pinAction && primaryAction ? primaryAction.getBoundingClientRect().top : sheetRect.bottom;
    const top = (compact ? sheetRect.top : head.getBoundingClientRect().bottom) + gap;
    const viewBottom = compact ? sheetRect.bottom - bottomInset : body.getBoundingClientRect().bottom;
    const bottom = Math.min(viewBottom, actionTop - gap);
    // Keep a focus label in view when the compact sheet has room for both.
    const label = compact && (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
      ? field.labels?.[0]
      : undefined;
    const labelTop = label?.getBoundingClientRect().top ?? fieldRect.top;
    const fieldTop = fieldRect.bottom - labelTop <= bottom - top ? Math.min(labelTop, fieldRect.top) : fieldRect.top;
    if (fieldTop < top) scroller.scrollTop += fieldTop - top;
    else if (fieldRect.bottom > bottom) scroller.scrollTop += Math.min(fieldRect.bottom - bottom, fieldTop - top);
  };
  if (typeof CSS !== "undefined" && CSS.supports("-webkit-touch-callout", "none")) {
    // Focus without scrolling before Safari's default pointer handling.
    // The default handling still places the caret at the point the user tapped.
    sheet.addEventListener("mousedown", (event) => {
      const field = event.target;
      if (mode === "modal" && event.button === 0 && field instanceof HTMLElement &&
          field !== document.activeElement && wantsKeyboard(field)) {
        field.focus({ preventScroll: true });
      }
    });
  }
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(revealField);
  observer?.observe(sheet);
  sheet.addEventListener("focusin", () => requestAnimationFrame(revealField));

  function close(): void {
    if (closed) return;
    if (mode === "panel") {
      // mountDetails removes the panel, restores focus and runs onClose above.
      panel?.close();
      observer?.disconnect();
      return;
    }
    closed = true;
    stopFollowing();
    const focused = document.activeElement;
    const hadFocus = focused instanceof HTMLElement && sheet.contains(focused);
    if (hadFocus) focused.blur();
    layer.classList.add("k-sheet-layer--closing");
    observer?.disconnect();
    opts.onClose?.();
    scrim.classList.remove("k-sheet--in");
    sheet.classList.remove("k-sheet--in");
    setTimeout(() => {
      layer.remove();
      // A details sheet kept modal under this one can return to the column now.
      document.dispatchEvent(new Event(SHEET_LAYERS_CHANGED));
      if (hadFocus) {
        // The parent sheet becomes focusable again after the closing layer is gone.
        const deadline = performance.now() + 250;
        const restore = (): void => {
          if (document.activeElement !== document.body) return;
          const previous = focusTarget();
          if (!previous) return;
          const visibility = getComputedStyle(previous).visibility;
          if (visibility !== "hidden" && visibility !== "collapse") previous.focus({ preventScroll: true });
          else if (performance.now() < deadline) requestAnimationFrame(restore);
        };
        requestAnimationFrame(restore);
      }
    }, 320);
  }

  const host = wide ? detailsHost() : null;
  if (host) asPanel(host);
  else asModal(false);
  wide?.addEventListener("change", followLayout);
  if (wide) document.addEventListener(SHEET_LAYERS_CHANGED, followLayout);
  sheet.focus({ preventScroll: true });
  return { title: h, subtitle, actions, fields, body, footer, close, setPrimaryAction };
}

/** An editable metadata value in a sheet header. */
export function SheetField(opts: {
  label: string;
  value: string;
  emptyLabel: string;
  icon: IconName;
  onClick: () => void;
}): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "k-sheet-field";
  const value = document.createElement("span");
  value.textContent = opts.value || opts.emptyLabel;
  const name = opts.value ? `${opts.label}: ${opts.value}` : opts.emptyLabel;
  button.title = name;
  button.setAttribute("aria-label", name);
  button.setAttribute("aria-haspopup", "dialog");
  button.classList.toggle("k-sheet-field--empty", !opts.value);
  button.append(icon(opts.icon), value);
  button.addEventListener("click", opts.onClick);
  return button;
}

/** A sheet row for a secondary action or an editable value. */
export function SheetRow(opts: {
  label: string;
  value?: string;
  icon?: IconName;
  onClick: () => void;
}): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "k-sheet-row";
  if (opts.icon) button.append(icon(opts.icon));
  const label = document.createElement("span");
  label.textContent = opts.label;
  button.append(label);
  if (opts.value !== undefined) {
    const value = document.createElement("span");
    value.className = "k-sheet-row-value";
    value.textContent = opts.value;
    button.append(value);
  }
  button.addEventListener("click", opts.onClick);
  return button;
}

// -- Confirm dialog ----------------------------------------------------------

/**
 * A centered modal confirmation in the app design language — a replacement for
 * the browser's `confirm()`. Dims + blurs the app behind it, animates in like a
 * Sheet, and resolves `true` (confirmed) / `false` (cancelled, scrim tap, ✕-less
 * Escape). Set `danger` for destructive actions (red confirm button). Set
 * `trippy` (FUG-127) to melt the flat blur into an animated diffraction warp —
 * used by the Acid Mode entry prompt.
 */
export function confirmDialog(opts: {
  message: string;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  trippy?: boolean;
  /** Hands out a way to answer it from elsewhere (a MIDI button, leaving the page), and one to
   * change its message while it is open. */
  onOpen?: (answer: (result: boolean) => void, say: (message: string) => void) => void;
}): Promise<boolean> {
  return new Promise((resolve) => {
    const scrim = document.createElement("div");
    scrim.className = opts.trippy ? "k-confirm-scrim k-confirm-scrim--trippy" : "k-confirm-scrim";
    let diffraction: DiffractionHandle | null = null;
    const dialog = document.createElement("div");
    // `trippy` gives the dialog a blur→crisp materialize (see .k-confirm--trippy),
    // to match the Acid Mode diffraction backdrop it opens over.
    dialog.className = opts.trippy ? "k-confirm k-confirm--trippy" : "k-confirm";
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");

    if (opts.title) {
      const h = document.createElement("h2");
      h.className = "k-confirm-title";
      h.textContent = opts.title;
      dialog.appendChild(h);
    }
    const msg = document.createElement("p");
    msg.className = "k-confirm-msg";
    msg.textContent = opts.message;
    dialog.appendChild(msg);

    const actions = document.createElement("div");
    actions.className = "k-confirm-actions";
    const cancelBtn = Button({
      label: opts.cancelLabel ?? "Cancel",
      variant: "quiet",
      onClick: () => done(false),
    });
    const confirmBtn = Button({
      label: opts.confirmLabel ?? "Confirm",
      variant: opts.danger ? "danger" : "primary",
      onClick: () => done(true),
    });
    actions.append(cancelBtn, confirmBtn);
    dialog.appendChild(actions);

    document.body.append(scrim, dialog);
    // Force the pre-`--in` styles (opacity 0, blurred/scaled ghost) to resolve as
    // the transition baseline BEFORE flipping to `--in`. Without this, the append
    // and the class-add coalesce into a single style pass and the browser paints
    // the dialog straight in its final state — the entrance transition never fires
    // and it "pops". Reading layout flushes the baseline.
    void dialog.offsetHeight;
    requestAnimationFrame(() => {
      scrim.classList.add("k-confirm--in");
      dialog.classList.add("k-confirm--in");
      confirmBtn.focus();
      if (opts.trippy) diffraction = attachDiffractionBackdrop(scrim);
    });

    let closed = false;
    function done(result: boolean): void {
      if (closed) return;
      closed = true;
      diffraction?.detach();
      document.removeEventListener("keydown", onKey);
      scrim.classList.remove("k-confirm--in");
      dialog.classList.remove("k-confirm--in");
      setTimeout(() => {
        scrim.remove();
        dialog.remove();
      }, 200);
      resolve(result);
    }
    function onKey(ev: KeyboardEvent): void {
      if (ev.key === "Escape") done(false);
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", () => done(false));
    opts.onOpen?.(done, (message) => {
      // A shorter message keeps its height: the buttons stay where the finger is.
      msg.style.minHeight = `${msg.offsetHeight}px`;
      msg.textContent = message;
    });
  });
}

/**
 * Like `confirmDialog`, but with N labelled choices — resolves the chosen id, or
 * `null` when dismissed (scrim tap / Escape). Use for "Save / Discard / (stay)"
 * style prompts where dismissing must be distinct from either action.
 */
export function choiceDialog(opts: {
  message: string;
  title?: string;
  choices: Array<{ id: string; label: string; variant?: "primary" | "quiet" | "danger" }>;
}): Promise<string | null> {
  return new Promise((resolve) => {
    const scrim = document.createElement("div");
    scrim.className = "k-confirm-scrim";
    const dialog = document.createElement("div");
    dialog.className = "k-confirm";
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");

    if (opts.title) {
      const h = document.createElement("h2");
      h.className = "k-confirm-title";
      h.textContent = opts.title;
      dialog.appendChild(h);
    }
    const msg = document.createElement("p");
    msg.className = "k-confirm-msg";
    msg.textContent = opts.message;
    dialog.appendChild(msg);

    const actions = document.createElement("div");
    actions.className = "k-confirm-actions";
    for (const choice of opts.choices) {
      actions.append(
        Button({ label: choice.label, variant: choice.variant ?? "quiet", onClick: () => done(choice.id) }),
      );
    }
    dialog.appendChild(actions);

    document.body.append(scrim, dialog);
    requestAnimationFrame(() => {
      scrim.classList.add("k-confirm--in");
      dialog.classList.add("k-confirm--in");
    });

    let closed = false;
    function done(result: string | null): void {
      if (closed) return;
      closed = true;
      document.removeEventListener("keydown", onKey);
      scrim.classList.remove("k-confirm--in");
      dialog.classList.remove("k-confirm--in");
      setTimeout(() => {
        scrim.remove();
        dialog.remove();
      }, 200);
      resolve(result);
    }
    function onKey(ev: KeyboardEvent): void {
      if (ev.key === "Escape") done(null);
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", () => done(null));
  });
}

// -- Toast -------------------------------------------------------------------

let toastHost: HTMLElement | null = null;
function ensureToastHost(): HTMLElement {
  if (toastHost === null) {
    toastHost = document.createElement("div");
    toastHost.className = "k-toast-host";
    document.body.append(toastHost);
  }
  return toastHost;
}

/** Show `message` for a moment (`until`: gone early once that resolves). */
export function toast(
  message: string,
  opts: { error?: boolean; ms?: number; until?: Promise<unknown>; action?: { label: string; onClick: () => void } } = {},
): void {
  logToast(message, opts.error === true); // diagnostics app log (never throws)
  const host = ensureToastHost();
  const t = document.createElement("div");
  t.className = "k-toast";
  if (opts.error) t.classList.add("k-toast--err");
  t.textContent = message;
  if (opts.action) {
    // One trailing action ("Details"), spaced off the text; the toast stays tappable.
    const act = opts.action;
    t.classList.add("k-toast--action");
    const b = document.createElement("button");
    b.type = "button";
    b.className = "k-toast-action";
    b.textContent = act.label;
    b.addEventListener("click", () => {
      t.remove();
      act.onClick();
    });
    t.append(b);
  }
  host.append(t);
  void opts.until?.then(() => t.remove());
  requestAnimationFrame(() => t.classList.add("k-toast--in"));
  setTimeout(() => {
    t.classList.remove("k-toast--in");
    setTimeout(() => t.remove(), 160);
  }, opts.ms ?? 2600);
}

// -- HelpTip -----------------------------------------------------------------

export interface HelpTipHandle {
  el: HTMLElement;
  /** Reveal the popover (e.g. to start expanded). No-op if already open. */
  open: () => void;
  close: () => void;
}

/**
 * A floating help affordance: a small “?” trigger that reveals a popover bubble
 * with explanatory text and an optional action. This is the shared pattern for
 * inline help across the app — a light, dismissible tooltip rather than a card
 * baked into the content flow. The caller positions `el` (e.g. an absolute/
 * fixed corner) via a wrapper class; the popover anchors to the trigger.
 */
export function HelpTip(opts: {
  title?: string;
  body: string | Node;
  action?: { label: string; icon?: IconName; onClick: () => void };
  label?: string; // aria-label for the trigger
  align?: "left" | "right"; // which edge the popover aligns to (default right)
  // Which vertical direction the popover opens (default "down"). Use "up" when
  // the trigger sits near the bottom of the viewport so the bubble stays in
  // bounds (e.g. the first-run tour hint anchored above the tab bar).
  direction?: "up" | "down";
  defaultOpen?: boolean; // start expanded (e.g. a first-run hint) instead of collapsed
  // Fired when the USER dismisses an open tip (outside press / Escape / tapping
  // the trigger) — NOT on a programmatic `close()` (teardown, the action button).
  // Lets a first-run hint record that it's been acknowledged.
  onDismiss?: () => void;
}): HelpTipHandle {
  const el = document.createElement("div");
  el.className = "k-helptip";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "k-helptip-btn";
  const lbl = opts.label ?? "Help";
  btn.title = lbl;
  btn.setAttribute("aria-label", lbl);
  btn.setAttribute("aria-expanded", "false");
  btn.appendChild(icon("help"));

  // Visibility is driven entirely by the `.k-helptip--open` class on `el` (see
  // tokens.css) rather than the `hidden` attribute: the popover's own
  // `display: flex` would override `[hidden]`, so toggling `hidden` could never
  // dismiss it. Class-based state also lets the bubble animate in/out.
  const pop = document.createElement("div");
  pop.className = "k-helptip-pop";
  if (opts.align === "left") pop.classList.add("k-helptip-pop--left");
  if (opts.direction === "up") pop.classList.add("k-helptip-pop--up");
  if (opts.title) {
    const t = document.createElement("div");
    t.className = "k-helptip-title";
    t.textContent = opts.title;
    pop.appendChild(t);
  }
  const body = document.createElement("div");
  body.className = "k-helptip-body";
  if (typeof opts.body === "string") body.textContent = opts.body;
  else body.appendChild(opts.body);
  pop.appendChild(body);
  if (opts.action) {
    const a = opts.action;
    const btnOpts: ButtonOpts = {
      label: a.label,
      variant: "primary",
      onClick: () => {
        close();
        a.onClick();
      },
    };
    if (a.icon) btnOpts.icon = a.icon;
    pop.appendChild(Button(btnOpts));
  }

  let open = false;
  // Dismiss on any press outside the tip. Registered in the CAPTURE phase so a
  // stray `stopPropagation()` on an in-app control (effect rows, editor panes,
  // the layout drag handles all do this) can't swallow the press before it
  // reaches us — a bubble-phase listener here would leave the tip stuck open.
  // `pointerdown` (not `click`) makes the dismissal feel immediate.
  function onDocPointer(ev: Event): void {
    if (!el.contains(ev.target as Node)) dismiss();
  }
  function onKey(ev: KeyboardEvent): void {
    if (!ev.defaultPrevented && ev.key === "Escape") {
      dismiss();
      btn.focus();
    }
  }
  function openPop(): void {
    if (open) return;
    open = true;
    btn.setAttribute("aria-expanded", "true");
    el.classList.add("k-helptip--open");
    // Defer registration so the very press that opened the tip doesn't also
    // count as an outside press and close it again.
    setTimeout(() => {
      document.addEventListener("pointerdown", onDocPointer, true);
      document.addEventListener("keydown", onKey);
    }, 0);
  }
  function close(): void {
    if (!open) return;
    open = false;
    btn.setAttribute("aria-expanded", "false");
    el.classList.remove("k-helptip--open");
    document.removeEventListener("pointerdown", onDocPointer, true);
    document.removeEventListener("keydown", onKey);
  }
  // User-initiated close (vs. the programmatic `close()` used for teardown / the
  // action button): collapse, then notify so a first-run hint can be recorded.
  function dismiss(): void {
    if (!open) return;
    close();
    opts.onDismiss?.();
  }
  btn.addEventListener("click", () => (open ? dismiss() : openPop()));

  el.append(btn, pop);
  // Start expanded when asked (e.g. a first-run hint that should be seen without
  // a click). The wrapper carries `.k-helptip--open` from the outset, so it
  // mounts already-open; the outside-press/Escape dismissal then applies as usual.
  if (opts.defaultOpen) openPop();
  return { el, open: openPop, close };
}
