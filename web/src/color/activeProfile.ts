/**
 * The colour-correction profile last dialled in for a device (persisted by the
 * Color correction screen; hydrated from the device there). Shared so the
 * colour picker can show what that device's LEDs show (D-541).
 */

import { DEFAULT_PROFILE, cloneProfile, type GammaProfile } from "./correction";
import { deviceStore } from "../store/deviceStore";
import { ledDisplay, type ChannelDisplay } from "./hsv";

/** localStorage key of a device's last-used profile. */
export function profileStoreKey(deviceId: string): string {
  return `cc:profile:${deviceId}`;
}

/** The stored profile for `deviceId`, else the firmware default. */
export function loadProfile(deviceId: string | null): GammaProfile {
  if (deviceId) {
    try {
      const raw = localStorage.getItem(profileStoreKey(deviceId));
      if (raw) {
        const p = JSON.parse(raw) as GammaProfile;
        if (Array.isArray(p.gamma) && Array.isArray(p.luminance)) return cloneProfile(p);
      }
    } catch {
      /* fall through to default */
    }
  }
  return cloneProfile(DEFAULT_PROFILE);
}

export function saveProfile(deviceId: string | null, p: GammaProfile): void {
  if (!deviceId) return;
  try {
    localStorage.setItem(profileStoreKey(deviceId), JSON.stringify(p));
  } catch {
    /* storage full / disabled — non-fatal */
  }
}

/** The curves to show for a lamp that reports `reported`, and what to tell the user when they
 * may not be its own: after a restart a lamp reports the default curves, whatever it uses for its
 * light (#2706). Then the ones last set here (`local`) are the better guess. */
export function curvesToShow(reported: GammaProfile, local: GammaProfile): { profile: GammaProfile; unsure: string | null } {
  if (!sameCurves(reported, DEFAULT_PROFILE)) return { profile: reported, unsure: null };
  if (sameCurves(local, DEFAULT_PROFILE)) {
    return {
      profile: reported,
      unsure: "These may not be the lamp's own curves. After a restart it reports the standard ones, even if it uses others. Saving here replaces what it has.",
    };
  }
  return {
    profile: local,
    unsure: "These are the curves last set in this app. The lamp may use others: after a restart it can't say which. Saving here replaces what it has.",
  };
}

function sameCurves(a: GammaProfile, b: GammaProfile): boolean {
  const near = (x: number[], y: number[]): boolean => x.every((v, i) => Math.abs(v - y[i]!) < 0.005);
  return near(a.gamma, b.gamma) && near(a.luminance, b.luminance);
}

/** The LED view for the active device's profile (the default with none). */
export function activeLedDisplay(): ChannelDisplay {
  let id: string | null = null;
  try {
    id = deviceStore.activeId();
  } catch {
    id = null;
  }
  return ledDisplay(loadProfile(id));
}
