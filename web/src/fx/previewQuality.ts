/**
 * Choose how sharp and how often each live effect preview is drawn, from what it
 * was measured to cost. Everything starts at native resolution and 60 FPS; when
 * the previews don't fit the time available, the expensive ones give up
 * resolution first, then frame rate, and get both back when there is room.
 * Pure, so the policy is unit-tested without a browser.
 */

export interface PreviewLevel {
  /** Fraction of the native resolution, per axis. */
  scale: number;
  /** Draw every n-th 60 Hz frame. */
  every: number;
}

export const PREVIEW_LEVELS: readonly PreviewLevel[] = [
  { scale: 1, every: 1 },
  { scale: 0.75, every: 1 },
  { scale: 0.5, every: 1 },
  { scale: 0.5, every: 2 },
  { scale: 0.35, every: 2 },
  { scale: 0.35, every: 4 },
];

/** Ignored after each change: caches, buffers and the wasm JIT are still cold. */
const WARMUP_SAMPLES = 8;
const WARMUP_MS = 30;
/** Averaged, because some browsers round the clock to a whole millisecond. */
const WINDOW_SAMPLES = 24;
/** ...or this much measured time: slow frames must not delay the relief. */
const WINDOW_MS = 60;
/** A cost measured at another resolution is trusted this long. */
const STALE_MS = 10_000;
/** Raising quality must leave this much slack, so a tile doesn't flip-flop. */
const RAISE_MARGIN = 0.75;

/** One preview's current level and its measured cost per drawn frame. */
export class PreviewCost {
  level = 0;
  private warm = false;
  private count = 0;
  private sum = 0;
  private readonly known = new Map<number, { ms: number; at: number }>();

  get settings(): PreviewLevel {
    return PREVIEW_LEVELS[this.level]!;
  }

  /** The current resolution has been measured. */
  get ready(): boolean {
    return this.known.has(this.settings.scale);
  }

  record(ms: number, now: number): void {
    this.count++;
    this.sum += ms;
    if (this.count < (this.warm ? WINDOW_SAMPLES : WARMUP_SAMPLES) && this.sum < (this.warm ? WINDOW_MS : WARMUP_MS)) return;
    if (this.warm) this.known.set(this.settings.scale, { ms: this.sum / this.count, at: now });
    this.warm = true;
    this.count = 0;
    this.sum = 0;
  }

  setLevel(level: number): void {
    if (this.settings.scale !== PREVIEW_LEVELS[level]!.scale) {
      this.warm = false;
      this.count = 0;
      this.sum = 0;
    }
    this.level = level;
  }

  /** Expected cost at `level`, in ms per 60 Hz frame. */
  at(level: number, now: number): number {
    const { scale, every } = PREVIEW_LEVELS[level]!;
    const current = this.known.get(this.settings.scale);
    const measured = this.known.get(scale);
    const ms = measured && (scale === this.settings.scale || now - measured.at < STALE_MS)
      ? measured.ms
      : (current?.ms ?? 0) * (scale / this.settings.scale) ** 2;
    return ms / every;
  }
}

/**
 * The level for each preview so that together they fit `budgetMs` per 60 Hz
 * frame. Cheap previews are served first and pass on what they don't use, so one
 * heavy effect loses quality without dragging the others down.
 */
export function planPreviewLevels(costs: readonly PreviewCost[], budgetMs: number, now: number): number[] {
  const levels = costs.map((cost) => cost.level);
  let budget = budgetMs;
  let left = costs.length;
  const order = costs.map((_, i) => i).sort((a, b) => costs[a]!.at(0, now) - costs[b]!.at(0, now));
  // One that isn't measured yet keeps its level; hold an even share for it.
  for (const i of order) {
    if (costs[i]!.ready) continue;
    budget -= budget / left--;
  }
  for (const i of order) {
    const cost = costs[i]!;
    if (!cost.ready) continue;
    const share = budget / left--;
    let level = PREVIEW_LEVELS.findIndex((_, l) => cost.at(l, now) <= (l < cost.level ? share * RAISE_MARGIN : share));
    if (level < 0) level = PREVIEW_LEVELS.length - 1;
    levels[i] = level;
    budget = Math.max(0, budget - cost.at(level, now));
  }
  return levels;
}
