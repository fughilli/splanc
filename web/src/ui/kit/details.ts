import { isImeComposing } from "./keyboard";

export const WIDE_NAV_QUERY = "(min-width: 600px)";

const selections = new WeakMap<HTMLElement, (restoreFocus: boolean) => void>();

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

export function mountDetails(host: HTMLElement, panel: HTMLElement, onClose?: () => void): () => void {
  const focusTarget = sheetFocusTarget();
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
    if (event.key !== "Escape" || event.defaultPrevented || isImeComposing(event)) return;
    event.preventDefault();
    close(true);
  });
  host.replaceChildren(panel);
  if (host.parentElement) host.parentElement.scrollTop = 0;
  panel.focus({ preventScroll: true });
  return () => close(true);
}
