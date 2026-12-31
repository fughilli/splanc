/**
 * splanc-agent — the Splanc hub: every player on the LAN, as an MCP server
 * (stdio) or a one-shot CLI over the same tools.
 *
 *   splanc-agent                         MCP server (stdio): discovers players lazily
 *   splanc-agent <command> [args]        run one tool, print JSON, exit (non-zero on failure)
 *
 * Commands, options and the exit status: USAGE in cliArgs.ts (`splanc-agent help`).
 *
 * Logs go to stderr (stdout is the MCP channel / the JSON result).
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { BridgeIdentity, defaultStateDir } from "./bridge/identity";
import { allowFromEnv, describeAllow, type PlayerAllow } from "./playersAllow";
import { bridgeSigner, localBugOptions } from "./bugs";
import { localCompileTelemetry, saveTelemetryMode, telemetryConfigPath, telemetryMode, type CompileTelemetry } from "./compileTelemetry";
import { COMPILE_TELEMETRY_MODES, parseTelemetryMode } from "../../web/src/feedback/compileFailure";
import { DEFAULT_CONTROL_PATH, LanBridge, controlSocketCandidates } from "./bridge/lanBridge";
import { BridgeMesh } from "./bridge/mesh";
import { RelayLink, relayUrl } from "./bridge/relayLink";
import { HubLamps } from "./bridge/lamps";
import type { MatterBridge } from "./bridge/matter";
import { browse } from "./discovery";
import { setFxHostRoot } from "./fxhost";
import { Hub } from "./hub";
import { exitCode, flag, parseArgs, toCall, USAGE, type Parsed } from "./cliArgs";
import { ms, setProgressSink } from "./progress";
import { RelayHost } from "./relayHost";
import { localLibrary } from "./libraryLocal";
import { createServer, VERSION } from "./server";
import { runFeedback } from "./feedbackCli";
import { runRelayErase } from "./relayErase";
import { runStage } from "./stage/server";
import { readBundleInfo } from "./toolchain";

const log = (...a: unknown[]) => console.error("[splanc-agent]", ...a);

/** Compile failures after agent edits → the feedback ingest (compileTelemetry.ts),
 * through file_bug's relay and signer. */
function hubTelemetry(root: string): CompileTelemetry {
  const b = localBugOptions();
  return localCompileTelemetry({
    version: (readBundleInfo(root) as { version?: string } | null)?.version ?? "dev",
    relay: b.relay,
    ...(b.signer ? { signer: b.signer } : {}),
    log: (m) => log(m),
  });
}

/** `splanc-agent telemetry [off|minimal|full]`: show or set compile-failure reporting. */
function telemetryCmd(p: Parsed): number {
  const want = p.positional[1];
  if (want !== undefined) {
    const mode = parseTelemetryMode(want);
    if (!mode) throw new Error(`telemetry ${COMPILE_TELEMETRY_MODES.join(" | ")}`);
    const path = saveTelemetryMode(mode);
    console.log(JSON.stringify({ compile_failures: mode, saved: path }));
    return 0;
  }
  const t = telemetryMode();
  console.log(
    JSON.stringify(
      {
        compile_failures: t.mode,
        from: t.from === "env" ? "SPLANC_COMPILE_TELEMETRY" : t.from === "config" ? telemetryConfigPath() : "default",
        means:
          t.mode === "off"
            ? "nothing is sent (failure counts stay on this machine); opt in with `splanc-agent telemetry minimal` or `full`"
            : t.mode === "minimal"
              ? "when an agent's effect edit doesn't compile: the error kind, a normalized signature, whether the next attempt fixed it, versions, and a three-line masked snippet (no comments or strings) go to the Splanc team's private feedback store"
              : "as minimal, plus the failing program",
        change: "splanc-agent telemetry minimal | full to opt in, off to stop (or SPLANC_COMPILE_TELEMETRY=…)",
      },
      null,
      2,
    ),
  );
  return 0;
}

function bundleRoot(p: Parsed): string {
  // This file lives at <bundle>/mcp/splanc-agent.mjs; compiler/ + simulator/ are siblings of mcp/.
  return flag(p, "bundle-root") ?? join(dirname(fileURLToPath(import.meta.url)), "..");
}

function skill(root: string, file?: string): string {
  const dir = join(root, "skill");
  if (!file) return readFileSync(join(dir, "SKILL.md"), "utf8");
  const path = resolve(dir, file);
  if (!path.startsWith(dir)) throw new Error("skill files only");
  try {
    return readFileSync(path, "utf8");
  } catch {
    const list = readdirSync(dir, { recursive: true }).map(String);
    throw new Error(`no skill file "${file}"; have: ${list.join(", ")}`);
  }
}

/**
 * SPLANC_SWEEP_HOSTS: what the LAN sweep probes instead of the local /24s — a
 * comma-separated host[:port] list, or `@<file>` re-read on every sweep (one host
 * per line or comma-separated). For players behind tunnels or on another subnet,
 * and the HITL re-discovery check (tunnelled DUTs whose port changes per boot).
 */
function sweepHostsFromEnv(): (() => string[]) | undefined {
  const v = process.env["SPLANC_SWEEP_HOSTS"]?.trim();
  if (!v) return undefined;
  const split = (t: string) => t.split(/[\s,]+/).filter(Boolean);
  if (!v.startsWith("@")) return () => split(v);
  return () => {
    try {
      return split(readFileSync(v.slice(1), "utf8"));
    } catch {
      return [];
    }
  };
}

function makeHub(p: Parsed, root: string, opts: { allow?: () => PlayerAllow; onlyHosts?: boolean } = {}): Hub {
  const hz = flag(p, "stream-hz");
  const pin = flag(p, "pin");
  const sweepHosts = sweepHostsFromEnv();
  const registryDeps = { ...(sweepHosts ? { sweepHosts } : {}), ...(opts.allow ? { allow: opts.allow } : {}) };
  return new Hub({
    root,
    hosts: p.flags.get("host") ?? [],
    ...(opts.onlyHosts ? { onlyHosts: true } : {}),
    mdns: !flag(p, "no-mdns"),
    ...(hz ? { streamHz: Number(hz) } : {}),
    ...(pin ? { pin } : {}),
    ...(Object.keys(registryDeps).length ? { registryDeps } : {}),
    log,
  });
}

async function oneShot(p: Parsed, root: string): Promise<number> {
  const cmd = p.positional[0]!;
  if (cmd === "skill") {
    process.stdout.write(skill(root, p.positional[1]));
    return 0;
  }
  if (cmd === "version") {
    console.log(JSON.stringify({ version: readBundleInfo(root)?.version ?? "dev", server: VERSION, bundle: root }));
    return 0;
  }
  const t0 = performance.now();
  const hub = makeHub(p, root, { onlyHosts: true });
  setFxHostRoot(root); // the wasm loads on the first compile/preview, not here
  const telemetry = hubTelemetry(root);
  const server = createServer(hub, { library: localLibrary(), compileTelemetry: telemetry });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "splanc-cli", version: VERSION });
  await client.connect(b);
  // Phase progress (the tool's MCP progress notifications) to stderr; stdout
  // stays the JSON result.
  const quiet = flag(p, "quiet") !== undefined;
  const opts = {
    timeout: 15 * 60_000,
    resetTimeoutOnProgress: true,
    ...(quiet
      ? {}
      : {
          onprogress: (n: { message?: string | undefined }) => {
            if (n.message) log(n.message);
          },
        }),
  };
  try {
    if (cmd === "tools") {
      const t = await client.listTools();
      console.log(JSON.stringify(t.tools.map((x) => ({ name: x.name, description: x.description, input: x.inputSchema })), null, 2));
      return 0;
    }
    const call = toCall(p);
    if (call.resource) {
      const r = await client.readResource({ uri: call.resource }, opts);
      const c = r.contents[0] as { text?: string } | undefined;
      console.log(c?.text ?? "null");
      if (!quiet) log(`done (${ms(t0)})`);
      return 0;
    }
    const r = (await client.callTool({ name: call.tool!, arguments: call.args }, undefined, opts)) as {
      isError?: boolean;
      content: { type: string; text?: string; data?: string }[];
    };
    if (!quiet) log(`done (${ms(t0)})`);
    const out = flag(p, "out");
    let n = 0;
    const texts: string[] = [];
    for (const c of r.content) {
      if (c.type === "text") texts.push(c.text ?? "");
      if (c.type === "text") console.log(c.text);
      else if (c.type === "image" && out) {
        mkdirSync(out, { recursive: true });
        const f = join(out, `frame-${n++}.png`);
        writeFileSync(f, Buffer.from(c.data!, "base64"));
        log(`wrote ${f}`);
      }
    }
    if (n === 0 && r.content.some((c) => c.type === "image")) log("images not written (pass --out <dir>)");
    return exitCode(r.isError === true, texts);
  } finally {
    await client.close().catch(() => undefined);
    hub.close();
    await telemetry.settle();
  }
}

/** `splanc-agent bridge`: serve this LAN's players to cloud agents through a relay. */
async function runBridge(p: Parsed, root: string): Promise<void> {
  const relay = relayUrl(flag(p, "relay"));
  const identity = new BridgeIdentity(flag(p, "state-dir") ?? defaultStateDir());
  // $SPLANC_BRIDGE_PLAYERS: the only players this bridge may touch (playersAllow.ts), for a
  // bridge on a network shared with players that aren't its own (the HITL rig).
  const allow = allowFromEnv();
  const limit = describeAllow();
  if (limit) log(`bridge: ${limit}`);
  const hub = makeHub(p, root, allow ? { allow } : {});
  setFxHostRoot(root); // the wasm loads on the first compile/preview
  setProgressSink(log); // background discovery/warmup progress -> stderr
  const link = new RelayLink({ relay, identity, log });
  const status = flag(p, "status");
  const control = flag(p, "control");
  const livePort = flag(p, "live-port");
  // The Matter bridge (docs/guides/matter.md): on unless --no-matter / SPLANC_MATTER=0.
  const matterOff = p.flags.has("no-matter") || /^(0|off|false|no)$/i.test(process.env["SPLANC_MATTER"] ?? "");
  let bridgeRef: LanBridge | null = null;
  let matter: MatterBridge | null = null;
  const lamps = matterOff ? null : new HubLamps(hub, { active: () => matter?.status().commissioned === true, log });
  if (lamps) {
    const mp = flag(p, "matter-port") ?? process.env["SPLANC_MATTER_PORT"];
    // Loaded only here: matter.js is most of the bundle's size, and the MCP server never needs it.
    const { DEFAULT_MATTER_PORT, MatterBridge } = await import("./bridge/matter");
    matter = new MatterBridge({
      lamps,
      stateDir: flag(p, "state-dir") ?? defaultStateDir(),
      port: mp !== undefined ? Number(mp) : DEFAULT_MATTER_PORT,
      log,
      onChange: () => bridgeRef?.writeStatus(),
    });
  }
  // The bridge's own mesh member (pimesh, the Pi image's splanc-mesh service): only where
  // it runs (the image sets SPLANC_MESH_SOCKET; a manual install may have the socket).
  const stateDir = flag(p, "state-dir") ?? defaultStateDir();
  const mesh = process.env["SPLANC_MESH_SOCKET"] || BridgeMesh.present() ? new BridgeMesh({ stateDir, log }) : null;
  const version = (readBundleInfo(root) as { version?: string } | null)?.version;
  const bridge = new LanBridge({
    ...(version ? { version } : {}),
    link,
    hub,
    root,
    log,
    echo: log,
    mesh,
    ...(status ? { statusPath: status } : {}),
    ...(control ? { controlPath: control } : {}),
    live: { stateDir, ...(livePort !== undefined ? { port: Number(livePort) } : {}) },
    // file_bug files directly through this bridge's relay, signed as this bridge.
    bugs: { surface: "bridge", relay, signer: bridgeSigner(identity, relay) },
    compileTelemetry: localCompileTelemetry({
      version: version ?? "dev",
      relay,
      signer: bridgeSigner(identity, relay),
      stateDir,
      log: (m) => log(m),
    }).start(),
    ...(matter ? { matter } : {}),
  });
  bridgeRef = bridge;
  if (!relay) {
    // Stay up (a service would only crash-loop) and say what's missing.
    await bridge.start({ connect: false });
    bridge.setFatal("no relay configured: pass --relay <url> or set SPLANC_RELAY (Raspberry Pi image: SPLANC_RELAY= in splanc-bridge.conf on the card's boot partition; curl install: /etc/splanc-bridge/bridge.env)");
    log("bridge: no relay configured (--relay / SPLANC_RELAY); waiting");
  } else {
    await bridge.start();
  }
  log(`bridge: relay ${link.relay || "(none)"}; status ${bridge.statusPath}; control ${bridge.controlPath}`);
  if (lamps && matter) {
    lamps.start();
    await matter.start();
  }
  const stop = () => {
    log("bridge: stopping");
    lamps?.stop();
    void Promise.all([bridge.stop(), matter?.stop()]).finally(() => {
      hub.close();
      process.exit(0);
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

const CTL: Record<string, string> = {
  "new-code": "new_pairing_code",
  "new-pairing-code": "new_pairing_code",
  "revoke-all": "revoke_all",
  identify: "identify",
  status: "status",
  live: "live",
  clients: "clients",
  revoke: "revoke",
  "matter-pair": "matter_pair",
  "matter-reset": "matter_reset",
};

/** `splanc-agent bridge-ctl <new-code|revoke-all|identify|status|live|clients|revoke <id>>`:
 * talk to a running bridge. */
async function bridgeCtl(p: Parsed): Promise<number> {
  const cmd = CTL[p.positional[1] ?? ""];
  if (!cmd) throw new Error(`bridge-ctl: one of ${Object.keys(CTL).join(", ")}`);
  const req: Record<string, unknown> = { cmd };
  if (cmd === "revoke") {
    const id = p.positional[2];
    if (!id) throw new Error("bridge-ctl revoke <client id> (ids: splanc-agent bridge-ctl clients)");
    req["grant"] = id;
  }
  const path =
    flag(p, "control") ?? controlSocketCandidates().find((c) => existsSync(c)) ?? DEFAULT_CONTROL_PATH;
  const reply = await new Promise<string>((resolve, reject) => {
    const c = net.connect(path, () => c.write(`${JSON.stringify(req)}\n`));
    let buf = "";
    c.setEncoding("utf8");
    c.on("data", (d: string) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i >= 0) {
        c.end();
        resolve(buf.slice(0, i));
      }
    });
    c.on("error", (e) => reject(new Error(`can't reach the bridge at ${path}: ${e.message}`)));
    c.setTimeout(30_000, () => {
      c.destroy();
      reject(new Error("the bridge didn't answer"));
    });
  });
  console.log(JSON.stringify(JSON.parse(reply), null, 2));
  return (JSON.parse(reply) as { ok?: boolean }).ok ? 0 : 1;
}

/** `splanc-agent stage`: the demo-night TV screen + voice agent (src/stage/). */
async function runStageCmd(p: Parsed, root: string): Promise<void> {
  const keyFile = flag(p, "api-key-file");
  const apiKey = keyFile ? readFileSync(keyFile, "utf8").trim() : process.env["ANTHROPIC_API_KEY"];
  if (!apiKey) throw new Error("stage needs a Claude API key: set ANTHROPIC_API_KEY, or pass --api-key-file <file>");
  const effort = flag(p, "effort");
  if (effort !== undefined && !["low", "medium", "high"].includes(effort)) throw new Error("--effort is low, medium or high");
  const hub = makeHub(p, root);
  setFxHostRoot(root);
  setProgressSink(log);
  const server = createServer(hub, { library: localLibrary(), compileTelemetry: hubTelemetry(root).start() });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "splanc-stage", version: VERSION });
  await client.connect(b);
  const skillText = ["SKILL.md", "effect-language.md", "uniforms-and-ui.md", "geometry.md"]
    .map((f) => skill(root, f === "SKILL.md" ? undefined : f))
    .join("\n\n");
  const stage = await runStage({
    hub,
    client,
    skill: skillText,
    port: Number(flag(p, "port") ?? 7420),
    lan: flag(p, "lan") !== undefined,
    apiKey,
    ...(effort ? { effort: effort as "low" | "medium" | "high" } : {}),
    log,
  });
  log(`stage: open ${stage.url} (full screen on the TV: Ctrl+Cmd+F in Chrome)`);
  hub.ready().then(
    async () => {
      const ps = await hub.players();
      log(`players: ${ps.map((x) => `${x.name} (${x.host})`).join(", ") || "none yet"}`);
      await hub.warm();
    },
    (e: Error) => log(`discovery: ${e.message}`),
  );
  if (flag(p, "no-open") === undefined && process.platform === "darwin") {
    const { spawn } = await import("node:child_process");
    spawn("open", [stage.url], { stdio: "ignore", detached: true }).unref();
  }
  const stop = () => {
    stage.close();
    hub.close();
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

/** `splanc-agent relay`: host the relay yourself (docs/guides/relay-tailscale.md). */
async function runRelay(p: Parsed): Promise<void> {
  const dataDir = flag(p, "data-dir") ?? join(defaultStateDir(), "relay");
  const publicUrl = flag(p, "public-url") ?? process.env["SPLANC_RELAY_PUBLIC_URL"];
  const host = new RelayHost({
    port: Number(flag(p, "port") ?? 8787),
    host: flag(p, "listen") ?? "127.0.0.1",
    dataFile: join(dataDir, "relay.json"),
    trustProxy: flag(p, "trust-proxy") === "true",
    ...(publicUrl ? { publicUrl } : {}),
    ...(process.env["BRIDGE_ADMIN_TOKEN"] ? { bridgeAdminToken: process.env["BRIDGE_ADMIN_TOKEN"] } : {}),
    // Direct bug filing (docs/design/agent-bug-reports.md): off unless set.
    // Agent feedback's private store (docs/design/agent-feedback.md): off unless set.
    ...(process.env["GITHUB_ISSUES_TOKEN"] || process.env["FEEDBACK_ADMIN_TOKEN"]
      ? {
          bugs: {
            ...(process.env["GITHUB_ISSUES_TOKEN"] ? { GITHUB_ISSUES_TOKEN: process.env["GITHUB_ISSUES_TOKEN"] } : {}),
            ...(process.env["GITHUB_ISSUES_REPO"] ? { GITHUB_ISSUES_REPO: process.env["GITHUB_ISSUES_REPO"] } : {}),
            ...(process.env["FEEDBACK_ADMIN_TOKEN"] ? { FEEDBACK_ADMIN_TOKEN: process.env["FEEDBACK_ADMIN_TOKEN"] } : {}),
          },
        }
      : {}),
    log,
  });
  const url = await host.listen();
  log(`relay: listening on ${url}${publicUrl ? ` (public: ${publicUrl})` : ""}; data in ${dataDir}`);
  log(`relay: MCP endpoint ${publicUrl ?? url}/mcp`);
  const stop = () => void host.close().finally(() => process.exit(0));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

async function main(): Promise<void> {
  const p = parseArgs(process.argv.slice(2));
  const root = bundleRoot(p);
  if (p.positional[0] === "help" || flag(p, "help")) {
    process.stdout.write(USAGE);
    return;
  }
  if (p.positional[0] === "bridge") return runBridge(p, root);
  if (p.positional[0] === "relay") return runRelay(p);
  if (p.positional[0] === "relay-erase") {
    process.exitCode = await runRelayErase(p);
    return;
  }
  if (p.positional[0] === "stage") return runStageCmd(p, root);
  if (p.positional[0] === "feedback") {
    setFxHostRoot(root);
    process.exitCode = await runFeedback(p, () => makeHub(p, root));
    return;
  }
  if (p.positional[0] === "telemetry") {
    process.exitCode = telemetryCmd(p);
    return;
  }
  if (p.positional[0] === "bridge-ctl") {
    process.exitCode = await bridgeCtl(p);
    return;
  }
  if (flag(p, "list")) {
    for (const a of await browse(3000)) console.log(JSON.stringify(a));
    return;
  }
  if (p.positional.length > 0) {
    process.exitCode = await oneShot(p, root);
    // Sockets (mDNS, ws reconnect timers) shouldn't keep a one-shot alive.
    setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
    return;
  }
  const hub = makeHub(p, root);
  setFxHostRoot(root);
  // Progress outside any tool call (the background discovery) goes to stderr;
  // a tool's progress goes to its caller (and is echoed to stderr).
  setProgressSink(log);
  // Discover — and open the players' sessions — in the background: the MCP
  // handshake mustn't wait on the LAN, and the first tool call then finds its
  // sessions already open.
  hub.ready().then(
    async () => {
      const ps = await hub.players();
      log(`players: ${ps.map((x) => `${x.name} (${x.host})`).join(", ") || "none yet"}`);
      await hub.warm();
    },
    (e: Error) => log(`discovery: ${e.message}`),
  );
  const server = createServer(hub, { echo: log, library: localLibrary(), compileTelemetry: hubTelemetry(root).start() });
  await server.connect(new StdioServerTransport());
}

main().catch((e) => {
  log((e as Error).message);
  process.exit(1);
});
