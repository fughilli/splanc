import { isIosNative } from "../net/native";

let known: boolean | undefined;

/** Whether this browser can run the adaptive diffuse detector, which needs float
 * render targets (AdaptiveDiffuseGL). Without it, diffuse capture falls back to the
 * old prefilter. The iOS app runs the detector natively (AdaptiveDiffuse.swift).
 * Asks a throwaway context, once. */
export function adaptiveDiffuseSupported(): boolean {
  if (isIosNative()) return true;
  if (known === undefined) {
    const gl = document.createElement("canvas").getContext("webgl2");
    known = gl !== null && gl.getExtension("EXT_color_buffer_float") !== null;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  }
  return known;
}

/** Whether the old prefilter's two knobs, gain and threshold, do anything: only
 * without the adaptive detector. A saved gain of 0 turns that detector off as well,
 * so the knobs stay in view to undo it. */
export function legacyDiffuseKnobsApply(savedGain: number, adaptive: boolean): boolean {
  return !adaptive || savedGain <= 0;
}
