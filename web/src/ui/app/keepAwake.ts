/** Keep the screen on while something long runs that a sleeping phone would stop (it drops the
 * Bluetooth link). Best effort: a browser without the API, or one that refuses, changes nothing.
 * The browser lets go of it when the page is hidden, so it is asked for again on return.
 * Returns the release. */
export function keepAwake(): () => void {
  type Lock = { release(): Promise<void> };
  const nav = navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<Lock> } };
  let held: Lock | null = null;
  let done = false;
  const acquire = (): void => {
    if (done || document.hidden || !nav.wakeLock) return;
    nav.wakeLock.request("screen").then(
      (l) => {
        if (done || held) void l.release().catch(() => undefined);
        else held = l;
      },
      () => undefined,
    );
  };
  const onVisible = (): void => {
    if (document.hidden) held = null;
    else acquire();
  };
  acquire();
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    done = true;
    document.removeEventListener("visibilitychange", onVisible);
    void held?.release().catch(() => undefined);
    held = null;
  };
}
