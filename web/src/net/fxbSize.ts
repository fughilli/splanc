/**
 * The effect size check: the biggest `.fxb` a device holds is its FX_MAX_BYTES
 * (firmware led_caps.bzl: 4 KiB on an ESP32-C6, 16 KiB on an ESP32-P4, 1 MiB on
 * the desktop host player). Firmware that says it sends the welcome feature
 * "fx_max=<bytes>"; older firmware is judged by "fx_wide" (the P4 and the host
 * player: no limit assumed here, the device answers) or its absence (a C6:
 * 4 KiB). Checking here turns an upload the device would refuse (or, before
 * the device answered it, drop mid-way and leave the app waiting) into an
 * answer before anything is sent.
 */

/** A C6's effect buffer (firmware FX_MAX_BYTES), for firmware that doesn't say. */
export const C6_FX_MAX_BYTES = 4096;

/** The biggest `.fxb` a device with these welcome features holds, or null when
 * it can't be told (an "fx_wide" device on firmware that doesn't say). */
export function maxEffectBytesFor(features: Iterable<string>): number | null {
  let wide = false;
  for (const f of features) {
    if (f.startsWith("fx_max=")) {
      const n = Number(f.slice("fx_max=".length));
      if (Number.isInteger(n) && n > 0) return n;
    }
    if (f === "fx_wide") wide = true;
  }
  return wide ? null : C6_FX_MAX_BYTES;
}

/** Why a device with these features can't hold this effect, or null when it can
 * (or can't say). */
export function fxbSizeProblem(fxb: Uint8Array, features: Iterable<string>): string | null {
  const max = maxEffectBytesFor(features);
  if (max === null || fxb.length <= max) return null;
  return (
    `this effect is ${fxb.length} bytes, more than the ${max} bytes this device holds: ` +
    `make it smaller (fewer uniforms, state or code)`
  );
}
