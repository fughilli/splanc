/**
 * Startup splash: the canonical Splanc splash motion (shared/brand/splash, the
 * intro video's title sequence) in the app's accent colour. The drop falls and
 * splashes into the mark, sample by sample at the source's own timing, then the
 * app takes over.
 *
 * The saved vector samples are used as they are (README: placement, scale and
 * colour may change; never regenerate, re-smooth or re-time them). Reduced
 * motion shows the finished mark instead. Installed launches (PWA, the native
 * shells) skip it: the platform shows its own launch screen.
 */

import { getAppearance } from "../../store/appearance";
import { usesPlatformLaunchScreen } from "./pwa";
import { STAGE_VIEWBOX, splashSample, splashSeconds } from "./splashTimeline";

const SVG_NS = "http://www.w3.org/2000/svg";
const PREPARE_TIMEOUT_MS = 1500;
const FADE_MS = 325;
/** Reduced motion: how long the finished mark stays before the fade. */
const STILL_MS = 600;

export interface SplashSample {
  time: number;
  markup: string;
}

export interface SplashAssets {
  titleFrames: readonly SplashSample[];
}

function shouldShowSplash(): boolean {
  return typeof document !== "undefined" && !usesPlatformLaunchScreen() && getAppearance().splash;
}

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** The stage: every sample built once; frames only switch which one is visible. */
export interface SplashStage {
  root: SVGSVGElement;
  show(sample: number | null): void;
}

export function buildStage({ titleFrames }: SplashAssets): SplashStage {
  const root = document.createElementNS(SVG_NS, "svg");
  root.setAttribute("viewBox", STAGE_VIEWBOX.join(" "));
  root.setAttribute("class", "splash-stage");
  const samples = titleFrames.map(({ markup }) => {
    const g = document.createElementNS(SVG_NS, "g");
    g.setAttribute("visibility", "hidden");
    g.innerHTML = markup;
    root.append(g);
    return g;
  });
  let shown: number | null = null;
  return {
    root,
    show(sample) {
      if (sample === shown) return;
      if (shown !== null) samples[shown]!.setAttribute("visibility", "hidden");
      if (sample !== null) samples[sample]!.setAttribute("visibility", "visible");
      shown = sample;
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
  overlay.append(stage.root);
  const times = assets.titleFrames.map((s) => s.time);
  const seconds = splashSeconds(times);

  if (reducedMotion()) {
    stage.show(times.length - 1); // the finished mark
    window.setTimeout(release, STILL_MS);
    return;
  }

  // Play at the samples' own timing, frame by frame from the display's clock.
  let start: number | null = null;
  const tick = (now: number): void => {
    if (released) return;
    start ??= now;
    const t = (now - start) / 1000;
    stage.show(splashSample(t, times));
    if (t >= seconds) release();
    else window.requestAnimationFrame(tick);
  };
  window.requestAnimationFrame(tick);
}
