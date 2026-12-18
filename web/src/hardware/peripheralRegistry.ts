/**
 * The splanc peripheral registry (peripherals/README.md): known modules with a reference
 * driver each. The data is peripherals/*\/peripheral.json, generated into
 * peripheralRegistry.gen.ts; this module is the lookup and the driver templating the
 * agent (find_peripheral, deploy_peripheral_driver, flash_peripheral) and the app share.
 */
import { FLASHERS, PERIPHERAL_REGISTRY } from "./peripheralRegistry.gen";

export interface PeripheralIdentify {
  /** Register to read. */
  reg: number;
  /** Bytes (1 or 2, big-endian). */
  width: 1 | 2;
  /** The value a genuine part returns. */
  value: number;
}

export interface PeripheralManifest {
  id: string;
  name: string;
  vendor: string;
  summary: string;
  bus: "i2c" | "usb";
  connector?: string;
  supply_v?: number;
  i2c?: {
    addresses: number[];
    default_address: number;
    address_note?: string;
    max_hz?: number;
    pullups?: string;
    identify?: PeripheralIdentify;
    /** Soldering-free re-addressing (set_peripheral_address): write the new address to
     * `new_address_reg`, then `set_command` to `command_reg`; `clear_command` reverts to
     * the hardware-selected address. Needs `version_reg` >= `version_min`. */
    commissioning?: {
      new_address_reg: number;
      command_reg: number;
      set_command: number;
      clear_command: number;
      addresses: number[];
      min_firmware?: string;
      version_reg?: number;
      version_min?: number;
    };
  };
  usb?: { vid: number; pid: number };
  driver: {
    source: string;
    poll_interval_ms?: number;
    config?: Record<string, { from?: string; doc?: string }>;
    exports?: { name: string; kind: string; doc?: string }[];
  };
  registers?: string;
  firmware?: {
    mcu: string;
    version: string;
    source?: string;
    bazel_target?: string;
    image?: string;
    flash?: {
      method: "updi";
      driver: string;
      signature?: number;
      page_bytes?: number;
      pads?: string;
      warning?: string;
      /** FUSE.BOOTEND to set over UPDI (the image carries a bootloader). */
      bootend?: number;
      note?: string;
    };
    /** Field updates over the module's own bus (no probe): the bootloader protocol. */
    dfu?: {
      method: "i2c";
      driver: string;
      bazel_target?: string;
      image?: string;
      /** Where the app image is linked (the blob starts there). */
      app_start: number;
      bootloader_who?: number;
      bootloader?: string;
    };
  };
  hardware?: { revision?: string; source?: string; files?: string };
  status: "untested" | "bench-tested" | "verified";
  maintainers?: string[];
}

export interface PeripheralRegistryEntry {
  manifest: PeripheralManifest;
  /** The reference driver's source, with its `cfg_*` defaults. */
  driverSource: string;
  /** The entry's directory in the splanc repository. */
  path: string;
}

export const PERIPHERALS: readonly PeripheralRegistryEntry[] = PERIPHERAL_REGISTRY;

/** The flasher driver for a firmware.flash.method ("updi"), or undefined. */
export function flasherSource(method: string): string | undefined {
  return FLASHERS[method];
}

/** The entry with this id, or undefined. */
export function peripheralById(id: string): PeripheralRegistryEntry | undefined {
  const key = id.trim().toLowerCase();
  return PERIPHERALS.find((p) => p.manifest.id === key);
}

/** Entries that can answer on this 7-bit I2C address. */
export function peripheralsAtAddress(address: number): PeripheralRegistryEntry[] {
  return PERIPHERALS.filter((p) => p.manifest.bus === "i2c" && p.manifest.i2c?.addresses.includes(address));
}

/** Entries for a USB VID:PID. */
export function peripheralsForUsb(vid: number, pid: number): PeripheralRegistryEntry[] {
  return PERIPHERALS.filter((p) => p.manifest.usb?.vid === vid && p.manifest.usb?.pid === pid);
}

/** Free-text search over id, name, vendor and summary (every word must match). */
export function searchPeripherals(query: string): PeripheralRegistryEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return PERIPHERALS.filter((p) => {
    const m = p.manifest;
    const hay = `${m.id} ${m.name} ${m.vendor} ${m.summary} ${m.connector ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

const CFG_RE = /^(\s*int\s+(cfg_[a-z0-9_]+)\s*\(\s*\)\s*\{\s*return\s+)(-?\d+)(\s*;\s*\})/gm;

/** The `cfg_*` settings a driver source declares, with their current values. */
export function driverSettings(source: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of source.matchAll(CFG_RE)) out[m[2]!] = Number(m[3]);
  return out;
}

/**
 * The driver source with `cfg_*` settings replaced (peripherals/README.md). Unknown names
 * and non-integer values throw, so a typo never deploys the default silently.
 */
export function instantiateDriver(source: string, values: Record<string, number>): string {
  const known = driverSettings(source);
  for (const [k, v] of Object.entries(values)) {
    if (!(k in known)) throw new Error(`the driver has no setting ${k} (it has: ${Object.keys(known).join(", ") || "none"})`);
    if (!Number.isInteger(v)) throw new Error(`${k} must be an integer, got ${v}`);
  }
  return source.replace(CFG_RE, (all, head: string, name: string, _v: string, tail: string) =>
    name in values ? `${head}${values[name]}${tail}` : all,
  );
}

/** The settings for an entry's driver at an I2C address (fills every `from: "address"`). */
export function driverConfigFor(entry: PeripheralRegistryEntry, address?: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, c] of Object.entries(entry.manifest.driver.config ?? {})) {
    if (c.from === "address" && address !== undefined) out[k] = address;
  }
  return out;
}

/**
 * A flash image from Intel HEX or raw binary bytes: raw bytes from address 0, gaps 0xFF.
 * Only data records (00) and EOF (01) are accepted, with checksums verified, and the image
 * must start at address 0 and fit `maxBytes`.
 */
export function flashImage(file: Uint8Array, maxBytes: number): Uint8Array {
  const text = new TextDecoder().decode(file.subarray(0, Math.min(file.length, 16)));
  if (!text.trimStart().startsWith(":")) {
    if (file.length > maxBytes) throw new Error(`the image is ${file.length} bytes; the flash holds ${maxBytes}`);
    return file;
  }
  const out = new Uint8Array(maxBytes).fill(0xff);
  let top = 0;
  let base = 0;
  for (const raw of new TextDecoder().decode(file).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (!/^:[0-9a-fA-F]+$/.test(line) || line.length % 2 === 0) throw new Error(`bad HEX line: ${line}`);
    const b = Uint8Array.from(line.slice(1).match(/../g)!.map((h) => parseInt(h, 16)));
    const n = b[0]!;
    if (b.length !== n + 5) throw new Error(`bad HEX record length: ${line}`);
    if (b.reduce((s, x) => (s + x) & 0xff, 0) !== 0) throw new Error(`bad HEX checksum: ${line}`);
    const addr = (b[1]! << 8) | b[2]!;
    const type = b[3]!;
    if (type === 0x01) break;
    if (type === 0x02) {
      base = ((b[4]! << 8) | b[5]!) << 4;
      continue;
    }
    if (type === 0x04) {
      base = ((b[4]! << 8) | b[5]!) << 16;
      continue;
    }
    if (type !== 0x00) continue; // start-address records
    const at = base + addr;
    if (at + n > maxBytes) throw new Error(`HEX data at 0x${at.toString(16)} is past the ${maxBytes}-byte flash`);
    out.set(b.subarray(4, 4 + n), at);
    top = Math.max(top, at + n);
  }
  if (top === 0) throw new Error("the HEX file has no data");
  return out.subarray(0, top);
}
