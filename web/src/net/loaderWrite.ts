/**
 * Preparing a lamp's updater (#1989, docs/design/ota.md "While the app writes a new loader").
 * The firmware runs in the lamp's app and is installed by a second, small program, the
 * updater (loader). The app on the lamp can replace that one: it takes a signed loader
 * package block by checked block, while the lamp goes on running. An update is refused with
 * "loader_unproven" while no usable updater is in place; then this comes first.
 *
 * The package is manifest (108 B) ‖ stream; the stream is one record per 4 KB block (the
 * block and a 32-byte hash). Offsets count within the stream, a chunk never spans two
 * records, and nothing is compressed.
 */

import { LOADER_UNPROVEN_TEXT, MANIFEST_LEN, OtaError, parseManifest, timedOut, type OtaDevice } from "./otaUpdate";
import type { OtaStatusFlat } from "./proto";

const BLOCK = 4096;
const HASH = 32;
export const LOADER_RECORD = BLOCK + HASH;
/** Manifest flags: this is a loader; its hash is the head of the block chain. */
const FLAG_LOADER = 1;
const FLAG_CHAIN = 2;
/** This is the published updater to go back to: a lamp takes it unless it has a proven one. */
const FLAG_PUBLISHED = 4;
/** Tries for one block that arrives damaged, and connections in a row that got nowhere. */
const MAX_TRIES = 5;

/** The loader packages of a release: its own, and the previous release's to go back to. */
export interface LoaderPackages {
  loader?: Uint8Array;
  back?: Uint8Array;
}

/** Splits a loader package and checks its shape (the signature is the lamp's to check). */
export function splitLoaderPackage(pkg: Uint8Array): { manifest: Uint8Array; stream: Uint8Array } {
  if (pkg.length <= MANIFEST_LEN) throw new OtaError("bad_package", "The updater's file is too short.");
  const manifest = pkg.slice(0, MANIFEST_LEN);
  const stream = pkg.subarray(MANIFEST_LEN);
  const info = parseManifest(manifest);
  const blocks = Math.ceil(info.size / BLOCK);
  if ((info.flags & FLAG_LOADER) === 0 || (info.flags & FLAG_CHAIN) === 0 || stream.length !== info.size + blocks * HASH) {
    throw new OtaError("bad_package", "The updater's file is damaged.");
  }
  return { manifest, stream };
}

/** Bytes of the chunk at `offset`: never past the end of its record. */
export function loaderChunkLen(offset: number, total: number, maxChunk: number): number {
  const recordEnd = (Math.floor(offset / LOADER_RECORD) + 1) * LOADER_RECORD;
  return Math.min(maxChunk, recordEnd - offset, total - offset);
}

export interface LoaderWriteOptions {
  onProgress?: (sent: number, total: number, lost: boolean) => void;
  /** How long to wait for the lamp after the connection dropped (default 180 s). */
  resumeWaitMs?: number;
  /** Asked before each step: false ends with OtaError "stopped". */
  stillWanted?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
}

/** Writes a loader package; resumes after a dropped connection from what the lamp has. */
export async function writeLoader(dev: OtaDevice, pkg: Uint8Array, opts: LoaderWriteOptions = {}): Promise<void> {
  const { manifest, stream } = splitLoaderPackage(pkg);
  const total = stream.length;
  const take = (st: OtaStatusFlat): OtaStatusFlat => {
    if (st.state === "STATE_FAILED") throw new OtaError(st.error, prepareText(st.error));
    return st;
  };
  let furthest = -1;
  let stuck = 0;
  for (;;) {
    try {
      let st = take(await dev.otaBegin(manifest, false));
      let damaged = 0;
      while (st.state !== "STATE_INSTALLED") {
        if (opts.stillWanted && !opts.stillWanted()) throw new OtaError("stopped", "Stopped.");
        const offset = st.offset;
        if (offset > furthest) {
          furthest = offset;
          stuck = 0;
        }
        opts.onProgress?.(offset, total, false);
        if (offset >= total) throw new OtaError("protocol", "The lamp took everything but didn't say that its updater is ready.");
        const len = loaderChunkLen(offset, total, Math.min(st.maxChunk || 1024, 4096));
        st = take(await dev.otaChunk(offset, stream.slice(offset, offset + len)));
        // Refused, but wanted again: the lamp says from where.
        if (st.error && ++damaged > MAX_TRIES) throw new OtaError(st.error, prepareText(st.error));
        if (!st.error && st.offset % LOADER_RECORD === 0) damaged = 0;
      }
      opts.onProgress?.(total, total, false);
      return;
    } catch (e) {
      if (e instanceof OtaError) throw e;
      if (++stuck > MAX_TRIES) throw new OtaError("link", LOST_TEXT);
      opts.onProgress?.(Math.max(0, furthest), total, true);
      // A connection that stopped answering: go on over a fresh one, so that a late reply
      // isn't taken for the answer to the next request.
      const fresh = timedOut(e) && dev.expectRestart !== undefined;
      if (fresh || !dev.welcome) {
        const back = dev.waitForWelcome(() => true, opts.resumeWaitMs ?? 180_000);
        if (fresh) dev.expectRestart!();
        try {
          await back;
        } catch {
          throw new OtaError("link", LOST_TEXT);
        }
      } else {
        await (opts.sleep ?? pause)(1000);
      }
    }
  }
}

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const LOST_TEXT =
  "The connection to the lamp is gone. The lamp still runs its firmware, and what it has received is kept. Try again to go on from there.";

/** What a refusal while preparing the updater means for the person at the lamp. */
export function prepareText(code: string): string {
  switch (code) {
    case "loader_unproven":
      return LOADER_UNPROVEN_TEXT;
    case "wifi_only":
      return "Connect to this lamp over Wi-Fi to prepare it. Bluetooth is too slow to start this step.";
    case "not_proven":
      return "The lamp isn't ready for this yet. Try again in a minute. If that doesn't help, switch the lamp off and on once and leave it on for a minute.";
    case "needs_starts":
      return "The lamp needs to have started up normally a few times since its last update. Switch it off and on again, then try again.";
    case "loader_failed_here":
      return "This updater didn't start on this lamp, and this firmware file has no other one. The lamp keeps running. Try again with the next firmware version.";
    case "no_marker":
      return "The updater in this firmware file doesn't fit this lamp. The lamp keeps running. Try again with the newest firmware version.";
    default:
      return `The lamp refused this part of the update (code ${code || "unknown"}). It keeps running as it is. Pick a newer version, or tell us the code.`;
  }
}

/** Makes the lamp's updater usable again: the release's updater, or, where that one gave up
 * on this lamp before, the one to go back to. Says which it was: the lamp first checks a new
 * one, but not its own earlier one. "working": it needed neither, a newer one works by now
 * (another phone may have finished it). */
export async function prepareUpdater(dev: OtaDevice, pkgs: LoaderPackages, opts: LoaderWriteOptions = {}): Promise<"new" | "earlier" | "working"> {
  const { loader, back } = pkgs;
  if (!loader && !back) {
    throw new OtaError("no_package", "This firmware file can't prepare the lamp. Pick the newest firmware version.");
  }
  if (loader) {
    try {
      await writeLoader(dev, loader, opts);
      return "new";
    } catch (e) {
      if (!back || !(e instanceof OtaError) || e.code !== "loader_failed_here") throw e;
    }
  }
  try {
    await writeLoader(dev, back!, opts);
    return "earlier";
  } catch (e) {
    // The lamp takes the marked one whenever it has no proven newer one. Refusing an unmarked
    // one says nothing about the updater in place.
    const marked = (parseManifest(splitLoaderPackage(back!).manifest).flags & FLAG_PUBLISHED) !== 0;
    if (marked && e instanceof OtaError && e.code === "no_marker") return "working";
    throw e;
  }
}
