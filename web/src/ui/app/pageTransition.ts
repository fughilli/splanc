/**
 * Page changes blend from the old page, exactly as it looked, to the finished new
 * one (View Transitions API). The page's frame (rails, search bar, details column)
 * changes with its content, so nothing resizes or goes blank on the way.
 *
 * Without the API, or with reduced motion, `update` runs at once and the entering
 * screen has its own CSS fade.
 */

/** How long the old page stays up for a new one that is still reading its data. */
const READY_WITHIN_MS = 200;
/** Entrance animations the blend replaces (app.css, desktop.css). */
const ENTRANCES = new Set(["screen-in", "desktop-map-in", "desktop-detail-in", "desktop-detail-fade"]);

/** Swap pages with `update`, which may return a promise of the new page's content. */
export async function changePage(update: () => unknown): Promise<void> {
  const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (reduced || typeof document.startViewTransition !== "function") {
    void update();
    return;
  }
  const transition = document.startViewTransition(async () => {
    const ready = update();
    if (ready instanceof Promise) {
      await Promise.race([ready.catch(() => {}), new Promise((resolve) => setTimeout(resolve, READY_WITHIN_MS))]);
    }
    settle();
  });
  // Rejects when a newer page change, or hiding the app, cuts the blend short.
  transition.ready.catch(() => {});
  transition.finished.catch(() => {});
  await transition.updateCallbackDone;
}

/** The new page is blended in as it will stay: end what its layout started animating. */
function settle(): void {
  for (const animation of document.getAnimations()) {
    if (animation instanceof CSSTransition ||
      (animation instanceof CSSAnimation && ENTRANCES.has(animation.animationName))) animation.finish();
  }
}
