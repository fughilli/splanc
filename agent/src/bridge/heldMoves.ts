/**
 * The last move of each control, kept while a lamp's connection is down (#2567;
 * docs/design/live-vj-relay.md, "When things drop"). One of these per lamp.
 *
 * Only values that say where a control is (uniforms, brightness, the crossfade) are kept,
 * the newest per control. The live mux sends each once when the lamp is back, unless it is
 * older than {@link HOLD_MS} by then or something newer decided the control: another move,
 * another effect, someone else's Show Mode lock, or any other write through this bridge
 * ({@link HeldMoves.wrote}).
 */

/** A move is kept this long (ms), counted from the user's move. */
export const HOLD_MS = 5000;
/** Controls kept per lamp: the oldest makes room. */
export const MAX_HELD = 64;
/** A value is kept only up to this many characters of JSON (a mat4 is ~350). */
export const MAX_HELD_CHARS = 1024;

/** A control: one uniform of a deck, the brightness, or the crossfade. */
export type Control = { kind: "u"; deck: number; name: string } | { kind: "bri" } | { kind: "xf" };

export const controlKey = (c: Control): string => (c.kind === "u" ? `u|${c.deck}|${c.name}` : c.kind);

/** One move: its value, when the user made it, who, and whether to persist it. */
export interface Move<By> {
  control: Control;
  value: unknown;
  at: number;
  by: By;
  commit: boolean;
  /** It went out after a reconnect already: never again. */
  resent?: boolean;
}

export interface Held<By, Seen> extends Move<By> {
  /** The lamp as the bridge knew it when the move was kept. */
  seen: Seen;
  /** Uniform slots of its deck someone else has written since. */
  written: Set<number>;
}

type Wire = { type: string } & Record<string, unknown>;

export class HeldMoves<By, Seen> {
  private readonly held = new Map<string, Held<By, Seen>>();

  get size(): number {
    return this.held.size;
  }

  /** Keep a move. Returns the moves that can't be kept: this one, or the oldest. */
  keep(m: Move<By>, seen: Seen): Move<By>[] {
    if (m.resent || JSON.stringify(m.value).length > MAX_HELD_CHARS) return [m];
    const k = controlKey(m.control);
    this.held.delete(k);
    const out: Move<By>[] = [];
    if (this.held.size >= MAX_HELD) {
      const [oldest, v] = this.held.entries().next().value!;
      this.held.delete(oldest);
      out.push(v);
    }
    this.held.set(k, { ...m, seen, written: new Set() });
    return out;
  }

  list(): Held<By, Seen>[] {
    return [...this.held.values()];
  }

  has(h: Held<By, Seen>): boolean {
    return this.held.get(controlKey(h.control)) === h;
  }

  /** Forget a control's move; returns it. */
  drop(c: Control): Held<By, Seen> | undefined {
    const k = controlKey(c);
    const h = this.held.get(k);
    this.held.delete(k);
    return h;
  }

  /** Forget and return every move `f` picks. */
  take(f: (h: Held<By, Seen>) => boolean): Held<By, Seen>[] {
    const out = this.list().filter(f);
    for (const h of out) this.held.delete(controlKey(h.control));
    return out;
  }

  /** When the next one expires; null when none is kept. */
  nextExpiry(): number | null {
    let t: number | null = null;
    for (const h of this.held.values()) t = Math.min(t ?? Infinity, h.at + HOLD_MS);
    return t;
  }

  /** Something else went to the lamp: it is newer than what is kept for the same control.
   * Returns the moves it replaced. */
  wrote(m: Wire): Held<By, Seen>[] {
    const deck = m["deck"] === 1 ? 1 : 0;
    switch (m.type) {
      case "set_brightness":
        return this.take((h) => h.control.kind === "bri");
      case "set_crossfade":
        return this.take((h) => h.control.kind === "xf");
      case "blend_keypoints":
        return this.take((h) => h.control.kind === "u" && h.control.deck === deck);
      case "set_uniforms": {
        // By slot: which names those are is known once the effect's controls were read again.
        const slots = ((m["values"] as { slot?: number }[] | undefined) ?? []).map((v) => v.slot ?? 0);
        for (const h of this.held.values()) {
          if (h.control.kind === "u" && h.control.deck === deck) for (const s of slots) h.written.add(s);
        }
        return [];
      }
      default:
        return [];
    }
  }
}
