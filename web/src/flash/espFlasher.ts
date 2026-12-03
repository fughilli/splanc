/// <reference types="w3c-web-serial" />
/**
 * ESP-family flasher backend (FUG-60), built on esptool-js — Espressif's own
 * WebSerial port of esptool. We deliberately reuse it rather than reimplement
 * the ROM/stub serial protocol: getting SLIP framing, the RAM stub upload, and
 * the per-chip flash quirks wrong risks bricking a board, and esptool-js is the
 * same engine behind esp-web-tools.
 *
 * The flow mirrors what `bazel run //firmware/player_app:flash_esp32c6` does on
 * a host, so a webapp-commissioned board is byte-identical to a bench-flashed
 * one: connect (retried across USB re-enumeration, see reconnect.ts) → detect
 * the chip from the ROM self-report → write each image at the offsets from
 * flash.json (flash params passed through as "keep", exactly like the
 * esptool_flash rule) → hard-reset into the app.
 *
 * Browser-only (excluded from the node test build): it imports esptool-js and
 * touches WebSerial. The pure manifest/usb/reconnect logic is unit-tested
 * separately.
 */

import { ESPLoader, Transport, UsbJtagSerialReset } from "esptool-js";
import type {
  FlashFreqValues,
  FlashModeValues,
  FlashSizeValues,
  IEspLoaderTerminal,
} from "esptool-js";
import type { Flasher, FlashHooks, FlashOptions, FlashRequest, FlashResult } from "./flasher";
import { detectedBoardLabel, fitProblem, normChip, type DetectedBoard } from "./boardMatch";
import { appResetSequence, connectPlanFor, connectWithReconnect, errMessage, waitForPort } from "./reconnect";
import { runConsoleSteps, type ConsoleIo } from "./consoleSetup";
import { isPolyfillActive } from "./webserial";
import {
  hasLittlefsSuperblock,
  hasOtaLayout,
  littlefsPartition,
  parsePartitionTable,
  PARTITION_TABLE_LEN,
  PARTITION_TABLE_OFFSET,
} from "./partitionTable";

// esptool-js renegotiates the baud only when baudrate !== romBaudrate (115200),
// and that renegotiation CLOSES and REOPENS the port (Transport.disconnect() then
// connect() at the new rate). A real UART bridge (CP210x/CH34x/FTDI) both benefits
// from the faster rate and survives the reopen, so it gets 921600. But the C6's
// native USB-Serial/JTAG (Espressif VID 0x303a) does NOT survive re-claiming its
// USB interface mid-flash — it goes silent right after "Changed" ("No serial data
// received") — and its baud is purely nominal (data moves at USB full speed no
// matter what), so we keep it at romBaudrate to skip the reopen entirely.
const FAST_FLASH_BAUD = 921600;
const ROM_BAUD = 115200;
const ESPRESSIF_NATIVE_USB_VID = 0x303a;

/** Baud to drive the port at: skip esptool-js's close/reopen baud change on the
 * native USB-Serial/JTAG (where it wedges the C6 and buys no speed), keep the
 * fast rate on real UART bridges (where it's a genuine, safe speedup). */
function flashBaud(port: SerialPort): number {
  return port.getInfo().usbVendorId === ESPRESSIF_NATIVE_USB_VID ? ROM_BAUD : FAST_FLASH_BAUD;
}

// esptool-js 0.6.0's ESP32-C6 target copies the C3's SPI_REG_BASE (0x60002000,
// the C6's SPI0 cache controller); the C6's SPI1 flash controller is at
// 0x60003000 (Python esptool's ESP32C6ROM). So its post-stub flash-ID probe poked
// SPI0's command registers and read back 0, printing a bogus "Failed to
// communicate with the flash chip" before a write that then succeeds (the stub
// drives the flash itself). Correct the base before that probe.
const C6_SPI1_REG_BASE = 0x60003000;
const C3_SPI_REG_BASE = 0x60002000;

class Loader extends ESPLoader {
  override async readFlashId(): Promise<number> {
    const chip = this.chip as unknown as { CHIP_NAME?: string; SPI_REG_BASE?: number } | undefined;
    if (chip?.CHIP_NAME === "ESP32-C6" && chip.SPI_REG_BASE === C3_SPI_REG_BASE) {
      chip.SPI_REG_BASE = C6_SPI1_REG_BASE;
    }
    return super.readFlashId();
  }
}

/** esptool-js writes progress fileIndex-relative; make it a whole-job byte bar. */
function overallProgress(req: FlashRequest, hooks: FlashHooks) {
  const sizes = req.images.map((im) => im.data.length);
  const total = sizes.reduce((a, b) => a + b, 0);
  const before = sizes.map((_, i) => sizes.slice(0, i).reduce((a, b) => a + b, 0));
  return (fileIndex: number, written: number): void => {
    hooks.progress({ phase: "Writing", written: (before[fileIndex] ?? 0) + written, total });
  };
}

export function createEspFlasher(): Flasher {
  return {
    family: "esp",
    async flash(port: SerialPort, first: FlashRequest, hooks: FlashHooks, opts: FlashOptions = {}): Promise<FlashResult> {
      const terminal: IEspLoaderTerminal = {
        clean: () => {},
        write: (s) => hooks.log(s),
        writeLine: (s) => hooks.log(s),
      };

      if (flashBaud(port) === ROM_BAUD) {
        hooks.log("Native USB-Serial/JTAG: flashing at 115200 (skipping the baud-change reopen).");
      }

      // The current attempt's transport; a failed attempt's is closed before the
      // next one reopens the (possibly re-enumerated) port.
      let transport: Transport | null = null;
      const closeTransport = async (): Promise<void> => {
        const t = transport;
        transport = null;
        if (!t) return;
        try {
          await t.disconnect();
        } catch {
          /* the port may already be closed by a reset / re-enumeration */
        }
      };

      // Connect + detect the chip from the ROM bootloader (the "self-report"
      // the issue asks for — authoritative over the ambiguous USB VID/PID),
      // retried across the USB drop-off that the reset into the bootloader
      // causes on the native USB-Serial-JTAG.
      const connectRom = () =>
        connectWithReconnect({
          port,
          serial: typeof navigator !== "undefined" && "serial" in navigator ? navigator.serial : null,
          plan: connectPlanFor(port.getInfo(), isPolyfillActive()),
          // reset_only: the USB-JTAG reset into the bootloader, without syncing on
          // the handle it kills (the next step reopens the re-enumerated port).
          reset: async (p) => {
            const t = new Transport(p, false);
            transport = t;
            await t.connect(ROM_BAUD);
            await new UsbJtagSerialReset(t).reset();
          },
          connect: async (p, mode, lost) => {
            const t = new Transport(p, false);
            transport = t;
            t.setDeviceLostCallback(lost);
            // debugLogging routes esptool-js's reset/sync trace ("bootMode:…",
            // "Error at sync …") into the flash log, so a failed connect says
            // why instead of just "Failed to connect with the device".
            const l = new Loader({ transport: t, baudrate: flashBaud(p), terminal, debugLogging: true });
            const detected = await l.main(mode);
            hooks.log(`Detected: ${detected}`);
            return l;
          },
          cleanup: closeTransport,
          log: (s) => hooks.log(s),
          status: (phase) => hooks.progress({ phase, written: 0, total: 1 }),
        });

      try {
        let { port: livePort, session: loader } = await connectRom();

        // What's on the cable: the chip, its image chip id, and (where esptool-js
        // reports it as major * 100 + minor: the ESP32-P4, whose v1.x and v3.x need
        // different images) the silicon revision. Then the image set that fits it:
        // the caller may swap in another, and whatever comes back is checked again
        // here, so nothing built for another board is ever written.
        const chip = loader.chip as unknown as { IMAGE_CHIP_ID?: number; getChipRevision?: (l: ESPLoader) => Promise<number> };
        const board: DetectedBoard = { chipName: loader.chip.CHIP_NAME };
        if (typeof chip.IMAGE_CHIP_ID === "number") board.chipId = chip.IMAGE_CHIP_ID;
        if (normChip(board.chipName) === "esp32p4" && chip.getChipRevision) {
          try {
            board.revision = await chip.getChipRevision(loader);
          } catch {
            /* unreadable: the chip checks still apply */
          }
        }
        hooks.log(`Board: ${detectedBoardLabel(board)}`);
        const req = opts.resolve ? await opts.resolve(board, first) : first;
        const misfit = fitProblem(req, board);
        if (misfit) throw new Error(`${misfit} Nothing was written to the board.`);

        const chipDescription = await loader.chip.getChipDescription(loader);
        let mac: string | undefined;
        try {
          mac = await loader.chip.readMac(loader);
        } catch {
          /* MAC read is best-effort; not fatal to flashing */
        }

        const write = async (images: FlashRequest["images"]): Promise<void> => {
          hooks.log(`Writing ${images.length} image(s)…`);
          await loader.writeFlash({
            fileArray: images.map((im) => ({ data: im.data, address: im.offset })),
            // Pass the manifest's params straight through. "keep" leaves each
            // image header's stamped mode/freq/size intact — matching the Bazel
            // esptool_flash defaults, so the webapp writes the same bytes.
            flashMode: req.manifest.flashMode as FlashModeValues,
            flashFreq: req.manifest.flashFreq as FlashFreqValues,
            flashSize: req.manifest.flashSize as FlashSizeValues,
            eraseAll: false,
            compress: true,
            reportProgress: overallProgress({ ...req, images }, hooks),
          });
        };

        // An OTA-layout bundle onto a board that still has the legacy layout: the
        // one-time migration (docs/design/ota.md "Migration"). The app slot now
        // covers where littlefs used to live, so write everything BELOW it first,
        // let the new loader boot and copy littlefs (maps, the TLS identity) to its
        // new home, check it did, and only then write the app.
        // A workshop set is the release images (saved settings kept), so it migrates a
        // legacy board like any OTA bundle; its settings go in over the console after.
        const ota = req.manifest.ota;
        if (req.manifest.workshop) hooks.log("Workshop setup: writing the firmware (saved settings are kept), then turning debug mode on.");
        let legacy = false;
        if (ota) {
          try {
            const table = await loader.readFlash(PARTITION_TABLE_OFFSET, PARTITION_TABLE_LEN);
            legacy = !hasOtaLayout(parsePartitionTable(table));
          } catch (err) {
            throw new Error(`Couldn't read the board's partition table (${errMessage(err)}); nothing was written.`);
          }
        }
        if (ota && legacy) {
          const phase1 = req.images.filter((im) => im.offset < ota.phase1Below);
          const phase2 = req.images.filter((im) => im.offset >= ota.phase1Below);
          hooks.log("This board has the old flash layout: moving it to the updatable layout (one time).");
          await write(phase1);
          hooks.log(`Letting the updater move your saved settings (${ota.waitSeconds} s)…`);
          try {
            await loader.after("custom_reset", undefined, appResetSequence(livePort.getInfo()));
          } catch {
            /* the port drops as the board reboots — expected */
          }
          await closeTransport();
          for (let t = ota.waitSeconds; t > 0; t--) {
            hooks.progress({ phase: `Moving settings (${t} s)`, written: ota.waitSeconds - t, total: ota.waitSeconds });
            await new Promise((r) => setTimeout(r, 1000));
          }
          ({ port: livePort, session: loader } = await connectRom());
          const lfs = littlefsPartition(
            parsePartitionTable(await loader.readFlash(PARTITION_TABLE_OFFSET, PARTITION_TABLE_LEN)),
          );
          const head = lfs ? await loader.readFlash(lfs.offset, 8192) : new Uint8Array();
          if (!hasLittlefsSuperblock(head)) {
            throw new Error(
              "The updater didn't finish moving the board's settings, so the app was NOT written " +
                "(your map and settings are still safe in the old location). Replug the board and flash again.",
            );
          }
          await write(phase2);
        } else {
          await write(req.images);
        }

        // Everything is written and MD5-verified by now; the reset only boots
        // the app. A real EN pulse (esptool-js's "hard_reset" never asserts it),
        // and on the native USB-Serial-JTAG the chip reset drops the USB device,
        // so the port going away mid-reset is the expected outcome, not a failure.
        hooks.log("Resetting into the application…");
        try {
          await loader.after("custom_reset", undefined, appResetSequence(livePort.getInfo()));
        } catch (err) {
          hooks.log(`Port closed during the reset (expected — the board is rebooting): ${errMessage(err)}`);
        }
        const steps = req.manifest.workshop?.console ?? [];
        if (steps.length > 0) {
          await closeTransport();
          await consoleSetup(livePort, steps, hooks);
        }
        return { chipDescription, entry: req.entry, ...(mac ? { mac } : {}) };
      } finally {
        await closeTransport();
      }
    },
  };
}

/** The workshop's console steps (consoleSetup.ts) on the freshly flashed board: the port
 * found again (the native USB-Serial-JTAG re-enumerates on reset), opened at 115200 with
 * DTR and RTS released (both low = run, on the USB-JTAG and on a UART bridge's
 * auto-reset), the steps typed and confirmed, the port closed. */
async function consoleSetup(original: SerialPort, steps: NonNullable<FlashRequest["manifest"]["workshop"]>["console"], hooks: FlashHooks): Promise<void> {
  const serial = typeof navigator !== "undefined" && "serial" in navigator ? navigator.serial : null;
  const port = await waitForPort(serial, original);
  if (!port) throw new Error("The board didn't come back on USB after flashing, so debug mode was NOT turned on. Replug it and run Workshop setup again.");
  await port.open({ baudRate: 115200 });
  try {
    await port.setSignals({ dataTerminalReady: false, requestToSend: false });
  } catch {
    /* not every transport has the lines */
  }
  const reader = port.readable!.getReader();
  const writer = port.writable!.getWriter();
  const dec = new TextDecoder();
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  const io: ConsoleIo = {
    async read(timeoutMs) {
      pending ??= reader.read();
      const r = await Promise.race([pending, new Promise<null>((res) => setTimeout(() => res(null), timeoutMs))]);
      if (r === null) return null;
      pending = null;
      return r.value ? dec.decode(r.value, { stream: true }) : null;
    },
    async write(text) {
      await writer.write(new TextEncoder().encode(text));
    },
  };
  try {
    await runConsoleSteps(io, steps, (l) => hooks.log(l));
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* closing anyway */
    }
    reader.releaseLock();
    writer.releaseLock();
    try {
      await port.close();
    } catch {
      /* already gone */
    }
  }
}
