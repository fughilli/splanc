/**
 * Effects with more controls than the lamp's firmware can send (issue #2368).
 *
 * get_effect_uniforms answers with the whole control list. Released firmware up to 1.19.5 writes
 * it into a 2,048-byte buffer: a longer list closes the Wi-Fi connection, and over Bluetooth no
 * answer comes. Later firmware answers error{too_large} where it can't send one. The app asks
 * every few seconds while some pages are open, so without this it would reconnect and be
 * dropped again for as long as they are.
 *
 * What was learned is kept per lamp address and deck, until another effect runs there or the
 * lamp's firmware changes. The running effect comes from list_effects, a small answer.
 */

/** A connection that ends this soon (ms) after the question counts as ended by it. The lamp
 * drops it while handling the message; the rest is the way back on weak Wi-Fi. */
export const CLOSE_AFTER_ASK_MS = 1500;

/** The one line every page shows instead of the controls. */
export const CONTROLS_UNAVAILABLE_TEXT = "The lamp's firmware can't show this effect's controls.";

/** The effect on a deck: its id, and its size, which tells an edited one apart. */
export interface RunningEffect {
  effectId: string;
  fxbBytes: number;
}

interface Entry {
  firmware: string;
  /** Null: not known (the first close, or a lamp without list_effects). */
  effect: RunningEffect | null;
  /** True: don't ask. False: one connection has ended after the question. */
  blocked: boolean;
}

const entries = new Map<string, Entry>();

const same = (a: RunningEffect | null, b: RunningEffect | null): boolean =>
  a !== null && b !== null && a.effectId === b.effectId && a.fxbBytes === b.fxbBytes;

/** What is known about one lamp's deck. */
export class UniformsGate {
  private readonly key: string;

  constructor(
    url: string,
    private readonly firmware: string,
    deck: number,
  ) {
    this.key = `${url}|${deck}`;
  }

  private get entry(): Entry | undefined {
    const e = entries.get(this.key);
    if (e === undefined || e.firmware === this.firmware) return e;
    entries.delete(this.key); // updated since
    return undefined;
  }

  /** Something was learned: look up the running effect before asking. */
  get suspicious(): boolean {
    return this.entry !== undefined;
  }

  /** Is `running` the effect the lamp can't describe? `null` (not known) keeps the answer. */
  blocks(running: RunningEffect | null): boolean {
    const e = this.entry;
    if (e === undefined) return false;
    if (running !== null && e.effect !== null && !same(e.effect, running)) {
      entries.delete(this.key);
      return false;
    }
    return e.blocked;
  }

  get effectId(): string {
    return this.entry?.effect?.effectId ?? "";
  }

  block(effect: RunningEffect | null): void {
    entries.set(this.key, { firmware: this.firmware, effect, blocked: true });
  }

  /** The connection ended right after the question. The second time in a row, stop asking. */
  closed(effect: RunningEffect | null): void {
    entries.set(this.key, { firmware: this.firmware, effect, blocked: this.entry !== undefined });
  }

  clear(): void {
    entries.delete(this.key);
  }
}

/** Another effect may run on every deck of the lamp at `url` now. */
export function forgetUniforms(url: string): void {
  for (const k of [...entries.keys()]) if (k.startsWith(`${url}|`)) entries.delete(k);
}
