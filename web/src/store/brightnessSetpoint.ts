/**
 * Per-device global-brightness setpoint (0..1), persisted in localStorage.
 *
 * A device with the feature "brightness_kept" keeps its level itself, so what it
 * reports is right and the app never pushes this one at it ({@link deviceBrightness}).
 * Older firmware returns to full brightness on a reboot: there this store is the
 * source of truth. Two readers share it:
 *   - the device settings screen edits it (and pushes set_brightness live), and
 *   - the calibration/performance-measurement driver reads it to restore the
 *     user's level after blanking the strip (set_brightness 0) for a run.
 * Mirrors colorCorrection.ts's `cc:profile:<id>` per-device persistence.
 */

export const DEFAULT_BRIGHTNESS = 1;

function storeKey(deviceId: string): string {
  return `brightness:${deviceId}`;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** The level a device that keeps its own reports (its last welcome), else null: it is
 * this phone's to assert ({@link loadBrightness}). */
export function deviceBrightness(welcome: { features?: readonly string[]; brightness?: number } | null): number | null {
  if (!welcome?.features?.includes("brightness_kept")) return null;
  return typeof welcome.brightness === "number" ? clamp01(welcome.brightness) : null;
}

/** The saved setpoint for a device (0..1), or the default (1.0) when unset. */
export function loadBrightness(deviceId: string | null): number {
  if (deviceId) {
    try {
      const raw = localStorage.getItem(storeKey(deviceId));
      if (raw !== null) {
        const v = Number(raw);
        if (Number.isFinite(v)) return clamp01(v);
      }
    } catch {
      /* fall through to default */
    }
  }
  return DEFAULT_BRIGHTNESS;
}

export function saveBrightness(deviceId: string | null, v: number): void {
  if (!deviceId) return;
  try {
    localStorage.setItem(storeKey(deviceId), String(clamp01(v)));
  } catch {
    /* storage full / disabled — non-fatal */
  }
}
