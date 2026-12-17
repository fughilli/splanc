/**
 * `?demo=device,showdecks`: show mode with both decks loaded on a simulated
 * player (deck A Rainbow sweep, deck B Breathing pulse), for the deck-preview
 * screenshots and the staged-Take browser check. The demo client answers the
 * calls show mode makes (submit, uniforms read-back, crossfade, live values)
 * and keeps the device's state as a real player would: values sent for a deck
 * replace that deck's values, crossfades move the mix.
 *
 * Every message is appended to `window.__showLog` so a browser check can assert
 * the order the app sends them in (staged values before the crossfade).
 */

import type { UniformValueFlat } from "../net/proto";
import { appState } from "../ui/app/state";

type Logged = { type: string; deck?: number; effectId?: string; values?: UniformValueFlat[]; position?: number };

export function setupShowDecksDemo(): void {
  const c = appState.client as unknown as Record<string, unknown> | null;
  if (!c) return;
  const decks: Array<{ effectId: string; values: Map<number, number[]> }> = [
    { effectId: "builtin-rainbow-sweep", values: new Map() },
    { effectId: "builtin-breathing-pulse", values: new Map() },
  ];
  const log: Logged[] = [];
  (globalThis as unknown as { __showLog: Logged[] }).__showLog = log;
  const apply = (deck: number, values: UniformValueFlat[], effectId?: string): void => {
    const d = decks[deck === 1 ? 1 : 0]!;
    if (effectId && effectId !== d.effectId) return; // fx_values_for: never onto another effect
    for (const v of values) d.values.set(v.slot, v.value.slice());
  };
  // Keep what other scenarios set up (devmap-*: a stored map for the previews).
  const base: { features?: string[] } = (c["welcome"] as { features?: string[] } | null) ?? { deviceName: "Living Room" } as { features?: string[] };
  const welcome = { ...base, features: [...new Set([...(base.features ?? []), "effects", "decks", "crossfade", "fx_values_for"])] };
  Object.defineProperty(c, "welcome", { configurable: true, get: () => welcome });
  c["submitEffect"] = async (effectId: string, _fxb: Uint8Array, _activate: boolean, deck = 0) => {
    log.push({ type: "submit_effect", deck, effectId });
    decks[deck === 1 ? 1 : 0] = { effectId, values: new Map() };
    return { type: "result_ready" };
  };
  c["getEffectUniforms"] = async (_id: string | undefined, deck = 0) => {
    const d = decks[deck === 1 ? 1 : 0]!;
    return { type: "effect_uniforms", effectId: d.effectId, current: [...d.values].map(([slot, value]) => ({ slot, value })) };
  };
  c["setUniforms"] = (values: UniformValueFlat[], _commit?: boolean, deck = 0, effectId?: string) => {
    log.push({ type: "set_uniforms", deck, values, ...(effectId ? { effectId } : {}) });
    apply(deck, values, effectId);
    return true;
  };
  c["sendCrossfade"] = (position: number) => {
    log.push({ type: "set_crossfade", position });
    return true;
  };
  const live = c["live"] as Record<string, unknown> | undefined;
  if (live) {
    live["setUniform"] = (slot: number, value: number[], deck = 0) => {
      log.push({ type: "live_uniform", deck, values: [{ slot, value }] });
      apply(deck, [{ slot, value }]);
    };
  }
}
