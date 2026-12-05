import { getAppearance } from "../../store/appearance";
import { usesPlatformLaunchScreen } from "./pwa";

const SVG_NS = "http://www.w3.org/2000/svg";
const HOLD_MS = 1300;
const DROP_MS = 210;
const ZOOM_MS = 140;
const FADE_MS = 325;

const IMPACT_FRAME = 8;
const IMPACT_X = 131;
const IMPACT_Y = 37;
const DROP_START_Y = 0.789;
const DROP_RADIUS = 3.755;
const FALL_HEIGHT = IMPACT_Y - DROP_START_Y;
const START_OFFSET = FALL_HEIGHT * 0.4; // 22 degrees from vertical.
const BADGE = { x: 100, y: -9, size: 62, radius: 13.56 };

interface SplashFrame {
  time: number;
  markup: string;
}

/** Display the branded startup over the live app, using the approved title samples at impact. */
export function maybeShowSplash(samples?: readonly SplashFrame[]): void {
  if (typeof document === "undefined") return;
  if (usesPlatformLaunchScreen() || !getAppearance().splash) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const titleFrames = samples;
  if (!titleFrames) {
    void import("../../../../shared/brand/splash/frames.json").then(
      ({ titleFrames: frames }) => maybeShowSplash(frames),
      () => undefined, // The app stays usable if the optional animation fails to load.
    );
    return;
  }

  const impactFrame = titleFrames[IMPACT_FRAME];
  const nextFrame = titleFrames[IMPACT_FRAME + 1];
  const lastFrame = titleFrames.at(-1);
  if (!impactFrame || !nextFrame || !lastFrame) return;
  const formationMs = (lastFrame.time - impactFrame.time) * 1000;
  const sampleMs = (nextFrame.time - impactFrame.time) * 1000;
  const settledMarkup = lastFrame.markup;

  const overlay = document.createElement("div");
  overlay.className = "splash";
  overlay.setAttribute("aria-hidden", "true");
  overlay.style.setProperty("--splash-zoom-ms", `${ZOOM_MS}ms`);
  overlay.style.setProperty("--splash-fade-ms", `${FADE_MS}ms`);

  const art = document.createElementNS(SVG_NS, "svg");
  art.classList.add("splash-art");
  art.setAttribute("viewBox", "83 -19 96 108");

  const badge = document.createElementNS(SVG_NS, "rect");
  badge.classList.add("splash-badge");
  const ink = document.createElementNS(SVG_NS, "g");
  ink.classList.add("splash-ink");
  const drop = document.createElementNS(SVG_NS, "circle");
  drop.classList.add("splash-drop");
  drop.setAttribute("r", String(DROP_RADIUS));
  drop.setAttribute("cx", String(IMPACT_X + START_OFFSET));
  drop.setAttribute("cy", String(DROP_START_Y));
  ink.append(drop);

  const wordmark = document.createElementNS(SVG_NS, "text");
  wordmark.classList.add("splash-wordmark");
  wordmark.setAttribute("x", String(IMPACT_X));
  wordmark.setAttribute("y", "78");
  wordmark.setAttribute("text-anchor", "middle");
  wordmark.textContent = "SPLANC";

  art.append(badge, ink, wordmark);
  overlay.append(art);

  let shownFrame = -1;
  let frameId: number | undefined;

  function setBadge(x: number, y: number, size: number, radius: number): void {
    badge.setAttribute("x", String(x));
    badge.setAttribute("y", String(y));
    badge.setAttribute("width", String(size));
    badge.setAttribute("height", String(size));
    badge.setAttribute("rx", String(radius));
  }

  function settle(): void {
    setBadge(BADGE.x, BADGE.y, BADGE.size, BADGE.radius);
    badge.setAttribute("stroke-opacity", ".7");
    ink.innerHTML = settledMarkup;
    frameId = undefined;
  }

  const start = performance.now();
  function advance(now: number): void {
    const elapsed = Math.max(0, now - start);
    if (elapsed < DROP_MS) {
      const t = elapsed / DROP_MS;
      const progress = t * t * (3 - 2 * t);
      drop.setAttribute("cx", String(IMPACT_X + START_OFFSET * (1 - progress)));
      drop.setAttribute("cy", String(DROP_START_Y + FALL_HEIGHT * progress));
    } else {
      const impactElapsed = elapsed - DROP_MS;
      const next = IMPACT_FRAME + Math.round(impactElapsed / sampleMs);
      if (next >= titleFrames.length - 1) {
        settle();
        return;
      }
      const frame = titleFrames[next];
      if (frame && next !== shownFrame) {
        ink.innerHTML = frame.markup;
        shownFrame = next;
      }

      // Start with a filled circle wide enough for the first black impact contour.
      const contactRadius = DROP_RADIUS + 2.75;
      const progress = impactElapsed / formationMs;
      const spread = 1 - (1 - progress) ** 3;
      setBadge(
        (IMPACT_X - contactRadius) * (1 - spread) + BADGE.x * spread,
        (IMPACT_Y - contactRadius) * (1 - spread) + BADGE.y * spread,
        2 * contactRadius * (1 - spread) + BADGE.size * spread,
        contactRadius + (BADGE.radius - contactRadius) * spread,
      );
      badge.setAttribute("stroke-opacity", String(1 - 0.3 * progress));
    }
    frameId = window.requestAnimationFrame(advance);
  }

  document.body.appendChild(overlay);
  frameId = window.requestAnimationFrame(advance);
  window.setTimeout(() => {
    if (frameId !== undefined) {
      window.cancelAnimationFrame(frameId);
      settle();
    }
    overlay.classList.add("splash--out");
    const cleanup = window.setTimeout(() => overlay.remove(), ZOOM_MS + FADE_MS + 100);
    overlay.addEventListener("animationend", (event) => {
      if (event.target !== overlay) return;
      window.clearTimeout(cleanup);
      overlay.remove();
    });
  }, HOLD_MS);
}
