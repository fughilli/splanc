/**
 * The controls of a running effect from its source in this app's library, for a lamp that can't
 * send them (net/uniformsGate.ts). Only when the source compiles to the size the lamp reports:
 * controls are addressed by number, and an effect edited since could number them differently.
 */
import type { FxUniform } from "../fx/preview";

export async function controlsFromSource(
  effectId: string,
  fxbBytes: number,
  features: Iterable<string>,
): Promise<FxUniform[] | null> {
  if (!effectId || fxbBytes <= 0) return null;
  try {
    const { effectStore } = await import("../store/effectStore");
    const e = await effectStore.get(effectId);
    if (!e) return null;
    const { compileScript, fxLimitsFor } = await import("../fx/preview");
    const limits = fxLimitsFor(features);
    const r = await compileScript(e.source, limits ? { limits } : {});
    return r.ok && r.bytecode.length === fxbBytes && r.uniforms.length > 0 ? r.uniforms : null;
  } catch {
    return null; // no compiler (offline) or no library: the page says it in words
  }
}
