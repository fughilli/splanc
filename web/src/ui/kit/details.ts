import { escapeBelongsToControl, isImeComposing } from "./keyboard";

export const WIDE_NAV_QUERY = "(min-width: 600px)";

const selections = new WeakMap<HTMLElement, (restoreFocus: boolean) => void>();

/**
 * Only a panel's body scrolls (desktop.css: the head with Close stays out of the
 * scroller). The panel itself takes focus when it opens, and the browser scrolls a
 * focused element's ancestors, never its children: hand the scrolling keys to the body.
 */
export function scrollPanelBody(panel: HTMLElement, event: KeyboardEvent): void {
  if (event.target !== panel || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const body = panel.children[1];
  if (!(body instanceof HTMLElement)) return;
  const max = body.scrollHeight - body.clientHeight;
  if (max <= 0) return;
  const page = Math.max(40, body.clientHeight * 0.85);
  const step: Record<string, number> = {
    ArrowDown: 40,
    ArrowUp: -40,
    PageDown: page,
    PageUp: -page,
    " ": event.shiftKey ? -page : page,
    Home: -max,
    End: max,
  };
  const delta = step[event.key];
  if (delta === undefined) return;
  event.preventDefault();
  body.scrollTop = Math.min(max, Math.max(0, body.scrollTop + delta));
}

/** Clear the panel before a route change or when switching to the phone layout. */
export function clearDetails(host: HTMLElement): void {
  selections.get(host)?.(false);
}

/** Find the opener again if a library refresh rebuilt its card while it was open. */
export function sheetFocusTarget(): () => HTMLElement | null {
  const opener = document.activeElement;
  if (!(opener instanceof HTMLElement) || opener === document.body) return () => null;
  const region = opener.closest<HTMLElement>(".k-sheet, .desktop-detail-panel, .shell-outlet");
  const key = opener.dataset["libraryKey"];
  return () => {
    if (opener.isConnected) return opener;
    if (!region?.isConnected) return null;
    if (key) {
      const card = Array.from(region.querySelectorAll<HTMLElement>("[data-library-key]"))
        .find((el) => el.dataset["libraryKey"] === key);
      if (card) return card;
    }
    return region.matches(".k-sheet, .desktop-detail-panel") ? region : null;
  };
}

export interface DetailsMount {
  /** Close the panel (runs onClose, returns focus to the opener). */
  close: () => void;
  /** Take the panel out of the column without closing it (the caller re-hosts
   * it, e.g. as a bottom sheet after the layout turned narrow). */
  detach: () => void;
}

export function mountDetails(
  host: HTMLElement,
  panel: HTMLElement,
  onClose?: () => void,
  focusTarget: () => HTMLElement | null = sheetFocusTarget(),
): DetailsMount {
  clearDetails(host);
  function close(restoreFocus: boolean): void {
    if (selections.get(host) !== close) return;
    const hadFocus = panel.contains(document.activeElement);
    selections.delete(host);
    panel.remove();
    onClose?.();
    if (restoreFocus && hadFocus) focusTarget()?.focus({ preventScroll: true });
  }
  selections.set(host, close);
  panel.addEventListener("keydown", (event) => {
    if (selections.get(host) !== close) return; // detached or replaced
    scrollPanelBody(panel, event);
    if (event.key !== "Escape" || event.defaultPrevented || isImeComposing(event)) return;
    // A control that uses Escape itself (a select, a search field, an open
    // autocomplete) gets it instead of the panel, as in a modal sheet.
    if (escapeBelongsToControl(event.target, panel)) return;
    event.preventDefault();
    close(true);
  });
  host.replaceChildren(panel);
  if (host.parentElement) host.parentElement.scrollTop = 0;
  panel.focus({ preventScroll: true });
  return {
    close: () => close(true),
    detach: () => {
      if (selections.get(host) !== close) return;
      selections.delete(host);
      panel.remove();
    },
  };
}
