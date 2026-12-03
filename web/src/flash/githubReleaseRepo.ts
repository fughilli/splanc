/**
 * GitHub-releases firmware source — enumerates flashable firmware from EVERY
 * published release rather than just the images this build bundles.
 *
 * We fetch `GET /repos/<slug>/releases`, keep each release's firmware assets
 * (`esp32c6-<variant>-<version>.tar`, produced by .github/workflows/release.yaml
 * on a `firmware-v*` tag), and present them as ordinary `FirmwareEntry`s — one per
 * release × variant — that the existing picker + flasher consume unchanged. Each
 * entry carries the asset's `tarUrl`; firmwareRepo.loadFlashRequestFromTar fetches
 * and untars it in the browser at flash time. GitHub serves both the API listing
 * and release-asset downloads with permissive CORS, so this all runs client-side.
 *
 * The parser (releasesToFirmwareIndex) is pure/DOM-free for unit testing; the
 * fetch wrapper degrades to null (→ the caller falls back to the bundled index or
 * shows "offline") on any network/rate-limit/parse failure, never throwing.
 */

import { REPO_SLUG } from "../buildInfo";
import { getReleaseIndex, putReleaseIndex } from "./firmwareCache";
import type { ChipFamily } from "./usb";
import type { FirmwareEntry, FirmwareIndex } from "./manifest";

/** Firmware asset names we publish, e.g. `esp32c6-netstack-1.2.0.tar` and
 * `esp32p4-player-1.2.0.tar`: the first capture group is the chip, the second the
 * variant shown in the picker. */
// `ota`: the loader + app layout (docs/design/ota.md) — updates over Wi-Fi after a
// one-time USB migration. Listed first within a release.
// `player`: the ESP32-P4 player with its C6 front end (docs/design/p4-c6-split.md),
// one image for both chips. Listed after the C6 images, which stay the default.
const ASSET_RE = /^(?:(esp32c6)-(vendor|netstack|ota)|(esp32p4)-(player))-.+\.tar$/i;
// `workshop`: a clean install with debug mode on (loader + app + an NVS image with the
// debug flag), for either board. Never in the index's `entries`: they go to
// FirmwareIndex.workshop, which only the owner-only "Workshop setup" option reads.
const WORKSHOP_RE = /^(esp32c6|esp32p4)-workshop-.+\.tar$/i;
const VARIANT_LABEL: Record<string, string> = {
  vendor: "Vendor Wi-Fi",
  netstack: "Heapless netstack (legacy layout)",
  ota: "Netstack + OTA loader",
  player: "ESP32-P4 player (+ C6 front end)",
};
const VARIANT_ORDER: Record<string, number> = { ota: 0, netstack: 1, vendor: 2, player: 3 };

/** The chip and variant of a firmware asset name, or null if it isn't one. */
function parseAsset(name: string): { chip: string; variant: string } | null {
  const m = ASSET_RE.exec(name);
  if (!m) return null;
  return { chip: (m[1] ?? m[3])!.toLowerCase(), variant: (m[2] ?? m[4])!.toLowerCase() };
}

/** The release asset holding an ESP32-P4 player's signed over-the-air package. */
export function p4PackageAsset(version: string): string {
  return `esp32p4-player-${version.replace(/^v/, "")}.ota`;
}

// GitHub release-asset downloads send no CORS headers, so a browser fetch() of the
// asset URL is blocked ("Failed to fetch"). Route it through our Cloudflare Pages
// Function (web/functions/gh-asset.js), which re-serves the bytes with CORS. The
// base is absolute (not relative) so it also works when the app is served from
// GitHub Pages, which can't run the Function.
const ASSET_PROXY = "https://splanc.pages.dev/gh-asset";

/** Wrap a GitHub release-asset URL so the browser can fetch it cross-origin. */
export function proxiedAssetUrl(url: string): string {
  return `${ASSET_PROXY}?url=${encodeURIComponent(url)}`;
}

/** Another asset of the same release as `assetUrl` (…/releases/download/<tag>/<name>),
 * e.g. a Splanc MAX manifest next to the C6 bundle (docs/design/max-ota.md). */
export function siblingAssetUrl(assetUrl: string, name: string): string {
  return assetUrl.replace(/\/[^/]*$/, `/${encodeURIComponent(name)}`);
}

/** Compare dotted versions numerically, newest first ("1.10.0" before "1.9.0").
 * A pre-release suffix ("1.10.0-rc1") sorts just below its release; anything
 * unparseable sorts last, by plain string order. */
export function compareVersionsDesc(a: string, b: string): number {
  const parse = (v: string): { nums: number[]; pre: string } | null => {
    const m = /^(\d+(?:\.\d+)*)(?:-(.+))?$/.exec(v);
    return m ? { nums: m[1]!.split(".").map(Number), pre: m[2] ?? "" } : null;
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return pa ? -1 : pb ? 1 : a.localeCompare(b);
  for (let i = 0; i < Math.max(pa.nums.length, pb.nums.length); i++) {
    const d = (pb.nums[i] ?? 0) - (pa.nums[i] ?? 0);
    if (d !== 0) return d;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return -1; // a release beats its own pre-release
  if (!pb.pre) return 1;
  return pb.pre.localeCompare(pa.pre, undefined, { numeric: true });
}

/** Build a firmware index from the GitHub `releases` API payload. Pure — no fetch.
 * Returns null (never throws) when nothing flashable is found or the shape is off. */
export function releasesToFirmwareIndex(json: unknown): FirmwareIndex | null {
  if (!Array.isArray(json)) return null;
  const entries: FirmwareEntry[] = [];
  const workshop: FirmwareEntry[] = [];
  for (const rel of json) {
    if (typeof rel !== "object" || rel === null) continue;
    const r = rel as Record<string, unknown>;
    if (r["draft"] === true) continue; // unpublished — not selectable
    const tag = typeof r["tag_name"] === "string" ? r["tag_name"] : null;
    if (!tag) continue;
    // Version is the tag without its component prefix ("firmware-v1.2.0" → "1.2.0");
    // the exact commit is the release's target when it recorded a full 40-hex SHA
    // (release.yaml pins target_commitish to the tagged commit), else omitted.
    const version = tag.replace(/^[a-z]+-v/i, "");
    const target = typeof r["target_commitish"] === "string" ? r["target_commitish"] : "";
    const commit = /^[0-9a-f]{40}$/i.test(target) ? target : undefined;
    const assets = (Array.isArray(r["assets"]) ? [...r["assets"]] : []).sort((a, b) => {
      const v = (x: unknown): number => {
        const n = typeof x === "object" && x !== null ? (x as Record<string, unknown>)["name"] : "";
        const m = typeof n === "string" ? parseAsset(n) : null;
        return m ? (VARIANT_ORDER[m.variant] ?? 9) : 9;
      };
      return v(a) - v(b);
    });
    for (const a of assets) {
      if (typeof a !== "object" || a === null) continue;
      const asset = a as Record<string, unknown>;
      const name = typeof asset["name"] === "string" ? asset["name"] : "";
      const url = typeof asset["browser_download_url"] === "string" ? asset["browser_download_url"] : "";
      const w = WORKSHOP_RE.exec(name);
      if (w && url) {
        const chip = w[1]!.toLowerCase();
        workshop.push({
          id: `${tag}::workshop-${chip}`,
          label: `Workshop setup (debug mode on), ${chip === "esp32p4" ? "ESP32-P4 player (+ C6 front end)" : "ESP32-C6"} — ${tag}`,
          chip,
          family: "esp" as ChipFamily,
          manifest: "flash.json",
          tarUrl: url,
          version,
          ...(commit ? { commit } : {}),
          workshop: true,
        });
        continue;
      }
      const m = parseAsset(name);
      if (!m || !url) continue;
      const variant = m.variant;
      entries.push({
        id: `${tag}::${variant}`, // unique across releases + variants (picker <option> value)
        label: `${VARIANT_LABEL[variant] ?? variant} — ${tag}`,
        chip: m.chip,
        family: "esp" as ChipFamily,
        manifest: "flash.json", // lives inside the tar
        tarUrl: url,
        version,
        ...(commit ? { commit } : {}),
      });
    }
  }
  if (entries.length === 0) return null;
  // Newest version first. The API orders releases by creation date, not version,
  // so it can't be trusted for this (1.10.0 must sort above 1.9.0). The sort is
  // stable, so variants within one release keep their asset order.
  entries.sort((x, y) => compareVersionsDesc(x.version ?? "", y.version ?? ""));
  workshop.sort((x, y) => compareVersionsDesc(x.version ?? "", y.version ?? ""));
  return { revision: null, builtAt: null, entries, ...(workshop.length ? { workshop } : {}) };
}

/** Fetch + parse all releases into a firmware index. On success the index is persisted
 * to the offline cache (firmwareCache); when the network is unavailable (offline,
 * rate-limited, 5xx) we fall back to the LAST-cached index so the version list — and
 * any cached bundles — stay usable without a connection. Null only when there's no
 * live index AND nothing cached. */
export async function loadReleaseFirmwareIndex(): Promise<FirmwareIndex | null> {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO_SLUG}/releases?per_page=100`, {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-cache",
    });
    if (!res.ok) return getReleaseIndex(); // rate-limited / 5xx — use the last-cached list
    const index = releasesToFirmwareIndex(await res.json());
    if (index) void putReleaseIndex(index); // persist for offline listing
    return index ?? (await getReleaseIndex());
  } catch {
    // Offline / DNS / CORS — fall back to the last release index we cached.
    return getReleaseIndex();
  }
}
