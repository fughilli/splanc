/**
 * Get a lamp back after another client took its session.
 *
 * A netstack lamp serves one Wi-Fi session and hands an idle one (15 s without a message,
 * firmware session_takeover.h) to any newcomer, even one that only checks whether the lamp
 * is there: a bridge does that every few minutes, and lets go within 1.5 s
 * (agent/src/registry.ts REACH_MS; 1.0 s measured on a C6). So try after 2 s, and twice more
 * in case the air was bad. A client that uses the lamp isn't disturbed: a busy lamp refuses.
 *
 * All tries lie well inside the 15 s after the loss. A later one could take the lamp from
 * somebody who has just paused, so from then on connecting again is the user's choice.
 */

/** When to try, after the loss. */
export const COME_BACK_MS = [2_000, 5_000, 9_000] as const;
/** No try starts later than this after the loss (a slow failure, a throttled timer). */
const COME_BACK_UNTIL_MS = 11_000;
/** Taken again this soon: somebody wants it. */
export const COME_BACK_GAP_MS = 60_000;

export class ComeBack {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lostAt = -Infinity;
  private tries = 0;
  /** The timer came too late (a throttled page): no more tries. */
  onGivenUp: () => void = () => undefined;

  /** `go` makes one attempt, doesn't retry it, and reports a failure with {@link failed}. */
  constructor(private readonly go: () => void) {}

  /** The session was taken. True: an attempt follows. */
  taken(): boolean {
    this.cancel();
    const now = Date.now();
    const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    if (hidden || now - this.lostAt < COME_BACK_GAP_MS) return false;
    this.lostAt = now;
    this.tries = 0;
    return this.next();
  }

  /** The attempt failed. True: another follows. */
  failed(): boolean {
    this.cancel();
    return this.next();
  }

  /** The user chose something else. */
  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private next(): boolean {
    const at = COME_BACK_MS[this.tries++];
    const since = Date.now() - this.lostAt;
    if (at === undefined || since > COME_BACK_UNTIL_MS) return false;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        if (Date.now() - this.lostAt <= COME_BACK_UNTIL_MS) this.go();
        else this.onGivenUp();
      },
      Math.max(0, at - since),
    );
    return true;
  }
}
