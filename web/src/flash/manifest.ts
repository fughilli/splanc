/**
 * Firmware manifest parsing (design: FUG-60 — flash from the webapp).
 *
 * Two JSON shapes, both staged next to the app under `/firmware/` (see
 * tools/stage_firmware.py, wired through web/stage_site.lib.sh + serve.sh):
 *
 *   /firmware/manifest.json   the INDEX: which images this build bundles, at
 *                             what git revision, plus the chip + family so the
 *                             UI can label them without fetching every image.
 *   /firmware/<id>/flash.json the per-image FLASH MANIFEST — the exact chip,
 *                             flash params, and offset→file list, byte-for-byte
 *                             what `mk_flashbundle.py` emitted from the Bazel
 *                             `esptool_flash` launcher (the source of truth for
 *                             offsets), so the browser writes the same layout
 *                             the on-device `bazel run …flash` would.
 *
 * These parsers are pure and DOM-free so they unit-test under node (the browser
 * fetch/flash paths live in firmwareRepo.ts / espFlasher.ts). Everything is
 * validated defensively: the index is fetched over the network and a
 * malformed/absent manifest must degrade to "no bundled firmware", never throw
 * into the UI.
 */

import type { ConsoleStep } from "./consoleSetup";
import type { ChipFamily } from "./usb";

/** One flashable region: a byte offset into flash and the image file at it. */
export interface FlashImageSpec {
  /** Flash offset in bytes (parsed from the manifest's `"0x1000"` string). */
  offset: number;
  /** Image basename, resolved relative to the entry directory. */
  file: string;
}

/**
 * `flash.json` — mirrors mk_flashbundle.py's manifest. `flash_mode`/`freq`/`size`
 * are esptool tokens ("keep" | "dio" | "80m" | "4MB" | …); we pass them straight
 * through to the flasher, so the webapp and the Bazel flash path stay identical.
 */
export interface FlashManifest {
  chip: string; // esptool chip id, e.g. "esp32c6"
  flashMode: string;
  flashFreq: string;
  flashSize: string;
  images: FlashImageSpec[];
  /** The OTA layout's hints (docs/design/ota.md): absent on legacy bundles. */
  ota?: OtaLayoutSpec;
  /** flash.json `chip_rev`: the silicon revisions the images run on, as
   * major * 100 + minor (the ESP32-P4 player: 301..399, i.e. v3.1 to v3.99). Absent =
   * any revision of the chip. */
  chipRev?: { min?: number; max?: number };
  /** flash.json `workshop`: a workshop setup set (the release images, then debug mode
   * turned on through the console). Absent on every ordinary bundle. */
  workshop?: WorkshopSpec;
}

/** flash.json `workshop` block: the release images (saved settings kept), then the
 * console steps that set the workshop's settings (debug mode on). */
export interface WorkshopSpec {
  debugMode: boolean;
  /** It overwrites the saved settings (Wi-Fi, name). False for current sets. */
  erasesSettings: boolean;
  /** Typed on the device's console after it boots, each one confirmed (consoleSetup.ts). */
  console: ConsoleStep[];
}

/** flash.json `ota` block: a loader + app layout, and how to migrate a board that
 * still has the legacy (single app, littlefs at 0x310000) layout in two phases. */
export interface OtaLayoutSpec {
  layout: string;
  appOffset: number;
  /** Phase 1 writes every image below this offset; the loader then copies the
   * legacy littlefs across; phase 2 writes the rest (the app). */
  phase1Below: number;
  /** How long to give the loader to migrate between the phases. */
  waitSeconds: number;
  /** The signed `.ota` package inside the bundle, if it carries one. */
  package?: string;
}

/** One entry in the top-level firmware index. */
export interface FirmwareEntry {
  /** Stable id and directory name under /firmware/, e.g. "esp32c6". */
  id: string;
  /** Human label for the picker, e.g. "LED Mapper player — ESP32-C6". */
  label: string;
  /** esptool chip id (matched against the bootloader self-report). */
  chip: string;
  /** Chip family that selects the flasher backend (see usb.ts). */
  family: ChipFamily;
  /** Flash-manifest basename — the entry's flash.json (default flash.json), read
   * from the entry directory (bundled source) or from inside `tarUrl` (releases). */
  manifest: string;
  /** GitHub-releases source only: URL of the flashbundle `.tar` asset to fetch +
   * untar in the browser (see firmwareRepo.loadFlashRequestFromTar). Absent for the
   * bundled `/firmware/` source, whose images are fetched from the entry directory. */
  tarUrl?: string;
  /** Release version of this image (e.g. "1.2.0"), so the flash sheet can show
   * exactly what's being written. From the release tag (releases source) or the
   * build's firmware-v* stamp (bundled source). Absent on an unstamped build. */
  version?: string;
  /** Full git commit the image was built from, shown + linked on the flash sheet
   * next to the version. From the release's target commit or the build stamp. */
  commit?: string;
  /** A workshop setup set (debug mode on, settings erased). Such entries live only in
   * FirmwareIndex.workshop, never in `entries`, so nothing picks one by default. */
  workshop?: boolean;
}

/** `/firmware/manifest.json` — what this build bundles, and from where. */
export interface FirmwareIndex {
  /** Git revision the images were built at (short SHA), or null if unstamped. */
  revision: string | null;
  /** ISO build timestamp, or null. */
  builtAt: string | null;
  entries: FirmwareEntry[];
  /** Workshop setup sets (`esp32c6-workshop-<v>.tar`, `esp32p4-workshop-<v>.tar`; bundled
   * ids `esp32c6_workshop`, `esp32p4_workshop`): kept apart from `entries` so the picker,
   * Wi-Fi updates, prefetch and board fallback never see them. Only the owner-only
   * "Workshop setup" option flashes one (boardMatch.workshopEntryFor). */
  workshop?: FirmwareEntry[];
}

/** Bundled (tools/stage_firmware.py) image ids of the workshop sets. */
export const WORKSHOP_IMAGE_IDS: ReadonlySet<string> = new Set(["esp32c6_workshop", "esp32p4_workshop"]);

/** Parse an esptool-style offset ("0x1000" | "4096") to a byte number. */
export function parseOffset(v: unknown): number {
  if (typeof v === "number" && Number.isInteger(v) && v >= 0) return v;
  if (typeof v === "string") {
    const s = v.trim();
    // Strict, non-negative forms only — reject "-0x10", "nope", "" cleanly.
    if (/^0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
    if (/^[0-9]+$/.test(s)) return parseInt(s, 10);
  }
  throw new Error(`invalid flash offset: ${JSON.stringify(v)}`);
}

function str(o: Record<string, unknown>, key: string, fallback?: string): string {
  const v = o[key];
  if (typeof v === "string" && v.length > 0) return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`manifest: missing string field "${key}"`);
}

/** A non-empty string field, or undefined — for optional metadata. */
function optStr(o: Record<string, unknown>, key: string): string | undefined {
  const v = o[key];
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/** Parse a per-image flash.json (throws on anything malformed). */
export function parseFlashManifest(json: unknown): FlashManifest {
  if (typeof json !== "object" || json === null) throw new Error("flash.json: not an object");
  const o = json as Record<string, unknown>;
  const rawImages = o["images"];
  if (!Array.isArray(rawImages) || rawImages.length === 0) {
    throw new Error("flash.json: `images` must be a non-empty array");
  }
  const images: FlashImageSpec[] = rawImages.map((raw, i) => {
    if (typeof raw !== "object" || raw === null) throw new Error(`flash.json: images[${i}] not an object`);
    const im = raw as Record<string, unknown>;
    return { offset: parseOffset(im["offset"]), file: str(im, "file") };
  });
  const out: FlashManifest = {
    chip: str(o, "chip"),
    // mk_flashbundle emits "keep" here by default; tolerate absence.
    flashMode: str(o, "flash_mode", "keep"),
    flashFreq: str(o, "flash_freq", "keep"),
    flashSize: str(o, "flash_size", "keep"),
    images,
  };
  const rev = o["chip_rev"];
  if (typeof rev === "object" && rev !== null) {
    const r = rev as Record<string, unknown>;
    const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined);
    const min = num(r["min"]);
    const max = num(r["max"]);
    if (min !== undefined || max !== undefined) out.chipRev = { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) };
  }
  const ota = o["ota"];
  if (typeof ota === "object" && ota !== null) {
    const t = ota as Record<string, unknown>;
    const rawMig = t["legacy_migration"];
    const mig = typeof rawMig === "object" && rawMig !== null ? (rawMig as Record<string, unknown>) : null;
    const appOffset = parseOffset(t["app_offset"]);
    const pkg = optStr(t, "package");
    out.ota = {
      layout: str(t, "layout", "loader-app-v1"),
      appOffset,
      phase1Below: mig && mig["phase1_below"] !== undefined ? parseOffset(mig["phase1_below"]) : appOffset,
      waitSeconds: mig && typeof mig["wait_seconds"] === "number" ? (mig["wait_seconds"] as number) : 30,
      ...(pkg ? { package: pkg } : {}),
    };
  }
  const ws = o["workshop"];
  if (typeof ws === "object" && ws !== null) {
    const w = ws as Record<string, unknown>;
    const steps = Array.isArray(w["console"]) ? (w["console"] as unknown[]) : [];
    out.workshop = {
      debugMode: w["debug_mode"] === true,
      erasesSettings: w["erases_settings"] === true,
      console: steps.flatMap((c) => {
        const o = c as Record<string, unknown> | null;
        return o && typeof o["send"] === "string" && typeof o["expect"] === "string"
          ? [{ send: o["send"] as string, expect: o["expect"] as string }]
          : [];
      }),
    };
  }
  return out;
}

const FAMILIES: readonly ChipFamily[] = ["esp", "rp2"];

/** Parse the firmware index; returns null (never throws) so a bad/absent index
 * degrades to "no bundled firmware" rather than breaking the device sheet. */
export function parseFirmwareIndex(json: unknown): FirmwareIndex | null {
  try {
    if (typeof json !== "object" || json === null) return null;
    const o = json as Record<string, unknown>;
    const rawEntries = o["entries"];
    if (!Array.isArray(rawEntries)) return null;
    const entries: FirmwareEntry[] = [];
    const workshop: FirmwareEntry[] = [];
    for (const raw of rawEntries) {
      if (typeof raw !== "object" || raw === null) continue;
      const e = raw as Record<string, unknown>;
      const family = e["family"];
      if (typeof family !== "string" || !FAMILIES.includes(family as ChipFamily)) continue;
      const id = str(e, "id");
      // Version/commit stamp the exact build. A single bundled build shares one
      // stamp, so accept it index-level (o) with an optional per-entry override.
      const version = optStr(e, "version") ?? optStr(o, "version");
      const commit = optStr(e, "commit") ?? optStr(o, "commit");
      const isWorkshop = WORKSHOP_IMAGE_IDS.has(id);
      (isWorkshop ? workshop : entries).push({
        id,
        label: str(e, "label", id),
        chip: str(e, "chip"),
        family: family as ChipFamily,
        manifest: str(e, "manifest", "flash.json"),
        ...(version ? { version } : {}),
        ...(commit ? { commit } : {}),
        ...(isWorkshop ? { workshop: true } : {}),
      });
    }
    if (entries.length === 0) return null;
    const revision = o["revision"];
    const builtAt = o["builtAt"];
    return {
      revision: typeof revision === "string" ? revision : null,
      builtAt: typeof builtAt === "string" ? builtAt : null,
      entries,
      ...(workshop.length ? { workshop } : {}),
    };
  } catch {
    return null;
  }
}
