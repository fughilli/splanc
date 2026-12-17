/** Some IMEs report the key that commits composition as keyCode 229 even
 * after isComposing has cleared (notably Safari's Enter event). */
export function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

/**
 * Whether an Escape keydown on `target` belongs to the control itself rather
 * than to the surface around it (`root`, e.g. a sheet): a native select (closes
 * its list), a non-empty search field (clears it), or anything inside an
 * expanded disclosure/combobox (`aria-expanded="true"`, e.g. an open
 * autocomplete). Composition and defaultPrevented events are the caller's
 * check (see isImeComposing).
 */
export function escapeBelongsToControl(target: EventTarget | null, root: Element): boolean {
  if (!(target instanceof Element) || !root.contains(target)) return false;
  const tag = target.tagName;
  if (tag === "SELECT") return true;
  if (tag === "INPUT" && (target as HTMLInputElement).type === "search" && (target as HTMLInputElement).value !== "") {
    return true;
  }
  const expanded = target.closest('[aria-expanded="true"]');
  return expanded !== null && root.contains(expanded);
}

const textInputTypes = new Set(["text", "search", "url", "tel", "email", "password", "number"]);

export function wantsKeyboard(element: Element | null): boolean {
  if (!(element instanceof HTMLElement) || element.inputMode === "none") return false;
  if (element instanceof HTMLInputElement) {
    return textInputTypes.has(element.type) && !element.readOnly && !element.disabled;
  }
  if (element instanceof HTMLTextAreaElement) return !element.readOnly && !element.disabled;
  return element.isContentEditable;
}

/** Mobile browsers can shrink and pan only the visible viewport when their
 * keyboard opens. Give fixed app surfaces the visible bounds while editing. */
export function initKeyboardViewport(): void {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const root = document.documentElement;
  const resizesContent = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
    ?.content.split(",").some((entry) => entry.trim() === "interactive-widget=resizes-content");
  let frame = 0;
  let open = false;
  let owner: Element | null = null;
  let restingWidth = root.clientWidth;
  let restingHeight = root.clientHeight;
  let imeTop: number | undefined;
  let imeHeight: number | undefined;

  const update = (): void => {
    frame = 0;
    // Require an edit to enter keyboard mode, ignore pinch zoom, and allow the
    // viewport to finish recovering after focus leaves or a sheet closes.
    const focused = document.activeElement;
    const editable = wantsKeyboard(focused);
    const focusOwner = focused?.closest(".k-sheet-layer, .shell, [data-keyboard-surface]") ?? null;
    // Detect keyboard occlusion in a sheet against the root client height.
    // Safari can report a smaller innerHeight after panning.
    const sheet = (editable ? focusOwner : owner)?.classList.contains("k-sheet-layer");
    const layoutHeight = root.clientHeight;
    const layoutWidth = root.clientWidth;
    const height = sheet ? layoutHeight : window.innerHeight;
    const covered = height - viewport.height;
    // When the browser resizes the layout itself, the visual and layout
    // viewports shrink together. Use the last unoccluded layout size to keep
    // track of keyboard state while the browser positions the surfaces.
    if (layoutWidth !== restingWidth || (!open && !editable)) {
      restingWidth = layoutWidth;
      restingHeight = layoutHeight;
    } else {
      restingHeight = Math.max(restingHeight, layoutHeight);
    }
    const editing = viewport.scale === 1 && (open || editable);
    const resized = editing && resizesContent === true && restingHeight - layoutHeight >= 100;
    const inset = editing && !resized && covered >= 48;
    const next = resized || inset;
    // Keep the same surface docked until the keyboard has finished closing.
    const nextOwner = next ? (editable ? focusOwner : owner) : null;
    if (nextOwner !== owner) {
      owner?.removeAttribute("data-ime-owner");
      owner = nextOwner;
      owner?.setAttribute("data-ime-owner", "");
    }
    if (inset) {
      const top = Math.round(Math.max(0, viewport.offsetTop));
      const height = Math.round(viewport.height);
      if (top !== imeTop) {
        imeTop = top;
        root.style.setProperty("--ime-top", `${top}px`);
      }
      if (height !== imeHeight) {
        imeHeight = height;
        root.style.setProperty("--ime-height", `${height}px`);
      }
    } else if (imeHeight !== undefined) {
      imeTop = imeHeight = undefined;
      root.style.removeProperty("--ime-top");
      root.style.removeProperty("--ime-height");
    }
    root.toggleAttribute("data-ime-resized", resized);
    if (next !== open) root.toggleAttribute("data-ime", next);
    open = next;
  };

  function schedule(): void {
    if (!frame) frame = requestAnimationFrame(update);
  }

  viewport.addEventListener("resize", schedule);
  viewport.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  document.addEventListener("focusin", schedule);
  document.addEventListener("focusout", schedule);
  schedule();
}
