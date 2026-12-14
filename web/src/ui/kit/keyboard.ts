/** Some IMEs report the key that commits composition as keyCode 229 even
 * after isComposing has cleared (notably Safari's Enter event). */
export function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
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
  let frame = 0;
  let open = false;
  let owner: Element | null = null;

  const update = (): void => {
    frame = 0;
    // Require an edit to enter keyboard mode, ignore pinch zoom, and allow the
    // viewport to finish recovering after focus leaves or a sheet closes.
    const focused = document.activeElement;
    const editable = wantsKeyboard(focused);
    const focusOwner = focused?.closest(".k-sheet-layer, .shell") ?? null;
    // Safari can report an innerHeight already reduced by the keyboard after
    // panning. Fixed sheets are still laid out against the root client height.
    const sheet = (editable ? focusOwner : owner)?.classList.contains("k-sheet-layer");
    const height = sheet ? root.clientHeight : window.innerHeight;
    const covered = height - viewport.height;
    const next = viewport.scale === 1 && covered >= 48 && (open || editable);
    // Keep the same surface docked until the keyboard has finished closing.
    const nextOwner = next ? (editable ? focusOwner : owner) : null;
    if (nextOwner !== owner) {
      owner?.removeAttribute("data-ime-owner");
      owner = nextOwner;
      owner?.setAttribute("data-ime-owner", "");
    }
    if (next) {
      const top = Math.max(0, viewport.offsetTop);
      root.style.setProperty("--ime-top", `${top}px`);
      root.style.setProperty("--ime-height", `${viewport.height}px`);
      root.style.setProperty("--ime-bottom", `${Math.max(0, covered - top)}px`);
    } else if (open) {
      root.style.removeProperty("--ime-top");
      root.style.removeProperty("--ime-height");
      root.style.removeProperty("--ime-bottom");
    }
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
