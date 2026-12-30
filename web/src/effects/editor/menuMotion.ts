/** Pair with the fxmenu-motion class so an exiting menu stops receiving input
 * immediately and can reverse its transition if opened again. */
export function setMenuOpen(menu: HTMLElement, open: boolean): void {
  menu.inert = !open;
  menu.classList.toggle("fxmenu-motion--open", open);
}

/** Remove transient menus after the CSS fade, or immediately with reduced motion. */
export function removeMenuAfterFade(menu: HTMLElement): void {
  setMenuOpen(menu, false);
  const fade = menu.getAnimations?.().find((animation) =>
    "transitionProperty" in animation && animation.transitionProperty === "opacity"
  );
  const remove = (): void => menu.remove();
  if (fade) void fade.finished.then(remove, remove);
  else remove();
}
