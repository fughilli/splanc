/**
 * An empty deck in Show Mode is black, so the other one fades in and out of the dark. A
 * lamp shows a lone deck at full wherever the crossfader is (loops, scenes and plain
 * playback need that), so Show Mode puts a black effect on the empty deck: before it cues
 * the other one, and when the fader moves. On screen that deck still reads as empty.
 */

import { fnv1a32 } from "../../net/ledGroupsWire";
import { versionNumber } from "../../net/otaUpdate";

/** The black effect's id on the lamp; its firmware knows it (player_app lm_fx_a_is_black). */
export const BLACK_ID = "__show_black";
export const BLACK_SOURCE = "vec3 shade(Led led) {\n  return vec3(0.0);\n}\n";

/** A lamp starts with what deck A last had, and firmware before this saves the black too:
 * such a lamp would stay dark after a power cut. */
const FW_SKIPS_BLACK = 1_020_000;

/** Whether a lamp with this firmware, and the mesh members it passes the black on to, keep
 * it out of what they start with. A build without a version ("0.0.0-dev") is a recent one.
 * A member only tells the FNV-1a of its version, so it has to run the lamp's own. */
export function startsWithoutBlack(fw: string | null | undefined, members: readonly (number | undefined)[] = []): boolean {
  const n = fw ? versionNumber(fw) : null;
  if (n === null || (n !== 0 && n < FW_SKIPS_BLACK)) return false;
  return members.every((m) => m !== undefined && m >>> 0 === versionHash(fw!));
}

export const versionHash = (fw: string): number => fnv1a32(new TextEncoder().encode(fw));

export interface EmptyDeckLink {
  /** Load the black effect on `deck`; rejects if the lamp didn't take it. */
  load: (deck: 0 | 1) => Promise<unknown>;
  /** What `deck` is on changed. */
  onChange: () => void;
}

export class EmptyDecks {
  private readonly black: [boolean, boolean] = [false, false];
  private readonly loading: [Promise<void> | null, Promise<void> | null] = [null, null];
  /** Cues on their way to each deck: black must not land after one. */
  private readonly cues: [number, number] = [0, 0];
  private readonly changedAt: [number, number] = [-Infinity, -Infinity];
  /** The blacks one at a time. */
  private uploads: Promise<unknown> = Promise.resolve();
  private connection = 0;

  constructor(private readonly link: EmptyDeckLink) {}

  /** The lamp has the black effect on `deck`. */
  isBlack(deck: 0 | 1): boolean {
    return this.black[deck];
  }

  /** Another lamp, or none. */
  reset(): void {
    this.connection++;
    this.black.fill(false);
    this.loading.fill(null);
    this.cues.fill(0);
    this.changedAt.fill(-Infinity);
    this.uploads = Promise.resolve();
  }

  /** The lamp said what plays on `deck`, asked at `asked`. */
  read(deck: 0 | 1, id: string | null, asked: number): void {
    if (this.loading[deck] || this.cues[deck] > 0 || asked < this.changedAt[deck]) return;
    const changed = this.changedAt[deck];
    this.set(deck, id === BLACK_ID);
    this.changedAt[deck] = changed;
  }

  /** Black out `deck`, which nothing plays on. Never fails: the cue goes ahead anyway. */
  fill(deck: 0 | 1): Promise<void> {
    if (this.black[deck] || this.cues[deck] > 0) return Promise.resolve();
    const mine = this.connection;
    return this.loading[deck] ??= this.upload(() => this.link.load(deck)).then(() => true, () => false).then((ok) => {
      if (mine !== this.connection) return;
      this.loading[deck] = null;
      if (this.cues[deck] === 0) this.set(deck, ok);
    });
  }

  /** Run a cue onto `deck`, which replaces the black there. */
  async cue(deck: 0 | 1, run: () => Promise<unknown>): Promise<void> {
    const mine = this.connection;
    this.cues[deck]++;
    try {
      await this.loading[deck];
      await run(); // (the client takes its turn: net/effectLane.ts)
      if (mine === this.connection) this.set(deck, false);
    } finally {
      if (mine === this.connection) this.cues[deck]--;
    }
  }

  private upload(run: () => Promise<unknown>): Promise<unknown> {
    const next = this.uploads.then(run);
    this.uploads = next.catch(() => undefined);
    return next;
  }

  private set(deck: 0 | 1, black: boolean): void {
    this.changedAt[deck] = performance.now();
    if (this.black[deck] === black) return;
    this.black[deck] = black;
    this.link.onChange();
  }
}
