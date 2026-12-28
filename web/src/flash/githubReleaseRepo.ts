/**
 * GitHub-releases firmware source — enumerates flashable firmware from EVERY
 * published release rather than just the images this build bundles.
 *
 * We fetch `GET /repos/<slug>/releases`, keep each release's USB bundles (one per
 * board, produced by .github/workflows/release.yaml on a `firmware-v*` tag), and
 * present them as ordinary `FirmwareEntry`s — one per release × board — that the
 * existing picker + flasher consume unchanged. Each
 * entry carries the asset's `tarUrl`; firmwareRepo.loadFlashRequestFromTar fetches
 * and untars it in the browser at flash time. GitHub serves both the API listing
 * and release-asset downloads with permissive CORS, so this all runs client-side.
 *
 * The parser (releasesToFirmwareIndex) is pure/DOM-free for unit testing; the
 * fetch wrapper degrades to null (→ the caller falls back to the bundled index or
 * shows "offline") on any network/rate-limit/parse failure, never throwing.
 */

import { REPO_SLUG } from "../buildInfo";
import { getReleaseIndex, putReleaseIndex, tagOfId } from "./firmwareCache";
import type { ChipFamily } from "./usb";
import type { FirmwareEntry, FirmwareIndex } from "./manifest";

/** The USB bundles the installer offers, one per board, in picker order:
 * `esp32c6-ota-<version>.tar` (the player with its updater, docs/design/ota.md) and
 * `esp32p4-player-<version>.tar` (one image for both chips, docs/design/p4-c6-split.md).
 * Releases up to 1.19.x also carry `esp32c6-netstack-<version>.tar`, and very old ones
 * `esp32c6-vendor-…`: the flash layout without an updater, which can't update over
 * Wi-Fi. Those are never offered (#2031). `id` is the part after "::" in an entry id. */
const BUNDLES = [
  { asset: "esp32c6-ota-", id: "ota", chip: "esp32c6", board: "ESP32-C6" },
  { asset: "esp32p4-player-", id: "player", chip: "esp32p4", board: "ESP32-P4" },
] as const;

function bundleOfAsset(name: string): number {
  const n = name.toLowerCase();
  return n.endsWith(".tar") ? BUNDLES.findIndex((b) => n.startsWith(b.asset)) : -1;
}

/** What the picker calls a bundle. There is one per board, so version + board says it all. */
function entryLabel(version: string, board: string): string {
  return `${version} for ${board}`;
}

/** A release index stored by an older app may list bundles that are no longer offered
 * (and name the layouts): keep today's, with today's labels. Null when none are left. */
export function offeredIndex(index: FirmwareIndex | null): FirmwareIndex | null {
  const entries = (index?.entries ?? []).flatMap((e) => {
    const b = BUNDLES.find((x) => e.id.endsWith(`::${x.id}`));
    return b ? [{ ...e, label: entryLabel(e.version ?? tagOfId(e.id), b.board) }] : [];
  });
  return index && entries.length > 0 ? { ...index, entries } : null;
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
    const assets = (Array.isArray(r["assets"]) ? r["assets"] : [])
      .filter((a): a is Record<string, unknown> => typeof a === "object" && a !== null)
      .map((a) => ({ bundle: bundleOfAsset(String(a["name"] ?? "")), url: a["browser_download_url"] }))
      .filter((a) => a.bundle >= 0)
      .sort((a, b) => a.bundle - b.bundle);
    for (const { bundle, url } of assets) {
      if (typeof url !== "string" || !url) continue;
      const b = BUNDLES[bundle]!;
      entries.push({
        id: `${tag}::${b.id}`, // unique across releases + boards (picker <option> value)
        label: entryLabel(version, b.board),
        chip: b.chip,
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
  // stable, so the boards within one release keep their asset order.
  entries.sort((x, y) => compareVersionsDesc(x.version ?? "", y.version ?? ""));
  return { revision: null, builtAt: null, entries };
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
    if (!res.ok) return offeredIndex(await getReleaseIndex()); // rate-limited / 5xx — use the last-cached list
    const index = releasesToFirmwareIndex(await res.json());
    if (index) void putReleaseIndex(index); // persist for offline listing
    return index ?? offeredIndex(await getReleaseIndex());
  } catch {
    // Offline / DNS / CORS — fall back to the last release index we cached.
    return offeredIndex(await getReleaseIndex());
  }
}
