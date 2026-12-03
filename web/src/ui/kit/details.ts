export const WIDE_NAV_QUERY = "(min-width: 600px)";
export const DESKTOP_QUERY = "(min-width: 960px)";

const selections = new WeakMap<HTMLElement, (restoreFocus: boolean) => void>();

/** Clear the panel before a route change or when switching to the phone layout. */
export function clearDetails(host: HTMLElement): void {
  selections.get(host)?.(false);
}

export function mountDetails(host: HTMLElement, panel: HTMLElement, onClose?: () => void): () => void {
  const opener = document.activeElement;
  clearDetails(host);
  function close(restoreFocus: boolean): void {
    if (selections.get(host) !== close) return;
    const hadFocus = panel.contains(document.activeElement);
    selections.delete(host);
    panel.remove();
    onClose?.();
    if (restoreFocus && hadFocus && opener instanceof HTMLElement && opener.isConnected) {
      opener.focus({ preventScroll: true });
    }
  }
  selections.set(host, close);
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    close(true);
  });
  host.replaceChildren(panel);
  if (host.parentElement) host.parentElement.scrollTop = 0;
  panel.focus({ preventScroll: true });
  return () => close(true);
}
