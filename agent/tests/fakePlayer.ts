/**
 * An in-process fake Splanc player for the bridge tests: TLS (self-signed test
 * cert) + WebSocket on /ws speaking the real protobuf wire (web/src/net/proto's
 * decodeClient/encodeServer), the discovery manifest route, and scripted replies.
 * It records every request it receives.
 */

import { readFileSync } from "node:fs";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import { join } from "node:path";

import { WebSocketServer, type WebSocket } from "ws";

import { decodeClient, decodeServer, encodeMappingBundle, encodeServer, type MappingBundle } from "../../web/src/net/proto";
import type { ServerMessage } from "@ledmapper/protocol";

export const FIXTURES = process.env["AGENT_TEST_FIXTURES"] ?? join(process.cwd(), "tests/fixtures");
export const TEST_CERT_SHA256 =
  "2B:2F:BA:31:32:EF:D5:58:E4:33:4D:DC:23:7B:88:D6:0F:B4:3F:9C:EC:56:CD:D5:F5:53:14:7E:9F:69:8D:E2";
/** A second identity (cert2.pem/key2.pem): the same player after a factory reset, or
 * an impostor answering as it. */
export const TEST_CERT2_SHA256 =
  "BA:5B:E9:6F:A9:C8:7C:CA:6C:45:06:E2:1D:49:1E:78:EA:E8:75:7F:BA:E7:2A:5A:82:F6:FD:16:54:AC:6B:40";

export type Msg = Record<string, unknown> & { type: string };

export interface FakeEffect {
  id: string;
  manifest: string;
  /** The uploaded .fxb. */
  fxb?: Uint8Array;
  current: { slot: number; value: number[] }[];
  textures?: { index: number; width: number; height: number; elem: number }[];
}

/** "One instant" across players, in hub ms (a scheduled change's dueHubMs): each player's
 * epoch (set_time_base, Math.round in timesync.ts) and each apply_at (schedule.ts,
 * Math.round) round to whole ms, so two players' dues for one instant differ by up to
 * 2 ms. Shared by every test that checks players switch together. */
export const SAME_INSTANT_MS = 2;

export class FakePlayer {
  readonly received: Msg[] = [];
  /** Deck A's effect (the only deck before FUG-110). */
  effect: FakeEffect | null = null;
  /** Deck B's effect (firmware with "decks"). */
  deckB: FakeEffect | null = null;
  /** Running flags per deck (an upload with activate=false parks it). */
  deckActive: [boolean, boolean] = [false, false];
  /** The global crossfade (0 = all A .. 1 = all B) and mode, and every set. */
  crossfade = 0;
  crossfadeMode = 0;
  readonly crossfades: { position: number; mode: number; at: number }[] = [];
  /** A slow player: delay each set_crossfade's apply + ack (ms). */
  crossfadeDelayMs = 0;
  /** Every crossfade change on the timeline it takes effect (hub ms: its apply_at's
   * instant, else arrival): a cut, or a glide ("xf_ramp": set_crossfade{durationMs},
   * advanced every frame from where the crossfade is). {@link crossfadeAt} replays it. */
  readonly xfTimeline: { at: number; position: number; durationMs: number; curve: number; ppaBlend?: boolean }[] = [];
  /** Values set_uniforms{effectId} ("fx_values_for") applied, and when they arrived. */
  readonly valuesFor: { effectId: string; deck: number; values: { slot: number; value: number[] }[]; applyAtMs?: number; applied: "now" | "after load" }[] = [];
  /** Scheduled values for an effect not loaded yet: applied right after its load (the
   * firmware applies them after a staged load due on their frame). */
  private pendingValues: { effectId: string; deck: number; values: { slot: number; value: number[] }[]; applyAtMs?: number }[] = [];
  /** Scheduled changes received (apply_at_ms): the instant each is for and when it
   * arrived, both on this process's clock (performance.now()). */
  readonly scheduled: { type: string; dueHubMs: number; at: number }[] = [];
  /** The last set_time_base epoch (device ms). */
  timeBase: number | null = null;
  /** The running mapping pattern (start_mapping options + the epoch it used), or null. */
  mapping: { options: Record<string, unknown>; epochMs: number } | null = null;
  /** The last set_fixture_pose pose (null = none / cleared). */
  pose: Record<string, unknown> | null = null;
  bundle: MappingBundle | null = null;
  manifest: unknown | null = null;
  fwVersion = "1.6.0";
  brightness = 1;
  name = "Led Widget 31687A";
  mac = "CC:FD:49:00:3F:08";
  /** Error to answer the NEXT effect upload with (e.g. effect_too_large). */
  nextUploadError: { code: string; message: string } | null = null;
  /** Error codes to answer whole request types with. */
  refuse = new Map<string, { code: string; message: string }>();
  perf: { budgetCycles: number; frameCyclesMean: number; frameCyclesMax: number; overruns: number; currentFps?: number } =
    { budgetCycles: 5_333_333, frameCyclesMean: 1_000_000, frameCyclesMax: 1_200_000, overruns: 0 };
  /** FUG-82: push fps_state{lagging} (the effect can't hold the floor / pin and runs
   * at `achievedFps`, still playing) on the next set_perf. `oldAbort`: answer like
   * pre-lag firmware instead, which parked the effect (aborted, no lagging). */
  lagOnNextPerf: { auto: boolean; targetFps: number; achievedFps: number; oldAbort?: boolean } | null = null;
  /** The fake device clock = this process's performance.now() + this. */
  clockOffsetMs = 0;
  /** Delay before each time_sync_pong (simulated one-way latency). */
  pingDelayMs = 0;
  /** Manifest features (see agentManifest). */
  features: string[] = ["effects", "perf", "textures", "stored_map"];
  /** hardware_config_state per-channel LED counts (0 = not configured). */
  hwLedCounts: number[] = [64];
  /** hardware_config_state.led_capacity (0 = not reported). */
  ledCapacity = 0;
  /** Also send them in Welcome.features (current firmware does). */
  welcomeFeatures = true;
  /** Every HTTPS GET (the manifest route) and every /ws connection, in order. */
  readonly connections: ("manifest" | "ws")[] = [];
  /** Device-stored uniform keypoints: effect id -> name -> {index, values by uniform}. */
  keypoints = new Map<string, Map<string, { index: number; values: Record<string, number[]> }>>();
  /** The motion sensor's get_sensors reply (proto3-JSON field names); null =
   * the sensor core reports "absent". calibrate_sensors bumps calibrationSeq. */
  sensor: Record<string, unknown> | null = null;
  /** The loaded sensor driver's driver_state (null = none). */
  driver: Record<string, unknown> | null = null;
  /** set_topic: the topic values a control set, and the publish settings (mesh_topics). */
  readonly topics = new Map<string, number[]>();
  publish: { hz: number; meshScope: boolean; prefix: string } | null = null;
  /** The Wi-Fi rejoin policy (proto3-JSON names; the "wifi_policy" feature).
   * set_wifi_policy merges the set fields; manual/offline are refused while
   * `otaPending` unless forced, like the firmware. */
  wifi: Record<string, unknown> = {
    mode: "WIFI_MODE_AUTO",
    scanCapS: 60,
    intervalS: 300,
    decayAfterH: 0,
    sparseIntervalS: 900,
    state: "WIFI_LINK_JOINED",
    ssid: "Venue1",
    radioOn: true,
  };
  otaPending = false;
  /** Board power (splanc.mini; proto3-JSON names). set_board_power merges the set fields
   * and drives the new setpoint at once (the firmware ramps it from any supply). */
  boardPower: Record<string, unknown> = {
    supported: true,
    ledSupplyMv: 5000,
    ledSupplyDrivenMv: 5000,
    railState: "ready",
    railMv: 5050,
    ports: [
      { enabledByUser: true, state: "on", en: true, mv: 5040, ma: 120 },
      { enabledByUser: true, state: "on", en: true, mv: 5040 },
    ],
    contractMv: 5000,
    contractMa: 900,
    budgetMa: 507,
    budgetPortMa: 507,
    limitQ8: 256,
    qwiicPower: true,
    tempMdeg: 29000,
  };
  /** Lamp power (the "power" feature): the power_state this fake reports
   * (proto3-JSON names). set_power / set_power_config update it like the
   * firmware's settled state (the fake has no frames: transitions settle at once). */
  power: Record<string, unknown> = {
    on: true,
    phase: 1,
    brightness: 1,
    source: 0,
    boot: 0,
    onTransition: { style: 1 },
    offTransition: { style: 1 },
    seq: 1,
  };
  /** The wall clock (the "wall_clock" feature): the last set_wall_clock taken, as the
   * firmware would keep it (UTC ms at a fake-device-clock ms). */
  wallClock: { unixMs: number; atDeviceMs: number; tz: string; tzName: string; pushedBy: string } | null = null;
  /** Network time (the "sntp" feature): the owner's settings, as set_clock_config leaves them. */
  ntp = { enabled: true, useDhcp: true, servers: [] as string[] };
  /** clock_state.rtc as proto3 JSON (the "rtc" feature); set_clock_config edits `configured`. */
  rtc: Record<string, unknown> = {};

  /** The schedule (the "schedule" feature): rules as received (proto3 JSON), by id. */
  schedule = new Map<number, Record<string, unknown>>();
  scheduleCapacity = 24;
  /** The last live-show hold (set_schedule{hold_s}), Date.now() it ends; 0 = none. */
  scheduleHoldUntil = 0;
  /** set_clock_config's location (1e-4 degrees), or null. */
  location: { latE4: number; lonE4: number } | null = null;
  /** Loops (the "loop" feature): proto3 JSON loops by id, as set_loop pages left them. */
  loops = new Map<number, Record<string, unknown>>();
  /** The run: the loop playing (0 = none), its anchor, paused. */
  loopRun = { loopId: 0, anchorUnixMs: 0, paused: false, entry: 0 };

  /** Effects stored with submit_effect{store: true}: id -> name. */
  storedEffects = new Map<string, string>();

  /** Transition effects stored with submit_effect{powerSlot}: slot -> {id, fxb}. */
  powerEffects = new Map<number, { id: string; fxb: Uint8Array }>();
  /** Every blend_keypoints applied (for assertions). */
  blends: Msg[] = [];

  /** A slow player: handle (and answer) these request types after this long (ms). */
  readonly slow = new Map<string, number>();

  /** Extra request handlers by message type (checked before the built-in ones),
   * e.g. the FX debugger emulation in fxdebug.test.ts. Return null for no reply. */
  readonly handlers = new Map<string, (m: Msg) => Msg | null>();

  /** Push a server message to every open session (a mesh result, a state push). */
  pushAll(msg: Msg): void {
    for (const c of this.wss.clients) this.reply(c, msg);
  }

  /** driver_state's fields: the loaded driver less what only the fake keeps (its name, which
   * the member records report, not DriverState). */
  private driverState(): Record<string, unknown> {
    if (!this.driver) return { running: false };
    const { name: _name, ...st } = this.driver as Record<string, unknown>;
    return st;
  }

  /** Apply a message as if it arrived (a mesh member taking relayed control or a scene):
   * recorded, applied and noted like any other; returns the reply it would have sent. */
  applyRelayed(m: Msg): Msg | null {
    let out: Msg | null = null;
    const sink = { send: (b: Uint8Array) => (out = decodeServer(new Uint8Array(b)) as unknown as Msg) } as unknown as WebSocket;
    this.handleAndNote(sink, m);
    return out;
  }

  /** Which TLS identity this player serves (2 = cert2.pem: "after a factory reset"). */
  identity: 1 | 2 = 1;

  constructor(opts: { name?: string; mac?: string; fwVersion?: string; identity?: 1 | 2 } = {}) {
    if (opts.name) this.name = opts.name;
    if (opts.mac) this.mac = opts.mac;
    if (opts.fwVersion) this.fwVersion = opts.fwVersion;
    if (opts.identity) this.identity = opts.identity;
  }

  get certSha256(): string {
    return this.identity === 2 ? TEST_CERT2_SHA256 : TEST_CERT_SHA256;
  }

  /** Serve a splanc-agent/1 manifest describing this player. */
  serveManifest(extra: Record<string, unknown> = {}): void {
    this.manifest = {
      schema: "splanc-agent/1",
      device: { id: this.mac, name: this.name, board: "ESP32-C6 SuperMini" },
      firmware: { version: this.fwVersion },
      protocol: { ws_path: "/ws", features: this.features },
      tls: { cert_sha256: this.certSha256, state: "ready", persisted: true },
      ...extra,
    };
  }
  private server!: https.Server;
  private wss!: WebSocketServer;
  private uploads = new Map<number, string[]>();
  port = 0;

  /** Listen (on `port`, default any free one — pass the old port to "reboot"). */
  async start(port = 0): Promise<void> {
    const sfx = this.identity === 2 ? "2" : "";
    this.server = https.createServer(
      { cert: readFileSync(join(FIXTURES, `cert${sfx}.pem`)), key: readFileSync(join(FIXTURES, `key${sfx}.pem`)) },
      (req, res) => {
        this.connections.push("manifest");
        if (req.url === "/.well-known/splanc.json" && this.manifest !== null) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(this.manifest));
        } else {
          res.writeHead(404);
          res.end("not found");
        }
      },
    );
    this.wss = new WebSocketServer({ server: this.server, path: "/ws" });
    this.wss.on("connection", (ws) => {
      this.connections.push("ws");
      ws.on("message", (data: Buffer) => this.onMessage(ws, decodeClient(new Uint8Array(data)) as unknown as Msg));
    });
    await new Promise<void>((r) => this.server.listen(port, "127.0.0.1", r));
    this.port = (this.server.address() as AddressInfo).port;
  }

  get host(): string {
    return `127.0.0.1:${this.port}`;
  }

  /** Ignore everything received (no replies): a player that rebooted onto another
   * IP, as the bridge sees it — its old socket stays "open" and nothing answers. */
  silent = false;

  /** "Reboot onto a new IP": go silent on every open socket WITHOUT closing them
   * (no FIN/RST, like a device that vanished), and stop serving at this address.
   * Something else answers there now and drops the connection ({@link occupyPort}):
   * NOT a refusal, which on a Splanc player means busy (see {@link busy}). */
  freeze(): void {
    this.silent = true;
    this.server.close();
    this.occupyPort();
  }

  /** Gone from this address for good: close every socket, and leave the address to
   * something that drops connections (as {@link freeze}). */
  async vanish(): Promise<void> {
    await this.stop();
    this.occupyPort();
  }

  /** Another device at this address: it accepts a connection and resets it at once
   * (a localhost port can't time out the way a vanished host does). */
  private occupyPort(): void {
    const hole = net.createServer((sock) => {
      sock.on("error", () => undefined);
      sock.resetAndDestroy();
    });
    hole.on("error", () => undefined);
    hole.listen(this.port, "127.0.0.1");
    this.hole = hole;
  }

  private hole: net.Server | null = null;

  /** Refuse new connections (TCP reset), as a netstack player does while another client
   * is using its one Wi-Fi session; open sessions are left alone. {@link free} ends it.
   *
   * Refusing means nothing listens on 127.0.0.1:port. If nothing were bound there either,
   * the kernel could hand the port to any other socket on the machine (a parallel test's
   * listen(0), or a loopback connect's source port) and {@link free} would fail with
   * EADDRINUSE. So the port stays bound on 127.0.0.1 itself, by a socket that does not
   * listen (see {@link holdPort}). */
  busy(): void {
    this.server.close();
    this.holdPort();
  }

  /** Accept connections again (the other client let the session go). */
  async free(): Promise<void> {
    await new Promise<void>((r) => this.server.listen(this.port, "127.0.0.1", r));
    this.releasePort();
  }

  private holder: net.Socket | null = null;

  /** Keep 127.0.0.1:port bound while nothing listens on it (see {@link busy}): a TCP
   * socket bound to the port and connected to itself (a simultaneous open). Connects
   * from anyone else find no listener and are refused. Both listen(0) and source-port
   * selection skip a port with a socket bound at the same address. A holder on another
   * address (::1 or 127.0.0.2, #960) stops only the second: another process's listen(0)
   * on 127.0.0.1 can still be given the port. That was the remaining busy_test
   * EADDRINUSE. The holder sets SO_REUSEADDR (libuv), so free() can listen beside it
   * before dropping it. */
  private holdPort(): void {
    this.releasePort();
    const h = net.connect({ host: "127.0.0.1", port: this.port, localAddress: "127.0.0.1", localPort: this.port });
    h.on("error", () => {
      if (this.holder === h) this.holder = null;
    });
    this.holder = h;
  }

  private releasePort(): void {
    this.holder?.destroy();
    this.holder = null;
  }

  async stop(): Promise<void> {
    this.hole?.close();
    this.hole = null;
    this.releasePort();
    for (const c of this.wss.clients) c.terminate();
    await new Promise<void>((r) => this.wss.close(() => r()));
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  /** Open /ws sessions right now. */
  get openSessions(): number {
    return this.wss.clients.size;
  }

  /** Hand the session to "another client", as the netstack player does with an idle one
   * (#444): WS close 4001 + reason, then the socket goes away. */
  takeOver(): void {
    for (const c of this.wss.clients) c.close(4001, "taken over by another client");
  }

  /** Push an fps_state (FUG-82) to every connected session, as the autoscaler does. */
  pushFpsState(st: { targetFps: number; currentFps: number; auto: boolean; lagging: boolean; achievedFps?: number }): void {
    for (const c of this.wss.clients) this.reply(c, { type: "fps_state", minFps: 25, maxFps: 80, ...st });
  }

  private clockState(lastSet: string): Msg {
    const c = this.wallClock;
    if (!c) return { type: "clock_state", valid: false, lastSet, rtc: this.rtc };
    const dev = performance.now() + this.clockOffsetMs;
    return {
      type: "clock_state",
      valid: true,
      unixMs: String(Math.round(c.unixMs + (dev - c.atDeviceMs))),
      deviceMs: String(Math.round(dev)),
      source: "CLOCK_SOURCE_PUSH",
      pushedBy: c.pushedBy,
      errMs: 12,
      tz: c.tz,
      tzName: c.tzName,
      lastSet,
      ...(this.features.includes("sntp") ? { ntp: { ...this.ntp, network: true } } : {}),
      rtc: this.rtc,
    };
  }

  private scheduleState(page: number, result = "SCHEDULE_RESULT_OK"): Msg {
    const all = [...this.schedule.values()];
    const pages = Math.max(1, Math.ceil(all.length / 4));
    return {
      type: "schedule_state",
      rules: all.slice(page * 4, page * 4 + 4),
      page,
      pages,
      count: all.length,
      capacity: this.scheduleCapacity,
      clockValid: this.wallClock !== null,
      hasLocation: this.location !== null,
      holdS: Math.max(0, Math.ceil((this.scheduleHoldUntil - Date.now()) / 1000)),
      result,
    };
  }

  private loopState(loopId = 0, entryOffset = 0, result = "LOOP_RESULT_OK"): Msg {
    const entriesOf = (l: Record<string, unknown>) => (l["entries"] as Record<string, unknown>[] | undefined) ?? [];
    const missingOf = (l: Record<string, unknown>) =>
      entriesOf(l).filter((e) => !this.storedEffects.has(String(e["effectId"]))).map((e) => String(e["effectId"]));
    const one = loopId ? this.loops.get(loopId) : undefined;
    const run = this.loops.get(this.loopRun.loopId);
    const runEntries = run ? entriesOf(run) : [];
    return {
      type: "loop_state",
      loops: [...this.loops.values()].map((l) => ({
        id: l["id"],
        name: l["name"] ?? "",
        nEntries: entriesOf(l).length,
        cycleS: entriesOf(l).reduce((a, e) => a + Number(e["durationS"] ?? 0), 0),
        missing: missingOf(l).length,
      })),
      ...(one ? { loop: { ...one, entries: entriesOf(one).slice(entryOffset, entryOffset + 8) }, entryOffset } : {}),
      now: run
        ? {
            loopId: this.loopRun.loopId,
            entryIndex: this.loopRun.entry,
            nEntries: runEntries.length,
            effectId: String(runEntries[this.loopRun.entry]?.["effectId"] ?? ""),
            endsInMs: 60_000,
            paused: this.loopRun.paused ? "LOOP_PAUSE_MANUAL" : "LOOP_PAUSE_NONE",
            anchorUnixMs: String(this.loopRun.anchorUnixMs),
            source: "LOOP_SOURCE_CONTROL",
          }
        : {},
      missing: [...new Set([...this.loops.values()].flatMap(missingOf))],
      result,
      capacity: 4,
      maxEntries: 16,
    };
  }

  /** Push the current power_state to every connected session (a lid tap, another client). */
  pushPowerState(patch: Record<string, unknown> = {}): void {
    this.power = { ...this.power, ...patch, seq: (this.power["seq"] as number) + 1 };
    for (const c of this.wss.clients) this.reply(c, { type: "power_state", ...this.power });
  }

  /** Drop every open session abruptly (a Wi-Fi blip); the server keeps listening. */
  dropSessions(): void {
    for (const c of this.wss.clients) c.terminate();
  }

  types(): string[] {
    return this.received.map((m) => m.type);
  }

  private reply(ws: WebSocket, msg: Msg): void {
    ws.send(encodeServer(msg as unknown as ServerMessage));
  }

  private welcome(): Msg {
    return {
      type: "welcome",
      sessionId: "fake",
      mac: this.mac,
      deviceName: this.name,
      fwVersion: this.fwVersion,
      fwGitCommit: "0".repeat(40),
      fwGitDirty: false,
      brightness: this.brightness,
      // Like the firmware since the manifest arrived (#276): Welcome carries the
      // features too, so the bridge needn't read the manifest to know them.
      ...(this.welcomeFeatures ? { features: this.features } : {}),
      ...(this.features.includes("crossfade") ? { crossfade: this.crossfade, crossfadeMode: this.crossfadeMode } : {}),
    };
  }

  deck(d: number): FakeEffect | null {
    return d === 1 ? this.deckB : this.effect;
  }

  /** The crossfade this player shows at hub time `t` (performance.now() ms), replaying
   * {@link xfTimeline} as the firmware renders it: a glide runs from the position at its
   * start on its curve; any later change ends it. */
  crossfadeAt(t: number): number {
    const ev = [...this.xfTimeline].sort((a, b) => a.at - b.at);
    let v = 0;
    let glide: { at: number; from: number; to: number; ms: number; curve: number } | null = null;
    const gv = (g: NonNullable<typeof glide>, x: number) => {
      const u = Math.min(1, Math.max(0, (x - g.at) / g.ms));
      const c = g.curve === 1 ? u * u * (3 - 2 * u) : g.curve === 2 ? u * u : g.curve === 3 ? 1 - (1 - u) * (1 - u) : u;
      return g.from + (g.to - g.from) * c;
    };
    for (const e of ev) {
      if (e.at > t) break;
      if (glide) v = gv(glide, e.at);
      glide = e.durationMs > 0 ? { at: e.at, from: v, to: e.position, ms: e.durationMs, curve: e.curve } : null;
      if (!glide) v = e.position;
    }
    return glide ? gv(glide, t) : v;
  }

  /** What the LEDs show, per the firmware's two-deck shade: A, B or both. */
  visible(): ("A" | "B")[] {
    const a = !!this.effect && this.deckActive[0];
    const b = !!this.deckB && this.deckActive[1];
    const out: ("A" | "B")[] = [];
    if (a && !(b && this.crossfade >= 1)) out.push("A");
    if (b && !(a && this.crossfade <= 0)) out.push("B");
    return out;
  }

  /** A held upload ("fx_hold", D-680) waiting for the set_effect that names it. */
  held: { effectId: string; fxb: Uint8Array; activate: boolean; deck: number } | null = null;
  /** Held loads started by their set_effect: the effect and the set_effect's applyAtMs. */
  readonly heldStarts: { effectId: string; applyAtMs?: number }[] = [];

  /** submit_effect: loaded, or held for its set_effect ("fx_hold"; firmware without it
   * loads it on arrival, as the real one does). */
  private submitOrHold(m: Msg): Msg {
    if (m["hold"] === true && this.features.includes("fx_hold")) {
      if (this.nextUploadError) {
        const e = this.nextUploadError;
        this.nextUploadError = null;
        return { type: "error", ...e };
      }
      const raw = m["fxb"] as string | Uint8Array;
      const fxb = typeof raw === "string" ? new Uint8Array(Buffer.from(raw, "base64")) : new Uint8Array(raw);
      this.held = { effectId: m["effectId"] as string, fxb, activate: m["activate"] as boolean, deck: (m["deck"] as number) ?? 0 };
      return { type: "result_ready", mapId: m["effectId"] };
    }
    return this.applyEffect(m["effectId"] as string, m["fxb"] as Uint8Array, m["activate"] as boolean, (m["deck"] as number) ?? 0);
  }

  private applyEffect(effectId: string, fxbB64: string | Uint8Array, activate: boolean, deck = 0): Msg {
    if (this.nextUploadError) {
      const e = this.nextUploadError;
      this.nextUploadError = null;
      return { type: "error", ...e };
    }
    const fxb = typeof fxbB64 === "string" ? Buffer.from(fxbB64, "base64") : Buffer.from(fxbB64);
    // The real device stores the manifest embedded in the .fxb; the fake reads
    // it back out of the header (manifest length @8, manifest after the 18-B header).
    const mlen = fxb.readUInt16LE(8);
    const manifest = fxb.subarray(18, 18 + mlen).toString("utf8");
    const e: FakeEffect = { id: effectId, manifest, current: [], fxb: new Uint8Array(fxb) };
    if (deck === 1) {
      this.deckB = e;
      this.deckActive[1] = activate;
    } else if (activate || this.features.includes("decks")) {
      // Pre-deck firmware tests only ever activate; a parked deck-A load is kept.
      this.effect = e;
      this.deckActive[0] = activate;
    }
    // Start values waiting for this load ("fx_values_for"): on it, right after.
    const mine = this.pendingValues.filter((p) => p.effectId === effectId && p.deck === deck);
    this.pendingValues = this.pendingValues.filter((p) => !mine.includes(p));
    for (const p of mine) {
      for (const v of p.values) e.current = e.current.filter((c) => c.slot !== v.slot).concat([v]);
      this.valuesFor.push({ ...p, applied: "after load" });
    }
    return { type: "result_ready", mapId: effectId };
  }

  /** submit_effect{powerSlot}: keep it as that transition's effect (not loaded). */
  private storePowerEffect(m: Msg): Msg {
    const slot = m["powerSlot"] as number;
    const raw = m["fxb"] as string | Uint8Array;
    const fxb = typeof raw === "string" ? new Uint8Array(Buffer.from(raw, "base64")) : new Uint8Array(raw);
    const id = m["effectId"] as string;
    this.powerEffects.set(slot, { id, fxb });
    const k = slot === 1 ? "onTransition" : "offTransition";
    this.power = { ...this.power, [k]: { ...(this.power[k] as Record<string, unknown>), effectId: id } };
    return { type: "result_ready", mapId: id };
  }

  /** What the LEDs showed after each message (the visible decks' effect ids; [] =
   * dark), and the message type that left it so: a no-blip check for deploys. */
  readonly shown: { after: string; ids: string[] }[] = [];

  /** The types of the messages that came over this player's own sessions (not relayed
   * to it through a mesh gateway), in order. */
  readonly direct: string[] = [];

  private onMessage(ws: WebSocket, m: Msg): void {
    if (this.silent) return;
    this.direct.push(m.type);
    const wait = this.slow.get(m.type);
    if (wait) {
      setTimeout(() => this.handleAndNote(ws, m), wait);
      return;
    }
    this.handleAndNote(ws, m);
  }

  private handleAndNote(ws: WebSocket, m: Msg): void {
    this.handle(ws, m);
    this.shown.push({ after: m.type, ids: this.visible().map((d) => this.deck(d === "A" ? 0 : 1)!.id) });
  }

  private handle(ws: WebSocket, m: Msg): void {
    this.received.push(m);
    // A scheduled change (apply_at_ms on the shared time base): note the instant it
    // is for, on this process's clock. The fake applies it on arrival regardless.
    if (typeof m["applyAtMs"] === "number" && this.timeBase !== null) {
      const due = this.timeBase + (m["applyAtMs"] as number) - this.clockOffsetMs;
      this.scheduled.push({ type: m.type, dueHubMs: due, at: performance.now() });
    }
    const refusal = this.refuse.get(m.type);
    if (refusal) {
      this.reply(ws, { type: "error", ...refusal });
      return;
    }
    const extra = this.handlers.get(m.type);
    if (extra) {
      const r = extra(m);
      if (r) this.reply(ws, r);
      return;
    }
    switch (m.type) {
      case "hello":
        return this.reply(ws, this.welcome());
      case "set_brightness":
        this.brightness = m["brightness"] as number;
        return this.reply(ws, this.welcome());
      case "set_device_name":
        this.name = m["name"] as string;
        return this.reply(ws, this.welcome());
      case "get_hardware_config":
        return this.reply(ws, {
          type: "hardware_config_state",
          channels: this.hwLedCounts.map((ledCount, channel) => ({
            channel,
            gpio: channel === 0 ? 20 : 14,
            ledType: "ws281x",
            colorOrder: "GRB",
            ledCount,
          })),
          ledCapacity: this.ledCapacity,
          board: { board: "ESP32-C6 SuperMini", gpioPins: [], ledModes: [], ledChannels: 2, maxLeds: 512 },
        });
      case "get_effect_uniforms": {
        const d = (m["deck"] as number) ?? 0;
        if (d === 1 && !(this.deckB && this.deckActive[1])) {
          return this.reply(ws, { type: "error", code: "no_effect", message: "no active effect to describe" });
        }
        const e = this.deck(d);
        return this.reply(ws, {
          type: "effect_uniforms",
          effectId: e?.id ?? "",
          manifest: new TextEncoder().encode(e?.manifest ?? ""),
          current: e?.current ?? [],
          textures: e?.textures ?? [],
        });
      }
      case "set_uniforms": {
        const d = (m["deck"] as number) ?? 0;
        let e = this.deck(d);
        const only = m["effectId"] as string | undefined;
        if (only && this.features.includes("fx_values_for") && e?.id !== only) {
          // For an effect not loaded (yet): a scheduled one waits for its load; else dropped.
          const values = m["values"] as { slot: number; value: number[] }[];
          if (typeof m["applyAtMs"] === "number") this.pendingValues.push({ effectId: only, deck: d, values, applyAtMs: m["applyAtMs"] as number });
          e = null;
        } else if (only && e) {
          this.valuesFor.push({
            effectId: only,
            deck: d,
            values: m["values"] as { slot: number; value: number[] }[],
            ...(typeof m["applyAtMs"] === "number" ? { applyAtMs: m["applyAtMs"] as number } : {}),
            applied: "now",
          });
        }
        if (e) {
          for (const v of m["values"] as { slot: number; value: number[] }[]) {
            e.current = e.current.filter((c) => c.slot !== v.slot).concat([v]);
          }
        }
        // Like the firmware: a seq'd (live-channel) update gets a ControlAck, a
        // legacy one its playback_state.
        if (m["seq"]) return this.reply(ws, { type: "control_ack", seq: m["seq"] });
        return this.reply(ws, { type: "playback_state", active: false, effect: "off" });
      }
      case "set_effect": {
        const d = (m["deck"] as number) ?? 0;
        const id = m["effectId"] as string;
        const h = this.held;
        if (h && h.effectId === id && h.deck === d) {
          // The start of the held load: loaded now (on its frame on the real device).
          this.held = null;
          this.heldStarts.push({ effectId: id, ...(typeof m["applyAtMs"] === "number" ? { applyAtMs: m["applyAtMs"] as number } : {}) });
          this.applyEffect(h.effectId, h.fxb, h.activate, h.deck);
        } else if (!id || id === "off") {
          if (d === 1 && this.deckB && this.deckActive[1]) this.deckActive[1] = false;
          else if (d === 1) this.deckB = null;
          else {
            this.effect = null;
            this.deckActive[0] = false;
          }
        } else if (this.deck(d)) {
          this.deckActive[d === 1 ? 1 : 0] = true;
        }
        return this.reply(ws, { type: "playback_state", active: false, effect: "off" });
      }
      case "list_effects":
        return this.reply(ws, {
          type: "effect_list",
          effects: ([0, 1] as const)
            .filter((d) => this.deck(d))
            .map((d) => ({ effectId: this.deck(d)!.id, fxbBytes: 100, active: this.deckActive[d], deck: d })),
        });
      case "set_crossfade": {
        const glideMs = this.features.includes("xf_ramp") ? ((m["durationMs"] as number) ?? 0) : 0;
        const due =
          typeof m["applyAtMs"] === "number" && this.timeBase !== null ? this.timeBase + (m["applyAtMs"] as number) - this.clockOffsetMs : performance.now();
        this.xfTimeline.push({
          at: due,
          position: Math.min(1, Math.max(0, m["position"] as number)),
          durationMs: glideMs,
          curve: (m["curve"] as number) ?? 0,
          ...(m["ppaBlend"] ? { ppaBlend: true } : {}),
        });
        const apply = () => {
          this.crossfade = Math.min(1, Math.max(0, m["position"] as number));
          this.crossfadeMode = (m["mode"] as number) ?? 0;
          this.crossfades.push({ position: this.crossfade, mode: this.crossfadeMode, at: performance.now() });
          this.reply(ws, m["seq"] ? { type: "control_ack", seq: m["seq"] } : this.welcome());
        };
        if (this.crossfadeDelayMs > 0) setTimeout(apply, this.crossfadeDelayMs);
        else apply();
        return;
      }
      case "set_time_base":
        this.timeBase = Number(m["epochMs"]);
        return this.reply(ws, this.welcome());
      case "start_mapping": {
        // Group capture (firmware group_capture): code book of codeSpace ids, LED
        // i transmits i + codeOffset, on the requested epoch (device clock).
        const o = (m["options"] ?? {}) as Record<string, number>;
        const space = o["codeSpace"] ?? (o["codeOffset"] ?? 0) + o["ledCount"]!;
        const epochMs = o["epochMs"] ?? performance.now() + this.clockOffsetMs;
        this.mapping = { options: o, epochMs };
        const bits = Math.ceil(Math.log2(space + 1)) + 5;
        return this.reply(ws, {
          type: "mapping_started",
          patternClockEpoch: epochMs,
          codeParams: {
            ledCount: space,
            bits,
            encoding: "hue",
            bitPeriodMs: o["bitPeriodMs"] ?? 100,
            syncPattern: "on_off",
            cycleFrames: 2 + Math.ceil(bits / ((o["symbols"] ?? 2) === 4 ? 2 : 1)),
            fec: "secded",
            symbols: o["symbols"] ?? 2,
            ...(o["codeOffset"] ? { codeOffset: o["codeOffset"] } : {}),
          },
        });
      }
      case "stop_mapping":
        this.mapping = null;
        return this.reply(ws, { type: "mapping_stopped", detections: 0, imuSamples: 0 });
      case "set_fixture_pose":
        this.pose = (m["pose"] as Record<string, unknown>) ?? null;
        return this.reply(ws, this.welcome());
      case "submit_effect":
        if (m["powerSlot"]) return this.reply(ws, this.storePowerEffect(m));
        if (m["store"] === true) {
          this.storedEffects.set(m["effectId"] as string, String(m["name"] ?? ""));
          return this.reply(ws, { type: "result_ready", mapId: m["effectId"] });
        }
        return this.reply(ws, this.submitOrHold(m));
      case "upload_chunk": {
        const id = m["uploadId"] as number;
        const parts = this.uploads.get(id) ?? [];
        parts.push(m["payload"] as string);
        this.uploads.set(id, parts);
        if (!m["last"]) return this.reply(ws, { type: "chunk_ack", uploadId: id, seq: m["seq"] as number });
        this.uploads.delete(id);
        const frame = Buffer.concat(parts.map((p) => Buffer.from(p, "base64")));
        const inner = decodeClient(new Uint8Array(frame)) as unknown as Msg;
        this.received.push(inner);
        const innerExtra = this.handlers.get(inner.type);
        if (innerExtra) {
          const r = innerExtra(inner);
          if (r) this.reply(ws, r);
          return;
        }
        if (inner["powerSlot"]) return this.reply(ws, this.storePowerEffect(inner));
        if (inner["store"] === true) {
          this.storedEffects.set(inner["effectId"] as string, String(inner["name"] ?? ""));
          return this.reply(ws, { type: "result_ready", mapId: inner["effectId"] });
        }
        return this.reply(ws, this.submitOrHold(inner));
      }
      case "set_perf":
      case "get_perf_report":
        if (m.type === "set_perf" && this.lagOnNextPerf) {
          const a = this.lagOnNextPerf;
          this.lagOnNextPerf = null;
          this.reply(ws, {
            type: "fps_state",
            targetFps: a.targetFps,
            minFps: 25,
            maxFps: 80,
            auto: a.auto,
            ...(a.oldAbort
              ? { currentFps: a.auto ? 25 : a.targetFps, aborted: true }
              : { currentFps: a.achievedFps, lagging: true, achievedFps: a.achievedFps }),
          });
        }
        return this.reply(ws, {
          type: "perf_report",
          effectId: this.effect?.id ?? "",
          cpuHz: 160_000_000,
          budgetCycles: this.perf.budgetCycles,
          ...(this.perf.currentFps ? { currentFps: this.perf.currentFps } : {}),
          frameCyclesMin: this.perf.frameCyclesMean,
          frameCyclesMean: this.perf.frameCyclesMean,
          frameCyclesMax: this.perf.frameCyclesMax,
          overruns: this.perf.overruns,
          heapFree: 90000,
          heapMinFree: 80000,
          heapLargestFree: 60000,
        });
      case "get_stored_map": {
        if (!this.bundle) return this.reply(ws, { type: "error", code: "no_map", message: "no stored map to dump" });
        const all = encodeMappingBundle(this.bundle);
        const off = m["offset"] as number;
        const len = (m["maxLen"] as number) || 1024;
        return this.reply(ws, {
          type: "stored_map_chunk",
          totalLen: all.length,
          offset: off,
          data: all.subarray(off, off + len),
          hasTopology: true,
        });
      }
      case "set_texture":
        return;
      case "save_keypoint":
      case "list_keypoints":
      case "delete_keypoint":
      case "get_keypoint":
      case "blend_keypoints":
        return this.reply(ws, this.keypoint(m));
      case "get_sensors":
      case "calibrate_sensors": {
        const base = this.sensor ?? { status: "SENSOR_STATUS_ABSENT", sdaGpio: 6, sclGpio: 7, intGpio: 21 };
        const reply = { type: "sensor_state", ...base };
        if (m.type === "calibrate_sensors" && this.sensor) {
          // Applied "on the next poll": the reply is the state before it ran.
          const seq = (this.sensor["calibrationSeq"] as number | undefined) ?? 0;
          this.sensor = { ...this.sensor, calibrationSeq: seq + 1, calibrationResult: "ok", calibrated: true };
        }
        return this.reply(ws, reply);
      }
      case "get_power":
        return this.reply(ws, { type: "power_state", ...this.power });
      case "set_wall_clock": {
        const dev = performance.now() + this.clockOffsetMs;
        const at = m["atDeviceMs"] !== undefined ? Number(m["atDeviceMs"]) : dev;
        const prev = this.wallClock;
        if (Number(m["unixMs"]) !== 0) {
          this.wallClock = {
            unixMs: Number(m["unixMs"]),
            atDeviceMs: at,
            tz: prev?.tz ?? "",
            tzName: prev?.tzName ?? "",
            pushedBy: String(m["pushedBy"]),
          };
        }
        if (m["tz"] !== undefined && this.wallClock) {
          this.wallClock.tz = String(m["tz"]);
          this.wallClock.tzName = String(m["tzName"] ?? "");
        }
        return this.reply(ws, this.clockState("CLOCK_SET_RESULT_ACCEPTED"));
      }
      case "get_status":
        return this.reply(ws, { type: "status" });
      case "get_clock":
        return this.reply(ws, {
          ...this.clockState("CLOCK_SET_RESULT_NONE"),
          ...(this.location ? { hasLocation: true, ...this.location } : {}),
        });
      case "set_clock_config": {
        if (m["ntpEnabled"] !== undefined) this.ntp.enabled = m["ntpEnabled"] === true;
        if (m["replaceNtpServers"] === true) {
          const list = ((m["ntpServers"] as string[] | undefined) ?? []).filter((x) => x !== "");
          if (list.some((x) => /\s/.test(x))) return this.reply(ws, this.clockState("CLOCK_SET_RESULT_BAD_SERVER"));
          this.ntp.servers = list;
        }
        if (m["rtcChip"] !== undefined) this.rtc = { ...this.rtc, configured: m["rtcChip"] };
        if (m["rtcAddr"] !== undefined) this.rtc = { ...this.rtc, configuredAddr: m["rtcAddr"] };
        if (m["latE4"] !== undefined) this.location = { latE4: Number(m["latE4"]), lonE4: Number(m["lonE4"]) };
        if (m["clearLocation"] === true) this.location = null;
        const ntpAsked = m["ntpEnabled"] !== undefined || m["replaceNtpServers"] === true;
        return this.reply(ws, {
          ...this.clockState(ntpAsked ? "CLOCK_SET_RESULT_ACCEPTED" : "CLOCK_SET_RESULT_NONE"),
          ...(this.location ? { hasLocation: true, ...this.location } : {}),
        });
      }
      case "set_schedule": {
        if (m["releaseHold"] === true) this.scheduleHoldUntil = 0;
        if (Number(m["holdS"] ?? 0) > 0) this.scheduleHoldUntil = Date.now() + Number(m["holdS"]) * 1000;
        const rules = (m["rules"] as Record<string, unknown>[] | undefined) ?? [];
        if (rules.length > 4) return this.reply(ws, this.scheduleState(0, "SCHEDULE_RESULT_BAD_RULE"));
        const next = new Map(m["replaceAll"] === true ? [] : this.schedule);
        for (const r of rules) next.set(Number(r["id"]), r);
        if (next.size > this.scheduleCapacity) return this.reply(ws, this.scheduleState(0, "SCHEDULE_RESULT_FULL"));
        this.schedule = next;
        return this.reply(ws, this.scheduleState(0));
      }
      case "delete_schedule": {
        if (m["all"] === true) this.schedule.clear();
        else if (!this.schedule.delete(Number(m["id"]))) {
          return this.reply(ws, this.scheduleState(0, "SCHEDULE_RESULT_NOT_FOUND"));
        }
        return this.reply(ws, this.scheduleState(0));
      }
      case "get_schedule":
        return this.reply(ws, this.scheduleState(Number(m["page"] ?? 0)));
      case "get_loops":
        return this.reply(ws, this.loopState(Number(m["loopId"] ?? 0), Number(m["entryOffset"] ?? 0)));
      case "set_loop": {
        const l = (m["loop"] as Record<string, unknown> | undefined) ?? {};
        const id = Number(l["id"] ?? 0);
        if (id < 1 || id > 255) return this.reply(ws, this.loopState(0, 0, "LOOP_RESULT_BAD_LOOP"));
        const off = Number(m["entryOffset"] ?? 0);
        const page = (l["entries"] as Record<string, unknown>[] | undefined) ?? [];
        if (off === 0) {
          if (!this.loops.has(id) && this.loops.size >= 4) return this.reply(ws, this.loopState(0, 0, "LOOP_RESULT_FULL"));
          this.loops.set(id, { ...l, entries: [...page] });
        } else {
          const cur = this.loops.get(id);
          if (!cur) return this.reply(ws, this.loopState(0, 0, "LOOP_RESULT_NOT_FOUND"));
          const entries = [...((cur["entries"] as Record<string, unknown>[]) ?? [])];
          entries.splice(off, page.length, ...page);
          cur["entries"] = entries;
        }
        return this.reply(ws, this.loopState());
      }
      case "delete_loop": {
        if (m["all"] === true) this.loops.clear();
        else if (!this.loops.delete(Number(m["id"]))) return this.reply(ws, this.loopState(0, 0, "LOOP_RESULT_NOT_FOUND"));
        if (!this.loops.has(this.loopRun.loopId)) this.loopRun = { loopId: 0, anchorUnixMs: 0, paused: false, entry: 0 };
        return this.reply(ws, this.loopState());
      }
      case "loop_control": {
        const a = String(m["action"] ?? "");
        if (a.endsWith("PLAY")) {
          const id = Number(m["loopId"] ?? 0);
          if (!this.loops.has(id)) return this.reply(ws, this.loopState(0, 0, "LOOP_RESULT_NOT_FOUND"));
          this.loopRun = { loopId: id, anchorUnixMs: Number(m["anchorUnixMs"] ?? Date.now()), paused: false, entry: 0 };
        } else if (a.endsWith("STOP")) this.loopRun = { loopId: 0, anchorUnixMs: 0, paused: false, entry: 0 };
        else if (a.endsWith("SKIP") && this.loopRun.loopId) {
          const n = ((this.loops.get(this.loopRun.loopId)!["entries"] as unknown[]) ?? []).length || 1;
          this.loopRun.entry = (this.loopRun.entry + 1) % n;
        } else if (a.endsWith("PAUSE")) this.loopRun.paused = true;
        else if (a.endsWith("RESUME")) this.loopRun.paused = false;
        return this.reply(ws, this.loopState());
      }
      case "list_stored_effects":
        return this.reply(ws, {
          type: "stored_effect_list",
          effects: [...this.storedEffects].map(([effectId, name]) => ({ effectId, name })),
          capacity: 16,
        });
      case "set_power": {
        const on = m["toggle"] === true ? !(this.power["on"] as boolean) : m["on"] === true;
        this.power = { ...this.power, on, phase: on ? 1 : 0, source: 1, seq: (this.power["seq"] as number) + 1 };
        return this.reply(ws, { type: "power_state", ...this.power });
      }
      case "set_power_config": {
        const next = { ...this.power };
        if (m["boot"] !== undefined) next["boot"] = m["boot"];
        for (const [k, slot] of [["onTransition", 1], ["offTransition", 2]] as const) {
          const t = m[k] as Record<string, unknown> | undefined;
          if (!t) continue;
          const { uniforms, ...rest } = t;
          const stored = this.powerEffects.get(slot);
          next[k] = {
            ...rest,
            ...(stored ? { effectId: stored.id } : {}),
            ...(Array.isArray(uniforms) && uniforms.length ? { uniformCount: uniforms.length } : {}),
          };
        }
        if (typeof m["toggleTrigger"] === "string") next["toggleTrigger"] = m["toggleTrigger"];
        const clear = (m["clearEffects"] as number | undefined) ?? 0;
        for (const [k, slot] of [["onTransition", 1], ["offTransition", 2]] as const) {
          if (clear & slot) {
            this.powerEffects.delete(slot);
            const { effectId: _drop, ...rest } = (next[k] as Record<string, unknown>) ?? {};
            next[k] = rest;
          }
        }
        next["seq"] = (next["seq"] as number) + 1;
        this.power = next;
        return this.reply(ws, { type: "power_state", ...this.power });
      }
      case "get_board_power":
        return this.reply(ws, { type: "board_power_state", ...this.boardPower });
      case "set_board_power": {
        const bp = this.boardPower;
        if (m["ledSupplyMv"] !== undefined) {
          bp["ledSupplyMv"] = m["ledSupplyMv"];
          bp["ledSupplyDrivenMv"] = m["ledSupplyMv"];
        }
        if (m["portEnableMask"] !== undefined) {
          const mask = m["portEnableMask"] as number;
          bp["ports"] = (bp["ports"] as Record<string, unknown>[]).map((q, i) => ({
            ...q,
            enabledByUser: ((mask >> i) & 1) === 1,
          }));
        }
        if (m["qwiicPower"] !== undefined) bp["qwiicPower"] = m["qwiicPower"];
        return this.reply(ws, { type: "board_power_state", ...bp });
      }
      case "get_wifi_policy":
        return this.reply(ws, { type: "wifi_policy_state", ...this.wifi, otaPending: this.otaPending });
      case "set_wifi_policy": {
        const mode = m["mode"] as string | undefined;
        const leaving = mode === "WIFI_MODE_MANUAL" || mode === "WIFI_MODE_OFFLINE";
        if (leaving && mode !== this.wifi["mode"] && this.otaPending && m["force"] !== true) {
          return this.reply(ws, {
            type: "wifi_policy_state",
            ...this.wifi,
            otaPending: true,
            refused: "ota_pending",
          });
        }
        for (const k of ["mode", "scanCapS", "intervalS", "decayAfterH", "sparseIntervalS"]) {
          if (m[k] !== undefined) this.wifi[k] = m[k];
        }
        if (this.wifi["mode"] === "WIFI_MODE_OFFLINE") {
          this.wifi = { ...this.wifi, state: "WIFI_LINK_OFFLINE", radioOn: false, nextScanS: 0 };
        } else if (m["rejoinNow"] === true && this.wifi["state"] !== "WIFI_LINK_JOINED") {
          this.wifi = { ...this.wifi, state: "WIFI_LINK_SEARCHING", radioOn: true, nextScanS: 0 };
        }
        return this.reply(ws, { type: "wifi_policy_state", ...this.wifi, otaPending: this.otaPending });
      }
      case "scan_i2c":
        return this.reply(ws, { type: "i2c_scan_result", addresses: [0x40, 0x68] });
      case "submit_driver":
        this.driver = { name: m["name"] ?? "", running: true, pollIntervalMs: m["pollIntervalMs"], feedImu: m["feedImu"], polls: 3, busOps: 6, exports: [{ name: "imu_ok", value: [1] }] };
        return this.reply(ws, { type: "driver_state", ...this.driverState() });
      case "get_driver_state":
        return this.reply(ws, { type: "driver_state", ...this.driverState() });
      case "set_topic": {
        // No reply (mesh_topics): a topic's value, and/or the publish settings.
        if (m["name"] && Array.isArray(m["values"]) && (m["values"] as unknown[]).length) this.topics.set(String(m["name"]), (m["values"] as number[]).map(Number));
        const pub = m["publish"] as Record<string, unknown> | undefined;
        if (pub?.["set"]) this.publish = { hz: Number(pub["hz"] ?? 0), meshScope: pub["meshScope"] === true, prefix: String(pub["prefix"] ?? "") };
        return;
      }
      case "remove_driver":
        this.driver = null;
        return this.reply(ws, { type: "driver_state", running: false });
      case "time_sync_ping": {
        // The device clock: this process's clock shifted by clockOffsetMs.
        const t1 = performance.now() + this.clockOffsetMs;
        const pong = { type: "time_sync_pong", t0: m["t0"] as number, t1, t2: t1 };
        if (this.pingDelayMs > 0) {
          setTimeout(() => this.reply(ws, pong), this.pingDelayMs);
          return;
        }
        return this.reply(ws, pong);
      }
      default:
        return this.reply(ws, { type: "error", code: "unsupported", message: `fake player: ${m.type}` });
    }
  }
}

/** The fake's manifest walk: uniform name -> {slot, width}. */
function ports(manifest: string): Map<string, { slot: number; width: number }> {
  const out = new Map<string, { slot: number; width: number }>();
  try {
    for (const u of JSON.parse(manifest) as { name: string; slot: number; width?: number }[]) {
      out.set(u.name, { slot: u.slot, width: u.width ?? 1 });
    }
  } catch {
    /* no manifest */
  }
  return out;
}

export interface FakePlayer {
  keypoint(m: Msg): Msg;
}

/** Keypoint arms, modelled closely enough for the bridge: store by uniform name,
 * blend floats linearly (the device's per-kind rules are its own tests'). */
FakePlayer.prototype.keypoint = function (this: FakePlayer, m: Msg): Msg {
  // get_keypoint{effectId}: by the effect's id, loaded or not (like the firmware).
  if (m.type === "get_keypoint" && typeof m["effectId"] === "string") {
    const id = m["effectId"] as string;
    const k = this.keypoints.get(id)?.get((m["name"] as string) ?? "");
    if (!k) return { type: "error", code: "no_keypoint", message: "no keypoint by that name" };
    return {
      type: "keypoint",
      effectId: id,
      index: k.index,
      name: m["name"],
      stale: false,
      values: Object.entries(k.values).map(([uniform, value]) => ({ uniform, value })),
      slots: [],
    };
  }
  const e = this.deck((m["deck"] as number) ?? 0);
  if (!e) return { type: "error", code: "no_effect", message: "no effect loaded on that deck" };
  const store = this.keypoints.get(e.id) ?? new Map();
  this.keypoints.set(e.id, store);
  const list = (): Msg => ({
    type: "keypoint_list",
    effectId: e.id,
    keypoints: [...store.entries()].map(([name, k]) => ({ index: k.index, name, stale: false })),
    capacity: 16,
  });
  const p = ports(e.manifest);
  const bySlot = new Map(e.current.map((c) => [c.slot, c.value]));
  const name = (m["name"] as string) ?? "";
  switch (m.type) {
    case "list_keypoints":
      return list();
    case "save_keypoint": {
      const given = (m["values"] as { slot: number; value: number[] }[] | undefined) ?? [];
      const values: Record<string, number[]> = {};
      for (const [u, { slot }] of p) {
        const v = given.length ? given.find((g) => g.slot === slot)?.value : bySlot.get(slot);
        if (v) values[u] = v;
      }
      const index = store.get(name)?.index ?? [...Array(16).keys()].find((i) => ![...store.values()].some((k) => k.index === i));
      if (index === undefined) return { type: "error", code: "keypoint_full", message: "16 keypoints per effect" };
      store.set(name, { index, values });
      return list();
    }
    case "delete_keypoint":
      if (!store.delete(name)) return { type: "error", code: "no_keypoint", message: "no keypoint by that name" };
      return list();
    case "get_keypoint": {
      const k = store.get(name);
      if (!k) return { type: "error", code: "no_keypoint", message: "no keypoint by that name" };
      return {
        type: "keypoint",
        effectId: e.id,
        index: k.index,
        name,
        stale: false,
        values: Object.entries(k.values).map(([uniform, value]) => ({ uniform, value })),
        slots: [],
      };
    }
    default: {
      // blend_keypoints: weighted mean per uniform, applied at once (the fake has
      // no frames; `seconds` is just recorded).
      const ws = m["weights"] as { name: string; weight: number }[];
      const total = ws.reduce((s, w) => s + Math.max(0, w.weight), 0);
      for (const w of ws) {
        if (!store.has(w.name)) return { type: "error", code: "no_keypoint", message: "no keypoint by that name" };
      }
      for (const [u, { slot, width }] of p) {
        const mix = new Array(width).fill(0);
        for (const w of ws) {
          const v = store.get(w.name)!.values[u] ?? bySlot.get(slot) ?? new Array(width).fill(0);
          for (let i = 0; i < width; i++) mix[i] += (Math.max(0, w.weight) / total) * (v[i] ?? 0);
        }
        e.current = e.current.filter((c) => c.slot !== slot).concat([{ slot, value: mix }]);
      }
      this.blends.push(m);
      return { type: "playback_state", active: true, effect: e.id };
    }
  }
};

/** A small fixture: a 3-arm Y of 30 LEDs, 1 m arms, with topology. */
export function yFixture(): MappingBundle {
  const leds = [];
  const associations = [];
  const dirs: [number, number][] = [
    [0, 1],
    [0.87, -0.5],
    [-0.87, -0.5],
  ];
  for (let i = 0; i < 30; i++) {
    const arm = i % 3;
    const s = (Math.floor(i / 3) + 1) * 0.1;
    const [dx, dy] = dirs[arm]!;
    leds.push({ id: i, xyz: [dx * s, 1 + dy * s, 0] as [number, number, number], confidence: 1, nViews: 4, rmsReprojPx: 0.5, parallaxDeg: 10 });
    associations.push({ ledId: i, segmentId: 10 + arm, footArclength: s, dPerp: 0 });
  }
  return {
    map: {
      mapId: "m-fake",
      createdAt: "2026-10-19T00:00:00Z",
      units: "meters",
      frame: "gravity_leveled",
      ledCount: 30,
      leds,
      unmapped: [],
      stats: { rmsReprojPxGlobal: 0.5, medianParallaxDeg: 10 },
    },
    topology: {
      mapId: "m-fake",
      branchPoints: [{ id: 0, xyz: [0, 1, 0] }],
      segments: [10, 11, 12].map((id, k) => ({
        id,
        a: 0,
        b: -1,
        length: 1,
        polyline: [
          [0, 1, 0],
          [dirs[k]![0], 1 + dirs[k]![1], 0],
        ] as [number, number, number][],
      })),
      associations,
    },
  } as unknown as MappingBundle;
}
