/**
 * The one-shot CLI's pure half: argv parsing, command -> tool mapping, the help
 * text and the exit status. Kept apart from cli.ts (which runs main() on import)
 * so tests can exercise it directly.
 */

import { readFileSync } from "node:fs";

/** `splanc-agent help` (and the header of cli.ts). Every command is the MCP tool
 * of the same name, dashes for underscores. */
export const USAGE = `splanc-agent — the Splanc hub: every player on the LAN, as an MCP server (stdio)
or a one-shot CLI over the same tools.

  splanc-agent                         MCP server (stdio): discovers players lazily
  splanc-agent <command> [args]        run one tool, print JSON, exit (see Exit status)

Commands (each is the MCP tool of the same name, dashes for underscores):
  list-players | players               every player: name, id, host, firmware, rooms
  refresh-players [--sweep]            discover again (--sweep: probe the local /24s)
  add-player <host>                    add a player discovery can't see
  trust-player <player>                re-trust a player whose TLS certificate changed
                                       (only after a factory reset of that player)
  identify-player [players]            blink fixtures so a person can tell them apart
  set-room <room> <player>...          put players in a room
  set-fixture-pose <player> --translation x,y,z [--yaw-deg d] [--scale s] [--room r]
  align-time [players]                 one shared effect clock
  room [<room>]                        the room's fixtures in its shared frame
  device [players]                     (also: summary, map, topology, effect)
  export-map [--format csv|lxf] [--up y|z]   the map as TouchDesigner CSV / Chromatik .lxf
  set-brightness <0..1>
  list-uniforms
  set-uniforms k=v... [--commit]
  ramp-uniforms k=v... --seconds <s>   waits for the ramp to finish
  compile-effect --file <f.fx>
  preview-effect --file <f.fx> [--times 0,1,2] [--out <dir>]   writes PNGs to --out
  deploy-effect <id> --file <f.fx> [--no-activate] [--force]
  set-effect <id|off>  |  rollback-effect [--seconds s]   (after a crossfade: fades back)
  crossfade-to <id> [--file <f.fx>] [--seconds 5] [--curve linear|ease|ease_in|ease_out]
               [--color-mode rgb|hsv] [--force] [k=v...]   fade to an effect on the idle FX deck
  list-decks                           FX decks A/B: loaded effects, crossfade, the live deck
  plot-fixture [--color-by index|confidence|segment|channel|fixture|effect] [--file <f.fx>]
               [--time t] [--size px] [--no-labels] [--out <dir>]   3D views of the map as a PNG
  measure-effect [--seconds 5] [--rollback-on-overrun]
  list-textures | stream-texture <tex> --solid r,g,b [--seconds s] | stop-texture <tex>
  list-keypoints                       the active effect's saved looks
  save-keypoint <name> [k=v...]        save the live look (or just k=v...) as <name>
  get-keypoint <name>                  a keypoint's uniform values
  recall-keypoint <name> [--seconds s] [--commit]
  blend-keypoints name=weight... [--seconds s] [--color-mode rgb|hsv] [--commit]
  delete-keypoint <name>               (ask the user first: keypoints are theirs)
  read-sensors [--samples n] [--interval ms]   the on-board motion sensor (IMU)
  calibrate-sensors <gyro_bias|level|reset>  (hold the fixture still first)
  file-bug --title t --description d --severity critical|high|medium|low [--steps "a|b|c"]
           [--expected e] [--actual a] [--logs-file f] [--file f.fx] [--direct --user-confirmed]
                                       report a Splanc bug: prints a pre-filled GitHub link (with
                                       likely duplicates); --direct --user-confirmed files it via the relay
  skill [<file>]                       print the bundled skill (SKILL.md, or a file of it)
  tools                                list every tool + its input schema
  call <tool> '<json>'                 any tool by its MCP name
  help                                 this text

Cloud agents (docs/guides/cloud-agent.md; docs/design/cloud-relay.md):
  bridge [--relay <url>]               serve this LAN's players to cloud agents through a relay
                                       (default: $SPLANC_RELAY, else the Splanc relay)
         [--state-dir d] [--status f] [--control sock]   (plus --host/--no-mdns/--pin as above)
         [--no-matter] [--matter-port 5540]  the Matter bridge (Apple Home, HA, ...;
                                       docs/guides/matter.md); SPLANC_MATTER=0 turns it off
         [--live-port 8443]            the app's direct LAN endpoint for live VJ (0 = relay only;
                                       docs/design/live-vj-relay.md)
                                       SPLANC_BRIDGE_PLAYERS="<ip|host[:port]|mac>,..." (or @file):
                                       the only players it may touch (a network shared with
                                       other people's players); unset = every player it finds
  bridge-ctl new-code|revoke-all|identify|status|matter-pair|matter-reset   control a running bridge (its unix socket)
  relay [--port 8787] [--listen 127.0.0.1] [--public-url https://...] [--data-dir d] [--trust-proxy]
                                       host the relay yourself (e.g. behind tailscale funnel)
  relay-erase <bridge id> --relay <url> [--code ABCD-EFGH] [--yes]
                                       for whoever runs the relay: delete everything it stores for
                                       one bridge. Only counts without --yes. --code: the pairing
                                       code the bridge shows now. Needs SPLANC_BRIDGE_ADMIN_TOKEN
                                       (the relay's BRIDGE_ADMIN_TOKEN)

Agent feedback triage, for the Splanc team (docs/design/agent-feedback.md):
  feedback list [--signature s] [--status s] [--file f ...] [--json]   reports grouped by signature
  feedback show <id> | --file f        one report, readable (the relay's private store needs
                                       SPLANC_FEEDBACK_TOKEN; --relay or $SPLANC_RELAY)
  feedback replay <id> | --file f [--runs 5] [--host <test player>]
                                       re-run its tool calls N times; where runs and the recording
                                       diverge (exit 3: the failure didn't come back)
  feedback status <id> <received|reproduced|not_reproduced|fixed|wontfix> [--fixed-in X] [--message m]
  feedback fixture <id> | --file f --out f.json --expect ok/ok/sent   a regression fixture
  feedback compile [--file f ...] [--limit 200] [--examples 2] [--json]
                                       compile failures after agent edits: signatures ranked by
                                       the agent-retry cost they caused, with example snippets

Compile-failure reports (docs/design/agent-feedback.md):
  telemetry [off|minimal|full]         show or set compile-error reports, sent when an agent's
                                       effect edit doesn't compile. Default off: nothing is sent
                                       (counts stay local). Opt in with "telemetry minimal"
                                       (signature, retries, versions, a 3-line masked snippet) or
                                       "telemetry full" (adds the program); SPLANC_COMPILE_TELEMETRY
                                       overrides

Demo night (docs/guides/demo-stage.md):
  stage [--port 7420] [--effort low|medium|high] [--lan] [--no-open]
                                       the TV screen: talk to Claude (push-to-talk in the page),
                                       watch the effect code being written, every tool call, and a
                                       live twin of each fixture. Needs ANTHROPIC_API_KEY (or
                                       --api-key-file f). --lan serves the LAN too, behind a key

Every device command takes --players <name|room|mac|all>[,...] (default: the
--host players; without --host the only player, or all of them when they form
one room); keypoint commands also take --deck 0|1 (FX deck A/B, default 0).

Options:
  --host <name|ip[:port]>  a player (repeatable). With hosts given there is no
                           mDNS wait or sweep, and a command without --players
                           goes to these players only
  --no-mdns                don't browse mDNS
  --quiet                  no progress lines on stderr
  --pin <sha256>           pin the TLS certificate (default: the one first seen)
  --stream-hz <n>          uniform stream rate for ramps (default 20)
  --bundle-root <dir>      where compiler/ and simulator/ live (default: this bundle)
  --list                   (legacy) print mDNS adverts, then exit

Exit status: 0 on success; 1 on a tool error or when every targeted player
failed; 2 when some (not all) targeted players failed. The JSON names each
player's result or error either way.

Progress and logs go to stderr ("connecting Kitchen… / Kitchen: connected
180 ms"); stdout is the MCP channel / the JSON result.

Speed: players found once are remembered (~/.config/splanc/hub.json: host, MAC,
TLS pin), so later calls reconnect directly — one TLS handshake per player, no
discovery wait. For the fastest calls install once instead of npx (npx re-fetches
the bundle on every call, and keeps running the version it first cached):
  npm i -g https://splanc.io/agent/splanc-agent.tgz && splanc-agent list-players
`;

export interface Parsed {
  positional: string[];
  flags: Map<string, string[]>;
}

/** Flags that take no value. */
const BOOL = new Set([
  "sweep",
  "commit",
  "no-activate",
  "force",
  "rollback-on-overrun",
  "no-mdns",
  "list",
  "include-colors",
  "no-labels",
  "help",
  "quiet",
  "trust-proxy",
  "json",
  "direct",
  "user-confirmed",
  "lan",
  "no-open",
  "no-matter",
  "yes",
]);

export function parseArgs(argv: string[]): Parsed {
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      const value = eq > 0 ? a.slice(eq + 1) : BOOL.has(name) ? "true" : (argv[++i] ?? "");
      flags.set(name, [...(flags.get(name) ?? []), value]);
    } else positional.push(a);
  }
  return { positional, flags };
}

export const flag = (p: Parsed, n: string) => p.flags.get(n)?.at(-1);
const nums = (s: string) => s.split(",").map(Number);

function parseValue(v: string): unknown {
  if (v === "true" || v === "false") return v === "true";
  if (/^-?[\d.]+(e-?\d+)?$/i.test(v)) return Number(v);
  if (/^-?[\d.]+(,-?[\d.]+)+$/.test(v)) return nums(v);
  return v;
}

function kv(items: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const it of items) {
    const i = it.indexOf("=");
    if (i <= 0) throw new Error(`expected name=value, got "${it}"`);
    out[it.slice(0, i)] = parseValue(it.slice(i + 1));
  }
  return out;
}

function need(v: string | undefined, what: string): string {
  if (!v) throw new Error(`missing ${what}`);
  return v;
}

const RESOURCE_CMDS: Record<string, string> = {
  device: "device",
  summary: "fixture/summary",
  map: "fixture/map",
  topology: "fixture/topology",
  effect: "effect/active",
};

/** A CLI command -> one tool call (or resource read). */
export function toCall(p: Parsed): { tool?: string; resource?: string; args: Record<string, unknown> } {
  const [cmd = "", ...rest] = p.positional;
  const players = flag(p, "players");
  const sel = players ? { players: players.includes(",") ? players.split(",") : players } : {};
  const file = flag(p, "file");
  const src = file ? { source: readFileSync(file, "utf8") } : {};
  const deckFlag = flag(p, "deck");
  const deck = deckFlag !== undefined ? { deck: Number(deckFlag) } : {};
  const seconds = flag(p, "seconds") !== undefined ? { seconds: Number(flag(p, "seconds")) } : {};
  const commit = flag(p, "commit") ? { commit: true } : {};
  switch (cmd) {
    case "players":
    case "list-players":
      return { tool: "list_players", args: {} };
    case "refresh":
    case "refresh-players":
      return { tool: "refresh_players", args: flag(p, "sweep") ? { sweep: true } : {} };
    case "add-player":
      return { tool: "add_player", args: { host: rest[0] } };
    case "forget-player":
      return { tool: "forget_player", args: { player: rest[0] } };
    case "trust-player":
      return { tool: "trust_player", args: { player: rest[0] } };
    case "identify":
    case "identify-player":
      return { tool: "identify_player", args: rest.length ? { players: rest } : sel };
    case "group":
    case "set-room":
      return { tool: "set_room", args: { room: rest[0], players: rest.slice(1) } };
    case "pose":
    case "set-fixture-pose": {
      const t = flag(p, "translation");
      const r = flag(p, "rotation");
      const yaw = flag(p, "yaw-deg");
      const s = flag(p, "scale");
      const room = flag(p, "room");
      return {
        tool: "set_fixture_pose",
        args: {
          player: rest[0],
          translation: t ? nums(t) : [0, 0, 0],
          ...(r ? { rotation: nums(r) } : {}),
          ...(yaw ? { yaw_deg: Number(yaw) } : {}),
          ...(s ? { scale: Number(s) } : {}),
          ...(room ? { room } : {}),
        },
      };
    }
    case "align-time":
      return { tool: "align_time", args: rest.length ? { players: rest } : sel };
    case "room":
      return { resource: `splanc://room/${encodeURIComponent(rest[0] ?? "all")}`, args: {} };
    case "brightness":
    case "set-brightness":
      return { tool: "set_brightness", args: { level: Number(rest[0]), ...sel } };
    case "uniforms":
    case "list-uniforms":
      return { tool: "list_uniforms", args: sel };
    case "set-uniforms":
      return { tool: "set_uniforms", args: { values: kv(rest), ...commit, ...sel } };
    case "ramp-uniforms":
      return { tool: "ramp_uniforms", args: { targets: kv(rest), seconds: Number(flag(p, "seconds") ?? 5), ...sel } };
    case "compile":
    case "compile-effect":
      return { tool: "compile_effect", args: { ...src, ...sel } };
    case "preview":
    case "preview-effect": {
      const times = flag(p, "times");
      return {
        tool: "preview_effect",
        args: {
          ...src,
          ...(times ? { times: nums(times) } : {}),
          ...(rest.length ? { uniforms: kv(rest) } : {}),
          ...(flag(p, "include-colors") ? { include_colors: true } : {}),
          ...sel,
        },
      };
    }
    case "deploy":
    case "deploy-effect":
      return {
        tool: "deploy_effect",
        args: {
          effect_id: rest[0],
          ...src,
          ...(flag(p, "no-activate") ? { activate: false } : {}),
          ...(flag(p, "force") ? { force: true } : {}),
          ...sel,
        },
      };
    case "set-effect":
      return { tool: "set_effect", args: { effect_id: rest[0], ...sel } };
    case "rollback":
    case "rollback-effect":
      return { tool: "rollback_effect", args: { ...seconds, ...sel } };
    case "crossfade":
    case "crossfade-to": {
      const curve = flag(p, "curve");
      const mode = flag(p, "color-mode");
      return {
        tool: "crossfade_to",
        args: {
          effect_id: need(rest[0], "effect id"),
          ...src,
          ...seconds,
          ...(curve ? { curve } : {}),
          ...(mode ? { color_mode: mode } : {}),
          ...(rest.length > 1 ? { uniforms: kv(rest.slice(1)) } : {}),
          ...(flag(p, "force") ? { force: true } : {}),
          ...sel,
        },
      };
    }
    case "decks":
    case "list-decks":
      return { tool: "list_decks", args: sel };
    case "plot":
    case "plot-fixture": {
      const by = flag(p, "color-by");
      const time = flag(p, "time");
      const size = flag(p, "size");
      return {
        tool: "plot_fixture",
        args: {
          ...src,
          ...(by ? { color_by: by } : {}),
          ...(time !== undefined ? { time: Number(time) } : {}),
          ...(size !== undefined ? { size: Number(size) } : {}),
          ...(flag(p, "no-labels") ? { labels: false } : {}),
          ...(rest.length ? { uniforms: kv(rest) } : {}),
          ...sel,
        },
      };
    }
    case "measure":
    case "measure-effect":
      return {
        tool: "measure_effect",
        args: {
          seconds: Number(flag(p, "seconds") ?? 5),
          ...(flag(p, "rollback-on-overrun") ? { rollback_on_overrun: true } : {}),
          ...sel,
        },
      };
    case "textures":
    case "list-textures":
      return { tool: "list_textures", args: sel };
    case "stream-texture": {
      const solid = flag(p, "solid");
      return {
        tool: "stream_texture",
        args: {
          tex_index: Number(rest[0] ?? 0),
          source: solid ? { kind: "solid", color: nums(solid) } : { kind: "noise" },
          ...(flag(p, "fps") ? { fps: Number(flag(p, "fps")) } : {}),
          ...sel,
        },
      };
    }
    case "stop-texture":
      return { tool: "stop_texture", args: { tex_index: Number(rest[0] ?? 0), ...sel } };
    // -- uniform keypoints (the MCP tools of the same name) --
    case "keypoints":
    case "list-keypoints":
      return { tool: "list_keypoints", args: { ...deck, ...sel } };
    case "save-keypoint": {
      const [name, ...vals] = rest;
      return {
        tool: "save_keypoint",
        args: { name: need(name, "keypoint name"), ...(vals.length ? { values: kv(vals) } : {}), ...deck, ...sel },
      };
    }
    case "get-keypoint":
      return { tool: "get_keypoint", args: { name: need(rest[0], "keypoint name"), ...deck, ...sel } };
    case "recall-keypoint":
      return { tool: "recall_keypoint", args: { name: need(rest[0], "keypoint name"), ...seconds, ...commit, ...deck, ...sel } };
    case "blend-keypoints": {
      if (rest.length === 0) throw new Error("give keypoint weights as name=weight...");
      const weights: Record<string, number> = {};
      for (const [n, w] of Object.entries(kv(rest))) {
        if (typeof w !== "number") throw new Error(`weight for "${n}" must be a number`);
        weights[n] = w;
      }
      const mode = flag(p, "color-mode");
      return {
        tool: "blend_keypoints",
        args: { weights, ...seconds, ...(mode ? { color_mode: mode } : {}), ...commit, ...deck, ...sel },
      };
    }
    case "delete-keypoint":
      return { tool: "delete_keypoint", args: { name: need(rest[0], "keypoint name"), ...deck, ...sel } };
    case "read-sensors": {
      const samples = flag(p, "samples");
      const interval = flag(p, "interval");
      return {
        tool: "read_sensors",
        args: {
          ...(samples ? { samples: Number(samples) } : {}),
          ...(interval ? { interval_ms: Number(interval) } : {}),
          ...sel,
        },
      };
    }
    case "calibrate-sensors":
      return { tool: "calibrate_sensors", args: { action: need(rest[0], "action"), ...sel } };
    case "export-map": {
      const format = flag(p, "format");
      const up = flag(p, "up");
      return { tool: "export_map", args: { ...(format ? { format } : {}), ...(up ? { up } : {}), ...sel } };
    }
    case "file-bug": {
      const logsFile = flag(p, "logs-file");
      const attachments = {
        ...(file ? { effect_source: readFileSync(file, "utf8") } : {}),
        ...(logsFile ? { logs: readFileSync(logsFile, "utf8") } : {}),
      };
      const opt = (k: string) => (flag(p, k) !== undefined ? { [k]: flag(p, k) } : {});
      const steps = flag(p, "steps");
      return {
        tool: "file_bug",
        args: {
          title: need(flag(p, "title"), "--title"),
          description: need(flag(p, "description"), "--description"),
          severity: need(flag(p, "severity"), "--severity"),
          ...(steps ? { steps_to_reproduce: steps.split("|").map((x) => x.trim()).filter(Boolean) } : {}),
          ...opt("expected"),
          ...opt("actual"),
          ...(Object.keys(attachments).length ? { attachments } : {}),
          ...(flag(p, "direct") ? { submit: "direct", user_confirmed: flag(p, "user-confirmed") !== undefined } : {}),
          ...sel,
        },
      };
    }
    case "set-device-name":
      return {
        tool: "set_device_name",
        args: { name: rest[0], confirm: flag(p, "confirm") === "true", ...(players ? { player: players } : {}) },
      };
    default:
      if (cmd in RESOURCE_CMDS) {
        const one = players && !players.includes(",") ? players : undefined;
        return {
          resource: one ? `splanc://player/${encodeURIComponent(one)}/${RESOURCE_CMDS[cmd]}` : `splanc://${RESOURCE_CMDS[cmd]}`,
          args: {},
        };
      }
      // Any tool by its MCP name, with JSON args: `splanc-agent call <tool> '{...}'`.
      if (cmd === "call") return { tool: rest[0]!, args: rest[1] ? (JSON.parse(rest[1]) as Record<string, unknown>) : {} };
      throw new Error(`unknown command "${cmd}" (try: splanc-agent help, or splanc-agent tools)`);
  }
}

/** Per-player outcomes in a tool's JSON result: the hub's fan-out shape
 * `{results: [{ok}]}`, or align_time's `{players: [{ok}]}`. */
function outcomes(j: unknown): boolean[] | undefined {
  if (!j || typeof j !== "object") return undefined;
  const o = j as Record<string, unknown>;
  for (const key of ["results", "players"]) {
    const list = o[key];
    if (Array.isArray(list) && list.length > 0 && list.every((r) => r && typeof r === "object" && typeof r.ok === "boolean")) {
      return list.map((r) => (r as { ok: boolean }).ok);
    }
  }
  return undefined;
}

/** The exit status for a tool result (USAGE "Exit status"): 1 on a tool error or
 * when every targeted player failed, 2 when only some did, else 0. */
export function exitCode(isError: boolean, texts: string[]): number {
  if (isError) return 1;
  for (const t of texts) {
    let j: unknown;
    try {
      j = JSON.parse(t);
    } catch {
      continue;
    }
    const oks = outcomes(j);
    if (!oks) continue;
    const failed = oks.filter((x) => !x).length;
    if (failed === oks.length) return 1;
    if (failed > 0) return 2;
  }
  return 0;
}
