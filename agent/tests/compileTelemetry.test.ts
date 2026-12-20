/**
 * Compile failures after agent edits, on the MCP hub (src/compileTelemetry.ts,
 * docs/design/agent-feedback.md): every compiling tool call (compile_effect,
 * deploy_effect, …) is one agent attempt, classified from the REAL compiler's
 * diagnostics; the next attempt's outcome is tracked; resolved failures become
 * one private report through the outbox to the relay's feedback store; the
 * triage view (`splanc-agent feedback compile`) ranks the signatures. Mode
 * "off" (the default: opt-in) sends nothing and keeps only counts, and a server
 * without telemetry (tests, embeddings) never reports.
 */

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { rankCompileFailures, renderCompileRanking, type CompileTelemetryMode } from "../../web/src/feedback/compileFailure";
import type { KeyValue } from "../../web/src/feedback/feedbackQueue";
import { CompileTelemetry, FileKv, agentPathOf, saveTelemetryMode, telemetryMode } from "../src/compileTelemetry";
import { compileReports, renderReport } from "../src/feedback";
import { loadFxHost } from "../src/fxhost";
import { Hub } from "../src/hub";
import { RelayHost } from "../src/relayHost";
import { createServer } from "../src/server";
import { FakePlayer, yFixture } from "./fakePlayer";

const WASM_ROOT = resolve(process.env["AGENT_WASM_ROOT"] ?? "wasm");
const SCRATCH = mkdtempSync(join(tmpdir(), "splanc-compiletelemetry-test-"));
process.env["SPLANC_CACHE_DIR"] = join(SCRATCH, "cache");
process.env["SPLANC_CONFIG_DIR"] = join(SCRATCH, "config");
delete process.env["SPLANC_COMPILE_TELEMETRY"];

const ADMIN = "test-feedback-admin-token";
const GOOD = "vec3 shade(Led led) { return vec3(0.0, 0.0, fract(led.uv.x)); }\n";
// GLSL-isms the language lacks (and nobody is adding): a made-up builtin and a #define.
const UNKNOWN_FN = "vec3 shade(Led led) {\n  float x = fract2(led.uv.x);\n  return vec3(x);\n}\n";
const DEFINE = "#define SPEED 2.0\nvec3 shade(Led led) { return vec3(led.uv.x); }\n";

let host: RelayHost;
let relay = "";
let player: FakePlayer;
let hub: Hub;

before(async () => {
  await loadFxHost(WASM_ROOT);
  host = new RelayHost({ trustProxy: true, bugs: { FEEDBACK_ADMIN_TOKEN: ADMIN } });
  relay = await host.listen();
  player = new FakePlayer({ name: "Kitchen Lamp" });
  player.bundle = yFixture();
  await player.start();
  player.serveManifest();
  hub = new Hub({ root: WASM_ROOT, hosts: [player.host], mdns: false, config: { players: {}, groups: {}, poses: {} }, persist: () => undefined, registryDeps: { sweepHosts: () => [] } });
});

after(async () => {
  hub.close();
  await player.stop();
  await host.close();
});

function memKv(): KeyValue & { m: Map<string, string> } {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

function telemetry(mode: CompileTelemetryMode = "minimal", kv: KeyValue = memKv(), relayBase = relay): { t: CompileTelemetry; posts: string[] } {
  const posts: string[] = [];
  const t = new CompileTelemetry({
    relay: relayBase,
    kv,
    app: { version: "9.9.9-test", commit: null, browser: "node test" },
    mode: () => mode,
    fetch: (input, init) => {
      posts.push(String(input));
      return fetch(input, init);
    },
  });
  return { t, posts };
}

async function client(t: CompileTelemetry | null, name = "compile-telemetry-test"): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(hub, { ...(t ? { compileTelemetry: t } : {}), bugs: { surface: "mcp", relay: "" } }).connect(a);
  const c = new Client({ name, version: "1.0" });
  await c.connect(b);
  return c;
}

const call = async (c: Client, name: string, args: Record<string, unknown>) => {
  const r = (await c.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  return { isError: r.isError === true, text: r.content.map((x) => x.text).join("\n") };
};

describe("compile failures after agent edits (MCP hub)", () => {
  test("the real compiler's errors classify: unknown_fn:fract2, unsupported:preprocessor", async () => {
    const { t } = telemetry();
    const c = await client(t);
    const r1 = await call(c, "compile_effect", { source: UNKNOWN_FN });
    assert.match(r1.text, /fract2/);
    const r2 = await call(c, "compile_effect", { source: DEFINE });
    const open = t.tracker.pending().open;
    assert.deepEqual(
      open.map((f) => f.signature),
      ["unknown_fn:fract2", "unsupported:preprocessor"],
      `messages: ${open.map((f) => f.message).join(" | ")} / ${r2.text.slice(0, 300)}`,
    );
    assert.equal(open[0]!.next, "failed_other");
    assert.equal(open[0]!.tool, "compile_effect");
    assert.equal(open[0]!.path, "mcp");
    assert.equal(open[0]!.provider, "compile-telemetry-test 1.0");
    assert.deepEqual(open[0]!.snippet.lines, ["vec3 shade(Led led) {", "  float x = fract2(led.uv.x);", "  return vec3(x);"]);
    await c.close();
  });

  test("fixed on the next try → one private report in the relay's store; triage ranks it", async () => {
    const { t, posts } = telemetry();
    const c = await client(t);
    await call(c, "compile_effect", { source: UNKNOWN_FN });
    // deploy_effect compiles too: a clean deploy is the attempt that fixed it.
    const dep = await call(c, "deploy_effect", { effect_id: "blue", source: GOOD });
    assert.equal(dep.isError, false, dep.text);
    await t.send();
    assert.equal(t.queue.outbox().length, 0, JSON.stringify(t.queue.outbox().map((q) => q.lastError)));
    assert.equal(t.queue.receipts().length, 1);
    assert.ok(posts.some((p) => p.endsWith("/feedback")));

    const reports = await compileReports({ relay, token: ADMIN });
    assert.equal(reports.length, 1);
    const r = reports[0]!;
    assert.equal(r.surface, "mcp");
    assert.deepEqual(r.reasons, ["fx_compile_failure"]);
    assert.deepEqual([...r.omitted].sort(), ["conversation", "source"]);
    const s = JSON.stringify(r);
    assert.ok(!s.includes("Kitchen Lamp") && !s.includes(player.mac), "no player name or MAC");
    const g = r.sections.compile!.groups[0]!;
    assert.equal(g.signature, "unknown_fn:fract2");
    assert.deepEqual(g.next, { fixed: 1 });
    assert.deepEqual(g.tools, { compile_effect: 1 });
    const rows = rankCompileFailures(reports);
    assert.equal(rows[0]!.signature, "unknown_fn:fract2");
    assert.equal(rows[0]!.fixedNext, 1);
    assert.match(renderCompileRanking(rows), /fract2\(led\.uv\.x\)/);
    assert.match(renderReport(r), /compile failures \(minimal/);
    await c.close();
  });

  test("a tool call that compiles nothing is no attempt; one that does but fails anywhere is a failure", async () => {
    const { t } = telemetry();
    const c = await client(t);
    await call(c, "list_players", {});
    assert.deepEqual(t.tracker.pending(), { open: [], done: [] });
    const dep = await call(c, "deploy_effect", { effect_id: "bad", source: UNKNOWN_FN });
    assert.equal(dep.isError || /doesn't compile/.test(dep.text), true);
    assert.deepEqual(t.tracker.pending().open.map((f) => [f.signature, f.tool]), [["unknown_fn:fract2", "deploy_effect"]]);
    await c.close();
  });

  test("off (the default): nothing is sent; only counts stay on this machine", async () => {
    const kv = memKv();
    const { t, posts } = telemetry("off", kv);
    const c = await client(t);
    await call(c, "compile_effect", { source: UNKNOWN_FN });
    await call(c, "compile_effect", { source: GOOD });
    t.tracker.tick(true);
    await t.send();
    assert.deepEqual(posts, []);
    assert.equal(t.queue.outbox().length, 0);
    assert.deepEqual(t.tracker.localCounts(), { "unknown_fn:fract2": 1 });
    assert.ok(![...kv.m.values()].join("").includes("led.uv"), "no snippet or program kept");
    await c.close();
  });

  test("a server without telemetry (the default) reports nothing", async () => {
    const before = (await compileReports({ relay, token: ADMIN })).length;
    const c = await client(null);
    await call(c, "compile_effect", { source: UNKNOWN_FN });
    await call(c, "compile_effect", { source: GOOD });
    assert.equal((await compileReports({ relay, token: ADMIN })).length, before);
    await c.close();
  });

  test("the CLI is its own agent path; the bridge is too", () => {
    assert.equal(agentPathOf("splanc-cli", "mcp"), "cli");
    assert.equal(agentPathOf("claude-ai", "bridge"), "bridge");
    assert.equal(agentPathOf("claude-code", undefined), "mcp");
  });

  test("the setting: env beats the saved choice, which beats the default; state persists in a file", () => {
    const env = { SPLANC_CONFIG_DIR: join(SCRATCH, "cfg2") } as NodeJS.ProcessEnv;
    assert.deepEqual(telemetryMode(env), { mode: "off", from: "default" }, "opt-in: off until the user says otherwise");
    saveTelemetryMode("off", env);
    assert.deepEqual(telemetryMode(env), { mode: "off", from: "config" });
    assert.deepEqual(telemetryMode({ ...env, SPLANC_COMPILE_TELEMETRY: "full" }), { mode: "full", from: "env" });
    const path = join(SCRATCH, "state", "compile-telemetry.json");
    new FileKv(path).setItem("k", "v");
    assert.equal(new FileKv(path).getItem("k"), "v");
    assert.equal(new FileKv(path).getItem("toString"), null);
  });
});
