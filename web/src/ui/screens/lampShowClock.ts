/**
 * What the connected lamp's effects are doing right now, so Show Mode's previews can do the
 * same: its show clock, and each deck's `shared state`. Read with the effect debugger's
 * status and snapshot requests, which look at a running engine without pausing it.
 */

import { FX_DEBUG_ACTION, FX_SECTION, b64ToBytes } from "../../net/proto";
import type { FxDebugLink } from "../../fx/fxDebug";
import { wallNow, type ShowSync } from "../../fx/liveTiles";

/** The firmware feature behind it. */
export const LAMP_CLOCK_FEATURE = "fx_debug";
/** `shared state` sits in the first 255 slots; this is the most one window carries. */
const STATE_WINDOW = 1536;
const SAMPLES = 8;

interface Sample {
  origin: number;
  rtt: number;
}

/** The show time 0 the samples agree on: the quickest answer's. Older samples that the
 * newest contradicts are from another clock (a reboot, a new time base) and are dropped. */
export function pickOrigin(samples: Sample[]): number | null {
  const last = samples.at(-1);
  if (!last) return null;
  const agree = samples.filter((s) => Math.abs(s.origin - last.origin) <= (s.rtt + last.rtt) / 2 + 40);
  samples.splice(0, samples.length, ...agree.slice(-SAMPLES));
  return samples.reduce((best, s) => (s.rtt < best.rtt ? s : best)).origin;
}

export class LampShowClock {
  private samples: Sample[] = [];
  private quietUntil = 0;

  constructor(private readonly link: FxDebugLink, private readonly now: () => number = () => wallNow()) {}

  /** `decks`: the effect each deck should be running (null: none, or paused). */
  async read(decks: readonly (string | null)[]): Promise<ShowSync[]> {
    // Asking renews a debugger's hold on the lamp, so leave a paused one alone until its
    // hold is over: whoever paused it may be gone.
    if (this.now() < this.quietUntil) return [];
    const sent = this.now();
    const { state } = await this.link.fxDebugControl({ action: FX_DEBUG_ACTION.status });
    const got = this.now();
    if (!state) return [];
    if (state.paused) {
      this.quietUntil = got + (state.holdRemainingMs ?? 0) + 5000;
      return [];
    }
    const time = state.time ?? 0;
    const dt = state.dt ?? 0;
    // The answer tells the last frame's time, on average half a frame old.
    this.samples.push({ origin: (sent + got) / 2 - (time + dt / 2) * 1000, rtt: got - sent });
    const origin = pickOrigin(this.samples)!;
    const out: ShowSync[] = [{ origin }];
    for (const [deck, effectId] of decks.entries()) {
      const info = state.decks?.find((d) => (d.deck ?? 0) === deck);
      if (effectId === null || !info?.renders || info.effectId !== effectId) continue;
      const { chunk } = await this.link.getFxSnapshot({ section: FX_SECTION.state, deck, offset: 0, maxLen: STATE_WINDOW });
      if (!chunk || chunk.paused) continue;
      const bytes = b64ToBytes(chunk.data);
      const words = new Uint32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.length & ~3)));
      const frames = (chunk.frame ?? 0) - (state.frame ?? 0);
      out.push({ origin, lamp: { deck, time: time + Math.max(0, frames) * dt, words } });
    }
    return out;
  }
}
