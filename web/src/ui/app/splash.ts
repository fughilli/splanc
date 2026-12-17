/**
 * Startup splash: the canonical Splanc splash motion (shared/brand/splash, the
 * intro video's title sequence) played as the Pi bridge plays it on HDMI
 * (pi/bridge/tools/gen_boot_frames.py): the drop falls and splashes at the
 * centre, sample by sample at the source's own timing, then the mark glides to
 * its place in the logo while the wordmark wipes in behind a scan line, the LED
 * row chases on and a glint crosses the logo. Then the app takes over.
 *
 * The saved vector samples are used as they are (README: placement, scale and
 * colour may change; never regenerate, re-smooth or re-time them). Reduced
 * motion shows the finished frame instead. Installed launches (PWA, the native
 * shells) skip it: the platform shows its own launch screen.
 */

import { getAppearance } from "../../store/appearance";
import { usesPlatformLaunchScreen } from "./pwa";
import {
  DOTS_X,
  DOTS_Y,
  GLINT_BOTTOM,
  GLINT_OPACITY,
  GLINT_TOP,
  LOGO_TRANSFORM,
  SECONDS,
  STAGE_H,
  STAGE_W,
  WORD_PX,
  ledColour,
  splashState,
  type SplashState,
} from "./splashTimeline";

const SVG_NS = "http://www.w3.org/2000/svg";
const PREPARE_TIMEOUT_MS = 1500;
const FADE_MS = 325;
/** Reduced motion: how long the finished frame stays before the fade. */
const STILL_MS = 900;

export interface SplashSample {
  time: number;
  markup: string;
}

/** The logo's wordmark outline (web/public/icons/splanc.svg) and its ancestors' transforms. */
export interface Wordmark {
  d: string;
  transforms: readonly string[];
}

export interface SplashAssets {
  titleFrames: readonly SplashSample[];
  wordmark: Wordmark;
}

/** The wordmark from the logo SVG's text: the path Inkscape left with an aria-label. */
export function parseWordmark(svgText: string): Wordmark {
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const path = doc.querySelector("path[aria-label]");
  const d = path?.getAttribute("d");
  if (!path || !d) throw new Error("splanc.svg: no wordmark path");
  const transforms: string[] = [];
  for (let el: Element | null = path; el && el.localName !== "svg"; el = el.parentElement) {
    const t = el.getAttribute("transform");
    if (t) transforms.unshift(t);
  }
  return { d, transforms };
}

/** The logo's own mark colour (web/public/icons/splanc.svg), for light backdrops. */
const LOGO_BLUE = "#084de7";

/** The mark's colour: the samples' own fill (as the bridge's HDMI output paints it)
 * on the dark theme; the logo's blue on the light one, where that pale green
 * would vanish. */
export function markColour(markup: string, mode = getAppearance().mode): string {
  if (mode === "light") return LOGO_BLUE;
  return /fill="(#[0-9a-fA-F]{3,8})"/.exec(markup)?.[1] ?? LOGO_BLUE;
}

function shouldShowSplash(): boolean {
  return typeof document !== "undefined" && !usesPlatformLaunchScreen() && getAppearance().splash;
}

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

const LOGO_MATRIX = `matrix(${LOGO_TRANSFORM.scale} 0 0 ${LOGO_TRANSFORM.scale} ${LOGO_TRANSFORM.ox} ${LOGO_TRANSFORM.oy})`;

/** A group in logo units (the samples' and splanc.svg's coordinate system). */
function logoGroup(): SVGGElement {
  return svg("g", { transform: LOGO_MATRIX });
}

function wordmarkPath(wordmark: Wordmark): SVGElement {
  let node: SVGElement = svg("path", { d: wordmark.d });
  for (const t of [...wordmark.transforms].reverse()) {
    const g = svg("g", { transform: t });
    g.append(node);
    node = g;
  }
  return node;
}

/** The stage: every layer built once; frames only flip attributes on it. */
export interface SplashStage {
  root: SVGSVGElement;
  apply(state: SplashState): void;
}

export function buildStage(assets: SplashAssets, uid = "splash"): SplashStage {
  const root = svg("svg", { viewBox: `0 0 ${STAGE_W} ${STAGE_H}`, class: "splash-stage" });
  const wipeId = `${uid}-wipe`;
  const maskId = `${uid}-logo`;
  const defs = svg("defs");

  // The mark: one group per saved sample, shown one at a time (no parsing per frame).
  const glide = svg("g", { class: "splash-mark" });
  const samples = logoGroup();
  const sampleGroups = assets.titleFrames.map(({ markup }) => {
    const g = svg("g", { visibility: "hidden" });
    g.innerHTML = markup;
    samples.append(g);
    return g;
  });
  glide.append(samples);

  // The wordmark, revealed through a clip rectangle; the scan line beside its edge.
  const clip = svg("clipPath", { id: wipeId });
  const clipRect = svg("rect", { x: 0, y: 0, width: 0, height: STAGE_H });
  clip.append(clipRect);
  const word = svg("g", { class: "splash-word", "clip-path": `url(#${wipeId})`, visibility: "hidden" });
  const wordLogo = logoGroup();
  wordLogo.append(wordmarkPath(assets.wordmark));
  word.append(wordLogo);
  const bar = svg("rect", {
    class: "splash-bar",
    y: WORD_PX[1] - 3,
    width: 2,
    height: WORD_PX[3] - WORD_PX[1] + 6,
    visibility: "hidden",
  });

  // The LED row: each dot 2×2, the chase's head 4×2 and white.
  const dots = DOTS_X.map((x, i) => {
    const r = svg("rect", { y: DOTS_Y, height: 2, rx: 1, visibility: "hidden", "data-led": i });
    r.style.setProperty("--led", ledColour(i));
    return { x, r };
  });

  // The glint: a slanted white band over the finished logo only.
  const mask = svg("mask", { id: maskId, maskUnits: "userSpaceOnUse", x: 0, y: 0, width: STAGE_W, height: STAGE_H });
  const maskLogo = logoGroup();
  maskLogo.setAttribute("fill", "#fff");
  const finalMark = svg("g");
  finalMark.innerHTML = assets.titleFrames.at(-1)?.markup ?? "";
  maskLogo.append(finalMark, wordmarkPath(assets.wordmark));
  mask.append(maskLogo);
  const glint = svg("polygon", {
    class: "splash-glint",
    mask: `url(#${maskId})`,
    "fill-opacity": GLINT_OPACITY,
    visibility: "hidden",
  });

  defs.append(clip, mask);
  root.append(defs, glide, word, bar, ...dots.map((d) => d.r), glint);

  let shown: number | null = null;
  const show = (el: Element, on: boolean) => el.setAttribute("visibility", on ? "visible" : "hidden");
  return {
    root,
    apply(state) {
      if (state.sample !== shown) {
        if (shown !== null) show(sampleGroups[shown]!, false);
        if (state.sample !== null) show(sampleGroups[state.sample]!, true);
        shown = state.sample;
      }
      glide.setAttribute("transform", `translate(${state.dx} 0)`);
      show(word, state.wipe !== null);
      if (state.wipe) {
        clipRect.setAttribute("x", String(state.wipe.x));
        clipRect.setAttribute("width", String(state.wipe.w));
      }
      show(bar, state.bar !== null);
      if (state.bar !== null) bar.setAttribute("x", String(state.bar));
      const lit = new Map(state.dots.map((d) => [d.x, d.head]));
      for (const { x, r } of dots) {
        const head = lit.get(x);
        show(r, head !== undefined);
        if (head === undefined) continue;
        const w = head ? 4 : 2;
        r.setAttribute("x", String(x - w / 2));
        r.setAttribute("width", String(w));
        r.classList.toggle("splash-led--head", head);
      }
      show(glint, state.glint !== null);
      if (state.glint !== null) {
        const gx = state.glint;
        glint.setAttribute(
          "points",
          `${gx},${GLINT_TOP} ${gx + 9},${GLINT_TOP} ${gx - 3},${GLINT_BOTTOM} ${gx - 12},${GLINT_BOTTOM}`,
        );
      }
    },
  };
}

/** Cover the app before loading the artwork, then play it on the same surface. */
export async function maybeShowSplash(loadAssets: () => Promise<SplashAssets>): Promise<void> {
  if (!shouldShowSplash()) return;

  const overlay = document.createElement("div");
  overlay.className = "splash";
  overlay.setAttribute("aria-hidden", "true");
  overlay.style.setProperty("--splash-fade-ms", `${FADE_MS}ms`);
  document.body.append(overlay);

  // Hand the app back with a fade, after the intro or when the artwork can't play.
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    overlay.classList.add("splash--out");
    const cleanup = window.setTimeout(() => overlay.remove(), FADE_MS + 100);
    overlay.addEventListener("animationend", (event) => {
      if (event.target !== overlay) return;
      window.clearTimeout(cleanup);
      overlay.remove();
    });
  };

  // Release the app if the optional artwork chunk stalls.
  const prepareTimeout = window.setTimeout(release, PREPARE_TIMEOUT_MS);
  let assets: SplashAssets;
  try {
    assets = await loadAssets();
    if (assets.titleFrames.length < 2) throw new Error("no splash samples");
  } catch {
    release();
    return;
  } finally {
    window.clearTimeout(prepareTimeout);
  }
  if (released || !overlay.isConnected || !shouldShowSplash()) {
    release();
    return;
  }

  const stage = buildStage(assets);
  overlay.style.setProperty("--splash-mark", markColour(assets.titleFrames[0]!.markup));
  overlay.append(stage.root);
  const times = assets.titleFrames.map((s) => s.time);

  if (reducedMotion()) {
    stage.apply(splashState(SECONDS, times)); // the finished frame
    window.setTimeout(release, STILL_MS);
    return;
  }

  // Play at the samples' own timing, frame by frame from the display's clock.
  let start: number | null = null;
  const tick = (now: number): void => {
    if (released) return;
    start ??= now;
    const t = (now - start) / 1000;
    stage.apply(splashState(Math.min(t, SECONDS), times));
    if (t >= SECONDS) release();
    else window.requestAnimationFrame(tick);
  };
  stage.apply(splashState(0, times));
  window.requestAnimationFrame(tick);
}
