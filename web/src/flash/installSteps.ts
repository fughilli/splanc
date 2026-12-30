/**
 * The order in which an install over USB writes a board, so that no step ever writes over
 * settings that haven't been copied yet (docs/design/ota.md "Migration", #2041).
 *
 * Pure: the serial link is behind `InstallIO`, so web/tests/installSteps.test.ts can run
 * it against a simulated lamp and cut the power at every step.
 */

import type { FlashManifest } from "./manifest";
import {
  hasNamedSuperblock,
  hasOtaLayout,
  LITTLEFS_BLOCK,
  littlefsPartition,
  parsePartitionTable,
  PARTITION_TABLE_LEN,
  PARTITION_TABLE_OFFSET,
  storageBeforeInstall,
  type PartitionEntry,
} from "./partitionTable";

export interface FlashImage {
  offset: number;
  data: Uint8Array;
}

/** What the install needs from the board (connected to its ROM bootloader). */
export interface InstallIO {
  read(offset: number, size: number): Promise<Uint8Array>;
  /** Write the images in the order given. */
  write(images: FlashImage[]): Promise<void>;
  /** Start the updater just written, give it `seconds`, and reconnect to the ROM. */
  runUpdater(seconds: number): Promise<void>;
  log(line: string): void;
}

/** Where the old layout keeps its file system, and where the updater copies it from
 * (firmware/loader/loader_main.cpp kLegacyFsOffset). The app of the new layout covers it. */
export const OLD_STORAGE_OFFSET = 0x310000;
const HEAD_LEN = 2 * LITTLEFS_BLOCK;

/** Thrown before the app is written: the settings are still safe in their old place. */
export class SettingsNotCopiedError extends Error {
  constructor() {
    super(
      "The updater didn't finish moving the board's settings, so the app was NOT written " +
        "(your map and settings are still safe in the old location). Replug the board and flash again.",
    );
    this.name = "SettingsNotCopiedError";
  }
}

/**
 * Whether the updater copied every old file into this storage area. It writes
 * `/lfs/.ota_migrated` last: "legacy=1 copied=N failed=0". (A formatted file system alone
 * proves nothing: the updater formats before it copies.) littlefs keeps a file this short
 * inside its metadata, so the line is there to find in the raw bytes.
 */
export function settingsCopied(area: Uint8Array): boolean {
  if (!hasNamedSuperblock(area)) return false;
  const markers = [...new TextDecoder("latin1").decode(area).matchAll(/legacy=(\d) copied=\d+ failed=(\d+)\n/g)];
  return markers.length > 0 && markers.every((m) => m[1] === "1" && m[2] === "0");
}

async function tryRead(io: InstallIO, offset: number): Promise<Uint8Array | null> {
  try {
    return await io.read(offset, HEAD_LEN);
  } catch {
    return null;
  }
}

/** Is a file system from the old layout still in its old place? */
async function hasOldStorage(io: InstallIO): Promise<boolean> {
  const a = await tryRead(io, OLD_STORAGE_OFFSET);
  const b = await tryRead(io, OLD_STORAGE_OFFSET);
  if (!a || !b || a.length !== HEAD_LEN || b.length !== HEAD_LEN || a.some((v, i) => v !== b[i])) {
    throw new Error("Couldn't check the board for settings to keep; nothing was written. Replug the board and flash again.");
  }
  return hasNamedSuperblock(a);
}

const blank = (area: PartitionEntry): FlashImage => ({
  offset: area.offset,
  data: new Uint8Array(area.size).fill(0xff),
});

/** One pass. What other firmware left in the storage area goes, because the firmware
 * formats only a blank one (#2041); a file system there stays. */
async function writeAll(io: InstallIO, images: FlashImage[], area: PartitionEntry | undefined): Promise<void> {
  const clear =
    area !== undefined &&
    storageBeforeInstall(await tryRead(io, area.offset), await tryRead(io, area.offset)) === "erase";
  if (clear) io.log("No Splanc settings on this board: clearing its storage area.");
  const all = clear ? [blank(area), ...images] : images;
  io.log(`Writing ${all.length} image(s)…`);
  return io.write(all);
}

/** Write a package. Only one with the updater (`manifest.ota`, the ESP32-C6) can meet
 * settings from an old layout. The ESP32-P4's storage never moved, and its live storage
 * is at the very offset of the old C6 one. */
export async function install(io: InstallIO, manifest: FlashManifest, images: FlashImage[]): Promise<void> {
  const ota = manifest.ota;
  const table = images.find((im) => im.offset === PARTITION_TABLE_OFFSET);
  const area = table && littlefsPartition(parsePartitionTable(table.data));
  if (!ota) return writeAll(io, images, area);
  if (!area) throw new Error("This firmware package names no storage area; nothing was written.");

  let newLayout: boolean;
  try {
    newLayout = hasOtaLayout(parsePartitionTable(await io.read(PARTITION_TABLE_OFFSET, PARTITION_TABLE_LEN)));
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new Error(`Couldn't read the board's partition table (${why}); nothing was written.`);
  }

  if (await hasOldStorage(io)) {
    // The app would cover these settings. They are either copied already (an install cut
    // off while it wrote the app), or not, whatever the partition table says (an install
    // cut off before or during the copy).
    if (newLayout && settingsCopied(await io.read(area.offset, area.size))) {
      io.log("Your saved settings were already moved; finishing the install.");
      io.log(`Writing ${images.length} image(s)…`);
      return io.write(images);
    }
    io.log(
      newLayout
        ? "An earlier install stopped before your saved settings were moved: starting that step again."
        : "This board has the old flash layout: moving it to the updatable layout (one time).",
    );
    // The new storage area holds old program code or a part of a copy: clear it, so that
    // the updater starts clean. The source, at OLD_STORAGE_OFFSET, is not touched.
    const first = [blank(area), ...images.filter((im) => im.offset < ota.phase1Below)];
    if (first.some((im) => im.offset + im.data.length > OLD_STORAGE_OFFSET)) {
      throw new Error("This firmware package would write over the board's settings; nothing was written.");
    }
    io.log(`Writing ${first.length} image(s)…`);
    await io.write(first);
    io.log(`Letting the updater move your saved settings (${ota.waitSeconds} s)…`);
    await io.runUpdater(ota.waitSeconds);
    if (!settingsCopied(await io.read(area.offset, area.size))) throw new SettingsNotCopiedError();
    const rest = images.filter((im) => im.offset >= ota.phase1Below);
    io.log(`Writing ${rest.length} image(s)…`);
    return io.write(rest);
  }

  return writeAll(io, images, area);
}
