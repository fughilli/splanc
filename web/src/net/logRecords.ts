/**
 * Deferred log records (firmware/player_app/deflog.h; docs/design/device-log.md "Deferred
 * records"): a lamp keeps its log as records — a printf format string's offset into its
 * image's read-only data plus the raw arguments — and the app formats them. The strings
 * come from the lamp (get_log_strings), cached per image build (the build id the records
 * came with) so a lamp's strings are asked for once.
 *
 * Record layout (all varints LEB128):
 *   u8 len (the whole record) | u8 kind (0 fmt, 1 text) | uvarint t_ms |
 *   fmt:  uvarint fmt offset, then per conversion: '*' zigzag; d i zigzag; u x X o c p
 *         uvarint; s uvarint h (h&1: offset h>>1, else h>>1 inline bytes); floats 8-byte LE
 *   text: raw bytes
 *
 * Formatting follows C's printf; one known difference: an exactly-representable tie
 * (0.125 as %.2f) rounds up here, to even in C.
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

class In {
  i: number;
  constructor(
    readonly b: Uint8Array,
    at: number,
    readonly end: number,
  ) {
    this.i = at;
  }
  uv(): bigint {
    let v = 0n;
    let s = 0n;
    for (;;) {
      if (this.i >= this.end) throw new Error("truncated");
      const x = this.b[this.i++]!;
      v |= BigInt(x & 0x7f) << s;
      if (!(x & 0x80)) return v;
      s += 7n;
    }
  }
  sv(): bigint {
    const u = this.uv();
    return (u >> 1n) ^ -(u & 1n);
  }
  f64(): number {
    if (this.i + 8 > this.end) throw new Error("truncated");
    const v = new DataView(this.b.buffer, this.b.byteOffset + this.i, 8).getFloat64(0, true);
    this.i += 8;
    return v;
  }
}

/** A string the lookup doesn't have yet. */
export class MissingString extends Error {
  constructor(readonly offset: number) {
    super(`string @${offset}`);
  }
}

const SPEC = /%([-+ #0]*)(\*|\d+)?(?:\.(\*|\d*))?(hh|h|ll|l|z|j|t|L)?([diouxXcspfFeEgGaA%])/g;

function pad(pre: string, body: string, width: number | null, flags: string, zeroOk: boolean): string {
  const n = (width ?? 0) - pre.length - body.length;
  if (n <= 0) return pre + body;
  if (flags.includes("-")) return pre + body + " ".repeat(n);
  if (flags.includes("0") && zeroOk) return pre + "0".repeat(n) + body;
  return " ".repeat(n) + pre + body;
}

function fmtInt(conv: string, flags: string, width: number | null, prec: number | null, v: bigint): string {
  const neg = v < 0n;
  const mag = neg ? -v : v;
  const base = conv === "x" || conv === "X" || conv === "p" ? 16 : conv === "o" ? 8 : 10;
  let digits = mag === 0n && prec === 0 ? "" : mag.toString(base);
  if (conv === "X") digits = digits.toUpperCase();
  if (prec !== null && digits.length < prec) digits = "0".repeat(prec - digits.length) + digits;
  if (conv === "o" && flags.includes("#") && !digits.startsWith("0")) digits = "0" + digits;
  let pre = "";
  if (conv === "d" || conv === "i") pre = neg ? "-" : flags.includes("+") ? "+" : flags.includes(" ") ? " " : "";
  else if (conv === "p" || (flags.includes("#") && mag !== 0n && (conv === "x" || conv === "X"))) pre = conv === "X" ? "0X" : "0x";
  return pad(pre, digits, width, flags, prec === null);
}

/** C's %e body ("1.50e+03"), from JS's ("1.50e+3"). */
function expC(x: number, p: number): string {
  const s = x.toExponential(Math.min(p, 100));
  const m = /^(.*)e([+-])(\d+)$/.exec(s)!;
  return `${m[1]}e${m[2]}${m[3]!.padStart(2, "0")}`;
}

function fmtFloat(conv: string, flags: string, width: number | null, prec: number | null, x: number): string {
  if (conv === "a" || conv === "A") conv = conv === "A" ? "E" : "e";
  const upper = conv === conv.toUpperCase();
  const neg = x < 0 || Object.is(x, -0);
  const sign = neg ? "-" : flags.includes("+") ? "+" : flags.includes(" ") ? " " : "";
  x = Math.abs(x);
  if (!Number.isFinite(x)) {
    const t = Number.isNaN(x) ? "nan" : "inf";
    return pad(sign, upper ? t.toUpperCase() : t, width, flags, false);
  }
  const p = prec ?? 6;
  const lc = conv.toLowerCase();
  const hash = flags.includes("#");
  let body: string;
  if (lc === "f") {
    body = x < 1e21 ? x.toFixed(Math.min(p, 100)) : expC(x, p);
    if (hash && p === 0) body += ".";
  } else if (lc === "e") {
    body = expC(x, p);
    if (hash && p === 0) body = body.replace("e", ".e");
  } else {
    const P = p === 0 ? 1 : p;
    const X = x === 0 ? 0 : Number(/e([+-]\d+)$/.exec(x.toExponential(P - 1))![1]);
    body = P > X && X >= -4 ? x.toFixed(P - 1 - X) : expC(x, P - 1);
    if (!hash) {
      // Strip trailing zeros of the fraction (and a bare point).
      body = body.replace(/(\.\d*?)0+(e|$)/, "$1$2").replace(/\.(e|$)/, "$1");
    } else if (!body.includes(".")) {
      body = body.replace(/(e|$)/, ".$1");
    }
  }
  if (upper) body = body.toUpperCase();
  return pad(sign, body, width, flags, true);
}

export interface Rendered {
  tMs: number;
  text: string;
}

const utf8 = new TextDecoder();

/**
 * Render one record (rec[at..at+rec[at])). `lookup`: a string of the image by offset, or
 * undefined (then it throws {@link MissingString}).
 */
export function renderRecord(b: Uint8Array, at: number, lookup: (off: number) => string | undefined): Rendered {
  const n = b[at]!;
  const end = at + n;
  if (n < 3 || end > b.length) throw new Error("bad record");
  const kind = b[at + 1]!;
  const r = new In(b, at + 2, end);
  const tMs = Number(r.uv());
  if (kind === KIND_TEXT) return { tMs, text: utf8.decode(b.subarray(r.i, end)) };
  if (kind !== KIND_FMT) throw new Error("bad record kind");
  const fo = Number(r.uv());
  const fmt = lookup(fo);
  if (fmt === undefined) throw new MissingString(fo);
  let out = "";
  let pos = 0;
  for (const m of fmt.matchAll(SPEC)) {
    out += fmt.slice(pos, m.index);
    pos = m.index! + m[0].length;
    let flags = m[1] ?? "";
    const conv = m[5]!;
    if (conv === "%") {
      out += "%";
      continue;
    }
    let width: number | null = null;
    let prec: number | null = null;
    if (m[2] === "*") {
      width = Number(r.sv());
      if (width < 0) {
        flags += "-";
        width = -width;
      }
    } else if (m[2]) width = Number(m[2]);
    if (m[3] === "*") {
      prec = Number(r.sv());
      if (prec < 0) prec = null;
    } else if (m[3] !== undefined) prec = Number(m[3] || "0");
    if (conv === "d" || conv === "i") out += fmtInt(conv, flags, width, prec, r.sv());
    else if ("uxXop".includes(conv)) out += fmtInt(conv, flags, width, prec, r.uv());
    else if (conv === "c") out += pad("", String.fromCharCode(Number(r.uv())), width, flags, false);
    else if (conv === "s") {
      const h = r.uv();
      let s: string;
      if (h & 1n) {
        const off = Number(h >> 1n);
        const t = lookup(off);
        if (t === undefined) throw new MissingString(off);
        s = t;
      } else {
        const k = Number(h >> 1n);
        if (r.i + k > end) throw new Error("truncated");
        s = utf8.decode(b.subarray(r.i, r.i + k));
        r.i += k;
      }
      if (prec !== null) s = s.slice(0, prec);
      out += pad("", s, width, flags, false);
    } else out += fmtFloat(conv, flags, width, prec, r.f64());
  }
  return { tMs, text: out + fmt.slice(pos) };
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
