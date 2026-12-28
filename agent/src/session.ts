/**
 * One player, one /ws session. Everything the MCP tools and resources need from
 * the device goes through here, SERIALIZED (LedMapperClient's requests are
 * single-flight per reply type, and the device serves one session's requests in
 * order anyway), with three bridge-side policies the spec asks for:
 *
 * - error mapping: `unsupported` / `unsupported_effect` name the firmware
 *   version; `effect_too_large` / `bad_fxb` become plain tool errors;
 * - safety: no path here sends SetHardwareConfig, SetLedCount,
 *   SetColorCorrection, the mapping arms or SetJit (see FORBIDDEN_TYPES — a test
 *   pins it), and SetDeviceName needs an explicit confirmation;
 * - rollback: deck A holds ONE persisted effect, so "the previous effect" is
 *   kept here as the bytecode last deployed, and restored by re-deploying it —
 *   or, after a crossfade (firmware with two FX decks), it is still loaded on
 *   the other deck, and rollback just fades back to it.
 *
 * Decks (FUG-110): the firmware runs two effects (deck A = 0, the persisted one;
 * deck B = 1, runtime-only) and blends them by a global crossfade position. The
 * session tracks which deck is LIVE (the one the crossfade shows), and every
 * deck-addressed request (uniforms, keypoints) defaults to it.
 */

import { ClientMessageSchema, SetUniformsSchema } from "../../web/src/gen/ledmapper_pb";
import {
  applyAt,
  LedMapperClient,
  MeshSendRefused,
  RequestTimeoutError,
  ServerErrorReply,
  type PulledMappingBundle,
  type SocketFactory,
} from "../../web/src/net/client";
import type { ClientMessage } from "@ledmapper/protocol";
import {
  type BoardPowerStateMessage,
  encodeClient,
  type EffectUniformsMessage,
  type FpsStateMessage,
  type HardwareConfigStateMessage,
  type MappingBundle,
  type PerfReportMessage,
  type PowerState,
  type SetPowerConfigMessage,
  type UniformValueFlat,
} from "../../web/src/net/proto";
import {
  TOUCH_MODE_MOMENTARY,
  TOUCH_MODE_TOGGLE,
  TOUCH_POLL_MS,
  touchConfigError,
  touchDriverSource,
  triggerName,
  type TouchDriverConfig,
} from "../../web/src/power/touchDriver";
import { bootWire, durationMs, MAX_TRANSITION_UNIFORMS, powerView, wireTransition, type PowerBoot, type TransitionSpec } from "./power";
import { TextureStreamer, type TextureFormat } from "../../web/src/net/textureCodec";
import { buildKey, decodeLogRecords } from "../../web/src/net/logRecords";
import { stringsFor } from "./logStrings";
import { normalizeDeviceLog } from "../../web/src/net/deviceLog";
import { PcmAssembler, encodeWav } from "./wav";
import { chunkUniformValues, reassembleUniformValues } from "../../web/src/net/uniformWire";
import {
  formatWifiStatus,
  OTA_PENDING_WARNING,
  type WifiPolicy,
  type WifiPolicyRequest,
} from "../../web/src/net/wifiPolicy";
import {
  OtaError,
  pullsImage,
  updateFirmware,
  updatesInApp,
  type OtaPhase,
  type OtaProgress,
} from "../../web/src/net/otaUpdate";
import { renderedChannels } from "./channels";
import { P4_KIND } from "./firmware";
import type { Pose } from "./config";
import { FxDebugger } from "../../web/src/fx/fxDebug";
import { fxLimitsFor } from "../../web/src/fx/preview";
import { compile, groupModuleGenerator, type CompileOutcome, type Toolchain } from "./fxhost";
import type { GroupsCache } from "./groupsCache";
import {
  coreImports,
  groupWarnings,
  linkStateName,
  linkUnsupportedMessage,
  maxModuleBytesFor,
  ModuleSendCache,
  planLinks,
  relinkAfterGroupsChange,
  sendModulesViaMesh,
  type DeviceGroupsInfo,
  type LinkPlan,
  type LinkTarget,
  type TargetLink,
  type RelinkReport,
} from "../../web/src/fx/groupLink";
import { normalizeGroups, resolveGroups, validateGroups, type LedGroupsDoc } from "../../web/src/geom/ledGroups";
import { groupTreeText } from "../../web/src/geom/groupTree";
import { summarizeFixture } from "../../web/src/geom/fixtureSummary";
import { cancellation, progress } from "./progress";
import type { ClockSync } from "./timesync";
import { pushWallClock, rtcChipName, type ClockState, type RtcChip } from "../../web/src/net/wallClock";
import { scanLabel } from "../../web/src/hardware/sensorDb";
import {
  driverConfigFor,
  instantiateDriver,
  peripheralsAtAddress,
  type PeripheralRegistryEntry,
} from "../../web/src/hardware/peripheralRegistry";
import { hostPosixTz } from "./hostTz";
import { clockView, timeFromInput, zoneFromInput } from "./wallclock";
import { applyAtOf, type Scheduled } from "./schedule";
import { BRIDGE_FIRMWARE, MESH_INNER_MAX, MESH_LEAD_MS, meshResultError, type MeshResultInfo } from "../../web/src/net/mesh";
import { fnv1a } from "../../web/src/net/meshMember";
import { deviceHasMeshCue, type MeshShareOptions } from "../../web/src/net/meshEffect";
import {
  readSchedule,
  ruleToWire,
  scheduleResultError,
  RULES_PER_FRAME,
  type ScheduleRule,
  type ScheduleState,
} from "../../web/src/net/schedule";
import { assignIds, overwrites, ruleView, scheduleView } from "./wallSchedule";
import {
  freeBlock,
  loopFromInput,
  loopOverwrites,
  loopsView,
  nowView,
  pickLoopId,
  type LoopInput,
} from "./loops";
import {
  loopControlMessage,
  loopResultError,
  readLoop,
  saveLoop,
  type Loop,
  type LoopAction,
  type LoopState,
} from "../../web/src/net/loop";
import {
  currentByName,
  describe,
  lerpValues,
  parseManifest,
  resolve,
  resolveFull,
  type ManifestUniform,
  type UniformInput,
} from "./uniforms";

/** The framerate autoscaler's lowest rung (FUG-82; firmware/fps MIN_FPS) for a
 * strip of up to FPS_FLOOR_REF_LEDS LEDs. An effect too heavy for it lags (runs
 * slower); the player never parks it. */
const FPS_FLOOR = 25;
const FPS_FLOOR_REF_LEDS = 512;

/** The autoscaler floor for a strip of `leds` (firmware/fps `floor_fps_for`): 25 fps
 * up to 512 LEDs, then the 5-fps rung (rounded down, >= 5) that keeps the same
 * shaded LEDs per second — a long strip runs heavy effects slower. */
export function fpsFloorFor(leds: number): number {
  if (leds <= FPS_FLOOR_REF_LEDS) return FPS_FLOOR;
  const f = Math.floor((FPS_FLOOR * FPS_FLOOR_REF_LEDS) / leds);
  return Math.max(5, Math.floor(f / 5) * 5);
}

/** Message types the bridge must never send (spec "Safety and exclusions"). */
export const FORBIDDEN_TYPES = new Set([
  "set_hardware_config",
  "set_led_count",
  "set_color_correction",
  "start_mapping",
  "configure",
  "stop_mapping",
  "submit_map",
  "submit_topology",
  "set_counting_pattern",
  "set_jit",
]);

/** The ONE exemption from FORBIDDEN_TYPES: the app's room localization through
 * the bridge (live `group_capture`, docs/design/multi-fixture-localization.md)
 * starts/stops the group mapping pattern — only inside {@link
 * DeviceSession.groupCaptureScope}, which only the live mux's group_capture
 * query (a paired, human-operated app) enters. No MCP tool or CLI path can. */
export const GROUP_CAPTURE_TYPES = new Set(["start_mapping", "stop_mapping"]);

/** Device features the bridge can use when the firmware advertises them
 * (Welcome.features or the discovery manifest's protocol.features). */
export type Feature =
  | "effects"
  | "perf"
  | "textures"
  | "stored_map"
  | "uniform_commit"
  | "list_effects"
  | "uniform_docs"
  | "decks"
  | "crossfade"
  | "keypoints"
  | "fps"
  | "sensors"
  | "drivers"
  | "wifi_policy"
  | "power"
  | "apply_at"
  | "wall_clock"
  | "rtc"
  | "schedule"
  | (string & {});

export type Deck = 0 | 1;

/** The shape of a crossfade over time: progress u (0..1) -> mix (0..1). */
export type Curve = "linear" | "ease" | "ease_in" | "ease_out";

export function curveAt(curve: Curve, u: number): number {
  const t = Math.min(1, Math.max(0, u));
  switch (curve) {
    case "linear":
      return t;
    case "ease_in":
      return t * t;
    case "ease_out":
      return 1 - (1 - t) * (1 - t);
    default:
      return t * t * (3 - 2 * t);
  }
}

/** SetCrossfade.curve for a {@link Curve} (the firmware's glide, "xf_ramp"). */
export const CURVE_CODE: Record<Curve, number> = { linear: 0, ease: 1, ease_in: 2, ease_out: 3 };

/** The set_uniforms messages that carry `values` for `deck` through a mesh: each fits one
 * mesh packet (MESH_INNER_MAX), uncommitted; `effectId` / `applyAtMs` on every one. */
export function meshUniformMessages(
  values: readonly UniformValueFlat[],
  deck: Deck,
  o: { effectId?: string; applyAtMs?: number } = {},
): ({ type: string } & Record<string, unknown>)[] {
  const base = { type: "set_uniforms", commit: false, deck, ...(o.effectId ? { effectId: o.effectId } : {}), ...(o.applyAtMs !== undefined ? { applyAtMs: o.applyAtMs } : {}) };
  const size = (vs: UniformValueFlat[]) => encodeClient({ ...base, values: vs } as unknown as ClientMessage).length;
  const out: ({ type: string } & Record<string, unknown>)[] = [];
  let cur: UniformValueFlat[] = [];
  for (const c of chunkUniformValues(values)) {
    if (cur.length && size([...cur, c]) > MESH_INNER_MAX) {
      out.push({ ...base, values: cur });
      cur = [];
    }
    cur.push(c);
  }
  if (cur.length) out.push({ ...base, values: cur });
  return out;
}

/** One deck as list_decks reports it. */
export interface DeckView {
  deck: Deck;
  name: "A" | "B";
  effect_id: string | null;
  /** Running (its update() ticks; it shows when the crossfade is on its side). */
  active: boolean;
  /** The crossfade shows it (fully or partly). */
  visible: boolean;
}

export interface DeckStatus {
  /** The deck the crossfade shows (the one deck-addressed tools target); null when
   * nothing is running. */
  live: Deck | null;
  crossfade: number;
  mode: "rgb" | "hsv";
  decks: DeckView[];
  /** The device couldn't list its decks (no list_effects): what is known comes
   * from this session. */
  inferred?: boolean;
}

/** What crossfade_to's cue step did on one player (the fade comes after). */
export interface CueResult {
  from_deck: Deck;
  to_deck: Deck;
  outgoing: string | null;
  incoming: string;
  uploaded: boolean;
  bytecode_bytes?: number;
  /** The crossfade position the fade starts from / ends at. */
  from: number;
  to: number;
}

/**
 * A deploy waiting on the idle FX deck for its scheduled start (deploy_effect on
 * several players, D-650): {@link DeviceSession.cueDeploy} loads it there without
 * showing it, {@link DeviceSession.startDeploy} switches to it (on the shared time
 * base), {@link DeviceSession.settleOnDeckA} moves a stateless one from deck B back
 * to deck A afterwards (persisted, JIT).
 */
export interface DeployCue {
  effectId: string;
  /** The deck it waits on (the idle one; B when nothing was running). */
  deck: Deck;
  /** Loaded parked (not running until the start: its state starts then, on every
   * player at once) rather than running unseen behind the crossfade (deck A: a parked
   * deck-A upload would be persisted parked and boot dark). */
  parked: boolean;
  /** The deck that was showing (null: nothing was running). */
  from: Deck | null;
  /** Held for deck A (firmware "fx_hold", D-680): nothing is loaded until the start,
   * which loads it there on its frame: no deck-B run, no settle afterwards. */
  held: boolean;
  bytecodeBytes: number;
  uniformNames: string[];
  /** The round trip of this player's last small request (ms): how far ahead its start
   * has to be sent. */
  rttMs: number;
  /** @internal */
  incoming: Deployed;
  /** @internal */
  outgoing: Deployed | null;
}

/**
 * A deploy cued on a mesh through its gateway ({@link DeviceSession.meshCueDeploy}).
 * "held": the gateway has "mesh_cue": every member fetched the effect and holds it; the
 * switch loads it on deck A at the instant. "deck": loaded on the idle deck of every
 * member (as {@link DeployCue}); the switch is relayed set_effect + set_crossfade.
 */
export interface MeshDeployCue {
  effectId: string;
  kind: "held" | "deck";
  deck: Deck;
  parked: boolean;
  from: Deck | null;
  bytecodeBytes: number;
  uniformNames: string[];
  rttMs: number;
  /** The mesh_send targets (empty: every member). */
  targets: { nodes?: number[] };
  /** The cue's per-member answers (OK: holds it, or loaded it on the idle deck). */
  cued: MeshResultInfo;
  /** @internal */
  incoming: Deployed;
  /** @internal */
  outgoing: Deployed | null;
}

/** rollback_effect on a mesh, between its cue and its start ({@link DeviceSession.meshRollbackCue}). */
export type MeshRollback =
  | { kind: "fade"; prev: Deployed; rttMs: number }
  | { kind: "share"; prev: Deployed; cue: MeshDeployCue; rttMs: number }
  | { kind: "off"; rttMs: number };

/** How long the set_uniforms tool waits for the player's answer, per attempt (ms). A C6
 * answers in tens of ms; a reply can be lost (dropped on a full send window), so one
 * resend follows. */
export const UNIFORMS_CONFIRM_MS = 2000;

export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}

/** The idle deck can't take the effect next to the one showing (the two decks share
 * one buffer arena): deploy_effect then loads it on deck A at once instead. */
export class DeckRoomError extends ToolError {
  constructor(message: string) {
    super(message);
    this.name = "DeckRoomError";
  }
}

export interface SessionOptions {
  url: string;
  socketFactory: SocketFactory;
  /** Features from the discovery manifest (merged with Welcome.features). */
  features?: string[];
  /** Max uniform stream rate for ramps, Hz (spec: configurable; default 20). */
  streamHz?: number;
  connectTimeoutMs?: number;
  /** The host compiler/VM matching this player's firmware (default: the bundle's). */
  toolchain?: Toolchain;
}

export interface Deployed {
  effectId: string;
  /** Its bytecode; undefined for an effect this bridge didn't upload (one the app
   * or another client put on the device — it can only be restored while it is
   * still loaded on a deck). */
  fxb: Uint8Array | undefined;
  /** The deck it is (or was) loaded on. */
  deck: Deck;
  /** Still loaded on `deck` (parked behind the crossfade) — rollback can fade
   * straight back to it without re-uploading. */
  onDevice?: boolean;
  source?: string;
  /** The effect's declared uniforms (slot + default), from its compile. */
  uniforms: ManifestUniform[];
  /** Last-known value per slot: the defaults sent on activation, then every
   * set this session sent while it was active (restored by rollback). Kept as
   * ≤4-float wire chunks (see noteChunks) so a mat4 set whole and one set in
   * chunks never mix stale components. */
  values: Map<number, number[]>;
}

/** An effect's start values: each declared uniform's `known` value, else its default (what
 * a deploy, crossfade or rollback sets right after loading it). */
function startValues(d: Deployed, known?: Map<number, number[]>): UniformValueFlat[] {
  const held = new Map(
    reassembleUniformValues(
      [...(known ?? [])].map(([slot, value]) => ({ slot, value })),
      d.uniforms,
    ).map((v) => [v.slot, v.value]),
  );
  return d.uniforms.map((u) => ({ slot: u.slot, value: held.get(u.slot) ?? u.default }));
}

/** Record `values` into a slot-keyed map as ≤4-float wire chunks. */
function noteChunks(into: Map<number, number[]>, values: readonly UniformValueFlat[]): void {
  for (const c of chunkUniformValues(values)) into.set(c.slot, c.value);
}

interface TextureStream {
  texIndex: number;
  timer: ReturnType<typeof setInterval>;
  frames: number;
}

export class DeviceSession {
  readonly client: LedMapperClient;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly extraFeatures: string[];
  readonly streamHz: number;
  private fixture: { mapId: string; bundle: PulledMappingBundle } | null = null;
  private current: Deployed | null = null;
  private previous: Deployed | null = null;
  /** The live deck as this session last set/learned it (null: not yet known —
   * derived from Welcome.crossfade). */
  private live: Deck | null = null;
  /** The crossfade position/mode this session last set (null: Welcome's). */
  private xf: number | null = null;
  private xfMode: number | null = null;
  private readonly streams = new Map<number, TextureStream>();
  /** Every message type sent, for the safety test and diagnostics. */
  readonly sentTypes: string[] = [];
  /** Forbidden message types something tried to send (and the guard refused). */
  readonly blockedTypes: string[] = [];
  /** The host compiler/VM for this player's firmware (the hub sets it). */
  toolchain: Toolchain | undefined;
  /** The last clock sync against this player. */
  clock: ClockSync | null = null;
  /** The player's last-reported effect framerate (FUG-82 autoscaler; 0 = unknown).
   * Ramps never stream uniforms faster than the player renders. */
  private playerFps = 0;
  /** The player's last fps_state (FUG-82), and who wants each one (the live mux
   * forwards them to app sessions). */
  private lastFps: FpsStateMessage | null = null;
  /** When lastFps arrived, and when this session last (de)activated an effect: a
   * lagging report from before the switch was about the previous effect. */
  private lastFpsAt = 0;
  private activatedAt = 0;
  private readonly fpsSubs = new Set<(st: FpsStateMessage) => void>();
  /** Wall-clock (Date.now) of the last fps_state, for the bridge display's perf age. */
  private lastFpsWall = 0;
  /** The last perf report that measured frames (whoever turned perf on: measure_effect,
   * the app) and when it arrived (Date.now) — the bridge display shows it. */
  private lastPerf: { r: PerfReportMessage; at: number } | null = null;
  /** The hardware config's channel counts + capacity, once {@link loadLedInfo} read them. */
  private hwLeds: { channels: { channel: number; ledCount: number }[]; capacity: number } | null = null;
  private ledInfoLoad: Promise<void> | null = null;
  /**
   * A live performer's show lock (docs/design/live-vj-relay.md, "Arbitration"):
   * while set, every mutating method refuses with a ToolError naming the holder,
   * except calls made through {@link asLive} with the lock's key. Reads still work.
   */
  liveLock: { by: string; key: object } | null = null;
  private liveKey: object | null = null;
  /** Bumped whenever an effect is (de)activated through this session, so caches
   * of the active effect's uniform manifest (the live mux's) know to re-read it. */
  effectGen = 0;
  /** >0 while {@link groupCaptureScope} runs (permits GROUP_CAPTURE_TYPES). */
  private groupScope = 0;
  /** Idle release (#444): when this session last sent anything or finished a call
   * (performance.now), calls in flight, and named holds (e.g. the live mux while an app
   * is attached) that keep the Wi-Fi session open. The netstack player serves ONE wss
   * session, so a bridge that keeps it while idle locks the phone out. */
  private lastActivity = performance.now();
  /** True while a quiet send (the drift discipline's epoch nudge) is on the wire. */
  private quietWire = false;
  private inflight = 0;
  private readonly holds = new Map<symbol, string>();
  /** Until when (performance.now) the FX debugger holds a pause (0 = not paused). */
  private fxPausedUntil = 0;
  /** The socket was let go on purpose (idle release, or another client took it over);
   * {@link resume} reopens it. */
  released: "idle" | "taken_over" | null = null;

  constructor(private readonly opts: SessionOptions) {
    this.extraFeatures = opts.features ?? [];
    this.streamHz = opts.streamHz ?? 20;
    this.toolchain = opts.toolchain;
    const factory: SocketFactory = (url) => {
      const s = opts.socketFactory(url);
      const send = s.send.bind(s);
      s.send = (data) => {
        // Guard at the wire: decode just the envelope arm and refuse forbidden
        // ones (belt and braces under the tool layer, which never builds them).
        const t = sniffType(data);
        // Activity for the idle release, except the heartbeat's own pings (they'd keep an
        // unused session open forever; a tool's clock sync runs under its call's hold).
        if (t !== "time_sync_ping" && !this.quietWire) this.lastActivity = performance.now();
        if (t !== null) {
          if (FORBIDDEN_TYPES.has(t) && !(this.groupScope > 0 && GROUP_CAPTURE_TYPES.has(t))) {
            this.blockedTypes.push(t);
            throw new ToolError(`the bridge never sends ${t}`);
          }
          this.sentTypes.push(t);
        }
        send(data);
      };
      return s;
    };
    this.client = new LedMapperClient(opts.url, {
      socketFactory: factory,
      clientName: "splanc-agent",
      connectTimeoutMs: opts.connectTimeoutMs ?? 15000,
      requestTimeoutMs: 10000,
      // Unref'd: the client's connect/backoff timers must not keep Node alive
      // after close() (the stdio transport is what holds the CLI open).
      schedule: (fn, ms) => void setTimeout(fn, ms).unref(),
    });
    this.client.onFpsState((st) => {
      if (st.currentFps > 0) this.playerFps = st.currentFps;
      this.lastFps = st;
      this.lastFpsAt = performance.now();
      this.lastFpsWall = Date.now();
      for (const fn of this.fpsSubs) fn(st);
    });
    this.client.onPerfReport((r) => {
      if ((r.currentFps ?? 0) > 0) this.playerFps = r.currentFps!;
      if (r.frameCyclesMax > 0 || r.frameCyclesMean > 0) this.lastPerf = { r, at: Date.now() };
    });
    // Lamp power: one client subscription for the session's life (the client object
    // outlives reconnects), fanned out to onPowerState subscribers. The player pushes
    // power_state only to sessions that sent a power arm since connecting, so every
    // (re)connect sends get_power when the firmware has the feature.
    this.client.onPowerState((st) => {
      this.lastPower = st;
      for (const fn of this.powerSubs) fn(st);
    });
    const prevUp = this.client.events.onConnected;
    this.client.events.onConnected = (w) => {
      prevUp?.(w);
      if (this.has("power") && POWER_IN_PROTO) {
        void this.run(() => this.client.getPower(), true).catch(() => undefined);
      }
      // The lamp's wall clock: the bridge's UTC + zone on every (re)connect, quietly
      // (not activity). The lamp keeps the best of its sources (a closer phone wins).
      if (this.has("wall_clock") && CLOCK_IN_PROTO) {
        void this.run(
          () => pushWallClock(this.client, { pushedBy: "bridge", zone: hostPosixTz() }),
          true,
        ).catch(() => undefined);
      }
    };
  }

  private readonly powerSubs = new Set<(s: PowerState) => void>();
  private lastPower: PowerState | null = null;

  /** Subscribe to the player's power state: every power_state (replies and the
   * pushes a lid tap, another client or a settling transition send). Survives
   * reconnects. Returns an unsubscribe fn. */
  onPowerState(fn: (s: PowerState) => void): () => void {
    this.powerSubs.add(fn);
    return () => this.powerSubs.delete(fn);
  }

  /** The last power_state this session saw (null until one arrives). */
  get powerState(): PowerState | null {
    return this.lastPower;
  }

  /** The player's framerate as last reported (fps_state or a perf report; 0 = unknown),
   * and its last fps_state (null until one arrives). */
  get renderFps(): number {
    return this.playerFps;
  }

  get fpsState(): FpsStateMessage | null {
    return this.lastFps;
  }

  /** Read what the bridge display needs to count this fixture's LEDs, once per
   * session: the hardware config, plus the stored map's LED count only when no
   * channel is configured (channels.ts: then the map is what it renders). Never
   * throws; older firmware without the hardware-config arm just has no count. */
  loadLedInfo(): Promise<void> {
    this.ledInfoLoad ??= (async () => {
      try {
        const hw = await this.run(() => this.client.getHardwareConfig());
        this.hwLeds = {
          channels: (hw.channels ?? []).map((c) => ({ channel: c.channel, ledCount: c.ledCount })),
          capacity: hw.ledCapacity ?? 0,
        };
      } catch {
        return; // no hardware-config arm, or the connection dropped
      }
      if (this.hwLeds.channels.some((c) => (c.ledCount | 0) > 0)) return;
      await this.mappingBundle().catch(() => undefined); // no stored map: no count
    })();
    return this.ledInfoLoad;
  }

  /** LEDs this player renders (channels.ts), from what this session already read;
   * null when unknown. Synchronous: the bridge's status file is built from it. */
  ledTotal(): { leds: number; source: "configured" | "map" } | null {
    const map = this.fixture?.bundle.map;
    const mapLeds = map ? map.ledCount || map.leds?.length || 0 : 0;
    if (!this.hwLeds) return null;
    const ch = renderedChannels(this.hwLeds.channels, mapLeds, this.hwLeds.capacity);
    const leds = ch.reduce((n, c) => n + c.ledCount, 0);
    if (leds <= 0) return null;
    return { leds, source: ch.some((c) => c.ledCountSource === "configured") ? "configured" : "map" };
  }

  /** The running effect's id as far as this session knows it: the one it deployed,
   * else the one the last perf report named. */
  get knownEffect(): string | null {
    return this.current?.effectId || this.lastPerf?.r.effectId || null;
  }

  /** The latest performance numbers this session holds (no device round trip):
   * the last perf report (budget used, overruns, heap) and fps_state (rate, lag).
   * null when it has neither. `at` is Date.now() ms of the newest. */
  perfSnapshot(): {
    fps?: number;
    budget_used?: number;
    overruns?: number;
    lagging?: boolean;
    heap_free?: number;
    at: number;
  } | null {
    const p = this.lastPerf;
    const st = this.lastFps;
    if (!p && !st) return null;
    const out: { fps?: number; budget_used?: number; overruns?: number; lagging?: boolean; heap_free?: number; at: number } = {
      at: Math.max(p?.at ?? 0, st ? this.lastFpsWall : 0),
    };
    const fps = st?.lagging && st.achievedFps > 0 ? st.achievedFps : this.playerFps;
    if (fps > 0) out.fps = Math.round(fps * 10) / 10;
    if (p) {
      if (p.r.budgetCycles > 0) out.budget_used = +(p.r.frameCyclesMean / p.r.budgetCycles).toFixed(3);
      out.overruns = p.r.overruns;
      if (p.r.heapFree > 0) out.heap_free = p.r.heapFree;
    }
    if (st) out.lagging = st.lagging;
    return out;
  }

  /** Every fps_state the player pushes (set_fps replies, lagging changes); returns unsubscribe. */
  onFps(fn: (st: FpsStateMessage) => void): () => void {
    this.fpsSubs.add(fn);
    return () => this.fpsSubs.delete(fn);
  }

  /** Whether rollback() has an earlier effect to restore (else it turns the
   * effect off — which would also discard an effect this bridge didn't deploy). */
  get canRestorePrevious(): boolean {
    const p = this.previous;
    return p !== null && (Boolean(p.onDevice && this.decksUsable()) || Boolean(p.fxb));
  }

  /** Call a mutating method on behalf of the holder of `key` (the live mux). The
   * guard runs synchronously at each method's start, so `fn` must call the method
   * directly (not after an await). */
  asLive<T>(key: object, fn: () => T): T {
    const prev = this.liveKey;
    this.liveKey = key;
    try {
      return fn();
    } finally {
      this.liveKey = prev;
    }
  }

  /** Refuse a mutation while someone else holds the show lock. */
  private assertUnlocked(): void {
    const l = this.liveLock;
    if (l && l.key !== this.liveKey) {
      throw new ToolError(
        `${this.client.welcome?.deviceName || "this player"} is being performed live (Show Mode lock held by ` +
          `"${l.by}"); it can't be changed until they release it. Reads still work; ask the user.`,
      );
    }
  }

  /** Run `fn` after every earlier request on this session has settled. A request
   * whose tool call was cancelled meanwhile (its caller stopped or superseded it)
   * is dropped when its turn comes, never delivered late: behind a slow request
   * an old deploy could otherwise land long after the caller moved on (#447). */
  run<T>(fn: () => Promise<T>, quiet = false): Promise<T> {
    // quiet: background upkeep (the drift discipline's clock samples and epoch nudges,
    // timesync.ts) — serialized with the calls, but not activity: it never keeps an idle
    // session from being released (#444).
    if (!quiet) {
      this.inflight++;
      this.lastActivity = performance.now();
    }
    const cancelled = cancellation();
    const step = (): Promise<T> =>
      cancelled()
        ? Promise.reject(new ToolError("cancelled by the caller before it reached the player: nothing was sent"))
        : fn();
    const next = this.queue.then(step, step);
    this.queue = next.catch(() => undefined);
    const done = (): void => {
      if (quiet) return;
      this.inflight--;
      this.lastActivity = performance.now();
    };
    return next.then(
      (v) => {
        done();
        return v;
      },
      (e) => {
        done();
        throw this.mapError(e);
      },
    );
  }

  // -- idle release (#444) -----------------------------------------------------------

  /** Keep the Wi-Fi session open until the returned function is called (the live mux
   * holds it while an app is attached). */
  hold(why: string): () => void {
    const k = Symbol(why);
    this.holds.set(k, why);
    return () => {
      this.holds.delete(k);
      this.lastActivity = performance.now();
    };
  }

  /** Record the FX debugger's engine state (pause / step / resume replies): a held pause
   * keeps the session (releasing it would lapse the pause on the player). */
  noteFx<T extends { paused: boolean; holdRemainingMs: number }>(st: T): T {
    this.fxPausedUntil = st.paused ? performance.now() + Math.max(0, st.holdRemainingMs) : 0;
    return st;
  }

  /** Milliseconds since this session last sent anything or finished a call. */
  get idleMs(): number {
    return performance.now() - this.lastActivity;
  }

  /** Why the session must stay open now (null: it may be released when idle). */
  keepReason(): string | null {
    if (this.inflight > 0) return "a call in flight";
    if (this.streams.size > 0) return "a texture stream";
    if (this.liveLock) return "a live show lock";
    if (performance.now() < this.fxPausedUntil) return "an FX debugger pause";
    for (const why of this.holds.values()) return why;
    return null;
  }

  /** Let the socket go (idle release, or the player handed it to another client). The
   * session object keeps its state (deploy history, decks, fixture), so the next call
   * picks up where it left off after {@link resume}. */
  release(why: "idle" | "taken_over"): void {
    this.released = why;
    if (why === "idle") this.client.close();
  }

  /** Reopen a released socket (one TLS handshake, ~1 s on a C6). */
  async resume(): Promise<void> {
    if (!this.released) return;
    this.released = null;
    this.lastActivity = performance.now();
    await this.client.connect();
  }

  async connect() {
    return this.client.connect();
  }

  close(): void {
    for (const s of this.streams.values()) clearInterval(s.timer);
    this.streams.clear();
    this.client.close();
  }

  get welcome() {
    const w = this.client.welcome;
    if (!w) throw new ToolError("not connected to the player");
    return w;
  }

  get fwVersion(): string {
    return this.client.welcome?.fwVersion || "unknown";
  }

  features(): Set<string> {
    const w = this.client.welcome as unknown as { features?: string[] } | null;
    return new Set([...(w?.features ?? []), ...this.extraFeatures]);
  }

  has(f: Feature): boolean {
    return this.features().has(f);
  }

  private mapError(e: unknown): Error {
    // A mesh gateway's refusal: the mesh paths decide on its reason (meshDeploy.ts).
    if (e instanceof MeshSendRefused) return e;
    if (e instanceof ServerErrorReply) {
      const code = e.code;
      if (code === "unsupported" || code === "unsupported_effect") {
        return new ToolError(
          `the player's firmware (${this.fwVersion}) doesn't support this (${code}: ${e.message})`,
        );
      }
      if (code === "effect_too_large") {
        return new ToolError(`the effect is too large for the player (${e.message}); simplify it`);
      }
      if (code === "fxb_too_new") {
        return new ToolError(`the player's firmware (${this.fwVersion}) is too old for this effect: ${e.message}`);
      }
      if (code === "bad_fxb") {
        return new ToolError(`the player rejected the effect bytecode (${e.message})`);
      }
      return new ToolError(`player error ${code}: ${e.message}`);
    }
    return e instanceof Error ? e : new Error(String(e));
  }

  // -- resources ---------------------------------------------------------------

  async device(): Promise<Record<string, unknown>> {
    const w = this.welcome;
    let hw: HardwareConfigStateMessage | null = null;
    try {
      hw = await this.run(() => this.client.getHardwareConfig());
    } catch {
      hw = null; // older firmware: no hardware-config arm
    }
    // A channel count of 0 is "not configured", not "no LEDs": a map-sized
    // fixture renders the stored map's LEDs (#397). Only pull the map for that.
    const hwChannels = hw?.channels ?? [];
    let mapLeds = 0;
    if (hwChannels.length && hwChannels.every((c) => (c.ledCount | 0) <= 0)) {
      try {
        const m = (await this.mappingBundle()).map;
        mapLeds = m?.ledCount || m?.leds?.length || 0;
      } catch {
        mapLeds = 0; // no stored map
      }
    }
    return {
      name: w.deviceName,
      id: w.mac,
      firmware: { version: w.fwVersion, commit: w.fwGitCommit, dirty: w.fwGitDirty },
      board: hw?.board?.board ?? null,
      channels: renderedChannels(hwChannels, mapLeds, hw?.ledCapacity ?? 0),
      max_leds: hw?.board?.maxLeds ?? null,
      brightness: (w as unknown as { brightness?: number }).brightness ?? 1,
      features: [...this.features()].sort(),
    };
  }

  /** The stored map + topology (+ LED groups and the device's groups_hash, firmware
   * "led_groups"), pulled once in chunks and cached by map id. */
  async mappingBundle(refresh = false): Promise<PulledMappingBundle> {
    if (this.fixture && !refresh) return this.fixture.bundle;
    const bundle = await this.run(() => this.client.pullStoredMap());
    this.fixture = { mapId: bundle.map?.mapId ?? "", bundle };
    return bundle;
  }

  async fixtureSummary(): Promise<Record<string, unknown>> {
    return summarize(await this.mappingBundle());
  }

  async activeEffect(deck?: Deck): Promise<{
    effectId: string;
    uniforms: ManifestUniform[];
    current: Map<string, number[]>;
    textures: { index: number; width: number; height: number; elem: number }[];
    raw: EffectUniformsMessage;
  }> {
    const d = deck ?? this.liveDeck();
    let raw: EffectUniformsMessage;
    try {
      raw = await this.run(() => this.client.getEffectUniforms(undefined, d));
    } catch (e) {
      // Welcome said the crossfade sits on deck B but nothing runs there (stale
      // hydration): describe deck A instead, and remember it.
      if (d !== 1 || deck !== undefined || !(e instanceof ToolError && /no_effect/.test(e.message))) throw e;
      raw = await this.run(() => this.client.getEffectUniforms(undefined, 0));
      this.live = 0;
    }
    const uniforms = parseManifest(raw.manifest ?? new Uint8Array(0));
    // A mat3/mat4 arrives as consecutive ≤4-float slot chunks: reassemble.
    const current = currentByName(uniforms, raw.current ?? []);
    const textures = (raw as unknown as { textures?: { index: number; width: number; height: number; elem: number }[] })
      .textures ?? [];
    return { effectId: raw.effectId ?? "", uniforms, current, textures, raw };
  }

  async effectResource(): Promise<Record<string, unknown>> {
    const a = await this.activeEffect();
    const stored = this.has("list_effects")
      ? "TODO(list_effects): wire ListEffects once the device PR lands"
      : "the firmware can't list stored effects; only the active one is known";
    let keypoints: unknown = "the firmware doesn't store uniform keypoints";
    if (a.effectId && this.keypointsUsable()) {
      try {
        keypoints = (await this.listKeypoints()).keypoints;
      } catch (e) {
        keypoints = `unavailable: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    return {
      effect_id: a.effectId || null,
      ...(this.decksUsable() ? { deck: this.liveDeck() === 1 ? "B" : "A", crossfade: this.crossfadePosition() } : {}),
      uniforms: a.uniforms.map((u) => describe(u, a.current.get(u.name))),
      textures: a.textures,
      keypoints,
      stored_effects: stored,
    };
  }

  // -- uniform keypoints (docs/design/uniform-keypoints.md) ----------------------
  // Named looks of the active effect, stored ON the device (so the app and every
  // agent share them); the device blends between them in parameter space.

  /** Both ends can do keypoints: the firmware advertises them AND this bundle's
   * protocol carries the arms. */
  keypointsUsable(): boolean {
    return this.has("keypoints") && KEYPOINTS_IN_PROTO;
  }

  private requireKeypoints(): void {
    if (!this.has("keypoints")) {
      throw new ToolError(`the player's firmware (${this.fwVersion}) doesn't store uniform keypoints`);
    }
    if (!KEYPOINTS_IN_PROTO) throw new ToolError("this agent bundle predates uniform keypoints; update it");
  }

  // -- Wi-Fi rejoin policy (docs/design/wifi-rejoin-policy.md) --------------------
  // How the player rejoins its stored network. `force` is sent ONLY when the
  // caller set it: the firmware refuses manual/offline while a fresh update is
  // unconfirmed, and that refusal is reported, never silently overridden.

  private requireWifiPolicy(): void {
    if (!this.has("wifi_policy")) {
      throw new ToolError(`the player's firmware (${this.fwVersion}) has no configurable Wi-Fi rejoin policy`);
    }
    if (!WIFI_POLICY_IN_PROTO) throw new ToolError("this agent bundle predates the Wi-Fi rejoin policy; update it");
  }

  async getWifiPolicy(): Promise<Record<string, unknown>> {
    this.requireWifiPolicy();
    return DeviceSession.wifiView(await this.run(() => this.client.getWifiPolicy()));
  }

  async setWifiPolicy(req: WifiPolicyRequest): Promise<Record<string, unknown>> {
    this.requireWifiPolicy();
    const clean: WifiPolicyRequest = {};
    for (const k of ["mode", "scanCapS", "intervalS", "decayAfterH", "sparseIntervalS"] as const) {
      if (req[k] !== undefined) (clean as Record<string, unknown>)[k] = req[k];
    }
    if (req.rejoinNow === true) clean.rejoinNow = true;
    if (req.force === true) clean.force = true;
    return DeviceSession.wifiView(await this.run(() => this.client.setWifiPolicy(clean)));
  }

  private static wifiView(p: WifiPolicy): Record<string, unknown> {
    const out: Record<string, unknown> = {
      status: formatWifiStatus(p).replace(/^Wi-Fi: /, ""),
      mode: p.mode,
      state: p.state,
      ssid: p.ssid,
      radio_on: p.radioOn,
      scan_cap_s: p.scanCapS,
      interval_s: p.intervalS,
      decay_after_h: p.decayAfterH,
      sparse_interval_s: p.sparseIntervalS,
      next_scan_s: p.nextScanS,
      scans: p.scans,
      unseen_s: p.unseenS,
      decayed: p.decayed,
      ota_pending: p.otaPending,
    };
    if (p.refused) {
      out["refused"] = p.refused;
      out["applied"] = false;
      out["note"] =
        p.refused === "ota_pending"
          ? "NOT applied: a firmware update is installed but not yet confirmed. Keep the player online until " +
            "the update is confirmed, then retry. Only pass force=true if the user explicitly accepts going " +
            "manual/offline with an unconfirmed update."
          : `NOT applied: ${p.refused}`;
    } else if (p.otaPending) {
      out["note"] = OTA_PENDING_WARNING;
    }
    if (p.mode === "offline" && !p.refused) {
      out["offline_note"] =
        "Offline: the Wi-Fi radio is off (no scans, also after reboot); credentials are kept. This bridge " +
        "loses the player; switch it back to auto over Bluetooth (the app) or the wired console (`WIFI MODE auto`).";
    }
    return out;
  }

  // -- Board power (splanc.mini: the LED supply rail, port switches, PD input) ------
  // The board's ELECTRICAL power, not lamp power. 12 V on the rail destroys 5 V strips:
  // the tool layer demands the user's confirmation before asking for it.

  /** The device's retained log (feature "device_log"), the last `maxBytes` of it: as
   * deferred records formatted here when the player keeps them ("device_log_records";
   * strings from a local table, the release, or the player: logStrings.ts), else its text. */
  async readDeviceLog(maxBytes: number): Promise<Record<string, unknown>> {
    const records = ((this.client.welcome?.features as string[] | undefined) ?? []).includes("device_log_records");
    const part = records ? "DEVICE_LOG_RECORDS" : "DEVICE_LOG_TEXT";
    const get = async (offset: number) =>
      normalizeDeviceLog(
        await this.run(() => this.client.getDeviceLog({ part, offset: String(offset), maxBytes: 0, source: 0, node: 0 })),
      );
    const first = await get(0);
    if (first.error) throw new ToolError(`device log: ${first.error}`);
    let off = Math.max(first.start, first.end - maxBytes);
    const chunks: Uint8Array[] = [];
    let build = first.build;
    for (let i = 0; i < 128 && off < first.end; i++) {
      const page = await get(off);
      chunks.push(page.data);
      if (page.build.length) build = page.build;
      if (page.next <= off) break;
      off = page.next;
    }
    const data = new Uint8Array(Buffer.concat(chunks.map((c) => Buffer.from(c))));
    if (!records) return { start: first.start, end: first.end, text: new TextDecoder().decode(data) };
    const key = buildKey(build);
    const { client, source } = await stringsFor(key, this.fwVersion, {
      getLogStrings: (offs: number[], t?: number) => this.run(() => this.client.getLogStrings(offs, t)),
    });
    const text = await decodeLogRecords(data, build, client);
    return { start: first.start, end: first.end, format: "records", build: key, strings_from: source, text };
  }

  async getBoardPower(): Promise<Record<string, unknown>> {
    if (!BOARD_POWER_IN_PROTO) throw new ToolError("this agent bundle predates board power; update it");
    return DeviceSession.boardPowerView(await this.run(() => this.client.getBoardPower()));
  }

  async setBoardPower(req: {
    ledSupplyMv?: number | undefined;
    portEnableMask?: number | undefined;
    qwiicPower?: boolean | undefined;
    clearFaults?: boolean | undefined;
  }): Promise<Record<string, unknown>> {
    if (!BOARD_POWER_IN_PROTO) throw new ToolError("this agent bundle predates board power; update it");
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(req)) if (v !== undefined) clean[k] = v;
    return DeviceSession.boardPowerView(await this.run(() => this.client.setBoardPower(clean)));
  }

  private static boardPowerView(p: Partial<BoardPowerStateMessage>): Record<string, unknown> {
    if (!p.supported) {
      return { supported: false, note: "this board has no switchable power (only splanc.mini does)", refused: p.refused || undefined };
    }
    const n = (v: number | undefined) => v ?? 0;
    const out: Record<string, unknown> = {
      supported: true,
      led_supply_v: n(p.ledSupplyMv) / 1000,
      led_supply_driven_v: n(p.ledSupplyDrivenMv) / 1000,
      rail: { state: p.railState || "boot", fault: p.railFault || "", mv: n(p.railMv), ma: n(p.railMa) },
      ports: (p.ports ?? []).map((q, i) => ({
        port: i,
        enabled_by_user: q.enabledByUser ?? false,
        state: q.state || "off",
        en: q.en ?? false,
        mv: n(q.mv),
        ma: n(q.ma),
        trips: n(q.trips),
      })),
      input: p.pd
        ? { pd: true, contract_mv: n(p.contractMv), contract_ma: n(p.contractMa) }
        : { pd: false, assumed_mv: n(p.contractMv), assumed_ma: n(p.contractMa) },
      budget: { total_ma: n(p.budgetMa), per_port_ma: n(p.budgetPortMa), limiter_scale: n(p.limitQ8) / 256 },
      qwiic: { power: p.qwiicPower ?? false, mv: n(p.qwiicMv), ma: n(p.qwiicMa) },
      temperature_c: n(p.tempMdeg) / 1000,
      i2c_errors: n(p.i2cErrors),
    };
    if (p.failsafe) {
      out["failsafe"] =
        "this boot started at 5 V: the last switch to 12 V reset the board (the supply sagged during the " +
        "switch); set 12 V again to retry";
    }
    if (p.refused) {
      out["refused"] = p.refused;
      out["applied"] = false;
      out["note"] = `NOT applied: ${p.refused}`;
    }
    return out;
  }

  // -- Lamp power (docs/design/lamp-power.md; the "power" feature) ----------------
  // On / off (off = LEDs dark, the effect paused, the network up), the ON / OFF
  // transitions and the lid's touch sensor. The device pushes power_state on every
  // change; the tools read it on demand.

  private requirePower(): void {
    if (!this.has("power")) {
      throw new ToolError(
        `the player's firmware (${this.fwVersion}) is too old for power on/off and transitions; update it ` +
          "(update_firmware) — until then set_brightness 0 is the closest to off",
      );
    }
    if (!POWER_IN_PROTO) throw new ToolError("this agent bundle predates lamp power; update it");
  }

  private requireClock(): void {
    if (!this.has("wall_clock")) {
      throw new ToolError(
        `the player's firmware (${this.fwVersion}) has no wall clock; update it (update_firmware)`,
      );
    }
    if (!CLOCK_IN_PROTO) throw new ToolError("this agent bundle predates the wall clock; update it");
  }

  /** The lamp's wall clock (get_clock). */
  async getClock(): Promise<Record<string, unknown>> {
    this.requireClock();
    return clockView(await this.run(() => this.client.getClock()));
  }

  /** Set the lamp's clock (set_clock): `time` (ISO 8601 with its zone) replaces it as an
   * explicit set; without it the bridge's own UTC is pushed. `tz` (an IANA name or a
   * POSIX rule) sets the zone; without it the bridge host's zone is sent. */
  async setClock(opts: {
    time?: string;
    tz?: string;
    networkTime?: boolean;
    ntpServers?: string[];
    writeRtc?: boolean;
    rtcChip?: RtcChip;
    rtcAddr?: number;
  }): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    this.requireClock();
    const ntpAsked = opts.networkTime !== undefined || opts.ntpServers !== undefined;
    const rtcCfgAsked = opts.rtcChip !== undefined || opts.rtcAddr !== undefined;
    if (ntpAsked && !this.has("sntp")) {
      throw new ToolError(`the player's firmware (${this.fwVersion}) has no network time; update it (update_firmware)`);
    }
    if ((opts.writeRtc || rtcCfgAsked) && !this.has("rtc")) {
      throw new ToolError(`the player's firmware (${this.fwVersion}) has no hardware-clock support; update it`);
    }
    if (ntpAsked || rtcCfgAsked) {
      // The configuration first (an RTC chip is re-detected at once), then the time, so a
      // fresh chip can be written.
      const st = await this.run(() =>
        this.client.setClockConfig({
          ...(opts.networkTime !== undefined ? { ntpEnabled: opts.networkTime } : {}),
          ...(opts.ntpServers !== undefined ? { ntpServers: opts.ntpServers, replaceNtpServers: true } : {}),
          ...(ntpAsked ? { syncNow: true } : {}),
          ...(opts.rtcChip !== undefined ? { rtcChip: rtcChipName(opts.rtcChip) } : {}),
          ...(opts.rtcAddr !== undefined ? { rtcAddr: opts.rtcAddr } : {}),
        }),
      );
      if (st.lastSet === "bad_server") {
        throw new ToolError("a time server must be a host name or an IPv4 address");
      }
      // Only the network-time settings were asked for: done.
      if (!rtcCfgAsked && !opts.writeRtc && opts.time === undefined && opts.tz === undefined) return clockView(st);
      if (rtcCfgAsked) await new Promise((r) => setTimeout(r, 100));
    }
    let zone;
    let at: number | undefined;
    try {
      zone = opts.tz !== undefined ? zoneFromInput(opts.tz) : hostPosixTz();
      if (opts.time !== undefined) at = timeFromInput(opts.time);
    } catch (e) {
      throw new ToolError(e instanceof Error ? e.message : String(e));
    }
    const t0 = Date.now();
    const st: ClockState | null = await this.run(() =>
      pushWallClock(this.client, {
        pushedBy: at !== undefined ? "manual" : "bridge",
        zone,
        ...(opts.writeRtc ? { writeRtc: true } : {}),
        // An explicit time is "now is T": carried forward from when it was asked for.
        ...(at !== undefined ? { utcNow: () => at! + (Date.now() - t0) } : {}),
      }),
    );
    if (!st) throw new ToolError("the player didn't answer the clock request");
    const view = clockView(st);
    if (st.lastSet === "not_better") {
      view["note"] = "the lamp kept its time: it already has a more certain one (only the zone was applied)";
    } else if (st.lastSet === "locked") {
      view["note"] = "a kiosk session may only set an unset clock";
    }
    return view;
  }

  // -- wall-clock schedules (docs/design/schedule.md; the "schedule" feature) -------------

  private requireSchedule(): void {
    if (!this.has("schedule")) {
      throw new ToolError(
        `the player's firmware (${this.fwVersion}) has no schedules; update it (update_firmware)`,
      );
    }
    if (!SCHEDULE_IN_PROTO) throw new ToolError("this agent bundle predates schedules; update it");
  }

  private async readRules(): Promise<{ st: ScheduleState; clock: ClockState | null }> {
    const st = await this.run(() => readSchedule(this.client));
    const clock = this.has("wall_clock") ? await this.run(() => this.client.getClock()).catch(() => null) : null;
    return { st, clock };
  }

  /** The lamp's rules, its next fire and its clock (list_schedules). */
  async listSchedules(): Promise<Record<string, unknown>> {
    this.requireSchedule();
    const { st, clock } = await this.readRules();
    const view = scheduleView(st, clock);
    // What an effect rule can name (the lamp's effect store).
    if (this.has("effect_store")) {
      try {
        const l = await this.run(() => this.client.listStoredEffects());
        view["stored_effects"] = (l.effects ?? []).map((e) => ({ effect_id: e.effectId, name: e.name ?? "" }));
      } catch {
        // best effort
      }
    }
    return view;
  }

  /**
   * Add or replace rules (set_schedule). A rule without an id gets a free one. A rule
   * whose id is already on the lamp, or `replace` (drop every rule first), changes the
   * user's schedule: refused unless `overwrite` (the agent asks the user first).
   */
  async setSchedules(
    rules: ScheduleRule[],
    opts: {
      replace?: boolean;
      overwrite?: boolean;
      /** Effects to compile and store on the lamp first (an effect rule's library_id / source). */
      stores?: { effectId: string; name: string; source: string }[];
    } = {},
  ): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    this.requireSchedule();
    const { st: before } = await this.readRules();
    const hit = opts.replace ? before.rules : overwrites(before.rules, rules);
    if (hit.length > 0 && !opts.overwrite) {
      throw new ToolError(
        `this would ${opts.replace ? "replace" : "overwrite"} ${hit.length} existing rule(s): ` +
          hit.map((r) => `#${r.id} "${ruleView(r)["summary"] as string}"`).join("; ") +
          ". Ask the user, then call again with overwrite: true (or leave id out to add a new rule).",
      );
    }
    // A loop's start + stop ("until") share a block no rule on the lamp uses (-1 = pick).
    if (rules.some((r) => r.block === -1)) {
      const block = freeBlock(opts.replace ? [] : before.rules);
      rules = rules.map((r) => (r.block === -1 ? { ...r, block } : r));
    }
    if (rules.some((r) => r.action?.kind === "loop")) this.requireLoops();
    if (rules.some((r) => r.action?.kind === "scene") && !this.features().has("mesh_scenes")) {
      throw new ToolError(`the player's firmware (${this.fwVersion}) has no scenes (it needs mesh_scenes); update it (update_firmware)`);
    }
    const all = assignIds(opts.replace ? [] : before.rules, rules);
    if (!opts.replace && before.capacity > 0) {
      const kept = before.rules.filter((r) => !all.some((n) => n.id === r.id)).length;
      if (kept + all.length > before.capacity) {
        throw new ToolError(`the lamp holds ${before.capacity} rules and has ${before.count}; delete some first`);
      }
    }
    for (const e of opts.stores ?? []) {
      if (!this.has("effect_store")) {
        throw new ToolError(`the player's firmware (${this.fwVersion}) can't store effects; update it (update_firmware)`);
      }
      const c = await this.compile(e.source);
      if (!c.ok) {
        throw new ToolError(
          `${e.effectId} doesn't compile:\n${c.diagnostics.map((x) => `${x.line}:${x.col}: ${x.msg}`).join("\n")}`,
        );
      }
      await this.linkGroups(c.fxb);
      await this.run(() => this.client.storeEffect(e.effectId, e.name, c.fxb));
    }
    // <= 4 rules per frame: a replace sends the first frame with replace_all, then upserts.
    const frames: ScheduleRule[][] = [];
    for (let i = 0; i < all.length; i += RULES_PER_FRAME) frames.push(all.slice(i, i + RULES_PER_FRAME));
    if (frames.length === 0 && opts.replace) frames.push([]);
    for (const [i, f] of frames.entries()) {
      const r = await this.run(() =>
        this.client.setSchedule({ rules: f.map(ruleToWire), ...(opts.replace && i === 0 ? { replaceAll: true } : {}) }),
      );
      const why = scheduleResultError(r.result);
      if (why) throw new ToolError(why);
    }
    const { st, clock } = await this.readRules();
    const view = scheduleView(st, clock);
    view["saved"] = all.map((r) => r.id);
    if (all.some((r) => r.when !== "time") && !st.hasLocation) {
      view["warning"] =
        "this lamp has no location, so its sunrise/sunset rules won't fire: open the Splanc app's Schedule screen " +
        "once to send the phone's (rounded) location";
    }
    return view;
  }

  /** Delete one rule or all (delete_schedule); refused unless `confirmed` (ask the user first). */
  async deleteSchedules(opts: { id?: number; all?: boolean; confirmed?: boolean }): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    this.requireSchedule();
    if (!opts.all && !opts.id) throw new ToolError("give id (from list_schedules) or all: true");
    if (!opts.confirmed) {
      const { st } = await this.readRules();
      const hit = opts.all ? st.rules : st.rules.filter((r) => r.id === opts.id);
      if (hit.length === 0) throw new ToolError(opts.all ? "the lamp has no rules" : `no rule #${opts.id} on the lamp`);
      throw new ToolError(
        `this deletes ${hit.map((r) => `#${r.id} "${ruleView(r)["summary"] as string}"`).join("; ")}. ` +
          "Ask the user, then call again with confirmed: true.",
      );
    }
    const r = await this.run(() =>
      this.client.deleteSchedule(opts.all ? { all: true } : { id: opts.id! }),
    );
    const why = scheduleResultError(r.result);
    if (why) throw new ToolError(why);
    const { st, clock } = await this.readRules();
    return scheduleView(st, clock);
  }

  // -- the effect store and loops (docs/design/loop-mode.md; "effect_store", "loop") ----

  private requireStore(): void {
    if (!this.has("effect_store")) {
      throw new ToolError(`the player's firmware (${this.fwVersion}) has no effect store; update it (update_firmware)`);
    }
  }

  private requireLoops(): void {
    if (!this.has("loop")) {
      throw new ToolError(`the player's firmware (${this.fwVersion}) has no loops; update it (update_firmware)`);
    }
  }

  /** The lamp's stored effects: ids, names, sizes, uniforms and capacity (list_stored_effects). */
  async listStoredEffectsView(): Promise<Record<string, unknown>> {
    this.requireStore();
    const l = await this.run(() => this.client.listStoredEffects());
    const raw = l as unknown as {
      effects?: { effectId?: string; name?: string; size?: number; uniforms?: string[]; uniformNames?: string[] }[];
      capacity?: number;
    };
    const effects = (raw.effects ?? []).map((e) => ({
      effect_id: e.effectId ?? "",
      name: e.name ?? "",
      ...(e.size !== undefined ? { size_bytes: e.size } : {}),
      uniforms: e.uniforms ?? e.uniformNames ?? [],
    }));
    const capacity = raw.capacity ?? 16;
    return { effects, used: effects.length, capacity, free: Math.max(0, capacity - effects.length) };
  }

  /** Store effects (compiled here) on the lamp first: a loop entry's library_id / source. */
  private async storeSources(stores: readonly { effectId: string; name: string; source: string }[]): Promise<void> {
    for (const e of stores) {
      this.requireStore();
      const c = await this.compile(e.source);
      if (!c.ok) {
        throw new ToolError(
          `${e.effectId} doesn't compile:\n${c.diagnostics.map((x) => `${x.line}:${x.col}: ${x.msg}`).join("\n")}`,
        );
      }
      await this.run(() => this.client.storeEffect(e.effectId, e.name, c.fxb));
    }
  }

  private async readLoops(): Promise<{ st: LoopState; loops: Loop[] }> {
    const st = await this.run(() => this.client.getLoops(0, 0));
    const loops: Loop[] = [];
    for (const s of st.loops) {
      const l = await this.run(() => readLoop(this.client, s.id));
      if (l) loops.push(l);
    }
    return { st, loops };
  }

  /** The lamp's loops with their entries, the run and missing effects (list_loops). */
  async listLoops(): Promise<Record<string, unknown>> {
    this.requireLoops();
    const { st, loops } = await this.readLoops();
    return loopsView(st, loops);
  }

  /**
   * Add or change a loop (set_loop). Changing a loop the lamp already has is the user's
   * playlist: refused unless `overwrite` (the agent asks first). Effects given as
   * library_id / source are stored first.
   */
  async setLoop(
    input: LoopInput,
    opts: { overwrite?: boolean; ids: string[]; stores?: { effectId: string; name: string; source: string }[] },
  ): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    this.requireLoops();
    const st = await this.run(() => this.client.getLoops(0, 0));
    const id = pickLoopId(input.id, st.loops.map((l) => l.id));
    if (id === 0) throw new ToolError(`the lamp already holds ${st.capacity} loops; delete one first`);
    const hit = loopOverwrites(st.loops, id);
    if (hit.length > 0 && !opts.overwrite) {
      throw new ToolError(
        `this would change loop #${id} "${hit[0]!.name}" on the lamp. Ask the user, then call again with ` +
          "overwrite: true (or leave id out to add a new loop).",
      );
    }
    let loop: Loop;
    try {
      loop = loopFromInput(input, id, opts.ids);
    } catch (e) {
      throw new ToolError(e instanceof Error ? e.message : String(e));
    }
    await this.storeSources(opts.stores ?? []);
    try {
      await this.run(() => saveLoop(this.client, loop));
    } catch (e) {
      throw new ToolError(e instanceof Error ? e.message : String(e));
    }
    const after = await this.readLoops();
    const view = loopsView(after.st, after.loops);
    view["saved"] = id;
    return view;
  }

  /** Delete a loop (delete_loop); refused unless `confirmed` (ask the user first). */
  async deleteLoop(opts: { id: number; confirmed?: boolean }): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    this.requireLoops();
    const st = await this.run(() => this.client.getLoops(0, 0));
    const hit = st.loops.find((l) => l.id === opts.id);
    if (!hit) throw new ToolError(`no loop #${opts.id} on the lamp`);
    if (!opts.confirmed) {
      throw new ToolError(
        `this deletes loop #${hit.id} "${hit.name}"${st.now.loopId === hit.id ? " (it is playing now)" : ""}. ` +
          "Ask the user, then call again with confirmed: true.",
      );
    }
    const r = await this.run(() => this.client.deleteLoop({ id: opts.id }));
    const why = loopResultError(r.result);
    if (why) throw new ToolError(why);
    const after = await this.readLoops();
    return loopsView(after.st, after.loops);
  }

  /** Play / stop / skip / pause / resume a loop (play_loop). `anchorUnixMs`: the shared
   * start (one value for every lamp, so they show the same entry together). */
  async playLoop(action: LoopAction, opts: { loopId?: number; anchorUnixMs?: number; crossfadeMs?: number }): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    this.requireLoops();
    if (action === "play" && !opts.loopId) throw new ToolError("play needs loop_id (list_loops)");
    const r = await this.run(() =>
      this.client.loopControl(
        loopControlMessage(action, {
          ...(opts.loopId ? { loopId: opts.loopId } : {}),
          ...(action === "play" && opts.anchorUnixMs !== undefined ? { anchorUnixMs: opts.anchorUnixMs } : {}),
          ...(opts.crossfadeMs ? { crossfadeMs: opts.crossfadeMs } : {}),
        }),
      ),
    );
    const why = loopResultError(r.result);
    if (why) throw new ToolError(why);
    const name = r.loops.find((l) => l.id === r.now.loopId)?.name;
    return nowView(r.now, name);
  }

  /** When the last schedule hold was sent (performance.now), or null when none is held. */
  private scheduleHeldAt: number | null = null;

  /**
   * D-567: keep the lamp's rules from firing while a live show holds it (the bridge's
   * Show Mode lock). Called on every lock sync (LiveMux poll, ~2 s): while `held`, a
   * set_schedule{hold_s} lease of SCHEDULE_HOLD_S is renewed every SCHEDULE_RENEW_MS;
   * when the lock goes, release_hold ends it at once. Quiet (not activity), best effort.
   */
  syncScheduleHold(held: boolean, now = performance.now()): void {
    if (!this.has("schedule") || !SCHEDULE_IN_PROTO || !this.client.isConnected) {
      if (!held) this.scheduleHeldAt = null;
      return;
    }
    if (held) {
      if (this.scheduleHeldAt !== null && now - this.scheduleHeldAt < SCHEDULE_RENEW_MS) return;
      this.scheduleHeldAt = now;
      void this.run(() => this.client.setSchedule({ holdS: SCHEDULE_HOLD_S }), true).catch(() => {
        this.scheduleHeldAt = null;
      });
    } else if (this.scheduleHeldAt !== null) {
      this.scheduleHeldAt = null;
      void this.run(() => this.client.setSchedule({ releaseHold: true }), true).catch(() => undefined);
    }
  }

  /**
   * Keep a Show-Mode-locked lamp's one Wi-Fi session busy (the bridge, every
   * {@link LOCK_KEEPALIVE_MS} of silence). The firmware hands a session that sent no
   * client message for 15 s to a newcomer, and a time_sync_ping heartbeat doesn't count
   * (firmware session_takeover.h counts_as_activity), so a quiet show lamp would be
   * taken by the next phone. A get_status is a real, idempotent request that every
   * firmware answers and that counts as activity. Bounded: a lost answer never
   * blocks the session's queue.
   */
  async keepBusy(timeoutMs = 3000): Promise<void> {
    const c = this.client as unknown as { request(m: unknown, t: string, ms?: number): Promise<unknown> };
    await this.run(() => c.request({ type: "get_status" }, "status", timeoutMs));
  }

  async getPower(): Promise<Record<string, unknown>> {
    this.requirePower();
    return powerView(await this.run(() => this.client.getPower()));
  }

  /** Bind a pool trigger (a driver's `export trigger`) to power: each firing
   * toggles the lamp. "" unbinds. */
  async wireTrigger(trigger: string): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    this.requirePower();
    if (trigger !== "" && !/^[A-Za-z_][A-Za-z0-9_]{0,23}$/.test(trigger)) {
      throw new ToolError("a trigger name is an identifier (letters, digits, _), at most 24 characters");
    }
    return powerView(await this.run(() => this.client.setPowerConfig({ toggleTrigger: trigger })));
  }

  /** Wire a capacitive touch module (TTP223) up: generate its driver from the
   * shared template, compile + load it (it replaces any other driver), and bind
   * its trigger to power unless `bindPower` is false. */
  async setupTouchSensor(cfg: {
    gpio: number;
    activeLow?: boolean | undefined;
    mode?: "momentary" | "toggle" | undefined;
    exportName?: string | undefined;
    bindPower?: boolean | undefined;
  }): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    this.requireDrivers();
    const bind = cfg.bindPower !== false;
    if (bind) this.requirePower();
    const exportName = triggerName(cfg.exportName);
    if (cfg.exportName !== undefined && exportName !== cfg.exportName.trim()) {
      throw new ToolError("export_name must be an identifier (letters, digits, _), at most 24 characters");
    }
    const tc: TouchDriverConfig = {
      gpio: cfg.gpio,
      activeLow: cfg.activeLow === true,
      mode: cfg.mode === "toggle" ? TOUCH_MODE_TOGGLE : TOUCH_MODE_MOMENTARY,
      exportName,
    };
    const err = touchConfigError(tc);
    if (err) throw new ToolError(`touch sensor: ${err}`);
    // One driver runs at a time: note what this one replaces (e.g. an IMU driver).
    let replaced: string[] | null = null;
    try {
      const before = await this.rpc<DriverStateReply>({ type: "get_driver_state" }, "driver_state");
      if (before.running) {
        const names = (before.exports ?? []).map((e) => e.name);
        if (!names.includes(exportName)) replaced = names;
      }
    } catch {
      /* best effort: the load below reports real errors */
    }
    const driver = await this.deployDriver(touchDriverSource(tc), TOUCH_POLL_MS, false);
    const out: Record<string, unknown> = {
      wiring: `module VCC -> 3V3 (not 5 V), GND -> GND, I/O -> GPIO ${cfg.gpio}`,
      trigger: exportName,
      polarity: tc.activeLow ? "active-low" : "active-high",
      mode: cfg.mode ?? "momentary",
      driver,
    };
    if (replaced) {
      out["warning"] =
        `replaced the previously loaded sensor driver (exports: ${replaced.join(", ") || "none"}); ` +
        "only one driver runs at a time";
    }
    out["note"] = "don't touch the lid for about a second after the lamp powers up (the module recalibrates)";
    if (bind) out["power"] = await this.wireTrigger(exportName);
    out["effects_note"] =
      `effects can react too: declare \`uniform trigger ${exportName};\` and test \`fired(${exportName})\` in update()`;
    return out;
  }

  async setPower(req: { on?: boolean; toggle?: boolean; instant?: boolean; durationS?: number }): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    this.requirePower();
    if (req.toggle !== true && req.on === undefined) throw new ToolError("pass on: true / false, or toggle: true");
    const msg: { on?: boolean; toggle?: boolean; instant?: boolean; durationMs?: number } = {};
    if (req.toggle === true) msg.toggle = true;
    else msg.on = req.on === true;
    if (req.instant === true) msg.instant = true;
    if (req.durationS !== undefined) msg.durationMs = durationMs(req.durationS);
    return powerView(await this.run(() => this.client.setPower(msg)));
  }

  /** A keypoint's by-name values for the effect stored under `effectId` (the
   * device keeps keypoints per effect id, loaded or not). */
  async keypointValues(name: string, effectId: string): Promise<Record<string, number | number[]>> {
    this.requireKeypoints();
    const r = await this.rpc<KeypointReply>({ type: "get_keypoint", name, effectId, deck: 0 }, "keypoint");
    const values: Record<string, number | number[]> = {};
    for (const v of r.values ?? []) values[v.uniform] = v.value.length === 1 ? v.value[0]! : v.value;
    return values;
  }

  /** Configure the ON / OFF transitions (and the boot behaviour). An effect
   * transition's .fxb is stored on the device first (SubmitEffect.power_slot),
   * then the config is sent. `clear` forgets the stored effects. */
  async setTransitions(cfg: {
    on?: TransitionSpec | undefined;
    off?: TransitionSpec | undefined;
    boot?: PowerBoot | undefined;
    clear?: "on" | "off" | "both" | undefined;
  }): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    this.requirePower();
    if (!cfg.on && !cfg.off && cfg.boot === undefined && cfg.clear === undefined) {
      throw new ToolError("give on and/or off (a transition), boot, or clear");
    }
    const stored: Record<string, string> = {};
    for (const [dir, slot] of [["on", 1], ["off", 2]] as const) {
      const spec = cfg[dir];
      if (!spec?.effect) continue;
      if ((spec.uniforms?.length ?? 0) > MAX_TRANSITION_UNIFORMS) {
        throw new ToolError(`at most ${MAX_TRANSITION_UNIFORMS} uniform values per transition (got ${spec.uniforms!.length})`);
      }
      await this.linkGroups(spec.effect.fxb);
      await this.run(() => this.client.storeTransitionEffect(slot, spec.effect!.effectId, spec.effect!.fxb));
      stored[dir] = spec.effect.effectId;
    }
    const msg: Omit<SetPowerConfigMessage, "type"> = {};
    if (cfg.boot !== undefined) msg.boot = bootWire(cfg.boot);
    if (cfg.on) msg.onTransition = wireTransition(cfg.on);
    if (cfg.off) msg.offTransition = wireTransition(cfg.off);
    if (cfg.clear) msg.clearEffects = cfg.clear === "on" ? 1 : cfg.clear === "off" ? 2 : 3;
    const p = await this.run(() => this.client.setPowerConfig(msg));
    const out = powerView(p);
    if (Object.keys(stored).length) out["stored_effects"] = stored;
    return out;
  }

  // -- motion sensor (docs/design/sensor-core.md) ---------------------------------
  // The on-board IMU (MPU-6050 family on I2C), fused on the device. Values are
  // also bound by name into effect uniforms (imu_quat, imu_gravity, ...).

  private requireSensors(): void {
    if (!this.has("sensors")) {
      throw new ToolError(`the player's firmware (${this.fwVersion}) has no sensor core`);
    }
    if (!SENSORS_IN_PROTO) throw new ToolError("this agent bundle predates the sensor core; update it");
  }

  /** One get_sensors, shaped for an agent: status, part, and (when running) the
   * fused orientation as degrees as well as the raw protocol vectors. */
  async readSensors(): Promise<Record<string, unknown>> {
    this.requireSensors();
    return DeviceSession.sensorView(await this.rpc<SensorStateReply>({ type: "get_sensors" }, "sensor_state"));
  }

  /** Record `seconds` of the microphone's raw samples (as the analyser hears them: mono,
   * 16 kHz after the front end) to a WAV file at `path`. Gaps (samples the link lost)
   * are zero-filled and reported. Ends this session's other telemetry pushes. */
  async recordAudio(seconds: number, path: string): Promise<Record<string, unknown>> {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const { dirname } = await import("node:path");
    let rate = 16000;
    let asm: PcmAssembler | null = null;
    // The device's actual sample rate: samples per wall second between the first and last push.
    let firstAt = 0;
    let firstIdx = 0;
    let lastAt = 0;
    let lastEnd = 0;
    let finish: () => void = () => {};
    const done = new Promise<void>((r) => (finish = r));
    // The beat node's views alongside (path.jsonl), and where the audio sits in mesh time.
    const beats: string[] = [];
    let firstMesh: number | null = null;
    const t0rx = performance.now();
    const off = this.client.onTelemetry({
      beat: (m) => {
        const { type: _t, ...body } = m;
        beats.push(JSON.stringify({ rx: Math.round(performance.now() - t0rx), ...body }));
      },
      pcm: (p) => {
        if (firstMesh === null && p.tMeshUs !== null) firstMesh = p.tMeshUs;
        if (!asm) {
          rate = p.rateHz;
          asm = new PcmAssembler(Math.round(seconds * rate));
        }
        const now = performance.now();
        if (firstAt === 0) {
          firstAt = now;
          firstIdx = p.first + p.samples.length;
        }
        lastAt = now;
        lastEnd = p.first + p.samples.length;
        asm.push(p.first, p.samples);
        if (asm.done) finish();
      },
    });
    const t0 = Date.now();
    try {
      const g = await this.client.subscribeTelemetry({ pcm: true, beatHz: 5 });
      if (!g.pcm) throw new Error("this player can't stream raw audio (no microphone, too little free memory, or older firmware)");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((r) => (timer = setTimeout(r, seconds * 1000 + 10_000)));
      await Promise.race([done, timeout]);
      clearTimeout(timer);
    } finally {
      off();
      await this.client.subscribeTelemetry({}).catch(() => undefined);
    }
    const a = asm as PcmAssembler | null;
    if (!a || a.next === 0) throw new Error("no audio arrived");
    const got = a.buf.subarray(0, a.next);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, encodeWav(got, rate));
    const beatsPath = path.replace(/\.wav$/i, "") + ".jsonl";
    if (beats.length > 0) writeFileSync(beatsPath, beats.join("\n") + "\n");
    let peak = 0;
    let sq = 0;
    for (const v of got) {
      peak = Math.max(peak, Math.abs(v));
      sq += v * v;
    }
    const db = (x: number): number => Math.round(20 * Math.log10(Math.max(x, 1e-9) / 32768) * 10) / 10;
    return {
      path,
      ...(beats.length > 0 ? { beat_views: beats.length, beat_path: beatsPath } : { beat_views: 0 }),
      first_sample_mesh_us: firstMesh,
      rate_hz: rate,
      seconds: Math.round((a.next / rate) * 100) / 100,
      complete: a.done,
      gaps: a.gaps,
      lost_samples: a.lost,
      rms_dbfs: db(Math.sqrt(sq / got.length)),
      peak_dbfs: db(peak),
      wall_s: Math.round((Date.now() - t0) / 100) / 10,
      // Samples the device produced per wall-clock second (vs rate_hz): a wrong I2S clock.
      measured_rate_hz: lastAt > firstAt + 500 ? Math.round(((lastEnd - firstIdx) / (lastAt - firstAt)) * 1000) : null,
    };
  }

  /** `samples` readings `intervalMs` apart (a short time series: what an agent
   * can do with request/reply; the firmware has no push subscription yet). */
  async readSensorSeries(samples: number, intervalMs: number): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    const t0 = Date.now();
    for (let i = 0; i < samples; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, intervalMs));
      out.push({ t_ms: Date.now() - t0, ...(await this.readSensors()) });
    }
    return out;
  }

  /** Run a calibration action and wait (up to ~1.5 s) for the device's sensor
   * task to apply it. */
  async calibrateSensors(action: "gyro_bias" | "level" | "reset"): Promise<Record<string, unknown>> {
    this.requireSensors();
    const names = { gyro_bias: "ACTION_GYRO_BIAS", level: "ACTION_LEVEL", reset: "ACTION_RESET" } as const;
    const before = await this.rpc<SensorStateReply>({ type: "calibrate_sensors", action: names[action] }, "sensor_state");
    const seq0 = before.calibrationSeq ?? 0;
    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const s = await this.rpc<SensorStateReply>({ type: "get_sensors" }, "sensor_state");
      if ((s.calibrationSeq ?? 0) !== seq0) {
        return { action, result: s.calibrationResult || "ok", state: DeviceSession.sensorView(s) };
      }
    }
    throw new ToolError("the device didn't apply the calibration (is a sensor running?)");
  }

  private static sensorView(r: SensorStateReply): Record<string, unknown> {
    const status = (r.status ?? "SENSOR_STATUS_UNSPECIFIED").replace("SENSOR_STATUS_", "").toLowerCase();
    const out: Record<string, unknown> = { status };
    if (r.part) out["part"] = r.part;
    if (r.i2cAddress) out["i2c_address"] = `0x${r.i2cAddress.toString(16)}`;
    if (r.whoAmI || status === "unknown_device") out["who_am_i"] = `0x${(r.whoAmI ?? 0).toString(16)}`;
    out["pins"] = { sda: r.sdaGpio ?? -1, scl: r.sclGpio ?? -1, int: r.intGpio ?? -1 };
    // IMU -> fixture calibration (sensor-core.md §7): set by the app's
    // post-mapping step / "Calibrate IMU"; an agent can only `level`.
    if (r.mountExtrinsic || (r.mountPoses ?? 0) > 0) {
      out["imu_calibration"] = {
        extrinsic: r.mountExtrinsic ?? false,
        yaw_resolved: r.mountYawResolved ?? false,
        poses: r.mountPoses ?? 0,
        residual_deg: Math.round((r.mountResidualDeg ?? 0) * 100) / 100,
      };
    }
    if (status !== "running") return out;
    const q = r.quat ?? [1, 0, 0, 0];
    const [w, x, y, z] = [q[0] ?? 1, q[1] ?? 0, q[2] ?? 0, q[3] ?? 0];
    const deg = (a: number) => Math.round((a * 1800) / Math.PI) / 10;
    const g = r.gravity ?? [0, 0, -1];
    const round = (v: number[] | undefined, k = 1000) => (v ?? []).map((n) => Math.round(n * k) / k);
    Object.assign(out, {
      euler_deg: {
        roll: deg(Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y))),
        pitch: deg(Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x))))),
        yaw: deg(Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))),
      },
      tilt_deg: deg(Math.acos(Math.max(-1, Math.min(1, -(g[2] ?? -1))))),
      quat_wxyz: round(r.quat, 10000),
      gravity_down: round(r.gravity),
      accel_ms2: round(r.accel, 100),
      gyro_rads: round(r.gyro),
      linear_accel_ms2: round(r.linearAccel, 100),
      shake: Math.round((r.shake ?? 0) * 100) / 100,
      taps: r.tapCount ?? 0,
      shakes: r.shakeCount ?? 0,
      at_rest: r.atRest ?? false,
      temperature_c: Math.round((r.temperatureC ?? 0) * 10) / 10,
      rate_hz: Math.round((r.sampleRateHz ?? 0) * 10) / 10,
      samples: r.samples ?? 0,
      fifo: r.fifo ?? false,
      calibrated: r.calibrated ?? false,
      ...(r.accelScaleCorrected ? { accel_scale_corrected: true } : {}),
      fusion_cycles_per_sample: r.fusionCycles ?? 0,
      bus_errors: r.busErrors ?? 0,
      fifo_overflows: r.fifoOverflows ?? 0,
    });
    return out;
  }

  // -- driver VM (FUG-107, docs/design/sensor-core.md §8) ---------------------------

  private requireDrivers(): void {
    if (!this.has("drivers")) {
      throw new ToolError(`the player's firmware (${this.fwVersion}) can't run sensor drivers`);
    }
    if (!DRIVERS_IN_PROTO) throw new ToolError("this agent bundle predates sensor drivers; update it");
  }

  async scanI2c(): Promise<Record<string, unknown>> {
    this.requireDrivers();
    const r = await this.rpc<{ addresses?: number[] }>({ type: "scan_i2c" }, "i2c_scan_result");
    const addrs = r.addresses ?? [];
    return {
      addresses: addrs.map((a) => `0x${a.toString(16).padStart(2, "0")}`),
      // What usually answers there (web/src/hardware/sensorDb.ts): "(native)" parts are
      // driven by the firmware itself (an IMU, a real-time clock), no driver needed.
      labels: Object.fromEntries(addrs.map((a) => [`0x${a.toString(16).padStart(2, "0")}`, scanLabel(a)])),
    };
  }

  /** Compile and load a sensor driver (`void poll()` + `export`s). */
  /** The driver compiler (the bundled host compiler; a test may stub it). */
  driverCompile: (source: string) => Promise<CompileOutcome> = (source) => compile(source);

  async deployDriver(source: string, intervalMs: number, feedImu: boolean, name?: string): Promise<Record<string, unknown>> {
    this.requireDrivers();
    const c = await this.driverCompile(source);
    if (!c.ok) throw new ToolError(`driver doesn't compile: ${JSON.stringify(c.diagnostics)}`);
    const r = await this.rpc<DriverStateReply>(
      // `name` (a library id) is what the member records report (older firmware ignores it).
      { type: "submit_driver", fxb: c.fxb, pollIntervalMs: intervalMs, feedImu, ...(name ? { name } : {}) },
      "driver_state",
    );
    return DeviceSession.driverView(r);
  }

  /** Load a driver on mesh members through this fixture, the gateway (feature
   * "mesh_topics"; docs/design/mesh-messaging.md §5): compiled here, shared to `nodes` (not
   * the gateway itself), each loading it on arrival. Resolves with their answers. */
  async meshDeployDriver(
    source: string,
    d: { intervalMs: number; feedImu: boolean; name?: string },
    nodes: number[],
    timeoutMs = 12_000,
  ): Promise<{ fxbBytes: number; hash: number; result: MeshResultInfo }> {
    this.requireDrivers();
    if (!this.has("mesh_topics")) {
      throw new ToolError(`the gateway's firmware (${this.fwVersion}) can't load drivers on mesh members (it needs mesh_topics)`);
    }
    const c = await this.driverCompile(source);
    if (!c.ok) throw new ToolError(`driver doesn't compile: ${JSON.stringify(c.diagnostics)}`);
    const result = await this.run(() =>
      this.client.meshShareDriver(
        c.fxb,
        { pollIntervalMs: d.intervalMs, ...(d.feedImu ? { feedImu: true } : {}), ...(d.name ? { name: d.name } : {}) },
        { nodes, skipGateway: true, timeoutMs },
      ),
    );
    const err = meshResultError(result);
    if (err) throw new ToolError(`the mesh gateway: ${err}`);
    return { fxbBytes: c.fxb.length, hash: fnv1a(c.fxb), result };
  }

  async driverState(): Promise<Record<string, unknown>> {
    this.requireDrivers();
    return DeviceSession.driverView(await this.rpc<DriverStateReply>({ type: "get_driver_state" }, "driver_state"));
  }

  // -- the peripheral registry (peripherals/README.md) ------------------------------

  /** Read an I2C ID register the way a driver would: deploy a one-shot probe driver,
   * read its export, remove it. Returns the value, or -1 when nothing answered. */
  async probeI2cRegister(address: number, reg: number, width: 1 | 2): Promise<number> {
    const read = width === 2 ? "i2c_read16" : "i2c_read8";
    const src = `export float probe_value;\nvoid poll() { probe_value = float(${read}(${address}, ${reg})); }\n`;
    await this.deployDriver(src, 5, false);
    let v = -1;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 25));
      const st = await this.rpc<DriverStateReply>({ type: "get_driver_state" }, "driver_state");
      const e = (st.exports ?? []).find((x) => x.name === "probe_value");
      if ((st.polls ?? 0) > 0 && e) {
        v = st.lastPoll === "ok" ? Math.round(e.value[0] ?? -1) : -1;
        break;
      }
    }
    await this.removeDriver();
    return v;
  }

  /** Registry entries for what answers on this player's bus, each checked with its ID
   * register when it has one (`identified`: true / false / null = no ID register). */
  async identifyPeripherals(): Promise<Record<string, unknown>[]> {
    this.requireDrivers();
    const r = await this.rpc<{ addresses?: number[] }>({ type: "scan_i2c" }, "i2c_scan_result");
    // The ID check runs a probe driver, which would replace a running one: skip it then.
    const running = (await this.rpc<DriverStateReply>({ type: "get_driver_state" }, "driver_state")).running === true;
    const out: Record<string, unknown>[] = [];
    for (const a of r.addresses ?? []) {
      for (const e of peripheralsAtAddress(a)) {
        const id = e.manifest.i2c?.identify;
        let identified: boolean | null = null;
        if (id && running) {
          out.push({ id: e.manifest.id, address: `0x${a.toString(16)}`, identified: null, note: "a driver is running: ID not checked" });
          continue;
        }
        if (id) identified = (await this.probeI2cRegister(a, id.reg, id.width)) === id.value;
        out.push({ id: e.manifest.id, address: `0x${a.toString(16)}`, identified });
      }
    }
    return out;
  }

  /** Deploy a registry entry's reference driver at `address` (its default when omitted). */
  async deployPeripheralDriver(
    entry: PeripheralRegistryEntry,
    address: number | undefined,
    settings: Record<string, number>,
    intervalMs: number | undefined,
  ): Promise<Record<string, unknown>> {
    const m = entry.manifest;
    const addr = address ?? m.i2c?.default_address;
    if (addr !== undefined && m.i2c && !m.i2c.addresses.includes(addr)) {
      throw new ToolError(`${m.id} answers on ${m.i2c.addresses.map((a) => "0x" + a.toString(16)).join(", ")}, not 0x${addr.toString(16)}`);
    }
    let source: string;
    try {
      source = instantiateDriver(entry.driverSource, { ...driverConfigFor(entry, addr), ...settings });
    } catch (e) {
      throw new ToolError(`${m.id}: ${(e as Error).message}`);
    }
    const driver = await this.deployDriver(source, intervalMs ?? m.driver.poll_interval_ms ?? 10, false);
    return { peripheral: m.id, address: addr === undefined ? null : `0x${addr.toString(16)}`, driver };
  }

  /**
   * Re-address a registry module without soldering (manifest `i2c.commissioning`): the
   * module at `from` moves to `to` (or, with `to` undefined, back to its hardware-selected
   * address). Runs a one-shot driver (replacing any running one), then checks the bus:
   * `to` answers with the module's ID and `from` is free. Only one module may sit at
   * `from`: modules sharing an address answer as one, and all of them would move.
   */
  async setPeripheralAddress(entry: PeripheralRegistryEntry, from: number, to: number | undefined): Promise<Record<string, unknown>> {
    this.requireDrivers();
    const m = entry.manifest;
    const c = m.i2c?.commissioning;
    const id = m.i2c?.identify;
    if (!c || !id) throw new ToolError(`${m.id} can't be re-addressed by command`);
    const hex = (a: number) => `0x${a.toString(16)}`;
    if (to !== undefined && !c.addresses.includes(to)) {
      throw new ToolError(`${m.id} takes addresses ${c.addresses.map(hex).join(", ")}, not ${hex(to)}`);
    }
    const scan = async () =>
      (await this.rpc<{ addresses?: number[] }>({ type: "scan_i2c" }, "i2c_scan_result")).addresses ?? [];
    const before = await scan();
    if (!before.includes(from)) throw new ToolError(`nothing answers at ${hex(from)} (bus: ${before.map(hex).join(", ") || "empty"})`);
    if (to !== undefined && to !== from && before.includes(to)) {
      throw new ToolError(`${hex(to)} is already taken on this bus: pick a free address (bus: ${before.map(hex).join(", ")})`);
    }
    if ((await this.probeI2cRegister(from, id.reg, id.width)) !== id.value) {
      throw new ToolError(`the part at ${hex(from)} doesn't identify as ${m.id}`);
    }
    if (c.version_reg !== undefined && c.version_min !== undefined) {
      const v = await this.probeI2cRegister(from, c.version_reg, 1);
      if (v < c.version_min) {
        throw new ToolError(`${m.id} at ${hex(from)} runs firmware 0x${v.toString(16)}: re-addressing needs ${c.min_firmware ?? "newer"} (flash_peripheral)`);
      }
    }
    const write = to === undefined ? "" : `i2c_write(${from}, ${c.new_address_reg}, ${to}) == 1 && `;
    const cmd = to === undefined ? c.clear_command : c.set_command;
    const src =
      "export float addr_step;\nstate int step;\nvoid poll() {\n" +
      `  if (step == 0) {\n    if (${write}i2c_write(${from}, ${c.command_reg}, ${cmd}) == 1) { step = 1; } else { step = 9; }\n` +
      "  } else if (step < 5) {\n    step = step + 1;\n  }\n  addr_step = float(step);\n}\n";
    await this.deployDriver(src, 20, false);
    let step = 0;
    for (let i = 0; i < 40 && step < 5; i++) {
      await new Promise((r) => setTimeout(r, 50));
      const st = await this.rpc<DriverStateReply>({ type: "get_driver_state" }, "driver_state", 3000);
      step = (st.exports ?? []).find((e) => e.name === "addr_step")?.value[0] ?? 0;
    }
    await this.removeDriver();
    if (step === 9) throw new ToolError(`the module at ${hex(from)} didn't accept the command (nothing changed)`);
    const after = await scan();
    const landed = to ?? after.find((a) => !before.includes(a) && c.addresses.includes(a)) ?? (after.includes(from) ? from : undefined);
    const ok =
      landed !== undefined &&
      after.includes(landed) &&
      (landed === from || !after.includes(from)) &&
      (await this.probeI2cRegister(landed, id.reg, id.width)) === id.value;
    if (!ok) {
      throw new ToolError(`re-addressing didn't verify: bus before ${before.map(hex).join(", ")}, after ${after.map(hex).join(", ")}`);
    }
    return {
      peripheral: m.id,
      from: hex(from),
      address: hex(landed!),
      saved: to !== undefined,
      bus: after.map(hex),
      next: `deploy_peripheral_driver id=${m.id} i2c_address=${landed}`,
    };
  }

  /**
   * Update a registry module's firmware over its own I2C connection (manifest
   * firmware.dfu, e.g. splanc.touch's bootloader): upload the APP image as the driver blob,
   * run the I2C updater at `address`, follow it to done or error, unload it, free the blob.
   * A cut or failed run leaves the module in its bootloader at the same address: run again.
   */
  async updatePeripheral(
    entry: PeripheralRegistryEntry,
    updaterSource: string,
    image: Uint8Array,
    address: number,
    onProgress?: (fraction: number, phase: string) => void,
  ): Promise<Record<string, unknown>> {
    const dfu = entry.manifest.firmware?.dfu;
    if (!dfu || dfu.method !== "i2c") throw new ToolError(`${entry.manifest.id} has no I2C firmware update`);
    this.requireDriverBlob();
    const settings: Record<string, number> = { cfg_addr: address, cfg_app_start: dfu.app_start };
    if (entry.manifest.i2c?.identify) settings["cfg_app_who"] = entry.manifest.i2c.identify.value;
    if (dfu.bootloader_who !== undefined) settings["cfg_boot_who"] = dfu.bootloader_who;
    const source = instantiateDriver(updaterSource, settings);
    const PHASES = ["wait", "find", "entering the bootloader", "write", "verify", "", "boot", "starting the app", "done", "error"];
    const ERRORS = [
      "",
      `nothing answers as ${entry.manifest.id} (app or bootloader) at 0x${address.toString(16)}`,
      "the module didn't enter its bootloader",
      "the image is empty or bigger than the app section",
      "the bootloader refused a page",
      "a page didn't read back as written",
      "the app didn't start after the update (the module stays in its bootloader: update again)",
    ];
    let st: DriverStateReply = {};
    const exp = (name: string): number => (st.exports ?? []).find((e) => e.name === name)?.value[0] ?? NaN;
    let said = "";
    const blob = await this.uploadDriverBlob(image);
    try {
      onProgress?.(0, "uploading the image");
      await this.deployDriver(source, 5, false);
      let lost = 0;
      let movedAt = Date.now();
      for (;;) {
        await new Promise((r) => setTimeout(r, 200));
        try {
          st = await this.rpc<DriverStateReply>({ type: "get_driver_state" }, "driver_state", 3000);
          lost = 0;
        } catch (e) {
          if (++lost >= 10) throw new ToolError(`the lamp stopped answering during the update (${(e as Error).message})`);
          continue;
        }
        const ph = exp("dfu_phase");
        const f = exp("dfu_progress") || 0;
        const phase = PHASES[ph] || String(ph);
        const key = `${Math.round(f * 100)} ${phase}`;
        if (key !== said) {
          said = key;
          movedAt = Date.now();
          onProgress?.(f, phase);
        }
        if (ph === 8 || ph === 9) break;
        if (Date.now() - movedAt > 30_000) throw new ToolError(`the update made no progress for 30 s (phase ${phase})`);
      }
    } finally {
      await this.removeDriver().catch(() => undefined);
      await this.uploadDriverBlob(new Uint8Array()).catch(() => undefined);
    }
    if (exp("dfu_phase") !== 8) {
      const code = Math.round(exp("dfu_error"));
      throw new ToolError(`update failed: ${ERRORS[code] ?? `error ${code}`}`);
    }
    const v = Math.round(exp("dfu_version"));
    return {
      peripheral: entry.manifest.id,
      address: `0x${address.toString(16)}`,
      image_bytes: blob.blob_bytes,
      firmware: `${v >> 4}.${v & 15}`,
      updated: true,
      next: `deploy_peripheral_driver id=${entry.manifest.id} i2c_address=${address}`,
    };
  }

  private requireDriverBlob(): void {
    this.requireDrivers();
    if (!this.has("driver_blob")) {
      throw new ToolError(
        `the player's firmware (${this.fwVersion}) can't take a driver blob (no UPDI flashing); update its firmware`,
      );
    }
  }

  /** Upload the driver blob (driver_blob: 4 KB stop-and-wait chunks; an empty image frees it). */
  async uploadDriverBlob(image: Uint8Array): Promise<{ blob_bytes: number; blob_received: number }> {
    this.requireDriverBlob();
    let r: DriverStateReply = {};
    if (image.length === 0) {
      r = await this.rpc<DriverStateReply>({ type: "driver_blob", offset: 0, total: 0, data: new Uint8Array() }, "driver_state");
    }
    for (let off = 0; off < image.length; off += 4096) {
      const data = image.subarray(off, Math.min(off + 4096, image.length));
      r = await this.rpc<DriverStateReply>({ type: "driver_blob", offset: off, data, total: image.length }, "driver_state");
      if ((r.blobReceived ?? 0) !== off + data.length) {
        throw new ToolError(`driver_blob: the player holds ${r.blobReceived ?? 0} bytes after the chunk at ${off}`);
      }
    }
    return { blob_bytes: r.blobBytes ?? 0, blob_received: r.blobReceived ?? 0 };
  }

  /**
   * Program a registry module's MCU over UPDI from this lamp (peripherals/README.md):
   * upload `image` as the driver blob, run the UPDI flasher driver on `txPin` (and
   * `rxPin`), follow it to done or error, remove it and free the blob.
   */
  async flashPeripheral(
    entry: PeripheralRegistryEntry,
    flasherSource: string,
    image: Uint8Array,
    txPin: number,
    rxPin: number | undefined,
    onProgress?: (fraction: number, phase: string) => void,
  ): Promise<Record<string, unknown>> {
    const fl = entry.manifest.firmware?.flash;
    if (!fl || fl.method !== "updi") throw new ToolError(`${entry.manifest.id} has no UPDI-flashable firmware`);
    this.requireDriverBlob();
    const settings: Record<string, number> = { cfg_tx_pin: txPin, cfg_rx_pin: rxPin ?? txPin };
    if (fl.signature !== undefined) settings["cfg_signature"] = fl.signature;
    if (fl.bootend !== undefined) settings["cfg_bootend"] = fl.bootend;
    if (fl.page_bytes !== undefined) settings["cfg_page"] = fl.page_bytes;
    const source = instantiateDriver(flasherSource, settings);
    const blob = await this.uploadDriverBlob(image);
    const PHASES = ["wait", "link", "prog_mode", "signature", "erase", "write", "verify", "finish", "done", "error"];
    const ERRORS = [
      "",
      "no UPDI answer (check the UPDI, 3V3 and GND wires and the pin)",
      "the chip refused the NVMProg key",
      "the chip is locked and the chip-erase key failed",
      "wrong chip: its signature differs from the registry's",
      "chip erase failed",
      "a page write failed",
      "verify: flash differs from the image",
      "the lamp refused the UART pin(s): use a free header GPIO",
      "the image is empty",
      "the BOOTEND fuse didn't take (the image's bootloader won't be protected)",
    ];
    let st: DriverStateReply = {};
    const exp = (name: string): number => (st.exports ?? []).find((e) => e.name === name)?.value[0] ?? NaN;
    let said = "";
    try {
      onProgress?.(0, "uploading the image");
      await this.deployDriver(source, 5, false);
      const deadline = Date.now() + 180_000;
      // A status reply can be lost while the lamp is busy on the UART: each poll waits 3 s
      // and is retried; 10 lost in a row, or 30 s without progress outside the wait for
      // the probe, ends the run (the flasher stops on its own; finally{} unloads it).
      let lost = 0;
      let movedAt = Date.now();
      for (;;) {
        await new Promise((r) => setTimeout(r, 200));
        try {
          st = await this.rpc<DriverStateReply>({ type: "get_driver_state" }, "driver_state", 3000);
          lost = 0;
        } catch (e) {
          if (++lost >= 10) throw new ToolError(`the lamp stopped answering during UPDI flashing (${(e as Error).message})`);
          continue;
        }
        const ph = exp("updi_phase");
        const f = exp("updi_progress") || 0;
        const phase =
          exp("updi_waiting") === 1 ? "waiting for the chip (put the probe on the UPDI/3V3/GND pads)" : (PHASES[ph] ?? String(ph));
        // One message per change (whole percent or phase), not one per 200 ms poll.
        const key = `${Math.round(f * 100)} ${phase}`;
        if (key !== said) {
          said = key;
          movedAt = Date.now();
          onProgress?.(f, phase);
        }
        if (exp("updi_waiting") !== 1 && ph !== 8 && ph !== 9 && Date.now() - movedAt > 30_000) {
          throw new ToolError(`UPDI flashing made no progress for 30 s in phase ${PHASES[ph] ?? ph}`);
        }
        if (ph === 8 || ph === 9) break;
        if (Date.now() > deadline) throw new ToolError(`UPDI flashing timed out in phase ${PHASES[ph] ?? ph}`);
      }
      // One more poll: on an error the flasher releases the chip and the pin.
      await new Promise((r) => setTimeout(r, 100));
    } finally {
      await this.removeDriver().catch(() => undefined);
      await this.uploadDriverBlob(new Uint8Array()).catch(() => undefined);
    }
    const sig = exp("updi_signature");
    const result = {
      peripheral: entry.manifest.id,
      image_bytes: blob.blob_bytes,
      signature: Number.isFinite(sig) ? `0x${Math.round(sig).toString(16).padStart(6, "0")}` : null,
    };
    if (exp("updi_phase") !== 8) {
      const code = Math.round(exp("updi_error"));
      throw new ToolError(`UPDI flashing failed: ${ERRORS[code] ?? `error ${code}`} (${JSON.stringify(result)})`);
    }
    return { ...result, flashed: true, next: `deploy_peripheral_driver id=${entry.manifest.id}` };
  }

  async removeDriver(): Promise<Record<string, unknown>> {
    this.requireDrivers();
    return DeviceSession.driverView(await this.rpc<DriverStateReply>({ type: "remove_driver" }, "driver_state"));
  }

  private static driverView(r: DriverStateReply): Record<string, unknown> {
    if (!r.running) return { running: false };
    const exports: Record<string, number | number[]> = {};
    for (const e of r.exports ?? []) exports[e.name] = e.value.length === 1 ? e.value[0]! : e.value;
    return {
      running: true,
      poll_interval_ms: r.pollIntervalMs ?? 0,
      exports,
      last_poll: r.lastPoll ?? "",
      polls: r.polls ?? 0,
      bus_errors: r.busErrors ?? 0,
      poll_cycles_mean: r.pollCyclesMean ?? 0,
      poll_instrs_mean: r.pollInstrsMean ?? 0,
      bus_ops_per_poll: r.busOps ?? 0,
      heap_bytes: r.heapBytes ?? 0,
      jitter_us_max: r.jitterUsMax ?? 0,
      feed_imu: r.feedImu ?? false,
    };
  }

  /** A request/reply on the device session (single-flight per reply type). `timeoutMs`
   * gives up on a reply that never comes (the waiter is reaped) instead of waiting forever. */
  private rpc<T>(msg: Record<string, unknown> & { type: string }, reply: string, timeoutMs?: number): Promise<T> {
    const c = this.client as unknown as { request(m: unknown, t: string, ms?: number): Promise<unknown> };
    return this.run(() => c.request(msg, reply, timeoutMs)) as Promise<T>;
  }

  private static keypointList(r: KeypointListReply): Record<string, unknown> {
    return {
      effect_id: r.effectId,
      keypoints: (r.keypoints ?? [])
        .slice()
        .sort((a, b) => a.index - b.index)
        .map((k) => ({ name: k.name, ...(k.stale ? { stale: true } : {}) })),
      capacity: r.capacity,
    };
  }

  async listKeypoints(deck?: number): Promise<{ effect_id: string; keypoints: unknown[]; capacity: number }> {
    this.requireKeypoints();
    const r = await this.rpc<KeypointListReply>({ type: "list_keypoints", deck: deck ?? this.liveDeck() }, "keypoint_list");
    return DeviceSession.keypointList(r) as { effect_id: string; keypoints: unknown[]; capacity: number };
  }

  /** Save the active effect's live uniforms (or, with `values`, those uniforms
   * set by name — the rest stay unset in the keypoint) as keypoint `name`.
   * Overwrites an existing keypoint of that name. */
  async saveKeypoint(name: string, values?: Record<string, UniformInput>, deckArg?: number): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    this.requireKeypoints();
    const deck = deckArg ?? this.liveDeck();
    if (!name.trim() || new TextEncoder().encode(name).length > 32) {
      throw new ToolError("keypoint names are 1..32 bytes");
    }
    const msg: Record<string, unknown> & { type: string } = { type: "save_keypoint", name, deck };
    if (values && Object.keys(values).length) {
      const a = await this.activeEffect(deck as Deck);
      if (!a.effectId) throw new ToolError("no effect is loaded; deploy one first");
      msg["values"] = resolve(a.uniforms, values);
    }
    return DeviceSession.keypointList(await this.rpc<KeypointListReply>(msg, "keypoint_list"));
  }

  async deleteKeypoint(name: string, deck?: number): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    this.requireKeypoints();
    return DeviceSession.keypointList(
      await this.rpc<KeypointListReply>({ type: "delete_keypoint", name, deck: deck ?? this.liveDeck() }, "keypoint_list"),
    );
  }

  /** One keypoint's values, by uniform name. */
  async getKeypoint(name: string, deck?: number): Promise<Record<string, unknown>> {
    this.requireKeypoints();
    const r = await this.rpc<KeypointReply>({ type: "get_keypoint", name, deck: deck ?? this.liveDeck() }, "keypoint");
    const values: Record<string, number | number[]> = {};
    for (const v of r.values ?? []) values[v.uniform] = v.value.length === 1 ? v.value[0]! : v.value;
    return { name: r.name, effect_id: r.effectId, ...(r.stale ? { stale: true } : {}), values };
  }

  /** Move the active effect's uniforms to a weighted blend of keypoints, on the
   * device, over `seconds` (0 = at once). One weight = recall. */
  async blendKeypoints(
    weights: Record<string, number>,
    opts: { seconds?: number | undefined; colorMode?: "rgb" | "hsv" | undefined; commit?: boolean | undefined; deck?: number | undefined } = {},
  ): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    this.requireKeypoints();
    const entries = Object.entries(weights).filter(([, w]) => w > 0);
    if (entries.length === 0) throw new ToolError("give at least one keypoint a positive weight");
    if (entries.length > 4) throw new ToolError("at most 4 keypoints per blend");
    const seconds = opts.seconds ?? 0;
    if (!(seconds >= 0 && seconds <= 600)) throw new ToolError("seconds must be within 0..600");
    const total = entries.reduce((s, [, w]) => s + w, 0);
    await this.rpc(
      {
        type: "blend_keypoints",
        deck: opts.deck ?? this.liveDeck(),
        weights: entries.map(([name, weight]) => ({ name, weight })),
        seconds,
        colorMode: opts.colorMode === "hsv" ? 1 : 0,
        ...(opts.commit ? { commit: true } : {}),
      },
      "playback_state",
    );
    return {
      weights: Object.fromEntries(entries.map(([n, w]) => [n, Math.round((w / total) * 1000) / 1000])),
      seconds,
      color_mode: opts.colorMode ?? "rgb",
      committed: opts.commit === true,
    };
  }

  // -- control -----------------------------------------------------------------

  /** `at` schedules it on the shared time base (see {@link canApplyAt}). */
  async setBrightness(level: number, at?: Scheduled): Promise<number> {
    this.assertUnlocked();
    if (!(level >= 0 && level <= 1)) throw new ToolError("level must be within 0..1");
    const w = await this.run(() => this.client.setBrightness(level, this.applyAtMs(at)));
    // A scheduled one is echoed before it applies: report the level asked for.
    this.lastBrightness = at ? level : ((w as unknown as { brightness?: number }).brightness ?? level);
    return this.lastBrightness;
  }

  /** Whether this player takes scheduled changes (apply_at_ms on the shared time
   * base): the firmware advertises "apply_at" and this bundle's proto has it. */
  canApplyAt(): boolean {
    return this.has("apply_at") && DeviceSession.encodable({ type: "set_brightness", brightness: 1, applyAtMs: 1 });
  }

  /** A fade can go as one glide the player advances every frame (set_crossfade
   * {durationMs, curve}, "xf_ramp") — both ends know it. */
  canGlide(): boolean {
    return this.has("xf_ramp") && DeviceSession.encodable({ type: "set_crossfade", position: 0, durationMs: 1, curve: 1 });
  }

  /** set_uniforms can name the effect its values are for ("fx_values_for"): start values
   * that ride a timed switch. */
  canValuesFor(): boolean {
    return this.has("fx_values_for") && DeviceSession.encodable({ type: "set_uniforms", values: [], effectId: "x" });
  }

  /** `at` as this player's apply_at_ms (undefined: on arrival, or it can't). */
  private applyAtMs(at: Scheduled | undefined, hubMs?: number): number | undefined {
    return at && this.canApplyAt() ? applyAtOf(at, hubMs) : undefined;
  }

  /** The brightness last set through this session (Welcome's is from connect time). */
  private lastBrightness: number | undefined;

  async setDeviceName(name: string, confirm: boolean): Promise<string> {
    if (!confirm) {
      throw new ToolError(
        "renaming persists and changes the Bluetooth name; ask the user, then call again with confirm: true",
      );
    }
    const w = await this.run(() => this.client.setDeviceName(name));
    return w.deviceName;
  }

  async listUniforms(): Promise<Record<string, unknown>> {
    const a = await this.activeEffect();
    if (!a.effectId) return { effect_id: null, uniforms: [], note: "no effect is loaded" };
    return { effect_id: a.effectId, uniforms: a.uniforms.map((u) => describe(u, a.current.get(u.name))) };
  }

  /** Resolve + send uniform values. `commit` persists them (when supported). */
  /** The set_uniforms tool: resolves once the player acknowledged the values (Dec 5 show
   * postmortem, fix 4). The device answers every set_uniforms (a playback_state for one
   * without a live-channel seq); a missing answer is retried once (setting the same
   * values twice is harmless), then reported: the values may not have applied. */
  async setUniforms(values: Record<string, UniformInput>, commit = false, at?: Scheduled): Promise<UniformValueFlat[]> {
    this.assertUnlocked();
    const a = await this.activeEffect();
    if (!a.effectId) throw new ToolError("no effect is loaded; deploy one first");
    const wire = resolve(a.uniforms, values);
    await this.run(async () => this.sendUniformsConfirmed(wire, commit, this.liveDeck(), this.applyAtMs(at)));
    return wire;
  }

  /** How long the set_uniforms tool waits for the player's answer, per attempt (ms). */
  confirmTimeoutMs = UNIFORMS_CONFIRM_MS;

  private async sendUniformsConfirmed(values: UniformValueFlat[], commit: boolean, deck: Deck, applyAtMs?: number): Promise<void> {
    const msg = this.uniformsMessage(values, commit, deck, applyAtMs);
    const c = this.client as unknown as { request(m: unknown, t: string, ms?: number): Promise<unknown> };
    let last: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!this.client.isConnected) throw new ToolError("the player connection is down");
      try {
        await c.request(msg, "playback_state", this.confirmTimeoutMs);
        this.client.live.noteValues(values, deck);
        this.noteSent(values, deck);
        return;
      } catch (e) {
        last = e as Error;
        if (!(e instanceof RequestTimeoutError)) break;
      }
    }
    if (last instanceof RequestTimeoutError) {
      throw new ToolError(
        `sent, but the player didn't acknowledge the values (2 tries, ${this.confirmTimeoutMs / 1000} s each): ` +
          `they may not have applied`,
      );
    }
    throw new ToolError(`the values weren't confirmed: ${last?.message ?? "unknown error"}`);
  }

  /** Live uniform push (the live mux, ramps; slider drags) on `deck` (default:
   * the live deck), in order with this session's other traffic. Rides the
   * client's live-control channel (docs/design/live-control.md): it resolves once
   * the player has acknowledged the values (or the channel's ack deadline passed),
   * so a caller that awaits it never has more than one update queued on the
   * device — a C6 fed fire-and-forget sets falls seconds behind under a heavy
   * effect. `commit` persists them where the firmware understands it (false while
   * dragging, true on release; the channel also commits on its own once idle). */
  async sendLiveUniforms(values: UniformValueFlat[], commit: boolean, deck?: Deck, applyAtMs?: number): Promise<void> {
    this.assertUnlocked();
    await this.run(async () => {
      const d = deck ?? this.liveDeck();
      if (!this.client.isConnected) throw new ToolError("the player connection is down");
      this.client.live.setUniforms(values, { deck: d, commit, applyAtMs });
      this.noteSent(values, d);
      await this.client.live.settled();
    });
  }

  /** Track values sent to `deck` on whichever deployed effect is there. */
  private noteSent(values: UniformValueFlat[], deck: Deck): void {
    const target = this.current?.deck === deck ? this.current : this.previous?.deck === deck && this.previous.onDevice ? this.previous : null;
    if (target) noteChunks(target.values, values);
  }

  /** `deck` default: the live deck. Deck B is never persisted (commit ignored). */
  /** A set_uniforms message (no live-channel seq: the device answers with playback_state). */
  private uniformsMessage(
    values: UniformValueFlat[],
    commit: boolean,
    deck: Deck,
    applyAtMs?: number,
    effectId?: string,
  ): Record<string, unknown> {
    const msg: Record<string, unknown> = { type: "set_uniforms", values };
    if (this.has("uniform_commit") && COMMIT_IN_PROTO) msg["commit"] = commit;
    if (deck !== 0) msg["deck"] = deck;
    Object.assign(msg, applyAt(applyAtMs));
    // For that effect only ("fx_values_for"): a deck holding another drops them.
    if (effectId) msg["effectId"] = effectId;
    return msg;
  }

  private sendUniforms(
    values: UniformValueFlat[],
    commit: boolean,
    deck: Deck = this.liveDeck(),
    applyAtMs?: number,
    effectId?: string,
  ): void {
    // `commit` is a newer SetUniforms field (device-side spec work). Only send it
    // when the firmware says it understands it; older firmware commits on its
    // own coalesced schedule, so a ramp's final set still persists there.
    // Both halves must agree: the firmware advertises it AND this bundle's proto
    // has the field (fromJson would reject an unknown one). TODO(uniform_commit):
    // true once the device PR's proto change is regenerated into web/src/gen.
    const msg = this.uniformsMessage(values, commit, deck, applyAtMs, effectId);
    const ok = (this.client as unknown as { send(m: unknown): boolean }).send(msg);
    if (!ok) throw new ToolError("the player connection is down");
    this.client.live.noteValues(values, deck);
    // Values for an effect not loaded yet (a held start) are noted once it is current.
    if (!effectId || this.current?.effectId === effectId) this.noteSent(values, deck);
  }

  /** The firmware VM starts every uniform at 0 (it ignores the manifest's
   * defaults), so a freshly activated effect renders black until something sets
   * them. Send each declared uniform's value — its default, or `known` — right
   * after the submit, uncommitted (as the web app does after its own submit). */
  private async sendActivationValues(d: Deployed, known?: Map<number, number[]>): Promise<void> {
    const values = startValues(d, known);
    if (values.length === 0) return;
    await this.run(async () => this.sendUniforms(values, false, d.deck));
  }

  /** Interpolate uniforms to `targets` over `seconds`, uncommitted, at the
   * stream rate; then one committed set of the targets. `at` (several players)
   * runs the ramp on the shared time base: it starts at `at.atHubMs` and each step
   * is scheduled for its own instant on the ramp's timeline (sent a lead ahead),
   * so every player shows the same step on the same frame; a player that falls
   * behind skips steps rather than drifting late. */
  async rampUniforms(
    targets: Record<string, UniformInput>,
    seconds: number,
    opts: { hz?: number; sleep?: (ms: number) => Promise<void>; at?: Scheduled; now?: () => number } = {},
  ): Promise<{ steps: number; final: UniformValueFlat[]; scheduled?: boolean }> {
    this.assertUnlocked();
    if (!(seconds >= 0 && seconds <= 600)) throw new ToolError("seconds must be within 0..600");
    const a = await this.activeEffect();
    if (!a.effectId) throw new ToolError("no effect is loaded; deploy one first");
    // One full-width value per named uniform (the interpolation is per uniform;
    // the wire chunks mat3/mat4 itself).
    const final = resolveFull(a.uniforms, targets);
    const byName = new Map(a.uniforms.map((u) => [u.name, u]));
    // Never faster than the player renders (its autoscaled rate, once a perf
    // report or fps_state has told us), nor 60 Hz.
    const hz = Math.max(1, Math.min(opts.hz ?? this.streamHz, 60, this.playerFps || 60));
    const steps = Math.max(1, Math.round(seconds * hz));
    const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const names = Object.keys(targets);
    const from = names.map((n) => a.current.get(n) ?? byName.get(n)!.default);
    if (seconds >= 2) progress(`ramping ${names.join(", ")} over ${seconds} s…`);
    const at = opts.at && this.canApplyAt() ? opts.at : undefined;
    if (at) return this.rampScheduled(at, names, byName, from, final, seconds, hz, steps, sleep, opts.now);
    for (let i = 1; i < steps; i++) {
      if (seconds >= 2 && i % Math.max(1, Math.round(hz * Math.max(1, seconds / 5))) === 0) {
        progress(`ramp ${Math.round((100 * i) / steps)}%`);
      }
      const t = i / steps;
      const vals = names.map((n, k) => ({
        slot: byName.get(n)!.slot,
        value: lerpValues(byName.get(n)!, from[k]!, final[k]!.value, t),
      }));
      // Paced on the player's ack (live channel), so a slow player is never flooded.
      await this.sendLiveUniforms(vals, false);
      await sleep(1000 / hz);
    }
    await this.run(async () => this.sendUniforms(final, true));
    return { steps, final };
  }

  /** rampUniforms on the shared time base: step i lands at at + i/hz s, sent the
   * schedule's lead ahead of that (paced on the player's ack); the final committed
   * set lands at at + seconds. */
  private async rampScheduled(
    at: Scheduled,
    names: string[],
    byName: Map<string, ManifestUniform>,
    from: number[][],
    final: UniformValueFlat[],
    seconds: number,
    hz: number,
    steps: number,
    sleep: (ms: number) => Promise<void>,
    now: () => number = () => performance.now(),
  ): Promise<{ steps: number; final: UniformValueFlat[]; scheduled: boolean }> {
    const lead = at.leadMs ?? Math.max(0, at.atHubMs - now());
    const stepMs = (seconds * 1000) / steps;
    let sent = 0;
    for (let i = 1; i < steps; ) {
      // The step that should be on air one lead from now (skip any we fell behind on).
      const due = Math.floor((now() + lead - at.atHubMs) / stepMs);
      if (due > i) i = Math.min(due, steps - 1);
      const tHub = at.atHubMs + i * stepMs;
      const wait = tHub - lead - now();
      if (wait > 1) await sleep(wait);
      const t = i / steps;
      const vals = names.map((n, k) => ({
        slot: byName.get(n)!.slot,
        value: lerpValues(byName.get(n)!, from[k]!, final[k]!.value, t),
      }));
      await this.sendLiveUniforms(vals, false, undefined, applyAtOf(at, tHub));
      sent++;
      i++;
    }
    const end = at.atHubMs + seconds * 1000;
    const wait = end - lead - now();
    if (wait > 1) await sleep(wait);
    await this.run(async () => this.sendUniforms(final, true, this.liveDeck(), applyAtOf(at, end)));
    return { steps: sent + 1, final, scheduled: true };
  }

  /** Resolves this player's toolchain on first compile (the hub sets it: picking
   * one may fetch the player's bundle, which only compile/preview need). */
  toolchainLoader: (() => Promise<Toolchain>) | undefined;

  /** This player's host compiler/VM (undefined: the bundle's own). */
  async getToolchain(): Promise<Toolchain | undefined> {
    if (this.toolchain === undefined && this.toolchainLoader) this.toolchain = await this.toolchainLoader();
    return this.toolchain;
  }

  /** Compile with this player's toolchain (no device traffic). */
  async compile(source: string): Promise<CompileOutcome> {
    return compile(source, await this.getToolchain(), fxLimitsFor(this.features()));
  }

  // -- LED groups (docs/design/led-groups.md §5/§6) ----------------------------------

  /** The host's copy of fixtures' groups (the hub's; groupsCache.ts). */
  groupsCache: GroupsCache | undefined;
  /** Modules this session already sent (skip re-sending: §5.1). */
  private readonly modulesSent = new ModuleSendCache();
  /** The last group link of each core (by import hash), for the deploy results. */
  private readonly links = new Map<number, GroupLink>();

  private get deviceName(): string {
    return this.client.welcome?.deviceName || "this player";
  }

  /** This fixture's LED groups as the device stores them (with ITS groups_hash), from
   * the pulled bundle; re-pulled when the device's hash moved (one small window checks).
   * Written to the host's groups cache. */
  async groupsInfo(refresh = false): Promise<DeviceGroupsInfo> {
    let b = await this.mappingBundle(refresh);
    if (!refresh && this.has("led_groups")) {
      const peek = await this.run(() => this.client.peekStoredMap(64)).catch(() => null);
      if (peek && (peek.groupsHash >>> 0) !== (b.groupsHash >>> 0)) b = await this.mappingBundle(true);
    }
    const g = b.groups;
    const info: DeviceGroupsInfo = {
      mapId: b.map?.mapId ?? "",
      ledCount: b.map?.ledCount ?? 0,
      groupsHash: b.groupsHash >>> 0,
      groups: g && g.groups.length ? { mapId: g.mapId, groups: g.groups.map((x) => ({ ...x, ranges: [...x.ranges] })) } : null,
    };
    const mac = this.client.welcome?.mac;
    if (mac) {
      this.groupsCache?.put(mac, {
        name: this.client.welcome?.deviceName ?? "",
        mapId: info.mapId,
        ledCount: info.ledCount,
        groupsHash: info.groupsHash,
        groups: info.groups ?? { mapId: info.mapId, groups: [] },
      });
    }
    return info;
  }

  /** Before a core with group queries is loaded here (deck, hold, store, mesh share from
   * this gateway): refuse on firmware that can't link it (D-705), else generate this
   * fixture's group module and send it first, so the load links the first frame. A core
   * without queries: nothing (null). A module the device holds already is not re-sent. */
  async linkGroups(fxb: Uint8Array): Promise<GroupLink | null> {
    const { importHash, imports } = coreImports(fxb);
    if (imports.length === 0) return null;
    if (!this.has("fx_link")) throw new ToolError(linkUnsupportedMessage(this.deviceName));
    const gen = groupModuleGenerator(await this.getToolchain());
    const plan1 = async (refresh: boolean) => {
      const groups = await this.groupsInfo(refresh);
      const target: LinkTarget = {
        id: this.client.welcome?.mac || this.deviceName,
        name: this.deviceName,
        groups,
        maxModuleBytes: maxModuleBytesFor(this.features()),
      };
      return { groups, plan: await planLinks(fxb, [target], gen) };
    };
    let { groups, plan } = await plan1(false);
    let l = plan.perTarget[0]!;
    if (this.modulesSent.needsSend(l)) {
      try {
        await this.run(() => this.client.submitModule(l.module!.fxm));
      } catch (e) {
        if (!(e instanceof ToolError && /stale_module/.test(e.message))) throw e;
        // The device's groups changed under this host's copy: re-read them once.
        ({ groups, plan } = await plan1(true));
        l = plan.perTarget[0]!;
        if (l.module && l.module.fxm.length) await this.run(() => this.client.submitModule(l.module!.fxm));
      }
      this.modulesSent.noteSent(l);
    }
    const m = l.module;
    const link: GroupLink = {
      importHash,
      used: [...new Set(imports.map((i) => i.group))],
      imports: imports.map((i) => ({ slot: i.slot, fn: i.fn, group: i.group })),
      missing: l.missing,
      dropped: l.dropped,
      moduleBytes: m?.fxm.length ?? 0,
      moduleHash: m?.moduleHash ?? 0,
      encodings: Object.fromEntries((m?.slots ?? []).filter((x) => x.state === "ok").map((x) => [x.sym.slice(x.sym.indexOf(":") + 1), x.encoding])),
      noGroups: groups.groups === null,
      warnings: groupWarnings(plan),
    };
    this.links.set(importHash, link);
    return link;
  }

  /** The deploy result's `groups` block for an effect just loaded here (§5.3): the link
   * state read back with list_effects. Null for a core without group queries. */
  async groupsResult(effectId: string, fxb: Uint8Array): Promise<Record<string, unknown> | null> {
    const { importHash } = coreImports(fxb);
    const l = importHash ? this.links.get(importHash) : undefined;
    if (!l) return null;
    let link = l.noGroups ? "no_groups" : "ok";
    if (this.has("list_effects")) {
      const list = await this.run(() => this.client.listEffects()).catch(() => null);
      const e = list?.effects.find((x) => x.effectId === effectId && (x.importHash ?? 0) >>> 0 === importHash);
      if (e && e.link !== undefined) {
        const name = linkStateName(e.link);
        link = name === "no_module" && l.noGroups ? "no_groups" : name;
      }
    }
    return {
      link,
      module_bytes: l.moduleBytes,
      module_hash: hex8(l.moduleHash),
      missing: l.missing,
      dropped: l.dropped,
    };
  }

  /** Modules this gateway session sent to its mesh members (by member id). */
  private readonly memberModulesSent = new ModuleSendCache();

  /** Send each targeted mesh member its group module through this gateway (§5.2): their
   * groups come from the host's cache (D-707; a member this host never connected to runs
   * with empty groups, warned), byte-identical modules go together, <= 8 nodes a send. A
   * member whose groups changed answers stale_module (reported; it runs with empty
   * groups). `nodes` absent: every member the last get_mesh listed. */
  async linkMembers(fxb: Uint8Array, nodes?: number[]): Promise<void> {
    const { importHash, imports } = coreImports(fxb);
    if (imports.length === 0) return;
    const state = this.client.meshState;
    const own = state?.node;
    const ids =
      nodes && nodes.length
        ? nodes
        : (state?.members ?? []).filter((m) => (m.firmware ?? 0) >>> 0 !== BRIDGE_FIRMWARE).map((m) => m.node);
    const targets: LinkTarget[] = [];
    for (const node of ids) {
      if (node === own) continue;
      const hit = this.groupsCache?.byNode(node);
      targets.push({
        id: hit?.id ?? `node:${node}`,
        name: hit?.entry.name || `mesh node ${node.toString(16).padStart(4, "0")}`,
        node,
        groups: hit
          ? {
              mapId: hit.entry.mapId,
              ledCount: hit.entry.ledCount,
              groupsHash: hit.entry.groupsHash,
              groups: hit.entry.groups.groups.length ? hit.entry.groups : null,
            }
          : null,
        maxModuleBytes: maxModuleBytesFor(this.features()),
      });
    }
    if (targets.length === 0) return;
    const plan = await planLinks(fxb, targets, groupModuleGenerator(await this.getToolchain()));
    const fresh: LinkPlan = { ...plan, perTarget: plan.perTarget.filter((l) => this.memberModulesSent.needsSend(l)) };
    const rep = await this.run(() => sendModulesViaMesh(this.client, fresh));
    for (const l of fresh.perTarget) {
      if (!rep.stale.includes(l.target.name) && !rep.failed.some((f) => f.member === l.target.name)) this.memberModulesSent.noteSent(l);
    }
    const prior = this.links.get(importHash);
    const warnings = [...plan.warnings, ...rep.warnings];
    if (prior) this.links.set(importHash, { ...prior, warnings: [...new Set([...prior.warnings, ...warnings])] });
    this.memberLinks.set(importHash, { targets: plan.perTarget, warnings, sends: rep.sends });
  }

  /** The last member module send of each core (by import hash), for deploy results. */
  private readonly memberLinks = new Map<number, { targets: TargetLink[]; warnings: string[]; sends: number }>();

  /** What linking `fxb` here (and through this gateway, to its members) did: per-target
   * missing groups and the warning lines; undefined when it wasn't linked here. */
  groupLinkOf(fxb: Uint8Array): { self?: GroupLink; members?: { name: string; missing: string[] }[]; warnings: string[] } | undefined {
    const { importHash } = coreImports(fxb);
    if (!importHash) return undefined;
    const self = this.links.get(importHash);
    const mem = this.memberLinks.get(importHash);
    if (!self && !mem) return undefined;
    return {
      ...(self ? { self } : {}),
      ...(mem ? { members: mem.targets.map((t) => ({ name: t.target.name, missing: t.missing })) } : {}),
      warnings: [...new Set([...(self?.warnings ?? []), ...(mem?.warnings ?? [])])],
    };
  }

  /** compile_effect's per-player `groups` block (§5.3): what the core queries and how it
   * would link here, without sending anything. Null for a core without group queries. */
  async groupsCompileView(fxb: Uint8Array): Promise<Record<string, unknown> | null> {
    const { imports } = coreImports(fxb);
    if (imports.length === 0) return null;
    const view: Record<string, unknown> = {
      used: [...new Set(imports.map((i) => i.group))],
      imports: imports.map((i) => ({ slot: i.slot, fn: i.fn, group: i.group })),
    };
    if (!this.has("fx_link")) return { ...view, missing: "unknown", refused: linkUnsupportedMessage(this.deviceName) };
    let groups: DeviceGroupsInfo;
    try {
      groups = await this.groupsInfo();
    } catch {
      return { ...view, missing: "unknown" };
    }
    const target: LinkTarget = {
      id: this.client.welcome?.mac || this.deviceName,
      name: this.deviceName,
      groups,
      maxModuleBytes: maxModuleBytesFor(this.features()),
    };
    const plan = await planLinks(fxb, [target], groupModuleGenerator(await this.getToolchain()));
    const l = plan.perTarget[0]!;
    const m = l.module;
    return {
      ...view,
      missing: l.missing,
      ...(l.dropped.length ? { dropped: l.dropped } : {}),
      module_bytes: m?.fxm.length ?? 0,
      encodings: Object.fromEntries((m?.slots ?? []).filter((x) => x.state === "ok").map((x) => [x.sym.slice(x.sym.indexOf(":") + 1), x.encoding])),
      ...(plan.warnings.length ? { warnings: plan.warnings } : {}),
    };
  }

  /** This fixture's group module for `fxb` (preview linking, compare_with_preview): what
   * linkGroups would send, without sending it. Null without group queries. */
  async groupModuleFor(
    fxb: Uint8Array,
  ): Promise<{ fxm: Uint8Array; moduleHash: number; groupsHash: number; missing: string[]; notes: string[] } | null> {
    if (coreImports(fxb).imports.length === 0) return null;
    const groups = await this.groupsInfo();
    const target: LinkTarget = { id: this.deviceName, name: this.deviceName, groups, maxModuleBytes: maxModuleBytesFor(this.features()) };
    const plan = await planLinks(fxb, [target], groupModuleGenerator(await this.getToolchain()));
    const l = plan.perTarget[0]!;
    const m = l.module;
    return {
      fxm: m?.fxm ?? new Uint8Array(0),
      moduleHash: m?.moduleHash ?? 0,
      groupsHash: groups.groupsHash,
      missing: l.missing,
      notes: plan.warnings.filter((w) => !w.startsWith("group '")),
    };
  }

  /** This fixture's groups for get_groups (§6). */
  async getGroups(): Promise<Record<string, unknown>> {
    const g = await this.groupsInfo();
    return groupsView(g);
  }

  /** Write this fixture's groups (set_groups, §6): validated and normalized, then
   * submit_groups (the device drops its old modules), the host cache updated, and the
   * loaded group effects relinked at once (D-708). `null`: clear them. */
  async setGroups(doc: LedGroupsDoc | null): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    if (!this.has("led_groups")) {
      throw new ToolError(`${this.deviceName}: update the firmware to store groups (this firmware has no LED groups)`);
    }
    const before = await this.groupsInfo();
    const ledCount = before.ledCount;
    if (!before.mapId) throw new ToolError(`${this.deviceName} has no stored map: map it in the app first`);
    let sent: LedGroupsDoc | null = null;
    if (doc && doc.groups.length > 0) {
      const d = normalizeGroups({ mapId: before.mapId, groups: doc.groups });
      const issues = validateGroups(d, ledCount);
      if (issues.length) throw new ToolError(`the groups aren't valid:\n${issues.map((i) => `- ${i.msg}`).join("\n")}`);
      await this.run(() => this.client.submitGroups(d));
      sent = d;
    } else {
      await this.run(() => this.client.clearGroups());
    }
    this.modulesSent.forget(this.client.welcome?.mac || this.deviceName);
    const after = await this.groupsInfo(true);
    const gen = groupModuleGenerator(await this.getToolchain());
    const relinked = await this.run(() =>
      relinkAfterGroupsChange(this.client, sent ?? { mapId: before.mapId, groups: [] }, gen, ledCount),
    ).catch((e: unknown) => ({ decks: [], skipped: `relink failed: ${(e as Error).message}` }) as RelinkReport);
    return { ...groupsView(after), relinked };
  }

  /** Upload an effect (client.submitEffect), its group module first (linkGroups). */
  private async submitFx(effectId: string, fxb: Uint8Array, activate = true, deck = 0, hold = false): Promise<void> {
    await this.linkGroups(fxb);
    await this.run(() => this.client.submitEffect(effectId, fxb, activate, deck, hold));
  }

  /** Compile, then upload + (optionally) activate on deck A (the persisted deck).
   * Remembers what it replaced. When the crossfade was showing deck B, it snaps
   * back to A (the new effect) and the effect on B stays parked there — the
   * rollback target. `compiled` skips the compile when the caller already has
   * this player's build. */
  async deployEffect(effectId: string, source: string, activate: boolean, compiled?: CompileOutcome) {
    this.assertUnlocked();
    const c = compiled ?? (await this.compile(source));
    if (!c.ok) {
      const d = c.diagnostics.map((x) => `${x.line}:${x.col}: ${x.msg}`).join("\n");
      throw new ToolError(`the effect doesn't compile:\n${d}`);
    }
    const wasLive = activate ? this.liveDeck() : 0;
    await this.submitFx(effectId, c.fxb, activate);
    if (activate) {
      this.activatedAt = performance.now();
      this.effectGen++;
      const outgoing = this.current ?? (wasLive === 1 ? await this.deviceHeld(1) : null);
      // Deck A was just overwritten; an outgoing effect on deck B is still there.
      this.previous = outgoing ? { ...outgoing, onDevice: outgoing.deck === 1 } : null;
      this.current = { effectId, fxb: c.fxb, deck: 0, source, uniforms: c.uniforms, values: new Map() };
      if (wasLive === 1 || (this.xf ?? 0) > 0) await this.snapCrossfade(0);
      this.live = 0;
      await this.sendActivationValues(this.current);
    }
    const groups = await this.groupsResult(effectId, c.fxb);
    return {
      effect_id: effectId,
      bytecode_bytes: c.bytecodeBytes,
      uniforms: c.uniforms.map((u) => u.name),
      ...(groups ? { groups } : {}),
    };
  }

  /**
   * Step 1 of a deploy that starts on several players at once (D-650): load the effect
   * onto the IDLE deck without showing it — the running effect keeps playing untouched —
   * with its default uniform values. Deck B (the usual idle deck) takes it parked, so its
   * state starts at the switch, on every player at once. Deck A (idle only while deck B
   * shows) takes it running unseen behind the crossfade: a parked deck-A upload is
   * persisted parked and would come back dark after a reboot. Nothing running: deck B
   * too (an effect loaded on deck A would show at once). Changes nothing this session
   * tracks until {@link startDeploy}: if the start never comes, the running effect stays.
   */
  async cueDeploy(effectId: string, source: string, compiled: CompileOutcome): Promise<DeployCue> {
    this.assertUnlocked();
    this.requireDecks();
    if (!compiled.ok) throw new ToolError("the effect doesn't compile");
    const t0 = performance.now();
    const st = await this.deckStatus();
    const rtt = this.has("list_effects") ? performance.now() - t0 : 0;
    const from = st.live;
    const fromPos = from === 1 ? 1 : 0;
    // A half-way crossfade left by the app: settle on the showing side first (as a
    // crossfade_to cue does), so the idle deck really is unseen.
    if (from !== null && Math.abs(this.crossfadePosition() - fromPos) > 1e-3) await this.snapCrossfade(fromPos);
    const outgoing =
      from === null
        ? null
        : this.current?.deck === from && this.current.effectId === st.decks[from]!.effect_id
          ? this.current
          : await this.deviceHeld(from);
    const common = {
      effectId,
      from,
      bytecodeBytes: compiled.bytecodeBytes,
      uniformNames: compiled.uniforms.map((u) => u.name),
      rttMs: Math.max(rtt, this.clock?.rttMs ?? 0),
      outgoing,
    };
    // Held for deck A (D-680): the start loads it there on its frame, the running effect
    // playing until then. A player that can't hold it now (a mesh share staged, no heap)
    // takes the idle deck as before.
    if (this.has("fx_hold")) {
      try {
        await this.submitFx(effectId, compiled.fxb, true, 0, true);
        const incoming: Deployed = { effectId, fxb: compiled.fxb, deck: 0, source, uniforms: compiled.uniforms, values: new Map() };
        return { ...common, deck: 0, parked: false, held: true, incoming };
      } catch (e) {
        if (!(e instanceof ToolError && /\b(busy|no_memory)\b/.test(e.message))) throw e;
      }
    }
    const deck: Deck = from === 1 ? 0 : 1;
    const parked = deck === 1;
    try {
      await this.submitFx(effectId, compiled.fxb, !parked, deck);
    } catch (e) {
      if (e instanceof ToolError && /too large|effect_too_large/.test(e.message)) throw new DeckRoomError(e.message);
      throw e;
    }
    const incoming: Deployed = { effectId, fxb: compiled.fxb, deck, source, uniforms: compiled.uniforms, values: new Map() };
    await this.sendActivationValues(incoming);
    return { ...common, deck, parked, held: false, incoming };
  }

  /**
   * Step 2: switch to the cued effect — at `at` on the shared time base (every message
   * of the switch lands on the same frame), else on arrival. A parked deck starts
   * running and the crossfade cuts to it on that frame: no dark frame, no blend. The
   * effect that was showing stays loaded on its deck: the rollback target.
   */
  async startDeploy(cue: DeployCue, at?: Scheduled): Promise<{ deck: "A" | "B"; scheduled: boolean }> {
    this.assertUnlocked();
    const t = this.applyAtMs(at);
    if (cue.held) {
      // Its start values (the VM starts every uniform at 0): scheduled for the instant
      // ("fx_values_for": applied right after the load, on its frame, never on the
      // outgoing effect). The set_effect naming it is its start; without a time the player
      // loads it before answering, and the values follow, as after any upload.
      const values = startValues(cue.incoming);
      const timedValues = t !== undefined && this.has("fx_values_for");
      if (timedValues && values.length) await this.run(async () => this.sendUniforms(values, false, 0, t, cue.effectId));
      await this.run(() => this.client.setEffect(cue.effectId, 0, t));
      if (!timedValues && values.length) await this.run(async () => this.sendUniforms(values, false, 0));
      // A crossfade left on deck B cuts back on the same frame (after the load).
      if (cue.from === 1 || this.crossfadePosition() > 1e-3) await this.snapCrossfade(0, undefined, t);
    } else {
      if (cue.parked) await this.run(() => this.client.setEffect(cue.effectId, cue.deck, t));
      await this.snapCrossfade(cue.deck === 1 ? 1 : 0, undefined, t);
    }
    this.effectGen++;
    this.activatedAt = performance.now();
    // A held load overwrote deck A: the previous effect stays loaded only on deck B.
    this.previous = cue.outgoing ? { ...cue.outgoing, onDevice: !cue.held || cue.outgoing.deck === 1 } : null;
    this.current = { ...cue.incoming, onDevice: false };
    this.live = cue.deck;
    return { deck: cue.deck === 1 ? "B" : "A", scheduled: t !== undefined };
  }

  /**
   * Step 3, when the effect started on deck B: put it on deck A too, the deck a reboot
   * resumes (and the one the JIT compiles). It is uploaded there running, unseen behind
   * the crossfade, with the same uniform values. `move` (an effect without `state` or
   * buffers): its output is a function of time, uniforms and the LED alone, so the copy
   * on A shows exactly what B does — cut to it and clear deck B; nothing visible
   * changes. Without `move` (an effect with state, which a cut would restart: a jump) it
   * keeps showing on deck B, and the copy on A is only what a reboot brings back. Either
   * way the effect that ran before is overwritten on deck A, so rollback re-uploads it
   * (as after any deploy). Throws when deck A can't take it (it stays on deck B alone,
   * the previous effect still on deck A).
   */
  async settleOnDeckA(effectId: string, move: boolean): Promise<void> {
    this.assertUnlocked();
    const cur = this.current;
    if (!cur || cur.deck !== 1 || cur.effectId !== effectId || !cur.fxb || this.liveDeck() !== 1) {
      throw new ToolError(`${effectId} isn't the effect showing on deck B`);
    }
    const fxb = cur.fxb;
    await this.submitFx(effectId, fxb, true, 0);
    // Deck A no longer holds the effect that ran before.
    this.previous = this.previous ? { ...this.previous, onDevice: false } : null;
    const onA: Deployed = { ...cur, deck: 0, onDevice: false, values: new Map() };
    await this.sendActivationValues(onA, cur.values);
    if (!move) return;
    await this.snapCrossfade(0);
    this.current = onA;
    this.live = 0;
    this.effectGen++;
    // Deck B: the first "" parks it, the second clears it (frees its buffers and the
    // video-texture region it shares).
    await this.run(() => this.client.setEffect("", 1));
    await this.run(() => this.client.setEffect("", 1));
  }

  // -- through a mesh gateway (meshDeploy.ts; docs/design/synced-show.md "Deploys") ----

  /** The next op id this session puts on a mesh_send (below the gateway's own, 0x4000_0000
   * up, and clear of its catch-up ops). */
  private meshOpNext = 0;
  private meshOpId(): number {
    this.meshOpNext = (this.meshOpNext + 1) & 0x0fff_ffff;
    return (0x1000_0000 | this.meshOpNext) >>> 0;
  }

  /**
   * Share an effect with this fixture's mesh (M6 `mesh_send{submit_effect}`), and wait for
   * the gateway's per-member answer (its pushed mesh.result). `o` as MeshShareOptions:
   * deck, activate, nodes, hold (a cue), applyAtMs (a timed switch). The direct reply (the
   * load's result_ready, or a refusal: MeshSendRefused) is awaited on the session's queue;
   * the members' answer after it, off the queue.
   */
  async meshShare(effectId: string, fxb: Uint8Array, o: MeshShareOptions, timeoutMs = 20_000): Promise<MeshResultInfo> {
    // Group modules first (§5.2): the gateway's own directly, each member's through the
    // mesh, before the share loads the core anywhere.
    await this.linkGroups(fxb);
    await this.linkMembers(fxb, o.nodes);
    const opId = this.meshOpId();
    let off: () => void = () => undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answered = new Promise<MeshResultInfo>((resolve, reject) => {
      timer = setTimeout(() => {
        off();
        reject(new ToolError(`the mesh gateway sent no members' answer for the effect within ${Math.round(timeoutMs / 1000)} s`));
      }, timeoutMs);
      off = this.client.onMeshResult((r) => {
        if ((r.opId ?? 0) >>> 0 !== opId) return;
        clearTimeout(timer);
        off();
        resolve(r);
      });
    });
    answered.catch(() => undefined);
    try {
      await this.run(() => this.client.meshShareEffect(effectId, fxb, { ...o, opId, wantReply: true }));
    } catch (e) {
      clearTimeout(timer);
      off();
      throw e;
    }
    const r = await answered;
    const err = meshResultError(r);
    if (err) throw new ToolError(`the mesh gateway: ${err}`);
    return r;
  }

  /** Relay one small change to this fixture's mesh (`mesh_send`), the gateway applying it
   * too, and return the members' answers. With `applyAtMs` in `msg` it lands on that frame
   * everywhere (lead 0: the gateway leaves it alone); without, `leadMs` ahead on the show
   * clock. */
  async meshControl(msg: { type: string } & Record<string, unknown>, targets: { nodes?: number[] }, leadMs = MESH_LEAD_MS): Promise<MeshResultInfo> {
    const r = await this.run(() =>
      this.client.meshSend(msg as unknown as ClientMessage, {
        ...(targets.nodes?.length ? { nodes: targets.nodes } : {}),
        leadMs: msg["applyAtMs"] !== undefined ? 0 : leadMs,
        timeoutMs: 2500,
      }),
    );
    const err = meshResultError(r);
    if (err) throw new ToolError(`the mesh gateway: ${err}`);
    return r;
  }

  /** Relay `values` for `deck` to the mesh (and this fixture), as many set_uniforms as
   * one mesh packet each takes ({@link meshUniformMessages}); `o` as there. Returns the
   * last one's answers (undefined: no values). */
  async meshSendValues(
    values: readonly UniformValueFlat[],
    deck: Deck,
    targets: { nodes?: number[] },
    o: { effectId?: string; applyAtMs?: number } = {},
  ): Promise<MeshResultInfo | undefined> {
    let r: MeshResultInfo | undefined;
    for (const m of meshUniformMessages(values, deck, o)) r = await this.meshControl(m, targets);
    return r;
  }

  /**
   * deploy_effect's step 1 on a mesh (meshDeploy.ts): load the effect on every targeted
   * member through this fixture without showing it, as {@link cueDeploy} does on one
   * player. A gateway with "mesh_cue" holds it (every member fetches it; nothing loads)
   * for a switch straight onto deck A at the shared instant: the deck a reboot resumes and
   * the JIT compiles, so there is no deck-B detour (desk D-680) — unless deck B is showing,
   * when it loads on deck A at once, unseen, and the switch is the crossfade cut. An older
   * gateway shares it onto the idle deck of every member (deck B parked, or deck A
   * running unseen), as cueDeploy does; the switch is then relayed set_effect +
   * set_crossfade. `cued` is each member's answer (OK: holds it / loaded it).
   */
  async meshCueDeploy(effectId: string, source: string, compiled: CompileOutcome, targets: { nodes?: number[] }): Promise<MeshDeployCue> {
    this.assertUnlocked();
    this.requireDecks();
    if (!compiled.ok) throw new ToolError("the effect doesn't compile");
    const t0 = performance.now();
    const st = await this.deckStatus();
    const rtt = this.has("list_effects") ? performance.now() - t0 : 0;
    const from = st.live;
    const fromPos = from === 1 ? 1 : 0;
    if (from !== null && Math.abs(this.crossfadePosition() - fromPos) > 1e-3) {
      await this.meshControl({ type: "set_crossfade", position: fromPos, mode: this.crossfadeMode() }, targets);
      this.xf = fromPos;
    }
    const held = deviceHasMeshCue(this.client.welcome as unknown as { features?: string[] }) && from !== 1;
    const deck: Deck = held || from === 1 ? 0 : 1;
    const parked = !held && deck === 1;
    const outgoing =
      from === null
        ? null
        : this.current?.deck === from && this.current.effectId === st.decks[from]!.effect_id
          ? this.current
          : await this.deviceHeld(from);
    let r: MeshResultInfo;
    try {
      r = await this.meshShare(effectId, compiled.fxb, { deck, activate: !parked, ...(held ? { hold: true } : {}), ...targets });
    } catch (e) {
      if (e instanceof ToolError && /too large|effect_too_large/.test(e.message)) throw new DeckRoomError(e.message);
      throw e;
    }
    const incoming: Deployed = { effectId, fxb: compiled.fxb, deck, source, uniforms: compiled.uniforms, values: new Map() };
    return {
      effectId,
      kind: held ? "held" : "deck",
      deck,
      parked,
      from,
      bytecodeBytes: compiled.bytecodeBytes,
      uniformNames: compiled.uniforms.map((u) => u.name),
      rttMs: Math.max(rtt, this.clock?.rttMs ?? 0),
      targets,
      cued: r,
      incoming,
      outgoing,
    };
  }

  /**
   * Step 2 on a mesh: switch every member at `at` on the shared time base (the mesh's
   * show clock maps the gateway's time base, mesh.md §6.3, so one apply_at holds for the
   * gateway, its members and every standalone lamp). A held cue: the timed share of the
   * same effect (no fetch: they hold it). A deck cue: set_effect on the parked deck, then
   * (once acknowledged: a member that missed it must not be cut to a parked, dark deck)
   * the crossfade cut, both relayed with that apply_at. `switched` is each member's answer
   * to the switch (late: it loaded after the instant).
   */
  async meshStartDeploy(
    cue: MeshDeployCue,
    at?: Scheduled,
    o: { values?: readonly UniformValueFlat[]; valuesFor?: boolean } = {},
  ): Promise<{ deck: "A" | "B"; scheduled: boolean; switched: MeshResultInfo; values?: "with the switch" | "before the switch" | "after the switch" }> {
    this.assertUnlocked();
    const t = this.applyAtMs(at);
    const timed = t !== undefined ? { applyAtMs: t } : {};
    const mode = this.crossfadeMode();
    // Start values: always with a timed switch that can carry them; otherwise only when
    // they aren't the effect's defaults, which a load starts with anyway.
    const values = o.values ?? [];
    const plain = !values.some((v) => {
      const u = cue.incoming.uniforms.find((x) => x.slot === v.slot);
      return !u || JSON.stringify(v.value) !== JSON.stringify(u.default);
    });
    let how: "with the switch" | "before the switch" | "after the switch" | undefined;
    let switched: MeshResultInfo;
    if (cue.kind === "held") {
      // The start values (D-687) ride the switch: scheduled for its instant and for this
      // effect only, so every member (and this fixture) applies them right after the load,
      // on the same frame ("fx_values_for"). Without that they'd land on the outgoing
      // effect first: they go once the members answered the switch instead.
      const withSwitch = values.length > 0 && t !== undefined && o.valuesFor === true;
      if (withSwitch) {
        await this.meshSendValues(values, 0, cue.targets, { effectId: cue.effectId, applyAtMs: t });
        how = "with the switch";
      }
      switched = await this.meshShare(cue.effectId, cue.incoming.fxb!, { deck: 0, activate: true, ...timed, ...cue.targets });
      if (values.length > 0 && !withSwitch && !plain) {
        await this.meshSendValues(values, 0, cue.targets, o.valuesFor ? { effectId: cue.effectId } : {});
        how = "after the switch";
      }
    } else {
      // Loaded on the idle deck already: its start values go there before the switch.
      if (values.length > 0 && !plain) {
        await this.meshSendValues(values, cue.deck, cue.targets, o.valuesFor ? { effectId: cue.effectId } : {});
        how = "before the switch";
      }
      let targets = cue.targets;
      let started: MeshResultInfo | undefined;
      if (cue.parked) {
        started = await this.meshControl({ type: "set_effect", effectId: cue.effectId, deck: cue.deck, ...timed }, cue.targets);
        const all = started.members ?? [];
        const acked = all.filter((m) => String(m.status ?? "MESH_MEMBER_OK") === "MESH_MEMBER_OK").map((m) => m.node);
        if (acked.length < all.length && acked.length <= 8) targets = { nodes: acked };
      }
      const cut = await this.meshControl({ type: "set_crossfade", position: cue.deck === 1 ? 1 : 0, mode, ...timed }, targets);
      // A member that didn't take the set_effect got no cut either: it shows what it did.
      switched = started ? { ...cut, members: started.members ?? [] } : cut;
      this.xf = cue.deck === 1 ? 1 : 0;
      this.xfMode = mode;
    }
    this.effectGen++;
    this.activatedAt = performance.now();
    // Held: deck A's effect was replaced on every device (no rollback target there).
    this.previous = cue.outgoing ? { ...cue.outgoing, onDevice: !(cue.kind === "held" && cue.outgoing.deck === 0) } : null;
    this.current = { ...cue.incoming, onDevice: false };
    if (values.length) noteChunks(this.current.values, values);
    this.live = cue.deck;
    return { deck: cue.deck === 1 ? "B" : "A", scheduled: t !== undefined, switched, ...(how ? { values: how } : {}) };
  }

  /** The start values of a cued effect (its defaults, or `known` ones: a rollback's). */
  cueValues(cue: MeshDeployCue | DeployCue, known?: Map<number, number[]>): UniformValueFlat[] {
    return startValues(cue.incoming, known);
  }

  /**
   * Step 3 on a mesh, after an older gateway's switch to deck B: as {@link settleOnDeckA},
   * through the mesh. The copy on deck A is a share loaded at once (unseen: deck B shows);
   * `move` (no state, no buffers) then cuts to it and clears deck B. Returns the share's
   * answers.
   */
  async meshSettleOnDeckA(cue: MeshDeployCue, move: boolean): Promise<MeshResultInfo> {
    this.assertUnlocked();
    const cur = this.current;
    if (!cur || cur.deck !== 1 || cur.effectId !== cue.effectId || !cur.fxb) throw new ToolError(`${cue.effectId} isn't the effect showing on deck B`);
    const r = await this.meshShare(cue.effectId, cur.fxb, { deck: 0, activate: true, ...cue.targets });
    this.previous = this.previous ? { ...this.previous, onDevice: false } : null;
    if (!move) return r;
    await this.meshControl({ type: "set_crossfade", position: 0, mode: this.crossfadeMode() }, cue.targets);
    this.xf = 0;
    this.current = { ...cur, deck: 0, onDevice: false, values: new Map() };
    this.live = 0;
    this.effectGen++;
    // Deck B: the first "" parks it, the second clears it (as settleOnDeckA).
    await this.meshControl({ type: "set_effect", effectId: "", deck: 1 }, cue.targets);
    await this.meshControl({ type: "set_effect", effectId: "", deck: 1 }, cue.targets);
    return r;
  }

  /**
   * rollback_effect on a mesh (D-686), step 1, through this fixture: get the effect that
   * ran before the last deploy or crossfade ready on every targeted member, showing
   * nothing new yet. Still loaded on the other deck of every member (after crossfade_to):
   * nothing to load, the start fades back to it. Otherwise its bytecode is shared again
   * exactly as deploy_effect does ({@link meshCueDeploy}: held for a switch straight onto
   * deck A, or on the idle deck), and the start switches to it with its last-known values.
   * With nothing to restore the start turns the effect off.
   */
  async meshRollbackCue(targets: { nodes?: number[] }): Promise<MeshRollback> {
    this.assertUnlocked();
    const prev = this.previous;
    if (prev?.onDevice && this.decksUsable()) return { kind: "fade", prev, rttMs: this.clock?.rttMs ?? 0 };
    if (prev?.fxb && this.decksUsable()) {
      const compiled: CompileOutcome = {
        ok: true,
        diagnostics: [],
        warnings: undefined,
        uniforms: prev.uniforms,
        bytecodeBytes: prev.fxb.length,
        textures: [],
        fxb: prev.fxb,
      };
      const cue = await this.meshCueDeploy(prev.effectId, prev.source ?? "", compiled, targets);
      return { kind: "share", prev, cue, rttMs: cue.rttMs };
    }
    return { kind: "off", rttMs: this.clock?.rttMs ?? 0 };
  }

  /**
   * rollback_effect on a mesh, step 2: at `at` on the shared time base (every member and
   * every other mesh and lamp rolled back together), fade back over `seconds` (one glide
   * with `glide`), or switch to the re-shared effect with its last-known values as start
   * values (riding the switch with `valuesFor`, as a deploy's: D-687), or turn it off.
   * Returns what happened and the members' answers to the switch.
   */
  async meshRollbackStart(
    r: MeshRollback,
    targets: { nodes?: number[] },
    at: Scheduled | undefined,
    o: { seconds: number; glide: boolean; valuesFor: boolean },
  ): Promise<{ restored: string | null; how: string; deck?: "A" | "B"; members?: MeshResultInfo; note?: string }> {
    this.assertUnlocked();
    this.effectGen++;
    this.activatedAt = performance.now();
    const t = this.applyAtMs(at);
    if (r.kind === "fade") {
      const prev = r.prev;
      await this.meshControl({ type: "set_effect", effectId: prev.effectId, deck: prev.deck, ...(t !== undefined ? { applyAtMs: t } : {}) }, targets);
      const f = await this.meshFadeCrossfade(prev.deck === 1 ? 1 : 0, o.seconds, targets, {
        curve: "ease",
        glide: o.glide,
        ...(at ? { at } : {}),
      });
      this.swapIfParked(prev.deck);
      this.live = prev.deck;
      return {
        restored: prev.effectId,
        deck: prev.deck === 1 ? "B" : "A",
        how: o.seconds > 0 ? `faded back over ${o.seconds} s${f.glide ? " (one glide on every lamp)" : ""}` : "switched back",
        members: f.members,
      };
    }
    if (r.kind === "share") {
      const st = await this.meshStartDeploy(r.cue, at, { values: startValues(r.cue.incoming, r.prev.values), valuesFor: o.valuesFor });
      let note: string | undefined;
      if (st.deck === "B") {
        // As a deploy that started on deck B: a copy on deck A is what a reboot brings back.
        try {
          await this.meshSettleOnDeckA(r.cue, false);
        } catch (e) {
          note = `it runs on FX deck B; deck A couldn't take a copy (${(e as Error).message}), so a reboot brings back the effect before it`;
        }
      }
      return {
        restored: r.prev.effectId,
        deck: st.deck,
        how: `shared again through the gateway and switched to ${st.scheduled ? "on one scheduled frame" : "together"}${st.values ? ` (its last values ${st.values})` : ""}`,
        members: st.switched,
        ...(note ? { note } : {}),
      };
    }
    const members = await this.meshControl({ type: "set_effect", effectId: "", deck: 0, ...(t !== undefined ? { applyAtMs: t } : {}) }, targets);
    this.current = null;
    return { restored: null, how: "turned off", members, note: "no earlier effect was deployed by this bridge; the effect was turned off" };
  }

  /**
   * crossfade_to's cue on a mesh: as {@link cueCrossfade}, through this fixture. The new
   * effect is shared onto the idle deck of every member, running unseen behind the
   * crossfade (deck B too: a mesh share loads either deck); without new source the effect
   * already waiting there is selected with a relayed set_effect. Uniforms go as one relayed
   * set_uniforms (it must fit one mesh packet). `members`: the members' answers.
   */
  async meshCueCrossfade(
    effectId: string,
    source: string | undefined,
    compiled: CompileOutcome | undefined,
    targets: { nodes?: number[] },
    uniforms?: Record<string, UniformInput>,
    opts: { reuseLoaded?: boolean } = {},
  ): Promise<CueResult & { members: MeshResultInfo }> {
    this.assertUnlocked();
    this.requireDecks();
    this.effectGen++;
    const st = await this.deckStatus();
    const from: Deck = st.live ?? 1;
    const to: Deck = st.live === null ? 0 : from === 0 ? 1 : 0;
    const fromPos = from === 0 ? 0 : 1;
    if (st.live !== null && Math.abs(this.crossfadePosition() - fromPos) > 1e-3) {
      await this.meshControl({ type: "set_crossfade", position: fromPos, mode: this.crossfadeMode() }, targets);
      this.xf = fromPos;
    }
    const outgoing =
      st.live === null
        ? null
        : this.current?.deck === from && this.current.effectId === st.decks[from]!.effect_id
          ? this.current
          : await this.deviceHeld(from);
    if (compiled && opts.reuseLoaded && st.decks[to]!.effect_id === effectId) compiled = undefined;
    let incoming: Deployed;
    let members: MeshResultInfo;
    if (compiled) {
      if (!compiled.ok) throw new ToolError("the effect doesn't compile");
      members = await this.meshShare(effectId, compiled.fxb, { deck: to, activate: true, ...targets });
      incoming = { effectId, fxb: compiled.fxb, deck: to, uniforms: compiled.uniforms, values: new Map() };
      if (source !== undefined) incoming.source = source;
    } else {
      if (st.decks[to]!.effect_id !== effectId) {
        throw new ToolError(`"${effectId}" isn't loaded on the idle deck ${to === 1 ? "B" : "A"} (it holds ${st.decks[to]!.effect_id ?? "nothing"}): pass its source`);
      }
      members = await this.meshControl({ type: "set_effect", effectId, deck: to }, targets);
      incoming =
        (this.previous?.onDevice && this.previous.deck === to ? this.previous : null) ??
        (await this.deviceHeld(to)) ?? { effectId, fxb: undefined, deck: to, uniforms: [], values: new Map() };
    }
    if (uniforms && Object.keys(uniforms).length) {
      const a = await this.activeEffect(to);
      const wire = resolve(a.uniforms, uniforms);
      await this.meshSendValues(wire, to, targets);
      noteChunks(incoming.values, wire);
    }
    this.previous = outgoing ? { ...outgoing, onDevice: true } : this.previous?.deck === from ? this.previous : null;
    this.current = { ...incoming, onDevice: false };
    if (st.live === null) {
      await this.meshControl({ type: "set_crossfade", position: 0, mode: this.crossfadeMode() }, targets);
      this.xf = 0;
    }
    return {
      from_deck: from,
      to_deck: to,
      outgoing: outgoing?.effectId ?? null,
      incoming: effectId,
      uploaded: compiled !== undefined,
      ...(compiled ? { bytecode_bytes: compiled.bytecodeBytes } : {}),
      from: st.live === null ? 0 : fromPos,
      to: to === 1 ? 1 : 0,
      members,
    };
  }

  /**
   * crossfade_to's fade on a mesh: as {@link fadeCrossfade}, through this fixture. With
   * `glide` (every targeted member runs this gateway's firmware, which has "xf_ramp":
   * meshDeploy.ts) it is ONE relayed glide every member and this fixture advance on every
   * frame from the same scheduled instant (frame-smooth, the same mix on the same frame
   * everywhere), then the end position at the end instant. Otherwise each step is a relayed
   * set_crossfade scheduled on the shared time base, acknowledged by the members before
   * the next, so the step rate is what the mesh carries (at most `hz`, default 30). Returns
   * the last message's answers.
   */
  async meshFadeCrossfade(
    target: number,
    seconds: number,
    targets: { nodes?: number[] },
    opts: {
      curve?: Curve;
      mode?: number;
      t0?: number;
      from?: number;
      hz?: number;
      at?: Scheduled;
      sleep?: (ms: number) => Promise<void>;
      glide?: boolean;
      /** EXPERIMENTAL (P4 lamps): blend the glide on the 2-D accelerator (SetCrossfade.ppa_blend; not bit-exact). */
      ppaBlend?: boolean;
    } = {},
  ): Promise<{ from: number; to: number; seconds: number; steps: number; glide?: boolean; members: MeshResultInfo }> {
    this.assertUnlocked();
    this.requireDecks();
    if (!(seconds >= 0 && seconds <= 600)) throw new ToolError("seconds must be within 0..600");
    const mode = opts.mode ?? this.crossfadeMode();
    const from = opts.from ?? this.crossfadePosition();
    const at = opts.at && this.canApplyAt() ? opts.at : undefined;
    const t0 = at?.atHubMs ?? opts.t0 ?? performance.now();
    const lead = at ? (at.leadMs ?? Math.max(0, t0 - performance.now())) : 0;
    const hz = Math.max(1, Math.min(opts.hz ?? 30, 30));
    const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const curve = opts.curve ?? "ease";
    if (seconds > 0 && opts.glide) {
      const r = await this.glideCrossfade(
        target,
        seconds,
        { curve, mode, from, t0, lead, sleep, ...(at ? { at } : {}), ...(opts.ppaBlend ? { ppaBlend: true } : {}) },
        (m) => this.meshControl(m, targets),
      );
      this.live = target >= 0.5 ? 1 : 0;
      return { from: +from.toFixed(3), to: target, seconds, steps: r.steps, glide: true, members: r.sent as MeshResultInfo };
    }
    let steps = 0;
    if (seconds > 0) {
      for (;;) {
        const tStep = performance.now();
        const u = (tStep + lead - t0) / (seconds * 1000);
        if (u >= 1) break;
        const pos = from + (target - from) * curveAt(curve, u);
        const stepAt = at ? applyAtOf(at, tStep + lead) : undefined;
        await this.meshControl({ type: "set_crossfade", position: pos, mode, ...(stepAt !== undefined ? { applyAtMs: stepAt } : {}) }, targets);
        this.xf = pos;
        steps++;
        const wait = 1000 / hz - (performance.now() - tStep);
        if (wait > 0) await sleep(wait);
      }
    }
    const endAt = at ? applyAtOf(at, t0 + seconds * 1000) : undefined;
    const members = await this.meshControl({ type: "set_crossfade", position: target, mode, ...(endAt !== undefined ? { applyAtMs: endAt } : {}) }, targets);
    this.xf = Math.min(1, Math.max(0, target));
    this.xfMode = mode;
    this.live = target >= 0.5 ? 1 : 0;
    return { from: +from.toFixed(3), to: target, seconds, steps: steps + 1, members };
  }

  /** Select the active effect ("off" clears it). An id activates the effect
   * loaded under it — on the live deck, or on the other deck when that is where
   * it is parked (then the crossfade snaps to it). */
  async setEffect(effectId: string, at?: Scheduled): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    this.effectGen++;
    const id = effectId === "off" ? "" : effectId;
    this.activatedAt = performance.now();
    // Every message of this switch lands on the same frame when scheduled.
    const t = this.applyAtMs(at);
    if (id === "") {
      if (this.current) {
        this.previous = { ...this.current, onDevice: false };
        this.current = null;
      }
      await this.run(() => this.client.setEffect("", 0, t));
      // Deck B: the first "" parks it, so the effect shown there goes dark too.
      if (this.decksUsable() && this.liveDeck() === 1) await this.run(() => this.client.setEffect("", 1, t));
      this.live = 0;
      if ((this.xf ?? 0) > 0 && this.decksUsable()) await this.snapCrossfade(0, undefined, t);
    } else if (this.decksUsable()) {
      const st = await this.deckStatus();
      const on = st.decks.find((d) => d.effect_id === id);
      const deck: Deck = on?.deck ?? st.live ?? 0;
      await this.run(() => this.client.setEffect(id, deck, t));
      if (deck !== (st.live ?? 0)) {
        await this.snapCrossfade(deck === 1 ? 1 : 0, undefined, t);
        this.swapIfParked(deck);
      }
      this.live = deck;
    } else {
      await this.run(() => this.client.setEffect(id, 0, t));
    }
    const a = await this.activeEffect().catch(() => null);
    return { active_effect: a?.effectId || null, ...(this.decksUsable() ? { deck: this.live === 1 ? "B" : "A" } : {}) };
  }

  /** Restore the effect active before the last deploy or crossfade. Still loaded
   * on the other deck (after a crossfade, or a deploy while deck B was showing):
   * fade back to it over `seconds` (0 = at once). Otherwise re-upload its
   * bytecode to deck A, then its last-known uniform values (the defaults where
   * none were set). */
  async rollback(seconds = 0): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    this.effectGen++;
    const prev = this.previous;
    this.activatedAt = performance.now();
    if (prev?.onDevice && this.decksUsable()) {
      await this.run(() => this.client.setEffect(prev.effectId, prev.deck));
      await this.fadeCrossfade(prev.deck === 1 ? 1 : 0, seconds, { curve: "ease" });
      this.swapIfParked(prev.deck);
      this.live = prev.deck;
      return {
        restored: prev.effectId,
        deck: prev.deck === 1 ? "B" : "A",
        how: seconds > 0 ? `faded back over ${seconds} s` : "switched back",
        ...(this.previous ? { rollback_again: `restores ${this.previous.effectId}` } : {}),
      };
    }
    if (prev?.fxb) {
      const fxb = prev.fxb;
      await this.submitFx(prev.effectId, fxb, true);
      if (this.decksUsable() && (this.liveDeck() === 1 || (this.xf ?? 0) > 0)) await this.snapCrossfade(0);
      const outgoing = this.current;
      this.current = { ...prev, deck: 0, onDevice: false };
      this.previous = outgoing?.deck === 1 ? { ...outgoing, onDevice: true } : null;
      this.live = 0;
      const known = prev.values;
      this.current.values = new Map();
      await this.sendActivationValues(this.current, known);
      return { restored: prev.effectId };
    }
    await this.run(() => this.client.setEffect(""));
    this.current = null;
    return { restored: null, note: "no earlier effect was deployed by this bridge; the effect was turned off" };
  }

  // -- decks + crossfade (FUG-110) ------------------------------------------------

  /** Both ends can do two decks + a crossfade. */
  decksUsable(): boolean {
    return this.has("decks") && this.has("crossfade") && DECKS_IN_PROTO;
  }

  private requireDecks(): void {
    if (!this.has("decks") || !this.has("crossfade")) {
      throw new ToolError(`the player's firmware (${this.fwVersion}) has no second FX deck to crossfade with`);
    }
    if (!DECKS_IN_PROTO) throw new ToolError("this agent bundle predates FX decks; update it");
  }

  /** The crossfade position: as this session last set it, else Welcome's. */
  crossfadePosition(): number {
    if (this.xf !== null) return this.xf;
    const w = this.client.welcome as unknown as { crossfade?: number } | null;
    return Math.min(1, Math.max(0, w?.crossfade ?? 0));
  }

  private crossfadeMode(): number {
    if (this.xfMode !== null) return this.xfMode;
    return (this.client.welcome as unknown as { crossfadeMode?: number } | null)?.crossfadeMode ?? 0;
  }

  /** The deck the crossfade shows: what this session set, else from Welcome. */
  liveDeck(): Deck {
    if (!this.decksUsable()) return 0;
    if (this.live !== null) return this.live;
    return this.crossfadePosition() >= 0.5 ? 1 : 0;
  }

  /** Both decks: what is loaded, running and shown (ListEffects when the firmware
   * has it, else this session's own record). */
  async deckStatus(): Promise<DeckStatus> {
    this.requireDecks();
    const pos = this.crossfadePosition();
    const views: DeckView[] = ([0, 1] as const).map((d) => ({
      deck: d,
      name: d === 0 ? "A" : "B",
      effect_id: null,
      active: false,
      visible: false,
    }));
    let inferred = false;
    if (this.has("list_effects")) {
      const l = await this.run(() => this.client.listEffects());
      for (const e of l.effects ?? []) {
        const v = views[e.deck === 1 ? 1 : 0]!;
        v.effect_id = e.effectId || null;
        v.active = e.active;
      }
    } else {
      inferred = true;
      for (const d of [this.current, this.previous]) {
        if (d && (d === this.current || d.onDevice)) {
          views[d.deck]!.effect_id = d.effectId;
          views[d.deck]!.active = true;
        }
      }
    }
    const [a, b] = views as [DeckView, DeckView];
    a.visible = a.active && !(b.active && pos >= 1);
    b.visible = b.active && !(a.active && pos <= 0);
    const live: Deck | null = a.active && b.active ? (pos >= 0.5 ? 1 : 0) : a.active ? 0 : b.active ? 1 : null;
    if (live !== null) this.live = live;
    return { live, crossfade: +pos.toFixed(3), mode: this.crossfadeMode() === 1 ? "hsv" : "rgb", decks: views, ...(inferred ? { inferred } : {}) };
  }

  /** An effect loaded on `deck` that this bridge didn't upload (or forgot): its id
   * and manifest from the device, no bytecode. */
  private async deviceHeld(deck: Deck): Promise<Deployed | null> {
    try {
      const a = await this.activeEffect(deck);
      if (!a.effectId) return null;
      const values = new Map<number, number[]>();
      for (const u of a.uniforms) {
        const v = a.current.get(u.name);
        if (v) noteChunks(values, [{ slot: u.slot, value: v }]);
      }
      return { effectId: a.effectId, fxb: undefined, deck, uniforms: a.uniforms, values, onDevice: true };
    } catch {
      return null;
    }
  }

  /** The crossfade landed on `deck`: if that is where the rollback target was
   * parked, the two swap (rollback again goes back). */
  private swapIfParked(deck: Deck): void {
    if (this.previous?.onDevice && this.previous.deck === deck) {
      const back = this.current;
      this.current = { ...this.previous, onDevice: false };
      this.previous = back && back.deck !== deck ? { ...back, onDevice: true } : null;
    }
  }

  /**
   * Step 1 of a crossfade: load the incoming effect onto the IDLE deck (the one the
   * crossfade isn't showing), running but not yet visible, with its uniform values.
   * The outgoing effect stays loaded and running on its deck — the rollback
   * target. `effectId` alone (no `compiled`) cues the effect already loaded on the
   * idle deck under that id. The fade itself is fadeCrossfade (the hub runs every
   * player's fade on one clock).
   */
  async cueCrossfade(
    effectId: string,
    source: string | undefined,
    compiled: CompileOutcome | undefined,
    uniforms?: Record<string, UniformInput>,
    opts: { reuseLoaded?: boolean } = {},
  ): Promise<CueResult> {
    this.assertUnlocked();
    this.requireDecks();
    this.effectGen++;
    const st = await this.deckStatus();
    // Nothing running: there is nothing to fade from, so the effect goes onto deck
    // A (the persisted one) and simply starts.
    const from: Deck = st.live ?? 1;
    const to: Deck = st.live === null ? 0 : from === 0 ? 1 : 0;
    const fromPos = from === 0 ? 0 : 1;
    // Show only the outgoing deck before the incoming one starts running (a
    // half-way crossfade left by the app would otherwise flash the new effect).
    if (st.live !== null && Math.abs(this.crossfadePosition() - fromPos) > 1e-3) await this.snapCrossfade(fromPos);
    const outgoing =
      st.live === null
        ? null
        : this.current?.deck === from && this.current.effectId === st.decks[from]!.effect_id
          ? this.current
          : await this.deviceHeld(from);
    let incoming: Deployed;
    let uploaded = false;
    // No new source: an effect already waiting on the idle deck under this id is
    // faded to as it is (no re-upload).
    if (compiled && opts.reuseLoaded && st.decks[to]!.effect_id === effectId) compiled = undefined;
    if (compiled) {
      if (!compiled.ok) throw new ToolError("the effect doesn't compile");
      try {
        await this.submitFx(effectId, compiled.fxb, true, to);
      } catch (e) {
        if (e instanceof ToolError && /too large|effect_too_large/.test(e.message)) {
          throw new ToolError(
            `${e.message}. While crossfading BOTH effects are loaded: the two decks share one 24 KB buffer arena ` +
              `(and each .fxb must fit 4 KB). Use fewer/smaller buffers, or deploy_effect to replace the effect outright.`,
          );
        }
        throw e;
      }
      uploaded = true;
      incoming = { effectId, fxb: compiled.fxb, deck: to, uniforms: compiled.uniforms, values: new Map() };
      if (source !== undefined) incoming.source = source;
      await this.sendActivationValues(incoming);
    } else {
      if (st.decks[to]!.effect_id !== effectId) {
        throw new ToolError(
          `"${effectId}" isn't loaded on the idle deck ${to === 1 ? "B" : "A"} ` +
            `(it holds ${st.decks[to]!.effect_id ?? "nothing"}): pass its source`,
        );
      }
      await this.run(() => this.client.setEffect(effectId, to));
      incoming =
        (this.previous?.onDevice && this.previous.deck === to ? this.previous : null) ??
        (await this.deviceHeld(to)) ?? { effectId, fxb: undefined, deck: to, uniforms: [], values: new Map() };
    }
    if (uniforms && Object.keys(uniforms).length) {
      const a = await this.activeEffect(to);
      const wire = resolve(a.uniforms, uniforms);
      await this.run(async () => this.sendUniforms(wire, false, to));
      noteChunks(incoming.values, wire);
    }
    // The outgoing effect is the rollback target, still loaded on its deck.
    this.previous = outgoing ? { ...outgoing, onDevice: true } : this.previous?.deck === from ? this.previous : null;
    this.current = { ...incoming, onDevice: false };
    if (st.live === null) await this.snapCrossfade(0);
    return {
      from_deck: from,
      to_deck: to,
      outgoing: outgoing?.effectId ?? null,
      incoming: effectId,
      uploaded,
      ...(uploaded ? { bytecode_bytes: compiled!.bytecodeBytes } : {}),
      from: st.live === null ? 0 : fromPos,
      to: to === 1 ? 1 : 0,
    };
  }

  /**
   * The live mux's crossfader (a fader drag): set the position at once, keeping
   * this session's deck state in step with crossfade_to's — the side the fader
   * is on is the live deck, and landing on the deck where the rollback target is
   * parked swaps them, exactly like a crossfade_to that ends there. False when
   * the firmware or this bundle has no decks.
   */
  async liveCrossfade(position: number, mode?: number): Promise<boolean> {
    this.assertUnlocked();
    if (!this.decksUsable()) return false;
    const before = this.liveDeck();
    // The live-control channel: the newest position wins, paced on the player's
    // ack (a tiny ControlAck instead of a full welcome on firmware with it).
    const m = mode ?? this.crossfadeMode();
    await this.run(async () => {
      if (!this.client.isConnected) throw new ToolError("the player connection is down");
      this.client.live.setCrossfade(position, m);
      await this.client.live.settled();
    });
    this.xf = Math.min(1, Math.max(0, position));
    this.xfMode = m;
    const now: Deck = this.crossfadePosition() >= 0.5 ? 1 : 0;
    this.live = now;
    if (now !== before) this.swapIfParked(now);
    return true;
  }

  /**
   * Show Mode's "cue onto deck X" (the live mux): upload + activate an effect on
   * `deck` WITHOUT touching the crossfade (a performer cueing the deck that's off
   * air must not cut to it). Deck state follows crossfade_to's model: cueing the
   * idle deck makes the effect on the live deck the rollback target (parked,
   * still on the device); cueing the live deck replaces it, like deploy_effect.
   * Firmware without decks: deck 0 is a plain deploy.
   */
  async cueDeck(effectId: string, source: string, deck: Deck, compiled?: CompileOutcome): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    if (!this.decksUsable()) {
      if (deck !== 0) this.requireDecks();
      return this.asLiveInternal(() => this.deployEffect(effectId, source, true, compiled));
    }
    const c = compiled ?? (await this.compile(source));
    if (!c.ok) {
      const d = c.diagnostics.map((x) => `${x.line}:${x.col}: ${x.msg}`).join("\n");
      throw new ToolError(`the effect doesn't compile:\n${d}`);
    }
    await this.submitFx(effectId, c.fxb, true, deck);
    this.effectGen++;
    const incoming: Deployed = { effectId, fxb: c.fxb, deck, source, uniforms: c.uniforms, values: new Map() };
    const cur = this.current;
    if (deck === this.liveDeck()) {
      // The live deck was overwritten; a parked rollback target on the other deck stays.
      this.previous = cur && cur.deck === deck ? { ...cur, onDevice: false } : this.previous;
    } else {
      // The live deck keeps running: it is the rollback target, parked on the device.
      this.previous = cur && cur.deck !== deck ? { ...cur, onDevice: true } : this.previous;
    }
    this.current = incoming;
    await this.sendActivationValues(incoming);
    return { effect_id: effectId, deck: deck === 1 ? "B" : "A", bytecode_bytes: c.bytecodeBytes, uniforms: c.uniforms.map((u) => u.name) };
  }

  /** Call a guarded method from inside an already-authorized one (the guard's key is
   * only set synchronously, so a nested call after an await re-supplies it). */
  private asLiveInternal<T>(fn: () => T): T {
    return this.liveLock ? this.asLive(this.liveLock.key, fn) : fn();
  }

  /** Set the crossfade at once — or at `applyAtMs` on the shared time base — and
   * wait for the device's ack. */
  async snapCrossfade(position: number, mode?: number, applyAtMs?: number): Promise<void> {
    const m = mode ?? this.crossfadeMode();
    await this.run(() => this.client.setCrossfade(position, m, applyAtMs));
    this.xf = Math.min(1, Math.max(0, position));
    this.xfMode = m;
  }

  /**
   * A fade as ONE glide (firmware "xf_ramp"): a set_crossfade{durationMs, curve} the
   * player (every mesh member, through `send`) advances on every frame from where its
   * crossfade is — frame-smooth, no steps on the wire — starting at `t0` (scheduled on the
   * shared time base with `at`, else on arrival). Then, a lead before its end, the end
   * position scheduled for the end instant: a player that took the glide is there already
   * (no change); one that missed it cuts there rather than staying put. Returns once the
   * fade is over.
   */
  private async glideCrossfade(
    target: number,
    seconds: number,
    o: { curve: Curve; mode: number; from: number; t0: number; lead: number; at?: Scheduled; sleep: (ms: number) => Promise<void>; ppaBlend?: boolean },
    send: (m: { type: string } & Record<string, unknown>) => Promise<unknown>,
  ): Promise<{ steps: number; sent: unknown }> {
    const ms = Math.round(seconds * 1000);
    const startAt = o.at ? applyAtOf(o.at, o.t0) : undefined;
    const p = Math.min(1, Math.max(0, target));
    const sent = await send({
      type: "set_crossfade",
      position: p,
      mode: o.mode,
      durationMs: ms,
      curve: CURVE_CODE[o.curve],
      ...(startAt !== undefined ? { applyAtMs: startAt } : {}),
      ...(o.ppaBlend ? { ppaBlend: true } : {}),
    });
    this.xfMode = o.mode;
    // Wait it out (progress at each quarter); the end goes a lead (at least 250 ms) early.
    const end = o.t0 + ms;
    const early = o.at ? Math.max(o.lead, 250) : 0;
    let lastPct = 0;
    for (;;) {
      const now = performance.now();
      if (now >= end - early) break;
      const u = (now - o.t0) / ms;
      const pct = Math.floor(Math.max(0, u) * 4) * 25;
      if (seconds >= 2 && pct > lastPct) {
        lastPct = pct;
        progress(`crossfade ${pct}%`);
      }
      this.xf = o.from + (p - o.from) * curveAt(o.curve, u);
      await o.sleep(Math.min(250, end - early - now));
    }
    let last: unknown = sent;
    if (o.at) last = await send({ type: "set_crossfade", position: p, mode: o.mode, applyAtMs: applyAtOf(o.at, end) });
    else {
      const rest = end - performance.now();
      if (rest > 0) await o.sleep(rest);
    }
    this.xf = p;
    return { steps: o.at ? 2 : 1, sent: last };
  }

  /**
   * Glide the crossfade to `target` over `seconds`, from where it is. Progress is
   * read off the wall clock from `t0` (performance.now() ms; the hub passes ONE
   * t0 to every player so a room fades together). Each step is ACKNOWLEDGED
   * before the next is sent (at most `hz` a second): on hardware a C6 fed
   * fire-and-forget sets at 25 Hz fell ~20 s behind (its wss queue backed up), so
   * the step rate follows what the player can take while the fade still ends on
   * time. When it lands, the target side is the live deck.
   */
  async fadeCrossfade(
    target: number,
    seconds: number,
    opts: {
      curve?: Curve;
      mode?: number;
      t0?: number;
      from?: number;
      hz?: number;
      sleep?: (ms: number) => Promise<void>;
      /** Run the fade on the shared time base: it starts at `at.atHubMs` (which
       * replaces t0) and each step is scheduled for the instant its position is
       * for, sent the lead ahead — every player shows the same mix on the same frame. */
      at?: Scheduled;
      /** As one glide the player advances every frame ("xf_ramp"; default: when both
       * ends can). False: steps at up to `hz`. */
      glide?: boolean;
      /** EXPERIMENTAL (P4 lamps): blend the glide on the 2-D accelerator
       * (SetCrossfade.ppa_blend): cheaper, NOT bit-exact. Glides only. */
      ppaBlend?: boolean;
    } = {},
  ): Promise<{ from: number; to: number; seconds: number; steps: number; glide?: boolean }> {
    this.assertUnlocked();
    this.requireDecks();
    if (!(seconds >= 0 && seconds <= 600)) throw new ToolError("seconds must be within 0..600");
    const mode = opts.mode ?? this.crossfadeMode();
    const from = opts.from ?? this.crossfadePosition();
    const at = opts.at && this.canApplyAt() ? opts.at : undefined;
    const t0 = at?.atHubMs ?? opts.t0 ?? performance.now();
    // Scheduled: each position is for one lead from now, and goes out that early.
    const lead = at ? (at.leadMs ?? Math.max(0, t0 - performance.now())) : 0;
    const hz = Math.max(1, Math.min(opts.hz ?? this.streamHz, 60));
    const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const curve = opts.curve ?? "ease";
    if (seconds > 0 && (opts.glide ?? this.canGlide())) {
      const c = this.client as unknown as { request(m: unknown, t: string): Promise<unknown> };
      const r = await this.glideCrossfade(
        target,
        seconds,
        { curve, mode, from, t0, lead, sleep, ...(at ? { at } : {}), ...(opts.ppaBlend ? { ppaBlend: true } : {}) },
        (m) => this.run(() => c.request(m, "welcome")),
      );
      this.live = target >= 0.5 ? 1 : 0;
      return { from: +from.toFixed(3), to: target, seconds, steps: r.steps, glide: true };
    }
    let steps = 0;
    if (seconds > 0) {
      let lastPct = 0;
      for (;;) {
        const tStep = performance.now();
        const u = (tStep + lead - t0) / (seconds * 1000);
        if (u >= 1) break;
        const pos = from + (target - from) * curveAt(curve, u);
        const stepAt = at ? applyAtOf(at, tStep + lead) : undefined;
        await this.run(() => this.client.setCrossfade(pos, mode, stepAt));
        this.xf = pos;
        steps++;
        const pct = Math.floor(u * 4) * 25;
        if (seconds >= 2 && pct > lastPct) {
          lastPct = pct;
          progress(`crossfade ${pct}%`);
        }
        const wait = 1000 / hz - (performance.now() - tStep);
        if (wait > 0) await sleep(wait);
      }
    }
    await this.snapCrossfade(target, mode, at ? applyAtOf(at, t0 + seconds * 1000) : undefined);
    this.live = target >= 0.5 ? 1 : 0;
    return { from: +from.toFixed(3), to: target, seconds, steps: steps + 1 };
  }

  // -- FX debugger (docs/design/fx-debugger.md) ---------------------------------

  private fxdbg: FxDebugger | null = null;

  /** The device-side FX debugger over this session's request queue. Throws a
   * clear error on firmware without the "fx_debug" feature. */
  fxDebugger(): FxDebugger {
    if (!this.has("fx_debug")) {
      throw new ToolError(
        `the player's firmware (${this.fwVersion}) has no FX debugger (the "fx_debug" feature); update_firmware first`,
      );
    }
    this.fxdbg ??= new FxDebugger({
      fxDebugControl: (m) => this.run(() => this.client.fxDebugControl(m)),
      getFxSnapshot: (m) => this.run(() => this.client.getFxSnapshot(m)),
      debugFxLed: (m) => this.run(() => this.client.debugFxLed(m)),
    });
    return this.fxdbg;
  }

  /** The source this session deployed for an effect id (to name VM slots). */
  sourceOf(effectId: string): string | undefined {
    for (const d of [this.current, this.previous]) if (d?.effectId === effectId && d.source) return d.source;
    return undefined;
  }

  /** BASIC perf for `seconds`: frame cost vs budget, overruns, heap.
   *
   * On firmware with the framerate autoscaler (the "fps" feature, FUG-82) the
   * budget is the live target (cpu_hz / current_fps) and an overrun above the
   * 25-fps floor is just the autoscaler stepping down, so the verdict is "over
   * budget" only when the effect LAGS: the player reports fps_state{lagging} or
   * its mean frame cost can't keep 5% headroom even at the floor. A lagging
   * effect keeps playing at whatever rate it achieves (the player never parks
   * it), so the verdict is an advisory: simplify it if smoothness matters. */
  async measureEffect(
    seconds: number,
    opts: { sleep?: (ms: number) => Promise<void> } = {},
  ): Promise<Record<string, unknown>> {
    if (!(seconds > 0 && seconds <= 60)) throw new ToolError("seconds must be within (0, 60]");
    progress(`measuring for ${seconds} s…`);
    const reports: PerfReportMessage[] = [];
    const unsub = this.client.onPerfReport((r) => reports.push(r));
    // Lagging as of the measurement: the last fps_state before it, then any during.
    let lag: FpsStateMessage | null =
      this.lastFps?.lagging && this.lastFpsAt >= this.activatedAt ? this.lastFps : null;
    // Pre-lag firmware parked (stopped) an effect it couldn't hold: aborted.
    let oldAbort: FpsStateMessage | null = null;
    const unsubFps = this.onFps((st) => {
      lag = st.lagging ? st : null;
      if (st.aborted) oldAbort = st;
    });
    const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    try {
      await this.run(() => this.client.setPerf("BASIC", 1000));
      await sleep(seconds * 1000);
      await this.run(() => this.client.getPerfReport());
    } finally {
      unsub();
      unsubFps();
      await this.run(() => this.client.setPerf("OFF", 0)).catch(() => undefined);
    }
    const live = reports.filter((r) => r.frameCyclesMax > 0 || r.frameCyclesMean > 0);
    const lagSt = lag as FpsStateMessage | null;
    const abortSt = oldAbort as FpsStateMessage | null;
    const oldAbortNote = abortSt
      ? {
          aborted: true,
          note:
            `this player's older firmware stopped the effect: it couldn't hold ${abortSt.auto ? `${abortSt.minFps || 25} fps` : `the pinned ${abortSt.targetFps} fps`}. ` +
            "Current firmware keeps a slow effect playing (lagging) instead; update it, or simplify the effect.",
        }
      : {};
    if (live.length === 0) {
      return { reports: 0, note: "no frames were measured (is an effect active?)", ...oldAbortNote };
    }
    const last = live[live.length - 1]!;
    const meanCycles = live.reduce((s, r) => s + r.frameCyclesMean, 0) / live.length;
    const maxCycles = Math.max(...live.map((r) => r.frameCyclesMax));
    const overruns = live.reduce((s, r) => s + r.overruns, 0);
    const budget = last.budgetCycles;
    const currentFps = last.currentFps ?? 0;
    const toMs = (c: number) => (last.cpuHz > 0 ? +((c / last.cpuHz) * 1000).toFixed(2) : null);
    // Autoscaling firmware: the hard limit is the strip's floor (25 fps up to 512
    // LEDs, lower past it) with 5% headroom.
    // (The strip length from the already-pulled fixture: no extra round trip.)
    const fx = this.fixture?.bundle.map;
    const floorFps = fpsFloorFor(fx?.ledCount ?? fx?.leds?.length ?? 0);
    const floorCycles = currentFps > 0 && last.cpuHz > 0 ? (last.cpuHz / floorFps) * 0.95 : 0;
    // The rate it really runs at: the player's measured rate while lagging, else
    // the rung (current_fps is the achieved rate on lag-aware firmware too).
    const achieved = lagSt?.achievedFps || currentFps;
    let verdict: string;
    if (currentFps > 0) {
      const target = lagSt && !lagSt.auto && lagSt.targetFps > 0 ? `the pinned ${lagSt.targetFps}` : `the ${floorFps}`;
      verdict =
        lagSt || meanCycles > floorCycles
          ? `over budget (advisory): it runs at ~${achieved} fps on this device, below ${target} fps target — it keeps ` +
            "playing but will lag; simplify it if smoothness matters (rollback_effect restores the previous effect)."
          : `within budget (the player runs it at ${currentFps} fps)`;
    } else {
      verdict =
        overruns > 0 || (budget > 0 && maxCycles > budget)
          ? "over budget: roll back (set_effect / rollback) and simplify"
          : "within budget";
    }
    return {
      effect_id: last.effectId,
      reports: live.length,
      budget_cycles: budget,
      // The autoscaler's live target (FUG-82); absent on fixed-30-fps firmware.
      ...(currentFps > 0 ? { current_fps: currentFps, fps_per_window: live.map((r) => r.currentFps ?? 0) } : {}),
      // The player's own lag report (fps_state): below its target, still playing.
      ...(lagSt ? { lagging: true, achieved_fps: lagSt.achievedFps || currentFps } : {}),
      frame_cycles_mean: Math.round(meanCycles),
      frame_cycles_max: maxCycles,
      // The same numbers in ms, and per window (one per ~1 s report), so stability
      // and drift are visible — compare with estimate_effect's estimate_ms.
      frame_ms_mean: toMs(meanCycles),
      frame_ms_max: toMs(maxCycles),
      window_means_ms: live.map((r) => toMs(r.frameCyclesMean)),
      budget_used: budget > 0 ? +(meanCycles / budget).toFixed(3) : null,
      overruns,
      heap_free: last.heapFree,
      heap_min_free: Math.min(...live.map((r) => r.heapMinFree)),
      verdict,
      ...oldAbortNote,
    };
  }

  // -- room ------------------------------------------------------------------------

  /** Run `fn` (serialized like every call) with the group-capture exemption:
   * start_mapping / stop_mapping may go out for its duration. Only the live
   * mux's `group_capture` query calls this. `fn` uses `this.client` directly. */
  groupCaptureScope<T>(fn: () => Promise<T>): Promise<T> {
    return this.run(async () => {
      this.groupScope++;
      try {
        return await fn();
      } finally {
        this.groupScope--;
      }
    });
  }

  /** Estimate this player's clock offset (TimeSyncPing/Pong, min-RTT of `rounds`). */
  async syncClock(rounds = 6): Promise<ClockSync> {
    const s = await this.run(() => this.client.syncClock(rounds));
    this.clock = { offsetMs: s.offsetMs, rttMs: s.rttMs, at: performance.now() };
    return this.clock;
  }

  /** A background clock sample for the drift discipline (timesync.ts): like
   * {@link syncClock} (min-RTT of `rounds`), but quiet (not activity, #444) and bounded:
   * null when the session is released or down, or the pongs don't come in `timeoutMs`. */
  async sampleClock(rounds: number, timeoutMs: number): Promise<ClockSync | null> {
    if (this.released || !this.client.isConnected) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const s = await this.run(
        () =>
          Promise.race([
            this.client.syncClock(rounds),
            new Promise<null>((r) => {
              timer = setTimeout(() => r(null), timeoutMs);
            }),
          ]),
        true,
      );
      if (!s) return null;
      const at = performance.now() - s.rttMs / 2;
      return { offsetMs: s.offsetMs, rttMs: s.rttMs, at };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Whether this build's protocol can encode a message (newer device-side arms
   * are feature-detected on BOTH ends: the firmware advertises the feature, and
   * this bundle's regenerated proto + CLIENT_ARMS carry the arm and its fields). */
  static encodable(msg: Record<string, unknown> & { type: string }): boolean {
    try {
      encodeClient(msg as unknown as ClientMessage);
      return true;
    } catch {
      return false;
    }
  }

  /** Fire-and-forget a feature-gated message; false when either end can't. */
  private async sendGated(feature: string, msg: Record<string, unknown> & { type: string }, quiet = false): Promise<boolean> {
    if (!this.has(feature) || !DeviceSession.encodable(msg)) return false;
    await this.run(async () => {
      this.quietWire = quiet;
      let ok: boolean;
      try {
        ok = (this.client as unknown as { send(m: unknown): boolean }).send(msg);
      } finally {
        this.quietWire = false;
      }
      if (!ok) throw new ToolError("the player connection is down");
    }, quiet);
    return true;
  }

  /** Set the effect clock's epoch, in this player's clock (the shared time base).
   * Returns false when the firmware or this bundle's protocol can't. */
  setTimeBase(epochDeviceMs: number): Promise<boolean> {
    return this.sendGated("time_base", { type: "set_time_base", epochMs: Math.round(epochDeviceMs) });
  }

  /** The drift discipline's epoch correction: {@link setTimeBase}, quietly (not activity).
   * The firmware applies it on its next frame — a 1-2 ms slew step is a 1-2 ms step in
   * effect time (and in update()'s dt). False when the session is down or can't. */
  async nudgeTimeBase(epochDeviceMs: number): Promise<boolean> {
    if (this.released || !this.client.isConnected) return false;
    try {
      return await this.sendGated("time_base", { type: "set_time_base", epochMs: Math.round(epochDeviceMs) }, true);
    } catch {
      return false;
    }
  }

  /** Store the fixture's room pose ON the device (feature `fixture_pose`). Returns
   * false when it can't — the hub then keeps the pose itself. */
  setFixturePose(pose: Pose): Promise<boolean> {
    return this.sendGated("fixture_pose", {
      type: "set_fixture_pose",
      // SetFixturePose { FixturePose pose = 1; ...; optional bool commit = 3 }.
      pose: { room: pose.room, translation: pose.translation, rotation: pose.rotation, scale: pose.scale },
      commit: true,
    });
  }

  /** Blink this fixture so a person can say which one it is: brightness dips to
   * 5% and back `times` times, then the previous brightness is restored. Works over
   * any running effect (SetBrightness is runtime-only). */
  /** Install a signed `.ota` package over the air (docs/design/ota.md): the player
   * hands over to its updater, takes the image, and must come back healthy — else it
   * rolls back by itself and this rejects with the reason. */
  /** "" for a C6 (it takes the `.ota`), P4_KIND for an ESP32-P4 player (its own
   * `.ota`, docs/design/p4-c6-split.md §5.1), or a Splanc MAX's board ("pi3", …): it
   * pulls its own image and takes only that board's manifest (docs/design/max-ota.md). */
  async otaBoard(): Promise<string> {
    if (updatesInApp(this.client.welcome)) return P4_KIND;
    if (!pullsImage(this.client.welcome)) return "";
    const st = await this.run(() => this.client.getOtaStatus());
    if (!st.board) throw new ToolError(`${this.client.welcome?.deviceName || this.opts.url}: a pull device that reports no board`);
    return st.board;
  }

  async updateFirmware(
    pkg: Uint8Array,
    opts: { allowDowngrade?: boolean; keyEpoch?: Uint8Array; sourceUrl?: string } = {},
  ): Promise<Record<string, unknown>> {
    const name = this.client.welcome?.deviceName || this.opts.url;
    const from = this.fwVersion;
    let lastPhase: OtaPhase | null = null;
    let lastPct = -1;
    const t0 = Date.now();
    try {
      const r = await this.run(() =>
        updateFirmware(this.client, pkg, {
          allowDowngrade: opts.allowDowngrade ?? false,
          ...(opts.keyEpoch ? { keyEpoch: opts.keyEpoch } : {}),
          ...(opts.sourceUrl ? { sourceUrl: opts.sourceUrl } : {}),
          onProgress: (p: OtaProgress) => {
            const pct = p.total ? Math.floor((p.sent / p.total) * 10) * 10 : 0;
            const counted = p.phase === "transfer" || p.phase === "download";
            if (p.phase === lastPhase && (!counted || pct === lastPct)) return;
            lastPhase = p.phase;
            lastPct = pct;
            progress(`${name}: ${p.phase}${counted ? ` ${pct}%` : ""}${p.message ? ` (${p.message})` : ""}`);
          },
        }),
      );
      return {
        from,
        to: this.client.welcome?.fwVersion ?? "",
        version: r.version,
        outcome: r.outcome,
        resumes: r.resumes,
        seconds: Math.round((Date.now() - t0) / 1000),
      };
    } catch (e) {
      if (e instanceof OtaError) throw new ToolError(`${name}: ${e.message} (${e.code})`);
      throw e;
    }
  }

  async identify(times = 3, opts: { sleep?: (ms: number) => Promise<void> } = {}): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const before = this.lastBrightness ?? (this.welcome as unknown as { brightness?: number }).brightness ?? 1;
    const high = Math.max(before, 0.6);
    try {
      for (let i = 0; i < times; i++) {
        await this.run(() => this.client.setBrightness(0.05));
        await sleep(350);
        await this.run(() => this.client.setBrightness(high));
        await sleep(350);
      }
    } finally {
      await this.run(() => this.client.setBrightness(before)).catch(() => undefined);
    }
    return { blinked: times, brightness_restored: before };
  }

  /** LEDs this player drives: the stored map's count, else the board's max. */
  async ledCount(): Promise<number> {
    try {
      const b = await this.mappingBundle();
      const n = b.map?.ledCount ?? b.map?.leds?.length ?? 0;
      if (n > 0) return n;
    } catch {
      // no stored map
    }
    try {
      const hw = await this.run(() => this.client.getHardwareConfig());
      return hw.board?.maxLeds || 256;
    } catch {
      return 256;
    }
  }

  // -- textures ------------------------------------------------------------------

  async listTextures() {
    const a = await this.activeEffect();
    return a.textures;
  }

  /** Start a bridge-side generator streaming into texture `texIndex`. */
  async streamTexture(
    texIndex: number,
    source: TextureSource,
    fps: number,
    opts: { format?: TextureFormat; maxFrames?: number } = {},
  ): Promise<Record<string, unknown>> {
    this.assertUnlocked();
    const tex = (await this.listTextures()).find((t) => t.index === texIndex);
    if (!tex) throw new ToolError(`the active effect has no texture ${texIndex}`);
    this.stopTexture(texIndex);
    const rate = Math.max(1, Math.min(fps, 30));
    const streamer = new TextureStreamer(texIndex, opts.format ?? "rgb565", true);
    const gen = makeGenerator(source, tex.width, tex.height);
    const start = Date.now();
    const s = { texIndex, frames: 0 } as TextureStream;
    s.timer = setInterval(() => {
      const rgba = gen((Date.now() - start) / 1000, s.frames);
      const msg = streamer.frame(tex.width, tex.height, rgba);
      // Fire-and-forget like the editor's video panel (a frame has no reply).
      this.client.setTexture(msg);
      s.frames++;
      if (opts.maxFrames !== undefined && s.frames >= opts.maxFrames) this.stopTexture(texIndex);
    }, 1000 / rate);
    this.streams.set(texIndex, s);
    return { streaming: texIndex, width: tex.width, height: tex.height, fps: rate };
  }

  stopTexture(texIndex: number): { stopped: boolean; frames: number } {
    const s = this.streams.get(texIndex);
    if (!s) return { stopped: false, frames: 0 };
    clearInterval(s.timer);
    this.streams.delete(texIndex);
    return { stopped: true, frames: s.frames };
  }
}

/** A bridge-side texture source: a solid colour, a scrolling gradient, animated
 * value noise, or raw RGBA frames (base64, texture-sized) played in a loop. */
export type TextureSource =
  | { kind: "solid"; color: [number, number, number] }
  | { kind: "gradient"; from: [number, number, number]; to: [number, number, number]; speed?: number }
  | { kind: "noise"; scale?: number; speed?: number }
  | { kind: "frames"; rgba_base64: string[] };

function makeGenerator(src: TextureSource, w: number, h: number): (t: number, i: number) => Uint8Array {
  const px = (c: [number, number, number]) => c.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255));
  switch (src.kind) {
    case "solid": {
      const [r, g, b] = px(src.color);
      return () => {
        const out = new Uint8Array(w * h * 4);
        for (let i = 0; i < w * h; i++) out.set([r!, g!, b!, 255], i * 4);
        return out;
      };
    }
    case "gradient": {
      const a = px(src.from);
      const b = px(src.to);
      const speed = src.speed ?? 0.2;
      return (t) => {
        const out = new Uint8Array(w * h * 4);
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const f = (x / Math.max(1, w - 1) + t * speed) % 1;
            const k = f < 0.5 ? f * 2 : 2 - f * 2;
            out.set([0, 1, 2].map((c) => Math.round(a[c]! + (b[c]! - a[c]!) * k)).concat(255), (y * w + x) * 4);
          }
        return out;
      };
    }
    case "noise": {
      const scale = src.scale ?? 4;
      const speed = src.speed ?? 0.5;
      const hash = (x: number, y: number, z: number) => {
        const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
        return s - Math.floor(s);
      };
      return (t) => {
        const out = new Uint8Array(w * h * 4);
        const z = Math.floor(t * speed * 4);
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const v = Math.round(hash(Math.floor((x / w) * scale), Math.floor((y / h) * scale), z) * 255);
            out.set([v, v, v, 255], (y * w + x) * 4);
          }
        return out;
      };
    }
    case "frames": {
      const frames = src.rgba_base64.map((b) => Uint8Array.from(Buffer.from(b, "base64")));
      for (const f of frames) {
        if (f.length !== w * h * 4) throw new ToolError(`each frame must be ${w}x${h} RGBA (${w * h * 4} bytes)`);
      }
      if (frames.length === 0) throw new ToolError("frames needs at least one frame");
      return (_t, i) => frames[i % frames.length]!;
    }
  }
}

/** The fixture at a glance (spec splanc://fixture/summary). The same summary feeds the
 * in-app agents' FIXTURE prompt block (web/src/geom/fixtureSummary.ts). */
export function summarize(b: MappingBundle & { groupsHash?: number }): Record<string, unknown> {
  return { ...summarizeFixture(b) };
}

const hex8 = (v: number) => (v >>> 0).toString(16).padStart(8, "0");

/** One core's group link on this fixture (linkGroups). */
export interface GroupLink {
  importHash: number;
  used: string[];
  imports: { slot: number; fn: string; group: string }[];
  missing: string[];
  dropped: string[];
  moduleBytes: number;
  moduleHash: number;
  encodings: Record<string, string>;
  /** The fixture has no groups at all. */
  noGroups: boolean;
  warnings: string[];
}

/** get_groups' per-player shape (§6). */
export function groupsView(g: DeviceGroupsInfo): Record<string, unknown> {
  const doc = g.groups;
  const res = doc ? resolveGroups(doc, g.ledCount) : null;
  return {
    map_id: g.mapId,
    groups_hash: hex8(g.groupsHash),
    led_count: g.ledCount,
    groups: (doc?.groups ?? []).map((x) => {
      const r = res!.byPath.get(x.path);
      const pairs: [number, number][] = [];
      for (let i = 0; i + 1 < x.ranges.length; i += 2) pairs.push([x.ranges[i]!, x.ranges[i + 1]!]);
      return {
        path: x.path,
        leds: r?.members.length ?? 0,
        ranges: pairs,
        color: x.color ? `#${(x.color >>> 0).toString(16).padStart(6, "0")}` : null,
        children: (r?.children ?? []).map((c) => c.slice(c.lastIndexOf(".") + 1)),
      };
    }),
    tree_text: groupTreeText(doc, g.ledCount),
  };
}

/** Whether this build's SetUniforms carries the (device-PR) `commit` field. */
export const COMMIT_IN_PROTO = SetUniformsSchema.fields.some((f) => f.name === "commit");

/** Whether this build's protocol carries the FX-deck arms (set_crossfade + the
 * `deck` fields). */
export const DECKS_IN_PROTO = ClientMessageSchema.fields.some((f) => f.name === "set_crossfade");

/** Whether this build's protocol carries the uniform-keypoint arms. */
export const KEYPOINTS_IN_PROTO = ClientMessageSchema.fields.some((f) => f.name === "blend_keypoints");
export const SENSORS_IN_PROTO = ClientMessageSchema.fields.some((f) => f.name === "get_sensors");
export const DRIVERS_IN_PROTO = ClientMessageSchema.fields.some((f) => f.name === "submit_driver");
export const WIFI_POLICY_IN_PROTO = ClientMessageSchema.fields.some((f) => f.name === "set_wifi_policy");
export const POWER_IN_PROTO = ClientMessageSchema.fields.some((f) => f.name === "set_power");
export const BOARD_POWER_IN_PROTO = ClientMessageSchema.fields.some((f) => f.name === "set_board_power");
export const CLOCK_IN_PROTO = ClientMessageSchema.fields.some((f) => f.name === "set_wall_clock");
export const SCHEDULE_IN_PROTO = ClientMessageSchema.fields.some((f) => f.name === "set_schedule");
/** The live-show schedule hold (D-567): the lease, and how often it is renewed. A
 * bridge that dies mid-show lets the lamp's rules resume within SCHEDULE_HOLD_S. */
export const SCHEDULE_HOLD_S = 120;
export const SCHEDULE_RENEW_MS = 45_000;
/** A locked lamp gets a get_status after this much silence (DeviceSession.keepBusy):
 * well under the firmware's 15 s idle takeover, with room for the bridge's 2 s poll. */
export const LOCK_KEEPALIVE_MS = 10_000;

interface DriverStateReply {
  running?: boolean;
  pollIntervalMs?: number;
  exports?: { name: string; value: number[] }[];
  lastPoll?: string;
  polls?: number;
  busErrors?: number;
  pollCyclesMean?: number;
  pollInstrsMean?: number;
  busOps?: number;
  heapBytes?: number;
  jitterUsMax?: number;
  feedImu?: boolean;
  blobBytes?: number;
  blobReceived?: number;
}

interface SensorStateReply {
  status?: string;
  part?: string;
  i2cAddress?: number;
  whoAmI?: number;
  sdaGpio?: number;
  sclGpio?: number;
  accel?: number[];
  gyro?: number[];
  quat?: number[];
  gravity?: number[];
  linearAccel?: number[];
  gyroBias?: number[];
  temperatureC?: number;
  shake?: number;
  tapCount?: number;
  shakeCount?: number;
  atRest?: boolean;
  sampleRateHz?: number;
  samples?: number;
  fifoOverflows?: number;
  busErrors?: number;
  fifo?: boolean;
  calibrated?: boolean;
  accelScaleCorrected?: boolean;
  fusionCycles?: number;
  calibrationSeq?: number;
  calibrationResult?: string;
  intGpio?: number;
  mountExtrinsic?: boolean;
  mountYawResolved?: boolean;
  mountPoses?: number;
  mountResidualDeg?: number;
}

interface KeypointListReply {
  effectId: string;
  keypoints?: { index: number; name: string; stale?: boolean }[];
  capacity: number;
}

interface KeypointReply {
  effectId: string;
  name: string;
  stale?: boolean;
  values?: { uniform: string; value: number[] }[];
}

/** ClientMessage oneof arm names by field number, from the generated schema. */
const ARM_BY_FIELD: Record<number, string> = Object.fromEntries(
  ClientMessageSchema.fields.map((f) => [f.number, f.name]),
);

/** The envelope arm of an encoded ClientMessage (its one top-level field). */
export function sniffType(data: string | Uint8Array): string | null {
  if (typeof data === "string" || data.length === 0) return null;
  let key = 0;
  let shift = 0;
  for (let i = 0; i < Math.min(data.length, 5); i++) {
    const b = data[i]!;
    key |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return ARM_BY_FIELD[key >>> 3] ?? `field_${key >>> 3}`;
}
