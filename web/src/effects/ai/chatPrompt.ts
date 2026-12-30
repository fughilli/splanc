/**
 * The chat-mode prompt spec for the effect-editor AI: the tool definitions and
 * the system prompt(s), plus the small selectors that decide which system prompt
 * and which tools a given provider/turn gets.
 *
 * Kept as a PURE module (no provider/engine/wasm imports) so it can be imported
 * by the tool-use loop (generate.ts) AND by out-of-band consumers — notably the
 * model-in-the-loop eval harness (tools/model_eval) — without pulling in the
 * WASM engine assets. This is deliberately the single source of truth for the
 * prompt: the eval must exercise the EXACT prompt the app ships, or its scores
 * don't transfer.
 */

import { BUG_TOOL_NAME, FILE_BUG_DESCRIPTION, FILE_BUG_INPUT_SCHEMA } from "../../bugs/bugReport";
import { SYSTEM_PROMPT, SYSTEM_PROMPT_COMPACT } from "./system-prompt";
import { EXPLAIN_TOOLS } from "./explain";
import type { ToolDef } from "./provider";

export const TOOLS = [
  {
    name: "set_script",
    description:
      "Replace the entire editor script with a new effect program and compile it. " +
      "Use this to author or revise the effect. The compile result (success, " +
      "diagnostics, warnings, uniforms, and disassembly) is returned so you can iterate; " +
      "fix warnings too.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        // `summary` FIRST so it streams before the (large) source, letting the UI
        // show the model's own status while the code is still being written.
        summary: {
          type: "string",
          description:
            "A terse status shown in the UI while this applies — AT MOST 5 words, " +
            "present-tense, e.g. 'adding hue-space blending' or 'fixing compile error'. " +
            "Emit this field FIRST.",
        },
        source: { type: "string", description: "The complete new effect source." },
      },
      required: ["summary", "source"],
    },
  },
  {
    name: "capture_preview",
    description:
      "Render the current live preview to a PNG image so you can SEE how the " +
      "effect looks on the LED map right now. Call this ONLY when actually seeing " +
      "the result matters (e.g. to judge colours, motion, or coverage). Do NOT " +
      "capture after a compile error (there's nothing new to see — fix the code " +
      "first), and don't capture on every change; skipping it when unneeded is " +
      "faster and cheaper.",
    input_schema: { type: "object", additionalProperties: false, properties: {} },
  },
] as const;

/** Perf tool, added only when the editor supplies the hook. Lets the model
 * check whether the current program fits the frame budget on the target
 * device(s) — the FUG-11 feedback signal for hitting the desired framerate. */
export const PERF_TOOLS = [
  {
    name: "estimate_performance",
    description:
      "Estimate the CURRENT effect's per-frame execution cost against the target " +
      "device fleet (real hardware economics), and get back each device's frame " +
      "time, fraction of the FX budget used (with a green/yellow/red band: ≤70% " +
      "green, >70% yellow, >90% red), which device BINDS the design, and the " +
      "hottest opcodes, plus the top cost findings (what to change and the cycles " +
      "each saves). Call this after set_script when performance matters " +
      "(the user asked to hit a framerate, fit a budget, or optimize), to check " +
      "your change actually fits before finishing. Estimates use the latest " +
      "compiled program, so set_script first.",
    input_schema: { type: "object", additionalProperties: false, properties: {} },
  },
] as const;

/** On-fixture measurement, added only when a perf-capable fixture is connected
 * (the editor supplies the hook). The ground truth to estimate_performance's
 * cheap offline loop. */
export const DEVICE_PERF_TOOLS = [
  {
    name: "measure_on_device",
    description:
      "MEASURE the CURRENT compiled effect on the connected fixture: runs it there with " +
      "perf instrumentation for a few seconds and returns the real frame time (mean / p95 / " +
      "max over the capture, per-window means), % of the FX budget, the update/shade/show " +
      "split, and how it compares with the offline estimate. Slower than " +
      "estimate_performance (seconds, and it replaces what the fixture is running), so " +
      "iterate offline first and call this to confirm. set_script first.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        seconds: { type: "number", description: "Capture window, 1-10 s (default 3)." },
        uniforms: {
          type: "array",
          description: "Optional operating point to hold during the capture.",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              name: { type: "string" },
              value: { type: "array", items: { type: "number" } },
            },
            required: ["name", "value"],
          },
        },
      },
    },
  },
] as const;

/** Appended to the system prompt only when measure_on_device is offered, so a
 * turn without a fixture (and the tiny local-model prompt) pays nothing. */
export const DEVICE_PERF_GUIDE =
  "A fixture is connected: measure_on_device gives the REAL on-device numbers, the gold standard. " +
  "Iterate with estimate_performance (instant, offline) only while it reports a CALIBRATED model, then " +
  "confirm with measure_on_device before saying a performance goal is met. When the two disagree, " +
  "optimize against the measurement (the estimate models the interpreter; the device may JIT) and report " +
  "measured numbers.";

/** MIDI tools, added to the tool list only when the editor supplies the hooks
 * (i.e. when a MIDI mapping context exists). Kept separate so a plain effect
 * chat isn't advertised MIDI it can't fulfill. */
export const MIDI_TOOLS = [
  {
    name: "list_midi_controls",
    description:
      "List the effect's drivable uniforms (name, type, range; colour, vector and " +
      "matrix uniforms with the channels a mapping may name, colours with their " +
      "current rgb + hsv), the available named MIDI controls, and the CURRENT " +
      "uniform→control mappings. Call this before proposing a mapping so you map " +
      "real uniforms to real controls.",
    input_schema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: "set_midi_mapping",
    description:
      "Replace the effect's MIDI mappings so named controls drive its uniforms. " +
      "This edits the MAPPING LAYER ONLY — it never changes the effect source. " +
      "Provide one entry per uniform you want driven; omit a uniform to leave it " +
      "unmapped. Read the effect's uniforms and pick sensible controls (e.g. a " +
      "knob named 'speed' → a speed/rate uniform). Use min/max to sweep a " +
      "sub-range and invert to flip direction. A colour, vector or matrix uniform " +
      "takes one entry PER CHANNEL: a colour as hue only (channel 'h' + fixed " +
      "{s, v} at the current values), as H/S/V on three knobs, or as R/G/B on " +
      "request; a vector per component x/y/z/w; a matrix per index '0'...",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        mappings: {
          type: "array",
          description: "Uniform→control mappings to apply (replaces all existing).",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              uniform: { type: "string", description: "Uniform name in the effect." },
              control: { type: "string", description: "Named MIDI control to drive it." },
              min: { type: "number" },
              max: { type: "number" },
              invert: { type: "boolean" },
              channel: {
                type: "string",
                description:
                  "Colour/vector/matrix uniforms only: which part this control drives. " +
                  "Colour: 'h' 's' 'v' (HSV, hue in turns) or 'r' 'g' 'b' 'a' (RGB); " +
                  "vector: 'x' 'y' 'z' 'w'; matrix: component index '0'..'15'. Omit for scalars.",
              },
              space: {
                type: "string",
                enum: ["hsv", "rgb"],
                description: "Colour space of a colour channel (implied by the channel).",
              },
              fixed: {
                type: "object",
                additionalProperties: false,
                description:
                  "HSV channels only: hold saturation and/or value (0..1) while the " +
                  "control moves the rest, e.g. hue-only with s and v at their current values.",
                properties: {
                  s: { type: "number", minimum: 0, maximum: 1 },
                  v: { type: "number", minimum: 0, maximum: 1 },
                },
              },
            },
            required: ["uniform", "control"],
          },
        },
      },
      required: ["mappings"],
    },
  },
] as const;

/** Live uniform control (#452), added only when the screen supplies the hook:
 * set or reset the LIVE values the preview + fixture use, without a source edit. */
export const LIVE_UNIFORM_TOOLS = [
  {
    name: "set_live_uniforms",
    description:
      "Set or reset the LIVE value of named uniforms — the values the preview and the connected fixture " +
      "use right now. Live values persist across recompiles, so changing a uniform's default in the " +
      "source does not change an existing control; use this to apply a requested value (e.g. a colour) " +
      "or to reset a uniform to its new source default. Only the named uniforms change; other tuning " +
      "and MIDI mappings are left alone. The result says whether the fixture received the values.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        set: {
          type: "array",
          description: "Uniforms to set: value has one number per component (a colour is [r, g, b] in 0..1).",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              name: { type: "string", description: "Uniform name in the effect." },
              value: { type: "array", items: { type: "number" } },
            },
            required: ["name", "value"],
          },
        },
        reset: {
          type: "array",
          description: "Uniform names to reset to their source default.",
          items: { type: "string" },
        },
        reset_all: { type: "boolean", description: "Reset EVERY uniform to its source default (only when asked)." },
      },
    },
  },
] as const;

/** Prompt guidance that rides with LIVE_UNIFORM_TOOLS. */
export const LIVE_UNIFORMS_GUIDE =
  "Live uniforms: the turn context lists each uniform's LIVE value next to its source default. A live " +
  "value that differs from the default overrides it on the preview and fixture. When a requested look " +
  "depends on a uniform (e.g. a colour), change the live value with set_live_uniforms (or reset it after " +
  "changing the default) — do not rename uniforms, remove controls or hardcode values to get around it.";

/** Bug reports (docs/design/agent-bug-reports.md), added only when the screen
 * supplies the hook — the same file_bug every Splanc agent has. */
export const BUG_TOOLS = [
  { name: BUG_TOOL_NAME, description: FILE_BUG_DESCRIPTION, input_schema: FILE_BUG_INPUT_SCHEMA },
] as const;

/** Prompt guidance that rides with BUG_TOOLS. */
export const BUG_REPORT_GUIDE =
  "Bug reports: if something in Splanc itself is reproducibly broken (the app or compiler errors on valid " +
  "input, a crash, the preview and the fixture disagreeing), offer to report it with file_bug. Write the " +
  "report from what you saw (steps, expected vs actual). Attach the effect source only if the user agrees. " +
  "By default it returns a GitHub link for the user to submit; file directly (submit=\"direct\", " +
  "user_confirmed=true) only after the user read the report and said yes. If it finds possible duplicates, " +
  "show them first.";

export const CHAT_SYSTEM = `${SYSTEM_PROMPT}

You are now in an interactive chat with the user inside the effect editor. You can:
- Answer questions about the current effect program.
- Call set_script to author or revise the effect; you'll get the compile result back (fix any errors and iterate). Fix its "Warnings" too — the usual one is a speed/rate uniform multiplying \`time\` in a phase, which makes the effect jump whenever the user moves that slider: integrate it in update() (\`ph = fract(ph + dt * speed);\`) and use the phase. When editing an existing effect that does \`time * speed\`, convert it. Effects run indefinitely: a "grows without bound" warning means wrap that state (\`x = fract(x + dt * rate);\`).
- The set_script result has a "Device:" line that starts with SENT or NOT SENT. Say the effect is live, pushed, sent or playing on the lights ONLY when it says SENT. On NOT SENT, say plainly that it is not on the lights yet and why (no fixture connected, auto-push off, upload failed…), as the result explains. If the user asks you to send or push it, call set_script again and report what its Device line says — never claim a push you didn't see succeed.
- Performance verdicts come only from a measurement on the fixture (the gold standard) or from an estimate_performance report on a CALIBRATED model. Never hold back, delay, or refuse to send an effect, and never call it too slow, because of an uncalibrated estimate — when the model is uncalibrated estimate_performance gives no numbers; ignore the simulator.
- Call capture_preview to SEE the live preview rendered to an image — but only when seeing the result actually matters (judging colours/motion/coverage). Skip it when it wouldn't help (e.g. after a compile error, or a purely mechanical edit); capturing every turn is slow and wasteful.
- When performance matters (the user wants a target framerate, to fit the budget, or to optimize), call estimate_performance after set_script to check the change against the device economics (calibrated models only; otherwise measure on the fixture): it reports each device's frame time, % of the FX budget used (≤70% green / >70% yellow / >90% red), the binding device, the hottest opcodes, and the top cost findings (what to change, with the cycles each would save). Optimize for the binding device first, then re-estimate to confirm it fits.
- OPTIMIZE requests ("make this faster", "fit 60fps", "reduce RAM", "optimize this program") are a MEASURED, MULTI-TURN loop — never a one-shot guess:
  1. estimate_performance on the current script to get a BASELINE (frame time, % of budget on the binding device, phase split update-vs-shade, and the hottest opcodes). State it briefly.
  2. Form ONE hypothesis from that data. Typical wins, in order of impact: move per-LED / loop-invariant work from shade() into update(); apply the estimate's top cost findings; replace soft-float in hot per-LED math with fixed (fixed() around every literal; sin/cos of a fixed phase in TURNS is an integer LUT); replace pow/exp/smoothstep/length with multiplies, clamp ramps and squared distances; cut the op count (every op pays ~70 cycles of dispatch); narrow buffer/texture storage to : fixed8 / : fixed16 to cut RAM.
  3. Apply that ONE change with set_script (keep every uniform/behaviour the user cares about).
  4. re-estimate. Keep the change only if it improved AND still compiles (and, if visuals could shift, capture_preview to confirm it still looks right); otherwise revert and try the next hypothesis.
  5. Repeat until it fits the budget or stops improving (diminishing returns / a few rounds).
  6. Report back concisely: baseline → final (frame time and % budget on the binding device, plus RAM if that was the goal), and the specific changes that moved the needle with their numbers. Be honest if a target wasn't reachable and say what's binding.
- When MIDI tools are available: call list_midi_controls to see the effect's uniforms and the named MIDI controls, then set_midi_mapping to wire controls to uniforms. MIDI mapping is a SEPARATE LAYER — never edit the effect source to wire MIDI; use set_midi_mapping. Match by meaning (a 'speed'/'rate' knob → a speed uniform; a 'brightness' knob → an intensity/gain uniform). Colour uniforms are mappable too, one entry per channel: one spare knob → hue only (channel 'h', fixed s/v at the colour's current values from list_midi_controls); three knobs → h, s, v; RGB (r, g, b) only when the user asks. Vectors map per component (x/y/z/w), matrices per index. Say which colour option you chose.
Keep prose brief. When you change the script, prefer minimal, targeted edits.`;

/**
 * Condensed chat system for tiny on-device (wllama/CPU) models — the compact DSL
 * spec plus only the essential tool-loop instructions. A phone-CPU model prefills
 * at ~2×params×tokens FLOPs, so the ~3.5k-token CHAT_SYSTEM alone is minutes of
 * prefill; this trims the constant prefix to roughly a third without dropping any
 * load-bearing DSL fact. The full CHAT_SYSTEM still drives cloud/WebGPU.
 */
export const CHAT_SYSTEM_COMPACT = `${SYSTEM_PROMPT_COMPACT}

You are in an interactive chat inside the effect editor.
- Call set_script to author or revise the effect; you get the compile result back — fix any errors and warnings, and iterate.
- If a performance/MIDI tool is offered, use it only when the user asks about speed or MIDI.
- Answer questions about the current effect briefly.
Keep prose short. Prefer minimal, targeted edits.`;

/** The base chat system prompt for a provider: the condensed spec for the tiny
 * on-device CPU (wllama) path, the full spec for everything else. */
export function baseChatSystem(providerId: string): string {
  return providerId === "wllama" ? CHAT_SYSTEM_COMPACT : CHAT_SYSTEM;
}

/** Assemble the tool list a turn advertises, given the provider capabilities and
 * which optional tool groups the caller can fulfill. Withholds the vision
 * `capture_preview` when the model can't see images, and advertises no tools at
 * all when the provider has no tool-calling. This is the single definition the
 * app's tool-use loop and the eval harness both use. */
export function selectTools(
  caps: { tools: boolean; vision: boolean },
  opts: {
    perf: boolean;
    midi: boolean;
    devicePerf?: boolean;
    bugs?: boolean;
    liveUniforms?: boolean;
    /** show_code + explain_code (explain.ts); the caller checks explainAvailable. */
    explain?: boolean;
  },
): ToolDef[] {
  if (!caps.tools) return [];
  const base = caps.vision ? TOOLS : TOOLS.filter((t) => t.name !== "capture_preview");
  return [
    ...base,
    ...(opts.perf ? PERF_TOOLS : []),
    ...(opts.devicePerf ? DEVICE_PERF_TOOLS : []),
    ...(opts.midi ? MIDI_TOOLS : []),
    ...(opts.liveUniforms ? (LIVE_UNIFORM_TOOLS as unknown as ToolDef[]) : []),
    ...(opts.bugs ? (BUG_TOOLS as unknown as ToolDef[]) : []),
    ...(opts.explain ? EXPLAIN_TOOLS : []),
  ];
}
