/**
 * Compile failures after agent edits (src/feedback/compileFailure.ts,
 * docs/design/agent-feedback.md): signature normalization, the masked snippet,
 * retry tracking (did the next attempt fix it, attempts to success), dedupe and
 * batching by signature, the opt-out path, human edits never logged, the report
 * passing intake validation, and the triage ranking. Plus the Settings ▸ AI
 * switch (appCompileTelemetry.ts / aiSettings.ts).
 */

import "./moduleStubs";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { installFakeDom, asFake, fire, textOf, type FakeElement } from "./fakeDom";

installFakeDom();

import { validateFeedbackReport } from "../src/feedback/agentTrace";
import {
  COMPILE_BATCH,
  COMPILE_TELEMETRY_DEFAULT,
  CompileFailureTracker,
  buildCompileFailureReport,
  classifyCompileError,
  parseTelemetryMode,
  rankCompileFailures,
  renderCompileRanking,
  snippetWindow,
  type CompileAttempt,
  type CompileTelemetryMode,
  type TrackerOptions,
} from "../src/feedback/compileFailure";
import { compileBubbleState, compileTelemetryMode, recordEditorCompile, setCompileTelemetryMode } from "../src/feedback/appCompileTelemetry";
import type { KeyValue } from "../src/feedback/feedbackQueue";
import { compileReportsGroup } from "../src/ui/screens/aiSettings";
import { compileFailureNote, maybeCompileFailureBubble } from "../src/ui/screens/compileFailureBubble";

const sig = (msg: string, src: string, line = 1, col = 1) => classifyCompileError({ line, col, msg }, src).signature;

describe("signature normalization", () => {
  test("a ternary (the `?` token) is unsupported:ternary, wherever the message comes from", () => {
    const src = "vec3 shade(Led led) {\n  float x = led.u > 0.5 ? 1.0 : 0.0;\n  return vec3(x);\n}";
    assert.equal(sig("unexpected Sym('?') in expression", src, 2, 25), "unsupported:ternary");
    assert.equal(sig("expected ';'", src, 2, 25), "unsupported:ternary");
    assert.equal(classifyCompileError({ line: 2, col: 25, msg: "unexpected Sym('?') in expression" }, src).construct, "ternary");
  });

  test("`else if` is unsupported:else_if", () => {
    const src = "vec3 shade(Led led) {\n  if (a) { x = 1.0; } else if (b) { x = 2.0; }\n}";
    const col = src.split("\n")[1]!.indexOf("if (b)") + 1;
    assert.equal(sig("expected '{'", src, 2, col), "unsupported:else_if");
    assert.equal(sig(`unexpected token Ident("if")`, src, 2, col), "unsupported:else_if");
  });

  test("unknown functions keep their name; unknown identifiers only when foreign (GLSL / Shadertoy)", () => {
    assert.equal(sig("unknown function 'fract2'", "x"), "unknown_fn:fract2");
    assert.equal(sig("unknown function 'smoothstep'", "x"), "unknown_fn:smoothstep");
    assert.equal(sig("unknown identifier 'iTime'", "x"), "unknown_ident:iTime");
    assert.equal(sig("unknown identifier 'gl_FragCoord'", "x"), "unknown_ident:gl_FragCoord");
    assert.equal(sig("unknown identifier 'PI'", "x"), "unknown_ident:PI");
    // A user's own name never reaches the signature.
    assert.equal(sig("unknown identifier 'annasLamp'", "x"), "unknown_ident:other");
    assert.equal(sig("unknown identifier", "x"), "unknown_ident:other");
  });

  test("similar failures aggregate: numbers, names and positions don't change the signature", () => {
    assert.equal(sig("too many locals (over the local slot budget)", "x"), sig("too many locals (over the local slot budget)", "y"));
    assert.equal(sig("type mismatch: Float vs Vec3", "x"), sig("type mismatch: Int vs Vec2", "x"));
    assert.equal(sig("type mismatch: Float vs Vec3", "x"), "type:mismatch");
    assert.equal(sig("vec3() needs 3 components, got 2", "x"), sig("vec4() needs 4 components, got 3", "x"));
  });

  test("GLSL-isms at a parse error are named by construct", () => {
    const at = (line: string, needle: string, msg = "expected ';'") => sig(msg, line, 1, line.indexOf(needle) + 1);
    assert.equal(at("  i++;", "++"), "unsupported:increment");
    assert.equal(at("  x += 1.0;", "+="), "unsupported:compound_assign");
    assert.equal(at("#define PI 3.14", "#", "unexpected Sym('#') in expression"), "unsupported:preprocessor");
    assert.equal(at("  switch (m) {", "switch", `unexpected token Ident("switch")`), "unsupported:switch");
    assert.equal(at("  while (x < 1.0) {", "while"), "unsupported:while");
    assert.equal(at("  float y = 1.0f;", "1.0f"), "unsupported:float_suffix");
    assert.equal(at("  int m = a << 2;", "<<"), "unsupported:bitwise");
    assert.equal(at("void f(inout float x) {", "inout"), "unsupported:param_qualifier");
  });

  test("unknown types name the GLSL type, never a user's word", () => {
    assert.equal(sig("unknown type", "  ivec2 p = ivec2(1, 2);", 1, 3), "unknown_type:ivec2");
    assert.equal(sig("unknown type", "  Mood m;", 1, 3), "unknown_type:other");
  });

  test("other parse errors keep the token class, and nothing breaks on odd input", () => {
    assert.equal(sig("unexpected Sym('@') in expression", "a @ b", 1, 3), "parse:unexpected_at");
    assert.equal(sig("expected ';'", "a b", 1, 3), "parse:expected_semicolon");
    assert.match(sig("some brand new message 42", ""), /^other:/);
    assert.match(sig("", ""), /^other:/);
    assert.equal(sig("unknown identifier 'constructor'", "x"), "unknown_ident:other");
    assert.match(sig(`unexpected token Ident("toString")`, "toString", 1, 1), /^parse:unexpected_ident$/);
  });

  test("signatures only use [a-z0-9_:.] and identifier characters", () => {
    for (const m of ["unknown function 'a\"b<c>'", "matrix operator '%' is not supported (use * + -)", "unexpected Sym2(['&', '&']) in expression"]) {
      assert.match(sig(m, "x & y", 1, 3), /^[A-Za-z0-9_:.]+$/);
    }
  });
});

describe("the snippet", () => {
  const src = [
    "// Anna's birthday lights, wifi password hunter2",
    "uniform vec3 tint; // the colour Bob likes",
    'float x = led.u > 0.5 ? 1.0 : 0.0; // "secret"',
    "return vec3(x);",
    "}",
  ].join("\n");

  test("at most three lines around the error, comments and string contents removed", () => {
    const s = snippetWindow(src, 3, 19);
    assert.equal(s.start, 2);
    assert.equal(s.lines.length, 3);
    assert.equal(s.line, 3);
    const all = s.lines.join("\n");
    assert.ok(!all.includes("Bob") && !all.includes("secret") && !all.includes("Anna") && !all.includes("hunter2"));
    assert.ok(all.includes("? 1.0 : 0.0"));
  });

  test("runs the redactor over each line (e-mail, ws URL, IP)", () => {
    const leak = 'float t = 1.0; texture t2 = "ws://10.0.0.7/x"; let a = me@example.com;';
    const s = snippetWindow(`a\n${leak}\nb`, 2, 5, (x) => x.replace(/[\w.]+@[\w.]+/g, "[email]").replace(/\d+\.\d+\.\d+\.\d+/g, "[ip]"));
    const all = s.lines.join("\n");
    assert.ok(!all.includes("me@example.com"));
    assert.ok(!all.includes("10.0.0.7"));
  });

  test("a very long line is cut to a window around the column", () => {
    const long = `${"a".repeat(500)}?${"b".repeat(500)}`;
    const s = snippetWindow(long, 1, 501);
    assert.ok(s.lines[0]!.length <= 170);
    assert.ok(s.lines[0]!.includes("?"));
  });

  test("first and last lines clamp", () => {
    assert.deepEqual(snippetWindow("x\ny", 1, 1).lines, ["x", "y"]);
    assert.equal(snippetWindow("x", 9, 1).line, 1);
  });
});

// -- the tracker -----------------------------------------------------------------------

function memKv(): KeyValue & { m: Map<string, string> } {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

const TERNARY = "vec3 shade(Led led) {\n  return vec3(led.u > 0.5 ? 1.0 : 0.0);\n}";
const ELSEIF = "vec3 shade(Led led) {\n  if (a) { } else if (b) { }\n}";
const GOOD = "vec3 shade(Led led) {\n  return vec3(step(0.5, led.u));\n}";
const fail = (source: string, msg: string, line: number, col: number, extra: Partial<CompileAttempt> = {}): CompileAttempt => ({
  source,
  ok: false,
  diagnostics: [{ line, col, msg }],
  origin: "agent",
  path: "mcp",
  tool: "compile_effect",
  compiler: "1.20.0",
  provider: "claude-ai",
  model: null,
  ...extra,
});
const ok = (extra: Partial<CompileAttempt> = {}): CompileAttempt => ({ ...fail(GOOD, "", 0, 0), ok: true, diagnostics: [], ...extra });
const ternary = (extra: Partial<CompileAttempt> = {}) => fail(TERNARY, "unexpected Sym('?') in expression", 2, 27, extra);
const elseIf = (extra: Partial<CompileAttempt> = {}) => fail(ELSEIF, "expected '{'", 2, ELSEIF.split("\n")[1]!.indexOf("if (b)") + 1, extra);

function harness(mode: CompileTelemetryMode = "minimal") {
  let t = Date.UTC(2026, 11, 17, 1);
  const batches: Parameters<TrackerOptions["sink"]>[0][] = [];
  const state = { mode };
  const kv = memKv();
  const tracker = new CompileFailureTracker({ mode: () => state.mode, now: () => t, kv, sink: (b) => batches.push(b) });
  return { tracker, batches, state, kv, advance: (ms: number) => void (t += ms) };
}

describe("retry tracking", () => {
  test("a failure the next attempt fixes: next=fixed, attempts_to_fix=1", () => {
    const h = harness();
    h.tracker.attempt(ternary());
    assert.equal(h.batches.length, 0, "waits for the next attempt");
    h.tracker.attempt(ok());
    assert.equal(h.batches.length, 1);
    const g = h.batches[0]!.groups[0]!;
    assert.equal(g.signature, "unsupported:ternary");
    assert.deepEqual(g.next, { fixed: 1 });
    assert.deepEqual(g.resolution, { fixed: 1 });
    assert.deepEqual(g.attempts_to_fix, [1]);
  });

  test("three tries to fix: each failure says what its next attempt did and how far the fix was", () => {
    const h = harness();
    h.tracker.attempt(ternary());
    h.tracker.attempt(ternary());
    h.tracker.attempt(elseIf());
    h.tracker.attempt(ok());
    const by = Object.fromEntries(h.batches[0]!.groups.map((g) => [g.signature, g]));
    assert.deepEqual(by["unsupported:ternary"]!.next, { failed_same: 1, failed_other: 1 });
    assert.deepEqual(by["unsupported:ternary"]!.attempts_to_fix, [3, 2]);
    assert.deepEqual(by["unsupported:else_if"]!.next, { fixed: 1 });
    assert.deepEqual(by["unsupported:else_if"]!.attempts_to_fix, [1]);
  });

  test("an episode nobody fixes is abandoned after the idle time", () => {
    const h = harness();
    h.tracker.attempt(ternary());
    h.advance(COMPILE_BATCH.idleMs - 1);
    assert.equal(h.tracker.tick(), false);
    h.advance(2);
    assert.equal(h.tracker.tick(), true);
    const g = h.batches[0]!.groups[0]!;
    assert.deepEqual(g.resolution, { abandoned: 1 });
    assert.deepEqual(g.next, { none: 1 });
    assert.deepEqual(g.attempts_to_fix, []);
  });

  test("the state survives a restart (the CLI's process per call)", () => {
    const h = harness();
    h.tracker.attempt(ternary());
    const again = new CompileFailureTracker({ mode: () => "minimal", now: () => Date.UTC(2026, 11, 17, 1) + 1, kv: h.kv, sink: (b) => h.batches.push(b) });
    again.attempt(ok());
    assert.deepEqual(h.batches[0]!.groups[0]!.next, { fixed: 1 });
  });
});

describe("human edits", () => {
  test("a human compile is never recorded, failing or not", () => {
    const h = harness();
    h.tracker.attempt(ternary({ origin: "human" }));
    h.tracker.attempt(elseIf({ origin: "human" }));
    h.tracker.tick(true);
    assert.equal(h.batches.length, 0);
    assert.deepEqual(h.tracker.pending(), { open: [], done: [] });
  });

  test("a human edit after an agent failure ends the episode as human_edit (the agent didn't fix it)", () => {
    const h = harness();
    h.tracker.attempt(ternary());
    h.tracker.attempt(ok({ origin: "human" }));
    h.tracker.tick(true);
    const g = h.batches[0]!.groups[0]!;
    assert.deepEqual(g.next, { human_edit: 1 });
    assert.deepEqual(g.resolution, { human_edit: 1 });
    assert.equal(g.count, 1);
  });

  test("the app records an editor compile as human unless it came from set_script", () => {
    const kv = globalThis.localStorage;
    kv.clear();
    recordEditorCompile("web-editor", { source: TERNARY, ok: false, diagnostics: [{ line: 2, col: 27, msg: "unexpected Sym('?') in expression" }], origin: "human" });
    assert.equal(kv.getItem("splanc.compileFailures.v1.web-editor")?.includes("ternary") ?? false, false);
    recordEditorCompile("web-editor", { source: TERNARY, ok: false, diagnostics: [{ line: 2, col: 27, msg: "unexpected Sym('?') in expression" }], origin: "agent" });
    assert.ok(kv.getItem("splanc.compileFailures.v1.web-editor")!.includes("unsupported:ternary"));
    kv.clear();
  });

  test("a compiler download failure is not the program's fault: skipped", () => {
    const h = harness();
    h.tracker.attempt(ternary({ unavailable: true }));
    assert.deepEqual(h.tracker.pending(), { open: [], done: [] });
  });
});

describe("dedupe and batching", () => {
  test("a looping agent makes ONE report per interval, aggregated by signature", () => {
    const h = harness();
    // The first episode reports at once (nothing sent yet).
    h.tracker.attempt(ternary());
    h.tracker.attempt(ok());
    assert.equal(h.batches.length, 1);
    // Then 50 more fail/fix cycles within the interval: no new report…
    for (let i = 0; i < 50; i++) {
      h.tracker.attempt(i % 2 ? ternary() : elseIf());
      h.tracker.attempt(ok());
      h.advance(1000);
    }
    assert.equal(h.batches.length, 1);
    // …until the interval passes: one report with two groups, counted.
    h.advance(COMPILE_BATCH.minIntervalMs);
    assert.equal(h.tracker.tick(), true);
    assert.equal(h.batches.length, 2);
    const groups = h.batches[1]!.groups;
    assert.deepEqual(groups.map((g) => [g.signature, g.count]).sort(), [["unsupported:else_if", 25], ["unsupported:ternary", 25]]);
    for (const g of groups) assert.ok(g.examples.length <= COMPILE_BATCH.examplesPerGroup);
  });

  test("the same snippet is one example; a daily cap stops examples, never counts", () => {
    const h = harness();
    for (let round = 0; round < 10; round++) {
      h.tracker.attempt(ternary());
      h.tracker.attempt(ok());
      h.advance(COMPILE_BATCH.minIntervalMs);
      h.tracker.tick();
    }
    const examples = h.batches.reduce((n, b) => n + b.groups[0]!.examples.length, 0);
    assert.equal(h.batches.length, 10);
    assert.equal(examples, Math.min(10, COMPILE_BATCH.examplesPerDay));
    assert.ok(h.batches[9]!.groups[0]!.examples_capped);
    assert.equal(h.batches[9]!.groups[0]!.count, 1);
  });
});

describe("opt-out and modes", () => {
  test("default off: nothing is sent, but the counts stay on the device (no message, snippet or program)", () => {
    assert.equal(COMPILE_TELEMETRY_DEFAULT, "off");
    const h = harness("off");
    const secret = `// my secret plan\n${TERNARY}`;
    assert.equal(h.tracker.attempt(fail(secret, "unexpected Sym('?') in expression", 3, 27))?.signature, "unsupported:ternary");
    h.tracker.attempt(ternary());
    h.tracker.attempt(ok());
    h.advance(COMPILE_BATCH.minIntervalMs * 3);
    assert.equal(h.tracker.tick(true), false);
    assert.equal(h.batches.length, 0);
    assert.deepEqual(h.tracker.localCounts(), { "unsupported:ternary": 2 });
    const stored = [...h.kv.m.values()].join("");
    assert.ok(!stored.includes("secret") && !stored.includes("? 1.0"), "no source or snippet kept while off");
    assert.ok(!stored.includes("unexpected Sym"), "no message kept while off");
  });

  test("a later opt-in sends the counts and retry outcomes, but no example from before it", () => {
    const h = harness("off");
    h.tracker.attempt(ternary());
    h.tracker.attempt(ok());
    h.state.mode = "minimal";
    h.tracker.attempt(elseIf());
    h.tracker.attempt(ok());
    h.advance(COMPILE_BATCH.minIntervalMs * 2);
    h.tracker.tick(true);
    const groups = h.batches.flatMap((b) => b.groups);
    const by = Object.fromEntries(groups.map((g) => [g.signature, g]));
    assert.equal(by["unsupported:ternary"]!.count, 1);
    assert.deepEqual(by["unsupported:ternary"]!.next, { fixed: 1 });
    assert.deepEqual(by["unsupported:ternary"]!.examples, [], "recorded before the opt-in: no example");
    assert.equal(by["unsupported:else_if"]!.examples.length, 1);
  });

  test("switching back off stops sending at once", () => {
    const h = harness("minimal");
    h.tracker.attempt(ternary());
    h.state.mode = "off";
    h.tracker.attempt(ok());
    h.tracker.tick(true);
    assert.equal(h.batches.length, 0);
  });

  test("minimal never carries the program or the conversation; full does", () => {
    const secret = `// my secret plan\n${TERNARY}`;
    for (const mode of ["minimal", "full"] as const) {
      const h = harness(mode);
      h.tracker.attempt(fail(secret, "unexpected Sym('?') in expression", 3, 27));
      h.tracker.attempt(ok());
      const r = buildCompileFailureReport({
        id: "abcdefgh12345",
        surface: "web-editor",
        app: { version: "1.2.3", commit: null, browser: "Chrome on Android" },
        batch: h.batches[0]!,
        conversation: [{ role: "user", text: "make it pulse for my secret plan" }],
      });
      const json = JSON.stringify(r);
      if (mode === "minimal") {
        assert.ok(!json.includes("secret plan"), "no program, comment or conversation");
        assert.deepEqual([...r.omitted].sort(), ["conversation", "source"]);
        assert.equal(r.sections.conversation, undefined);
      } else {
        assert.ok(r.sections.compile!.groups[0]!.examples[0]!.source!.includes("secret plan"));
        assert.equal(r.sections.conversation![0]!.text, "make it pulse for my secret plan");
        assert.deepEqual(r.omitted, []);
      }
    }
  });

  test("the mode setting parses loosely and defaults to the shipped default", () => {
    assert.equal(parseTelemetryMode("OFF"), "off");
    assert.equal(parseTelemetryMode("0"), "off");
    assert.equal(parseTelemetryMode("full"), "full");
    assert.equal(parseTelemetryMode("on"), "minimal");
    assert.equal(parseTelemetryMode("bogus"), null);
    const kv = memKv();
    assert.equal(compileTelemetryMode(kv), COMPILE_TELEMETRY_DEFAULT);
    setCompileTelemetryMode("off", kv);
    assert.equal(compileTelemetryMode(kv), "off");
  });

  test("off in the app: the failure is reported to the screen (for the bubble) and only counted", () => {
    const kv = globalThis.localStorage;
    kv.clear();
    setCompileTelemetryMode("off");
    const d = recordEditorCompile("web-acid", { source: TERNARY, ok: false, diagnostics: [{ line: 2, col: 27, msg: "unexpected Sym('?') in expression" }], origin: "agent" });
    assert.deepEqual(d, { line: 2, col: 27, msg: "unexpected Sym('?') in expression" });
    const st = kv.getItem("splanc.compileFailures.v1.web-acid")!;
    assert.ok(st.includes("unsupported:ternary"));
    assert.ok(!st.includes("? 1.0"));
    // A human's failing compile is never one the bubble offers.
    assert.equal(recordEditorCompile("web-acid", { source: TERNARY, ok: false, diagnostics: [{ line: 2, col: 27, msg: "x" }], origin: "human" }), null);
    kv.clear();
  });
});

describe("the report", () => {
  function report() {
    const h = harness();
    h.tracker.attempt(ternary({ path: "web-editor", tool: "set_script", provider: "anthropic", model: "claude-sonnet-5-5" }));
    h.tracker.attempt(ok());
    return buildCompileFailureReport({
      id: "abcdefgh12345",
      surface: "web-editor",
      app: { version: "1.2.3", commit: "abc", browser: "Chrome on Android" },
      batch: h.batches[0]!,
    });
  }

  test("passes the relay's intake validation as reason fx_compile_failure, section compile", () => {
    const r = report();
    const v = validateFeedbackReport(JSON.stringify(r));
    assert.ok(v.ok, v.ok ? "" : v.message);
    assert.deepEqual(v.report.reasons, ["fx_compile_failure"]);
    assert.equal(v.report.signal.tool, "fx_compile");
    assert.equal(v.report.signal.error, "unsupported:ternary");
    assert.equal(v.report.signature, r.signature, "the relay recomputes the same signature");
    assert.equal(r.ai["model"], "claude-sonnet-5-5");
    assert.equal(r.sections.compile!.groups[0]!.models["anthropic/claude-sonnet-5-5"], 1);
  });

  test("fits the intake's size limit even with many big programs", () => {
    const h = harness("full");
    for (let i = 0; i < 40; i++) {
      h.tracker.attempt(fail(`${"x".repeat(5000)}\n${TERNARY}`, `unknown function 'f${i}'`, 2, 1));
      h.tracker.attempt(ok());
    }
    h.tracker.tick(true);
    const all = h.batches.flatMap((b) => b.groups);
    const r = buildCompileFailureReport({
      id: "abcdefgh12345",
      surface: "mcp",
      app: { version: "1", commit: null, browser: "node" },
      batch: { ...h.batches[0]!, groups: all },
      conversation: Array.from({ length: 30 }, () => ({ role: "user" as const, text: "y".repeat(4000) })),
    });
    assert.ok(JSON.stringify(r).length <= 96 * 1024);
    assert.ok(validateFeedbackReport(JSON.stringify(r)).ok);
  });
});

describe("triage ranking", () => {
  test("signatures rank by agent-retry cost (attempts to fix; never-fixed costs most), with examples", () => {
    const h = harness();
    // ternary: 3 failures, all fixed on the next try (cost 3).
    for (let i = 0; i < 3; i++) {
      h.tracker.attempt(ternary());
      h.tracker.attempt(ok());
      h.advance(COMPILE_BATCH.minIntervalMs);
    }
    // else_if: 1 failure, abandoned (cost UNFIXED_COST = 5).
    h.tracker.attempt(elseIf());
    h.advance(COMPILE_BATCH.idleMs + COMPILE_BATCH.minIntervalMs);
    h.tracker.tick();
    const reports = h.batches.map((b, i) =>
      buildCompileFailureReport({ id: `abcdefgh${i}0000`, surface: "mcp", app: { version: "1", commit: null, browser: "node" }, batch: b }),
    );
    const rows = rankCompileFailures(reports);
    assert.deepEqual(rows.map((r) => [r.signature, r.count, r.retryCost]), [["unsupported:else_if", 1, 5], ["unsupported:ternary", 3, 3]]);
    assert.equal(rows[1]!.fixedNext, 3);
    assert.equal(rows[1]!.meanAttemptsToFix, 1);
    assert.equal(rows[0]!.unfixed, 1);
    const text = renderCompileRanking(rows);
    assert.match(text, /1\. unsupported:else_if {2}cost 5/);
    assert.match(text, />\s*2 \| .*else if/);
  });

  test("reports from older relays without a compile section rank as empty", () => {
    assert.deepEqual(rankCompileFailures([{ sections: {} }]), []);
    assert.equal(renderCompileRanking([]), "no compile-failure reports");
  });
});

const segButtons = (g: FakeElement) => g.querySelectorAll(".settings-seg button");

describe("Settings ▸ AI ▸ AI compile-error reports", () => {
  const click = (b: FakeElement) => void fire(b, "click");

  test("off by default; turning it on shows the code+conversation switch (off); off hides it again", () => {
    globalThis.localStorage.clear();
    const g = asFake(compileReportsGroup());
    assert.match(textOf(g), /AI compile-error reports/);
    assert.match(textOf(g), /never reported/);
    assert.match(textOf(g), /Off: nothing is sent/);
    let segs = segButtons(g);
    assert.equal(segs.length, 2);
    assert.ok(segs[0]!.classList.contains("on"), "Off selected");
    click(segs[1]!);
    assert.equal(compileTelemetryMode(), "minimal");
    segs = segButtons(g);
    assert.equal(segs.length, 4);
    assert.ok(segs[2]!.classList.contains("on"), "include code: Off");
    click(segs[3]!);
    assert.equal(compileTelemetryMode(), "full");
    click(segButtons(g)[0]!);
    assert.equal(compileTelemetryMode(), "off");
    assert.equal(segButtons(g).length, 2, "the include switch goes away with reports off");
    globalThis.localStorage.clear();
  });

  test("arriving from the bubble highlights the group once", () => {
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem("splanc.settingsFocus", "compile-telemetry");
    assert.ok(asFake(compileReportsGroup()).classList.contains("settings-group--focus"));
    assert.ok(!asFake(compileReportsGroup()).classList.contains("settings-group--focus"));
    globalThis.localStorage.clear();
  });
});

describe("the first-failure bubble", () => {
  const D = { line: 2, col: 27, msg: "unknown function 'fract2'" };
  const buttons = (b: FakeElement) => b.querySelectorAll("button");
  const byLabel = (b: FakeElement, re: RegExp) => buttons(b).find((x) => re.test(textOf(x)) || re.test(x.getAttribute("aria-label") ?? ""))!;

  test("shows once per install, only while reports are off", () => {
    globalThis.localStorage.clear();
    assert.equal(compileBubbleState(), null);
    const first = maybeCompileFailureBubble({ diagnostic: D, onSend: () => undefined });
    assert.ok(first, "the first AI compile failure offers it");
    assert.match(textOf(asFake(first)), /line 2: unknown function 'fract2'/);
    assert.equal(compileBubbleState(), "shown");
    assert.equal(maybeCompileFailureBubble({ diagnostic: D }), null, "never twice, even if ignored");
    globalThis.localStorage.clear();
    setCompileTelemetryMode("minimal");
    assert.equal(maybeCompileFailureBubble({ diagnostic: D }), null, "already opted in: nothing to offer");
    globalThis.localStorage.clear();
  });

  test("two separate actions plus a dismiss; each one removes it for good", () => {
    globalThis.localStorage.clear();
    const parent = asFake(document.createElement("div"));
    let sent = 0;
    const b = asFake(maybeCompileFailureBubble({ diagnostic: D, onSend: () => void sent++ })!);
    parent.appendChild(b);
    assert.equal(b.querySelectorAll(".cfb-actions button").length, 2);
    fire(byLabel(b, /Send feedback for this error/), "click");
    assert.equal(sent, 1);
    assert.equal(compileBubbleState(), "sent");
    assert.equal(parent.children.length, 0);

    globalThis.localStorage.clear();
    const d = asFake(maybeCompileFailureBubble({ diagnostic: D })!);
    parent.appendChild(d);
    assert.equal(d.querySelectorAll(".cfb-actions button").length, 1, "no sheet here: only the opt-in");
    fire(byLabel(d, /Dismiss/), "click");
    assert.equal(compileBubbleState(), "dismissed");
    assert.equal(parent.children.length, 0);
    globalThis.localStorage.clear();
  });

  test("opt-in from the bubble: to Settings ▸ AI with the switch in focus, and turning it on there sends", () => {
    globalThis.localStorage.clear();
    location.hash = "#/effects";
    const b = asFake(maybeCompileFailureBubble({ diagnostic: D, onSend: () => undefined })!);
    fire(byLabel(b, /Turn on automatic reports/), "click");
    assert.equal(compileBubbleState(), "optin");
    assert.equal(location.hash, "#/settings/ai");
    const g = asFake(compileReportsGroup());
    assert.ok(g.classList.contains("settings-group--focus"));
    fire(segButtons(g)[1]!, "click");
    assert.equal(compileTelemetryMode(), "minimal");
    // The pre-filled note for the report sheet names the error.
    assert.equal(compileFailureNote(D), "The AI's edit didn't compile: line 2: unknown function 'fract2'");
    globalThis.localStorage.clear();
  });
});
