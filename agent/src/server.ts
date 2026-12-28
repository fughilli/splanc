/**
 * The MCP surface over the hub (spec "MCP resources" / "MCP tools", extended for
 * many fixtures by docs/design/agent-multi-fixture.md).
 *
 * Every device tool takes an optional `players` selector — a player name, MAC,
 * room/group name, "all", or a list — and fans out with a result per player.
 * Without a selector it targets the only player, or every player when they form
 * one room; the result then keeps the single-player shape when there is one
 * target. Read-only resources: splanc://players, splanc://room/<room>, and per
 * player splanc://player/<id>/{device,fixture/summary,fixture/map,
 * fixture/topology,effect/active}; the un-prefixed spec URIs (splanc://device…)
 * alias the default target.
 *
 * Not offered, by design: set_playback (the firmware's built-in effects were
 * removed — every show is an FX-engine effect), and anything that rewires,
 * recalibrates or re-maps a fixture (see FORBIDDEN_TYPES in session.ts).
 */

import { cueScene, libraryBook, listScenes, memoryBook, saveScene, setLampSet } from "./meshScenes";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { SERVER_INSTRUCTIONS, TOOL_ANNOTATIONS } from "./annotations";

import { EffectLibrary, LIBRARY_INSTRUCTIONS, deployNoteText, slugEffectId } from "../relay/src/library";
import { deployPerf, deploySucceeded } from "../relay/src/mcpLibrary";
import { estimateAcrossDevices } from "../../web/src/effects/multiDevice";
import { exportFileName, mapToCsv, mapToLxf } from "../../web/src/geom/mapExport";
import { findingsToLines, perfFindings } from "../../web/src/effects/perfFindings";
import { defaultCostTable } from "../../web/src/store/costTableStore";
import { warningKind } from "../../web/src/fx/preview";
import { coreImports, missingGroupWarnings } from "../../web/src/fx/groupLink";
import type { Pose } from "./config";
import { lintWarnings, renderPng, preview, type CompileOutcome } from "./fxhost";
import { CONTROL_DEADLINE_MS, Hub, SCHEDULE_OPEN_MS, shape, type EachOptions, type PlayerResult, type Selector } from "./hub";
import { localBugOptions, registerFileBug, type BugFilingOptions } from "./bugs";
import { MESH_SEND_TYPES, meshRelay, meshTopics, meshView, setTopicMessage, TOPIC_NAME_RE, type BridgeMesh } from "./bridge/mesh";
import { DEPLOY_LIBRARY_SHAPE, registerLibraryTools } from "./libraryLocal";
import { agentPathOf, withCompileTelemetry, type CompileTelemetry } from "./compileTelemetry";
import { progress, withCancel, withProgress, type ProgressSink } from "./progress";
import { readFileSync } from "node:fs";
import {
  flashImage,
  flasherSource,
  peripheralById,
  peripheralsAtAddress,
  peripheralsForUsb,
  searchPeripherals,
  PERIPHERALS,
  type PeripheralRegistryEntry,
} from "../../web/src/hardware/peripheralRegistry";
import { IDENTITY, bbox, normQuat, placeFixtures, summarizeRoom, yaw, type Quat, type Vec3 } from "./room";
import {
  DeckRoomError,
  DeviceSession,
  meshUniformMessages,
  ToolError,
  summarize,
  type Curve,
  type DeployCue,
  type MeshDeployCue,
  type MeshRollback,
  type TextureSource,
} from "./session";
import { deployDriverToNodes, deployEffectToNodes, groupByMesh, memberOutcome, type MeshPlan } from "./meshDeploy";
import { MESH_DIRECT_FALLBACK, type MeshResultInfo } from "../../web/src/net/mesh";
import { MeshSendRefused } from "../../web/src/net/client";
import type { UniformValueFlat } from "../../web/src/net/proto";
import { ruleFromInput, type RuleInput } from "./wallSchedule";
import { loopRules, sharedAnchor, type LoopInput, type LoopRuleInput } from "./loops";
import type { ScheduleRule } from "../../web/src/net/schedule";
import { buildScene, renderScene, type ColorBy, type SceneFixture } from "./fixtureplot";
import { suggestGroups, suggestInput, SUGGEST_KINDS, type SuggestKind } from "../../web/src/geom/groupSuggest";
import { comparePaths, idsToRanges, type LedGroupsDoc, type LedGroupDef } from "../../web/src/geom/ledGroups";
import type { RGB } from "./plot";
import { resolve as resolveUniforms, type UniformInput } from "./uniforms";
import type { TransitionSpec } from "./power";
import { canaryRollout, P4_KIND, resolvePackage, type ResolvedPackage } from "./firmware";
import { registerFxDebugTools } from "./fxdebug";
import type { TrustVerdict } from "./trust";
import {
  deployLeadMs,
  MAX_LEAD_MS,
  needsAlign,
  planSchedule,
  scheduleReport,
  type ScheduleCandidate,
  type Scheduled,
  type SchedulePlan,
} from "./schedule";

/** Mesh members by node id (get_mesh), reached through a gateway: deploy_effect's. */
const MESH_NODES_SHAPE = {
  nodes: z.array(z.number().int().min(1).max(0xfffe)).min(1).max(9).optional(),
  gateway: z.string().optional(),
};

export const VERSION = "0.2.0";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

function ok(obj: unknown, extra: Content[] = []) {
  return { content: [{ type: "text" as const, text: JSON.stringify(obj, null, 2) }, ...extra] };
}

async function guard<T>(fn: () => Promise<T>) {
  try {
    return (await fn()) as T;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { isError: true, content: [{ type: "text" as const, text: msg }] } as unknown as T;
  }
}

const uniformValue = z
  .union([z.number(), z.boolean(), z.string(), z.array(z.number()).max(16)])
  .describe(
    "A number (scalar; for a vector, every component; for a matrix, that value on the diagonal), a boolean " +
      "(toggle), a string (dropdown option), or an array of the uniform's `width` numbers: vec2/3/4 = 2/3/4, " +
      "mat3 = 9 and mat4 = 16 numbers in COLUMN-MAJOR order (GLSL: [col0.x, col0.y, col0.z, col0.w, col1.x, ...]). " +
      "Ranges may be negative and per component (list_uniforms: min/max, mins/maxs).",
  );
const players = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .describe('Which players: a name, MAC, room, "all", or a list. Default: the only player / the one room.');

const leadMs = z
  .number()
  .min(0)
  .max(MAX_LEAD_MS)
  .optional()
  .describe(
    "Apply the change this many ms from now, on every selected player at the same render frame (shared time " +
      "base; firmware feature apply_at). Default: 150 when several players are targeted and all support it, " +
      "else on arrival. 0 = on arrival.",
  );

/** Sources compiled or deployed this session, by effect id (for preview_effect). */
const knownSources = new Map<string, string>();

/** What the SDK hands a tool/resource callback (the parts used here). */
interface CallExtra {
  _meta?: { progressToken?: string | number };
  /** Aborted when the caller cancels the call (notifications/cancelled). */
  signal?: AbortSignal;
  sendNotification?: (n: { method: string; params: Record<string, unknown> }) => Promise<void>;
}

/**
 * A call's progress sink: an MCP progress notification when the caller asked for
 * them (a progressToken), a log message (hosts that show server logs), and the
 * optional echo (the stdio server's stderr).
 */
/** A text progress bar for progress messages: `[########............]`. */
function progressBar(fraction: number, width = 20): string {
  const n = Math.round(Math.min(1, Math.max(0, fraction)) * width);
  return `[${"#".repeat(n)}${".".repeat(width - n)}]`;
}

function callSink(server: McpServer, extra: CallExtra | undefined, echo?: ProgressSink): ProgressSink {
  const token = extra?._meta?.progressToken;
  // MCP progress must increase with every notification. A message without a fraction
  // steps it by one; one with a fraction maps 0..1 onto 0..PROGRESS_TOTAL (with a total,
  // so a client can draw a bar) and is only sent as progress when that moved forward.
  const PROGRESS_TOTAL = 1000;
  let last = 0;
  return (message, fraction) => {
    echo?.(message);
    if (token !== undefined && extra?.sendNotification) {
      let params: { progressToken: string | number; progress: number; total?: number; message: string } | null;
      if (fraction === undefined) {
        params = { progressToken: token, progress: ++last, message };
      } else {
        const p = Math.round(Math.min(1, Math.max(0, fraction)) * PROGRESS_TOTAL);
        params = p > last ? { progressToken: token, progress: (last = p), total: PROGRESS_TOTAL, message } : null;
      }
      if (params) extra.sendNotification({ method: "notifications/progress", params }).catch(() => undefined);
    }
    if (server.isConnected()) {
      server.server.sendLoggingMessage({ level: "info", logger: "splanc", data: message }).catch(() => undefined);
    }
  };
}

/** Route every tool's and resource's progress (see progress.ts) to its caller,
 * and scope its cancellation (a cancelled call sends nothing more to a player). */
function withCallProgress(server: McpServer, echo?: ProgressSink): void {
  type Fn = (...a: unknown[]) => unknown;
  const s = server as unknown as { registerTool: Fn; registerResource: Fn };
  for (const k of ["registerTool", "registerResource"] as const) {
    const orig = s[k].bind(server) as Fn;
    s[k] = (...reg: unknown[]) => {
      const cb = reg[reg.length - 1] as Fn;
      reg[reg.length - 1] = (...args: unknown[]) => {
        const extra = args[args.length - 1] as CallExtra | undefined;
        return withCancel(extra?.signal, () => withProgress(callSink(server, extra, echo), () => cb(...args)));
      };
      return orig(...reg);
    };
  }
}

/**
 * Give every tool its title + annotations from TOOL_ANNOTATIONS (annotations.ts),
 * so no tool ships without them: one missing from the table is a startup error.
 */
function withAnnotations(server: McpServer): void {
  type Fn = (...a: unknown[]) => unknown;
  const s = server as unknown as { registerTool: Fn };
  const orig = s.registerTool.bind(server) as Fn;
  s.registerTool = (name: unknown, config: unknown, cb: unknown) => {
    const annotations = TOOL_ANNOTATIONS[String(name)];
    if (!annotations) throw new Error(`tool ${String(name)} has no annotations (agent/src/annotations.ts)`);
    const c = config as { title?: string; annotations?: object };
    return orig(name, { title: annotations.title, ...c, annotations: { ...annotations, ...c.annotations } }, cb);
  };
}

/**
 * Keep the last tool calls of this session (name, arguments, result, timing) for
 * file_bug's private agent-feedback report (docs/design/agent-feedback.md).
 * Bounded; arguments and results are scrubbed when a report is built.
 */
export class ToolJournal {
  readonly calls: JournalEntry[] = [];
  private readonly t0 = performance.now();
  constructor(private readonly max = 40) {}
  add(e: Omit<JournalEntry, "atMs">, startedAt: number): void {
    this.calls.push({ ...e, atMs: Math.round(startedAt - this.t0) });
    while (this.calls.length > this.max) this.calls.shift();
  }
}

export interface JournalEntry {
  name: string;
  input: unknown;
  result: string;
  isError: boolean;
  atMs: number;
  durationMs: number;
}

function withJournal(server: McpServer, journal: ToolJournal): void {
  type Fn = (...a: unknown[]) => unknown;
  const s = server as unknown as { registerTool: Fn };
  const orig = s.registerTool.bind(server) as Fn;
  s.registerTool = (name: unknown, config: unknown, cb: unknown) =>
    orig(name, config, async (...args: unknown[]) => {
      const t = performance.now();
      const r = (await (cb as Fn)(...args)) as { isError?: boolean; content?: { type: string; text?: string }[] };
      if (name !== "file_bug") {
        const text = (r?.content ?? []).map((c) => (c.type === "text" ? (c.text ?? "") : `[${c.type}]`)).join("\n");
        journal.add({ name: String(name), input: args.length > 1 ? args[0] : {}, result: text.slice(0, 4000), isError: r?.isError === true, durationMs: Math.round(performance.now() - t) }, t);
      }
      return r;
    });
}

export interface ServerOptions {
  root?: string;
  echo?: ProgressSink;
  /** The effects library this server serves (relay/src/library.ts): the agent's
   * own (stdio/CLI: libraryLocal.ts). None behind the cloud relay, which holds the
   * library and serves its tools itself. */
  library?: EffectLibrary | null;
  /** How file_bug files directly (bugs.ts). Default: localBugOptions() (stdio/CLI:
   * the default relay, signed as this host's bridge if it runs one). */
  bugs?: BugFilingOptions;
  /** The Pi bridge's own mesh membership (bridge/mesh.ts), when it runs pimesh. */
  mesh?: BridgeMesh | null;
  /** Compile failures after agent edits, reported to the feedback ingest
   * (compileTelemetry.ts). None by default: the CLI entry points pass one, so a
   * test or an embedding never sends anything it didn't ask for. */
  compileTelemetry?: CompileTelemetry | null;
}

/** Compile warnings tagged with their kind ("correctness": fix these; "perf":
 * it runs, but slower than it should). */
function withKinds<W extends { msg: string }>(ws: readonly W[]): (W & { kind: "correctness" | "perf" })[] {
  return ws.map((w) => ({ ...w, kind: warningKind(w) }));
}

export function createServer(target: DeviceSession | Hub, opts: ServerOptions = {}): McpServer {
  const hub = target instanceof Hub ? target : Hub.forSession(target, opts.root ?? "");
  const library = opts.library ?? null;
  const server = new McpServer(
    { name: "splanc-agent", version: VERSION },
    {
      capabilities: { logging: {} },
      instructions: library ? `${SERVER_INSTRUCTIONS}\n\n${LIBRARY_INSTRUCTIONS}` : SERVER_INSTRUCTIONS,
    },
  );
  withCallProgress(server, opts.echo);
  withAnnotations(server);
  const journal = new ToolJournal();
  withJournal(server, journal);
  if (opts.compileTelemetry) {
    withCompileTelemetry(server, opts.compileTelemetry, () => {
      const c = server.server.getClientVersion();
      return {
        path: agentPathOf(c?.name ?? null, opts.bugs?.surface),
        provider: c ? `${c.name}${c.version ? ` ${c.version}` : ""}`.slice(0, 60) : null,
      };
    });
  }
  if (library) registerLibraryTools(server, library);
  registerFileBug(server, hub, opts.root ?? "", opts.bugs ?? localBugOptions(), {
    journal,
    client: () => server.server.getClientVersion()?.name ?? null,
  });
  const json = (uri: URL, obj: unknown) => ({
    contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(obj, null, 2) }],
  });
  /** Fan out, then collapse to the legacy flat shape for one implicit target. */
  const fan = async <T>(sel: Selector, fn: (s: DeviceSession) => Promise<T>, opts: EachOptions = {}) =>
    shape(await hub.each(sel, (s) => fn(s), opts), sel !== undefined);
  /** Quick control tools: each player gets its own deadline (one slow or busy lamp is
   * reported, never holds up the others). */
  const control = { deadlineMs: CONTROL_DEADLINE_MS };

  // -- resources -------------------------------------------------------------------
  server.registerResource(
    "players",
    "splanc://players",
    {
      title: "Players",
      description: "Every Splanc player the hub knows: name, id (MAC), host, firmware, rooms, pose, how it was found",
      mimeType: "application/json",
    },
    async (uri) => json(uri, await playersView(hub)),
  );
  const perPlayer: [string, string, string, (s: DeviceSession) => Promise<unknown>][] = [
    ["device", "Player", "Name, MAC, firmware, board, channels, max_leds, brightness, features", (s) => s.device()],
    [
      "fixture/summary",
      "Fixture summary",
      "LED count, bounding box (m), segments + total length, frame, up axis",
      (s) => s.fixtureSummary(),
    ],
    ["fixture/map", "Fixture map", "Per-LED xyz (m), confidence; unmapped LEDs", (s) => fixtureMap(s)],
    [
      "fixture/topology",
      "Fixture topology",
      "Branch points, segment polylines and lengths, LED-to-segment arclengths",
      async (s) => (await s.mappingBundle()).topology ?? null,
    ],
    [
      "effect/active",
      "Active effect",
      "Effect id, uniform manifest with current values, texture ports",
      (s) => s.effectResource(),
    ],
  ];
  for (const [path, title, description, read] of perPlayer) {
    // The spec URI: the default target (one player -> its data; several -> keyed by player).
    server.registerResource(
      path.replace("/", "-"),
      `splanc://${path}`,
      { title, description: `${description}. With several players: one entry per player.`, mimeType: "application/json" },
      async (uri) => {
        const r = await hub.each(undefined, read);
        return json(uri, r.length === 1 && r[0]!.ok ? r[0]!.result : byPlayer(r));
      },
    );
    server.registerResource(
      `player-${path.replace("/", "-")}`,
      new ResourceTemplate(`splanc://player/{id}/${path}`, {
        list: async () => ({
          resources: (await hub.players()).map((p) => ({
            uri: `splanc://player/${encodeURIComponent(p.id)}/${path}`,
            name: `${p.name}: ${title}`,
            mimeType: "application/json",
          })),
        }),
      }),
      { title: `${title} (per player)`, description, mimeType: "application/json" },
      async (uri, vars) => {
        const id = decodeURIComponent(String(vars["id"]));
        const r = await hub.each(id, read);
        if (!r[0]!.ok) throw new ToolError(r[0]!.error ?? "failed");
        return json(uri, r[0]!.result);
      },
    );
  }
  server.registerResource(
    "room",
    new ResourceTemplate("splanc://room/{room}", {
      list: async () => ({
        resources: roomNames(hub).map((r) => ({ uri: `splanc://room/${encodeURIComponent(r)}`, name: `Room ${r}` })),
      }),
    }),
    {
      title: "Room",
      description:
        "A room's fixtures in its shared frame: poses, per-fixture and combined bounding boxes (m), total LEDs. " +
        'Room "all" is every player.',
      mimeType: "application/json",
    },
    async (uri, vars) => json(uri, await roomView(hub, decodeURIComponent(String(vars["room"])))),
  );

  // -- players + rooms ---------------------------------------------------------------
  server.registerTool(
    "list_players",
    {
      description:
        "Every Splanc player on the LAN (found by mDNS, remembered from earlier runs, or a LAN sweep): name, id, " +
        "host, firmware, rooms and pose. Start here. Fast: remembered players are checked with a bare TCP probe " +
        "(`checked` says how each was confirmed); refresh_players looks again thoroughly.",
    },
    () => guard(async () => ok(await playersView(hub))),
  );
  server.registerTool(
    "refresh_players",
    {
      description:
        "Look for players again, thoroughly: mDNS (even with hosts given) and every reachable player's manifest " +
        "re-read (list_players trusts the cache); sweep=true also probes every host of the local /24s. A known " +
        "player found at a new address (players are identified by device id, never by IP) moves there.",
      inputSchema: { sweep: z.boolean().optional() },
    },
    ({ sweep }) =>
      guard(async () => {
        await hub.refresh({ sweep: sweep ? "on" : "auto", fresh: true });
        return ok(await playersView(hub));
      }),
  );
  server.registerTool(
    "add_player",
    {
      description: "Add a player by host name or IP (when discovery can't see it), and connect to it.",
      inputSchema: { host: z.string().min(1) },
    },
    ({ host }) =>
      guard(async () => {
        hub.addHost(host);
        // A host that answers as a KNOWN player (same device id) moves that player's
        // record here — its old address is dropped, and a dead session at the old
        // one replaced — rather than adding a second entry.
        await hub.refresh({ mdns: false, sweep: "off" });
        const r = await hub.each(host, async (s) => s.device());
        if (!r[0]!.ok) throw new ToolError(`add_player ${host}: ${r[0]!.error ?? "failed"}`);
        return ok(r[0]);
      }),
  );
  server.registerTool(
    "forget_player",
    {
      description: "Forget a remembered player (it is found again if it is still on the network).",
      inputSchema: { player: z.string() },
    },
    ({ player }) =>
      guard(async () => {
        const [p] = await hub.select(player);
        return ok({ forgot: p!.id, existed: hub.registry.forget(p!.id) });
      }),
  );
  server.registerTool(
    "trust_player",
    {
      description:
        "Re-trust a player whose TLS certificate changed (list_players shows tls: 'CHANGED'). Each player keeps " +
        "one certificate for life, so a change means it was factory-reset (flash erased) — or that another device " +
        "is answering as it. Only call this after the user confirms they reset that player.",
      inputSchema: { player: z.string() },
    },
    ({ player }) =>
      guard(async () => {
        const [p] = await hub.select(player);
        const pin = hub.registry.retrust(p!.id);
        if (!pin) throw new ToolError(`${p!.name} (${p!.id}) has no changed certificate to re-trust`);
        return ok({ trusted: p!.id, cert_sha256: pin });
      }),
  );
  server.registerTool(
    "identify_player",
    {
      description:
        "Blink fixtures (brightness dips three times, then is restored) so the user can tell which is which. " +
        "Use it when the user is placing fixtures or naming rooms.",
      inputSchema: { players },
    },
    ({ players: sel }) => guard(async () => ok(shape(await hub.each(sel, (s) => s.identify()), true))),
  );
  server.registerTool(
    "export_map",
    {
      description:
        "A fixture's LED map as a file for other show software: format csv (default) = TouchDesigner Points DAT " +
        "(index,P(0),P(1),P(2),mapped,confidence,channel,channel_index,segment,arclength,segment_arclength,groups; metres, " +
        "+y up; arclength = distance along the strip from the channel's first LED, segment_arclength = along the " +
        "topology segment, groups = the LED's most specific LED groups, ;-separated; load in a " +
        "Table DAT -> DAT to SOP), or lxf = a Chromatik/LX Studio fixture. One row/point per LED in output order; " +
        "unmapped LEDs are interpolated with mapped=0. up=z rewrites the CSV to +z up. Returns filename + content.",
      inputSchema: { format: z.enum(["csv", "lxf"]).optional(), up: z.enum(["y", "z"]).optional(), players },
    },
    ({ format, up, players: sel }) => guard(async () => ok(await fan(sel, (s) => exportMap(s, format ?? "csv", up ?? "y")))),
  );
  server.registerTool(
    "set_room",
    {
      description:
        "Put players in a named room (or group): later calls can target it with players: '<room>'. Rooms persist " +
        "in the hub's config. An empty players list deletes the room.",
      inputSchema: { room: z.string().min(1), players: z.array(z.string()) },
    },
    ({ room, players: sel }) =>
      guard(async () => {
        const ids = sel.length ? (await hub.select(sel)).map((p) => p.id) : [];
        hub.setGroup(room, ids);
        return ok(await roomView(hub, room));
      }),
  );
  server.registerTool(
    "set_fixture_pose",
    {
      description:
        "Place a fixture in its room's shared frame (metres, +y up): translation, plus rotation as a quaternion " +
        "[x,y,z,w] or yaw_deg about +y, and scale. Effects that span a room use it so one effect lines up across " +
        "fixtures. Ask the user where each fixture is (identify_player helps) rather than guessing.",
      inputSchema: {
        player: z.string(),
        room: z.string().optional(),
        translation: z.tuple([z.number(), z.number(), z.number()]),
        rotation: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
        yaw_deg: z.number().optional(),
        scale: z.number().positive().optional(),
      },
    },
    (a) =>
      guard(async () => {
        const [p] = await hub.select(a.player);
        const room = a.room ?? hub.roomOf(p!.id) ?? "all";
        const pose: Pose = {
          room,
          translation: a.translation as Vec3,
          rotation: a.rotation ? normQuat(a.rotation as Quat) : a.yaw_deg !== undefined ? yaw(a.yaw_deg) : IDENTITY,
          scale: a.scale ?? 1,
        };
        hub.setPose(p!.id, pose);
        if (room !== "all" && !hub.groupsOf(p!.id).includes(room)) {
          hub.setGroup(room, [...(hub.config.groups[room] ?? []), p!.id]);
        }
        const r = await hub.each(p!.id, (s) => s.setFixturePose(pose));
        const onDevice = r[0]?.ok && r[0].result === true;
        return ok({
          player: p!.name,
          pose,
          stored: onDevice ? "on the device and in the hub" : "in the hub only",
          ...(onDevice
            ? {}
            : {
                note:
                  "not yet applied on device (the firmware lacks the fixture_pose feature): room previews and " +
                  "summaries use it, but effects on the device still see led.pos in the fixture's own frame",
              }),
        });
      }),
  );
  server.registerTool(
    "align_time",
    {
      description:
        "Put the selected players on one shared effect clock (time base) so the same effect stays in phase across " +
        "fixtures. deploy_effect does this for you on a multi-player deploy.",
      inputSchema: { players },
    },
    ({ players: sel }) => guard(async () => ok(await hub.alignTime(sel))),
  );
  server.registerTool(
    "time_sync_status",
    {
      description:
        "How well the players that share a time base are staying in step: per player the clock offset, drift " +
        "(ppm), the error left after the last correction, that correction, and the worst skew between any two " +
        "(ms). The bridge re-syncs each one every ~30 s and slews its effect clock (≤2 ms steps); read-only.",
      inputSchema: {},
    },
    () => guard(async () => ok(hub.driftStatus())),
  );

  // -- the mesh (docs/design/mesh.md §8; agent/src/bridge/mesh.ts) -----------------------
  server.registerTool(
    "get_mesh",
    {
      description:
        "The Splanc mesh, as a meshed fixture on this network reports it (the gateway: `gateway` names one, else " +
        "the first connected member): its members (kind fixture or bridge), each one's radio neighbours with RSSI " +
        "(dBm), unicast delivery (tx_ok_pct) and ranges where measured, hops, time sync, and fixtures waiting to " +
        "be admitted. On a Pi bridge it also gives the bridge's own membership (`bridge`). With telemetry: true, " +
        "each fixture's health as its firmware reports it (read one after the other through the gateway, behind " +
        "its controls, so it takes about a second per fixture): mesh time against its peers (sync, offset_us and " +
        "err_us, steps), what loaded its effect and when (load_source, load_age_s), its measured frame rate, late " +
        "frames, loop stalls and effect reloads, and its last reset (reset, boot_count, incident). A P4 lamp " +
        "reports its C6 and its P4. Every member also gives its firmware word and room pose (where set), and, " +
        "unless details: false (firmware with mesh_topics; a few pages per fixture through the gateway, so " +
        "about a second each), its name, version, LED count, capabilities (imu, driver, decks, topics, mesh, " +
        "p4), the programs it runs (deck_a / deck_b effect ids, the driver's name and hash) and its topics " +
        "(published, subscribed, heard; list_topics has the detail); gateway_info is the gateway's own. Use a " +
        "member's `node` in deploy_effect / deploy_driver / publish_topic `nodes` to reach a lamp that only the " +
        "mesh can reach. Read-only.",
      inputSchema: { gateway: z.string().optional(), telemetry: z.boolean().optional(), details: z.boolean().optional() },
    },
    ({ gateway, telemetry, details }) =>
      guard(async () => ok(await meshView(hub, opts.mesh ?? null, gateway, { telemetry: !!telemetry, details: details ?? true }))),
  );
  server.registerTool(
    "list_topics",
    {
      description:
        "The mesh's topics (docs: a driver's `export ... : topic \"name\"` publishes one; an effect's `uniform ... : " +
        "topic \"name\"` follows it): per topic its publishers (node, name, rate_hz, scope), its subscribers (which " +
        "member's deck A/B effect binds it, who set the value last and how long ago; none yet = the effect's " +
        "default) and where it is heard (from whom, rate_hz, lost packets, latency_p50_ms); and each publishing " +
        "member's settings (hz, scope, prefix, sent). Read one member after the other through the gateway " +
        "(firmware with mesh_topics), about a second each. Read-only.",
      inputSchema: { gateway: z.string().optional() },
    },
    ({ gateway }) => guard(async () => ok(await meshTopics(hub, gateway))),
  );
  server.registerTool(
    "publish_topic",
    {
      description:
        "Topics on mesh members (firmware with mesh_topics), through the gateway. values sets topic `name` on the " +
        "targeted members as if a publisher had sent it (subscribed effects follow it at once; it is never " +
        "re-published from there, and a real publisher's next value replaces it): a cue for every lamp whose effect " +
        "follows the topic. hz / scope / prefix change how the targeted members publish their own topics (a " +
        "driver's exports and the IMU): hz 0 stops it (1..50 packets a second while values change), scope " +
        "neighbours (one hop) or mesh (flooded), prefix (at most 11 bytes; keep it to 4 so all seven IMU topics " +
        "fit one packet) goes before each name, e.g. \"rock/\" makes imu/quat rock/imu/quat; the three go together, " +
        "one not given goes back to its default (20 Hz, neighbours, no prefix). nodes (get_mesh " +
        "node ids) narrows it: only those members, the gateway included only if its own node is named; without " +
        "nodes, every member and the gateway. Returns each member's answer.",
      inputSchema: {
        name: z.string().regex(TOPIC_NAME_RE).optional(),
        values: z.array(z.number()).min(1).max(16).optional(),
        hz: z.number().int().min(0).max(50).optional(),
        scope: z.enum(["neighbours", "mesh"]).optional(),
        prefix: z.string().max(11).optional(),
        nodes: z.array(z.number().int().min(1).max(0xfffe)).max(8).optional(),
        gateway: z.string().optional(),
        lead_ms: z.number().int().min(0).max(10_000).optional(),
      },
    },
    ({ name, values, hz, scope, prefix, nodes, gateway, lead_ms }) =>
      guard(async () =>
        ok(
          await meshRelay(hub, opts.mesh ?? null, setTopicMessage({ name, values, hz, scope, prefix }), {
            ...(gateway ? { gateway } : {}),
            ...(nodes ? { nodes, onlyNodes: true } : {}),
            ...(lead_ms !== undefined ? { leadMs: lead_ms } : {}),
          }),
        ),
      ),
  );
  server.registerTool(
    "mesh_send",
    {
      description:
        "Send one change to every mesh member at once through a meshed fixture (the gateway), scheduled on the " +
        "mesh's show clock so they apply it on the same frame: `message` is a ClientMessage, with camelCase fields, " +
        "of a type every member relays: " + MESH_SEND_TYPES.join(", ") + " (e.g. set_brightness {brightness 0..1}, " +
        "set_effect {effectId}, set_uniforms {values, commit?}, set_crossfade {position 0..1}; set_topic is easier " +
        "with publish_topic, schedules with set_schedule). `deck` (A or B) picks the FX deck for set_effect, set_uniforms and " +
        "blend_keypoints, so an effect cued on deck B of every member (crossfade_to does that) can be selected, tuned " +
        "and crossfaded to. A message with applyAtMs (ms on the shared time base) lands then and lead_ms is not " +
        "added. `nodes` (mesh node ids) or `group` narrows which members apply it (the gateway always does too). " +
        "Returns each member's answer. On a mesh with an admin " +
        "key this needs the bridge's delegation from the app. deploy_effect and crossfade_to already go through the " +
        "gateway for meshed lamps.",
      inputSchema: {
        message: z.object({ type: z.string() }).passthrough(),
        deck: z.enum(["A", "B"]).optional(),
        gateway: z.string().optional(),
        nodes: z.array(z.number().int().min(1).max(0xfffe)).max(8).optional(),
        group: z.number().int().min(1).max(255).optional(),
        lead_ms: z.number().int().min(0).max(10_000).optional(),
      },
    },
    ({ message, deck, gateway, nodes, group, lead_ms }) =>
      guard(async () =>
        ok(
          await meshRelay(hub, opts.mesh ?? null, withMeshDeck(message as { type: string } & Record<string, unknown>, deck), {
            ...(gateway ? { gateway } : {}),
            ...(nodes ? { nodes } : {}),
            ...(group ? { group } : {}),
            ...(lead_ms !== undefined ? { leadMs: lead_ms } : {}),
          }),
        ),
      ),
  );

  // -- scenes (docs/design/mesh-messaging.md §4; agent/src/meshScenes.ts) ---------------
  const book = library ? libraryBook(library) : memoryBook();
  const meshNodes = z.array(z.number().int().min(1).max(0xfffe)).max(8);
  server.registerTool(
    "set_lamp_set",
    {
      description:
        "Name a set of mesh lamps (a lamp set: what a scene entry targets), by their get_mesh node ids, through " +
        "the gateway; giving an existing name changes its members, nodes: [] removes it. A lamp can be in up to " +
        "8 lamp sets; each member is told its sets (they are kept on the lamp, so a scene picks the right entry " +
        "offline too). Returns each member's answer.",
      inputSchema: { name: z.string().min(1).max(32), nodes: meshNodes, gateway: z.string().optional() },
    },
    ({ name, nodes, gateway }) =>
      guard(async () => ok(await setLampSet(hub, opts.mesh ?? null, book, { name, nodes, ...(gateway ? { gateway } : {}) }))),
  );
  server.registerTool(
    "save_scene",
    {
      description:
        "Save a scene on every lamp of a mesh (firmware with mesh_scenes): a list of up to 6 entries, each saying " +
        "what one lamp set (set_lamp_set), or named members (nodes), or everyone else (neither) shows: a library " +
        "effect (library_id), a program (source), or an effect id already stored on every lamp; transition_ms is " +
        "the crossfade to it (default 1500), brightness 0..1 optional. A lamp shows the first entry that names it " +
        "(node, then its lamp sets, then an entry with neither), so put specific entries first; a lamp no entry " +
        "names keeps what it shows. Each effect is stored on every member and the gateway, then the scene; the " +
        "same name replaces that scene. A lamp keeps 8 scenes. Then cue_scene shows it. Returns each member's " +
        "answer and which nodes each entry reaches.",
      inputSchema: {
        name: z.string().min(1).max(24),
        id: z.string().max(24).optional().describe("default: from the name"),
        description: z.string().max(400).optional(),
        transition_ms: z.number().int().min(0).max(600_000).optional().describe("default for every entry"),
        entries: z
          .array(
            z.object({
              lamp_set: z.string().optional(),
              nodes: meshNodes.optional(),
              library_id: z.string().optional(),
              source: z.string().optional(),
              effect_id: z.string().max(24).optional(),
              name: z.string().max(24).optional().describe("the effect's name on the lamps"),
              transition_ms: z.number().int().min(0).max(600_000).optional(),
              brightness: z.number().min(0).max(1).optional(),
            }),
          )
          .min(1)
          .max(6),
        gateway: z.string().optional(),
      },
    },
    (a) => guard(async () => ok(await saveScene(hub, opts.mesh ?? null, library, book, a))),
  );
  server.registerTool(
    "list_scenes",
    {
      description:
        "The mesh's scenes as the gateway keeps them (each entry: its lamp set, nodes or everyone else, effect, " +
        "transition), which one is cued and the gateway's entry of it, the lamp sets with their members, and " +
        "scenes the library has that the lamps don't. Read-only.",
      inputSchema: { gateway: z.string().optional() },
    },
    ({ gateway }) => guard(async () => ok(await listScenes(hub, opts.mesh ?? null, book, gateway ? { gateway } : {}))),
  );
  server.registerTool(
    "cue_scene",
    {
      description:
        "Cue a saved scene on every lamp of the mesh at once: each one crossfades to its own entry (its " +
        "transition, or transition_ms for all) from the same instant, in_ms from now (default 1500, so every " +
        "member has it in time). The gateway keeps the scene cued: a lamp that joins later, or comes back, " +
        "shows its entry too; a manual effect change on a lamp ends the scene there. Returns each member's answer.",
      inputSchema: {
        id: z.string().min(1).max(24),
        in_ms: z.number().int().min(0).max(60_000).optional(),
        transition_ms: z.number().int().min(0).max(600_000).optional(),
        gateway: z.string().optional(),
      },
    },
    (a) => guard(async () => ok(await cueScene(hub, opts.mesh ?? null, a))),
  );

  // -- the wall clock (docs/design/wall-clock.md; the "wall_clock" feature) --------------
  server.registerTool(
    "get_clock",
    {
      description:
        "Read each lamp's wall clock (time of day, not the effect clock): whether it is set, UTC and the lamp's " +
        "local time, its time zone (an IANA name and the POSIX rule it stores, so DST stays right offline), where " +
        "the time came from (a phone, this bridge, set by hand, kept across a restart, its clock chip) and its " +
        "error. A lamp without a hardware clock chip loses the time on a power loss until the app or this bridge " +
        "reconnects; one with a chip (hardware_clock: DS3231, PCF8563 or RV-3028 on the sensor I2C bus) keeps it.",
      inputSchema: { players },
    },
    ({ players: sel }) => guard(async () => ok(await fan(sel, (s) => s.getClock()))),
  );
  server.registerTool(
    "set_clock",
    {
      description:
        "Set lamps' wall clock. With no arguments the bridge pushes its own UTC and time zone (it also does that " +
        "on every connect). tz sets the zone: an IANA name (Europe/Berlin) or a POSIX TZ rule. time (ISO 8601 " +
        "with its zone, e.g. 2026-11-25T07:00:00-05:00) sets the time explicitly, replacing a more accurate one: " +
        "use it only when the user asks for a specific time. Network time (lamps with feature sntp): " +
        "network_time on/off; ntp_servers replaces the time servers (up to 2 host names or IPv4 addresses; [] = " +
        "the router's, else pool.ntp.org). Lamps with a hardware clock chip (feature `rtc`) " +
        "write a good time to it by themselves; write_rtc forces that now, and rtc_chip picks the chip (auto: " +
        "detect; off: ignore a fitted one; or a part the detection misses, at rtc_addr).",
      inputSchema: {
        tz: z.string().max(64).optional().describe("IANA zone or POSIX TZ rule; default: the bridge's zone"),
        time: z.string().optional().describe("ISO 8601 with a zone; default: the bridge's clock"),
        network_time: z.boolean().optional().describe("the lamp's own SNTP client on/off"),
        ntp_servers: z
          .array(z.string().max(64))
          .max(2)
          .optional()
          .describe("override the time servers; [] = the router's (DHCP), else pool.ntp.org"),
        write_rtc: z.boolean().optional().describe("also write the hardware clock chip now"),
        rtc_chip: z
          .enum(["auto", "off", "ds3231", "pcf8563", "rv3028"])
          .optional()
          .describe("the hardware clock chip; default: unchanged (auto-detect)"),
        rtc_addr: z.number().int().min(0).max(127).optional().describe("its 7-bit I2C address (0 = the chip's default)"),
        players,
      },
    },
    ({ tz, time, network_time, ntp_servers, write_rtc, rtc_chip, rtc_addr, players: sel }) =>
      guard(async () =>
        ok(
          await fan(sel, (s) =>
            s.setClock({
              ...(tz !== undefined ? { tz } : {}),
              ...(time !== undefined ? { time } : {}),
              ...(network_time !== undefined ? { networkTime: network_time } : {}),
              ...(ntp_servers !== undefined ? { ntpServers: ntp_servers } : {}),
              ...(write_rtc !== undefined ? { writeRtc: write_rtc } : {}),
              ...(rtc_chip !== undefined ? { rtcChip: rtc_chip } : {}),
              ...(rtc_addr !== undefined ? { rtcAddr: rtc_addr } : {}),
            }),
          ),
        ),
      ),
  );

  // -- wall-clock schedules (docs/design/schedule.md; the "schedule" feature) -------------
  const scheduleAction = z
    .discriminatedUnion("type", [
      z.object({
        type: z.literal("power"),
        on: z.boolean(),
        fade_s: z.number().min(0).max(600).optional().describe("0/omitted = the lamp's own on/off transition"),
      }),
      z.object({
        type: z.literal("brightness"),
        level: z.number().min(0).max(1).describe("0..1"),
        ramp_s: z.number().min(0).max(600).optional().describe("ramp to it over this long (default: at once)"),
      }),
      z.object({
        type: z.literal("effect"),
        effect_id: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe("an effect stored on the lamp (list_schedules lists them), or the id to store library_id/source as"),
        library_id: z.string().optional().describe("store this library effect on the lamp (search_effects) and use it"),
        source: z.string().optional().describe("or: effect source to compile and store on the lamp"),
        crossfade_s: z.number().min(0).max(600).optional().describe("default 5; 0 = a cut"),
      }),
      z.object({
        type: z.literal("trigger"),
        name: z.string().min(1).max(64).describe("fires the running effect's `uniform trigger <name>`"),
      }),
      z.object({
        type: z.literal("scene"),
        scene_id: z
          .string()
          .min(1)
          .max(24)
          .describe("cue a scene saved on the lamps (save_scene / list_scenes): each lamp shows its own entry"),
      }),
      z.object({
        type: z.literal("loop"),
        loop_id: z.number().int().min(1).max(255).describe("a loop stored on the lamp (list_loops)"),
        until: z
          .string()
          .optional()
          .describe('"HH:MM": also stop the loop then (a second rule in the same time block); omit to keep playing'),
        power: z.boolean().optional().describe("turn the lamp on at the start (and off at until)"),
      }),
    ])
    .describe("What the rule does");
  const scheduleRule = z.object({
    id: z
      .number()
      .int()
      .min(1)
      .max(255)
      .optional()
      .describe("an existing rule's id to change it (list_schedules); omit to add a new rule"),
    label: z.string().max(24).optional().describe("a short name for the app's list"),
    enabled: z.boolean().optional().describe("default true; false keeps the rule but pauses it"),
    when: z.enum(["time", "sunrise", "sunset"]),
    time: z.string().optional().describe('"HH:MM" (24 h, the lamp\'s local time) for when: "time"'),
    offset_min: z
      .number()
      .int()
      .min(-720)
      .max(720)
      .optional()
      .describe("for sunrise / sunset: minutes after it (negative = before)"),
    days: z
      .union([z.string(), z.array(z.string())])
      .optional()
      .describe('"every day" (default), "weekdays", "weekends", or day names ["mon", "wed", "fri"]'),
    action: scheduleAction,
  });
  server.registerTool(
    "list_schedules",
    {
      description:
        "List lamps' schedules: the wall-clock rules each lamp runs on its own (\"07:00 Mon–Fri · Turn on\", " +
        "\"30 min before sunset · Effect embers\"), with ids, the next rule due, whether the lamp's clock is set " +
        "(rules only fire then) and its location for sunrise/sunset rules.",
      inputSchema: { players },
    },
    ({ players: sel }) => guard(async () => ok(await fan(sel, (s) => s.listSchedules()))),
  );
  server.registerTool(
    "set_schedule",
    {
      description:
        "Add or change schedule rules on lamps: at a time of day or sunrise/sunset (+ offset), on chosen days, " +
        "turn on/off, ramp brightness, crossfade to an effect stored on the lamp (an effect rule with library_id or " +
          "source stores that effect first), fire an effect trigger, or cue a saved scene (firmware with " +
          "mesh_scenes; give every lamp of the mesh the rule, each shows its own entry). The lamp keeps and " +
        "runs them itself (no bridge needed), in its own time zone; up to 24 per lamp. A rule without id is added. " +
        "Changing an existing rule (its id) or replace: true (drop all rules first) changes the user's schedule: " +
        "ask the user first, then pass overwrite: true. Sunrise/sunset rules need the lamp's location, which only " +
        "the Splanc app sets (rounded, from the phone). Rules are skipped while a live show holds the lamp.",
      inputSchema: {
        rules: z.array(scheduleRule).min(1).max(24),
        replace: z.boolean().optional().describe("delete every existing rule first (ask the user)"),
        overwrite: z.boolean().optional().describe("the user agreed to change/replace existing rules"),
        players,
      },
    },
    ({ rules, replace, overwrite, players: sel }) =>
      guard(async () => {
        // Effect rules may bring their effect (library_id / source): stored on each lamp first.
        const stores: { effectId: string; name: string; source: string }[] = [];
        const inputs: RuleInput[] = [];
        const loops: LoopRuleInput[] = [];
        for (const r of rules) {
          const a = r.action;
          if (a.type === "loop") {
            loops.push(r as LoopRuleInput);
            continue;
          }
          if (a.type !== "effect") {
            inputs.push(r as RuleInput);
            continue;
          }
          let { effect_id, source } = a;
          let name = effect_id ?? "";
          if (a.library_id) {
            if (!library) throw new ToolError("library_id needs the effects library (search_effects); pass source");
            const d = await library.forDeploy(a.library_id, effect_id);
            source ??= d.entry.source;
            effect_id = d.effectId;
            name = d.entry.name || d.effectId;
          }
          if (source !== undefined) {
            effect_id ??= slugEffectId("", "scheduled");
            stores.push({ effectId: effect_id, name: name || effect_id, source });
          }
          if (!effect_id) throw new ToolError("an effect rule needs effect_id (stored on the lamp), library_id or source");
          inputs.push({ ...r, action: { type: "effect", effect_id, crossfade_s: a.crossfade_s } } as RuleInput);
        }
        let parsed: ScheduleRule[];
        try {
          parsed = inputs.map((r) => ruleFromInput(r));
          // A loop rule with `until` is two rules in one time block; each lamp picks a free
          // block id (-1 until then).
          for (const l of loops) parsed.push(...loopRules(l, -1));
        } catch (e) {
          throw new ToolError(e instanceof Error ? e.message : String(e));
        }
        return ok(
          await fan(sel, (s) =>
            s.setSchedules(
              parsed.map((r) => ({ ...r })),
              {
                ...(replace !== undefined ? { replace } : {}),
                ...(overwrite !== undefined ? { overwrite } : {}),
                stores,
              },
            ),
          ),
        );
      }),
  );
  server.registerTool(
    "delete_schedule",
    {
      description:
        "Delete a schedule rule (id from list_schedules) or all of them (all: true) on lamps. This removes the " +
        "user's rules: ask the user first, then call with confirmed: true (without it, the tool only says what " +
        "would be deleted).",
      inputSchema: {
        id: z.number().int().min(1).max(255).optional(),
        all: z.boolean().optional(),
        confirmed: z.boolean().optional().describe("the user agreed to the deletion"),
        players,
      },
    },
    ({ id, all, confirmed, players: sel }) =>
      guard(async () =>
        ok(
          await fan(sel, (s) =>
            s.deleteSchedules({
              ...(id !== undefined ? { id } : {}),
              ...(all !== undefined ? { all } : {}),
              ...(confirmed !== undefined ? { confirmed } : {}),
            }),
          ),
        ),
      ),
  );

  // -- the effect store and loops (docs/design/loop-mode.md) ------------------------------
  server.registerTool(
    "list_stored_effects",
    {
      description:
        "List the effects stored on lamps (the effect store: what schedules and loops can play, kept across " +
        "reboots): id, name, size, uniform names, and how many of the lamp's slots are free.",
      inputSchema: { players },
    },
    ({ players: sel }) => guard(async () => ok(await fan(sel, (s) => s.listStoredEffectsView()))),
  );
  server.registerTool(
    "list_loops",
    {
      description:
        "List lamps' loops: playlists of stored effects the lamp plays by itself, each effect for a set time with a " +
        "crossfade between them. Shows each loop's entries, the loop playing now and where in it, and entries whose " +
        "effect is missing from the lamp's store.",
      inputSchema: { players },
    },
    ({ players: sel }) => guard(async () => ok(await fan(sel, (s) => s.listLoops()))),
  );
  const loopEntry = z.object({
    effect_id: z.string().min(1).max(64).optional().describe("an effect stored on the lamp (list_stored_effects)"),
    library_id: z.string().optional().describe("or: store this library effect on the lamp first (search_effects)"),
    source: z.string().optional().describe("or: effect source to compile and store on the lamp first"),
    duration_s: z.number().int().min(10).max(86_400).describe("how long it plays, seconds (10 s .. 24 h)"),
    crossfade_s: z.number().min(0).max(600).optional().describe("its incoming fade (default: the loop's)"),
    keypoint: z.string().max(32).optional().describe("a saved look of the effect to recall when it starts"),
    brightness: z.number().min(0).max(1).optional().describe("0..1 while it plays (default: leave it)"),
    scene_id: z
      .string()
      .min(1)
      .max(24)
      .optional()
      .describe("or: a scene saved on the lamps (save_scene); each lamp of the mesh plays its own entry"),
  });
  server.registerTool(
    "set_loop",
    {
      description:
        "Add or change a loop on lamps: up to 16 stored effects played in turn (or shuffled), each for duration_s, " +
        "crossfading between them; up to 4 loops per lamp. Entries name a stored effect (effect_id) or bring one " +
        "(library_id / source: stored first), or name a saved scene (scene_id; each lamp plays its own entry). A loop without id is added. Changing an existing loop (its id) changes " +
        "the user's playlist: ask the user first, then pass overwrite: true. Play it with play_loop or a schedule " +
        "(set_schedule, action loop).",
      inputSchema: {
        id: z.number().int().min(1).max(255).optional().describe("an existing loop's id to change it; omit to add"),
        name: z.string().max(24).optional(),
        entries: z.array(loopEntry).min(1).max(16),
        crossfade_s: z.number().min(0).max(600).optional().describe("the fade between entries (default 5)"),
        shuffle: z.boolean().optional(),
        overwrite: z.boolean().optional().describe("the user agreed to change the existing loop"),
        players,
      },
    },
    ({ id, name, entries, crossfade_s, shuffle, overwrite, players: sel }) =>
      guard(async () => {
        const stores: { effectId: string; name: string; source: string }[] = [];
        const ids: string[] = [];
        for (const e of entries) {
          if (e.scene_id) {
            ids.push("");
            continue;
          }
          let { effect_id, source } = e;
          let label = effect_id ?? "";
          if (e.library_id) {
            if (!library) throw new ToolError("library_id needs the effects library (search_effects); pass source");
            const d = await library.forDeploy(e.library_id, effect_id);
            source ??= d.entry.source;
            effect_id = d.effectId;
            label = d.entry.name || d.effectId;
          }
          if (source !== undefined) {
            effect_id ??= slugEffectId("", "loop");
            if (!stores.some((x) => x.effectId === effect_id)) {
              stores.push({ effectId: effect_id, name: label || effect_id, source });
            }
          }
          if (!effect_id) throw new ToolError("each entry needs effect_id (stored on the lamp), library_id or source");
          ids.push(effect_id);
        }
        const input: LoopInput = {
          id,
          name,
          entries: entries.map((e, i) => ({ ...e, effect_id: ids[i] })),
          crossfade_s,
          shuffle,
        };
        return ok(
          await fan(sel, (s) => s.setLoop(input, { ids, stores, ...(overwrite !== undefined ? { overwrite } : {}) })),
        );
      }),
  );
  server.registerTool(
    "delete_loop",
    {
      description:
        "Delete a loop (id from list_loops) on lamps; a schedule rule naming it then does nothing. This removes the " +
        "user's playlist: ask the user first, then call with confirmed: true (without it, the tool only says what " +
        "would be deleted). The stored effects stay.",
      inputSchema: {
        id: z.number().int().min(1).max(255),
        confirmed: z.boolean().optional().describe("the user agreed to the deletion"),
        players,
      },
    },
    ({ id, confirmed, players: sel }) =>
      guard(async () =>
        ok(await fan(sel, (s) => s.deleteLoop({ id, ...(confirmed !== undefined ? { confirmed } : {}) }))),
      ),
  );
  server.registerTool(
    "play_loop",
    {
      description:
        "Start a loop on lamps now (action play, loop_id from list_loops), or stop / skip to the next entry / pause " +
        "/ resume the running one. Played on several lamps, they all start from one shared moment, so they show " +
        "the same entry together. Changing the effect by hand pauses a loop for 15 min; resume ends that.",
      inputSchema: {
        action: z.enum(["play", "stop", "skip", "pause", "resume"]).optional().describe("default play"),
        loop_id: z.number().int().min(1).max(255).optional(),
        crossfade_s: z.number().min(0).max(600).optional().describe("the fade into the loop (default: the loop's)"),
        players,
      },
    },
    ({ action, loop_id, crossfade_s, players: sel }) =>
      guard(async () => {
        const act = action ?? "play";
        // One anchor for every lamp (D-712: a loop's position is a function of time since it).
        const anchorUnixMs = act === "play" ? sharedAnchor() : undefined;
        return ok(
          await fan(sel, (s) =>
            s.playLoop(act, {
              ...(loop_id !== undefined ? { loopId: loop_id } : {}),
              ...(anchorUnixMs !== undefined ? { anchorUnixMs } : {}),
              ...(crossfade_s !== undefined ? { crossfadeMs: Math.round(crossfade_s * 1000) } : {}),
            }),
          ),
        );
      }),
  );

  // -- device control ------------------------------------------------------------------
  server.registerTool(
    "set_brightness",
    {
      description:
        "Set output brightness 0..1. Runtime-only: a reboot restores full brightness. Several players change " +
        "on the same frame (lead_ms).",
      inputSchema: { level: z.number().min(0).max(1), lead_ms: leadMs, players },
    },
    ({ level, lead_ms, players: sel }) =>
      guard(async () =>
        ok(
          await scheduled(hub, sel, lead_ms, (at) =>
            fan(sel, async (s) => ({ brightness: await s.setBrightness(level, at(s)) }), control),
          ),
        ),
      ),
  );
  server.registerTool(
    "update_firmware",
    {
      description:
        "Update players' firmware over Wi-Fi to a signed Splanc release (version: X.Y.Z or \"latest\", the " +
        "default). Each player checks the signature, installs the image with its updater and must come back " +
        "healthy, else it rolls itself back. Canary-first: one player updates alone; the rest follow only if it " +
        "came back healthy. Takes ~1-2 minutes per player and restarts them (lights pause). Ask the user first. " +
        "allow_downgrade installs an older version. A player on the old flash layout needs a one-time USB update " +
        "from the Splanc app first. A Splanc MAX (Raspberry Pi) downloads its own system image from the release " +
        "(it needs internet), boots it once and keeps it only if healthy: allow ~5-15 minutes.",
      inputSchema: { version: z.string().optional(), allow_downgrade: z.boolean().optional(), players },
    },
    ({ version, allow_downgrade, players: sel }) =>
      guard(async () => {
        // One package per kind of player: the C6 `.ota`, or a Splanc MAX board's
        // signed manifest (the Pi downloads its own image; docs/design/max-ota.md).
        // An ESP32-P4 player takes its own `.ota` (both of its chips' images).
        // Dev overrides: SPLANC_OTA_PACKAGE (a C6 .ota), SPLANC_P4_OTA_PACKAGE (a P4
        // .ota), SPLANC_MAX_OTA_MANIFEST (a MAX .manifest) + SPLANC_MAX_OTA_SOURCE_URL
        // (where that Pi fetches the image).
        const packages = new Map<string, Promise<ResolvedPackage>>();
        const packageFor = (board: string): Promise<ResolvedPackage> => {
          let p = packages.get(board);
          if (!p) {
            const localC6 = process.env["SPLANC_OTA_PACKAGE"];
            const localP4 = process.env["SPLANC_P4_OTA_PACKAGE"];
            const localMax = process.env["SPLANC_MAX_OTA_MANIFEST"];
            p =
              board === P4_KIND
                ? resolvePackage(localP4 ? { packagePath: localP4 } : { p4: true, version: version ?? "latest" })
                : board
                  ? resolvePackage(localMax ? { board, packagePath: localMax } : { board, version: version ?? "latest" })
                  : resolvePackage(localC6 ? { packagePath: localC6 } : { version: version ?? "latest" });
            p.then((pkg) => progress(`installing ${pkg.label} (manifest version ${pkg.version})`)).catch(() => undefined);
            packages.set(board, p);
          }
          return p;
        };
        const targets = await hub.select(sel);
        const labels = new Set<string>();
        const out = await canaryRollout(targets, async (p) => {
          const s = await hub.session(p);
          const pkg = await packageFor(await s.otaBoard());
          labels.add(pkg.label);
          return s.updateFirmware(pkg.bytes, {
            allowDowngrade: allow_downgrade ?? false,
            ...(pkg.keyEpoch ? { keyEpoch: pkg.keyEpoch } : {}),
            ...(process.env["SPLANC_MAX_OTA_SOURCE_URL"] ? { sourceUrl: process.env["SPLANC_MAX_OTA_SOURCE_URL"] } : {}),
          });
        });
        return ok({ firmware: [...labels].join(", "), ...out });
      }),
  );
  server.registerTool(
    "list_uniforms",
    {
      description:
        "The active effect's uniforms: names, widths, UI hints, ranges, defaults, current values. A ranged vector " +
        "(ui slider, width > 1) has a range per component (mins/maxs when they differ; bounds may be negative). " +
        "A matrix (ui kind matrix, rows/cols 3 or 4) is width 9/16, values column-major. " +
        "A vector (ui kind vector) is a vec2/vec3 on a pad; a direction (ui kind direction) is normalised to unit length. " +
        "A plain mat3 is a 3D rotation/scale; ui kind transform2d marks a mat3 as a 2D affine (translation in column 2).",
      inputSchema: { players },
    },
    ({ players: sel }) => guard(async () => ok(await fan(sel, (s) => s.listUniforms()))),
  );
  server.registerTool(
    "set_uniforms",
    {
      description:
        "Set uniforms on the active effect by NAME (on every selected player). Values are checked against each " +
        "uniform's width and (per-component, possibly negative) range; a mat4 is 16 numbers, column-major. " +
        "commit=true persists them across reboots (use sparingly: flash wear). Several players change on the " +
        "same frame (lead_ms).",
      inputSchema: {
        values: z.record(z.string(), uniformValue),
        commit: z.boolean().optional(),
        lead_ms: leadMs,
        players,
      },
    },
    ({ values, commit, lead_ms, players: sel }) =>
      guard(async () =>
        ok(
          await scheduled(hub, sel, lead_ms, (at) =>
            fan(sel, async (s) => ({ sent: await s.setUniforms(values, commit ?? false, at(s)), confirmed: true }), control),
          ),
        ),
      ),
  );
  server.registerTool(
    "ramp_uniforms",
    {
      description:
        "Glide uniforms to targets over `seconds` on every selected player at once (the hub interpolates at its " +
        "stream rate, uncommitted, then commits the final values once). The way to change a mood smoothly: e.g. " +
        "{rain: 0.8} over 20 s. Returns when the ramp is done. Vectors and matrices are interpolated " +
        "component-wise (a matrix ramp is element-wise, NOT a rotation interpolation: halfway between two " +
        "rotations is not a rotation; ramp angles in the effect instead if that matters). Several players run " +
        "the ramp on one shared timeline, every step on the same frame (lead_ms).",
      inputSchema: {
        targets: z.record(z.string(), uniformValue),
        seconds: z.number().min(0).max(600),
        lead_ms: leadMs,
        players,
      },
    },
    ({ targets, seconds, lead_ms, players: sel }) =>
      guard(async () =>
        ok(
          await scheduled(hub, sel, lead_ms, (at) =>
            fan(sel, (s) => {
              const a = at(s);
              return s.rampUniforms(targets, seconds, a ? { at: a } : {});
            }),
          ),
        ),
      ),
  );

  // -- uniform keypoints -----------------------------------------------------------------
  // Named looks of the active effect, stored on each player (shared with the app's
  // Show Mode); the device moves between them in parameter space.
  const deck = z
    .union([z.literal(0), z.literal(1)])
    .optional()
    .describe("FX deck (0 = A, 1 = B). Default: the live deck (the one the crossfade shows; see list_decks)");
  server.registerTool(
    "list_keypoints",
    {
      description:
        "The active effect's saved keypoints (named looks stored on the player — the user's and other agents'). " +
        "stale = saved against an older build of the effect (still recalls, by uniform name).",
      inputSchema: { deck, players },
    },
    ({ deck: d, players: sel }) => guard(async () => ok(await fan(sel, (s) => s.listKeypoints(d)))),
  );
  server.registerTool(
    "save_keypoint",
    {
      description:
        "Save the active effect's current uniform values on the player as a named keypoint (a look the user can " +
        "come back to; overwrites one of the same name). With `values`, save those uniforms by name instead (the " +
        "others keep their live value on recall). Max 16 per effect, names <= 32 bytes. Ask before overwriting a " +
        "keypoint you didn't make.",
      inputSchema: { name: z.string().min(1).max(32), values: z.record(z.string(), uniformValue).optional(), deck, players },
    },
    ({ name, values, deck: d, players: sel }) =>
      guard(async () => ok(await fan(sel, (s) => s.saveKeypoint(name, values, d)))),
  );
  server.registerTool(
    "recall_keypoint",
    {
      description:
        "Move the active effect to a saved keypoint, morphing there over `seconds` on the device (0 = jump). " +
        "Live only unless commit=true (persists across reboots).",
      inputSchema: {
        name: z.string().min(1),
        seconds: z.number().min(0).max(600).optional(),
        commit: z.boolean().optional(),
        deck,
        players,
      },
    },
    ({ name, seconds, commit, deck: d, players: sel }) =>
      guard(async () =>
        ok(await fan(sel, (s) => s.blendKeypoints({ [name]: 1 }, { seconds, commit, deck: d }))),
      ),
  );
  server.registerTool(
    "blend_keypoints",
    {
      description:
        "Blend up to 4 saved keypoints by weight (normalised) — a position between known-good looks, computed on " +
        "the device per uniform: numbers interpolate, colours blend in RGB or HSV (shortest hue), toggles and " +
        "dropdowns take the heaviest keypoint's value; vectors and matrices blend component-wise (for a matrix " +
        "that is NOT a rotation interpolation). `seconds` morphs there from the current look.",
      inputSchema: {
        weights: z.record(z.string(), z.number().min(0)),
        seconds: z.number().min(0).max(600).optional(),
        color_mode: z.enum(["rgb", "hsv"]).optional(),
        commit: z.boolean().optional(),
        deck,
        players,
      },
    },
    ({ weights, seconds, color_mode, commit, deck: d, players: sel }) =>
      guard(async () =>
        ok(await fan(sel, (s) => s.blendKeypoints(weights, { seconds, colorMode: color_mode, commit, deck: d }))),
      ),
  );
  server.registerTool(
    "get_keypoint",
    {
      description: "A saved keypoint's uniform values, by name.",
      inputSchema: { name: z.string().min(1), deck, players },
    },
    ({ name, deck: d, players: sel }) => guard(async () => ok(await fan(sel, (s) => s.getKeypoint(name, d)))),
  );
  server.registerTool(
    "delete_keypoint",
    {
      description: "Delete a saved keypoint from the player. Ask the user first: keypoints are theirs.",
      inputSchema: { name: z.string().min(1), deck, players },
    },
    ({ name, deck: d, players: sel }) => guard(async () => ok(await fan(sel, (s) => s.deleteKeypoint(name, d)))),
  );

  // -- motion sensor (docs/design/sensor-core.md) ------------------------------------------
  server.registerTool(
    "read_sensors",
    {
      description:
        "Read the player's on-board motion sensor (an I2C IMU such as an MPU-6050, fused on the device): " +
        "status (absent / running / ...), orientation (euler degrees + quaternion), tilt from vertical, the " +
        "gravity-down vector, linear acceleration, shake level and tap/shake counters. With samples > 1, a short " +
        "time series. Effects read the same values through uniforms named imu_quat (vec4 w,x,y,z), imu_euler " +
        "(vec3 roll,pitch,yaw rad), imu_gravity (vec3 unit down), imu_lin_accel / imu_accel (vec3, g), imu_gyro " +
        "(vec3 rad/s), imu_shake (0..1), imu_tap / imu_shake_count (counters), imu_heading_valid (1 while a " +
        "calibrated compass holds yaw 0 to magnetic north), baro_alt (m above the boot height) and baro_pressure " +
        "(hPa) on boards with a barometer.",
      inputSchema: {
        samples: z.number().int().min(1).max(50).optional().describe("readings to take (default 1)"),
        interval_ms: z.number().int().min(20).max(2000).optional().describe("spacing between readings (default 100)"),
        players,
      },
    },
    ({ samples, interval_ms, players: sel }) =>
      guard(async () =>
        ok(
          await fan(sel, async (s): Promise<unknown> =>
            (samples ?? 1) > 1 ? await s.readSensorSeries(samples ?? 1, interval_ms ?? 100) : await s.readSensors(),
          ),
        ),
      ),
  );
  server.registerTool(
    "record_audio",
    {
      description:
        "Record the player's microphone to a WAV file on this computer: raw samples as the beat/audio " +
        "analyser hears them (mono, 16 kHz, after DC blocking/decimation). For measuring the mic (impulse " +
        "response, noise floor) and capturing real sounds for tests. Streams ~16 KB/s over Wi-Fi; any samples " +
        "the link loses are zero-filled and counted (gaps, lost_samples). Boards without a mic refuse. " +
        "The beat node's debug views (5/s: own/pooled/consensus tempo, oscillator, output phase, peers) " +
        "go to the same path with .jsonl, and first_sample_mesh_us places the audio in mesh time.",
      inputSchema: {
        seconds: z.number().min(0.5).max(120).describe("length to record"),
        path: z.string().min(1).describe("WAV file to write (absolute path; one player)"),
        players,
      },
    },
    ({ seconds, path, players: sel }) => guard(async () => ok(await fan(sel, (s) => s.recordAudio(seconds, path)))),
  );
  server.registerTool(
    "calibrate_sensors",
    {
      description:
        "Calibrate the player's motion sensor; persisted on the device. gyro_bias: store the zero-rate bias " +
        "learned while still. level: declare the fixture's CURRENT pose upright (zero tilt). reset: forget the " +
        "calibration. gyro_bias and level need the fixture held still — ask the user to set it down first.",
      inputSchema: { action: z.enum(["gyro_bias", "level", "reset"]), players },
    },
    ({ action, players: sel }) => guard(async () => ok(await fan(sel, (s) => s.calibrateSensors(action)))),
  );

  // -- Board power (splanc.mini: hardware/splanc.mini/bringup/notes.md) ------------------
  server.registerTool(
    "read_device_log",
    {
      description:
        "Read the tail of a player's retained device log (its console log lines), over the network. " +
        "A player that keeps its log as deferred records (feature device_log_records) has them formatted here, with " +
        "its image's strings from $SPLANC_LOG_STRINGS (.logstrings files or directories), the release, or the player. " +
        "max_bytes: how much of the end to read (default 16384).",
      inputSchema: { max_bytes: z.number().int().positive().optional(), players },
    },
    ({ max_bytes, players: sel }) =>
      guard(async () => ok(await fan(sel, (s) => s.readDeviceLog(max_bytes ?? 16384)))),
  );
  server.registerTool(
    "get_board_power",
    {
      description:
        "Read the board's ELECTRICAL power (boards with switchable power: splanc.mini; others answer " +
        "supported: false). The LED supply rail (5 or 12 V setpoint, measured V/A, sequencer state and " +
        "faults), each LED output port (user enable, eFuse state, V/A, fault trips), the USB input (PD " +
        "contract or plain USB), the current budget and limiter, the Qwiic port, board temperature. Not lamp " +
        "power (get_power).",
      inputSchema: { players },
    },
    ({ players: sel }) => guard(async () => ok(await fan(sel, (s) => s.getBoardPower()))),
  );
  server.registerTool(
    "set_board_power",
    {
      description:
        "Change the board's ELECTRICAL power (splanc.mini); unset fields keep their value; persisted. " +
        "led_supply_v sets the LED rail: 12 V DESTROYS 5 V strips (WS2812B, SK6812 5 V ...). Before asking for " +
        "12 V, confirm with the user that EVERY strip on the board's output ports is rated 12 V, then pass " +
        "confirm_strips_12v: true (required with 12). The firmware turns the ports off, ramps the rail to 12 V, " +
        "checks it, and turns them back on by itself; it works from any supply, including plain 5 V USB, where " +
        "the strips' current budget is small (~0.2 A at 12 V from a 900 mA port): a PD charger (>= 15 V PDO) " +
        "gives them amps. If a switch ever resets the board it comes back at 5 V (failsafe in the reply). " +
        "ports: which output ports are powered (eFuse on); " +
        "clear_faults re-arms a faulted rail or a locked-out port; qwiic: the Qwiic port's 3.3 V switch " +
        "(turning it off disconnects Qwiic modules and their driver).",
      inputSchema: {
        led_supply_v: z.union([z.literal(5), z.literal(12)]).optional().describe("LED rail setpoint, volts"),
        confirm_strips_12v: z
          .boolean()
          .optional()
          .describe("required true with led_supply_v 12: the user confirmed every strip on the ports is 12 V"),
        ports: z
          .array(z.number().int().min(0).max(1))
          .optional()
          .describe("the output ports to power, e.g. [0, 1]; [] = both off"),
        qwiic: z.boolean().optional().describe("Qwiic port power"),
        clear_faults: z.boolean().optional(),
        players,
      },
    },
    ({ led_supply_v, confirm_strips_12v, ports, qwiic, clear_faults, players: sel }) =>
      guard(async () => {
        if (led_supply_v === 12 && confirm_strips_12v !== true) {
          throw new ToolError(
            "12 V destroys 5 V strips: confirm with the user that every strip on the board's ports is rated " +
              "12 V, then pass confirm_strips_12v: true",
          );
        }
        return ok(
          await fan(sel, (s) =>
            s.setBoardPower({
              ledSupplyMv: led_supply_v === undefined ? undefined : led_supply_v * 1000,
              portEnableMask: ports === undefined ? undefined : ports.reduce((m, p) => m | (1 << p), 0),
              qwiicPower: qwiic,
              clearFaults: clear_faults === true ? true : undefined,
            }),
          ),
        );
      }),
  );

  // -- Wi-Fi rejoin policy (docs/design/wifi-rejoin-policy.md) ------------------------------
  server.registerTool(
    "get_wifi_policy",
    {
      description:
        "Read the player's Wi-Fi rejoin policy and link state: mode (auto / fixed / manual / offline), its " +
        "timings, whether it is joined / searching (next scan, how long the network has been unseen), and " +
        "ota_pending (a firmware update installed but not yet confirmed).",
      inputSchema: { players },
    },
    ({ players: sel }) => guard(async () => ok(await fan(sel, (s) => s.getWifiPolicy()))),
  );
  server.registerTool(
    "set_wifi_policy",
    {
      description:
        "Change how the player rejoins its Wi-Fi network; unset fields keep their value. auto: rescans 5 s " +
        "doubling to scan_cap_s and holding there; opt-in: slow to sparse_interval_s after decay_after_h hours unseen " +
        "(0 = off, the default; set it only when the user asks to save airtime/power on a long-absent network). " +
        "fixed: a rescan every interval_s. manual: never joins on its own (rejoin_now opens a ~2 min join " +
        "window). offline: for a forward-deployed unit with no AP — the Wi-Fi radio goes silent now and stays " +
        "off after reboots; Wi-Fi credentials are KEPT, so switching back to auto rejoins. Reconfiguring an " +
        "offline unit needs Bluetooth (the Splanc app) or the wired console — this bridge loses it. Before " +
        "manual/offline: get_wifi_policy and make sure ota_pending is false (confirm any pending firmware " +
        "update first, while the player is online); the player refuses otherwise (refused: ota_pending). Only " +
        "pass force=true when the user explicitly asks to go anyway. Confirm with the user before offline.",
      inputSchema: {
        mode: z.enum(["auto", "fixed", "manual", "offline"]).optional(),
        scan_cap_s: z.number().int().min(10).max(86400).optional().describe("auto: backoff cap (default 60)"),
        interval_s: z.number().int().min(10).max(86400).optional().describe("fixed: rescan period (default 300)"),
        decay_after_h: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("auto, opt-in: hours unseen before slowing down (0 = off, the default; e.g. 24)"),
        sparse_interval_s: z
          .number()
          .int()
          .min(60)
          .max(86400)
          .optional()
          .describe("auto: the slowed rescan period (default 900)"),
        rejoin_now: z.boolean().optional().describe("try to (re)join now (manual: opens a join window)"),
        force: z
          .boolean()
          .optional()
          .describe("override the unconfirmed-update refusal for manual/offline; only on the user's explicit say-so"),
        players,
      },
    },
    ({ mode, scan_cap_s, interval_s, decay_after_h, sparse_interval_s, rejoin_now, force, players: sel }) =>
      guard(async () =>
        ok(
          await fan(sel, (s) =>
            s.setWifiPolicy({
              mode,
              scanCapS: scan_cap_s,
              intervalS: interval_s,
              decayAfterH: decay_after_h,
              sparseIntervalS: sparse_interval_s,
              rejoinNow: rejoin_now === true,
              force: force === true,
            }),
          ),
        ),
      ),
  );

  // -- Lamp power (docs/design/lamp-power.md; the "power" feature) ------------------------
  server.registerTool(
    "get_power",
    {
      description:
        "Read each lamp's power state: on/off and its phase (on / off / turning_on / turning_off), brightness, " +
        "the running effect, what made the last change (boot, the app/agent, or the lid's touch sensor), the " +
        "boot behaviour (last / on / off), the ON and OFF transitions (style, duration, stored effect, look), and " +
        "the trigger wired to power (e.g. a lid touch sensor wired with setup_touch_sensor) with how often it fired.",
      inputSchema: { players },
    },
    ({ players: sel }) => guard(async () => ok(await fan(sel, (s) => s.getPower()))),
  );
  server.registerTool(
    "set_power",
    {
      description:
        "Turn lamps on or off (on: true/false) or flip them (toggle: true). Off = LEDs dark and the effect " +
        "paused; the lamp stays connected (Wi-Fi, app, this agent), so set_power on brings it back where it " +
        "was. The lamp's configured ON / OFF transition plays (set_transitions); instant: true cuts, duration_s " +
        "overrides the length for this change only. The state survives a reboot. Prefer this over " +
        "set_brightness 0 to switch a lamp off.",
      inputSchema: {
        on: z.boolean().optional(),
        toggle: z.boolean().optional().describe("flip the current state instead of `on`"),
        instant: z.boolean().optional().describe("skip the transition"),
        duration_s: z.number().min(0.1).max(30).optional().describe("this change's transition length"),
        players,
      },
    },
    ({ on, toggle, instant, duration_s, players: sel }) =>
      guard(async () =>
        ok(
          await fan(sel, (s) =>
            s.setPower({
              ...(on !== undefined ? { on } : {}),
              ...(toggle !== undefined ? { toggle } : {}),
              ...(instant !== undefined ? { instant } : {}),
              ...(duration_s !== undefined ? { durationS: duration_s } : {}),
            }),
          ),
        ),
      ),
  );
  server.registerTool(
    "setup_touch_sensor",
    {
      description:
        "Wire a capacitive touch module (a TTP223 board, e.g. the DAOKI red PCB with a round pad; its 3-pin " +
        "header is GND / I/O / VCC) to a lamp: generates its sensor driver (input with the pull toward idle, " +
        "debounce, lockout, the first 1 s after power-up ignored while the module recalibrates), loads it with " +
        "deploy_driver's path and, unless bind_power is false, binds its trigger to power so each touch toggles " +
        "the lamp on/off. Default: momentary, active-high (the module as shipped: pads A and B open). Before " +
        "calling, ask the user to check the solder pads: A bridged = active_low; B bridged = toggle (\"self-lock\"; " +
        "better to open it again and use momentary) - or meter I/O: 0 V idle and 3.3 V while touched = " +
        "active-high momentary. Wiring: VCC to 3V3 (never 5 V: I/O would swing to 5 V), GND to GND, I/O to a free " +
        "GPIO - ask which; on an ESP32-C6 SuperMini pick 0-3, 10, 11, 22 or 23 (20 and 14 drive LEDs, 6/7/21 an " +
        "IMU). Tell the user not to touch the lid for about a second after the lamp powers up. ONE sensor driver " +
        "runs at a time: this REPLACES any loaded driver (e.g. an IMU driver; check driver_state first and ask; " +
        "the native IMU is unaffected) and the result warns when it did. Effects can react to the same trigger " +
        "(uniform trigger touch_tap; fired(touch_tap)).",
      inputSchema: {
        gpio: z.number().int().min(0).max(30),
        active_low: z.boolean().optional().describe("OUT reads low while touched (TTP223 jumper A closed)"),
        mode: z.enum(["momentary", "toggle"]).optional().describe("Default momentary (TTP223 default)"),
        export_name: z.string().min(1).max(24).optional().describe('The trigger name (default "touch_tap")'),
        bind_power: z.boolean().optional().describe("Toggle the lamp on each touch (default true)"),
        players,
      },
    },
    ({ gpio, active_low, mode, export_name, bind_power, players: sel }) =>
      guard(async () =>
        ok(
          await fan(sel, (s) =>
            s.setupTouchSensor({ gpio, activeLow: active_low, mode, exportName: export_name, bindPower: bind_power }),
          ),
        ),
      ),
  );
  server.registerTool(
    "wire_trigger",
    {
      description:
        "Bind a sensor driver's trigger (an `export trigger name;` of the loaded driver, e.g. touch_tap) to a " +
        "lamp's power: target power = each firing toggles the lamp on/off; none = unbind (power then changes only " +
        "by set_power / the app). driver_state lists the loaded driver's exports.",
      inputSchema: {
        trigger: z.string().min(1).max(24).optional().describe('Default "touch_tap"'),
        target: z.enum(["power", "none"]),
        players,
      },
    },
    ({ trigger, target, players: sel }) =>
      guard(async () => ok(await fan(sel, (s) => s.wireTrigger(target === "power" ? (trigger ?? "touch_tap") : "")))),
  );
  const transition = z
    .object({
      style: z
        .enum(["fade", "cut", "effect"])
        .optional()
        .describe("fade (default when no effect is given), cut (instant), effect (play an effect)"),
      duration_s: z.number().min(0.1).max(30).optional().describe("Default 0.7 s on / 0.9 s off"),
      library_id: z.string().optional().describe("effect style: an effects-library entry (search_effects)"),
      source: z.string().optional().describe("effect style: effect source instead of library_id"),
      effect_id: z
        .string()
        .min(1)
        .max(32)
        .optional()
        .describe("effect style: its id on the lamp (default from the library entry); alone, an effect compiled this session"),
      keypoint: z
        .string()
        .min(1)
        .max(32)
        .optional()
        .describe("effect style: a saved look (keypoint) of that effect on the lamp, used as its starting uniforms"),
      uniforms: z
        .record(z.string(), uniformValue)
        .optional()
        .describe("effect style: uniform values by name (over the keypoint's); at most 8 values of <= 4 floats"),
    })
    .optional();
  server.registerTool(
    "set_transitions",
    {
      description:
        "Choose how each lamp turns ON and OFF (stored on the lamp, used by set_power, the app and the lid's " +
        "touch sensor), and what it does at boot. Per direction: fade (a brightness ramp over the running " +
        "effect; the safe default), cut (instant), or effect: play an effect, blended with the show (ON: from " +
        "dark into the effect, then into the show; OFF: from the show into the effect, then to dark). Pick an " +
        "effect from the library (search_effects with words like transition, bloom, sparkle, fade, wipe, " +
        "dissolve) or pass source. A transition effect may declare `uniform float power;` (the light level: 0 -> 1 " +
        "while turning on, 1 -> 0 while turning off, so ONE bloom effect serves both directions) and `uniform float " +
        "transition;` (0 -> 1 progress); without them it just plays and is faded in/out. keypoint = a saved look " +
        "of that effect on the lamp (list_keypoints while it runs) used as its uniforms. Effects should be cheap " +
        "(they render alongside the show for a moment). boot: last (restore the state before power was cut, the " +
        "default), on, or off. clear_effects forgets stored transition effects (that direction then fades).",
      inputSchema: {
        on: transition.describe("the ON transition"),
        off: transition.describe("the OFF transition"),
        boot: z.enum(["last", "on", "off"]).optional(),
        clear_effects: z.enum(["on", "off", "both"]).optional(),
        players,
      },
    },
    (a) =>
      guard(async () => {
        type Dir = NonNullable<typeof a.on>;
        // Resolve each direction's effect source once (library / source / an id compiled this session).
        const sources: Partial<Record<"on" | "off", { id: string; source: string }>> = {};
        for (const dir of ["on", "off"] as const) {
          const d: Dir | undefined = a[dir];
          if (!d) continue;
          let { effect_id, source } = d;
          if (d.library_id) {
            if (!library) throw new ToolError("library_id needs the effects library (search_effects); pass source");
            const r = await library.forDeploy(d.library_id, effect_id);
            source ??= r.entry.source;
            effect_id = r.effectId;
          }
          if (!source && effect_id) source = knownSources.get(effect_id);
          const wantsEffect = d.style === "effect" || source !== undefined || d.keypoint !== undefined;
          if (!wantsEffect) continue;
          if (d.style && d.style !== "effect") {
            throw new ToolError(`${dir}: an effect, keypoint or source needs style "effect" (got ${d.style})`);
          }
          if (!source) {
            throw new ToolError(`${dir}: style "effect" needs library_id (search_effects), source, or effect_id of an effect compiled this session`);
          }
          effect_id ??= slugEffectId("", `${dir}_transition`);
          knownSources.set(effect_id, source);
          sources[dir] = { id: effect_id, source };
        }
        return ok(
          await fan(a.players, async (s) => {
            const spec = async (dir: "on" | "off"): Promise<TransitionSpec | undefined> => {
              const d = a[dir];
              if (!d) return undefined;
              const src = sources[dir];
              const base: TransitionSpec = { style: d.style ?? (src ? "effect" : "fade"), durationS: d.duration_s };
              if (!src) return base;
              const c = await s.compile(src.source);
              if (!c.ok) {
                throw new ToolError(
                  `${dir}: the effect doesn't compile:\n${c.diagnostics.map((x) => `${x.line}:${x.col}: ${x.msg}`).join("\n")}`,
                );
              }
              const values: Record<string, UniformInput> = {};
              if (d.keypoint) {
                let kp: Record<string, number | number[]>;
                try {
                  kp = await s.keypointValues(d.keypoint, src.id);
                } catch (e) {
                  throw new ToolError(
                    `${dir}: no keypoint "${d.keypoint}" for effect ${src.id} on this lamp (${(e as Error).message}); ` +
                      "save it while that effect runs (deploy_effect, tune, save_keypoint), or pass uniforms",
                  );
                }
                const declared = new Set(c.uniforms.map((u) => u.name));
                for (const [k, v] of Object.entries(kp)) if (declared.has(k)) values[k] = v;
              }
              Object.assign(values, d.uniforms ?? {});
              const uniforms = Object.keys(values).length ? resolveUniforms(c.uniforms, values) : undefined;
              return {
                ...base,
                effect: { effectId: src.id, fxb: c.fxb, uniforms: c.uniforms },
                uniforms,
                label: d.keypoint,
              };
            };
            return s.setTransitions({
              on: await spec("on"),
              off: await spec("off"),
              boot: a.boot,
              clear: a.clear_effects,
            });
          }),
        );
      }),
  );

  // -- sensor drivers (FUG-107) -----------------------------------------------------------
  server.registerTool(
    "scan_i2c",
    {
      description:
        "Probe the player's sensor I2C bus and list the 7-bit addresses that answer (to identify an attached " +
        "module before writing a driver for it), each labelled with the parts that usually live there. Parts " +
        "marked (native) need no driver: the firmware runs them itself (the IMU; a DS3231 / PCF8563 / RV-3028 " +
        "clock chip, see get_clock). Feature `drivers`.",
      inputSchema: { players },
    },
    ({ players: sel }) => guard(async () => ok(await fan(sel, (s) => s.scanI2c()))),
  );
  server.registerTool(
    "deploy_driver",
    {
      description:
        "Compile and load a sensor DRIVER on the player: an effect-language program with `void poll()` (run every " +
        "interval_ms) that talks I2C via i2c_read8/i2c_read16/i2c_read16s(addr, reg) and i2c_write(addr, reg, val) " +
        "(all int; reads return -1 on a bus error) and publishes `export float|vecN name;` values. Every export " +
        "drives any effect uniform of the same name, live. One driver at a time (replaces the previous). feed_imu " +
        "routes an MPU-6050 driver's imu_raw_accel / imu_raw_gyro into the on-device fusion (A/B vs the native " +
        "driver; needs a reboot to go back). Each poll interrupts the running effect, so poll as slowly as the " +
        "data allows. Your choice for a sensor with a FIFO: read a batch per poll (i2c_prefetch of the FIFO " +
        "register; for feed_imu also export imu_raw_*_1/_2 and imu_fifo = (count, period s)). Measured on an " +
        "MPU-6050: 2 samples per 20 ms poll held 35 fps where 10 ms polls often fell to 30 and cost ~1 point " +
        "less frame time, but samples reach the fusion +5 ms later on average (+10 ms worst) and it updates at " +
        "50 Hz, not 100. Default interval_ms 10. `export float spin : topic \"rock/spin\";` also publishes the export " +
        "to the mesh (subscribers: an effect's `uniform float spin : topic \"rock/spin\";`), paced by the member's " +
        "publish settings (publish_topic; by default 20 Hz while it changes, one hop). name (a library id) is what get_mesh shows " +
        "for it. nodes (get_mesh node ids) loads it on those mesh members instead of `players`, through the " +
        "gateway (firmware with mesh_topics; the gateway's own node loads it directly): members the bridge has no " +
        "connection to included.",
      inputSchema: {
        source: z.string().min(1),
        interval_ms: z.number().int().min(5).max(10000).optional(),
        feed_imu: z.boolean().optional(),
        name: z.string().min(1).max(32).optional(),
        nodes: z.array(z.number().int().min(1).max(0xfffe)).min(1).max(9).optional(),
        gateway: z.string().optional(),
        players,
      },
    },
    ({ source, interval_ms, feed_imu, name, nodes, gateway, players: sel }) =>
      guard(async () =>
        ok(
          nodes
            ? await deployDriverToNodes(hub, opts.mesh ?? null, {
                source,
                intervalMs: interval_ms ?? 10,
                feedImu: feed_imu ?? false,
                ...(name ? { name } : {}),
                nodes,
                ...(gateway ? { gateway } : {}),
              })
            : await fan(sel, (s) => s.deployDriver(source, interval_ms ?? 10, feed_imu ?? false, name)),
        ),
      ),
  );
  server.registerTool(
    "driver_state",
    {
      description: "The running sensor driver: its exports' current values, polls, bus errors and on-device cost.",
      inputSchema: { players },
    },
    ({ players: sel }) => guard(async () => ok(await fan(sel, (s) => s.driverState()))),
  );
  server.registerTool(
    "remove_driver",
    {
      description: "Stop and unload the player's sensor driver.",
      inputSchema: { players },
    },
    ({ players: sel }) => guard(async () => ok(await fan(sel, (s) => s.removeDriver()))),
  );

  // -- the peripheral registry (peripherals/README.md) ---------------------------------
  const entryView = (e: PeripheralRegistryEntry, withSource: boolean) => {
    const m = e.manifest;
    return {
      id: m.id,
      name: m.name,
      vendor: m.vendor,
      summary: m.summary,
      bus: m.bus,
      connector: m.connector,
      status: m.status,
      ...(m.i2c
        ? {
            i2c: {
              addresses: m.i2c.addresses.map((a) => `0x${a.toString(16)}`),
              default_address: `0x${m.i2c.default_address.toString(16)}`,
              address_note: m.i2c.address_note,
              pullups: m.i2c.pullups,
              identify: m.i2c.identify,
            },
          }
        : {}),
      ...(m.usb ? { usb: m.usb } : {}),
      driver: {
        poll_interval_ms: m.driver.poll_interval_ms,
        settings: m.driver.config,
        exports: m.driver.exports,
        ...(withSource ? { source: e.driverSource } : {}),
      },
      ...(m.firmware
        ? {
            firmware: {
              mcu: m.firmware.mcu,
              version: m.firmware.version,
              build: m.firmware.bazel_target,
              flash: m.firmware.flash,
            },
          }
        : {}),
      repo_path: e.path,
    };
  };
  server.registerTool(
    "find_peripheral",
    {
      description:
        "Look up the splanc peripheral registry (known Qwiic/I2C and USB modules, each with a reference driver) " +
        "BEFORE writing a driver for someone's module. Search by I2C address (from scan_i2c), USB vid/pid, id, or " +
        "free text; with `players` and no other filter, scan those players' buses and check each candidate's ID " +
        "register. A hit is deployed with deploy_peripheral_driver. No hit: write a driver (deploy_driver) and, once " +
        "it works, offer the user to propose it as a registry entry (peripherals/CONTRIBUTING.md in the splanc repo).",
      inputSchema: {
        i2c_address: z.number().int().min(0).max(127).optional(),
        usb_vid: z.number().int().optional(),
        usb_pid: z.number().int().optional(),
        id: z.string().optional(),
        query: z.string().optional(),
        include_source: z.boolean().optional(),
        players: players.optional(),
      },
    },
    ({ i2c_address, usb_vid, usb_pid, id, query, include_source, players: sel }) =>
      guard(async () => {
        const src = include_source === true;
        if (id !== undefined) {
          const e = peripheralById(id);
          if (!e) throw new ToolError(`no registry entry ${id} (known: ${PERIPHERALS.map((p) => p.manifest.id).join(", ")})`);
          return ok(entryView(e, src));
        }
        if (i2c_address !== undefined) return ok(peripheralsAtAddress(i2c_address).map((e) => entryView(e, src)));
        if (usb_vid !== undefined && usb_pid !== undefined) {
          return ok(peripheralsForUsb(usb_vid, usb_pid).map((e) => entryView(e, src)));
        }
        if (query !== undefined) return ok(searchPeripherals(query).map((e) => entryView(e, src)));
        if (sel !== undefined) return ok(await fan(sel, (s) => s.identifyPeripherals()));
        return ok(PERIPHERALS.map((e) => entryView(e, false)));
      }),
  );
  server.registerTool(
    "deploy_peripheral_driver",
    {
      description:
        "Deploy a registry module's reference driver (find_peripheral) on the player, at the module's I2C address " +
        "(its default when omitted; e.g. a splanc.touch with jumpers soldered sits at 0x31-0x3F). `settings` " +
        "overrides the driver's other cfg_* values by name. Replaces any running driver.",
      inputSchema: {
        id: z.string().min(1),
        i2c_address: z.number().int().min(8).max(119).optional(),
        settings: z.record(z.string(), z.number().int()).optional(),
        interval_ms: z.number().int().min(5).max(10000).optional(),
        players,
      },
    },
    ({ id, i2c_address, settings, interval_ms, players: sel }) =>
      guard(async () => {
        const e = peripheralById(id);
        if (!e) throw new ToolError(`no registry entry ${id}`);
        return ok(await fan(sel, (s) => s.deployPeripheralDriver(e, i2c_address, settings ?? {}, interval_ms)));
      }),
  );
  server.registerTool(
    "update_peripheral",
    {
      description:
        "Update a registry module's firmware over its own I2C/Qwiic connection, no probe (entries with " +
        "firmware.dfu, e.g. splanc.touch with its bootloader, installed once at end-of-line by flash_peripheral). " +
        "`image_path` is the APP image (firmware.dfu's build target: raw .bin linked at app_start, or Intel HEX). " +
        "`i2c_address` is the module's address (default: the entry's default). Chained modules update one at a " +
        "time, in place. Replaces any running driver (redeploy it afterwards). A failed or cut update leaves the " +
        "module in its bootloader at the same address: just run it again.",
      inputSchema: {
        id: z.string().min(1),
        image_path: z.string().min(1),
        i2c_address: z.number().int().min(8).max(119).optional(),
        players,
      },
    },
    ({ id, image_path, i2c_address, players: sel }) =>
      guard(async () => {
        const e = peripheralById(id);
        if (!e) throw new ToolError(`no registry entry ${id}`);
        const dfu = e.manifest.firmware?.dfu;
        const updater = dfu ? flasherSource(dfu.method) : undefined;
        if (!dfu || !updater) throw new ToolError(`${id} has no firmware update over I2C`);
        const addr = i2c_address ?? e.manifest.i2c?.default_address;
        if (addr === undefined) throw new ToolError(`${id}: give i2c_address`);
        let file: Uint8Array;
        try {
          file = new Uint8Array(readFileSync(image_path));
        } catch (err) {
          throw new ToolError(`can't read ${image_path}: ${(err as Error).message}`);
        }
        let image: Uint8Array;
        try {
          // HEX carries addresses: take the app section. A .bin is the app as linked.
          const isHex = new TextDecoder().decode(file.subarray(0, 16)).trimStart().startsWith(":");
          image = isHex ? flashImage(file, 16 * 1024).subarray(dfu.app_start) : file;
          if (image.length === 0 || image.length > 16 * 1024 - dfu.app_start) throw new Error("not an app image for this module");
        } catch (err) {
          throw new ToolError(`${image_path}: ${(err as Error).message}`);
        }
        return ok(
          await fan(sel, (s) =>
            s.updatePeripheral(e, updater, image, addr, (f, phase) =>
              progress(`${id}: ${progressBar(f)} ${Math.round(f * 100)}% ${phase}`, f),
            ),
          ),
        );
      }),
  );
  server.registerTool(
    "set_peripheral_address",
    {
      description:
        "Give a registry module a new I2C address without soldering (modules whose entry has i2c.commissioning, " +
        "e.g. splanc.touch firmware 1.1+), so several can share one Qwiic chain. Commission ONE AT A TIME: with " +
        "only the new module at `from` (e.g. 0x30, where a fresh splanc.touch sits), move it to a free `to`, then " +
        "plug in the next. Two modules at the same address answer as one and would both move. The address is " +
        "saved in the module. Omit `to` to send it back to its jumper-selected address. Checks `to` is free and the " +
        "part's ID before, and the new address after; replaces any running driver (redeploy it afterwards).",
      inputSchema: {
        id: z.string().min(1),
        from: z.number().int().min(8).max(119),
        to: z.number().int().min(8).max(119).optional(),
        players,
      },
    },
    ({ id, from, to, players: sel }) =>
      guard(async () => {
        const e = peripheralById(id);
        if (!e) throw new ToolError(`no registry entry ${id}`);
        return ok(await fan(sel, (s) => s.setPeripheralAddress(e, from, to)));
      }),
  );
  server.registerTool(
    "flash_peripheral",
    {
      description:
        "Program a registry module's own MCU (e.g. splanc.touch's ATtiny1616) FROM THE LAMP over UPDI, with no " +
        "programmer: the lamp runs a UPDI flasher driver that writes `image_path` (Intel HEX or raw .bin, built by " +
        "the entry's firmware.build Bazel target) and verifies it. Before calling, have the user wire the module's " +
        "UPDI pad to `tx_pin` (a free header GPIO; on the ESP32-P4 dev kit e.g. 22) and its 3V3 and GND to the " +
        "lamp's, with the module NOT also on the I2C bus. One player at a time. Replaces any running driver; takes " +
        "seconds. Needs firmware with feature `driver_blob`.",
      inputSchema: {
        id: z.string().min(1),
        image_path: z.string().min(1),
        tx_pin: z.number().int().min(0).max(63),
        rx_pin: z.number().int().min(0).max(63).optional(),
        players,
      },
    },
    ({ id, image_path, tx_pin, rx_pin, players: sel }) =>
      guard(async () => {
        const e = peripheralById(id);
        if (!e) throw new ToolError(`no registry entry ${id}`);
        const method = e.manifest.firmware?.flash?.method;
        const flasher = method ? flasherSource(method) : undefined;
        if (!flasher) throw new ToolError(`${id} has no firmware this agent can flash`);
        let file: Uint8Array;
        try {
          file = new Uint8Array(readFileSync(image_path));
        } catch (err) {
          throw new ToolError(`can't read ${image_path}: ${(err as Error).message}`);
        }
        let image: Uint8Array;
        try {
          image = flashImage(file, 16 * 1024);
        } catch (err) {
          throw new ToolError(`${image_path}: ${(err as Error).message}`);
        }
        return ok(
          await fan(sel, (s) =>
            s.flashPeripheral(e, flasher, image, tx_pin, rx_pin, (f, phase) =>
              progress(`${id}: ${progressBar(f)} ${Math.round(f * 100)}% ${phase}`, f),
            ),
          ),
        );
      }),
  );

  /** The source's lints as a tool-result note ("" when clean): deploy_effect
   * reports them too, for an agent that skipped compile_effect. */
  async function lintNote(source: string): Promise<string> {
    const ws = await lintWarnings(source).catch(() => []);
    if (ws.length === 0) return "";
    return `Warnings (fix them and deploy again):\n${ws.map((w) => `${w.line}:${w.col}: ${w.msg}`).join("\n")}`;
  }

  // -- effect authoring -------------------------------------------------------------------
  server.registerTool(
    "compile_effect",
    {
      description:
        "Compile effect source with the compiler matching each selected player's firmware (one compile per distinct " +
        "firmware). Returns diagnostics, warnings, the uniform manifest and the bytecode size. Each warning has a " +
        "kind. kind \"correctness\": fix these, e.g. a rate uniform multiplying `time` inside a phase makes the " +
        "effect jump when the slider moves (integrate it in update()), and a `state` update() only ever grows stalls " +
        "after days of uptime (effects run indefinitely: wrap it, `x = fract(x + dt * rate)`). kind \"perf\" (msg \"warning: perf: …\"): " +
        "it runs, but slower than it should (e.g. a float literal in fixed maths) — fix them too. Touches nothing " +
        "on the device.",
      inputSchema: { source: z.string(), effect_id: z.string().optional(), players },
    },
    ({ source, effect_id, players: sel }) =>
      guard(async () => {
        const out = await fan(sel, async (s) => {
          const c = await s.compile(source);
          return {
            ok: c.ok,
            diagnostics: c.diagnostics,
            // Lints are source-level: a player whose (older) compiler can't lint
            // gets this bundle's. Fix them like errors (see effect-language.md);
            // perf warnings ("warning: perf: …") run, but slower than they should.
            warnings: c.ok ? withKinds(c.warnings ?? (await lintWarnings(source))) : [],
            uniforms: c.uniforms,
            bytecode_bytes: c.bytecodeBytes,
            textures: c.textures,
            compiler: s.toolchain?.version ?? "local",
            ...(await compileGroups(s, c)),
          };
        });
        if (effect_id) knownSources.set(effect_id, source);
        return ok(out);
      }),
  );
  server.registerTool(
    "estimate_effect",
    {
      description:
        "OFFLINE frame-cost estimate (the cost model; instant, touches nothing on the device) of effect source on " +
        "each selected player: estimated frame ms and fraction of the frame budget at that player's LED count, the " +
        "hottest opcodes, and `findings`: the top cost findings — what to change and about how many cycles per LED " +
        "each saves (apply them first). Iterate with this, then confirm with deploy_effect + measure_effect (the " +
        "real numbers; the model is fitted to the C6 interpreter but can read low on branchy, buffer or texture " +
        "effects).",
      inputSchema: { source: z.string(), players },
    },
    ({ source, players: sel }) =>
      guard(async () => {
        const out = await hub.each(sel, async (s, p) => {
          const c = await s.compile(source);
          if (!c.ok) {
            throw new ToolError(
              `the effect doesn't compile:\n${c.diagnostics.map((x) => `${x.line}:${x.col}: ${x.msg}`).join("\n")}`,
            );
          }
          const leds = await s.ledCount();
          const d = estimateAcrossDevices(c.fxb, [
            { key: p.id, label: p.name, table: defaultCostTable(), ledCount: leds, calibrated: false },
          ]).devices[0]!;
          const findings = [...costFindings(c, source, leds), ...groupCostFindings(source)];
          return {
            leds,
            estimate_ms: +d.estimate.totalMs.toFixed(2),
            band_ms: [+d.estimate.errorBand.lowMs.toFixed(2), +d.estimate.errorBand.highMs.toFixed(2)],
            budget_used: Number.isFinite(d.budget.fraction) ? +d.budget.fraction.toFixed(2) : null,
            hot_opcodes: d.estimate.hotOpcodes.slice(0, 6).map((h) => `${h.op} ${Math.round(h.fraction * 100)}%`),
            ...(findings.length ? { findings } : {}),
            ...(c.warnings?.length ? { warnings: c.warnings.map((w) => `line ${w.line}: ${w.msg}`) } : {}),
            model: "C6 default table, fitted on the HITL bench (±15%; reads low on branchy/buffer/texture effects)",
          };
        });
        return ok(shape(out, sel !== undefined));
      }),
  );
  server.registerTool(
    "preview_effect",
    {
      description:
        "Render an effect with the device's own VM at the given times (s) and uniform values. One player: its real " +
        "map, an image per time + per-LED colours. Several players or a room: every fixture in the room's shared " +
        "frame (poses from set_fixture_pose), one image per time. Touches nothing on the device.",
      inputSchema: {
        source: z.string().optional(),
        effect_id: z.string().optional(),
        uniforms: z.record(z.string(), uniformValue).optional(),
        times: z.array(z.number().min(0).max(600)).max(8).optional(),
        include_colors: z.boolean().optional(),
        players,
      },
    },
    (args) =>
      guard(async () => {
        const source = args.source ?? (args.effect_id ? knownSources.get(args.effect_id) : undefined);
        if (!source) throw new ToolError("pass `source`, or the `effect_id` of an effect compiled/deployed this session");
        const targets = await hub.select(args.players);
        const times = args.times ?? [0, 1, 2];
        if (targets.length === 1) return previewOne(hub, targets[0]!.id, source, times, args);
        return previewRoom(hub, args.players, source, times, args.uniforms);
      }),
  );
  server.registerTool(
    "deploy_effect",
    {
      description:
        "Compile (per firmware) and upload an effect to every selected player; activate=true makes it the running " +
        "effect. Each player's frame cost is estimated first and reported, but the estimate is uncalibrated and " +
        "never blocks a deploy: the fixture is the measure (measure_effect after deploying). Several players start it " +
        "together: it is loaded on every one first (the running effect keeps playing), then all switch on one " +
        "scheduled frame of their shared clock (`start` in the result says who was scheduled, timed from the hub, " +
        "started on arrival on older firmware, or failed; the rest still start together). An effect with state " +
        "then keeps running on FX deck B (no JIT) until the next deploy; each result's deck and note say so. force " +
        "is accepted and ignored (kept for older callers). The previous effect is remembered for rollback_effect. " +
        "nodes (get_mesh node ids) deploys to those mesh members instead of `players`, through the gateway " +
        "(compiled once by it; they switch together; members the bridge has no connection to included)." +
        (library
          ? " Pass library_id to deploy a library entry (search_effects) instead of source. Successful deploys " +
            "are kept in the effects library: give name, description and tags."
          : ""),
      inputSchema: library
        ? {
            effect_id: z.string().min(1).max(32).optional(),
            source: z.string().optional(),
            ...DEPLOY_LIBRARY_SHAPE,
            activate: z.boolean().optional(),
            force: z.boolean().optional(),
            players,
            ...MESH_NODES_SHAPE,
          }
        : {
            effect_id: z.string().min(1).max(32),
            source: z.string(),
            activate: z.boolean().optional(),
            force: z.boolean().optional(),
            players,
            ...MESH_NODES_SHAPE,
          },
    },
    (args: {
      effect_id?: string | undefined;
      source?: string | undefined;
      library_id?: string | undefined;
      name?: string | undefined;
      description?: string | undefined;
      tags?: string[] | undefined;
      activate?: boolean | undefined;
      force?: boolean | undefined;
      players?: string | string[] | undefined;
      nodes?: number[] | undefined;
      gateway?: string | undefined;
    }) =>
      guard(async () => {
        let { effect_id, source } = args;
        if (library && args.library_id) {
          const r = await library.forDeploy(args.library_id, effect_id);
          source ??= r.entry.source;
          effect_id = r.effectId;
        }
        if (!source) throw new ToolError("pass `source` (or `library_id`, a library entry from search_effects)");
        effect_id ??= slugEffectId(args.name ?? "", "effect");
        const out = args.nodes
          ? ok(
              await deployEffectToNodes(hub, opts.mesh ?? null, {
                effectId: effect_id,
                source,
                activate: args.activate ?? true,
                nodes: args.nodes,
                ...(args.gateway ? { gateway: args.gateway } : {}),
              }),
            )
          : await deploy(effect_id, source, args.activate, args.force, args.players);
        // Lints ride last (after the library note), for an agent that skipped compile_effect.
        const lint = await lintNote(source);
        const withLint = <T extends { content: unknown[] }>(r: T): T =>
          lint ? { ...r, content: [...r.content, { type: "text" as const, text: lint }] } : r;
        if (!library || !deploySucceeded(out)) return withLint(out);
        const note = await library.noteDeploy({
          source,
          library_id: args.library_id,
          effect_id,
          name: args.name,
          description: args.description,
          tags: args.tags,
          perf: deployPerf(out),
        });
        return withLint({ ...out, content: [...out.content, { type: "text" as const, text: deployNoteText(note) }] });
      }),
  );
  const deploy = (
    effect_id: string,
    source: string,
    activate: boolean | undefined,
    force: boolean | undefined,
    sel: Selector,
  ) =>
      (async () => {
        knownSources.set(effect_id, source);
        // Several players, activated: meshes are reached through one gateway each (the
        // members are never opened: meshDeploy.ts), so only the gateways and the
        // standalone lamps compile; a member runs its gateway's build.
        const multi = (activate ?? true) && (await hub.select(sel)).length > 1;
        const meshes = multi ? await groupByMesh(hub, opts.mesh ?? null, (await hub.select(sel)).map((p) => p.id)) : null;
        const compileSel: Selector = meshes ? [...meshes.standalone, ...meshes.groups.map((g) => g.gateway.id)] : sel;
        // 1. Compile + estimate every target before touching any of them.
        const builds = await hub.each(compileSel, async (s, p) => {
          const c = await s.compile(source);
          if (!c.ok) {
            throw new ToolError(
              `the effect doesn't compile:\n${c.diagnostics.map((x) => `${x.line}:${x.col}: ${x.msg}`).join("\n")}`,
            );
          }
          const leds = await s.ledCount();
          progress(`${p.name}: compiled (${c.bytecodeBytes} B, ${leds} LEDs)`);
          const est = estimateAcrossDevices(c.fxb, [
            { key: p.id, label: p.name, table: defaultCostTable(), ledCount: leds, calibrated: false },
          ]).devices[0]!;
          return { c, leds, est };
        });
        const failed = builds.filter((b) => !b.ok);
        if (failed.length) {
          const held: PlayerResult<unknown>[] = builds.map((b) =>
            b.ok ? { player: b.player, ok: true, result: "not deployed (another player failed)" } : b,
          );
          return ok(shape(held, sel !== undefined)) as ReturnType<typeof ok>;
        }
        const over = builds.filter((b) => !(b.result!.est.budget.fraction <= 1));
        const estimates: Record<string, unknown> = Object.fromEntries(
          builds.map((b) => [
            b.player.name,
            {
              leds: b.result!.leds,
              estimate_ms: +b.result!.est.estimate.totalMs.toFixed(2),
              budget_used: Number.isFinite(b.result!.est.budget.fraction) ? +b.result!.est.budget.fraction.toFixed(2) : null,
              model: "C6 default table (±15%; measure_effect after deploying)",
            },
          ]),
        );
        for (const g of meshes?.groups ?? []) {
          for (const m of g.members.slice(1)) estimates[m.name] = { as: g.gateway.name, note: "a mesh member: estimated as its gateway (its LED count is not read)" };
        }
        // The estimate is uncalibrated: it never gates a deploy (owner rule; the fixture is the
        // performance gold standard). An over-budget estimate becomes a note, and measure_effect
        // on the device is the real check.
        void force;
        const estimateNote = over.length
          ? `The uncalibrated estimate suggests ${over.map((b) => b.player.name).join(", ")} may run over the frame ` +
            `budget; deployed anyway. Run measure_effect to see the real cost on the fixture.` +
            findingsText(costFindings(over[0]!.result!.c, source, over[0]!.result!.leds))
          : undefined;
        const compiled = new Map(builds.map((b) => [b.player.id, b.result!.c]));
        for (const g of meshes?.groups ?? []) for (const m of g.members) compiled.set(m.id, compiled.get(g.gateway.id)!);
        // 2. Several players: load it everywhere first, then start it on all of them at
        // one instant on the shared clock (D-650); a mesh through its gateway.
        if (meshes) {
          const r = await deployInStep(hub, effect_id, source, compiled, sel, meshes);
          const note = estimateNote ? { estimate_note: estimateNote } : {};
          const groups = await deployGroups(hub, compileSel, compiled, effect_id, true);
          return ok({ ...r.out, estimates, ...r.extra, ...note, ...groups });
        }
        // One player (or activate=false): upload and activate on arrival.
        const deployed = await hub.each(sel, async (s, p) => {
          const t0 = performance.now();
          progress(`${p.name}: uploading ${effect_id}…`);
          const r = await s.deployEffect(effect_id, source, activate ?? true, compiled.get(p.id) as CompileOutcome | undefined);
          progress(`${p.name}: deployed ${effect_id} (${Math.round(performance.now() - t0)} ms)`);
          return r;
        });
        const out = shape(deployed, sel !== undefined) as Record<string, unknown>;
        const note = {
          ...(estimateNote ? { estimate_note: estimateNote } : {}),
          ...(await deployGroups(hub, compileSel, compiled, effect_id, false)),
        };
        return ok(
          sel === undefined && deployed.length === 1
            ? out && typeof out === "object"
              ? { ...out, ...note }
              : out
            : { ...out, estimates, ...note },
        );
      })();
  server.registerTool(
    "set_effect",
    {
      description:
        'Activate the loaded effect by id, or "off" to clear it. Several players switch on the same frame (lead_ms).',
      inputSchema: { effect_id: z.string(), lead_ms: leadMs, players },
    },
    ({ effect_id, lead_ms, players: sel }) =>
      guard(async () =>
        ok(await scheduled(hub, sel, lead_ms, (at) => fan(sel, (s) => s.setEffect(effect_id, at(s)), control))),
      ),
  );
  server.registerTool(
    "rollback_effect",
    {
      description:
        "Restore the effect that was running before the last deploy_effect or crossfade_to. After a crossfade it " +
        "is still loaded on the other deck, so this fades back to it (over `seconds`, default at once) and calling " +
        "it again swaps back; after a deploy it is re-uploaded. With nothing to restore the effect is turned off. " +
        "Meshed lamps go through their gateway, as deploy_effect: every member switches (or fades) back on one " +
        "scheduled frame, with the values it had.",
      inputSchema: { seconds: z.number().min(0).max(600).optional(), players },
    },
    ({ seconds, players: sel }) => guard(async () => ok(await rollbackEffect(hub, sel, seconds ?? 0, opts.mesh ?? null, fan))),
  );
  server.registerTool(
    "crossfade_to",
    {
      description:
        "Crossfade smoothly from the running effect to another, on every selected player together. The new effect " +
        "(source, or effect_id of one compiled/deployed this session, or the id of the effect already waiting on " +
        "the idle deck) is loaded onto the idle FX deck, then the device blends A<->B over `seconds` with the " +
        "given curve; several players share one clock and fade in lockstep. The outgoing effect stays loaded on " +
        "its deck: rollback_effect fades back to it. It replaces anything already waiting on the idle deck (list_decks " +
        "shows the decks). Frame cost is estimated like deploy_effect and reported, never blocking (both effects " +
        "render during the fade; measure_effect is the real check). Deck B is runtime-only: after a reboot the player resumes deck A's effect. " +
        "library_id fades to an effects-library entry (search_effects) instead of source.",
      inputSchema: {
        effect_id: z.string().min(1).max(32).optional().describe("Default: from the library entry"),
        source: z.string().optional(),
        library_id: z.string().optional(),
        seconds: z.number().min(0).max(600).optional().describe("Fade length, s (default 5)"),
        curve: z.enum(["linear", "ease", "ease_in", "ease_out"]).optional().describe("Default ease (smoothstep)"),
        color_mode: z.enum(["rgb", "hsv"]).optional().describe("Blend colour space (default rgb)"),
        ppa_blend: z
          .boolean()
          .optional()
          .describe(
            "EXPERIMENTAL, ESP32-P4 lamps only (default off): blend an rgb fade on the P4's 2-D accelerator, cheaper " +
              "than the CPU but NOT bit-exact (mid-fade colours differ by up to 2/255 from the preview and other lamps). " +
              "Other lamps ignore it.",
          ),
        uniforms: z.record(z.string(), uniformValue).optional().describe("Start values for the incoming effect"),
        force: z.boolean().optional(),
        lead_ms: leadMs,
        players,
      },
    },
    (a) =>
      guard(async () => {
        let { effect_id, source } = a;
        if (a.library_id) {
          if (!library) throw new ToolError("library_id needs the effects library (search_effects); pass source");
          const r = await library.forDeploy(a.library_id, effect_id);
          source ??= r.entry.source;
          effect_id = r.effectId;
        }
        if (!effect_id) throw new ToolError("pass effect_id (or library_id, a library entry from search_effects)");
        return ok(await crossfadeTo(hub, { ...a, effect_id, source }, opts.mesh ?? null));
      }),
  );
  server.registerTool(
    "list_decks",
    {
      description:
        "Each player's two FX decks: which effect is loaded and running on A and B, the crossfade position " +
        "(0 = all A, 1 = all B) and blend mode, and which deck is live (shown; the deck uniform and keypoint tools " +
        "address by default).",
      inputSchema: { players },
    },
    ({ players: sel }) => guard(async () => ok(await fan(sel, (s) => s.deckStatus()))),
  );
  server.registerTool(
    "measure_effect",
    {
      description:
        "Measure the running effect for `seconds` on every selected player: frame cycles vs the frame budget, " +
        "overruns, heap, and the framerate the player autoscaled it to (current_fps, 25..80). Over budget = it " +
        "can't hold 25 fps (or a pinned rate) and lags: it keeps playing at the rate it achieves (lagging, " +
        "achieved_fps; the player never stops it). Simplify it if smoothness matters; rollback_on_overrun rolls " +
        "back an over-budget effect automatically.",
      inputSchema: { seconds: z.number().min(1).max(60), rollback_on_overrun: z.boolean().optional(), players },
    },
    ({ seconds, rollback_on_overrun, players: sel }) =>
      guard(async () =>
        ok(
          await fan(sel, async (s) => {
            const m = await s.measureEffect(seconds);
            if (rollback_on_overrun && String(m["verdict"] ?? "").startsWith("over budget")) {
              m["rollback"] = await s.rollback();
            }
            return m;
          }).then(async (r) => {
            await library?.noteMeasure(r);
            return r;
          }),
        ),
      ),
  );

  // -- FX debugger (pause / step / snapshot / compare with the preview) ------------------
  registerFxDebugTools(server, fan, knownSources);

  // -- fixture review -------------------------------------------------------------------
  server.registerTool(
    "plot_fixture",
    {
      description:
        "A 3D plot of a fixture's LED map as a PNG, for checking a map or a room layout: front (from +z), side " +
        "(from +x), top (from +y) and isometric views in one image, metres, +y up, axes, bounding box, wiring " +
        "order, LED index hints and a scale bar; mapped LEDs are dots, interpolated (unmapped) LEDs rings. " +
        "color_by: index (default), confidence, segment, channel, fixture, or effect = one frame of an effect " +
        "(source or effect_id, at `time` with `uniforms`, the device's own VM as in preview_effect), or group = the " +
        "fixture's LED groups: each LED in the colour of the child of `group` it belongs to (default: the top-level " +
        "groups; overlap goes to the first child, as group_index), grey = in none, legend `path: n LEDs`. Several " +
        "players or a room: every fixture placed by its pose in one scene, coloured by fixture. Also returns the " +
        "numbers: LED counts (mapped vs interpolated), channels, segments, bounding boxes. Touches nothing on the " +
        "device.",
      inputSchema: {
        color_by: z.enum(["index", "confidence", "segment", "channel", "fixture", "effect", "group"]).optional(),
        group: z.string().optional().describe('color_by "group": the parent group whose children colour the LEDs (default: top level)'),
        source: z.string().optional(),
        effect_id: z.string().optional(),
        time: z.number().min(0).max(600).optional(),
        uniforms: z.record(z.string(), uniformValue).optional(),
        size: z.number().int().min(384).max(1024).optional().describe("Image width, px (default 768)"),
        labels: z.boolean().optional().describe("LED index hints (default true)"),
        players,
      },
    },
    (a) => guard(async () => plotFixture(hub, a)),
  );

  // -- LED groups (docs/design/led-groups.md §6) -------------------------------------------
  server.registerTool(
    "get_groups",
    {
      description:
        "A fixture's LED groups: named, nested sets of LED ids (dotted paths such as tips.tip3; LED id = wiring " +
        "order) that effects query with in_group(\"p\"), group_index(\"p\"), group_count(\"p\"), group_t(\"p\") and " +
        "group_child_t(\"p\"). Per player: map_id, groups_hash, led_count, each group's path, LED count, ranges " +
        "[[start,count],...], colour and children, and tree_text (an indented outline with counts).",
      inputSchema: { players },
    },
    ({ players: sel }) => guard(async () => ok(await fan(sel, (s) => s.getGroups()))),
  );
  server.registerTool(
    "set_groups",
    {
      description:
        "Write a fixture's LED groups. ASK THE USER before replacing or deleting groups it already has. mode " +
        "replace (default) overwrites them, merge replaces or adds the given paths, delete removes the given paths " +
        "and their descendants. Each group: path (1-4 dot-separated names of a-z, 0-9, _; a parent includes its " +
        "children), the LEDs as ranges [[start,count],...] and/or leds [ids], optional color \"#rrggbb\". copy_from " +
        "copies another player's groups instead (refused if they name LEDs past this fixture's count). The fixture " +
        "stores them, and group effects running on it relink at once (relinked). Needs a direct connection to the " +
        "fixture: a mesh member this host isn't connected to can't be changed through its gateway.",
      inputSchema: {
        groups: z
          .array(
            z.object({
              path: z.string(),
              ranges: z.array(z.tuple([z.number().int().min(0), z.number().int().min(1)])).optional(),
              leds: z.array(z.number().int().min(0)).optional(),
              color: z.string().regex(/^#?[0-9a-fA-F]{6}$/).optional(),
            }),
          )
          .max(128)
          .optional(),
        mode: z.enum(["replace", "merge", "delete"]).optional(),
        copy_from: z.string().optional().describe("Copy this player's groups (name or id) instead of `groups`"),
        players,
      },
    },
    (a) =>
      guard(async () => {
        let source: LedGroupDef[] | null = null;
        if (a.copy_from) {
          const [r] = await hub.each(a.copy_from, (s) => s.groupsInfo());
          if (!r || !r.ok) throw new ToolError(`couldn't read the groups of ${a.copy_from}: ${r?.error ?? "not found"}`);
          source = r.result!.groups?.groups ?? [];
        }
        const mode = a.mode ?? "replace";
        const given: LedGroupDef[] = source ?? (a.groups ?? []).map(groupDefOf);
        return ok(
          await fan(a.players, async (s) => {
            const cur = await s.groupsInfo();
            if (a.copy_from) {
              const past = given.find((g) => g.ranges.some((_, i) => i % 2 === 0 && g.ranges[i]! + g.ranges[i + 1]! > cur.ledCount));
              if (past) {
                throw new ToolError(
                  `can't copy: group '${past.path}' names LEDs past this fixture's ${cur.ledCount} LEDs (it was made for another map)`,
                );
              }
            }
            const next = mergeGroups(cur.groups?.groups ?? [], given, a.copy_from ? "replace" : mode);
            return s.setGroups(next.length ? { mapId: cur.mapId, groups: next } : null);
          }),
        );
      }),
  );
  server.registerTool(
    "suggest_groups",
    {
      description:
        "PROPOSE LED groups from a fixture's shape and topology (writes nothing): tips = the branches that end away " +
        "from the centre (tips.tipK), core = the rest, faces = clusters on the core shell (core.faceK), segments = " +
        "one per topology segment, channels = one per output channel, bands = height quartiles. Returns the groups " +
        "(path, ranges, LED count, why), the id-run count per group (fragmentation: many runs make a bigger group " +
        "module), notes, and a plot of the proposal. Show it to the user; call set_groups only once they agree.",
      inputSchema: {
        kinds: z.array(z.enum(SUGGEST_KINDS as [SuggestKind, ...SuggestKind[]])).optional().describe("Default tips, core, faces"),
        max_groups: z.number().int().min(1).max(128).optional().describe("Default 64"),
        players,
      },
    },
    (a) =>
      guard(async () => {
        const per = await hub.each(a.players, async (s, p) => {
          const b = await s.mappingBundle();
          if (!b.map || (b.map.ledCount ?? 0) === 0) throw new ToolError("this player has no stored map (map it in the app first)");
          const dev = await s.device().catch(() => null);
          const channels = ((dev?.["channels"] as { ledCount: number }[] | undefined) ?? []).map((c) => c.ledCount);
          const r = suggestGroups(suggestInput(b.map, b.topology ?? null, channels), {
            ...(a.kinds ? { kinds: a.kinds } : {}),
            ...(a.max_groups ? { maxGroups: a.max_groups } : {}),
          });
          // The plot: every proposed group a colour of its own.
          const flat: LedGroupsDoc = { mapId: b.map.mapId, groups: r.groups.map((g) => ({ path: g.path.replace(/\./g, "_"), ranges: g.ranges })) };
          const scene = buildScene([{ name: p.name, bundle: b, groups: flat }], "group");
          const img = renderScene(scene.points, {
            size: 640,
            labels: false,
            title: `${p.name}: SUGGESTED GROUPS`,
            subtitle: "PROPOSAL ONLY  METRES, +Y UP",
            legend: scene.legend,
            fixtures: [p.name],
            outline: false,
          });
          return { name: p.name, r, png: img.png };
        });
        const good = per.filter((x) => x.ok).map((x) => x.result!);
        if (good.length === 0) throw new ToolError(per.map((x) => `${x.player.name}: ${x.error}`).join("; "));
        const view = (x: (typeof good)[number]) => ({
          groups: x.r.groups.map((g) => ({ path: g.path, ranges: pairsOf(g.ranges), leds: g.leds, why: g.why })),
          stats: x.r.stats,
          ...(x.r.notes.length ? { notes: x.r.notes } : {}),
          plot: "attached image",
        });
        const body =
          good.length === 1 && a.players === undefined
            ? view(good[0]!)
            : {
                players: Object.fromEntries(good.map((g) => [g.name, view(g)])),
                ...(per.some((x) => !x.ok) ? { failed: per.filter((x) => !x.ok).map((x) => ({ ...x.player, error: x.error })) } : {}),
              };
        return ok(
          body,
          good.map((g) => ({ type: "image" as const, data: g.png.toString("base64"), mimeType: "image/png" })),
        );
      }),
  );

  // -- textures ---------------------------------------------------------------------------
  server.registerTool(
    "list_textures",
    { description: "The active effect's texture ports: index, width, height, components.", inputSchema: { players } },
    ({ players: sel }) => guard(async () => ok(await fan(sel, (s) => s.listTextures()))),
  );
  const color = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)]);
  server.registerTool(
    "stream_texture",
    {
      description:
        "Stream bridge-generated frames into a texture port (quantized, delta- and RLE-coded) until stop_texture. " +
        "Sources: solid, gradient, noise, or frames (texture-sized RGBA, base64).",
      inputSchema: {
        tex_index: z.number().int().min(0),
        source: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("solid"), color }),
          z.object({ kind: z.literal("gradient"), from: color, to: color, speed: z.number().optional() }),
          z.object({ kind: z.literal("noise"), scale: z.number().optional(), speed: z.number().optional() }),
          z.object({ kind: z.literal("frames"), rgba_base64: z.array(z.string()).min(1) }),
        ]),
        fps: z.number().min(1).max(30).optional(),
        players,
      },
    },
    ({ tex_index, source, fps, players: sel }) =>
      guard(async () => ok(await fan(sel, (s) => s.streamTexture(tex_index, source as TextureSource, fps ?? 10)))),
  );
  server.registerTool(
    "stop_texture",
    {
      description: "End a stream started by stream_texture.",
      inputSchema: { tex_index: z.number().int().min(0), players },
    },
    ({ tex_index, players: sel }) => guard(async () => ok(await fan(sel, async (s) => s.stopTexture(tex_index)))),
  );

  // -- identity (guarded) ---------------------------------------------------------------
  server.registerTool(
    "set_device_name",
    {
      description:
        "Rename ONE player. Persists and changes its Bluetooth name, so ONLY with the user's explicit confirmation: " +
        "pass confirm=true after asking.",
      inputSchema: { name: z.string().min(1).max(32), confirm: z.boolean(), player: z.string().optional() },
    },
    ({ name, confirm, player }) =>
      guard(async () => {
        const t = await hub.select(player);
        if (t.length !== 1) throw new ToolError("rename one player at a time: pass player");
        return ok(await fan(player, async (s) => ({ name: await s.setDeviceName(name, confirm) })));
      }),
  );

  return server;
}

// -- views --------------------------------------------------------------------------------

async function playersView(hub: Hub): Promise<Record<string, unknown>> {
  const all = await hub.players();
  return {
    players: all.map((p) => ({
      id: p.id,
      name: p.name,
      host: p.host,
      firmware: p.fw ?? null,
      rooms: hub.groupsOf(p.id),
      posed: !!hub.pose(p.id),
      found_by: p.sources,
      // How this run confirmed it: session (Welcome), manifest, tcp (answers on
      // :443; name/firmware from the cache), mdns (its advert), or unreachable.
      checked: p.checked ?? null,
      // The /ws session: live (and when the player was last heard from: every
      // session is heartbeat-checked), reconnecting, or none.
      session: hub.sessionState(p.id),
      ...(p.checked === "unreachable" ? { error: p.manifestError ?? "unreachable" } : {}),
      manifest: p.manifest ? "yes" : p.checked === "unreachable" ? "no" : (p.manifestError ?? "not read (not needed to connect)"),
      tls: tlsView(p.trust, !!p.target?.tls.pinSha256),
      ...(hub.toolchainNote(p.id) ? { compiler: hub.toolchainNote(p.id) } : {}),
    })),
    rooms: hub.config.groups,
    ...(all.length === 0
      ? {
          hint:
            "no players found. Discovery uses mDNS and a sweep of this machine's local /24 subnets, so a player on " +
            "another subnet (or behind a network that blocks mDNS) can't be seen: pass --host <ip> (CLI, " +
            "repeatable) or call add_player {host: <ip>}.",
        }
      : {}),
    ...(all.length > 1 && Object.keys(hub.config.groups).length === 0
      ? {
          hint:
            "several players and no rooms yet: tools target all of them by default. To treat them as rooms, ask the " +
            "user which is where (identify_player blinks one), then set_room and set_fixture_pose.",
        }
      : {}),
  };
}

/** How list_players describes a player's TLS trust (trust.ts). */
function tlsView(t: TrustVerdict | undefined, pinned: boolean): string {
  switch (t?.kind) {
    case "known":
      return "pinned";
    case "first-sight":
      return "pinned (first sight)";
    case "legacy-repin":
      return "pinned (re-pinned: was the shared legacy certificate)";
    case "operator":
      return "pinned (--pin)";
    case "changed":
      return "CHANGED: refused (factory reset? confirm with the user, then trust_player)";
    case "mismatch":
      return "MISMATCH: refused (TLS is being intercepted)";
    default:
      return pinned ? "pinned" : "not yet seen";
  }
}

function roomNames(hub: Hub): string[] {
  return ["all", ...Object.keys(hub.config.groups)];
}

async function roomView(hub: Hub, room: string): Promise<Record<string, unknown>> {
  const sel = room === "all" ? "all" : room;
  const r = await hub.each(sel, async (s, p) => ({ id: p.id, name: p.name, bundle: await s.mappingBundle().catch(() => null) }));
  const fixtures = r.filter((x) => x.ok).map((x) => ({ ...x.result!, ...(hub.pose(x.result!.id) ? { pose: hub.pose(x.result!.id)! } : {}) }));
  const view = summarizeRoom(room, placeFixtures(room, fixtures));
  const unreachable = r.filter((x) => !x.ok).map((x) => ({ ...x.player, error: x.error }));
  return { ...view, ...(unreachable.length ? { unreachable } : {}) };
}

function byPlayer(r: PlayerResult<unknown>[]): Record<string, unknown> {
  return {
    note: "several players: one entry per player (use splanc://player/<id>/... for one)",
    players: Object.fromEntries(r.map((x) => [`${x.player.name} (${x.player.id})`, x.ok ? x.result : { error: x.error }])),
  };
}

async function fixtureMap(s: DeviceSession) {
  const b = await s.mappingBundle();
  return {
    map_id: b.map?.mapId,
    frame: b.map?.frame,
    leds: (b.map?.leds ?? []).map((l) => ({ id: l.id, xyz: l.xyz, confidence: l.confidence })),
    unmapped: b.map?.unmapped ?? [],
  };
}

async function exportMap(s: DeviceSession, format: "csv" | "lxf", up: "y" | "z") {
  const b = await s.mappingBundle();
  if (!b.map || b.map.ledCount === 0) throw new ToolError("this player has no stored map (map it in the app first)");
  const dev = await s.device();
  const channels = (dev["channels"] as { ledCount: number }[]).map((c) => c.ledCount);
  const name = String(dev["name"] ?? "") || "fixture";
  const groups = b.groups && b.groups.groups.length ? { mapId: b.groups.mapId, groups: b.groups.groups } : null;
  const opts = { name, topology: b.topology ?? null, channels, up, groups };
  return {
    format,
    filename: exportFileName(name, format),
    leds: b.map.ledCount,
    content: format === "lxf" ? mapToLxf(b.map, opts) : mapToCsv(b.map, opts),
  };
}

async function previewOne(
  hub: Hub,
  id: string,
  source: string,
  times: number[],
  args: { uniforms?: Record<string, unknown> | undefined; include_colors?: boolean | undefined },
) {
  const [r] = await hub.each(id, async (s) => {
    const c = await s.compile(source);
    if (!c.ok) throw new ToolError(`the effect doesn't compile: ${JSON.stringify(c.diagnostics)}`);
    const bundle = await s.mappingBundle();
    const link = await s.groupModuleFor(c.fxb).catch(() => null);
    const frames = await preview({
      fxb: c.fxb,
      manifest: c.uniforms,
      bundle,
      times,
      ...(args.uniforms ? { uniforms: args.uniforms as never } : {}),
      ...(s.toolchain ? { toolchain: s.toolchain } : {}),
      ...(link ? { link: { fxm: link.fxm, groupsHash: link.groupsHash } } : {}),
    });
    return { frames, link };
  });
  if (!r!.ok) throw new ToolError(r!.error ?? "preview failed");
  const { frames, link } = r!.result!;
  const gw = link ? [...missingGroupWarnings([{ name: r!.player.name, missing: link.missing }]), ...link.notes] : [];
  return ok(
    {
      ...(gw.length ? { group_warnings: gw } : {}),
      leds: frames[0]?.colors.length ?? 0,
      frames: frames.map((f) => ({ ...frameStats(f.time, f.colors), ...(args.include_colors ? { colors: f.colors } : {}) })),
    },
    frames.map((f) => ({ type: "image" as const, data: f.png.toString("base64"), mimeType: "image/png" })),
  );
}

function frameStats(time: number, colors: [number, number, number][]) {
  const lit = colors.filter(([r, g, b]) => r + g + b > 24).length;
  const mean = [0, 1, 2].map((k) => Math.round(colors.reduce((s, c) => s + c[k]!, 0) / Math.max(1, colors.length)));
  return { time, lit_leds: lit, mean_rgb: mean };
}

/** Every selected fixture rendered in the room frame, one image per time. Each
 * fixture runs its own VM (its own firmware's), on its own map, at the same times. */
async function previewRoom(
  hub: Hub,
  sel: Selector,
  source: string,
  times: number[],
  uniforms: Record<string, unknown> | undefined,
) {
  const per = await hub.each(sel, async (s, p) => {
    const c = await s.compile(source);
    if (!c.ok) throw new ToolError(`the effect doesn't compile: ${JSON.stringify(c.diagnostics)}`);
    const bundle = await s.mappingBundle();
    const link = await s.groupModuleFor(c.fxb).catch(() => null);
    const frames = await preview({
      fxb: c.fxb,
      manifest: c.uniforms,
      bundle,
      times,
      ...(uniforms ? { uniforms: uniforms as never } : {}),
      ...(s.toolchain ? { toolchain: s.toolchain } : {}),
      ...(link ? { link: { fxm: link.fxm, groupsHash: link.groupsHash } } : {}),
    });
    return { id: p.id, name: p.name, bundle, frames, link };
  });
  const good = per.filter((x) => x.ok).map((x) => x.result!);
  const gw = [
    ...missingGroupWarnings(good.filter((g) => g.link).map((g) => ({ name: g.name, missing: g.link!.missing }))),
    ...new Set(good.flatMap((g) => g.link?.notes ?? [])),
  ];
  if (good.length === 0) throw new ToolError(per.map((x) => `${x.player.name}: ${x.error}`).join("; "));
  const room = typeof sel === "string" && sel !== "all" ? sel : (hub.roomOf(good[0]!.id) ?? "all");
  const placed = placeFixtures(
    room,
    good.map((g) => ({ id: g.id, name: g.name, bundle: g.bundle, ...(hub.pose(g.id) ? { pose: hub.pose(g.id)! } : {}) })),
  );
  const pos = new Float32Array(placed.flatMap((p) => p.points.flat()));
  const images: Content[] = [];
  const frames = times.map((t, i) => {
    const colors = good.flatMap((g) => g.frames[i]!.colors);
    images.push({ type: "image", data: renderPng(pos, colors, 640).toString("base64"), mimeType: "image/png" });
    return {
      ...frameStats(t, colors),
      per_fixture: Object.fromEntries(good.map((g) => [g.name, frameStats(t, g.frames[i]!.colors)])),
    };
  });
  return ok(
    {
      room: summarizeRoom(room, placed),
      ...(gw.length ? { group_warnings: gw } : {}),
      frames,
      ...(per.some((x) => !x.ok) ? { failed: per.filter((x) => !x.ok).map((x) => ({ ...x.player, error: x.error })) } : {}),
    },
    images,
  );
}

// -- crossfade -----------------------------------------------------------------------------

/** The top cost findings (what to change, cycles/LED saved) for a compiled
 * effect at a player's LED count — estimate_effect's `findings` and the
 * over-budget refusals. */
function costFindings(c: CompileOutcome, source: string, leds: number): string[] {
  const table = defaultCostTable();
  try {
    return findingsToLines(perfFindings(c.fxb, { table, source, warnings: c.warnings }), leds, table.cpuHz);
  } catch {
    return []; // an analysis bug must never break an estimate or a deploy
  }
}

function findingsText(fs: string[]): string {
  return fs.length ? `\nBiggest savings:\n${fs.map((f) => `- ${f}`).join("\n")}` : "";
}

/** The message types whose FX deck mesh_send's `deck` picks. */
const MESH_DECK_TYPES = new Set(["set_effect", "set_uniforms", "blend_keypoints"]);

/** mesh_send's `deck` on its message (A = 0, B = 1); refused on a message without a deck. */
export function withMeshDeck<T extends { type: string } & Record<string, unknown>>(msg: T, deck: "A" | "B" | undefined): T {
  if (deck === undefined) return msg;
  if (!MESH_DECK_TYPES.has(msg.type)) {
    throw new ToolError(`deck applies to ${[...MESH_DECK_TYPES].join(", ")}, not ${msg.type} (the crossfade is one per lamp)`);
  }
  return { ...msg, deck: deck === "B" ? 1 : 0 };
}

interface CrossfadeArgs {
  effect_id: string;
  source?: string | undefined;
  seconds?: number | undefined;
  curve?: Curve | undefined;
  color_mode?: "rgb" | "hsv" | undefined;
  ppa_blend?: boolean | undefined;
  uniforms?: Record<string, unknown> | undefined;
  force?: boolean | undefined;
  lead_ms?: number | undefined;
  players?: Selector;
}

/**
 * crossfade_to: (1) compile + estimate every target (when there is source) and
 * report the (uncalibrated, never-gating) estimate; (2) cue it on each
 * player's idle deck — loaded, running, not yet shown; (3) several players: one
 * shared effect clock (re-using the room epoch they already share, so the
 * outgoing effects don't jump in time); (4) every player's fade on ONE hub clock
 * (a common start a moment ahead, progress read off the wall clock), so a room
 * crossfades in lockstep.
 */
async function crossfadeTo(hub: Hub, a: CrossfadeArgs, mesh: BridgeMesh | null = null): Promise<unknown> {
  const sel = a.players;
  const seconds = a.seconds ?? 5;
  const source = a.source ?? knownSources.get(a.effect_id);
  if (a.source) knownSources.set(a.effect_id, a.source);
  // Several players: a mesh goes through one gateway (meshDeploy.ts); its members are
  // never opened and run their gateway's build.
  const all = await hub.select(sel);
  const meshes = all.length > 1 ? await groupByMesh(hub, mesh, all.map((p) => p.id)) : null;
  const groupOf = new Map((meshes?.groups ?? []).map((g) => [g.gateway.id, g]));
  const direct: Selector = meshes ? [...meshes.standalone, ...groupOf.keys()] : sel;
  let compiled: Map<string, CompileOutcome> | undefined;
  let estimates: Record<string, unknown> | undefined;
  let estimateNote: string | undefined;
  if (source !== undefined) {
    const builds = await hub.each(direct, async (s, p) => {
      if (!s.decksUsable()) {
        throw new ToolError(`the player's firmware (${s.fwVersion}) has no second FX deck: use deploy_effect`);
      }
      const c = await s.compile(source);
      if (!c.ok) {
        throw new ToolError(`the effect doesn't compile:\n${c.diagnostics.map((x) => `${x.line}:${x.col}: ${x.msg}`).join("\n")}`);
      }
      const leds = await s.ledCount();
      const est = estimateAcrossDevices(c.fxb, [
        { key: p.id, label: p.name, table: defaultCostTable(), ledCount: leds, calibrated: false },
      ]).devices[0]!;
      return { c, leds, est };
    });
    const failed = builds.filter((b) => !b.ok);
    if (failed.length) {
      const held: PlayerResult<unknown>[] = builds.map((b) =>
        b.ok ? { player: b.player, ok: true, result: "not crossfaded (another player failed)" } : b,
      );
      return shape(held, sel !== undefined);
    }
    estimates = Object.fromEntries(
      builds.map((b) => [
        b.player.name,
        {
          leds: b.result!.leds,
          estimate_ms: +b.result!.est.estimate.totalMs.toFixed(2),
          budget_used: Number.isFinite(b.result!.est.budget.fraction) ? +b.result!.est.budget.fraction.toFixed(2) : null,
        },
      ]),
    );
    const over = builds.filter((b) => !(b.result!.est.budget.fraction <= 1));
    // Uncalibrated: never gates (owner rule). An over-budget estimate becomes a note.
    if (over.length) {
      estimateNote =
        `The uncalibrated estimate suggests ${over.map((b) => b.player.name).join(", ")} may run over the frame ` +
        `budget; crossfaded anyway. Run measure_effect to see the real cost on the fixture.` +
        findingsText(costFindings(over[0]!.result!.c, source, over[0]!.result!.leds));
    }
    compiled = new Map(builds.map((b) => [b.player.id, b.result!.c]));
  }
  // 2. Cue everywhere: a mesh's idle deck through its gateway (deck B too).
  const cues = await hub.each(direct, async (s, p) => {
    const g = groupOf.get(p.id);
    progress(`${p.name}: cueing ${a.effect_id}${g ? ` on its mesh (${g.members.length} lamps)` : ""}…`);
    const u = a.uniforms as Record<string, UniformInput> | undefined;
    if (g) return s.meshCueCrossfade(a.effect_id, source, compiled?.get(p.id), g.targets, u, { reuseLoaded: a.source === undefined });
    return s.cueCrossfade(a.effect_id, source, compiled?.get(p.id), u, { reuseLoaded: a.source === undefined });
  });
  const cued = cues.filter((c) => c.ok);
  const okIds = cued.map((c) => c.player.id);
  // A gateway that took a new epoch: its members follow from the next time beacons.
  const meshEpochs = [...groupOf.keys()].filter((id) => okIds.includes(id)).map((id) => [id, hub.epochOf(id)] as const);
  // 3. One effect clock across the room.
  let time: Record<string, unknown> | undefined;
  if (okIds.length > 1) {
    progress(`aligning ${okIds.length} clocks…`);
    time = await hub.alignTime(okIds, hub.sharedEpoch(okIds) ?? performance.now());
    if (meshEpochs.some(([id, e]) => hub.epochOf(id) !== e)) await new Promise((r) => setTimeout(r, MESH_EPOCH_SETTLE_MS));
  }
  // 4. Fade together: on firmware with apply_at every step is scheduled on the shared
  // time base (the same mix on the same frame everywhere); else one hub clock.
  const sched = okIds.length ? await prepareSchedule(hub, okIds, a.lead_ms) : undefined;
  if (okIds.length && seconds > 0) progress(`crossfading ${okIds.length} player(s) over ${seconds} s…`);
  const t0 = performance.now() + (okIds.length > 1 ? 150 : 0);
  const cueOf = new Map(cued.map((c) => [c.player.id, c.result!]));
  const mode = a.color_mode === "hsv" ? 1 : a.color_mode === "rgb" ? 0 : undefined;
  const fades = okIds.length
    ? await hub.each(okIds, async (s, p) => {
        const cue = cueOf.get(p.id)!;
        const at = sched?.bySession.get(s);
        const g = groupOf.get(p.id);
        const fo = {
          curve: a.curve ?? "ease",
          t0,
          ...(at ? { at } : {}),
          from: cue.from,
          ...(mode !== undefined ? { mode } : {}),
          ...(a.ppa_blend ? { ppaBlend: true } : {}),
        };
        const f = g
          ? await s.meshFadeCrossfade(cue.to, cue.from === cue.to ? 0 : seconds, g.targets, { ...fo, glide: g.glide })
          : await s.fadeCrossfade(cue.to, cue.from === cue.to ? 0 : seconds, fo);
        return {
          effect_id: cue.incoming,
          deck: cue.to_deck === 1 ? "B" : "A",
          ...(cue.outgoing ? { previous: cue.outgoing, previous_deck: cue.from_deck === 1 ? "B" : "A" } : { previous: null }),
          uploaded: cue.uploaded,
          ...(cue.bytecode_bytes !== undefined ? { bytecode_bytes: cue.bytecode_bytes } : {}),
          crossfade: { from: f.from, to: f.to, seconds: cue.from === cue.to ? 0 : seconds, steps: f.steps, ...(f.glide ? { glide: true } : {}) },
          persists_reboot: cue.to_deck === 0,
          ...(cue.outgoing ? {} : { note: "nothing was running: the effect started at once on deck A" }),
          ...("members" in f ? { members: f.members } : {}),
        };
      })
    : [];
  const byId = new Map(fades.map((f) => [f.player.id, f]));
  const results: PlayerResult<unknown>[] = [];
  for (const c of cues) {
    const g = groupOf.get(c.player.id);
    const f = byId.get(c.player.id);
    if (!g) {
      results.push(c.ok ? (f ?? c) : c);
      continue;
    }
    // A mesh: the gateway's fade, each member's from the gateway's answers (the cue's
    // share or set_effect, then the fade's last step).
    const via = { via: g.gateway.name, mesh_id: g.meshId.toString(16) };
    for (const m of g.members) {
      const isGw = m.id === g.gateway.id;
      if (!c.ok || !f?.ok) {
        const why = !c.ok ? `the cue through ${g.gateway.name} failed: ${c.error}` : `the fade through ${g.gateway.name} failed: ${f?.error ?? "no answer"}`;
        results.push({ player: { id: m.id, name: m.name }, ok: false, error: why });
        continue;
      }
      const { members: last, ...fr } = f.result as Record<string, unknown> & { members?: MeshResultInfo };
      const cued = isGw ? "ok" : memberOutcome((c.result as { members?: MeshResultInfo }).members, m.node).outcome;
      const faded = isGw ? "ok" : memberOutcome(last, m.node).outcome;
      if ((cued === "ok" || cued === "late") && (faded === "ok" || faded === "late")) {
        results.push({ player: { id: m.id, name: m.name }, ok: true, result: { ...fr, ...via, ...(isGw ? { gateway: true } : {}) } });
      } else {
        results.push({
          player: { id: m.id, name: m.name },
          ok: false,
          ...(cued === "missing" || faded === "missing" ? { missed: true as const } : {}),
          error: `through ${g.gateway.name}: the cue ${cued === "ok" ? "reached it" : `got "${cued}"`}, the fade's last step got "${faded}"`,
        });
      }
    }
  }
  const out = shape(results, sel !== undefined) as Record<string, unknown>;
  const extra = {
    rollback: "rollback_effect fades back to the previous effect (still loaded on the other deck)",
    ...(fades.some((f) => f.ok && (f.result as { persists_reboot: boolean }).persists_reboot === false)
      ? { persistence: "the new effect is on deck B, which is runtime-only: a reboot resumes deck A's effect" }
      : {}),
  };
  const sch = sched ? scheduleReport(sched.plan) : {};
  const note = estimateNote ? { estimate_note: estimateNote } : {};
  return sel === undefined && results.length === 1
    ? { ...out, ...extra, ...sch, ...note }
    : { ...out, ...(estimates ? { estimates } : {}), ...(time ? { time_base: time } : {}), ...extra, ...sch, ...note };
}

// -- rollback through mesh gateways (D-686) -------------------------------------------------

/**
 * rollback_effect. One player, or none of them meshed: each restores its own previous
 * effect (DeviceSession.rollback), as before. Several, some in a mesh: a mesh goes through
 * its gateway, the members never opened (meshDeploy.ts), the same way deploy_effect went:
 * every gateway gets the previous effect ready on its members (still on the other deck
 * after a crossfade; else shared again, held for the switch), then all of them switch (or
 * fade) back at ONE instant on the shared time base, a re-shared effect with its last
 * values riding the switch (D-687). The standalone lamps restore theirs as before.
 */
async function rollbackEffect(
  hub: Hub,
  sel: Selector,
  seconds: number,
  mesh: BridgeMesh | null,
  fan: <T>(sel: Selector, fn: (s: DeviceSession) => Promise<T>) => Promise<unknown>,
): Promise<unknown> {
  const all = await hub.select(sel);
  const meshes = all.length > 1 ? await groupByMesh(hub, mesh, all.map((p) => p.id)) : null;
  if (!meshes || meshes.groups.length === 0) return fan(sel, (s) => s.rollback(seconds));
  const groupOf = new Map(meshes.groups.map((g) => [g.gateway.id, g]));
  const standalone = meshes.standalone.length ? await hub.each(meshes.standalone, (s) => s.rollback(seconds)) : [];
  // 1. Ready on every member.
  const cues = await hub.each([...groupOf.keys()], (s, p) => {
    progress(`${p.name}: getting the previous effect ready on its mesh…`);
    return s.meshRollbackCue(groupOf.get(p.id)!.targets);
  });
  const ready = cues.filter((c) => c.ok);
  // 2. One instant for every mesh: the switch reaches the members through the gateway.
  const valueMsgs = Math.max(0, ...ready.map((c) => (c.result!.kind === "share" && groupOf.get(c.player.id)!.valuesFor ? c.result!.cue.incoming.uniforms.length : 0)));
  const lead = MESH_DEPLOY_LEAD_MS + (valueMsgs ? Math.ceil(valueMsgs / 8) * MESH_VALUES_LEAD_MS : 0);
  const sched = ready.length ? await prepareSchedule(hub, ready.map((c) => c.player.id), lead) : undefined;
  const cueOf = new Map(ready.map((c) => [c.player.id, c.result!]));
  // 3. Switch (or fade) back together.
  const starts = ready.length
    ? await hub.each(
        ready.map((c) => c.player.id),
        (s, p) => {
          const g = groupOf.get(p.id)!;
          return s.meshRollbackStart(cueOf.get(p.id)! as MeshRollback, g.targets, sched?.bySession.get(s), { seconds, glide: g.glide, valuesFor: g.valuesFor });
        },
        { deadlineMs: CONTROL_DEADLINE_MS + lead + seconds * 1000 + 6000 },
      )
    : [];
  const startOf = new Map(starts.map((x) => [x.player.id, x]));
  const results: PlayerResult<unknown>[] = [...standalone];
  for (const c of cues) {
    const g = groupOf.get(c.player.id)!;
    const via = { via: g.gateway.name, mesh_id: g.meshId.toString(16) };
    const st = startOf.get(c.player.id);
    for (const m of g.members) {
      const isGw = m.id === g.gateway.id;
      if (!c.ok || !st?.ok) {
        const why = !c.ok ? `the previous effect couldn't be readied through ${g.gateway.name}: ${c.error}` : `the switch back through ${g.gateway.name} failed: ${st?.error ?? "no answer"}`;
        results.push({ player: { id: m.id, name: m.name }, ok: false, error: why });
        continue;
      }
      const { members, ...r } = st.result!;
      const o = isGw ? { outcome: "ok" as const } : memberOutcome(members, m.node);
      results.push(
        o.outcome === "ok" || o.outcome === "late"
          ? { player: { id: m.id, name: m.name }, ok: true, result: { ...r, ...via, ...(isGw ? { gateway: true } : {}), ...(o.outcome === "late" ? { late: true } : {}) } }
          : {
              player: { id: m.id, name: m.name },
              ok: false,
              ...(o.outcome === "missing" ? { missed: true as const } : {}),
              error: `no confirmation from it through ${g.gateway.name} (${o.outcome}${o.code ? ` 0x${o.code.toString(16)}` : ""})`,
            },
      );
    }
  }
  const out = shape(results, true) as Record<string, unknown>;
  return {
    ...out,
    ...(sched?.time ? { time_base: sched.time } : {}),
    ...(meshes.notes.length ? { note: meshes.notes.join("; ") } : {}),
  };
}

// -- deploy in step (D-650) -----------------------------------------------------------------

/** Whether an effect's output is a function of time, uniforms and the LED alone (no
 * `state`, no buffers): a copy started later shows exactly the same frame. Unknown (a
 * compiler without a symbol table) counts as stateful. */
function stateless(c: CompileOutcome): boolean {
  return c.symbols !== undefined && !c.symbols.some((x) => x.kind === "state" || x.kind === "buffer");
}

interface InStepUpload {
  cue?: DeployCue;
  /** Deployed (and started) on arrival instead, and why. */
  now?: { result: Record<string, unknown>; why: string };
}

interface MeshUpload {
  cue?: MeshDeployCue;
  /** Shared and started on the mesh's own frame instead (the M6 share), and why. */
  now?: { result: MeshResultInfo; why: string };
  /** The gateway is alone in its session: deployed as a standalone lamp. */
  alone?: { cue: DeployCue; why: string };
}

/** How far ahead a start that includes a mesh goes, at least (ms): the switch reaches the
 * members through the gateway (one admin unicast per member, ACKed), and an older gateway's
 * deck switch is two relayed messages, the second after the first is acknowledged. */
export const MESH_DEPLOY_LEAD_MS = 600;
/** How long members get to follow a gateway's new time base (the show epoch rides in the
 * time beacons, every 0.5 s; mesh.md §6.3). */
export const MESH_EPOCH_SETTLE_MS = 1500;
/** How long after a deploy's start instant its move to deck A begins (ms): a few frames,
 * so the scheduled start has applied everywhere first. */
export const SETTLE_AFTER_MS = 100;
/** What each relayed set_uniforms of a mesh switch's start values adds to its lead (ms):
 * one relayed control's round trip, with margin. */
export const MESH_VALUES_LEAD_MS = 300;

/** How many relayed set_uniforms a mesh cue's start values take. */
function meshValueMessages(c: MeshDeployCue): number {
  return meshUniformMessages(startValuesOf(c), 0, { effectId: c.effectId, applyAtMs: 0xffff_ffff }).length;
}

/** A cue's start values as the gateway sends them (its defaults). */
function startValuesOf(c: MeshDeployCue): UniformValueFlat[] {
  return c.incoming.uniforms.map((u) => ({ slot: u.slot, value: u.default }));
}

/**
 * deploy_effect on several players (D-650): every player starts the new effect on the
 * same frame, instead of each one as its upload lands.
 *
 * 1. Load it everywhere without showing it: on each player's idle FX deck (cueDeploy),
 *    while the running effect keeps playing. A player that fails here is reported; the
 *    others go on. A player that can't hold it ready (firmware without two decks; an
 *    effect that streams textures, which deck B can't take; no room next to the running
 *    effect) gets a plain deploy that starts on arrival, and says why.
 *    A player with "fx_hold" (D-680) holds it for deck A instead, and the start loads it
 *    there on that frame: JIT, persisted, state starting at the switch on every player.
 * 2. One start instant on the shared time base, ahead by what the slowest player's
 *    measured round trip needs (deployLeadMs). The players share one room epoch first
 *    (re-using the one they have, so nothing running jumps in time, as crossfade_to).
 * 3. Start: each player switches to the deck on that frame (apply_at). One that can't
 *    take a scheduled change (firmware without "apply_at", or no shared time base) is
 *    sent its switch from the hub's clock, timed to land at the instant (within about
 *    its one-way latency), and says so.
 * 4. An effect that started on deck B is also put on deck A (settleOnDeckA), the deck
 *    a reboot resumes and the JIT compiles. One with no state moves there, invisibly,
 *    as both decks show the same frame; one with state keeps showing on deck B (moving
 *    it would restart its state: a visible jump), and the result says so.
 */
async function deployInStep(
  hub: Hub,
  effect_id: string,
  source: string,
  compiled: Map<string, CompileOutcome>,
  sel: Selector,
  meshes: MeshPlan | null = null,
): Promise<{ out: Record<string, unknown>; extra: Record<string, unknown> }> {
  const direct: Selector = meshes ? meshes.standalone : sel;
  const groupOf = new Map((meshes?.groups ?? []).map((g) => [g.gateway.id, g]));
  // 1. Load everywhere, showing nothing new yet: each standalone lamp directly, each mesh
  // through its gateway (one share per mesh).
  const directIds = meshes ? meshes.standalone : (await hub.select(sel)).map((p) => p.id);
  const ups = directIds.length
    ? await hub.each(direct, async (s, p): Promise<InStepUpload> => {
        const c = compiled.get(p.id)!;
        const t0 = performance.now();
        progress(`${p.name}: uploading ${effect_id}…`);
        let why: string | undefined;
        if (!s.decksUsable()) why = `its firmware (${s.fwVersion}) has no second FX deck to hold the effect ready on`;
        else if (c.textures.length > 0) why = "the effect streams textures, which only deck A takes, so it loads there at once";
        else {
          try {
            const cue = await s.cueDeploy(effect_id, source, c);
            progress(`${p.name}: ${effect_id} ready (${Math.round(performance.now() - t0)} ms)`);
            return { cue };
          } catch (e) {
            if (!(e instanceof DeckRoomError)) throw e;
            why = "the effect doesn't fit next to the running one (the two FX decks share one buffer arena)";
          }
        }
        const result = await s.deployEffect(effect_id, source, true, c);
        progress(`${p.name}: deployed ${effect_id} on arrival (${Math.round(performance.now() - t0)} ms)`);
        return { now: { result, why } };
      })
    : [];
  const meshUps = groupOf.size
    ? await hub.each([...groupOf.keys()], async (s, p): Promise<MeshUpload> => {
        const g = groupOf.get(p.id)!;
        const c = compiled.get(p.id)!;
        const t0 = performance.now();
        progress(`${p.name}: sharing ${effect_id} with its mesh (${g.members.length} lamps)…`);
        let why: string | undefined;
        if (!s.decksUsable()) why = `the gateway's firmware (${s.fwVersion}) has no second FX deck to hold the effect ready on`;
        else if (c.textures.length > 0) why = "the effect streams textures, which a mesh share doesn't carry";
        else {
          try {
            const cue = await s.meshCueDeploy(effect_id, source, c, g.targets);
            progress(`${p.name}: ${effect_id} ${cue.kind === "held" ? "held" : "ready"} on its mesh (${Math.round(performance.now() - t0)} ms)`);
            return { cue };
          } catch (e) {
            // Alone in its session (every other member off): it is a standalone lamp now.
            if (e instanceof MeshSendRefused && MESH_DIRECT_FALLBACK.has(e.reason)) {
              const cue = await s.cueDeploy(effect_id, source, c);
              return { alone: { cue, why: `the mesh gateway refused (${e.reason}): its members are not reachable through it now` } };
            }
            if (!(e instanceof DeckRoomError)) throw e;
            why = "the effect doesn't fit next to the running one (the two FX decks share one buffer arena)";
          }
        }
        // As a standalone lamp's plain deploy: the mesh's own share, which switches every
        // member together on a frame of the mesh's choosing, as soon as they hold it.
        const r = await s.meshShare(effect_id, c.fxb, { deck: 0, activate: true, ...g.targets });
        progress(`${p.name}: ${effect_id} shared and started on its mesh (${Math.round(performance.now() - t0)} ms)`);
        return { now: { result: r, why } };
      })
    : [];
  const cueOf = new Map<string, DeployCue>();
  for (const u of ups) if (u.ok && u.result!.cue) cueOf.set(u.player.id, u.result!.cue);
  for (const u of meshUps) if (u.ok && u.result!.alone) cueOf.set(u.player.id, u.result!.alone.cue);
  const meshCueOf = new Map<string, MeshDeployCue>();
  for (const u of meshUps) if (u.ok && u.result!.cue) meshCueOf.set(u.player.id, u.result!.cue);
  const ids = [...cueOf.keys(), ...meshCueOf.keys()];

  // 2. One shared time base (every lamp that has the effect, so they run it in phase; a
  // mesh through its gateway, whose time base the mesh's show clock follows), then one
  // start instant far enough ahead for the slowest. The room epoch they already share is
  // re-used, so nothing that is running jumps in time.
  let time: Record<string, unknown> | undefined;
  const loaded = [...ups.filter((u) => u.ok).map((u) => u.player.id), ...meshUps.filter((u) => u.ok).map((u) => u.player.id)];
  const epochs = loaded.map((id) => hub.epochOf(id));
  const meshEpochsBefore = [...meshCueOf.keys()].map((id) => hub.epochOf(id));
  let meshEpochNote: string | undefined;
  if (loaded.length > 1 && (epochs.some((e) => e === undefined) || new Set(epochs).size > 1)) {
    progress(`aligning ${loaded.length} clocks…`);
    time = await hub.alignTime(loaded, hub.sharedEpoch(loaded) ?? performance.now(), { deadlineMs: SCHEDULE_OPEN_MS });
    // A gateway that took a new epoch starts a new show-clock generation; its members
    // learn it from the next time beacons (every 0.5 s). Give them that before the instant.
    if ([...meshCueOf.keys()].some((id, i) => hub.epochOf(id) !== meshEpochsBefore[i])) {
      progress("letting the meshes' members take the new time base…");
      await new Promise((r) => setTimeout(r, MESH_EPOCH_SETTLE_MS));
      meshEpochNote = `the meshes took the room's time base first (${MESH_EPOCH_SETTLE_MS} ms for their members to follow)`;
    }
  }
  const rtts = [...cueOf.values()].map((c) => c.rttMs).concat([...meshCueOf.values()].map((c) => c.rttMs));
  // A held mesh cue's start values go (relayed, scheduled) before its switch: each takes a
  // mesh round trip of the lead.
  const valueMsgs = Math.max(0, ...[...meshCueOf.entries()].map(([id, c]) => (c.kind === "held" && groupOf.get(id)!.valuesFor ? meshValueMessages(c) : 0)));
  const lead = Math.max(deployLeadMs(rtts), meshCueOf.size ? MESH_DEPLOY_LEAD_MS + valueMsgs * MESH_VALUES_LEAD_MS : 0);
  const sched = ids.length ? await prepareSchedule(hub, ids, lead) : undefined;
  const firstAt = sched ? [...sched.plan.scheduled.values()][0] : undefined;
  const startAt = firstAt?.atHubMs ?? performance.now() + lead;
  if (ids.length) progress(`starting ${effect_id} on ${ids.length} player(s) and mesh(es) together…`);

  // 3. Start: on the shared frame, or timed from the hub; a mesh through its gateway.
  const starts = cueOf.size
    ? await hub.each(
        [...cueOf.keys()],
        async (s, p) => {
          const cue = cueOf.get(p.id)!;
          const at = sched?.bySession.get(s);
          if (!at) {
            // Its switch is the crossfade cut, the last of its one or two requests (a held
            // load's is its set_effect, the first).
            const sendAt = startAt - (cue.parked && !cue.held ? 1.5 : 0.5) * cue.rttMs;
            const wait = sendAt - performance.now();
            if (wait > 0) await new Promise((r) => setTimeout(r, wait));
          }
          const r = await s.startDeploy(cue, at);
          // The answer is back: the request reached the player about half a round trip ago.
          const arrived = performance.now() - cue.rttMs / 2;
          return { ...r, late_ms: r.scheduled && arrived > startAt ? Math.round(arrived - startAt) : 0 };
        },
        { deadlineMs: CONTROL_DEADLINE_MS + lead },
      )
    : [];
  const meshStarts = meshCueOf.size
    ? await hub.each(
        [...meshCueOf.keys()],
        async (s, p) => {
          // Its start values (D-687): what the gateway starts with too, on the switch's frame.
          const c = meshCueOf.get(p.id)!;
          return s.meshStartDeploy(c, sched?.bySession.get(s), { values: s.cueValues(c), valuesFor: groupOf.get(p.id)!.valuesFor });
        },
        { deadlineMs: CONTROL_DEADLINE_MS + lead + 3000 },
      )
    : [];
  const startOf = new Map(starts.map((x) => [x.player.id, x]));
  const meshStartOf = new Map(meshStarts.map((x) => [x.player.id, x]));

  // 4. Started on deck B: a copy on deck A, so a reboot brings it back; a stateless one
  // moves there (invisibly). A held mesh cue landed on deck A already. Only once the
  // instant has passed: a player acknowledges its scheduled start on arrival, and the move
  // (a cut on arrival) must not land before it, nor deck B be cleared under it.
  const settleIds = starts.filter((x) => x.ok && x.result!.deck === "B").map((x) => x.player.id);
  const anySettle = settleIds.length > 0 || meshStarts.some((x) => x.ok && x.result!.deck === "B");
  const untilPast = startAt + SETTLE_AFTER_MS - performance.now();
  if (anySettle && untilPast > 0) await new Promise((r) => setTimeout(r, untilPast));
  const settled = settleIds.length
    ? await hub.each(settleIds, (s, p) => s.settleOnDeckA(effect_id, stateless(compiled.get(p.id)!)), {
        deadlineMs: CONTROL_DEADLINE_MS,
      })
    : [];
  const meshSettleIds = meshStarts.filter((x) => x.ok && x.result!.deck === "B").map((x) => x.player.id);
  const meshSettled = meshSettleIds.length
    ? await hub.each(meshSettleIds, (s, p) => s.meshSettleOnDeckA(meshCueOf.get(p.id)!, stateless(compiled.get(p.id)!)), {
        deadlineMs: CONTROL_DEADLINE_MS + 6000,
      })
    : [];
  const settleOf = new Map([...settled, ...meshSettled].map((x) => [x.player.id, x]));

  const names = {
    scheduled: [] as string[],
    hubTimed: [] as string[],
    onArrival: [] as string[],
    late: [] as string[],
    meshTimed: [] as string[],
  };
  const base = (r: { bytecodeBytes: number; uniformNames: string[] }) => ({
    effect_id,
    bytecode_bytes: r.bytecodeBytes,
    uniforms: r.uniformNames,
  });
  /** The deck note of a lamp that started on deck B (stateful, or not moved). */
  const deckNotes = (id: string, onB: boolean, sl: PlayerResult<unknown> | undefined): { deck: "A" | "B"; persists: boolean; note?: string } => {
    const moved = onB && sl?.ok === true && stateless(compiled.get(id)!);
    const copied = onB && sl?.ok === true;
    const deck = onB && !moved ? "B" : "A";
    const notes: string[] = [];
    if (deck === "B") {
      notes.push(
        stateless(compiled.get(id)!)
          ? `it runs on FX deck B: it couldn't move to deck A (${sl?.error ?? "no answer"})`
          : "it runs on FX deck B: it keeps state (or buffers), and moving it to deck A would restart that state, " +
              "a visible jump",
      );
      notes.push("deck B runs without the JIT");
      notes.push(
        copied
          ? "a copy on deck A is what a reboot brings back (uniform changes made from now on are not kept over a reboot)"
          : "a reboot brings back the previous effect (deck A couldn't take a copy)",
      );
    }
    return { deck, persists: !onB || copied, ...(notes.length ? { note: `${notes.join("; ")}. The next deploy goes to deck A.` } : {}) };
  };
  const results: PlayerResult<unknown>[] = ups.map((u) => {
    if (!u.ok) return u;
    if (u.result!.now) {
      names.onArrival.push(u.player.name);
      return {
        player: u.player,
        ok: true,
        result: { ...u.result!.now.result, deck: "A", started: "on arrival", persists_reboot: true, note: `started on arrival: ${u.result!.now.why}` },
      };
    }
    const cue = u.result!.cue!;
    const st = startOf.get(u.player.id);
    if (!st || !st.ok) {
      return {
        player: u.player,
        ok: false,
        ...(st?.missed ? { missed: true as const } : {}),
        error:
          `${effect_id} was uploaded (waiting on deck ${cue.deck === 1 ? "B" : "A"}) but didn't start: ` +
          `${st?.error ?? "no answer"}. The effect that was running keeps playing; deploy again to retry.`,
      };
    }
    const started = st.result!.scheduled ? "scheduled" : "hub-timed";
    (started === "scheduled" ? names.scheduled : names.hubTimed).push(u.player.name);
    if (st.result!.late_ms > 0) names.late.push(`${u.player.name} (~${st.result!.late_ms} ms)`);
    const d = deckNotes(u.player.id, st.result!.deck === "B", settleOf.get(u.player.id));
    return {
      player: u.player,
      ok: true,
      result: {
        ...base(cue),
        deck: d.deck,
        started,
        // Held for deck A and loaded there at the start (firmware "fx_hold"): no deck-B run.
        ...(cue.held ? { loaded: "at the start" } : {}),
        persists_reboot: d.persists,
        ...(d.note ? { note: d.note } : {}),
      },
    };
  });

  // A mesh: the gateway's own outcome, and each member's from the gateway's answers.
  const meshReport: Record<string, unknown>[] = [];
  for (const u of meshUps) {
    const g = groupOf.get(u.player.id)!;
    const via = { via: g.gateway.name, mesh_id: g.meshId.toString(16) };
    if (!u.ok) {
      for (const m of g.members) results.push({ player: { id: m.id, name: m.name }, ok: false, error: `${effect_id} didn't reach the mesh through ${g.gateway.name}: ${u.error}` });
      meshReport.push({ gateway: g.gateway.name, ...via, lamps: g.members.length, path: "failed" });
      continue;
    }
    if (u.result!.alone) {
      // The gateway goes the standalone way (started below with the others); its members
      // weren't reachable through it.
      const st = startOf.get(u.player.id);
      const cue = u.result!.alone.cue;
      if (st?.ok) (st.result!.scheduled ? names.scheduled : names.hubTimed).push(u.player.name);
      const d = st?.ok ? deckNotes(u.player.id, st.result!.deck === "B", settleOf.get(u.player.id)) : undefined;
      results.push(
        st?.ok
          ? { player: u.player, ok: true, result: { ...base(cue), deck: d!.deck, started: st.result!.scheduled ? "scheduled" : "hub-timed", persists_reboot: d!.persists, ...(d!.note ? { note: d!.note } : {}) } }
          : { player: u.player, ok: false, error: `${effect_id} was uploaded but didn't start: ${st?.error ?? "no answer"}` },
      );
      for (const m of g.members.slice(1)) results.push({ player: { id: m.id, name: m.name }, ok: false, error: `not started: ${u.result!.alone.why}` });
      meshReport.push({ gateway: g.gateway.name, ...via, lamps: g.members.length, path: "gateway alone", note: u.result!.alone.why });
      continue;
    }
    if (u.result!.now) {
      names.meshTimed.push(...g.members.map((m) => m.name));
      const r = u.result!.now.result;
      for (const m of g.members) {
        const o = m.id === g.gateway.id ? { outcome: "ok" as const } : memberOutcome(r, m.node);
        results.push(
          o.outcome === "ok" || o.outcome === "late"
            ? { player: { id: m.id, name: m.name }, ok: true, result: { effect_id, deck: "A", started: "mesh-timed", ...via, persists_reboot: true, note: `started with its mesh on the mesh's own frame: ${u.result!.now.why}` } }
            : { player: { id: m.id, name: m.name }, ok: false, ...(o.outcome === "missing" ? { missed: true as const } : {}), error: `no confirmation from it through ${g.gateway.name} (${o.outcome}${o.code ? ` 0x${o.code.toString(16)}` : ""})` },
        );
      }
      meshReport.push({ gateway: g.gateway.name, ...via, lamps: g.members.length, path: "mesh share (on the mesh's own frame)", note: u.result!.now.why });
      continue;
    }
    const cue = u.result!.cue!;
    const st = meshStartOf.get(u.player.id);
    if (!st || !st.ok) {
      for (const m of g.members) {
        results.push({
          player: { id: m.id, name: m.name },
          ok: false,
          ...(st?.missed ? { missed: true as const } : {}),
          error:
            `${effect_id} was loaded through ${g.gateway.name} (${cue.kind === "held" ? "held for the switch" : `waiting on deck ${cue.deck === 1 ? "B" : "A"}`}) ` +
            `but the switch failed: ${st?.error ?? "no answer"}. The effect that was running keeps playing; deploy again to retry.`,
        });
      }
      meshReport.push({ gateway: g.gateway.name, ...via, lamps: g.members.length, path: cue.kind === "held" ? "cue" : "idle deck", switched: false });
      continue;
    }
    const scheduled = st.result!.scheduled;
    const d = deckNotes(u.player.id, st.result!.deck === "B", settleOf.get(u.player.id));
    const late: string[] = [];
    for (const m of g.members) {
      const isGw = m.id === g.gateway.id;
      const o = isGw ? { outcome: "ok" as const } : memberOutcome(st.result!.switched, m.node);
      const had = isGw ? "ok" : memberOutcome(cue.cued, m.node).outcome;
      if (o.outcome === "ok" || o.outcome === "late") {
        if (o.outcome === "late") late.push(m.name);
        (scheduled ? names.scheduled : names.meshTimed).push(m.name);
        const notes = [
          ...(o.outcome === "late" ? [`it loaded the effect after the instant (it ${had === "ok" ? "had" : "hadn't"} fetched it in time) and started late`] : []),
          ...(d.note ? [d.note] : []),
        ];
        results.push({
          player: { id: m.id, name: m.name },
          ok: true,
          result: {
            ...base(cue),
            deck: d.deck,
            started: scheduled ? "scheduled" : "mesh-timed",
            ...(isGw ? { gateway: true } : {}),
            ...via,
            ...(o.outcome === "late" ? { late: true } : {}),
            persists_reboot: d.persists,
            ...(notes.length ? { note: notes.join("; ") } : {}),
          },
        });
      } else {
        results.push({
          player: { id: m.id, name: m.name },
          ok: false,
          ...(o.outcome === "missing" ? { missed: true as const } : {}),
          error:
            o.outcome === "missing"
              ? `no answer from it through ${g.gateway.name}: it may have switched, or missed the switch (it catches up when it rejoins the gateway's session)`
              : `it ${o.outcome === "refused" ? "refused" : "failed"} the switch through ${g.gateway.name}${o.code ? ` (code 0x${o.code.toString(16)})` : ""}; the gateway sends it a catch-up`,
        });
      }
    }
    if (late.length) names.late.push(...late.map((n) => `${n} (mesh member: loaded after the instant)`));
    meshReport.push({
      gateway: g.gateway.name,
      ...via,
      lamps: g.members.length,
      path: cue.kind === "held" ? "cue held on every member, loaded on deck A at the instant" : `idle deck ${cue.deck === 1 ? "B" : "A"}, relayed switch at the instant`,
      ...(st.result!.values ? { start_values: st.result!.values } : {}),
      ...(cue.kind === "deck" && !g.cue ? { note: `the gateway's firmware (${g.gateway.session.fwVersion}) predates "mesh_cue": the effect went by deck ${cue.deck === 1 ? "B" : "A"}` } : {}),
    });
  }

  const failed = results.filter((r) => !r.ok).map((r) => r.player.name);
  const start: Record<string, unknown> = {
    lead_ms: lead,
    together: names.scheduled.length + names.hubTimed.length,
    ...(names.scheduled.length ? { scheduled: names.scheduled } : {}),
    ...(names.hubTimed.length ? { hub_timed: names.hubTimed } : {}),
    ...(names.meshTimed.length ? { mesh_timed: names.meshTimed } : {}),
    ...(names.onArrival.length ? { on_arrival: names.onArrival } : {}),
    ...(failed.length ? { not_started: failed } : {}),
    ...(meshReport.length ? { meshes: meshReport } : {}),
  };
  const notes: string[] = [];
  if (names.hubTimed.length) {
    notes.push(
      `${names.hubTimed.join(", ")} can't take a scheduled start (firmware without "apply_at", or no shared time ` +
        "base): the hub sent their switch timed to land at the same instant, so they may be a few tens of ms off",
    );
  }
  if (names.meshTimed.length) notes.push(`${names.meshTimed.join(", ")} switched together with their mesh, on a frame the mesh picked (not the others' instant)`);
  if (names.onArrival.length) notes.push(`${names.onArrival.join(", ")} started on arrival, before the others (see each one's note)`);
  if (names.late.length) notes.push(`the start reached ${names.late.join(", ")} after the instant: they started that much late`);
  if (failed.length) notes.push(`${failed.join(", ")} didn't start (see each one's error); the others started together`);
  if (meshEpochNote) notes.push(meshEpochNote);
  if (meshes?.notes.length) notes.push(...meshes.notes);
  if (notes.length) start["note"] = notes.join("; ");
  return {
    out: shape(results, true) as Record<string, unknown>,
    extra: {
      start,
      ...(time ? { time_base: time } : sched?.time ? { time_base: sched.time } : {}),
      rollback: "rollback_effect restores the previous effect on every player",
    },
  };
}

// -- scheduled changes (schedule.ts; docs/design/synced-show.md) ---------------------------

interface PreparedSchedule {
  plan: SchedulePlan;
  bySession: Map<DeviceSession, Scheduled>;
  time?: Record<string, unknown>;
}

/**
 * Plan a change on several players for one instant on the shared time base: who
 * supports apply_at, aligning the time base first when a target that could take it
 * has none (re-using the room epoch the others already share, so their effects
 * don't jump), then one apply instant `lead` ahead.
 */
async function prepareSchedule(hub: Hub, sel: Selector, lead: number | undefined): Promise<PreparedSchedule> {
  const empty: PreparedSchedule = { plan: planSchedule([], 0, 0), bySession: new Map() };
  if (lead === 0) return empty;
  const targets = await hub.select(sel);
  if (lead === undefined && targets.length < 2) return empty;
  const sessions = new Map<string, DeviceSession>();
  // Each player's session gets its own deadline: one that is slow to open (busy, or being
  // looked for) is planned without apply_at (it applies on arrival, and its own call
  // reports it) instead of delaying everyone's schedule (Dec 5 show postmortem, fix 4).
  const candidates = () =>
    Promise.all(
      targets.map(async (p): Promise<ScheduleCandidate> => {
        const s = await withDeadline(hub.session(p), SCHEDULE_OPEN_MS);
        if (s) sessions.set(p.id, s);
        return { id: p.id, name: p.name, applyAt: s?.canApplyAt() ?? false, epochHubMs: hub.epochOf(p.id) };
      }),
    );
  let c = await candidates();
  let time: Record<string, unknown> | undefined;
  if (needsAlign(c, lead)) {
    const ids = targets.map((p) => p.id);
    progress(`aligning ${ids.length} clocks…`);
    time = await hub.alignTime(ids, hub.sharedEpoch(ids) ?? performance.now(), { deadlineMs: SCHEDULE_OPEN_MS });
    c = await candidates();
  }
  const plan = planSchedule(c, lead, performance.now());
  const bySession = new Map<DeviceSession, Scheduled>();
  for (const [id, at] of plan.scheduled) {
    const s = sessions.get(id);
    if (s) bySession.set(s, at);
  }
  return { plan, bySession, ...(time ? { time } : {}) };
}

/** `p`'s value, or undefined if it fails or takes longer than `ms` (it keeps running). */
async function withDeadline<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p.catch(() => undefined), new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** Run a fan-out with each player's scheduled instant (undefined: on arrival), and
 * report the schedule (and any time-base alignment) beside its result. */
async function scheduled<R>(
  hub: Hub,
  sel: Selector,
  lead: number | undefined,
  run: (at: (s: DeviceSession) => Scheduled | undefined) => Promise<R>,
): Promise<unknown> {
  const p = await prepareSchedule(hub, sel, lead);
  const r = await run((s) => p.bySession.get(s));
  return withSchedule(r, p);
}

function withSchedule(r: unknown, p: PreparedSchedule): unknown {
  const extra = { ...scheduleReport(p.plan), ...(p.time ? { time_base: p.time } : {}) };
  if (Object.keys(extra).length === 0) return r;
  return r && typeof r === "object" && !Array.isArray(r) ? { ...r, ...extra } : { result: r, ...extra };
}

// -- fixture plot ---------------------------------------------------------------------------

interface PlotArgs {
  color_by?: ColorBy | undefined;
  group?: string | undefined;
  source?: string | undefined;
  effect_id?: string | undefined;
  time?: number | undefined;
  uniforms?: Record<string, unknown> | undefined;
  size?: number | undefined;
  labels?: boolean | undefined;
  players?: Selector;
}

async function plotFixture(hub: Hub, a: PlotArgs) {
  const source = a.source ?? (a.effect_id ? knownSources.get(a.effect_id) : undefined);
  const targets = await hub.select(a.players);
  const room = targets.length > 1;
  const colorBy: ColorBy = a.color_by ?? (source ? "effect" : room ? "fixture" : "index");
  if (colorBy === "effect" && !source) {
    throw new ToolError("color_by effect needs `source`, or the `effect_id` of an effect compiled/deployed this session");
  }
  const time = a.time ?? 0;
  const per = await hub.each(a.players, async (s, p) => {
    const bundle = await s.mappingBundle();
    if (!bundle.map || (bundle.map.ledCount ?? 0) === 0) throw new ToolError("this player has no stored map (map it in the app first)");
    let channels: number[] | undefined;
    if (colorBy === "channel") {
      const dev = await s.device().catch(() => null);
      channels = ((dev?.["channels"] as { ledCount: number }[] | undefined) ?? []).map((c) => c.ledCount);
    }
    let groups: LedGroupsDoc | null = null;
    if (colorBy === "group") groups = (await s.groupsInfo()).groups;
    let effect: Map<number, RGB> | undefined;
    if (colorBy === "effect") {
      const c = await s.compile(source!);
      if (!c.ok) throw new ToolError(`the effect doesn't compile: ${JSON.stringify(c.diagnostics)}`);
      const [f] = await preview({
        fxb: c.fxb,
        manifest: c.uniforms,
        bundle,
        times: [time],
        imageWidth: 64,
        ...(a.uniforms ? { uniforms: a.uniforms as never } : {}),
        ...(s.toolchain ? { toolchain: s.toolchain } : {}),
      });
      effect = new Map((bundle.map.leds ?? []).map((l, i) => [l.id, f!.colors[i]!]));
    }
    return { id: p.id, name: p.name, bundle, channels, effect, groups };
  });
  const good = per.filter((x) => x.ok).map((x) => x.result!);
  if (good.length === 0) throw new ToolError(per.map((x) => `${x.player.name}: ${x.error}`).join("; "));
  let roomName: string | undefined;
  let poses = new Map<string, { pose: Pose; posed: boolean }>();
  if (room) {
    roomName = typeof a.players === "string" && a.players !== "all" ? a.players : (hub.roomOf(good[0]!.id) ?? "all");
    const placed = placeFixtures(
      roomName,
      good.map((g) => ({ id: g.id, name: g.name, bundle: g.bundle, ...(hub.pose(g.id) ? { pose: hub.pose(g.id)! } : {}) })),
    );
    poses = new Map(placed.map((p) => [p.id, { pose: p.pose, posed: p.posed }]));
  }
  const fixtures: SceneFixture[] = good.map((g) => ({
    name: g.name,
    bundle: g.bundle,
    ...(g.channels?.length ? { channels: g.channels } : {}),
    ...(g.effect ? { effect: g.effect } : {}),
    ...(g.groups ? { groups: g.groups } : {}),
    ...(poses.get(g.id) ? { pose: poses.get(g.id)!.pose, posed: poses.get(g.id)!.posed } : {}),
  }));
  const scene = buildScene(fixtures, colorBy, a.group ? { group: a.group } : {});
  const total = scene.points.length;
  const title = room ? `ROOM ${roomName}: ${good.length} FIXTURES, ${total} LEDS` : `${good[0]!.name}: ${total} LEDS`;
  const subtitle =
    `COLOUR: ${colorBy}${colorBy === "effect" ? ` AT T=${time} S` : ""}${colorBy === "group" ? ` ${a.group ?? "TOP LEVEL"}` : ""}  METRES, +Y UP` +
    (room ? "  POSED IN THE ROOM FRAME" : "  MAP FRAME");
  const img = renderScene(scene.points, {
    size: a.size ?? 768,
    labels: a.labels ?? true,
    title,
    subtitle,
    legend: scene.legend,
    fixtures: good.map((g) => g.name),
    outline: colorBy === "effect",
  });
  const all = bbox(scene.points.map((p) => p.xyz));
  const r3 = (v: number) => +v.toFixed(3);
  return ok(
    {
      ...(room ? { room: roomName } : {}),
      frame: room ? "room (poses from set_fixture_pose; unposed fixtures side by side along +x)" : "the fixture's map frame",
      units: "meters",
      up_axis: "+y",
      color_by: colorBy,
      ...(colorBy === "effect" ? { time } : {}),
      views: ["front: from +z (x right, y up)", "side: from +x (-z right, y up)", "top: from +y (x right, -z up)", "iso: from +x+y+z"],
      legend: "filled dot = mapped LED; ring = interpolated (unmapped) LED, placed between its mapped neighbours by index",
      fixtures: scene.summary,
      total_leds: total,
      bounding_box_m: all ? { min: all.min.map(r3), max: all.max.map(r3), size: all.max.map((m, k) => r3(m - all.min[k]!)) } : null,
      image: { width: img.width, height: img.height, png_bytes: img.png.length, ...(img.shrunk ? { shrunk: true } : {}) },
      ...(per.some((x) => !x.ok) ? { failed: per.filter((x) => !x.ok).map((x) => ({ ...x.player, error: x.error })) } : {}),
    },
    [{ type: "image", data: img.png.toString("base64"), mimeType: "image/png" }],
  );
}

// -- LED groups (docs/design/led-groups.md §5.3/§6) ------------------------------------------

/** set_groups' input group as a definition (ranges and/or leds; "#rrggbb" colour). */
function groupDefOf(g: { path: string; ranges?: [number, number][] | undefined; leds?: number[] | undefined; color?: string | undefined }): LedGroupDef {
  const ids: number[] = [...(g.leds ?? [])];
  for (const [start, count] of g.ranges ?? []) for (let k = 0; k < count; k++) ids.push(start + k);
  const out: LedGroupDef = { path: g.path, ranges: idsToRanges(ids) };
  if (g.color) out.color = parseInt(g.color.replace("#", ""), 16);
  return out;
}

/** [start,count,...] as [[start,count],...]. */
function pairsOf(r: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < r.length; i += 2) out.push([r[i]!, r[i + 1]!]);
  return out;
}

/** set_groups' modes: replace (the given groups, natural-sorted), merge (each given path
 * replaced in place or appended, new ones in natural order), delete (the given paths and
 * their descendants removed). */
export function mergeGroups(cur: LedGroupDef[], given: LedGroupDef[], mode: "replace" | "merge" | "delete"): LedGroupDef[] {
  if (mode === "replace") return [...given].sort((x, y) => comparePaths(x.path, y.path));
  if (mode === "delete") {
    const gone = (p: string) => given.some((g) => p === g.path || p.startsWith(`${g.path}.`));
    return cur.filter((g) => !gone(g.path));
  }
  const byPath = new Map(given.map((g) => [g.path, g]));
  const out = cur.map((g) => byPath.get(g.path) ?? g);
  const fresh = given.filter((g) => !cur.some((c) => c.path === g.path)).sort((x, y) => comparePaths(x.path, y.path));
  return [...out, ...fresh];
}

/** compile_effect's `groups` block for one player (none for a core without queries). */
async function compileGroups(s: DeviceSession, c: CompileOutcome): Promise<Record<string, unknown>> {
  if (!c.ok) return {};
  try {
    const g = await s.groupsCompileView(c.fxb);
    return g ? { groups: g } : {};
  } catch (e) {
    return { groups: { error: (e as Error).message } };
  }
}

const GROUP_FNS = ["in_group", "group_index", "group_count", "group_t", "group_child_t"];

/** The functions of `source` (name -> body) by brace matching; good enough for the
 * effect language (no strings with braces, no nested functions). */
function functionBodies(source: string): { name: string; body: string }[] {
  const src = source.replace(/\/\/[^\n]*/g, "");
  const out: { name: string; body: string }[] = [];
  const re = /\b[A-Za-z_][A-Za-z0-9_]*\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\)\s*\{/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let depth = 1;
    let i = re.lastIndex;
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") depth--;
    }
    out.push({ name: m[1]!, body: src.slice(re.lastIndex, i - 1) });
    re.lastIndex = i;
  }
  return out;
}

/** estimate_effect's finding for group queries the memo pass can't cache (§5.3): a query
 * in a helper or in update() runs every frame (~40 cycles a call per LED). */
export function groupCostFindings(source: string): string[] {
  const where = functionBodies(source)
    .filter((f) => f.name !== "shade" && GROUP_FNS.some((g) => new RegExp(`\\b${g}\\s*\\(`).test(f.body)))
    .map((f) => `${f.name}()`);
  return where.length
    ? [`group queries outside memoized code cost ~40 cycles per call per LED (in ${where.join(", ")}): call them in shade() itself`]
    : [];
}

/** A deploy's group results (§5.3): the per-group `group_warnings` across every target
 * (missing groups naming the fixtures, dropped / stale / unknown notes) and, for the
 * in-step path, each directly reached player's `groups` link block. */
async function deployGroups(
  hub: Hub,
  sel: Selector,
  compiled: Map<string, CompileOutcome>,
  effectId: string,
  perPlayer: boolean,
): Promise<Record<string, unknown>> {
  const any = [...compiled.values()].some((c) => c.ok && coreImports(c.fxb).imports.length > 0);
  if (!any) return {};
  const per = await hub.each(sel, async (s, p) => {
    const c = compiled.get(p.id);
    if (!c) return null;
    const l = s.groupLinkOf(c.fxb);
    const result = perPlayer ? await s.groupsResult(effectId, c.fxb).catch(() => null) : null;
    return { name: p.name, l, result };
  });
  const entries: { name: string; missing: string[] }[] = [];
  const notes = new Set<string>();
  const groups: Record<string, unknown> = {};
  for (const x of per) {
    const r = x.ok ? x.result : null;
    if (!r) continue;
    if (r.l?.self) entries.push({ name: r.name, missing: r.l.self.missing });
    for (const m of r.l?.members ?? []) entries.push(m);
    for (const w of r.l?.warnings ?? []) if (!w.startsWith("group '")) notes.add(w);
    if (r.result) groups[r.name] = r.result;
  }
  const warnings = [...missingGroupWarnings(entries), ...notes];
  return {
    ...(Object.keys(groups).length ? { groups } : {}),
    ...(warnings.length ? { group_warnings: warnings } : {}),
  };
}

export { summarize };
