import { getAppearance, resolveAccent } from "../../store/appearance";
import { usesPlatformLaunchScreen } from "./pwa";

const SVG_NS = "http://www.w3.org/2000/svg";
const HOLD_MS = 1300;
const ZOOM_MS = 140;
const FADE_MS = 325;

const IMPACT_FRAME = 8;
const IMPACT_X = 131;
const IMPACT_Y = 37;
const IMPACT_RADIUS = 6.505;
const FRAME_WIDTH = 96;
const FRAME_HEIGHT = 108;
const FRAME_VIEW_BOX = `83 -19 ${FRAME_WIDTH} ${FRAME_HEIGHT}`;
const SPRITE_COLUMNS = 5;
const BADGE = { x: 100, y: -9, size: 62, radius: 13.56 };

interface SplashFrame {
  time: number;
  markup: string;
}

export function shouldShowSplash(): boolean {
  return typeof document !== "undefined"
    && !usesPlatformLaunchScreen()
    && getAppearance().splash
    && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function badgeAt(progress: number): string {
  const spread = 1 - (1 - progress) ** 3;
  const interpolate = (from: number, to: number) => from + (to - from) * spread;
  const x = interpolate(IMPACT_X - IMPACT_RADIUS, BADGE.x);
  const y = interpolate(IMPACT_Y - IMPACT_RADIUS, BADGE.y);
  const size = interpolate(2 * IMPACT_RADIUS, BADGE.size);
  const radius = interpolate(IMPACT_RADIUS, BADGE.radius);
  return `<rect class="badge" x="${x}" y="${y}" width="${size}" height="${size}" rx="${radius}"
    stroke-opacity="${1 - 0.3 * progress}"/>`;
}

/** Prepare the exact ink samples and their themed badge on the same timeline. */
async function splashFrames(
  titleFrames: readonly SplashFrame[],
  rows: number,
  impactTime: number,
  endTime: number,
): Promise<HTMLImageElement> {
  const width = SPRITE_COLUMNS * FRAME_WIDTH;
  const height = rows * FRAME_HEIGHT;
  const accent = resolveAccent(getAppearance());
  const samples = titleFrames.map(({ time, markup }, index) => {
    const x = (index % SPRITE_COLUMNS) * FRAME_WIDTH;
    const y = Math.floor(index / SPRITE_COLUMNS) * FRAME_HEIGHT;
    const incoming = time < impactTime;
    const badge = incoming ? "" : badgeAt((time - impactTime) / (endTime - impactTime));
    return `<svg x="${x}" y="${y}" width="${FRAME_WIDTH}" height="${FRAME_HEIGHT}"
      viewBox="${FRAME_VIEW_BOX}" overflow="hidden">${badge}<g>${markup}</g></svg>`;
  }).join("");
  const sprite = `<svg xmlns="${SVG_NS}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
    <style>
      [fill]{fill:#000}
      .badge{fill:${accent};stroke:${accent};stroke-width:1.15}
      circle{stroke:${accent};stroke-width:1.15}
    </style>${samples}</svg>`;
  const image = document.createElement("img");
  image.alt = "";
  image.className = "splash-frames";
  image.style.width = `${SPRITE_COLUMNS * 100}%`;
  image.style.height = `${rows * 100}%`;
  image.src = `data:image/svg+xml,${encodeURIComponent(sprite)}`;
  await image.decode();
  return image;
}

function splashLayer(): SVGSVGElement {
  const layer = document.createElementNS(SVG_NS, "svg");
  layer.classList.add("splash-layer");
  layer.setAttribute("viewBox", FRAME_VIEW_BOX);
  return layer;
}

/** Play the approved incoming drop and impact on the browser's animation timeline. */
export async function maybeShowSplash(titleFrames: readonly SplashFrame[]): Promise<void> {
  if (!shouldShowSplash()) return;
  const impact = titleFrames[IMPACT_FRAME];
  const last = titleFrames.at(-1);
  if (!impact || !last || impact === last) return;
  const rows = Math.ceil(titleFrames.length / SPRITE_COLUMNS);
  const image = await splashFrames(titleFrames, rows, impact.time, last.time).catch(() => undefined);
  if (!image || !shouldShowSplash()) return;
  const duration = last.time * 1000;

  const overlay = document.createElement("div");
  overlay.className = "splash";
  overlay.setAttribute("aria-hidden", "true");
  overlay.style.setProperty("--splash-zoom-ms", `${ZOOM_MS}ms`);
  overlay.style.setProperty("--splash-fade-ms", `${FADE_MS}ms`);

  const art = document.createElement("div");
  art.className = "splash-art";
  const viewport = document.createElement("div");
  viewport.className = "splash-layer splash-frame-window";
  viewport.append(image);

  const titleLayer = splashLayer();
  const wordmark = document.createElementNS(SVG_NS, "text");
  wordmark.classList.add("splash-wordmark");
  wordmark.setAttribute("x", String(IMPACT_X));
  wordmark.setAttribute("y", "78");
  wordmark.setAttribute("text-anchor", "middle");
  wordmark.textContent = "SPLANC";
  titleLayer.append(wordmark);

  art.append(viewport, titleLayer);
  overlay.append(art);
  document.body.append(overlay);

  // Move the prepared image between cells. Each step keeps the exact source
  // contour and timestamp without parsing or rebuilding SVG on animation ticks.
  image.animate(titleFrames.map(({ time }, index) => {
    const x = -(index % SPRITE_COLUMNS) * 100 / SPRITE_COLUMNS;
    const y = -Math.floor(index / SPRITE_COLUMNS) * 100 / rows;
    return {
      offset: time / last.time,
      easing: "steps(1, end)",
      transform: `translate3d(${x}%, ${y}%, 0)`,
    };
  }), { duration, fill: "both" });

  window.setTimeout(() => {
    overlay.classList.add("splash--out");
    const cleanup = window.setTimeout(() => overlay.remove(), ZOOM_MS + FADE_MS + 100);
    overlay.addEventListener("animationend", (event) => {
      if (event.target !== overlay) return;
      window.clearTimeout(cleanup);
      overlay.remove();
    });
  }, HOLD_MS);
}
