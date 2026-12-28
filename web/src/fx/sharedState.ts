/**
 * An effect's `shared state`: the values fixtures running it together agree on. A lamp that
 * joins (or rejoins) a mesh copies them from the gateway (docs/design/
 * fx-mesh-state-and-agents.md); Show Mode's previews do the same between tiles, and from the
 * connected lamp. Plain `state` is each fixture's own.
 */

/** `.fxb` flags bit: a `shared state` footer ends the file (fx_vm FLAG_SHARED_STATE). */
const FLAG_SHARED_STATE = 0x40;

/** The shared slots of a compiled effect, as (first slot, width). */
export function sharedSlots(fxb: Uint8Array): [number, number][] {
  if (fxb.length < 18 || (fxb[5]! & FLAG_SHARED_STATE) === 0) return [];
  const n = fxb[fxb.length - 1]!;
  const start = fxb.length - 1 - 2 * n;
  if (start < 18) return [];
  const out: [number, number][] = [];
  for (let i = start; i < fxb.length - 1; i += 2) if (fxb[i + 1]! > 0) out.push([fxb[i]!, fxb[i + 1]!]);
  return out;
}

/** `into` with the shared slots of `from`. */
export function withShared(into: Uint32Array, from: Uint32Array, shared: readonly [number, number][]): Uint32Array {
  const out = into.slice();
  for (const [slot, width] of shared) {
    for (let i = slot; i < slot + width && i < out.length && i < from.length; i++) out[i] = from[i]!;
  }
  return out;
}
