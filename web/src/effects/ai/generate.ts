/**
 * AI effect generation — personal providers use browser-held configuration.
 * The public effects playground supplies its own free-provider relay override
 * (docs/design/effects-demo.md), without changing personal AI preferences.
 *
 * Streams the Messages API so the script arrives live in the editor; the caller
 * defers compilation until the stream settles (debounced) so the user doesn't
 * see errors thrashing mid-generation. The system prompt is a frozen, cacheable
 * prefix (system-prompt.ts) so the repair loop pays the cached rate.
 *
 * Personal providers fetch from the page; the website demo can supply a
 * server-backed free provider override without changing stored preferences.
 */

import type { FxDiagnostic } from "../../fx/preview";
import { fixtureGroupsBlock, OUTPUT_SCHEMA, SYSTEM_PROMPT, type GroupTreeLine } from "./system-prompt";
import {
  BUG_REPORT_GUIDE,
  CHAT_SYSTEM_COMPACT,
  DEVICE_PERF_GUIDE,
  LIVE_UNIFORMS_GUIDE,
  baseChatSystem,
  selectTools,
} from "./chatPrompt";
import { parseLiveUniformCall, type LiveUniformCall } from "./liveUniforms";
import {
  EXPLAIN_CODE,
  EXPLAIN_GUIDE,
  ExplainSession,
  SHOW_CODE,
  explainAvailable,
  type ExplainStep,
} from "./explain";
import { stripCodeFence } from "./providers/wllamaProtocol";
import { isMobileUserAgent } from "../../flash/env";
import {
  getAiConfig,
  updateAiConfig,
  DEFAULT_ANTHROPIC_MODEL,
  type AiProvider,
  type ChatMessage,
  type ContentBlock,
  type ToolDef,
} from "./provider";
import { makeAnthropicProvider } from "./providers/anthropic";
import { aiCreditsEnabled, makeCreditsProvider } from "./providers/credits";
import { makeOpenAiProvider } from "./providers/openaiCompat";
import { freeTierVision, makeOpenRouterProvider } from "./providers/openrouter";
import { makeWebLlmProvider } from "./providers/webllm";
import { makeWllamaProvider } from "./providers/wllama";

// Re-export the neutral wire types so existing importers keep their paths.
export type { ChatMessage, ContentBlock } from "./provider";

const API_URL = "https://api.anthropic.com/v1/messages";
const MODEL = DEFAULT_ANTHROPIC_MODEL;

/**
 * Build the provider selected in the AI config (FUG-87). Instantiated per call
 * so config edits — switching provider, changing key/endpoint/model — take
 * effect on the very next turn with no extra wiring.
 */
export function activeProvider(): AiProvider {
  const cfg = getAiConfig();
  if (cfg.kind === "local") return makeOpenAiProvider(cfg.local);
  if (cfg.kind === "webllm") return makeWebLlmProvider(cfg.webllm);
  if (cfg.kind === "wllama") return makeWllamaProvider(cfg.wllama);
  // Splanc AI credits (flag-gated; docs/design/ai-billing.md): our metered proxy.
  if (cfg.kind === "credits" && aiCreditsEnabled()) return makeCreditsProvider({ model: cfg.credits.model });
  // cloud: Anthropic uses its native API; every other vendor is served through
  // the OpenAI-compatible client pointed at that vendor's endpoint.
  const v = cfg.cloud.vendors[cfg.cloud.vendor];
  if (cfg.cloud.vendor === "anthropic") {
    return makeAnthropicProvider({ key: v.key, model: v.model });
  }
  // OpenRouter (the free tier, or a user's own OpenRouter key): streaming,
  // free-model fallbacks and typed rate-limit errors (docs/design/ai-tiers.md).
  if (cfg.cloud.vendor === "openrouter") {
    return makeOpenRouterProvider({
      key: v.key,
      model: v.model,
      baseUrl: v.baseUrl || undefined,
      // Free tier: vision only on a 1000/day account (each capture is a request).
      vision: freeTierVision(v.model),
    });
  }
  return makeOpenAiProvider({ baseUrl: v.baseUrl, key: v.key, model: v.model, vision: false });
}

/**
 * Warm the active provider at app boot so the first chat turn in the effects
 * workspace is fast (see AiProvider.warmUp). The in-browser providers load the
 * model + prefill the system prompt; cloud / local-server providers no-op.
 *
 * SAFETY: never auto-warm the WebGPU provider on a mobile device — loading a
 * multi-GB model onto a phone GPU can monopolize/hang the driver and freeze the
 * whole device (the "black blocks" failure). The CPU (wllama) path is GPU-free,
 * so it's safe to warm anywhere. `warmUp` itself never throws; we still guard.
 */
export function warmActiveProvider(): void {
  try {
    const cfg = getAiConfig();
    const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
    if (cfg.kind === "webllm" && isMobileUserAgent(ua)) return; // don't freeze phones
    // Warm with the SAME system the first turn will use, so wllama's cache_prompt
    // finds a full-length common prefix (the CPU path uses the condensed spec).
    // baseChatSystem keys off the provider id; cfg.kind === "wllama" is exactly
    // the wllama provider, so the warm prefix matches the first turn's system.
    void activeProvider().warmUp?.(baseChatSystem(cfg.kind));
  } catch {
    // instantiating the provider or reading config failed — a warm-up is purely
    // an optimization, so ignore and let the first real turn take the slow path.
  }
}

/** Read/write the BYO Anthropic key. Kept for back-compat (older callers); now
 * backed by the unified AI config (the cloud "anthropic" vendor). */
export function getApiKey(): string | null {
  const k = getAiConfig().cloud.vendors.anthropic.key;
  return k ? k : null;
}
export function setApiKey(key: string): void {
  const cfg = getAiConfig();
  const vendors = {
    ...cfg.cloud.vendors,
    anthropic: { ...cfg.cloud.vendors.anthropic, key },
  };
  updateAiConfig({ cloud: { ...cfg.cloud, vendors } });
}

/** One conversation turn kept in the workspace so follow-ups refine. */
export interface Turn {
  role: "user" | "assistant";
  content: string;
}

export interface GenerateResult {
  script: string;
  notes: string;
}

interface GenerateOptions {
  /** Called with the partial script text as it streams in (live editor feed). */
  onScript?: (partial: string) => void;
  signal?: AbortSignal;
}

/** Build the user turn for a fresh ask or a refinement (with current script).
 * `perfContext` (optional) is the assembled AI perf-context prompt block
 * (effects/perfContext.perfContextToPrompt) — measured or predicted metrics +
 * the hot-opcode histogram — so an "optimize this" ask is grounded in the
 * effect's actual budget. */
export function askTurn(ask: string, currentScript?: string, perfContext?: string): Turn {
  const base = currentScript
    ? `Current script:\n\n${currentScript}\n\nRequested change: ${ask}`
    : ask;
  const content = perfContext ? `${base}\n\n${perfContext}` : base;
  return { role: "user", content };
}

/** Build the user turn for an auto-repair round from compiler diagnostics. */
export function repairTurn(script: string, diagnostics: FxDiagnostic[]): Turn {
  const list = diagnostics
    .map((d) => `- line ${d.line}, col ${d.col}: ${d.msg}`)
    .join("\n");
  return {
    role: "user",
    content: `The previous script does not compile. Fix every error; change as little else as possible.\n\nScript:\n\n${script}\n\nCompiler diagnostics:\n${list}`,
  };
}

/**
 * One Messages API call. Streams text; parses the final `{script, notes}` JSON
 * (structured output guarantees the shape). Throws on transport/HTTP errors.
 */
export async function generate(
  turns: Turn[],
  opts: GenerateOptions = {},
): Promise<GenerateResult> {
  const key = getApiKey();
  if (!key) throw new Error("no Anthropic API key set (add one in AI settings)");

  const resp = await fetch(API_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      // Enables the direct browser→Anthropic CORS path (BYO key, static site).
      "anthropic-dangerous-direct-browser-access": "true",
    },
    signal: opts.signal ?? null,
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 16000, // headroom for a full effect (ceiling, not a cost)
      thinking: { type: "adaptive" },
      stream: true,
      system: [
        { type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } },
      ],
      output_config: { format: { type: "json_schema", schema: OUTPUT_SCHEMA } },
      messages: turns.map((t) => ({ role: t.role, content: t.content })),
    }),
  });

  if (!resp.ok || resp.body === null) {
    const body = await resp.text().catch(() => "");
    throw new Error(`Anthropic API ${resp.status}: ${body.slice(0, 300)}`);
  }

  const raw = await consumeStream(resp.body, opts.onScript);
  return parseResult(raw);
}

/**
 * Read the SSE stream, concatenating text deltas into the raw JSON string.
 * The structured output arrives as ordinary text_delta events forming the JSON
 * object; we surface the in-progress `script` field to `onScript` as it grows.
 */
async function consumeStream(
  body: ReadableStream<Uint8Array>,
  onScript?: (partial: string) => void,
): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let json = "";
  let lastScript = "";

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    // SSE frames are separated by blank lines; each carries a `data:` line.
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      for (const line of frame.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "" || payload === "[DONE]") continue;
        let ev: unknown;
        try {
          ev = JSON.parse(payload);
        } catch {
          continue;
        }
        const delta = extractTextDelta(ev);
        if (delta === null) continue;
        json += delta;
        if (onScript) {
          const partial = partialScript(json);
          if (partial !== null && partial !== lastScript) {
            lastScript = partial;
            onScript(partial);
          }
        }
      }
    }
  }
  return json;
}

function extractTextDelta(ev: unknown): string | null {
  if (ev === null || typeof ev !== "object") return null;
  const e = ev as { type?: string; delta?: { type?: string; text?: string } };
  if (e.type === "content_block_delta" && e.delta?.type === "text_delta") {
    return e.delta.text ?? "";
  }
  return null;
}

/** Best-effort extraction of the in-progress `script` field from partial JSON. */
function partialScript(json: string): string | null {
  const m = /"script"\s*:\s*"/.exec(json);
  if (m === null) return null;
  const start = m.index + m[0].length;
  let out = "";
  for (let i = start; i < json.length; i++) {
    const ch = json[i]!;
    if (ch === "\\") {
      const next = json[i + 1];
      if (next === undefined) break; // escape spans the stream boundary
      out += unescapeChar(next);
      i++;
    } else if (ch === '"') {
      break; // closing quote — script field is complete
    } else {
      out += ch;
    }
  }
  return out;
}

function unescapeChar(c: string): string {
  switch (c) {
    case "n":
      return "\n";
    case "t":
      return "\t";
    case "r":
      return "\r";
    case '"':
      return '"';
    case "\\":
      return "\\";
    case "/":
      return "/";
    default:
      return c;
  }
}

function parseResult(json: string): GenerateResult {
  const obj = JSON.parse(json) as { script?: unknown; notes?: unknown };
  if (typeof obj.script !== "string") throw new Error("AI response missing `script`");
  return {
    script: obj.script,
    notes: typeof obj.notes === "string" ? obj.notes : "",
  };
}

// =============================================================================
// Interactive chat with a tool-use loop (replaces the one-shot generate above
// in the editor). The conversation is multi-turn; the assistant can call two
// client-fulfilled tools:
//   - set_script({source})   → replace the editor content + trigger a compile
//   - capture_preview()      → render the live FxPreview canvas to a PNG and
//                              return it as an IMAGE tool_result block (vision),
//                              so the model can SEE the effect and iterate.
// The loop: send messages(+tools) → if the response has tool_use, execute each
// tool locally, append tool_result blocks, and call again; stop at a final text
// turn. The system prompt is a stable cached prefix so prompt caching engages
// across turns (docs: model claude-sonnet-5-5, anthropic-version 2023-06-01,
// direct-browser CORS, BYO key).
// =============================================================================

// ContentBlock + ChatMessage — the neutral wire types — now live in provider.ts
// (shared by every provider) and are re-exported from this module's top.

/** The tool the model calls to replace the editor script. */
export interface SetScriptCall {
  source: string;
}

/** One uniform→MIDI-control mapping the model proposes (set_midi_mapping). */
export interface MidiMappingCall {
  /** Uniform name in the effect (must exist in the manifest). */
  uniform: string;
  /** Semantic MIDI control name to drive it (from list_midi_controls). */
  control: string;
  /** Optional sub-range + direction overriding the uniform's declared range. */
  min?: number;
  max?: number;
  invert?: boolean;
  /** Colour / vector / matrix channel: r g b a | h s v | x y z w | "0".."15". */
  channel?: string;
  /** Colour space; implied by the channel (h/s/v = hsv, r/g/b/a = rgb). */
  space?: "rgb" | "hsv";
  /** HSV only: hold saturation / value (0..1) while the knob moves the rest. */
  fixed?: { s?: number; v?: number };
}

/** measure_on_device arguments (all optional). */
export interface MeasureOnDeviceCall {
  seconds?: number;
  uniforms?: { name: string; value: number[] }[];
}

/** Coerce the model's measure_on_device input (tolerating a bare number value). */
export function parseMeasureCall(input: unknown): MeasureOnDeviceCall {
  const o = (input ?? {}) as { seconds?: unknown; uniforms?: unknown };
  const out: MeasureOnDeviceCall = {};
  if (typeof o.seconds === "number" && Number.isFinite(o.seconds)) out.seconds = o.seconds;
  if (Array.isArray(o.uniforms)) {
    out.uniforms = o.uniforms.flatMap((u) => {
      const e = u as { name?: unknown; value?: unknown };
      if (typeof e.name !== "string") return [];
      const v = typeof e.value === "number" ? [e.value] : Array.isArray(e.value) ? e.value : [];
      const nums = v.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
      return nums.length > 0 ? [{ name: e.name, value: nums }] : [];
    });
  }
  return out;
}

/** Client-side fulfillment of the two tools + streaming hooks. The editor
 * supplies these so the AI can act on the live editor + preview. */
export interface ChatHooks {
  /** The model proposed a new script. Apply it, compile, and return the compile
   * outcome text (ok/diagnostics/uniforms + disassembly) to feed back. `summary`
   * is the model's terse (≤5-word) status for the UI. */
  onSetScript: (source: string, summary?: string) => Promise<string>;
  /** The model asked to see the preview. Return a PNG data URL
   * ("data:image/png;base64,...") of the current live preview canvas. */
  onCapturePreview: () => Promise<string>;
  /** The model asked what MIDI controls + uniforms are available and how they
   * are currently mapped. Return a human/JSON text summary. Optional — omit to
   * disable the MIDI tools for this turn. */
  onListMidi?: () => Promise<string>;
  /** The model proposed a set of uniform→control mappings. Apply them to the
   * mapping layer (NOT the effect source) and return a result summary. */
  onSetMidiMapping?: (mappings: MidiMappingCall[]) => Promise<string>;
  /** The model asked to estimate the CURRENT program's per-frame cost across the
   * configured device fleet. Return a text report (per-device budget %/color,
   * the binding device, and hot opcodes). Optional — omit to disable the perf
   * tool for this turn (e.g. when nothing compiles). */
  onEstimatePerformance?: () => Promise<string>;
  /** The model asked to MEASURE the current program on the connected fixture
   * (`measure_on_device`). Return the measured summary text. Optional — supply
   * it only while a perf-capable fixture is connected; omitting it withholds the
   * tool (and its prompt guidance) for this turn. */
  onMeasureOnDevice?: (args: MeasureOnDeviceCall) => Promise<string>;
  /** The model called `file_bug` (web/src/bugs/bugReport.ts) with these raw
   * arguments. Return the tool result text (the report's link, or the filed
   * issue). Optional — omit to withhold the tool. Never offered to the tiny
   * on-device (wllama) models. */
  onFileBug?: (args: unknown) => Promise<string>;
  /** The model called set_live_uniforms (#452): set/reset LIVE uniform values
   * (preview + connected fixture) without a source edit. Return the result text,
   * honest about which sinks received it. Optional — omit to withhold the tool. */
  onSetLiveUniforms?: (call: LiveUniformCall) => Promise<string>;
  /** Explain the code in the editor (explain.ts): offered when supplied and the
   * provider can call tools (not the in-browser models, D-558). `source` is the
   * code the steps point into; `onStep` gets each validated step once, as the
   * input streams where the provider supports it, else when the call runs;
   * `onEnd` follows a call's last step. */
  explain?: {
    source: () => string;
    onStep: (step: ExplainStep) => void;
    onEnd?: (call: string) => void;
  };
  /** Streamed assistant text (deltas) for the "thinking…"/live panel. */
  onText?: (delta: string) => void;
  /** Live status label as the response streams — "Thinking…", a fixed tool verb,
   * or the model's streamed set_script `summary`. */
  onStatus?: (label: string) => void;
  /** A model request is starting (the model is reasoning) — drive a spinner.
   * `round` is the 1-based tool-use round, so the UI can show progress across a
   * multi-step turn ("step 3"). */
  onThinking?: (round: number) => void;
  /** A tool is about to run (for a status line in the panel). */
  onToolUse?: (name: string) => void;
  /** Debug trace of the raw model I/O for EVERY internal round of the turn — the
   * prompt sent in, the tokens streamed out, and each tool call + its result —
   * so the editor can show a collapsible live transcript of what the (possibly
   * slow, local) model is actually doing before it replies. */
  onTrace?: (ev: ChatTraceEvent) => void;
  /** The turn's assembled system prompt, the tools offered and the provider id,
   * once per turn before the first request (agent feedback records its hash:
   * web/src/feedback/agentTrace.ts). */
  onPrompt?: (info: { system: string; tools: string[]; provider: string }) => void;
  signal?: AbortSignal;
}

/** One event in the debug transcript (ChatHooks.onTrace). */
export type ChatTraceEvent =
  | { kind: "round"; round: number }
  | { kind: "in"; text: string } // the new content sent to the model this round
  | { kind: "delta"; text: string } // a streamed output token/chunk (live)
  | { kind: "out"; text: string } // the round's final assistant text (authoritative)
  | { kind: "tool_call"; name: string; input: unknown }
  | { kind: "tool_result"; name: string; text: string; isError: boolean };

/** Render a message's content to plain text for the debug trace ("tokens in"). */
function traceRenderContent(content: string | ContentBlock[]): string {
  if (typeof content === "string") return content;
  return content
    .map((b) => {
      if (b.type === "text") return b.text;
      if (b.type === "tool_use") return `[tool_use ${b.name} ${JSON.stringify(b.input)}]`;
      if (b.type === "tool_result") {
        const t = b.content
          .map((c) => (c.type === "text" ? c.text : "[image]"))
          .join("\n");
        return `[tool_result ${b.is_error ? "(error) " : ""}${t}]`;
      }
      return "";
    })
    .join("\n");
}

// The tool definitions + chat system prompt(s) live in the pure `chatPrompt`
// module (imported above) so the eval harness exercises the exact same spec.
// `stripCodeFence` (used below to clean set_script source) is likewise a pure
// helper, now living in wllamaProtocol so the eval can reuse it too.

function dataUrlToImageBlock(dataUrl: string): {
  type: "image";
  source: { type: "base64"; media_type: string; data: string };
} {
  const m = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
  const media_type = m?.[1] ?? "image/png";
  const data = m?.[2] ?? "";
  return { type: "image", source: { type: "base64", media_type, data } };
}

/** Assemble the always-included editor context block for a user turn: the
 * current source + latest compile result (+ disassembly when present). */
export function editorContext(opts: {
  source: string;
  compileSummary: string;
  disassembly?: string;
  /** The effective live uniform values (liveUniforms.describeLiveUniforms),
   * distinct from the source defaults (#452). */
  liveUniforms?: string;
}): string {
  let ctx = `Current editor script:\n\n\`\`\`\n${opts.source}\n\`\`\`\n\nLatest compile result: ${opts.compileSummary}`;
  if (opts.liveUniforms) ctx += `\n\n${opts.liveUniforms}`;
  if (opts.disassembly) {
    ctx += `\n\nDisassembly:\n\`\`\`\n${opts.disassembly}\n\`\`\``;
  }
  return ctx;
}

/**
 * How a chat turn ended (#451):
 * - `complete`: the model replied without asking for more tools (a real answer).
 * - `finished-after-script`: the caller's finishAfterScript accepted every
 *   set_script of the last round, so the script's own summary is the reply.
 * - `exhausted`: the round cap ran out while the model was still working — its
 *   last request asked for tools whose results it never got to assess. `text`
 *   is then only interim narration, NOT a conclusion.
 */
export type ChatTurnOutcome = "complete" | "finished-after-script" | "exhausted";

/** One executed tool call of the turn's last round (for an honest summary). */
export interface ChatToolOutcome {
  name: string;
  /** The tool result text the model was given (images elided). */
  text: string;
  isError: boolean;
}

export interface ChatTurnResult {
  /** The final assistant text (for `exhausted`: the last interim narration). */
  text: string;
  outcome: ChatTurnOutcome;
  /** Model requests made this turn. */
  rounds: number;
  /** The cap in force (ChatTurnOptions.maxRounds, default 8). */
  maxRounds: number;
  /** The last round's tool calls + results. For `exhausted`, these are results
   * the model has NOT seen yet: `history` ends with them (a user tool_result
   * message), so `continueTurnNote` + another runChatTurn resumes from there
   * without re-running any of them. */
  lastTools: ChatToolOutcome[];
}

/** Default tool-round cap per turn. */
export const DEFAULT_MAX_ROUNDS = 8;

/** True when `history` ends in unassessed tool results (an exhausted turn, or a
 * turn that failed after its tools ran): the next request can resume there. */
export function endsWithToolResults(history: ChatMessage[]): boolean {
  const last = history[history.length - 1];
  return (
    last !== undefined &&
    last.role === "user" &&
    typeof last.content !== "string" &&
    last.content.some((b) => b.type === "tool_result")
  );
}

/** The note a deliberate "Continue" appends so the model resumes an exhausted
 * turn: assess the tool results it has not seen, never blindly redo them. */
export const CONTINUE_NOTE =
  "(Continue: the previous request hit its tool-step limit before you saw the results above. " +
  "First assess those results — they already ran, do not repeat them — then finish the task or " +
  "say plainly what is still unresolved.)";

/**
 * Append a user ask to `history`, keeping it well-formed when it ends in tool
 * results the model never saw (#451): the text joins that tool_result message
 * (valid for every provider: Anthropic accepts text after tool_results, the
 * OpenAI mapping emits it as a user message after the tool messages) instead of
 * creating two consecutive user turns.
 */
export function pushUserAsk(history: ChatMessage[], text: string): void {
  const last = history[history.length - 1];
  if (endsWithToolResults(history) && last !== undefined && typeof last.content !== "string") {
    last.content = [...last.content, { type: "text", text }];
    return;
  }
  history.push({ role: "user", content: text });
}

/** Operator-facing explanation of an exhausted turn: what ran last, and that
 * the agent has not assessed it (so nothing here is a conclusion). Pure. */
export function describeExhaustedTurn(r: ChatTurnResult): string {
  const lines = [
    `**Stopped before finishing** — the agent used all ${r.maxRounds} tool steps for this request, ` +
      "and its last step's results have not been assessed yet. Nothing below is a conclusion.",
  ];
  if (r.lastTools.length > 0) {
    lines.push("", "Last step (not yet reviewed by the agent):");
    for (const t of r.lastTools) {
      const first = t.text.split("\n").find((l) => l.trim() !== "") ?? "";
      const brief = first.length > 220 ? `${first.slice(0, 217)}…` : first;
      lines.push(`- ${t.name}${t.isError ? " (error)" : ""}: ${brief || "(no text)"}`);
    }
  }
  if (r.text.trim()) lines.push("", `Last interim note from the agent: ${r.text.trim()}`);
  lines.push("", "Continue lets the agent review those results and finish, without re-running them.");
  return lines.join("\n");
}

/** Back-compat wrapper: the final text only. App screens use runChatTurn so an
 * exhausted turn is never mistaken for a finished one (#451). */
export async function chatTurn(
  history: ChatMessage[],
  hooks: ChatHooks,
  deviceCosts?: string,
  systemExtra?: string,
  providerOverride?: AiProvider,
  turnOpts: ChatTurnOptions = {},
): Promise<string> {
  return (await runChatTurn(history, hooks, deviceCosts, systemExtra, providerOverride, turnOpts)).text;
}

/**
 * Run the tool-use loop for one user turn. `history` is the running conversation
 * (mutated in place: the user turn should already be appended by the caller).
 * Executes the client tools locally; a few rounds of auto-iteration are natural
 * since the model gets compile results back. Bounded by `maxRounds`: when the
 * cap is hit while the model still asked for tools, the result says `exhausted`
 * (the history then ends with those unseen tool results).
 */
export async function runChatTurn(
  history: ChatMessage[],
  hooks: ChatHooks,
  deviceCosts?: string,
  systemExtra?: string,
  providerOverride?: AiProvider,
  turnOpts: ChatTurnOptions = {},
): Promise<ChatTurnResult> {
  let finalText = "";
  let outcome: ChatTurnOutcome = "exhausted";
  let rounds = 0;
  let lastTools: ChatToolOutcome[] = [];
  // Hard cap so a misbehaving loop can't run forever (callers on a shared quota
  // cap lower: every round is one request).
  const MAX_ROUNDS = Math.max(1, Math.floor(turnOpts.maxRounds ?? DEFAULT_MAX_ROUNDS));
  const provider = providerOverride ?? activeProvider();
  const caps = provider.capabilities;
  // Assemble the system prompt once: the frozen chat spec, then the per-device
  // builtin-cost block (#65), then any caller persona (e.g. Acid Mode's voice).
  // Tiny on-device (CPU/wllama) models pay a brutal prefill for every prompt
  // token, so they get the condensed DSL spec; every other provider gets the full
  // prompt. Kept as one string so the provider carries it verbatim (and wllama's
  // cache_prompt reuses this constant prefix across turns).
  let system = turnOpts.compactSystem ? CHAT_SYSTEM_COMPACT : baseChatSystem(provider.id);
  if (deviceCosts) system += `\n\n${deviceCosts}`;
  if (systemExtra) system += `\n\n${systemExtra}`;
  // The target fixture (web/src/geom/fixtureSummary.ts): the same facts the MCP's
  // splanc://fixture/summary gives a bring-your-own agent, then its LED groups.
  if (turnOpts.fixture?.context) system += `\n\n${turnOpts.fixture.context}`;
  const groupsBlock = fixtureGroupsBlock(turnOpts.fixture?.groups);
  if (groupsBlock) system += `\n\n${groupsBlock}`;
  // The on-fixture tool's guidance rides only with the tool (and never on the
  // condensed local-model prompt, which already says to use perf tools on ask).
  const devicePerf = hooks.onMeasureOnDevice !== undefined;
  if (devicePerf && provider.id !== "wllama") system += `\n\n${DEVICE_PERF_GUIDE}`;
  const bugs = hooks.onFileBug !== undefined && provider.id !== "wllama";
  if (bugs) system += `\n\n${BUG_REPORT_GUIDE}`;
  const liveUniforms = hooks.onSetLiveUniforms !== undefined;
  if (liveUniforms && provider.id !== "wllama") system += `\n\n${LIVE_UNIFORMS_GUIDE}`;
  const explainHooks = hooks.explain !== undefined && explainAvailable(provider.id, caps) ? hooks.explain : undefined;
  if (explainHooks) system += `\n\n${EXPLAIN_GUIDE}`;
  const explain = explainHooks ? new ExplainSession(explainHooks.source, explainHooks.onStep) : undefined;
  // Advertise only tools the active provider can fulfill (see selectTools): the
  // vision `capture_preview` is withheld when the model can't see images, the
  // perf/MIDI groups only when the caller supplies their hooks, and nothing at
  // all when the provider has no tool-calling (the chat then runs plain-text).
  const tools = withSummaryDescription(selectTools(caps, {
    perf: hooks.onEstimatePerformance !== undefined,
    devicePerf,
    midi: hooks.onListMidi !== undefined && hooks.onSetMidiMapping !== undefined,
    bugs,
    liveUniforms,
    explain: explain !== undefined,
  }), turnOpts.summaryDescription);
  try {
    hooks.onPrompt?.({ system, tools: tools.map((t) => t.name), provider: provider.id });
  } catch {
    /* an observer never breaks a turn */
  }
  for (let round = 0; round < MAX_ROUNDS; round++) {
    rounds = round + 1;
    hooks.onThinking?.(round + 1);
    // Debug trace: the new content going IN this round (round 0 → the user's
    // grounded ask; later rounds → the tool_result(s) fed back).
    hooks.onTrace?.({ kind: "round", round: round + 1 });
    const lastIn = history[history.length - 1];
    if (lastIn) hooks.onTrace?.({ kind: "in", text: traceRenderContent(lastIn.content) });
    explain?.beginResponse();
    const { content, stop_reason } = await provider.send(history, {
      system,
      tools,
      signal: hooks.signal,
      ...(turnOpts.maxTokens !== undefined ? { maxTokens: turnOpts.maxTokens } : {}),
      // Live progress as the response streams (providers that can't stream just
      // ignore this and return the whole turn at once). Deltas also feed the
      // debug transcript as tokens stream OUT.
      stream: {
        onText: (d) => {
          hooks.onText?.(d);
          hooks.onTrace?.({ kind: "delta", text: d });
        },
        onStatus: hooks.onStatus,
        ...(explain ? { onToolInput: (name: string, id: string, json: string) => explain.streaming(name, id, json) } : {}),
      },
    });
    history.push({ role: "assistant", content });

    // Surface any assistant text.
    for (const block of content) {
      if (block.type === "text" && block.text) {
        finalText = block.text;
        hooks.onText?.(block.text);
        // Authoritative round output (dedups the streamed deltas; the only source
        // for non-streaming providers, which emit no deltas).
        hooks.onTrace?.({ kind: "out", text: block.text });
      }
    }

    const toolUses = content.filter(
      (b): b is Extract<ContentBlock, { type: "tool_use" }> => b.type === "tool_use",
    );
    // A reply can carry tool_use blocks yet stop for a reason OTHER than
    // "tool_use" — almost always max_tokens truncating it mid-tool-call, so the
    // tool_use's input is empty/partial. If we left that assistant message in
    // `history`, its unanswered tool_use would poison EVERY later turn: the
    // Anthropic API rejects the whole conversation with "tool_use ids ... without
    // tool_result". Roll the partial turn back and fail cleanly so the session
    // stays usable (this is the FUG bug reproduced via the debug-server drive).
    if (stop_reason !== "tool_use" && toolUses.length > 0) {
      history.pop();
      throw new Error(
        `the reply was cut off (stop_reason: ${stop_reason}) before it finished a tool ` +
          "call — try a smaller change, or ask again",
      );
    }
    if (stop_reason !== "tool_use" || toolUses.length === 0) {
      outcome = "complete";
      break;
    }

    // Fulfill every tool call locally, then feed the results back in one user turn.
    const results: ContentBlock[] = [];
    // finishAfterScript: the set_script summaries (and whether every set_script
    // this round was accepted), to end the turn without a closing request.
    let scriptSummary = "";
    let scriptsAccepted = toolUses.length > 0;
    for (const tu of toolUses) {
      hooks.onToolUse?.(tu.name);
      hooks.onTrace?.({ kind: "tool_call", name: tu.name, input: tu.input });
      try {
        if (tu.name === "set_script") {
          const input = tu.input as { source?: unknown; summary?: unknown };
          const source = stripCodeFence(String(input.source ?? ""));
          const note = typeof input.summary === "string" ? input.summary : undefined;
          const compileResult = await hooks.onSetScript(source, note);
          if (note) scriptSummary = note;
          if (!turnOpts.finishAfterScript?.(compileResult)) scriptsAccepted = false;
          results.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: [{ type: "text", text: compileResult }],
          });
        } else if (tu.name === "capture_preview") {
          const dataUrl = await hooks.onCapturePreview();
          results.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: [
              { type: "text", text: "Live preview rendered:" },
              dataUrlToImageBlock(dataUrl),
            ],
          });
        } else if (tu.name === "estimate_performance" && hooks.onEstimatePerformance) {
          const summary = await hooks.onEstimatePerformance();
          results.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: [{ type: "text", text: summary }],
          });
        } else if (tu.name === "measure_on_device" && hooks.onMeasureOnDevice) {
          const summary = await hooks.onMeasureOnDevice(parseMeasureCall(tu.input));
          results.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: [{ type: "text", text: summary }],
          });
        } else if (tu.name === "file_bug" && bugs && hooks.onFileBug) {
          const summary = await hooks.onFileBug(tu.input);
          results.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: [{ type: "text", text: summary }],
          });
        } else if (tu.name === "set_live_uniforms" && hooks.onSetLiveUniforms) {
          const summary = await hooks.onSetLiveUniforms(parseLiveUniformCall(tu.input));
          results.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: [{ type: "text", text: summary }],
          });
        } else if ((tu.name === EXPLAIN_CODE || tu.name === SHOW_CODE) && explain) {
          const r = tu.name === SHOW_CODE ? explain.showCode() : explain.finish(tu.id, tu.input);
          if (tu.name === EXPLAIN_CODE) explainHooks?.onEnd?.(tu.id);
          results.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: [{ type: "text", text: r.text }],
            ...(r.isError ? { is_error: true } : {}),
          });
        } else if (tu.name === "list_midi_controls" && hooks.onListMidi) {
          const summary = await hooks.onListMidi();
          results.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: [{ type: "text", text: summary }],
          });
        } else if (tu.name === "set_midi_mapping" && hooks.onSetMidiMapping) {
          const raw = (tu.input as { mappings?: unknown }).mappings;
          const mappings = Array.isArray(raw) ? (raw as MidiMappingCall[]) : [];
          const summary = await hooks.onSetMidiMapping(mappings);
          results.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: [{ type: "text", text: summary }],
          });
        } else {
          results.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: [{ type: "text", text: `unknown tool ${tu.name}` }],
            is_error: true,
          });
        }
      } catch (e) {
        results.push({
          type: "tool_result",
          tool_use_id: tu.id,
          content: [{ type: "text", text: `tool error: ${e instanceof Error ? e.message : String(e)}` }],
          is_error: true,
        });
      }
      // Trace the result just produced for this tool call.
      const last = results[results.length - 1];
      if (last?.type === "tool_result") {
        const text = last.content.map((c) => (c.type === "text" ? c.text : "[image]")).join("\n");
        hooks.onTrace?.({ kind: "tool_result", name: tu.name, text, isError: last.is_error === true });
      }
    }
    history.push({ role: "user", content: results });
    lastTools = toolUses.map((tu, i) => {
      const r = results[i];
      const text =
        r?.type === "tool_result" ? r.content.map((c) => (c.type === "text" ? c.text : "[image]")).join("\n") : "";
      return { name: tu.name, text, isError: r?.type === "tool_result" && r.is_error === true };
    });
    // One-request turns: when every call this round was an accepted set_script,
    // the model's own summary is the reply — skip the "say what you did" round.
    // A closing assistant message keeps the history well-formed for a follow-up.
    if (turnOpts.finishAfterScript && scriptsAccepted && toolUses.every((t) => t.name === "set_script")) {
      finalText = scriptSummary || finalText || "Done.";
      history.push({ role: "assistant", content: [{ type: "text", text: finalText }] });
      outcome = "finished-after-script";
      break;
    }
  }
  return { text: finalText, outcome, rounds, maxRounds: MAX_ROUNDS, lastTools: outcome === "complete" ? [] : lastTools };
}

/** Re-describe set_script's `summary` (e.g. Acid play mode, where it is the reply
 * the visitor reads rather than a 5-word status). */
function withSummaryDescription(tools: ToolDef[], description: string | undefined): ToolDef[] {
  if (description === undefined) return tools;
  return tools.map((t) => {
    const props = t.input_schema["properties"] as Record<string, Record<string, unknown>> | undefined;
    if (t.name !== "set_script" || props?.["summary"] === undefined) return t;
    const properties = { ...props, summary: { ...props["summary"], description } };
    return { ...t, input_schema: { ...t.input_schema, properties } };
  });
}

/** Per-turn knobs for chatTurn (defaults = the editor's behaviour). */
export interface ChatTurnOptions {
  /** Max model requests this turn (default DEFAULT_MAX_ROUNDS = 8). */
  maxRounds?: number;
  /** Use the condensed DSL spec (~1/3 the tokens) instead of the full one. */
  compactSystem?: boolean;
  /** Output-token cap per request. */
  maxTokens?: number;
  /** Given a set_script result, true when it was accepted (compiled + sent):
   * the turn then ends with the script's summary as the reply, saving a request. */
  finishAfterScript?: (result: string) => boolean;
  /** Replace set_script's `summary` description (see withSummaryDescription). */
  summaryDescription?: string;
  /** The editor's target fixture: its LED groups become a FIXTURE GROUPS block in the
   * system prompt (docs/design/led-groups.md §6; geom/groupTree.ts groupTreeLines). */
  fixture?: {
    groups?: GroupTreeLine[];
    /** The FIXTURE block (geom/fixtureSummary.ts fixtureContextBlock): LED count,
     * units, size, LED distances from the centroid, and which map it is. */
    context?: string;
  };
}
