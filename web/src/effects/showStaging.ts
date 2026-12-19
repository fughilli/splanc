/**
 * Show mode: staging the incoming deck's uniforms (D-xxx). Pure, unit-tested
 * (tests/showStaging.test.ts); showMode.ts and showDecks.ts drive it.
 *
 * The device runs two decks and blends them by the crossfade (0 = all A, 1 =
 * all B). The deck with no weight is the INCOMING one: nothing of it reaches
 * the lamps. Uniform edits made to it are kept here, in the app, and drive only
 * its preview. They go to the device the moment the deck is about to gain
 * weight: right before the crossfade message that starts showing it (a Take, a
 * fader move, a MIDI fader). The two go out on the same socket, values first,
 * so the device has applied them before the first frame that shows the deck.
 *
 * Why staged in the app and not written to the parked deck in advance: a
 * deck-B write is invisible only while the fader rests fully on A. Staging
 * keeps the lamps untouched wherever the fader is, survives a cue (the values
 * are dropped with the effect they were for), and needs no firmware change.
 * The values carry the effect id (set_uniforms.effect_id, firmware feature
 * "fx_values_for"), so if the deck was re-cued meanwhile they never land on
 * another effect.
 */

import type { UniformValueFlat } from "../net/proto";

export type Deck = 0 | 1;

/** How much of `deck` the lamps show at crossfade `x`. */
export function deckWeight(deck: Deck, x: number): number {
  const c = Math.min(1, Math.max(0, x));
  return deck === 0 ? 1 - c : c;
}

/** The deck on the lamps: the one with the larger weight (A on a tie). */
export function liveDeck(x: number): Deck {
  return deckWeight(1, x) > 0.5 ? 1 : 0;
}

export function otherDeck(d: Deck): Deck {
  return d === 0 ? 1 : 0;
}

/** Staged values for one deck, for one effect. */
export interface Staged {
  effectId: string;
  /** By slot; the latest edit of a slot wins. */
  values: Map<number, number[]>;
}

export class StagedUniforms {
  private readonly decks: [Staged | null, Staged | null] = [null, null];

  get(deck: Deck): Staged | null {
    return this.decks[deck];
  }

  /** Stage one slot for `effectId` on `deck` (a different effect starts over). */
  set(deck: Deck, effectId: string, slot: number, value: number[]): void {
    let s = this.decks[deck];
    if (!s || s.effectId !== effectId) {
      s = { effectId, values: new Map() };
      this.decks[deck] = s;
    }
    s.values.set(slot, value.slice());
  }

  /** The deck was cued with another effect, or emptied: its staging is void. */
  cued(deck: Deck, effectId: string | null): void {
    if (this.decks[deck]?.effectId !== effectId) this.decks[deck] = null;
  }

  clear(deck: Deck): void {
    this.decks[deck] = null;
  }

  pending(deck: Deck): boolean {
    return (this.decks[deck]?.values.size ?? 0) > 0;
  }

  /** Overlay the staged values onto `base` (the deck's values on the device). */
  merged(deck: Deck, effectId: string | null, base: readonly UniformValueFlat[]): UniformValueFlat[] {
    const s = this.decks[deck];
    if (!s || s.effectId !== effectId || s.values.size === 0) return base.map((v) => ({ slot: v.slot, value: v.value.slice() }));
    const out = new Map(base.map((v) => [v.slot, v.value.slice()]));
    for (const [slot, value] of s.values) out.set(slot, value.slice());
    return [...out].sort((a, b) => a[0] - b[0]).map(([slot, value]) => ({ slot, value }));
  }

  /**
   * The staged values to send before a crossfade from `from` to `to`, and
   * forget them: those of every deck that has no weight at `from` and some at
   * `to`. Empty when nothing becomes visible or nothing is staged.
   */
  flushFor(from: number, to: number): Array<{ deck: Deck; effectId: string; values: UniformValueFlat[] }> {
    const out: Array<{ deck: Deck; effectId: string; values: UniformValueFlat[] }> = [];
    for (const deck of [0, 1] as const) {
      const s = this.decks[deck];
      if (!s || s.values.size === 0) continue;
      if (deckWeight(deck, from) > 0 || deckWeight(deck, to) <= 0) continue;
      out.push({
        deck,
        effectId: s.effectId,
        values: [...s.values].sort((a, b) => a[0] - b[0]).map(([slot, value]) => ({ slot, value: value.slice() })),
      });
      this.decks[deck] = null;
    }
    return out;
  }
}

/** Whether an edit to `deck` at crossfade `x` must stage (the lamps don't show
 * the deck) or go to the device now (they do). */
export function stagesAt(deck: Deck, x: number): boolean {
  return deckWeight(deck, x) <= 0;
}

/** What {@link crossfadeWithStaged} needs of the client (LedMapperClient). */
export interface CrossfadeSink {
  setUniforms(values: UniformValueFlat[], commit?: boolean, deck?: number, effectId?: string): boolean;
  sendCrossfade(position: number, mode?: number): boolean;
}

/**
 * Move the crossfade from `from` to `to`, sending first the staged values of
 * any deck this starts to show. Every crossfade move in show mode goes through
 * here (the fader, a Take's fade, a MIDI fader), so staged values always reach
 * the device ahead of the first crossfade that makes their deck visible. The
 * values go uncommitted (deck B is never persisted; a show tweak shouldn't wear
 * flash), tagged with their effect id when the player has "fx_values_for".
 * Returns the decks whose values were sent.
 */
export function crossfadeWithStaged(
  sink: CrossfadeSink,
  staged: StagedUniforms,
  from: number,
  to: number,
  mode: number,
  valuesFor: boolean,
): Deck[] {
  const sent: Deck[] = [];
  for (const f of staged.flushFor(from, to)) {
    sink.setUniforms(f.values, false, f.deck, valuesFor ? f.effectId : undefined);
    sent.push(f.deck);
  }
  sink.sendCrossfade(to, mode);
  return sent;
}
