import { confirmDialog } from "../kit";

/**
 * Open a screen whose code is loaded on demand, and say so when that fails.
 *
 * A bare `void import(...)` that can't be fetched (no internet and not stored on this
 * phone, or a new version of the app replaced the file) left the tap without any
 * answer. A browser also remembers a failed import for as long as the page lives, so
 * trying the import again can't work: the way on is a reload, which keeps to the
 * stored copy of the app without internet.
 */
export async function openScreen<T>(
  load: () => Promise<T>,
  open: (screen: T) => unknown,
  reload: () => void = () => location.reload(),
): Promise<void> {
  let screen: T;
  try {
    screen = await load();
  } catch (err) {
    console.warn("screen not loaded", err);
    const again = await confirmDialog({
      title: "This screen couldn't be loaded",
      message:
        "This part of the app isn't stored on this device yet. Connect to the internet, reload " +
        "the app and open it again. After that it also works without internet.",
      confirmLabel: "Reload the app",
      cancelLabel: "Not now",
    });
    if (again) reload();
    return;
  }
  open(screen);
}
