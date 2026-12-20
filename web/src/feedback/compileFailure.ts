/**
 * FX compile failures after an AGENT edit, logged for the developer feedback
 * ingest (docs/design/agent-feedback.md, "Compile failures after agent edits").
 *
 * Agents assume the effect language is "GLSL-like" and reach for constructs it
 * lacks (ternaries, `else if`, GLSL builtins…). Each such failure, the
 * construct that caused it and what it cost the agent to recover tells us which
 * footgun to remove next. Pure: no DOM, storage or network (the app and the
 * agent inject them), so the app, the MCP hub and the tests share it.
 *
 * - {@link classifyCompileError} turns a compiler diagnostic into a normalized
 *   signature (`unsupported:ternary`, `unknown_fn:fract2`) so similar failures
 *   aggregate.
 * - {@link snippetWindow} cuts the minimal masked context: at most three lines
 *   around the error, comments and string contents removed, then redacted.
 * - {@link CompileFailureTracker} watches the compiles of one agent surface:
 *   records a failure only when the edit came from an agent (never human
 *   typing), resolves whether the agent's NEXT attempt fixed it and how many
 *   attempts it took, and batches resolved failures by signature (one report
 *   per interval, a daily cap on examples per signature) so a looping agent
 *   can't spam the ingest.
 * - {@link buildCompileFailureReport} makes the batch a `splanc-agent-feedback/1`
 *   report (reason `fx_compile_failure`, section `compile`) for the existing
 *   outbox (feedbackQueue.ts) and intake.
 * - {@link rankCompileFailures} is the triage view: signatures ranked by the
 *   agent-retry cost they caused.
 *
 * Privacy (owner decision D-867: opt-in): "off" is the default. Off sends
 * nothing; it only keeps per-signature counts and the retry outcomes on the
 * device (no snippet, no program), so the app can offer the first-failure
 * bubble and a later opt-in sends counts. "minimal" (the user opted in) sends
 * signatures, metadata and the masked snippet; "full" adds the failing program
 * and, in the app, the conversation. Snippets are only ever taken from
 * failures recorded while the user had opted in.
 */

import {
  FEEDBACK_LIMITS,
  TRACE_SCHEMA,
  errorClass,
  feedbackSignature,
  redactor,
  type FeedbackReport,
  type FeedbackSectionId,
  type FeedbackSignal,
  type FeedbackSurface,
} from "./agentTrace";
import type { KeyValue } from "./feedbackQueue";

/** off: nothing is sent (counts stay on the device). minimal: signatures,
 * metadata, a masked snippet. full: also the failing program and (app) the
 * conversation. */
export type CompileTelemetryMode = "off" | "minimal" | "full";
export const COMPILE_TELEMETRY_MODES: readonly CompileTelemetryMode[] = ["off", "minimal", "full"];

/**
 * The shipped default, used until the user picks one: off. Automatic reports
 * are opt-in (owner decision D-867), in the app (Settings ▸ AI) and on the
 * agent (`splanc-agent telemetry minimal|full`).
 */
export const COMPILE_TELEMETRY_DEFAULT: CompileTelemetryMode = "off";

export function parseTelemetryMode(v: unknown): CompileTelemetryMode | null {
  const s = String(v ?? "").trim().toLowerCase();
  if (s === "off" || s === "0" || s === "false" || s === "no") return "off";
  if (s === "minimal" || s === "on" || s === "1" || s === "true" || s === "yes") return "minimal";
  if (s === "full") return "full";
  return null;
}

/** Which agent produced the edit. */
export type AgentPath = "web-editor" | "web-acid" | "mcp" | "cli" | "bridge";

export const COMPILE_FAILURE_REASON = "fx_compile_failure" as const;
/** The report's signal.tool: every compile-failure report groups under it. */
export const COMPILE_SIGNAL_TOOL = "fx_compile";

export interface CompileDiagnostic {
  line: number;
  col: number;
  msg: string;
}

// -- classification --------------------------------------------------------------------

export interface CompileFailureClass {
  /** Coarse family: unsupported | unknown_fn | unknown_ident | unknown_type | parse | type | … */
  kind: string;
  /** The offending construct or token class, when one is recognized ("ternary"). */
  construct: string | null;
  /** The normalized grouping key: `kind[:detail]`, [a-z0-9_:.] only. */
  signature: string;
}

const slug = (s: string, n = 40): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, n) || "x";

const ident = (s: string): string => s.replace(/[^A-Za-z0-9_]/g, "").slice(0, 32) || "x";

/** Names from GLSL / Shadertoy / three.js that agents reach for; an unknown
 * identifier keeps its name in the signature only when it is one of these (or
 * looks like one), so a user's own variable names never leave the device. */
const FOREIGN_IDENTS = new Set([
  "gl_FragCoord", "gl_FragColor", "gl_Position", "fragColor", "fragCoord", "FragColor",
  "iTime", "iResolution", "iMouse", "iFrame", "iTimeDelta", "iDate", "iChannel0",
  "u_time", "u_resolution", "u_mouse", "uTime", "uResolution", "vUv", "uv",
  "PI", "TAU", "TWO_PI", "HALF_PI", "M_PI", "E", "PHI", "EPSILON",
  "resolution", "position", "texCoord", "true", "false", "null", "this", "self",
]);
const looksForeign = (n: string): boolean => FOREIGN_IDENTS.has(n) || /^(gl_|i[A-Z]|u_)/.test(n) || /^[A-Z][A-Z0-9_]{1,15}$/.test(n);

const GLSL_TYPE = /^(u?int|uint\d*|double|half\d?|float\d+|[biud]?vec[234]|d?mat[234](x[234])?|sampler\w*|image\w*|bool|char|string|var|let|auto|color)$/;

/** GLSL / C keywords the language doesn't have → the construct name. */
const KEYWORD_CONSTRUCTS: Record<string, string> = {
  switch: "switch",
  case: "switch",
  default: "switch",
  while: "while",
  do: "do_while",
  const: "const",
  in: "param_qualifier",
  out: "param_qualifier",
  inout: "param_qualifier",
  precision: "precision",
  highp: "precision",
  mediump: "precision",
  lowp: "precision",
  discard: "discard",
  break: "break_continue",
  continue: "break_continue",
  goto: "goto",
  let: "js_syntax",
  var: "js_syntax",
  function: "js_syntax",
  lambda: "lambda",
};

const SYMBOL_NAMES: Record<string, string> = {
  "?": "question", "#": "hash", "@": "at", $: "dollar", "`": "backtick", "\\": "backslash", "~": "tilde",
  "^": "caret", "&": "amp", "|": "pipe", ":": "colon", "'": "quote", '"': "dquote", ";": "semicolon",
  ",": "comma", ".": "dot", "=": "eq", "+": "plus", "-": "minus", "*": "star", "/": "slash", "%": "percent",
  "<": "lt", ">": "gt", "!": "bang", "(": "lparen", ")": "rparen", "[": "lbracket", "]": "rbracket",
  "{": "lbrace", "}": "rbrace",
};

/** The token a parse error names (Rust Debug of the lexer's Tok). */
function tokenOf(msg: string): { cls: string; text: string } | null {
  const m = /unexpected (?:token )?(Sym\('(.+?)'\)|Sym2\(\['(.)', '(.)'\]\)|Ident\("([^"]*)"\)|FixNum\(|Num\(|Str\(|Range|Eof)/.exec(msg);
  if (!m) return null;
  if (m[2] !== undefined) return { cls: "sym", text: m[2] };
  if (m[3] !== undefined) return { cls: "sym2", text: `${m[3]}${m[4]}` };
  if (m[5] !== undefined) return { cls: "ident", text: m[5] };
  if (m[1]!.startsWith("FixNum") || m[1]!.startsWith("Num")) return { cls: "number", text: "" };
  if (m[1]!.startsWith("Str")) return { cls: "string", text: "" };
  return { cls: m[1]!.toLowerCase(), text: "" };
}

/** The construct at a parse error, read from the source at the error span. */
function constructAt(source: string, d: CompileDiagnostic, tok: { cls: string; text: string } | null): string | null {
  const lines = source.split("\n");
  const line = lines[d.line - 1] ?? "";
  const col = Math.max(1, d.col);
  const at = line.slice(col - 1);
  const before = `${lines[d.line - 2] ?? ""}\n${line.slice(0, col - 1)}`;
  const t = tok?.text ?? "";
  if (t === "?" || /^\?/.test(at)) return "ternary";
  if ((/^if\b/.test(at) || t === "if") && /\belse\s*$/.test(before)) return "else_if";
  if (/^(\+\+|--)/.test(at) || t === "++" || t === "--" || /(\+\+|--)\s*$/.test(before)) return "increment";
  if (/^[-+*/%&|^]=/.test(at) || /^[-+*/%&|^]=$/.test(t)) return "compound_assign";
  if (/^#/.test(at) || /^\s*#/.test(line)) return "preprocessor";
  if (/^(<<|>>)/.test(at) || t === "<<" || t === ">>") return "bitwise";
  if ((/^[~^]/.test(at) || t === "~" || t === "^") && !/^\^=/.test(at)) return "bitwise";
  if (/^&(?!&)/.test(at) || /^\|(?!\|)/.test(at)) return "bitwise";
  const word = /^[A-Za-z_]\w*/.exec(at)?.[0] ?? (tok?.cls === "ident" ? t : "");
  if (word && Object.prototype.hasOwnProperty.call(KEYWORD_CONSTRUCTS, word)) return KEYWORD_CONSTRUCTS[word]!;
  if (/^\d[\d.]*f\b/i.test(at)) return "float_suffix";
  if (/^0x[0-9a-f]/i.test(at)) return "hex_literal";
  if (/^\d+\.?\d*e[-+]?\d/i.test(at)) return "exponent_literal";
  if (/^\{/.test(at) && /=\s*$/.test(before)) return "brace_initializer";
  if (/^\[\s*\]/.test(at)) return "unsized_array";
  return null;
}

/** Messages that need no source to classify → kind / detail. */
const MESSAGE_KINDS: [RegExp, (m: RegExpExecArray) => [string, string | null]][] = [
  [/^type mismatch/, () => ["type", "mismatch"]],
  [/width mismatch|dimension mismatch|mismatched vector widths|needs \d+ components/, () => ["type", "width_mismatch"]],
  [/'%' is integer-only/, () => ["type", "float_modulo"]],
  [/condition must be bool|expects bool/, () => ["type", "non_bool_condition"]],
  [/comparison operands must be scalar/, () => ["type", "vector_comparison"]],
  [/^arithmetic on non-numeric/, () => ["type", "non_numeric"]],
  [/cannot assign to a uniform/, () => ["assign", "uniform"]],
  [/cannot assign to a vector component/, () => ["assign", "vector_component"]],
  [/cannot assign to a buffer/, () => ["assign", "buffer"]],
  [/^program must define/, () => ["structure", "missing_shade"]],
  [/^init\(\)/, () => ["structure", "init"]],
  [/^too many (\w+)/, (m) => ["limit", `too_many_${m[1]}`]],
  [/^unknown fixed-point suffix/, () => ["literal", "fixed_suffix"]],
  [/^unterminated string|^bad escape/, () => ["literal", "string"]],
  [/^swizzle component out of range/, () => ["swizzle", "out_of_range"]],
  [/^result of (\w+)\(\) is unused/, (m) => ["unused_result", ident(m[1]!)]],
  [/^(\w+)\(\) is only valid in/, (m) => ["scope", ident(m[1]!)]],
  [/is only valid in a sensor driver|is only valid in update/, () => ["scope", "driver"]],
  [/^(\w+)\([^)]*\)?:? (takes|expects|needs|must)/, (m) => ["arity", ident(m[1]!)]],
  [/^(\w+)\(\) (cannot|width|expects)/, (m) => ["arity", ident(m[1]!)]],
  [/^array/, (m) => ["array", slug(m.input.replace(/^array\s+/, ""), 30)]],
  [/^a uniform can only be indexed by a constant/, () => ["index", "dynamic_uniform"]],
  [/^only one dynamic index/, () => ["index", "two_dynamic"]],
  [/^cannot index a non-array/, () => ["index", "non_array"]],
  [/matrix/, () => ["matrix", "op"]],
];

/** Classify one compiler diagnostic, using the source to find the construct. */
export function classifyCompileError(d: CompileDiagnostic, source: string): CompileFailureClass {
  const msg = d.msg.replace(/^error:\s*/i, "").trim();
  const out = (kind: string, detail: string | null, construct: string | null = null): CompileFailureClass => ({
    kind,
    construct,
    signature: detail ? `${kind}:${detail}` : kind,
  });
  let m: RegExpExecArray | null;
  if ((m = /^unknown function '([^']*)'/.exec(msg))) return out("unknown_fn", ident(m[1]!), "call");
  if ((m = /^(\w+)\(\): unknown variable/.exec(msg))) return out("unknown_ident", "other");
  if ((m = /^unknown identifier(?: '([^']*)')?/.exec(msg))) {
    const name = m[1] ?? "";
    return out("unknown_ident", name && looksForeign(name) ? ident(name) : "other");
  }
  if ((m = /^unknown texture/.exec(msg))) return out("unknown_texture", null);
  if (/^unknown (parameter |field )?type/.test(msg)) {
    const lines = source.split("\n");
    const word = /^[A-Za-z_]\w*/.exec((lines[d.line - 1] ?? "").slice(Math.max(0, d.col - 1)))?.[0] ?? "";
    return out("unknown_type", GLSL_TYPE.test(word) ? word : "other", "type");
  }
  if ((m = /^no field \.?(?:\w+\.)?(\w+)/.exec(msg))) {
    return out("no_field", /^[xyzwrgbastpq]{1,4}$/.test(m[1]!) ? "swizzle" : "other");
  }
  const parse = /^(unexpected|expected|bad operator|bad vector operator)/.test(msg);
  if (parse) {
    const tok = tokenOf(msg);
    const construct = constructAt(source, d, tok);
    if (construct) return out("unsupported", construct, construct);
    if (/^unexpected/.test(msg)) {
      if (tok?.cls === "sym" || tok?.cls === "sym2") {
        const name = [...(tok.text)].map((c) => SYMBOL_NAMES[c] ?? "sym").join("_");
        return out("parse", `unexpected_${name}`, `token:${tok.cls}`);
      }
      if (tok?.cls === "ident") return out("parse", "unexpected_ident", "token:ident");
      return out("parse", `unexpected_${tok?.cls ?? slug(msg.replace(/^unexpected\s*/, ""), 20)}`, tok ? `token:${tok.cls}` : null);
    }
    if ((m = /^expected '(.)'/.exec(msg))) return out("parse", `expected_${SYMBOL_NAMES[m[1]!] ?? "sym"}`);
    return out("parse", slug(msg, 30));
  }
  for (const [re, f] of MESSAGE_KINDS) {
    const r = re.exec(msg);
    if (r) {
      const [kind, detail] = f(r);
      return out(kind, detail);
    }
  }
  return out("other", slug(errorClass(msg), 40));
}

// -- the snippet -------------------------------------------------------------------------

export interface CompileSnippet {
  /** 1-based line of `lines[0]`. */
  start: number;
  lines: string[];
  /** The error's line and column (1-based). */
  line: number;
  col: number;
}

/** Lines of context on each side of the error, and the longest line kept. */
export const SNIPPET_LIMITS = { radius: 1, lineChars: 160 } as const;

/** Remove what could carry the user's own words: comments and string contents. */
function sanitizeLine(s: string): string {
  return s
    .replace(/"(?:[^"\\]|\\.)*"/g, '"…"')
    .replace(/\/\/.*$/, "//…")
    .replace(/\/\*.*?\*\//g, "/*…*/");
}

/**
 * The minimal context of an error: at most `2 * radius + 1` lines, comments and
 * string contents removed, long lines cut to a window around the column, every
 * line run through `redact` (the feedback redactor).
 */
export function snippetWindow(
  source: string,
  line: number,
  col: number,
  redact: (s: string) => string = (s) => s,
  radius: number = SNIPPET_LIMITS.radius,
): CompileSnippet {
  const all = source.split("\n");
  const l = Math.min(Math.max(1, line), Math.max(1, all.length));
  const start = Math.max(1, l - radius);
  const end = Math.min(all.length, l + radius);
  const lines: string[] = [];
  for (let i = start; i <= end; i++) {
    let s = sanitizeLine(all[i - 1] ?? "").replace(/\s+$/, "");
    if (s.length > SNIPPET_LIMITS.lineChars) {
      const c = i === l ? Math.max(0, col - 1) : 0;
      const from = Math.max(0, Math.min(c - SNIPPET_LIMITS.lineChars / 2, s.length - SNIPPET_LIMITS.lineChars));
      s = `${from > 0 ? "…" : ""}${s.slice(from, from + SNIPPET_LIMITS.lineChars)}${from + SNIPPET_LIMITS.lineChars < s.length ? "…" : ""}`;
    }
    lines.push(redact(s));
  }
  return { start, lines, line: l, col: Math.max(1, col) };
}

// -- the tracker -------------------------------------------------------------------------

/** One compile of an FX program on an agent surface. */
export interface CompileAttempt {
  source: string;
  ok: boolean;
  diagnostics: readonly CompileDiagnostic[];
  /** "agent": the edit came from an AI/agent. "human": the user typed it (never logged). */
  origin: "agent" | "human";
  path: AgentPath;
  /** The tool that compiled it (set_script, compile_effect, deploy_effect…). */
  tool?: string;
  /** Compiler version (the app's version, or the player's toolchain). */
  compiler: string;
  /** The provider / MCP client and model that produced the edit. */
  provider?: string | null;
  model?: string | null;
  /** The compiler bundle couldn't be downloaded: not the program's fault, skipped. */
  unavailable?: boolean;
}

/** What the agent's next compile after a failure did. */
export type NextOutcome = "fixed" | "failed_same" | "failed_other" | "human_edit" | "none";
/** How the failure's episode (the failures until a clean compile) ended. */
export type Resolution = "fixed" | "human_edit" | "abandoned";

export interface RecordedFailure {
  signature: string;
  kind: string;
  construct: string | null;
  /** The first diagnostic, redacted and clipped. */
  message: string;
  /** Recorded while the user had opted in. Only these can become examples. */
  consented?: boolean;
  errors: number;
  snippet: CompileSnippet;
  /** Only kept in mode "full": the program that failed. */
  source?: string;
  path: AgentPath;
  tool: string | null;
  compiler: string;
  provider: string | null;
  model: string | null;
  /** The agent attempt number (since the tracker started). */
  attempt: number;
  at: number;
  next?: NextOutcome;
  resolution?: Resolution;
  /** Attempts from this failure to the clean compile (1 = the next one fixed it). */
  attemptsToFix?: number | null;
}

/** One signature's failures in a report. */
export interface CompileFailureGroup {
  signature: string;
  kind: string;
  construct: string | null;
  count: number;
  /** What the next attempt did, by outcome. */
  next: Partial<Record<NextOutcome, number>>;
  resolution: Partial<Record<Resolution, number>>;
  /** Attempts to a clean compile, one per failure that was fixed (capped). */
  attempts_to_fix: number[];
  paths: Record<string, number>;
  tools: Record<string, number>;
  models: Record<string, number>;
  compilers: string[];
  examples: {
    message: string;
    snippet: CompileSnippet;
    tool: string | null;
    next: NextOutcome | null;
    /** Mode "full" only. */
    source?: string;
  }[];
  /** Examples left out (the daily cap per signature). */
  examples_capped?: number;
}

export interface CompileSection {
  schema: "fx-compile-failures/1";
  mode: Exclude<CompileTelemetryMode, "off">;
  /** First and last failure in the batch (ISO). */
  from: string;
  to: string;
  groups: CompileFailureGroup[];
}

/** Batching and dedupe. */
export const COMPILE_BATCH = {
  /** At most one report per this long (a looping agent aggregates instead). */
  minIntervalMs: 30 * 60_000,
  /** …unless this many failures are waiting. */
  maxFailures: 200,
  /** An episode nobody touched for this long is abandoned (never fixed). */
  idleMs: 15 * 60_000,
  /** Examples per signature per report. */
  examplesPerGroup: 2,
  /** Examples per signature per day, across reports. */
  examplesPerDay: 6,
  /** Groups per report (the rest wait for the next one). */
  groups: 12,
  /** attempts_to_fix entries kept per group. */
  attemptsKept: 50,
  /** Failures kept unresolved / waiting (the oldest are dropped). */
  keep: 400,
  /** Signatures counted on the device (localCounts). */
  signaturesKept: 300,
  /** The program kept per example (mode full). */
  sourceChars: 4000,
} as const;

interface TrackerState {
  /** Failures per signature since install, kept on the device in every mode. */
  counts: Record<string, number>;
  attempt: number;
  lastAgentAt: number;
  lastFlush: number;
  open: RecordedFailure[];
  done: RecordedFailure[];
  day: string;
  examplesToday: Record<string, number>;
}

const STATE_KEY = "splanc.compileFailures.v1";

export interface TrackerOptions {
  mode: () => CompileTelemetryMode;
  /** Called with each batch to report (the caller builds + queues the report). */
  sink: (batch: { groups: CompileFailureGroup[]; mode: Exclude<CompileTelemetryMode, "off">; from: number; to: number; provider: string | null; model: string | null; compiler: string; path: AgentPath }) => void;
  /** Where the tracker's state lives across restarts (default: memory only). */
  kv?: KeyValue;
  now?: () => number;
  /** Strings to mask in snippets (device names / hosts → opaque ids). */
  known?: () => Readonly<Record<string, string>>;
}

/**
 * Watches the compiles of agent edits. Never throws (telemetry must never break
 * a tool call or a chat turn).
 */
export class CompileFailureTracker {
  private st: TrackerState;
  private readonly now: () => number;

  constructor(private readonly opts: TrackerOptions) {
    this.now = opts.now ?? Date.now;
    this.st = this.load();
  }

  private fresh(): TrackerState {
    return { counts: {}, attempt: 0, lastAgentAt: 0, lastFlush: 0, open: [], done: [], day: "", examplesToday: {} };
  }

  private load(): TrackerState {
    try {
      const raw = this.opts.kv?.getItem(STATE_KEY);
      if (!raw) return this.fresh();
      const v = JSON.parse(raw) as Partial<TrackerState>;
      return {
        ...this.fresh(),
        ...v,
        counts: v.counts && typeof v.counts === "object" ? v.counts : {},
        open: Array.isArray(v.open) ? v.open : [],
        done: Array.isArray(v.done) ? v.done : [],
      };
    } catch {
      return this.fresh();
    }
  }

  private save(): void {
    try {
      this.opts.kv?.setItem(STATE_KEY, JSON.stringify(this.st));
    } catch {
      /* quota: memory only */
    }
  }

  /** Failures waiting for their next attempt, and resolved ones waiting to be sent. */
  pending(): { open: readonly RecordedFailure[]; done: readonly RecordedFailure[] } {
    return { open: this.st.open, done: this.st.done };
  }

  /** Failures per signature recorded on this device (every mode, never sent as such). */
  localCounts(): Readonly<Record<string, number>> {
    return this.st.counts;
  }

  /** Forget everything. */
  clear(): void {
    this.st = this.fresh();
    try {
      this.opts.kv?.removeItem(STATE_KEY);
    } catch {
      /* ignore */
    }
  }

  /**
   * Record one compile. Human edits are never recorded: they only end an
   * episode. Returns the failure's class when it was an agent's failure.
   */
  attempt(a: CompileAttempt): CompileFailureClass | null {
    try {
      const mode = this.opts.mode();
      if (a.unavailable) return null;
      if (a.origin === "human") {
        this.endEpisode("human_edit", "human_edit");
        this.save();
        return null;
      }
      this.st.attempt += 1;
      this.st.lastAgentAt = this.now();
      let cls: CompileFailureClass | null = null;
      if (a.ok) {
        this.endEpisode("fixed", "fixed");
      } else {
        const f = this.record(a, mode);
        cls = { kind: f.kind, construct: f.construct, signature: f.signature };
        if (this.st.counts[f.signature] !== undefined || Object.keys(this.st.counts).length < COMPILE_BATCH.signaturesKept) {
          this.st.counts[f.signature] = (this.st.counts[f.signature] ?? 0) + 1;
        }
        const last = this.st.open[this.st.open.length - 1];
        if (last && last.next === undefined) last.next = last.signature === f.signature ? "failed_same" : "failed_other";
        this.st.open.push(f);
        while (this.st.open.length + this.st.done.length > COMPILE_BATCH.keep) {
          if (this.st.done.length) this.st.done.shift();
          else this.st.open.shift();
        }
      }
      this.tick();
      this.save();
      return cls;
    } catch {
      /* never breaks a compile */
      return null;
    }
  }

  private record(a: CompileAttempt, mode: CompileTelemetryMode): RecordedFailure {
    const red = redactor(this.opts.known?.() ?? {});
    const d = a.diagnostics[0] ?? { line: 1, col: 1, msg: "compile failed" };
    const c = classifyCompileError(d, a.source);
    const consented = mode !== "off";
    return {
      signature: c.signature,
      kind: c.kind,
      construct: c.construct,
      // Not opted in: no message or snippet is kept, only the classification.
      message: consented ? red.text(d.msg).slice(0, 200) : "",
      consented,
      errors: a.diagnostics.length,
      snippet: consented ? snippetWindow(a.source, d.line, d.col, red.text) : { start: d.line, lines: [], line: d.line, col: d.col },
      ...(mode === "full" ? { source: red.text(a.source).slice(0, COMPILE_BATCH.sourceChars) } : {}),
      path: a.path,
      tool: a.tool ?? null,
      compiler: String(a.compiler).slice(0, 40),
      provider: a.provider ? String(a.provider).slice(0, 60) : null,
      model: a.model ? String(a.model).slice(0, 80) : null,
      attempt: this.st.attempt,
      at: this.now(),
    };
  }

  private endEpisode(next: NextOutcome, resolution: Resolution): void {
    if (!this.st.open.length) return;
    const last = this.st.open[this.st.open.length - 1]!;
    if (last.next === undefined) last.next = next;
    for (const f of this.st.open) {
      f.resolution = resolution;
      f.attemptsToFix = resolution === "fixed" ? Math.max(1, this.st.attempt - f.attempt) : null;
      this.st.done.push(f);
    }
    this.st.open = [];
  }

  /**
   * Abandon idle episodes, and hand a batch to the sink when one is due (at most
   * one per {@link COMPILE_BATCH.minIntervalMs}). `force`: send whatever is
   * resolved now, and abandon every open episode (the app is closing).
   */
  tick(force = false): boolean {
    try {
      const mode = this.opts.mode();
      const t = this.now();
      if (this.st.open.length && (force || t - this.st.lastAgentAt >= COMPILE_BATCH.idleMs)) this.endEpisode("none", "abandoned");
      // Off: nothing is sent; the resolved failures wait (bounded) for an opt-in.
      if (mode === "off") {
        this.save();
        return false;
      }
      if (!this.st.done.length) return false;
      const due = force || t - this.st.lastFlush >= COMPILE_BATCH.minIntervalMs || this.st.done.length >= COMPILE_BATCH.maxFailures;
      if (!due) {
        this.save();
        return false;
      }
      const batch = this.groups(this.st.done, mode, t);
      this.st.done = batch.rest;
      this.st.lastFlush = t;
      this.save();
      const top = batch.taken[0];
      this.opts.sink({
        groups: batch.groups,
        mode,
        from: Math.min(...batch.taken.map((f) => f.at)),
        to: Math.max(...batch.taken.map((f) => f.at)),
        provider: top?.provider ?? null,
        model: top?.model ?? null,
        compiler: top?.compiler ?? "unknown",
        path: top?.path ?? "mcp",
      });
      return true;
    } catch {
      return false;
    }
  }

  /** Group resolved failures by signature, biggest first, within the caps. */
  private groups(done: RecordedFailure[], mode: Exclude<CompileTelemetryMode, "off">, t: number): { groups: CompileFailureGroup[]; taken: RecordedFailure[]; rest: RecordedFailure[] } {
    const day = new Date(t).toISOString().slice(0, 10);
    if (this.st.day !== day) {
      this.st.day = day;
      this.st.examplesToday = {};
    }
    const by = new Map<string, RecordedFailure[]>();
    for (const f of done) by.set(f.signature, [...(by.get(f.signature) ?? []), f]);
    const sigs = [...by.keys()].sort((a, b) => by.get(b)!.length - by.get(a)!.length || a.localeCompare(b));
    const keep = sigs.slice(0, COMPILE_BATCH.groups);
    const taken = keep.flatMap((s) => by.get(s)!);
    const rest = done.filter((f) => !keep.includes(f.signature));
    const inc = (o: Record<string, number>, k: string | null | undefined) => {
      if (k) o[k] = (o[k] ?? 0) + 1;
    };
    const groups = keep.map((sig): CompileFailureGroup => {
      const fs = by.get(sig)!;
      const g: CompileFailureGroup = {
        signature: sig,
        kind: fs[0]!.kind,
        construct: fs[0]!.construct,
        count: fs.length,
        next: {},
        resolution: {},
        attempts_to_fix: [],
        paths: {},
        tools: {},
        models: {},
        compilers: [],
        examples: [],
      };
      for (const f of fs) {
        inc(g.next as Record<string, number>, f.next ?? "none");
        inc(g.resolution as Record<string, number>, f.resolution ?? "abandoned");
        if (typeof f.attemptsToFix === "number" && g.attempts_to_fix.length < COMPILE_BATCH.attemptsKept) g.attempts_to_fix.push(f.attemptsToFix);
        inc(g.paths, f.path);
        inc(g.tools, f.tool);
        inc(g.models, [f.provider, f.model].filter(Boolean).join("/") || null);
        if (!g.compilers.includes(f.compiler)) g.compilers.push(f.compiler);
      }
      // Distinct snippets first (the newest of each), within the daily cap.
      const seen = new Set<string>();
      let capped = 0;
      for (const f of [...fs].reverse()) {
        const key = f.snippet.lines.join("\n");
        if (f.consented === false || !f.snippet.lines.length || seen.has(key)) continue;
        seen.add(key);
        if (g.examples.length >= COMPILE_BATCH.examplesPerGroup) break;
        if ((this.st.examplesToday[sig] ?? 0) >= COMPILE_BATCH.examplesPerDay) {
          capped++;
          continue;
        }
        this.st.examplesToday[sig] = (this.st.examplesToday[sig] ?? 0) + 1;
        g.examples.push({
          message: f.message,
          snippet: f.snippet,
          tool: f.tool,
          next: f.next ?? null,
          ...(mode === "full" && f.source !== undefined ? { source: f.source } : {}),
        });
      }
      if (capped) g.examples_capped = capped;
      return g;
    });
    return { groups, taken, rest };
  }
}

// -- the report --------------------------------------------------------------------------

export interface CompileReportInput {
  id: string;
  createdAt?: string;
  surface: FeedbackSurface;
  app: { version: string; commit: string | null; browser: string };
  batch: Parameters<TrackerOptions["sink"]>[0];
  /** Mode "full", app only: the visible conversation, oldest first. */
  conversation?: { role: "user" | "assistant" | "tool"; text: string }[];
  known?: Readonly<Record<string, string>>;
}

/** The batch as an agent-feedback report (reason fx_compile_failure, section compile). */
export function buildCompileFailureReport(input: CompileReportInput): FeedbackReport {
  const red = redactor(input.known ?? {});
  const b = input.batch;
  const top = b.groups[0];
  const signal: FeedbackSignal = {
    tool: COMPILE_SIGNAL_TOOL,
    error: (top?.signature ?? "none").slice(0, 60),
    flags: "",
    firmware: b.compiler.slice(0, 40),
  };
  const reasons = [COMPILE_FAILURE_REASON] as FeedbackReport["reasons"];
  const truncated: string[] = [];
  const sections: FeedbackReport["sections"] = {
    compile: {
      schema: "fx-compile-failures/1",
      mode: b.mode,
      from: new Date(b.from).toISOString(),
      to: new Date(b.to).toISOString(),
      // Already redacted when recorded; once more with this report's masks.
      groups: red.value(b.groups) as CompileFailureGroup[],
    },
  };
  const omitted: FeedbackSectionId[] = [];
  if (b.mode === "full" && input.conversation?.length) {
    const conv = input.conversation.filter((m): m is { role: "user" | "assistant"; text: string } => m.role !== "tool");
    sections.conversation = conv.slice(-FEEDBACK_LIMITS.conversationMessages).map((m) => ({
      role: m.role,
      text: red.text(m.text).slice(0, FEEDBACK_LIMITS.message),
    }));
  } else {
    omitted.push("conversation");
  }
  if (b.mode !== "full") omitted.push("source");
  const report: FeedbackReport = {
    schema: TRACE_SCHEMA,
    id: input.id,
    createdAt: input.createdAt ?? new Date().toISOString(),
    surface: input.surface,
    reasons,
    note: "",
    turn: 0,
    app: input.app,
    ai: { kind: "compile", path: b.path, provider: b.provider, model: b.model },
    signature: feedbackSignature(signal, reasons, input.app.version),
    signal,
    flags: [],
    sections,
    omitted,
    truncated,
    redactions: 0,
  };
  fitCompileReport(report);
  report.redactions = red.count();
  return report;
}

/** Shrink a compile report to the intake's size: the conversation, then programs, then groups. */
export function fitCompileReport(r: FeedbackReport, limit: number = FEEDBACK_LIMITS.report): void {
  const over = () => JSON.stringify(r).length > limit;
  const s = r.sections;
  while (over() && s.conversation && s.conversation.length > 0) {
    s.conversation.shift();
    if (!r.truncated.includes("conversation: dropped older messages to fit")) r.truncated.push("conversation: dropped older messages to fit");
  }
  if (over() && s.compile) {
    for (const g of s.compile.groups) for (const e of g.examples) delete e.source;
    r.truncated.push("compile: programs left out to fit");
  }
  while (over() && s.compile && s.compile.groups.length > 1) {
    s.compile.groups.pop();
    if (!r.truncated.includes("compile: dropped the smallest groups to fit")) r.truncated.push("compile: dropped the smallest groups to fit");
  }
}

// -- triage ------------------------------------------------------------------------------

/** Retry cost of a failure never fixed by the agent (abandoned, or a human fixed it). */
export const UNFIXED_COST = 5;

export interface CompileFailureRank {
  signature: string;
  kind: string;
  construct: string | null;
  /** Failures (each one wasted compile round). */
  count: number;
  reports: number;
  /** Σ attempts to fix + UNFIXED_COST per failure never fixed by the agent. */
  retryCost: number;
  /** Failures the agent fixed on its very next attempt. */
  fixedNext: number;
  fixed: number;
  unfixed: number;
  meanAttemptsToFix: number | null;
  paths: Record<string, number>;
  models: Record<string, number>;
  compilers: string[];
  examples: CompileFailureGroup["examples"];
}

/** Rank every signature across reports by the agent-retry cost it caused. */
export function rankCompileFailures(reports: readonly Pick<FeedbackReport, "sections">[], opts: { examples?: number } = {}): CompileFailureRank[] {
  const by = new Map<string, CompileFailureRank & { fixSum: number; fixN: number }>();
  const add = (o: Record<string, number>, src: Record<string, number>) => {
    for (const [k, v] of Object.entries(src)) o[k] = (o[k] ?? 0) + v;
  };
  for (const r of reports) {
    for (const g of r.sections.compile?.groups ?? []) {
      let row = by.get(g.signature);
      if (!row) {
        row = {
          signature: g.signature,
          kind: g.kind,
          construct: g.construct,
          count: 0,
          reports: 0,
          retryCost: 0,
          fixedNext: 0,
          fixed: 0,
          unfixed: 0,
          meanAttemptsToFix: null,
          paths: {},
          models: {},
          compilers: [],
          examples: [],
          fixSum: 0,
          fixN: 0,
        };
        by.set(g.signature, row);
      }
      row.count += g.count;
      row.reports += 1;
      const fixed = g.resolution.fixed ?? 0;
      const unfixed = g.count - fixed;
      row.fixed += fixed;
      row.unfixed += unfixed;
      row.fixedNext += g.next.fixed ?? 0;
      // attempts_to_fix may be capped: extrapolate its mean to every fixed failure.
      const sum = g.attempts_to_fix.reduce((a, b) => a + b, 0);
      const mean = g.attempts_to_fix.length ? sum / g.attempts_to_fix.length : 1;
      row.fixSum += mean * fixed;
      row.fixN += fixed;
      row.retryCost += mean * fixed + UNFIXED_COST * unfixed;
      add(row.paths, g.paths);
      add(row.models, g.models);
      for (const c of g.compilers) if (!row.compilers.includes(c)) row.compilers.push(c);
      for (const e of g.examples) if (row.examples.length < (opts.examples ?? 3)) row.examples.push(e);
    }
  }
  return [...by.values()]
    .map(({ fixSum, fixN, ...row }) => ({ ...row, retryCost: Math.round(row.retryCost * 10) / 10, meanAttemptsToFix: fixN ? Math.round((fixSum / fixN) * 10) / 10 : null }))
    .sort((a, b) => b.retryCost - a.retryCost || b.count - a.count || a.signature.localeCompare(b.signature));
}

/** The triage view as text. */
export function renderCompileRanking(rows: readonly CompileFailureRank[], opts: { examples?: number } = {}): string {
  if (!rows.length) return "no compile-failure reports";
  const top = (o: Record<string, number>) =>
    Object.entries(o)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ") || "-";
  return rows
    .map((r, i) => {
      const head =
        `${String(i + 1).padStart(2)}. ${r.signature}  cost ${r.retryCost}  ×${r.count} in ${r.reports} report${r.reports === 1 ? "" : "s"}\n` +
        `    fixed ${r.fixed}/${r.count} (next attempt ${r.fixedNext}), mean attempts to fix ${r.meanAttemptsToFix ?? "-"}, never fixed ${r.unfixed}\n` +
        `    paths ${top(r.paths)} · models ${top(r.models)} · compilers ${r.compilers.slice(0, 3).join(", ") || "-"}`;
      const ex = r.examples.slice(0, opts.examples ?? 2).map((e) => {
        const width = String(e.snippet.start + e.snippet.lines.length - 1).length;
        const body = e.snippet.lines
          .map((l, k) => {
            const n = e.snippet.start + k;
            const mark = n === e.snippet.line ? ">" : " ";
            return `      ${mark}${String(n).padStart(width)} | ${l}`;
          })
          .join("\n");
        return `    ${e.message}${e.next ? `  (next: ${e.next})` : ""}\n${body}`;
      });
      return [head, ...ex].join("\n");
    })
    .join("\n");
}
