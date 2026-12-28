/**
 * Deferred log records (firmware/player_app/deflog.h; docs/design/device-log.md "Deferred
 * records"): a lamp keeps its log as records — a printf format string's offset into its
 * image's read-only data plus the raw arguments — and the app formats them. The strings
 * come from the lamp (get_log_strings), cached per image build (the build id the records
 * came with) so a lamp's strings are asked for once.
 *
 * Rendering is the ONE decoder, //shared/deflog (Rust, the same code the device and the
 * rigs run), compiled to wasm (../gen/deflog_wasm.ts; the C ABI of
 * shared/deflog/include/deflog_abi.h): text exactly as C's printf prints it. The module is
 * imported lazily, the first time records are decoded ({@link deflogReady});
 * {@link decodeLogRecords} awaits it.
 */

export const KIND_FMT = 0;
export const KIND_TEXT = 1;

/** The build id (base64 or bytes, 12 bytes) as a cache key: "base:size:crc". */
export function buildKey(build: Uint8Array): string {
  if (build.length !== 12) return "";
  const dv = new DataView(build.buffer, build.byteOffset, 12);
  const hex = (v: number): string => v.toString(16).padStart(8, "0");
  return `${hex(dv.getUint32(0, true))}:${dv.getUint32(4, true)}:${hex(dv.getUint32(8, true))}`;
}

/** A string the lookup doesn't have yet. */
export class MissingString extends Error {
  constructor(readonly offset: number) {
    super(`string @${offset}`);
  }
}

/** The wasm module's exports (shared/deflog/abi/deflog_abi.rs, the renderer part). */
interface DeflogExports {
  memory: WebAssembly.Memory;
  deflog_alloc(n: number): number;
  deflog_free(p: number, n: number): void;
  deflog_renderer_new(): number;
  deflog_renderer_clear(r: number): void;
  deflog_renderer_put(r: number, off: bigint, s: number, n: number): void;
  deflog_renderer_render(r: number, rec: number, n: number): number;
  deflog_renderer_text(r: number, n: number): number;
  deflog_renderer_t_ms(r: number): bigint;
  deflog_renderer_missing(r: number): bigint;
}

let deflog: { x: DeflogExports; r: number; np: number } | null = null;
let loading: Promise<void> | null = null;

/** Resolves once records can be rendered (loads the decoder's wasm chunk, once). */
export function deflogReady(): Promise<void> {
  if (deflog) return Promise.resolve();
  loading ??= import("../gen/deflog_wasm")
    .then(async ({ DEFLOG_WASM_BASE64 }) => {
      const bin = atob(DEFLOG_WASM_BASE64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const { instance } = await WebAssembly.instantiate(bytes as BufferSource, {});
      const x = instance.exports as unknown as DeflogExports;
      deflog = { x, r: x.deflog_renderer_new(), np: x.deflog_alloc(4) };
    })
    .catch((e: unknown) => {
      loading = null; // a failed chunk load: try again next time
      throw e;
    });
  return loading;
}

export interface Rendered {
  tMs: number;
  text: string;
}

const utf8 = new TextDecoder();
const utf8enc = new TextEncoder();

/** Bytes into the module's memory (the caller frees them). */
function copyIn(x: DeflogExports, b: Uint8Array): number {
  const p = x.deflog_alloc(b.length);
  new Uint8Array(x.memory.buffer, p, b.length).set(b);
  return p;
}

const RENDER_ERRORS: Record<number, string> = { 2: "bad record", 3: "truncated", 4: "bad conversion" };

/**
 * Render one record (rec[at..at+rec[at])). `lookup`: a string of the image by offset, or
 * undefined (then it throws {@link MissingString}). Needs {@link deflogReady}.
 */
export function renderRecord(b: Uint8Array, at: number, lookup: (off: number) => string | undefined): Rendered {
  if (!deflog) throw new Error("the log decoder isn't loaded: await deflogReady() first");
  const { x, r, np } = deflog;
  const n = b[at]!;
  if (n < 3 || at + n > b.length) throw new Error("bad record");
  x.deflog_renderer_clear(r);
  const rec = copyIn(x, b.subarray(at, at + n));
  try {
    for (let tries = 0; tries < 256; tries++) {
      const st = x.deflog_renderer_render(r, rec, n);
      if (st === 0) {
        const tp = x.deflog_renderer_text(r, np);
        const len = new DataView(x.memory.buffer).getUint32(np, true);
        return { tMs: Number(x.deflog_renderer_t_ms(r)), text: utf8.decode(new Uint8Array(x.memory.buffer, tp, len).slice()) };
      }
      if (st !== 1) throw new Error(RENDER_ERRORS[st] ?? "bad record");
      const off = Number(x.deflog_renderer_missing(r));
      const s = lookup(off);
      if (s === undefined) throw new MissingString(off);
      const sb = utf8enc.encode(s);
      const sp = copyIn(x, sb);
      x.deflog_renderer_put(r, BigInt(off), sp, sb.length);
      x.deflog_free(sp, sb.length);
    }
    throw new Error("bad record");
  } finally {
    x.deflog_free(rec, n);
  }
}

/** Every record in `data` (whole records, as a DEVICE_LOG_RECORDS page gives them). */
export function* records(data: Uint8Array): Generator<number> {
  for (let at = 0; at < data.length; ) {
    const n = data[at]!;
    if (n < 3 || at + n > data.length) return;
    yield at;
    at += n;
  }
}

/** Where a lamp's strings come from (LedMapperClient.getLogStrings). */
export interface LogStringsClient {
  getLogStrings(offsets: number[], timeoutMs?: number): Promise<{ build?: string; strings?: { offset?: number; text?: string; unknown?: boolean }[]; error?: string }>;
}

const MAX_PER_ASK = 32;
const STORE_PREFIX = "splanc.logstrings.";
const caches = new Map<string, Map<number, string>>();

function cacheFor(key: string): Map<number, string> {
  let c = caches.get(key);
  if (!c) {
    c = new Map();
    try {
      const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORE_PREFIX + key) : null;
      if (raw) for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, string>)) c.set(Number(k), v);
    } catch {
      /* no storage: memory only */
    }
    caches.set(key, c);
  }
  return c;
}

function persist(key: string, c: Map<number, string>): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(STORE_PREFIX + key, JSON.stringify(Object.fromEntries(c)));
  } catch {
    /* full: memory only */
  }
}

function b64bytes(s: string | undefined): Uint8Array {
  if (!s) return new Uint8Array(0);
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class LogDecodeError extends Error {}

/**
 * The records in `data` as log text, asking `client` for the strings no cache has. `build`:
 * the page's DeviceLog.build. Throws {@link LogDecodeError} when the strings the lamp sends
 * are for another image (a P4 behind its front end) or it can't send them.
 */
export async function decodeLogRecords(
  data: Uint8Array,
  build: Uint8Array,
  client: LogStringsClient,
  opts: { maxAsks?: number } = {},
): Promise<string> {
  const key = buildKey(build);
  if (!key) throw new LogDecodeError("no build id with the records");
  await deflogReady();
  const cache = cacheFor(key);
  const lookup = (off: number): string | undefined => cache.get(off);
  let asks = 0;
  for (;;) {
    const missing = new Set<number>();
    const lines: string[] = [];
    for (const at of records(data)) {
      // Find every missing string of a record (a record can name several).
      for (let tries = 0; tries < 16; tries++) {
        try {
          lines.push(renderRecord(data, at, (o) => (missing.has(o) ? "" : lookup(o))).text);
          break;
        } catch (e) {
          if (!(e instanceof MissingString)) {
            lines.push("<?record>\n");
            break;
          }
          missing.add(e.offset);
        }
      }
    }
    if (missing.size === 0) return lines.join("");
    if (asks >= (opts.maxAsks ?? 64)) {
      // Give up asking: render with placeholders.
      return [...records(data)]
        .map((at) => {
          try {
            return renderRecord(data, at, (o) => lookup(o) ?? `<?@${o}>`).text;
          } catch {
            return "<?record>\n";
          }
        })
        .join("");
    }
    const want = [...missing];
    for (let i = 0; i < want.length; i += MAX_PER_ASK) {
      asks++;
      const r = await client.getLogStrings(want.slice(i, i + MAX_PER_ASK));
      if (r.error) throw new LogDecodeError(r.error);
      if (buildKey(b64bytes(r.build)) !== key) throw new LogDecodeError("the lamp's strings are for another image");
      for (const s of r.strings ?? []) cache.set(s.offset ?? 0, s.unknown ? `<?@${s.offset ?? 0}>` : (s.text ?? ""));
    }
    persist(key, cache);
  }
}

/** Tests: forget the cached strings. */
export function clearLogStringCaches(): void {
  caches.clear();
}
