/**
 * String tables for a player's deferred log records (firmware/player_app/deflog.h;
 * docs/design/device-log.md "Deferred records"). Decoding a record needs the strings of the
 * exact image that logged it, named by its build id ("base:size:crc"). In order:
 *
 *   1. a table on this computer: `$SPLANC_LOG_STRINGS` (files or directories, ":"-separated)
 *      of `.logstrings` files (`tools/logstrings.py table <elf>`) — a development build;
 *   2. the cache (`$SPLANC_CONFIG_DIR/logstrings/`), filled by
 *   3. the firmware release's asset `logstrings-<base>-<size>-<crc>.bin` (released images);
 *   4. the player itself (get_log_strings), one string at a time as records need them.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { REPO } from "./firmware";
import { buildKey, type LogStringsClient } from "../../web/src/net/logRecords";

const MAGIC = Buffer.from("LMLS1\0\0\0", "latin1");
const APP_DESC_BYTES = 256;

/** zlib's CRC-32. */
function crc32(b: Uint8Array): number {
  let c = ~0 >>> 0;
  for (const x of b) {
    c ^= x;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

export class StringTable {
  constructor(
    readonly build: Uint8Array,
    readonly data: Uint8Array,
  ) {}

  get key(): string {
    return buildKey(this.build);
  }

  /** A `.logstrings` file's table, or null if it isn't one (or is corrupt). */
  static parse(raw: Uint8Array): StringTable | null {
    if (raw.length < MAGIC.length + 12 || !Buffer.from(raw.subarray(0, MAGIC.length)).equals(MAGIC)) return null;
    const build = raw.slice(MAGIC.length, MAGIC.length + 12);
    const data = raw.subarray(MAGIC.length + 12);
    const dv = new DataView(build.buffer, build.byteOffset, 12);
    if (dv.getUint32(4, true) !== data.length || dv.getUint32(8, true) !== crc32(data.subarray(APP_DESC_BYTES))) return null;
    return new StringTable(build, data);
  }

  string(off: number): string | undefined {
    if (off >= this.data.length) return undefined;
    let end = this.data.indexOf(0, off);
    if (end < 0) end = this.data.length;
    return new TextDecoder().decode(this.data.subarray(off, end));
  }

  /** As the player would answer get_log_strings. */
  client(): LogStringsClient {
    const build = Buffer.from(this.build).toString("base64");
    return {
      getLogStrings: async (offsets: number[]) => ({
        build,
        strings: offsets.map((o) => {
          const text = this.string(o);
          return text === undefined ? { offset: o, unknown: true } : { offset: o, text };
        }),
      }),
    };
  }
}

function cacheDir(): string {
  return join(process.env["SPLANC_CONFIG_DIR"] ?? join(homedir(), ".config", "splanc"), "logstrings");
}

function fileName(key: string): string {
  return `logstrings-${key.replace(/:/g, "-")}.bin`;
}

/** Local tables ($SPLANC_LOG_STRINGS, then the cache) by build key. */
export function localTables(): Map<string, StringTable> {
  const out = new Map<string, StringTable>();
  const paths = (process.env["SPLANC_LOG_STRINGS"] ?? "").split(":").filter(Boolean);
  paths.push(cacheDir());
  for (const p of paths) {
    if (!existsSync(p)) continue;
    const files = statSync(p).isDirectory() ? readdirSync(p).map((f) => join(p, f)) : [p];
    for (const f of files) {
      try {
        const t = StringTable.parse(readFileSync(f));
        if (t && !out.has(t.key)) out.set(t.key, t);
      } catch {
        /* not readable: skip */
      }
    }
  }
  return out;
}

/** The release's table for this build (cached on success), or null (not a release build,
 * offline, or no such asset). */
export async function releaseTable(
  version: string,
  key: string,
  fetchImpl: typeof fetch = fetch,
): Promise<StringTable | null> {
  const v = version.replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+$/.test(v)) return null;  // a development build (1.19.1-202-g...)
  try {
    const res = await fetchImpl(`https://github.com/${REPO}/releases/download/firmware-v${v}/${fileName(key)}`);
    if (!res.ok) return null;
    const raw = new Uint8Array(await res.arrayBuffer());
    const t = StringTable.parse(raw);
    if (!t || t.key !== key) return null;
    mkdirSync(cacheDir(), { recursive: true });
    writeFileSync(join(cacheDir(), fileName(key)), raw);
    return t;
  } catch {
    return null;
  }
}

/** Where to get this build's strings: a table if there is one, else the player. */
export async function stringsFor(
  key: string,
  version: string,
  player: LogStringsClient,
  fetchImpl: typeof fetch = fetch,
): Promise<{ client: LogStringsClient; source: string }> {
  const local = localTables().get(key);
  if (local) return { client: local.client(), source: "table" };
  const rel = await releaseTable(version, key, fetchImpl);
  if (rel) return { client: rel.client(), source: "release" };
  return { client: player, source: "player" };
}

/** Tests: a table's sha (to compare files). */
export function tableDigest(t: StringTable): string {
  return createHash("sha256").update(t.data).digest("hex").slice(0, 12);
}
