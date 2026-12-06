import { assetUrl } from "../../assetBase";
import { fnv1a } from "../../store/appLog";

// Rendered from the starter shaders with the same 24px fixture framing as the
// library. The source fingerprint keeps older or revised shaders on the VM path.
const SOURCE_HASHES: Readonly<Record<string, string | undefined>> = {
  "builtin-rainbow-sweep": "7ff9d9fe",
  "builtin-breathing-pulse": "5383b463",
  "builtin-comet": "a84cb78e",
  "builtin-trails": "17c2998b",
  "builtin-pulse": "00558a39",
  "builtin-agentic-pulse": "d6d9dd3a",
  "builtin-flood": "16a8fe0a",
};

export const STARTER_ANIMATION_SUFFIX = "-6fps.gif";
export const COLD_THUMBNAIL_KEY = "ledmapper.effects.firstThumbnail.v1";
export const COLD_THUMBNAIL_ID = "effects-startup-thumbnail";
export const STARTER_PATHS = Object.fromEntries(Object.entries(SOURCE_HASHES).map(([id, hash]) => [
  id, `effect-thumbnails/${id}-${hash}`,
]));

export function starterThumbnail(id: string, source: string): string | undefined {
  const hash = SOURCE_HASHES[id];
  return hash && hash === fnv1a(source) ? assetUrl(STARTER_PATHS[id]!) : undefined;
}

/** Retain just the first real library row for the next cold opening of Effects. */
export function rememberColdThumbnail(row: HTMLElement | null, id: string | undefined): void {
  const img = row?.querySelector<HTMLImageElement>(".fxhome-thumb-media img");
  const path = id && STARTER_PATHS[id];
  try {
    if (!row || !img || !path || !img.src.startsWith(assetUrl(path))) {
      localStorage.removeItem(COLD_THUMBNAIL_KEY);
      return;
    }
    const { left, top, width, height } = row.getBoundingClientRect();
    if (top < 52 || top + height > innerHeight) return;
    localStorage.setItem(COLD_THUMBNAIL_KEY, JSON.stringify({
      id, left, top, width, height, viewport: innerWidth,
      name: row.querySelector(".map-name")?.textContent ?? "",
      blurb: row.querySelector(".fxhome-blurb")?.textContent ?? "",
    }));
  } catch {
    // Startup thumbnails are optional when storage is blocked.
  }
}
