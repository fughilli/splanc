/**
 * The details panel moving between its full layout and its column of icons.
 *
 * The two layouts have nothing in common but their buttons, so both are measured
 * and the full one is shown throughout: each button starts as the square around
 * its icon where the icon column has it, and slides and opens out to its place.
 * The rest (text, card frames) fades, the text within the first quarter of closing,
 * before a narrowing button or column cuts through it. One number, 0 icons .. 1 full, drives it
 * all, so a finger can hold it anywhere and a toggle can turn it round.
 */

const BUTTONS = ".k-btn, .k-actiontile, .k-iconbtn";
const LABELS = ":is(.k-btn, .k-actiontile) > span";
/** Text shows only above this progress. The navigation rail matches: --rail-label-opacity. */
const TEXT_FROM = 0.75;
/** What the icon column hides (desktop.css), and so fades in. */
const TEXT =
  ".desktop-details-caption, .fxhome-card-head, .fxhome-card-body, .fxhome-current, .devmap-eyebrow, .devmap-body, " +
  ".devmap-progress, .devmap-note, .map-start-card > :not(.k-btn), .detail-preview-note, .detail-panelregion";
const FRAMES = ".fxhome-card, .devmap, .k-card";
const MEDIA = ".fxhome-stage";
/** Matches --motion-screen. */
const DURATION_MS = 220;
const TIMELINE_MS = 1000;

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const middle = (b: Box): { x: number; y: number } => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 });

/** The transform and clip that show the `full` button as its `slim` square, with
 * the icon (`icon` in the full layout, `slimIcon` in the other) on the same spot. */
export function slimPose(full: Box, icon: Box, slim: Box, slimIcon: Box): { transform: string; clipPath: string } {
  const from = middle(slimIcon);
  const at = middle(icon);
  const px = (n: number): string => `${Math.round(n * 100) / 100}px`;
  const x = at.x - full.left;
  const y = at.y - full.top;
  // The square's edges around its icon, as insets of the full button.
  const top = y - (from.y - slim.top);
  const left = x - (from.x - slim.left);
  const right = full.width - left - slim.width;
  const bottom = full.height - top - slim.height;
  return {
    transform: `translate(${px(from.x - at.x)}, ${px(from.y - at.y)})`,
    clipPath: `inset(${px(top)} ${px(right)} ${px(bottom)} ${px(left)} round 8px)`,
  };
}

const easeOut = (t: number): number => 1 - (1 - t) ** 4;
const easeInOut = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - 4 * (1 - t) ** 3);

export interface DetailsMotionHost {
  root: HTMLElement;
  /** Carries --details-collapse. */
  page: HTMLElement;
  home: HTMLElement;
}

export class DetailsMotion {
  private animations: Animation[] = [];
  private running = false;
  private progress = 0;
  private frame = 0;
  private slimAtEnd = false;

  constructor(private readonly host: DetailsMotionHost) {}

  get active(): boolean {
    return this.running;
  }

  /** Take over from the layout at rest. */
  begin(): void {
    cancelAnimationFrame(this.frame);
    if (this.running) return;
    const { root, page, home } = this.host;
    const slim = root.classList.contains("shell--details-slim");
    this.running = true;
    this.progress = slim ? 0 : 1;
    root.classList.add("shell--details-moving");
    page.style.setProperty("--details-collapse", "1");
    root.classList.add("shell--details-slim");
    const small = this.measure();
    root.classList.remove("shell--details-slim");
    const full = this.measure();
    const play = (el: Element, keyframes: Keyframe[]): void => {
      const animation = el.animate(keyframes, { duration: TIMELINE_MS, fill: "both" });
      animation.pause();
      this.animations.push(animation);
    };
    for (const [button, to] of full) {
      const from = small.get(button);
      if (!from) play(button, [{ opacity: 0 }, { opacity: 1 }]); // only in the full layout
      else if (button.matches(MEDIA)) {
        play(button, [
          {
            transformOrigin: "0 0",
            transform: `translate(${from.box.left - to.box.left}px, ${from.box.top - to.box.top}px) ` +
              `scale(${from.box.width / to.box.width}, ${from.box.height / to.box.height})`,
          },
          { transformOrigin: "0 0", transform: "none" },
        ]);
      } else {
        play(button, [slimPose(to.box, to.icon, from.box, from.icon), { transform: "none", clipPath: "inset(0px 0px 0px 0px round 8px)" }]);
        // The column's icons are a little larger.
        const svg = button.querySelector("svg");
        if (svg) play(svg, [{ transform: `scale(${from.icon.width / to.icon.width})` }, { transform: "none" }]);
      }
    }
    for (const el of home.querySelectorAll(`${TEXT}, ${LABELS}`)) {
      play(el, [{ opacity: 0 }, { opacity: 0, offset: TEXT_FROM }, { opacity: 1 }]);
    }
    for (const el of home.querySelectorAll(FRAMES)) {
      const { backgroundColor, borderColor } = getComputedStyle(el);
      play(el, [{ backgroundColor: "transparent", borderColor: "transparent" }, { backgroundColor, borderColor }]);
    }
    this.follow(this.progress);
  }

  /** Where the panel is: 0 icons .. 1 full. */
  follow(progress: number): void {
    this.progress = progress;
    this.host.page.style.setProperty("--details-collapse", String(1 - progress));
    // Short of the very end, where some engines would drop a finished animation.
    for (const animation of this.animations) animation.currentTime = progress * (TIMELINE_MS - 0.01);
  }

  /** Glide the rest of the way, then rest in that layout. */
  settle(slim: boolean): void {
    this.begin();
    this.slimAtEnd = slim;
    const from = this.progress;
    const to = slim ? 0 : 1;
    // From rest it starts gently, so the text is seen to fade; a released finger is already moving.
    const ease = from === 0 || from === 1 ? easeInOut : easeOut;
    let start: number | undefined;
    const step = (now: number): void => {
      start ??= now;
      const t = (now - start) / DURATION_MS;
      if (t >= 1 || from === to) this.finish();
      else {
        this.follow(from + (to - from) * ease(t));
        this.frame = requestAnimationFrame(step);
      }
    };
    this.frame = requestAnimationFrame(step);
  }

  /** Jump to the layout it was settling into (the panel's content is changing). */
  finish(slim = this.slimAtEnd): void {
    cancelAnimationFrame(this.frame);
    if (!this.running) return;
    this.running = false;
    for (const animation of this.animations) animation.cancel();
    this.animations = [];
    const { root, page } = this.host;
    root.classList.toggle("shell--details-slim", slim);
    page.style.removeProperty("--details-collapse");
    void page.offsetWidth; // settle the width before its own transition is back
    root.classList.remove("shell--details-moving");
  }

  private measure(): Map<Element, { box: Box; icon: Box }> {
    const { home } = this.host;
    const origin = home.getBoundingClientRect();
    const relative = (el: Element): Box => {
      const r = el.getBoundingClientRect();
      return { left: r.left - origin.left, top: r.top - origin.top + home.scrollTop, width: r.width, height: r.height };
    };
    const boxes = new Map<Element, { box: Box; icon: Box }>();
    for (const el of home.querySelectorAll(`${BUTTONS}, ${MEDIA}`)) {
      const box = relative(el);
      if (!box.width || !box.height || el.closest(".detail-panelregion")) continue;
      const svg = el.matches(MEDIA) ? null : el.querySelector("svg");
      boxes.set(el, { box, icon: svg ? relative(svg) : box });
    }
    return boxes;
  }
}
