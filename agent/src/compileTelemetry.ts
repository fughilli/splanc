/**
 * Compile failures after agent edits, on the MCP hub (stdio, the CLI, the LAN
 * bridge): web/src/feedback/compileFailure.ts does the classifying, retry
 * tracking and batching; this file connects it to the hub.
 *
 * Every compile the hub runs goes through fxhost.compile, which reports it to
 * {@link noteCompile}. A tool call runs inside a {@link compileScope}, so the
 * compiles of one tool call (one per firmware, plus the lint pass) become ONE
 * attempt: a failure when any of them failed. Every MCP tool call is an agent's
 * (the CLI is driven by agents too), so all of them count; there is no human
 * typing on this side.
 *
 * Reports go into a file-backed copy of the app's outbox (feedbackQueue.ts) in
 * the state dir and are sent to the relay's private store, signed as this
 * host's bridge when it runs one (like file_bug submit=private).
 *
 * Opt-in (owner decision D-867): off by default, sending nothing (failure
 * counts stay in the state file). Agents opt in with `splanc-agent telemetry
 * minimal|full` (saved in $SPLANC_CONFIG_DIR/telemetry.json) or
 * SPLANC_COMPILE_TELEMETRY. "full" adds the failing program. The MCP side never
 * sees the conversation, so it never sends one.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { newFeedbackId } from "../../web/src/feedback/agentTrace";
import {
  COMPILE_TELEMETRY_DEFAULT,
  CompileFailureTracker,
  buildCompileFailureReport,
  parseTelemetryMode,
  type AgentPath,
  type CompileDiagnostic,
  type CompileTelemetryMode,
} from "../../web/src/feedback/compileFailure";
import { submitFeedback } from "../../web/src/feedback/feedbackClient";
import { FeedbackQueue, type KeyValue } from "../../web/src/feedback/feedbackQueue";
import type { BugSigner } from "./bugs";
import { defaultStateDir } from "./bridge/identity";

// -- one tool call's compiles -------------------------------------------------------------

interface ScopeCompile {
  source: string;
  ok: boolean;
  diagnostics: CompileDiagnostic[];
  compiler: string;
}
const scope = new AsyncLocalStorage<ScopeCompile[]>();

/** Run `fn` collecting the compiles it makes (fxhost.compile → noteCompile). */
export function compileScope<T>(fn: () => Promise<T>): { result: Promise<T>; compiles: ScopeCompile[] } {
  const compiles: ScopeCompile[] = [];
  return { result: scope.run(compiles, fn), compiles };
}

/** fxhost.compile: one compile happened (ignored outside a tool call). */
export function noteCompile(source: string, ok: boolean, diagnostics: readonly CompileDiagnostic[], compiler: string): void {
  const s = scope.getStore();
  if (!s || s.length >= 16) return;
  s.push({ source, ok, diagnostics: [...diagnostics], compiler });
}

// -- settings -------------------------------------------------------------------------------

export function telemetryConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env["SPLANC_CONFIG_DIR"] ?? join(homedir(), ".config", "splanc"), "telemetry.json");
}

/** SPLANC_COMPILE_TELEMETRY, then the saved choice, then the shipped default. */
export function telemetryMode(env: NodeJS.ProcessEnv = process.env): { mode: CompileTelemetryMode; from: "env" | "config" | "default" } {
  const e = parseTelemetryMode(env["SPLANC_COMPILE_TELEMETRY"]);
  if (e) return { mode: e, from: "env" };
  try {
    const j = JSON.parse(readFileSync(telemetryConfigPath(env), "utf8")) as { compile?: unknown };
    const c = parseTelemetryMode(j.compile);
    if (c) return { mode: c, from: "config" };
  } catch {
    /* not set */
  }
  return { mode: COMPILE_TELEMETRY_DEFAULT, from: "default" };
}

export function saveTelemetryMode(mode: CompileTelemetryMode, env: NodeJS.ProcessEnv = process.env): string {
  const path = telemetryConfigPath(env);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ compile: mode }, null, 2)}\n`);
  return path;
}

// -- storage ----------------------------------------------------------------------------------

/** A KeyValue over one JSON file (atomic writes; best-effort like hub.json). */
export class FileKv implements KeyValue {
  private data: Record<string, string>;
  constructor(private readonly path: string) {
    try {
      const v = JSON.parse(readFileSync(path, "utf8")) as unknown;
      this.data = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {};
    } catch {
      this.data = {};
    }
  }
  getItem(k: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.data, k) ? this.data[k]! : null;
  }
  setItem(k: string, v: string): void {
    this.data[k] = v;
    this.write();
  }
  removeItem(k: string): void {
    delete this.data[k];
    this.write();
  }
  private write(): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const tmp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.data));
      renameSync(tmp, this.path);
    } catch {
      /* read-only home: memory only */
    }
  }
}

// -- the hub's telemetry ------------------------------------------------------------------------

export interface CompileTelemetryOptions {
  /** Relay origin ("" = keep reports queued, never send). */
  relay: string;
  signer?: BugSigner;
  /** Where the tracker state + outbox live (a FileKv, or memory in tests). */
  kv: KeyValue;
  /** The agent bundle version + platform, for the report's app block. */
  app: { version: string; commit: string | null; browser: string };
  mode?: () => CompileTelemetryMode;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
  log?: (msg: string) => void;
}

export class CompileTelemetry {
  readonly tracker: CompileFailureTracker;
  readonly queue: FeedbackQueue;
  private sending: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly opts: CompileTelemetryOptions) {
    const mode = opts.mode ?? (() => telemetryMode().mode);
    this.queue = new FeedbackQueue(opts.kv, opts.now);
    this.tracker = new CompileFailureTracker({
      mode,
      kv: opts.kv,
      ...(opts.now ? { now: opts.now } : {}),
      sink: (batch) => {
        const report = buildCompileFailureReport({
          id: newFeedbackId(),
          surface: batch.path === "bridge" ? "bridge" : "mcp",
          app: opts.app,
          batch,
        });
        if (this.queue.enqueue(report)) this.send();
      },
    });
  }

  /** One tool call's compiles → one attempt. */
  toolCall(tool: string, compiles: readonly ScopeCompile[], who: { path: AgentPath; provider: string | null }): void {
    if (!compiles.length) return;
    const failed = compiles.find((c) => !c.ok);
    const c = failed ?? compiles[0]!;
    this.tracker.attempt({
      source: c.source,
      ok: !failed,
      diagnostics: c.diagnostics,
      origin: "agent",
      path: who.path,
      tool,
      compiler: c.compiler,
      provider: who.provider,
      model: null,
    });
  }

  /** Send whatever is due in the outbox (never throws; one send at a time). */
  send(): Promise<unknown> {
    if (!this.opts.relay) return this.sending;
    this.sending = this.sending
      .then(() =>
        this.queue.flush(async (r) => {
          const headers = this.opts.signer ? await this.opts.signer(JSON.stringify(r)) : {};
          return submitFeedback(this.opts.relay, r, { headers, ...(this.opts.fetch ? { fetch: this.opts.fetch } : {}) });
        }, this.opts.relay),
      )
      .then((o) => {
        if (o.sent.length) this.opts.log?.(`compile-failure report sent (${o.sent.join(", ")})`);
      })
      .catch(() => undefined);
    return this.sending;
  }

  /** Long-running servers: batch + retry every few minutes (doesn't hold the process open). */
  start(): this {
    if (!this.timer) {
      this.timer = setInterval(() => {
        this.tracker.tick();
        if (this.queue.due().length) void this.send();
      }, 5 * 60_000);
      this.timer.unref?.();
      if (this.queue.due().length) void this.send();
    }
    return this;
  }

  /** One-shot CLI: hand over a due batch and give a send a moment before exiting. */
  async settle(ms = 1500): Promise<void> {
    this.tracker.tick();
    if (!this.queue.due().length) return;
    await Promise.race([this.send(), new Promise((r) => setTimeout(r, ms).unref?.())]);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** Which agent path a server's client is (the CLI names itself splanc-cli). */
export function agentPathOf(clientName: string | null, surface: string | undefined): AgentPath {
  if (clientName === "splanc-cli") return "cli";
  return surface === "bridge" ? "bridge" : "mcp";
}

/** Wrap every tool of `server` in a compile scope that reports to `t`. */
export function withCompileTelemetry(server: McpServer, t: CompileTelemetry, who: () => { path: AgentPath; provider: string | null }): void {
  type Fn = (...a: unknown[]) => unknown;
  const s = server as unknown as { registerTool: Fn };
  const orig = s.registerTool.bind(server) as Fn;
  s.registerTool = (name: unknown, config: unknown, cb: unknown) =>
    orig(name, config, async (...args: unknown[]) => {
      const { result, compiles } = compileScope(async () => (cb as Fn)(...args));
      try {
        return await result;
      } finally {
        try {
          t.toolCall(String(name), compiles, who());
        } catch {
          /* telemetry never breaks a tool */
        }
      }
    });
}

/**
 * The hub's telemetry for a CLI entry point: the relay + signer file_bug uses
 * (localBugOptions, or the bridge's own), state in the bridge state dir.
 */
export function localCompileTelemetry(opts: {
  /** The agent bundle's version (readBundleInfo). */
  version: string;
  relay: string;
  signer?: BugSigner;
  stateDir?: string;
  log?: (msg: string) => void;
}): CompileTelemetry {
  return new CompileTelemetry({
    relay: opts.relay,
    ...(opts.signer ? { signer: opts.signer } : {}),
    kv: new FileKv(join(opts.stateDir ?? defaultStateDir(), "compile-telemetry.json")),
    app: { version: opts.version, commit: null, browser: `node ${process.versions.node} ${process.platform}/${process.arch}` },
    ...(opts.log ? { log: opts.log } : {}),
  });
}
