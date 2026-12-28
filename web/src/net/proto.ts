/**
 * Protobuf wire boundary (proto-comms): binary frames <-> flat §7 objects.
 *
 * Mirror of pi/server/server/proto_wire.py — see its docstring for the
 * design (JSON-parity proto, envelope arm == "type", null == unset,
 * trajectory shape conversion). The app keeps using the flat §7 TypeScript
 * types from @ledmapper/protocol; this module is the only place that knows
 * protobuf exists.
 *
 * Normalization on decode: fields the flat types declare as `T | null` are
 * filled with null when the proto leaves them unset, because the app's
 * strict null checks (`x !== null`) must not meet `undefined`.
 */

import { create, fromBinary, fromJson, toBinary, toJson } from "@bufbuild/protobuf";
import type { DescMessage, JsonValue, MessageShape } from "@bufbuild/protobuf";
import type { ClientMessage, OutputMap, ServerMessage, Topology } from "@ledmapper/protocol";
import {
  ClientMessageSchema,
  MappingBundleSchema,
  ServerMessageSchema,
} from "../gen/ledmapper_pb";
import { chunkUniformValues } from "./uniformWire";

// Envelope arm names: snake ("type" values, proto field names) <-> camel
// (proto3 JSON names). Explicit tables — no string munging surprises.
const CLIENT_ARMS: Record<string, string> = {
  hello: "hello",
  time_sync_ping: "timeSyncPing",
  start_mapping: "startMapping",
  configure: "configure",
  stop_mapping: "stopMapping",
  detections: "detections",
  imu_batch: "imuBatch",
  exposure_report: "exposureReport",
  get_status: "getStatus",
  get_pattern: "getPattern",
  get_live_map: "getLiveMap",
  get_solve_status: "getSolveStatus",
  submit_map: "submitMap",
  set_counting_pattern: "setCountingPattern",
  set_led_count: "setLedCount",
  submit_topology: "submitTopology",
  set_playback: "setPlayback",
  get_playback: "getPlayback",
  get_frame_timing: "getFrameTiming",
  get_stored_map: "getStoredMap",
  submit_effect: "submitEffect",
  set_effect: "setEffect",
  set_uniforms: "setUniforms",
  get_effect_uniforms: "getEffectUniforms",
  set_perf: "setPerf",
  get_perf_report: "getPerfReport",
  set_device_name: "setDeviceName",
  set_texture: "setTexture",
  upload_chunk: "uploadChunk",
  set_color_correction: "setColorCorrection",
  set_brightness: "setBrightness",
  set_hardware_config: "setHardwareConfig",
  get_hardware_config: "getHardwareConfig",
  get_color_correction: "getColorCorrection",
  list_effects: "listEffects",
  set_fixture_pose: "setFixturePose",
  set_time_base: "setTimeBase",
  set_crossfade: "setCrossfade",
  save_keypoint: "saveKeypoint",
  delete_keypoint: "deleteKeypoint",
  list_keypoints: "listKeypoints",
  get_keypoint: "getKeypoint",
  blend_keypoints: "blendKeypoints",
  get_tls_info: "getTlsInfo",
  get_storage: "getStorage",
  set_fps: "setFps",
  get_sensors: "getSensors",
  calibrate_sensors: "calibrateSensors",
  scan_i2c: "scanI2c",
  submit_driver: "submitDriver",
  remove_driver: "removeDriver",
  get_driver_state: "getDriverState",
  driver_blob: "driverBlob",
  set_sensor_mount: "setSensorMount",
  set_capture_profile: "setCaptureProfile",
  get_capture_profile: "getCaptureProfile",
  ota_begin: "otaBegin",
  ota_chunk: "otaChunk",
  ota_finish: "otaFinish",
  ota_abort: "otaAbort",
  get_ota_status: "getOtaStatus",
  ota_reboot: "otaReboot",
  fx_debug_control: "fxDebugControl",
  get_fx_snapshot: "getFxSnapshot",
  debug_fx_led: "debugFxLed",
  set_wifi_policy: "setWifiPolicy",
  get_wifi_policy: "getWifiPolicy",
  get_kiosk_status: "getKioskStatus",
  set_kiosk_config: "setKioskConfig",
  kiosk_unlock: "kioskUnlock",
  // Ethernet + network LED outputs (docs/design/p4-ethernet-ddp.md; net/ethernet.ts).
  set_ethernet_config: "setEthernetConfig",
  get_ethernet_state: "getEthernetState",
  discover_controllers: "discoverControllers",
  set_network_output: "setNetworkOutput",
  // The mesh gateway (docs/design/mesh.md §8; net/mesh.ts).
  mesh_send: "meshSend",
  get_mesh: "getMesh",
  list_stored_effects: "listStoredEffects",
  load_stored_effect: "loadStoredEffect",
  delete_stored_effect: "deleteStoredEffect",
  // LED groups (docs/design/led-groups.md; net/ledGroupsWire.ts).
  submit_groups: "submitGroups",
  submit_module: "submitModule",
  // Membership and administration (mesh M7; net/mesh.ts MeshAdminOp).
  mesh_admin: "meshAdmin",
  // Lamp power (docs/design/lamp-power.md; the "power" feature).
  set_power: "setPower",
  get_power: "getPower",
  set_power_config: "setPowerConfig",
  // The wall clock (docs/design/wall-clock.md; net/wallClock.ts; the "wall_clock" feature).
  set_wall_clock: "setWallClock",
  get_clock: "getClock",
  // The clock config: network time (D-561; the "sntp" feature), the hardware RTC ("rtc") and the
  // schedules' location ("schedule").
  set_clock_config: "setClockConfig",
  set_schedule: "setSchedule",
  delete_schedule: "deleteSchedule",
  get_schedule: "getSchedule",
  // Loop mode (docs/design/loop-mode.md; the "loop" feature) and the kiosk guest pass
  // ("kiosk_pass", docs/design/kiosk-mode.md).
  set_loop: "setLoop",
  delete_loop: "deleteLoop",
  get_loops: "getLoops",
  loop_control: "loopControl",
  kiosk_visitor_hello: "kioskVisitorHello",
  // The device log (docs/design/device-log.md; the "device_log" feature).
  get_device_log: "getDeviceLog",
  // Topics (docs/design/mesh-messaging.md §5; the "mesh_topics" feature).
  set_topic: "setTopic",
  // Scenes (docs/design/mesh-messaging.md §4; the "mesh_scenes" feature).
  cue_scene: "cueScene",
  store_scene: "storeScene",
  get_scenes: "getScenes",
  get_log_strings: "getLogStrings",
  // The board's electrical power (splanc.mini: LED supply rail, port switches, PD input).
  set_board_power: "setBoardPower",
  get_board_power: "getBoardPower",
  // The microphone's features (docs/design/audio.md).
  get_audio: "getAudio",
  // Telemetry pushes at set rates instead of polling (proto SubscribeTelemetry).
  subscribe_telemetry: "subscribeTelemetry",
};
const SERVER_ARMS: Record<string, string> = {
  welcome: "welcome",
  time_sync_pong: "timeSyncPong",
  mapping_started: "mappingStarted",
  mapping_stopped: "mappingStopped",
  status: "status",
  pattern_state: "patternState",
  live_map: "liveMap",
  solve_status: "solveStatus",
  result_ready: "resultReady",
  error: "error",
  counting_state: "countingState",
  led_count_state: "ledCountState",
  playback_state: "playbackState",
  frame_timing: "frameTiming",
  stored_map_chunk: "storedMapChunk",
  effect_uniforms: "effectUniforms",
  perf_report: "perfReport",
  chunk_ack: "chunkAck",
  hardware_config_state: "hardwareConfigState",
  color_correction_state: "colorCorrectionState",
  effect_list: "effectList",
  keypoint_list: "keypointList",
  keypoint: "keypoint",
  tls_info: "tlsInfo",
  storage_info: "storageInfo",
  fps_state: "fpsState",
  sensor_state: "sensorState",
  i2c_scan_result: "i2cScanResult",
  driver_state: "driverState",
  capture_profile: "captureProfile",
  ota_status: "otaStatus",
  texture_ack: "textureAck",
  fx_debug: "fxDebug",
  wifi_policy_state: "wifiPolicyState",
  control_ack: "controlAck",
  kiosk_status: "kioskStatus",
  ethernet_state: "ethernetState",
  controller_list: "controllerList",
  mesh: "mesh",
  stored_effect_list: "storedEffectList",
  power_state: "powerState",
  clock_state: "clockState",
  schedule_state: "scheduleState",
  loop_state: "loopState",
  device_log: "deviceLog",
  scene_state: "sceneState",
  log_strings: "logStrings",
  board_power_state: "boardPowerState",
  audio_state: "audioState",
  telemetry_subscription: "telemetrySubscription",
  audio_pcm: "audioPcm",
  beat_debug: "beatDebug",
};
const CLIENT_TYPES: Record<string, string> = Object.fromEntries(
  Object.entries(CLIENT_ARMS).map(([snake, camel]) => [camel, snake]),
);
const SERVER_TYPES: Record<string, string> = Object.fromEntries(
  Object.entries(SERVER_ARMS).map(([snake, camel]) => [camel, snake]),
);

type Json = Record<string, unknown>;

function stripNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNulls);
  if (value !== null && typeof value === "object") {
    const out: Json = {};
    for (const [k, v] of Object.entries(value as Json)) {
      if (v !== null && v !== undefined) out[k] = stripNulls(v);
    }
    return out;
  }
  return value;
}

// Keys whose JSON shape is a nested point list [[x,y,z], ...] carried as
// `repeated Vec3` on the proto side: camera trajectories and topology
// segment polylines.
const VEC3_LIST_KEYS = new Set(["trajectory", "polyline"]);

// Keys carrying a proto `bytes` field. proto3 JSON encodes bytes as a base64
// string, but the flat TS shapes use Uint8Array (submit_effect.fxb outbound,
// effect_uniforms.manifest inbound) — convert at this boundary.
// deviceKey / keyHash: the mesh's device keys (MeshState, MeshPending; mesh M7).
// provisionerToken: MeshAdminResult's token (D-324): left a base64 string, the app's
// 16-byte check threw it away, so leaving a mesh always needed the admin's grant.
const BYTES_KEYS = new Set(["fxb", "manifest", "deviceKey", "keyHash", "provisionerToken"]);
// `data` is a bytes field on both SetTexture (outbound, a Uint8Array we send)
// and StoredMapChunk (inbound, kept as a base64 string the map decoder unpacks
// itself). So convert it on ENCODE only, leaving the inbound StoredMapChunk.data
// as-is. `payload` is UploadChunk's outbound byte-window (same encode-only need).
// `fxm`: SubmitModule's group module (LED groups), outbound only.
const BYTES_KEYS_OUT = new Set([...BYTES_KEYS, "data", "payload", "keyEpoch", "inner", "fxm"]);

function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Turn Uint8Array bytes fields into base64 strings (flat -> proto JSON). */
function bytesToProto(value: unknown): unknown {
  if (value instanceof Uint8Array) return bytesToB64(value);
  if (Array.isArray(value)) return value.map(bytesToProto);
  if (value !== null && typeof value === "object") {
    const out: Json = {};
    for (const [k, v] of Object.entries(value as Json)) {
      out[k] = BYTES_KEYS_OUT.has(k) && v instanceof Uint8Array ? bytesToB64(v) : bytesToProto(v);
    }
    return out;
  }
  return value;
}

/** Turn base64 bytes fields back into Uint8Array (proto JSON -> flat). */
function bytesFromProto(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(bytesFromProto);
  if (value !== null && typeof value === "object") {
    const out: Json = {};
    for (const [k, v] of Object.entries(value as Json)) {
      out[k] = BYTES_KEYS.has(k) && typeof v === "string" ? b64ToBytes(v) : bytesFromProto(v);
    }
    return out;
  }
  return value;
}

function trajectoryToProto(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(trajectoryToProto);
  if (value !== null && typeof value === "object") {
    const out: Json = {};
    for (const [k, v] of Object.entries(value as Json)) {
      out[k] =
        VEC3_LIST_KEYS.has(k) && Array.isArray(v)
          ? v.map((p) => ({ v: p }))
          : trajectoryToProto(v);
    }
    return out;
  }
  return value;
}

function trajectoryFromProto(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(trajectoryFromProto);
  if (value !== null && typeof value === "object") {
    const out: Json = {};
    for (const [k, v] of Object.entries(value as Json)) {
      // OutputMapStats.warnings is optional in the flat types; alwaysEmitImplicit
      // would otherwise surface every warning-free map as `warnings: []`.
      if (k === "warnings" && Array.isArray(v) && v.length === 0) continue;
      out[k] =
        VEC3_LIST_KEYS.has(k) && Array.isArray(v)
          ? v.map((p) => (p as { v?: number[] }).v ?? [])
          : trajectoryFromProto(v);
    }
    return out;
  }
  return value;
}

/** Fill `null` for unset optionals whose flat types are `T | null`. */
function fillNulls(type: string, flat: Json): Json {
  const ensure = (obj: Json, key: string): void => {
    if (!(key in obj)) obj[key] = null;
  };
  if (type === "welcome") ensure(flat, "solverBenchMs");
  if (type === "pattern_state") ensure(flat, "patternClockEpoch");
  if (type === "live_map") ensure(flat, "map");
  if (type === "solve_status") {
    ensure(flat, "progress");
    ensure(flat, "rmsPx");
  }
  if (type === "counting_state") ensure(flat, "epochMs");
  if (type === "playback_state") {
    ensure(flat, "params");
    ensure(flat, "mapId");
  }
  if (type === "frame_timing") ensure(flat, "patternClockEpochMs");
  return flat;
}

export function encodeClient(msg: ClientMessage): Uint8Array {
  const { type, ...rest } = msg as unknown as Json & { type: string };
  const arm = CLIENT_ARMS[type];
  if (arm === undefined) throw new Error(`unknown client message type ${type}`);
  // A UniformValue carries at most 4 floats on the wire: wider uniforms (mat3 /
  // mat4) go as consecutive slot chunks, the same write on old and new firmware.
  if ((type === "set_uniforms" || type === "save_keypoint") && Array.isArray(rest["values"])) {
    rest["values"] = chunkUniformValues(rest["values"] as UniformValueFlat[]);
  }
  // bytes -> base64 first: stripNulls would otherwise walk a Uint8Array's
  // numeric indices and destroy the field.
  const inner = trajectoryToProto(stripNulls(bytesToProto(rest)));
  const env = create(ClientMessageSchema);
  // fromJson via the envelope keeps oneof/arm handling in the runtime.
  const parsed = fromJsonEnvelope(ClientMessageSchema, arm, inner as Json);
  env.msg = parsed.msg;
  return toBinary(ClientMessageSchema, env);
}

export function decodeServer(data: Uint8Array): ServerMessage {
  const env = fromBinary(ServerMessageSchema, data);
  const json = toJson(ServerMessageSchema, env, { alwaysEmitImplicit: true }) as Json;
  const arm = Object.keys(json)[0];
  if (arm === undefined) throw new Error("server envelope has no message set");
  const type = SERVER_TYPES[arm];
  if (type === undefined) throw new Error(`unknown server envelope arm ${arm}`);
  const flat = fillNulls(type, {
    type,
    ...(bytesFromProto(trajectoryFromProto(json[arm])) as Json),
  });
  return flat as unknown as ServerMessage;
}

// The mirrors below exist for tests (fake sockets must decode what the app
// sent, and synthesize server frames): same boundary, opposite direction.

export function decodeClient(data: Uint8Array): ClientMessage {
  const env = fromBinary(ClientMessageSchema, data);
  const json = toJson(ClientMessageSchema, env, { alwaysEmitImplicit: true }) as Json;
  const arm = Object.keys(json)[0];
  if (arm === undefined) throw new Error("client envelope has no message set");
  const type = CLIENT_TYPES[arm];
  if (type === undefined) throw new Error(`unknown client envelope arm ${arm}`);
  return {
    type,
    ...(bytesFromProto(trajectoryFromProto(json[arm])) as Json),
  } as unknown as ClientMessage;
}

export function encodeServer(msg: ServerMessage): Uint8Array {
  const { type, ...rest } = msg as unknown as Json & { type: string };
  const arm = SERVER_ARMS[type];
  if (arm === undefined) throw new Error(`unknown server message type ${type}`);
  const inner = trajectoryToProto(stripNulls(bytesToProto(rest)));
  const env = create(ServerMessageSchema);
  const parsed = fromJsonEnvelope(ServerMessageSchema, arm, inner as Json);
  env.msg = parsed.msg;
  return toBinary(ServerMessageSchema, env);
}

// -- Effect arms (flat shapes) ----------------------------------------------
// The checked-in @ledmapper/protocol flat types don't yet carry these arms
// (they're new proto additions consumed only by the effects editor), so the
// flat shapes live here alongside the arm-table entries above. Field names are
// the proto3 JSON (camel) names, matching how encode/decodeClient round-trip.

/** A single uniform's live value (proto UniformValue). */
export interface UniformValueFlat {
  slot: number;
  value: number[];
}

/** Upload a compiled effect (proto SubmitEffect). `deck` (FUG-110): 0 = A
 * (default), 1 = B — which of the two concurrent FX decks to load onto. */
export interface SubmitEffectMessage {
  type: "submit_effect";
  effectId: string;
  fxb: Uint8Array;
  activate: boolean;
  deck?: number;
}

/** Stream a video frame into a loaded effect's 2D texture (proto SetTexture).
 * `data` is the frame quantized to `format`, optionally XOR-delta'd (flags bit0)
 * and RLE'd (flags bit1) — see textureCodec.ts. Fire-and-forget (no reply). */
export interface SetTextureMessage {
  type: "set_texture";
  texIndex: number;
  format: number;
  width: number;
  height: number;
  flags: number;
  data: Uint8Array;
  palette?: number[];
  /** Firmware feature "texture_ack": non-zero asks for a TextureAck{seq} reply. */
  seq?: number;
  /** When to show the frame, ms on the shared effect time base (set_time_base). */
  presentAtMs?: number;
}

/** Reply to a set_texture carrying a seq (proto TextureAck): decode confirmed,
 * plus presentation telemetry. proto3 drops zero fields, hence the optionals. */
export interface TextureAckMessage {
  type: "texture_ack";
  seq?: number;
  shownSeq?: number;
  shownLateMs?: number;
  dropped?: number;
  queued?: number;
  shownAtMs?: number;
  clockJumps?: number;
}

/** Select the active effect by id (proto SetEffect). `deck` (FUG-110): 0 = A
 * (default), 1 = B. */
export interface SetEffectMessage {
  type: "set_effect";
  effectId: string;
  deck?: number;
  /** Firmware feature "apply_at": apply at this time, ms on the shared effect
   * time base (set_time_base), instead of on arrival. */
  applyAtMs?: number;
}

/** Push live uniform values on a deck's effect (proto SetUniforms). `deck`
 * (FUG-110): 0 = A (default), 1 = B. */
export interface SetUniformsMessage {
  type: "set_uniforms";
  values: UniformValueFlat[];
  /** Persist (true / unset, the default) or apply live only (false): stream a
   * ramp uncommitted and commit once at the end. Firmware advertising the
   * "uniform_commit" feature honours it; older firmware always persists. */
  commit?: boolean;
  deck?: number;
  /** Firmware feature "apply_at": apply at this time, ms on the shared effect
   * time base (set_time_base), instead of on arrival. */
  applyAtMs?: number;
}

/** Request an effect's manifest + current values (proto GetEffectUniforms).
 * `deck` (FUG-110): 0 = A (default), 1 = B. */
export interface GetEffectUniformsMessage {
  type: "get_effect_uniforms";
  effectId?: string;
  deck?: number;
}

/** Reply to get_effect_uniforms (proto EffectUniforms). `manifest` is the raw
 * compiler-emitted uniform-manifest JSON bytes. `deck` (FUG-110) echoes which
 * deck it describes. */
export interface EffectUniformsMessage {
  type: "effect_uniforms";
  effectId: string;
  manifest: Uint8Array;
  current: UniformValueFlat[];
  deck?: number;
}

/** Set the global FX crossfade (proto SetCrossfade, FUG-110). `position` is
 * 0.0 (all deck A) .. 1.0 (all deck B); `mode` is 0 = linear RGB, 1 = linear
 * HSV. Reply: welcome. */
export interface SetCrossfadeMessage {
  type: "set_crossfade";
  position: number;
  mode: number;
  /** Firmware feature "apply_at": apply at this time, ms on the shared effect
   * time base (set_time_base), instead of on arrival. */
  applyAtMs?: number;
}

// -- Hardware-config arms (flat shapes) -------------------------------------
// GPIO / LED-type / wire-color-order config for an LED output channel (proto
// SetHardwareConfig / GetHardwareConfig / HardwareConfigState). New proto
// additions consumed only by the Hardware Setup page, so — like the effect arms
// above — the flat shapes live here rather than in the checked-in
// @ledmapper/protocol types. Field names are the proto3 JSON (camel) names.

/** The six wire color orders (permutations of "RGB"). "GRB" is the WS2812B
 * default. Each names which logical channel each of the three wire bytes
 * carries. */
export type ColorOrder = "RGB" | "RBG" | "GRB" | "GBR" | "BRG" | "BGR";
export const COLOR_ORDERS: ColorOrder[] = ["RGB", "RBG", "GRB", "GBR", "BRG", "BGR"];

/** Configure an LED output channel's hardware wiring (proto SetHardwareConfig).
 * Every field but the message tag is optional so the UI can nudge one setting at
 * a time; an unset field leaves that setting unchanged. Reply:
 * hardware_config_state. */
export interface SetHardwareConfigMessage {
  type: "set_hardware_config";
  channel?: number;
  gpio?: number;
  ledType?: string;
  colorOrder?: ColorOrder;
  /** Persist to flash (default) or apply from RAM only (false) — the color-order
   * test streams commit:false previews and commits once the user confirms. */
  commit?: boolean;
}


/** Request the per-channel hardware config (proto GetHardwareConfig). Reply:
 * hardware_config_state. */
export interface GetHardwareConfigMessage {
  type: "get_hardware_config";
}

/** One LED output channel's hardware config (proto HardwareChannel). */
export interface HardwareChannel {
  channel: number;
  gpio: number;
  ledType: string;
  colorOrder: ColorOrder;
  /** LEDs wired to this channel; 0 = not set (or firmware too old to store it).
   * Channels form one global LED index space in channel order. */
  ledCount: number;
}

/** Pin safety category (proto PinSafety). Rides the JSON boundary as its enum
 * NAME string (proto3 JSON), matching how toJson serializes enums. */
export type PinSafety =
  | "PIN_SAFETY_UNSPECIFIED"
  | "PIN_SAFETY_RECOMMENDED"
  | "PIN_SAFETY_CAUTION"
  | "PIN_SAFETY_AVOID";

/** One selectable GPIO for LED data output (proto GpioPin). */
export interface GpioPinFlat {
  gpio: number;
  safety: PinSafety;
  /** Board-specific reason for the confirm dialog; "" -> app uses default wording. */
  note: string;
}

/** One LED driver mode / chip family the firmware supports (proto LedMode). */
export interface LedModeFlat {
  id: string;
  label: string;
}

/** Static per-board hardware capabilities (proto BoardCapabilities): the pin
 * catalog + LED modes THIS board supports, for the Hardware Setup pickers. */
export interface BoardCapabilitiesFlat {
  board: string;
  gpioPins: GpioPinFlat[];
  ledModes: LedModeFlat[];
  /** Parallel LED output channels the firmware drives (0 = not reported). */
  ledChannels: number;
  /** Most LEDs the board drives, summed across channels (0 = not reported). */
  maxLeds: number;
  /** Most LEDs ONE channel carries (absent/0 = not reported: only maxLeds bounds
   * a channel). */
  maxLedsPerChannel?: number;
  /** Ethernet support (proto EthernetCaps; normalized by net/ethernet.ts
   * capsFromWire). Absent: no Ethernet, and the page hides that section. */
  ethernet?: unknown;
  /** Network LED channels after the GPIO ones (0/absent = none). */
  netChannels?: number;
}

/** Reply to set/get_hardware_config (proto HardwareConfigState): the per-channel
 * config the device is running. */
export interface HardwareConfigStateMessage {
  type: "hardware_config_state";
  channels: HardwareChannel[];
  /** Static board capabilities (pin catalog + LED modes). Undefined on older
   * firmware that doesn't report them — the app falls back to a built-in catalog. */
  board?: BoardCapabilitiesFlat;
  /** The change outgrew this boot's LED buffers: persisted, and the device is
   * restarting to resize them (the connection drops; reconnect). */
  rebootRequired?: boolean;
  /** LEDs (summed across channels) this boot's buffers hold (absent on older
   * firmware). */
  ledCapacity?: number;
}

// -- Color-correction read-back (flat shapes) -------------------------------
// Request the device's current color correction + its reply (proto
// GetColorCorrection / ColorCorrectionState). Like the hardware-config arms
// above, these newer arms live as flat shapes here rather than in the checked-in
// @ledmapper/protocol types. Field names are the proto3 JSON (camel) names.

/** Request the device's current color correction (proto GetColorCorrection).
 * Reply: color_correction_state. */
export interface GetColorCorrectionMessage {
  type: "get_color_correction";
}

/** Reply to get_color_correction (proto ColorCorrectionState): the resolved
 * per-channel gamma + relative luminance the device is currently applying (what
 * the last set_color_correction stored). The Color Correction page hydrates its
 * curves from this on open; a gamma journey asserts the device reports the gamma
 * it was set to. Every field is present — the device always has a concrete
 * profile (the WS2812B default after a reboot). */
export interface ColorCorrectionStateMessage {
  type: "color_correction_state";
  gammaR: number;
  gammaG: number;
  gammaB: number;
  lumR: number;
  lumG: number;
  lumB: number;
}

/** List the effects the device stores (proto ListEffects): one slot today.
 * Firmware advertising the "list_effects" feature answers it. Reply: effect_list. */
export interface ListEffectsMessage {
  type: "list_effects";
}

/** One stored effect (proto StoredEffect). */
export interface StoredEffectFlat {
  effectId: string;
  /** .fxb bytecode size in bytes. */
  fxbBytes: number;
  /** Whether it is the active (rendering) effect. */
  active: boolean;
  /** The FX deck it is loaded on (0 = A, 1 = B). */
  deck?: number;
  /** LED groups linking (feature "fx_link"; docs/design/led-groups.md): FNV-1a 32 of
   * the core's import table (0 = no imports), of the bound group module (0 = none),
   * and the link state. Absent on older firmware. */
  importHash?: number;
  moduleHash?: number;
  link?: FxLinkState;
}

// -- Uniform keypoints (docs/design/uniform-keypoints.md) --------------------

/** One stored keypoint in a list (proto KeypointInfo). `stale` = saved against
 * another build of the effect (still recalls, by uniform name). */
export interface KeypointInfoFlat {
  index: number;
  name: string;
  stale: boolean;
}

/** Reply to save/delete/list_keypoints (proto KeypointList). */
export interface KeypointListMessage {
  type: "keypoint_list";
  effectId: string;
  deck?: number;
  keypoints: KeypointInfoFlat[];
  capacity: number;
}

/** A stored value by uniform name (proto KeypointValue). */
export interface KeypointValueFlat {
  uniform: string;
  value: number[];
}

/** Reply to get_keypoint (proto Keypoint). */
export interface KeypointMessage {
  type: "keypoint";
  effectId: string;
  index: number;
  name: string;
  stale: boolean;
  values: KeypointValueFlat[];
  /** The same values resolved to the loaded effect's slots. */
  slots: UniformValueFlat[];
}

/** One term of a keypoint blend (proto KeypointWeight). */
export interface KeypointWeightFlat {
  name: string;
  weight: number;
}

/** blend_keypoints options: `seconds` > 0 morphs; `colorMode` 0 = linear RGB,
 * 1 = HSV; `commit` persists the target (deck A). */
export interface BlendOptions {
  deck?: number;
  seconds?: number;
  colorMode?: number;
  commit?: boolean;
}

/** Ask for the device's TLS identity (proto GetTlsInfo; the "tls_info" feature):
 * works over BLE too, so the app can tell whether wss is up yet. Reply: tls_info. */
export interface GetTlsInfoMessage {
  type: "get_tls_info";
}

/** Reply to get_tls_info (proto TlsInfo): the device's own TLS identity
 * (docs/design/per-device-cert.md). */
export interface TlsInfoMessage {
  type: "tls_info";
  /** "generating" (first-boot keygen; wss:443 not open yet) or "ready". */
  state: string;
  /** SHA-256 of the served certificate (hex); "" while generating. */
  certSha256: string;
  /** False when the identity couldn't be saved to flash (changes on reboot). */
  persisted: boolean;
}

/** Ask how full the device's storage is (proto GetStorage; the "storage" feature).
 * Reply: storage_info. */
export interface GetStorageMessage {
  type: "get_storage";
}

/** Reply to get_storage (proto StorageInfo): the device's littlefs as it last measured it. */
export interface StorageInfoMessage {
  type: "storage_info";
  /** Bytes in use. */
  usedBytes: number;
  /** The filesystem's size; 0 = not measured (no filesystem). */
  totalBytes: number;
  /** Space kept free for replacing the map: a saved effect or keypoint is refused before it. */
  reserveBytes: number;
}

// -- framerate autoscaler (FUG-82; the "fps" feature) ------------------------
// The player runs effects at a consistent rate on a 5-fps ladder (25..80),
// adapted to each frame's cost with 5% headroom. An effect too heavy for the
// floor (or a pinned rate) is never parked: it keeps rendering as fast as it can
// ("lagging"), and the player pushes fps_state when that starts or stops.

/** Override the effect framerate (proto SetFps). `targetFps` 0 = autoscale,
 * otherwise pin that rate (snapped to the ladder). Reply: fps_state. */
export interface SetFpsMessage {
  type: "set_fps";
  targetFps: number;
  /** @deprecated Ignored by current firmware (nothing is parked any more); old
   * firmware read it as "hold the rung instead of parking the effect". */
  noAbort?: boolean;
}

/** Framerate autoscaler state (proto FpsState): the set_fps reply, and pushed
 * unsolicited when the effect starts or stops `lagging` (advisory: nothing
 * stops). `targetFps` = the pin (0 = auto); `currentFps` the rate the effect
 * really runs at (the rung, or the achieved rate while lagging). */
export interface FpsStateMessage {
  type: "fps_state";
  targetFps: number;
  currentFps: number;
  minFps: number;
  maxFps: number;
  auto: boolean;
  /** The effect can't hold `minFps` / the pinned rate and runs below it. */
  lagging: boolean;
  /** Measured rate of the last ~30-frame window (0 = not measured yet). */
  achievedFps: number;
  /** @deprecated Always false on current firmware; firmware before the lag
   * change set it when it parked (stopped) a slow effect. */
  aborted: boolean;
  /** @deprecated Always false (echo of the ignored SetFps.noAbort). */
  noAbort: boolean;
}

/** Normalize a decoded fps_state (proto3 drops zero / false fields). */
export function flatFpsState(m: Partial<FpsStateMessage>): FpsStateMessage {
  return {
    type: "fps_state",
    targetFps: m.targetFps ?? 0,
    currentFps: m.currentFps ?? 0,
    minFps: m.minFps ?? 0,
    maxFps: m.maxFps ?? 0,
    auto: m.auto ?? false,
    lagging: m.lagging ?? false,
    achievedFps: m.achievedFps ?? 0,
    aborted: m.aborted ?? false,
    noAbort: m.noAbort ?? false,
  };
}

/** Firmware update over the air (docs/design/ota.md): the device's update state —
 * the reply to every OTA arm, and `welcome.ota` from the update loader. Enums arrive
 * as their proto names (proto3 JSON). */
export interface OtaStatusFlat {
  /** "MODE_APP" (the player) | "MODE_LOADER" (the update loader / recovery). */
  mode: string;
  /** "STATE_IDLE" | "STATE_REBOOTING" | "STATE_RECEIVING" | "STATE_VERIFYING" |
   * "STATE_INSTALLED" | "STATE_FAILED" | "STATE_DOWNLOADING" (a pull device). */
  state: string;
  version: number;
  size: number;
  /** The next byte the loader wants (resume point). */
  offset: number;
  /** Refusal code (bad_signature, out_of_order, legacy_layout, …); "" when fine. */
  error: string;
  appVersion: number;
  appFwVersion: string;
  loaderReason: string;
  lastResult: string;
  loaderVersion: number;
  maxChunk: number;
  slotSize: number;
  /** Pull devices (Splanc MAX, docs/design/max-ota.md): the board its images are
   * built for ("pi3", …), naming the release asset max-<board>-<ver>.manifest. "" on a C6. */
  board?: string;
}

export interface OtaStatusMessage extends OtaStatusFlat {
  type: "ota_status";
}

// -- Wi-Fi rejoin policy (the "wifi_policy" feature) --------------------------
// docs/design/wifi-rejoin-policy.md; the app-side shape + wording live in
// net/wifiPolicy.ts. Enums ride the JSON boundary as their proto NAMES.

/** proto WifiMode, as its enum name. */
export type WifiModeName = "WIFI_MODE_AUTO" | "WIFI_MODE_FIXED" | "WIFI_MODE_MANUAL" | "WIFI_MODE_OFFLINE";

/** proto WifiLinkState, as its enum name. */
export type WifiLinkStateName =
  | "WIFI_LINK_UNKNOWN"
  | "WIFI_LINK_OFFLINE"
  | "WIFI_LINK_UNPROVISIONED"
  | "WIFI_LINK_IDLE"
  | "WIFI_LINK_SEARCHING"
  | "WIFI_LINK_JOINING"
  | "WIFI_LINK_JOINED";

/** Change the Wi-Fi rejoin policy (proto SetWifiPolicy). Unset fields keep the
 * device's value. manual / offline are refused while a fresh firmware update is
 * unconfirmed unless `force`. Reply: wifi_policy_state. */
export interface SetWifiPolicyMessage {
  type: "set_wifi_policy";
  mode?: WifiModeName;
  scanCapS?: number;
  intervalS?: number;
  decayAfterH?: number;
  sparseIntervalS?: number;
  force?: boolean;
  rejoinNow?: boolean;
}

/** Read the Wi-Fi rejoin policy (proto GetWifiPolicy). Reply: wifi_policy_state. */
export interface GetWifiPolicyMessage {
  type: "get_wifi_policy";
}

/** Reply to set/get_wifi_policy (proto WifiPolicyState). */
export interface WifiPolicyStateMessage {
  type: "wifi_policy_state";
  mode: WifiModeName;
  scanCapS: number;
  intervalS: number;
  decayAfterH: number;
  sparseIntervalS: number;
  state: WifiLinkStateName;
  /** Seconds until the next background scan (0 = none scheduled / scanning). */
  nextScanS: number;
  scans: number;
  ssid: string;
  /** Seconds since the network was last seen (0 = on it / unknown). */
  unseenS: number;
  decayed: boolean;
  /** A firmware update is installed but not yet confirmed. */
  otaPending: boolean;
  /** Why the last set_wifi_policy was not applied ("" = it was): "ota_pending". */
  refused: string;
  radioOn: boolean;
}

// -- Kiosk mode (docs/design/kiosk-mode.md; the "kiosk" feature) -------------

/** Read the kiosk state (proto GetKioskStatus). Reply: kiosk_status. */
export interface GetKioskStatusMessage {
  type: "get_kiosk_status";
}

/** Owner kiosk configuration (proto SetKioskConfig). Unset fields keep the
 * device's value. Allowed while the kiosk is disabled or on an owner-unlocked
 * connection, else error "kiosk_locked". Reply: kiosk_status, or error
 * "kiosk_secret_required" / "kiosk_no_effect" / "kiosk_bad_config". */
export interface SetKioskConfigMessage {
  type: "set_kiosk_config";
  enabled?: boolean;
  /** 10..86400 s (default 120). */
  idleTimeoutS?: number;
  /** Capture the current deck-A effect + uniforms + brightness as the attract show. */
  captureAttractFromCurrent?: boolean;
  /** Set / replace the owner secret (1..32 bytes). */
  ownerSecret?: string;
  // -- kiosk v2 (features "kiosk_pass", "kiosk_mesh"; net/kioskSetup.ts) --
  /** Make a new guest pass (old QR codes stop working). */
  rotateGuestPass?: boolean;
  guestPassRequired?: boolean;
  /** UTC seconds, 0 = never. */
  guestPassNotAfterS?: number;
  /** The effects visitors may pick (<= 8 stored effect ids; none = every stored effect). */
  kioskEffects?: { effectIds: string[] };
  loopOnIdle?: boolean;
  /** Set this exact 16-byte pass (proto3 JSON: base64). */
  guestPass?: string;
  visitorMesh?: boolean;
  visitorMeshGroup?: number;
  visitorAi?: boolean;
}

/** Owner-unlock this connection until it drops (proto KioskUnlock). Reply:
 * kiosk_status (ownerUnlocked = true), or error "kiosk_bad_secret". */
export interface KioskUnlockMessage {
  type: "kiosk_unlock";
  secret: string;
}

/** proto KioskEvent, as its enum name (why a kiosk_status was sent). */
export type KioskEventName =
  | "KIOSK_EVENT_NONE"
  | "KIOSK_EVENT_REVERTED"
  | "KIOSK_EVENT_ACTIVITY"
  | "KIOSK_EVENT_CONFIG";

/** Reply to the kiosk arms, also pushed unsolicited (proto KioskStatus).
 * proto3 JSON drops false / zero fields, so treat every field as optional. */
export interface KioskStatusMessage {
  type: "kiosk_status";
  enabled?: boolean;
  idleTimeoutS?: number;
  /** Seconds until the revert to the attract show (0 while it is showing). */
  idleRemainingS?: number;
  attractActive?: boolean;
  hasAttract?: boolean;
  attractName?: string;
  attractBrightness?: number;
  ownerUnlocked?: boolean;
  hasSecret?: boolean;
  event?: KioskEventName;
  // -- kiosk v2 (read with net/kioskSetup.ts kioskV2From) --
  guestPassRequired?: boolean;
  guestPassGen?: number;
  visitorOk?: boolean;
  kioskEffectMask?: number;
  /** The loop run, for the visitor's "now playing" (loopId 0 = none; net/loop.ts flatLoopNow). */
  loop?: {
    loopId?: number;
    entryIndex?: number;
    nEntries?: number;
    effectId?: string;
    showingDeck?: number;
    endsInMs?: number;
    paused?: string | number;
    resumeInS?: number;
  };
  scratchActive?: boolean;
  /** The pass (base64), only in an owner-unlocked reply. */
  guestPass?: string;
  loopOnIdle?: boolean;
  guestPassNotAfterS?: number;
  visitorMesh?: boolean;
  visitorMeshGroup?: number;
  visitorAi?: boolean;
}

// -- Lamp power (docs/design/lamp-power.md; the "power" feature) --------------

/** PowerTransition.style values. */
export const POWER_STYLE_CUT = 0;
export const POWER_STYLE_FADE = 1;
export const POWER_STYLE_EFFECT = 2;
/** PowerState.phase values. */
export const POWER_PHASE_OFF = 0;
export const POWER_PHASE_ON = 1;
export const POWER_PHASE_TURNING_ON = 2;
export const POWER_PHASE_TURNING_OFF = 3;
/** PowerState.source values (what made the last change). */
export const POWER_SOURCE_BOOT = 0;
export const POWER_SOURCE_CLIENT = 1;
export const POWER_SOURCE_TRIGGER = 2;
/** PowerConfig boot values. */
export const POWER_BOOT_LAST = 0;
export const POWER_BOOT_ON = 1;
export const POWER_BOOT_OFF = 2;
/** SubmitEffect.power_slot values. */
export const POWER_SLOT_ON = 1;
export const POWER_SLOT_OFF = 2;

/** Turn the lamp on / off (proto SetPower). Reply: power_state. */
export interface SetPowerMessage {
  type: "set_power";
  on?: boolean;
  /** Flip the current target instead of `on`. */
  toggle?: boolean;
  /** Cut straight to the target (no transition). */
  instant?: boolean;
  /** This change's transition length (0 = the configured one). */
  durationMs?: number;
}

/** How the lamp turns on or off (proto PowerTransition). */
export interface PowerTransitionFlat {
  /** POWER_STYLE_CUT / FADE / EFFECT (absent = 0 = cut on a reply). */
  style?: number;
  /** 0 / absent = the device default (700 ms on, 900 ms off). */
  durationMs?: number;
  /** The stored transition effect's id (read-only; empty = none stored). */
  effectId?: string;
  /** EFFECT: slot-addressed uniform preset (a keypoint's look), <= 8 values. */
  uniforms?: UniformValueFlat[];
  /** Display label of the look (a keypoint name). */
  label?: string;
  /** Replies: how many `uniforms` are stored. */
  uniformCount?: number;
}

/** Configure power behaviour (proto SetPowerConfig); unset fields unchanged. */
export interface SetPowerConfigMessage {
  type: "set_power_config";
  /** POWER_BOOT_LAST / ON / OFF. */
  boot?: number;
  onTransition?: PowerTransitionFlat;
  offTransition?: PowerTransitionFlat;
  /** Forget the stored ON (1) / OFF (2) / both (3) transition effects. */
  clearEffects?: number;
  /** The pool trigger (driver export, e.g. "touch_tap") that toggles the
   * lamp; "" unbinds. */
  toggleTrigger?: string;
  /** HITL test hook: override `simGpio`'s internal pull (simPull 1 up, 2 down). */
  simGpio?: number;
  simPull?: number;
}

/** The lamp's power state + config (proto PowerState): the reply to the power
 * arms and pushed unsolicited on every change. proto3 JSON drops false / zero
 * fields, so every field may be absent (read through {@link flatPowerState}). */
export interface PowerStateMessage {
  type: "power_state";
  on?: boolean;
  phase?: number;
  brightness?: number;
  effectId?: string;
  source?: number;
  boot?: number;
  onTransition?: PowerTransitionFlat;
  offTransition?: PowerTransitionFlat;
  toggleTrigger?: string;
  triggerCount?: number;
  seq?: number;
  transitionLeftMs?: number;
}

/** A power_state with every field filled in (absent proto3 defaults restored). */
export interface PowerState {
  on: boolean;
  phase: number;
  brightness: number;
  effectId: string;
  source: number;
  boot: number;
  onTransition: Required<Omit<PowerTransitionFlat, "uniforms">>;
  offTransition: Required<Omit<PowerTransitionFlat, "uniforms">>;
  toggleTrigger: string;
  triggerCount: number;
  seq: number;
  transitionLeftMs: number;
}

function flatTransition(t: PowerTransitionFlat | undefined): Required<Omit<PowerTransitionFlat, "uniforms">> {
  return {
    style: t?.style ?? POWER_STYLE_CUT,
    durationMs: t?.durationMs ?? 0,
    effectId: t?.effectId ?? "",
    label: t?.label ?? "",
    uniformCount: t?.uniformCount ?? 0,
  };
}

/** Fill a power_state's absent proto3 defaults. */
export function flatPowerState(m: Partial<PowerStateMessage>): PowerState {
  return {
    on: m.on ?? false,
    phase: m.phase ?? POWER_PHASE_OFF,
    brightness: m.brightness ?? 0,
    effectId: m.effectId ?? "",
    source: m.source ?? POWER_SOURCE_BOOT,
    boot: m.boot ?? POWER_BOOT_LAST,
    onTransition: flatTransition(m.onTransition),
    offTransition: flatTransition(m.offTransition),
    toggleTrigger: m.toggleTrigger ?? "",
    triggerCount: m.triggerCount ?? 0,
    seq: m.seq ?? 0,
    transitionLeftMs: m.transitionLeftMs ?? 0,
  };
}

/** Motion-sensor status (proto SensorStatus), as its enum NAME (proto3 JSON). */
export type SensorStatus =
  | "SENSOR_STATUS_UNSPECIFIED"
  | "SENSOR_STATUS_ABSENT"
  | "SENSOR_STATUS_UNKNOWN_DEVICE"
  | "SENSOR_STATUS_STARTING"
  | "SENSOR_STATUS_RUNNING"
  | "SENSOR_STATUS_FAULT"
  | "SENSOR_STATUS_DISABLED";

/** Calibration actions (proto CalibrateSensors.Action). */
export type SensorCalibration = "gyro_bias" | "level" | "reset";

/** Reply to get_sensors / calibrate_sensors (proto SensorState; the "sensors"
 * feature, docs/design/sensor-core.md). Vectors are empty unless RUNNING. */
export interface SensorStateMessage {
  type: "sensor_state";
  status: SensorStatus;
  part: string;
  i2cAddress: number;
  whoAmI: number;
  sdaGpio: number;
  sclGpio: number;
  /** m/s^2, fixture frame, gravity included. */
  accel: number[];
  /** rad/s, fixture frame, bias-corrected. */
  gyro: number[];
  /** w, x, y, z: fixture -> world (z up; yaw drifts without a magnetometer). */
  quat: number[];
  /** Unit DOWN vector, fixture frame. */
  gravity: number[];
  /** m/s^2, world frame, gravity removed. */
  linearAccel: number[];
  gyroBias: number[];
  temperatureC: number;
  shake: number;
  tapCount: number;
  shakeCount: number;
  atRest: boolean;
  sampleRateHz: number;
  samples: number;
  fifoOverflows: number;
  busErrors: number;
  fifo: boolean;
  calibrated: boolean;
  accelScaleCorrected: boolean;
  fusionCycles: number;
  calibrationSeq: number;
  calibrationResult: string;
  /** MPU INT pin (-1 = none); recorded, the device polls today. */
  intGpio: number;
  /** Settled up in the RAW IMU frame while at rest (extrinsic calibration). */
  restUpImu: number[];
  restUpSigmaDeg: number;
  restSamples: number;
  /** R_fi (IMU -> map frame), w,x,y,z. */
  mountQuat: number[];
  mountExtrinsic: boolean;
  mountYawResolved: boolean;
  mountPoses: number;
  mountResidualDeg: number;
  mountCalibratedAtMs: number;
  /** Magnetometer: 0 none, 1 calibrating (turn the board), 2 heading locked, 3 locked but disturbed. */
  magState?: number;
  /** Calibrated field, fixture frame, µT (3). */
  magUt?: number[];
  magFieldUt?: number;
  magAxisRot?: number;
  /** Calibration progress (rad², locks at ~0.15). */
  magExcitation?: number;
  magRejected?: number;
  /** Barometer (absent without one). */
  pressurePa?: number;
  baroTempC?: number;
  baroAltM?: number;
}

/** Reply to scan_i2c (proto I2cScanResult): ACKing 7-bit addresses. */
export interface I2cScanResultMessage {
  type: "i2c_scan_result";
  addresses: number[];
}

/** Reply to submit_driver / remove_driver / get_driver_state (proto
 * DriverState; the "drivers" feature, FUG-107). */
export interface DriverStateMessage {
  type: "driver_state";
  running: boolean;
  pollIntervalMs: number;
  exports: { name: string; value: number[] }[];
  lastPoll: string;
  polls: number;
  busErrors: number;
  pollCyclesMean: number;
  pollCyclesMax: number;
  pollInstrsMean: number;
  busOps: number;
  heapBytes: number;
  jitterUsMax: number;
  feedImu: boolean;
  /** The driver blob (driver_blob): its size and how much of it arrived. */
  blobBytes?: number;
  blobReceived?: number;
}

// -- The on-device effect store (docs/design/effect-store.md) ----------------

/** One effect in the device's store (proto StoredEffectInfo). `uniforms` are its
 * uniforms' names (the start of the list if they didn't all fit the store's
 * summary); `decks` the decks it is loaded on right now. */
export interface StoredEffectInfoFlat {
  effectId: string;
  name?: string;
  fxbBytes?: number;
  uniforms?: string[];
  decks?: number[];
}

/** Reply to list_stored_effects / delete_stored_effect (proto StoredEffectList). */
export interface StoredEffectListMessage {
  type: "stored_effect_list";
  effects?: StoredEffectInfoFlat[];
  capacity?: number;
}

/** Load a stored effect onto a deck (proto LoadStoredEffect). Reply: result_ready. */
export interface LoadStoredEffectMessage {
  type: "load_stored_effect";
  effectId: string;
  deck?: number;
  activate?: boolean;
}

/** Reply to list_effects (proto EffectList). */
export interface EffectListMessage {
  type: "effect_list";
  effects: StoredEffectFlat[];
}

/** A fixture's pose in a shared room frame (proto FixturePose): room-frame LED
 * position = translation + rotation * (scale * led.pos). */
export interface FixturePoseFlat {
  room: string;
  /** metres, [x, y, z] */
  translation: number[];
  /** unit quaternion [x, y, z, w]; empty = identity */
  rotation: number[];
  /** 0 = 1 */
  scale: number;
  /** Optional room bounding box (room.min / room.max); empty = the fixture's own. */
  roomMin?: number[];
  roomMax?: number[];
}

/** Set (or clear) the fixture's room pose. Firmware advertising "fixture_pose"
 * answers it; persisted unless commit=false. Reply: welcome (with `pose`). */
export interface SetFixturePoseMessage {
  type: "set_fixture_pose";
  pose?: FixturePoseFlat;
  clear?: boolean;
  commit?: boolean;
}

/** Pin effect time to a shared epoch in the DEVICE's clock (time_sync_pong's
 * domain): time = (now - epochMs) / 1000. Firmware advertising "time_base"
 * answers it; runtime only. Reply: welcome (with `timeBaseMs`). */
export interface SetTimeBaseMessage {
  type: "set_time_base";
  epochMs: number;
  clear?: boolean;
}

// -- Chunked-upload arms (flat shapes) --------------------------------------
// Shard a large submit_map / submit_topology across several small frames so no
// single one forces the player's mbedtls to allocate a big contiguous TLS
// record buffer (the C6 OOMs its handshake trying to alloc a ~15 KB record for
// a full map). The client slices the encoded envelope into `payload` windows;
// the player reassembles + decodes on `last`. See client.ts sendChunked().

/** One byte-window of a sharded upload (proto UploadChunk). `payload` is a
 * slice of the encoded submit_map / submit_topology frame, in `seq` order. */
export interface UploadChunkMessage {
  type: "upload_chunk";
  uploadId: number;
  seq: number;
  last: boolean;
  kind: UploadKind; // proto enum rides the JSON boundary as its name
  payload: Uint8Array;
}

/** Reply to a non-final UploadChunk (proto ChunkAck): the player has the
 * window and is ready for the next; echoes upload_id/seq for pacing. */
export interface ChunkAckMessage {
  type: "chunk_ack";
  uploadId: number;
  seq: number;
}

/** Reply to a live-control update that carried a `seq` (proto ControlAck,
 * firmware feature "control_ack"): that update — and all before it — is applied. */
export interface ControlAckMessage {
  type: "control_ack";
  seq: number;
}

// -- Perf arms (flat shapes) ------------------------------------------------
// Perf-monitoring instrumentation (docs/design/perf-monitoring.md). Same
// firmware↔phone drain-on-poll shape as FrameTiming; native integer units
// (cycles/bytes/counts). Proto enum SetPerf.Mode rides the JSON boundary as its
// name string ("OFF"|"BASIC"|"FULL"), matching how fromJson resolves enums.

/** Instrumentation tier: OFF = no stream, BASIC = Tier-0 cycle/heap spans,
 * FULL = Tier-0 + Tier-1 per-opcode counting + stack high-water. */
export type PerfMode = "OFF" | "BASIC" | "FULL";

/** Configure effect perf instrumentation (proto SetPerf). `intervalMs` = 0 is
 * poll-only; > 0 asks the device to push perf_report unsolicited. */
export interface SetPerfMessage {
  type: "set_perf";
  mode: PerfMode;
  intervalMs: number;
}

/** Drain the perf ring + current window now (proto GetPerfReport). */
export interface GetPerfReportMessage {
  type: "get_perf_report";
}

/** One instrumented effect frame (proto PerfFrame). All native integer units. */
export interface PerfFrameFlat {
  seq: number;
  updateCycles: number;
  shadeCycles: number;
  frameCycles: number;
  showCycles: number;
  ledCount: number;
  instrUpdate: number;
  instrShade: number;
  stackMax: number;
}

/** Rolled-up perf report (proto PerfReport). Reply to get_perf_report/set_perf
 * and the unsolicited push when intervalMs > 0. */
export interface PerfReportMessage {
  type: "perf_report";
  effectId: string;
  fxbHash: number;
  cpuHz: number;
  budgetCycles: number;
  /** The framerate autoscaler's live target FPS (FUG-82); budgetCycles =
   * cpuHz / currentFps. 0/absent = firmware without it (fixed 30 fps budget). */
  currentFps?: number;
  frameCyclesMin: number;
  frameCyclesMean: number;
  frameCyclesMax: number;
  updateCyclesMean: number;
  shadeCyclesMean: number;
  showCyclesMean: number;
  overruns: number;
  droppedFrames: number;
  samplesDropped: number;
  heapFree: number;
  heapMinFree: number;
  heapLargestFree: number;
  ticks: PerfFrameFlat[];
}

// -- FX debugger (docs/design/fx-debugger.md) --------------------------------
// Pause / step the device's FX engine and read it back. `bytes` fields arrive as
// base64 strings (like stored_map_chunk.data); web/src/fx/fxDebug.ts decodes them.

/** FxDebugControl.Action. */
export const FX_DEBUG_ACTION = { status: 0, pause: 1, resume: 2, step: 3 } as const;

/** Pause / resume / step the FX engine, or read its debugger state. */
export interface FxDebugControlMessage {
  type: "fx_debug_control";
  action: number;
  frames?: number;
  dt?: number;
  toTime?: number;
  holdMs?: number;
}

/** GetFxSnapshot.Section. */
export const FX_SECTION = {
  output: 0,
  wire: 1,
  uniforms: 2,
  state: 3,
  arena: 4,
  program: 5,
  ledContext: 6,
  lut: 7,
  raw: 8,
  graph: 9,
} as const;
export type FxSectionName = keyof typeof FX_SECTION;

/** Read bytes [offset, offset + maxLen) of one snapshot section. */
export interface GetFxSnapshotMessage {
  type: "get_fx_snapshot";
  section: number;
  deck?: number;
  offset: number;
  maxLen?: number;
}

/** Re-run one LED's shade() on the interpreter and return its VM locals. */
export interface DebugFxLedMessage {
  type: "debug_fx_led";
  led: number;
  deck?: number;
  maxLocals?: number;
}

export interface FxDeckDebugFlat {
  deck: number;
  effectId: string;
  fxbHash: number;
  fxbBytes: number;
  renders: boolean;
  flags: number;
  jitBlocks: number;
  arenaBytes: number;
  stateSlots: number;
  uniformSlots: number;
  morphRunning: boolean;
}

export interface FxDebugStateFlat {
  paused: boolean;
  stepsPending: number;
  holdRemainingMs: number;
  time: number;
  dt: number;
  frame: number;
  ledCount: number;
  decks: FxDeckDebugFlat[];
  crossfade: number;
  crossfadeMode: number;
  currentFps: number;
  targetFps: number;
  brightness: number;
  lut: boolean;
  /** base64: 6 bytes, ch0 then ch1 source permutation. */
  colorOrder: string;
  channel0Leds: number;
  channel1Leds: number;
  /** base64: FX_FRAME_V1. */
  frameCtx: string;
  lastUpdateOutcome: number;
  budget: number;
  timeBase: boolean;
  resumeReason: string;
  layoutVersion: number;
}

export interface FxSnapshotChunkFlat {
  section: string | number;
  deck: number;
  totalLen: number;
  offset: number;
  /** base64 */
  data: string;
  frame: number;
  paused: boolean;
}

export interface FxLedDebugFlat {
  led: number;
  deck: number;
  /** base64, 3 bytes each. */
  rgb: string;
  rgbJit: string;
  output: string;
  outcome: number;
  /** f32 values (proto3 JSON: NaN / Infinity arrive as strings). */
  locals: (number | string)[];
  /** base64: one FX_LED_V1 record. */
  ledContext: string;
  instructions: number;
  stackMax: number;
}

/** The single reply arm of all three debugger requests. */
export interface FxDebugMessage {
  type: "fx_debug";
  state?: FxDebugStateFlat;
  chunk?: FxSnapshotChunkFlat;
  led?: FxLedDebugFlat;
}

// -- MappingBundle (.binpb file format) -------------------------------------
// A standalone map+topology file for offline effect experimentation: exported
// by the phone (post-solve) or dumped from a player, imported into the effects
// workspace. Same flat<->proto boundary as the envelopes (null == unset, the
// Vec3-list shape conversion for trajectory/polyline), just no oneof arm.

export interface MappingBundle {
  map: OutputMap;
  topology: Topology;
  /** The fixture's LED groups (docs/design/led-groups.md); undefined = none. */
  groups?: LedGroups;
}

/** proto UploadChunk.Kind: what a sharded upload reassembles. */
export type UploadKind = "MAP" | "TOPOLOGY" | "EFFECT" | "GROUPS" | "MODULE";

/** One LED group (proto LedGroup): a dotted path, the LED ids listed directly on
 * it as flat [start, count, ...] ranges, and a display colour (0xRRGGBB; 0 or
 * undefined = automatic). Structurally the same as geom/ledGroups.ts LedGroupDef. */
export interface LedGroupFlat {
  path: string;
  ranges: number[];
  color?: number;
}

/** A fixture's LED groups (proto LedGroups), authored on the map `mapId`.
 * Structurally the same as geom/ledGroups.ts LedGroupsDoc. */
export interface LedGroups {
  mapId: string;
  groups: LedGroupFlat[];
}

/** submit_groups (feature "led_groups"): store the fixture's groups, or remove
 * them (`clear`). Reply: result_ready{mapId}, or error no_map / map_mismatch /
 * bad_groups / groups_too_large. */
export interface SubmitGroupsMessage {
  type: "submit_groups";
  groups?: LedGroups;
  clear?: boolean;
}

/** submit_module (feature "fx_link"): a group module (FXM1) for the loaded cores
 * whose import table matches. Reply: result_ready{mapId: "fxm:%08x"}, or error
 * bad_module / module_too_large / stale_module. */
export interface SubmitModuleMessage {
  type: "submit_module";
  fxm: Uint8Array;
}

// -- Topics (docs/design/mesh-messaging.md §5; firmware feature "mesh_topics") ----

/** set_topic (proto SetTopic): a topic's value on this member, as a value heard from the
 * mesh would set it (never published on from there), and/or how the member publishes its
 * own topics. Relayed by mesh_send. No reply. */
export interface SetTopicMessage {
  type: "set_topic";
  /** [a-z0-9_/], 1-23 bytes; may be empty with only `publish`. */
  name?: string;
  /** 1..16 values (empty: leave the value). */
  values?: number[];
  publish?: { set: true; hz?: number; meshScope?: boolean; prefix?: string };
}

// -- Scenes (docs/design/mesh-messaging.md §4; firmware feature "mesh_scenes") ----

/** One lamp set's part of a scene (proto SceneEntry). */
export interface SceneEntryMessage {
  /** A mesh group id 1..255; 0/absent: `nodes`, or every member when none. */
  lampSet?: number;
  nodes?: number[];
  effectId: string;
  transitionMs?: number;
  brightness?: number;
}

/** proto Scene. */
export interface SceneMessage {
  id: string;
  name?: string;
  entries: SceneEntryMessage[];
}

/** store_scene: keep a scene (replacing one with its id), or delete one. Relayed by
 * mesh_send. Reply: scene_state. */
export interface StoreSceneMessage {
  type: "store_scene";
  scene?: SceneMessage;
  deleteId?: string;
}

/** cue_scene: show this member's own entry of a stored scene from `anchorUnixMs` (mesh
 * time; 0 = at once). Relayed by mesh_send. Reply: scene_state. uint64 as a decimal string. */
export interface CueSceneMessage {
  type: "cue_scene";
  sceneId: string;
  anchorUnixMs?: string | number;
  transitionMs?: number;
}

/** get_scenes: what the member holds (and with `id`, that scene whole). Reply: scene_state. */
export interface GetScenesMessage {
  type: "get_scenes";
  id?: string;
}

/** proto SceneResult, as its JSON name. */
export type SceneResultName =
  | "SCENE_OK"
  | "SCENE_FULL"
  | "SCENE_BAD"
  | "SCENE_NOT_FOUND"
  | "SCENE_NO_EFFECT"
  | "SCENE_NO_STORE"
  | "SCENE_BUSY";

/** scene_state (proto SceneState), as it arrives. */
export interface SceneStateMessage {
  type: "scene_state";
  ids?: string[];
  current?: string;
  entry?: number;
  effectId?: string;
  cuedUnixMs?: string | number;
  missing?: string[];
  result?: SceneResultName;
  scene?: SceneMessage;
}

// -- Device log (docs/design/device-log.md; firmware feature "device_log") ----

/** proto DeviceLogPart, as its JSON name. */
export type DeviceLogPart =
  | "DEVICE_LOG_TEXT"
  | "DEVICE_LOG_CLOSES"
  | "DEVICE_LOG_INCIDENTS"
  | "DEVICE_LOG_TELEMETRY"
  | "DEVICE_LOG_MEMBER"
  | "DEVICE_LOG_RECORDS";

/** Read part of a device's retained diagnostics (proto GetDeviceLog). Reply: device_log.
 * Page by asking again from the reply's `next`. uint64 fields go as decimal strings (or
 * numbers) — proto3 JSON. */
export interface GetDeviceLogMessage {
  type: "get_device_log";
  part?: DeviceLogPart;
  offset?: number | string;
  maxBytes?: number;
  /** 0 = the chip that answers; 1 = the P4 behind a C6 front end. */
  source?: number;
  /** A mesh member's node id; 0 = this device. */
  node?: number;
}

/** One page of a device's retained diagnostics (proto DeviceLog). The uint64 positions
 * arrive as decimal strings (proto3 JSON); `data` and `counters` stay base64 strings
 * (b64ToBytes): TEXT data is UTF-8 log bytes, CLOSES data whole 12-byte close records,
 * counters a little-endian u16 per close reason. A non-empty `error` = not served. */
export interface DeviceLogMessage {
  type: "device_log";
  part: DeviceLogPart;
  source: number;
  node: number;
  start: string;
  end: string;
  offset: string;
  next: string;
  data: string;
  layout: number;
  recordSize: number;
  bootCount: number;
  bootStart: string;
  counters: string;
  error: string;
  /** RECORDS: the image the records' string offsets are into (base64 of 12 bytes:
   * read-only data address, size, CRC-32; little-endian). */
  build?: string;
}

/** Strings of the device's image by offset, for decoding DEVICE_LOG_RECORDS (proto
 * GetLogStrings; firmware feature "device_log_records"). Reply: log_strings. */
export interface GetLogStringsMessage {
  type: "get_log_strings";
  /** At most 32. */
  offsets: number[];
}

export interface LogStringsMessage {
  type: "log_strings";
  /** As DeviceLog.build (base64). */
  build?: string;
  strings?: { offset?: number; text?: string; unknown?: boolean }[];
  error?: string;
}

// -- Board power (splanc.mini; proto SetBoardPower / BoardPowerState) -----------

/** Change the board's electrical power (proto SetBoardPower). Unset fields keep their
 * value. The firmware drains the ports, ramps the rail, verifies it and re-enables them,
 * from any supply. 12 V destroys 5 V strips. Reply: board_power_state. */
export interface SetBoardPowerMessage {
  type: "set_board_power";
  /** 5000 or 12000. */
  ledSupplyMv?: number;
  /** Bit n = output port n powered. */
  portEnableMask?: number;
  qwiicPower?: boolean;
  clearFaults?: boolean;
}

/** Read the board's electrical power (proto GetBoardPower). Reply: board_power_state. */
export interface GetBoardPowerMessage {
  type: "get_board_power";
}

/** One LED output port (proto BoardPowerPort). */
export interface BoardPowerPort {
  enabledByUser: boolean;
  /** "off" / "ramping" / "on" / "backoff" / "lockout". */
  state: string;
  en: boolean;
  mv: number;
  ma: number;
  trips: number;
}

/** Reply to set/get_board_power (proto BoardPowerState). */
export interface BoardPowerStateMessage {
  type: "board_power_state";
  supported: boolean;
  ledSupplyMv: number;
  ledSupplyDrivenMv: number;
  /** "boot" / "draining" / "settling" / "ready" / "fault". */
  railState: string;
  /** "" / "over" / "under" / "no_settle". */
  railFault: string;
  railMv: number;
  railMa: number;
  ports: BoardPowerPort[];
  pd: boolean;
  contractMv: number;
  contractMa: number;
  budgetMa: number;
  budgetPortMa: number;
  limitQ8: number;
  qwiicPower: boolean;
  qwiicMv: number;
  qwiicMa: number;
  tempMdeg: number;
  failsafe: boolean;
  /** Why the last set_board_power was not applied ("" = it was). */
  refused: string;
  i2cErrors: number;
}

// -- Microphone (proto GetAudio / AudioState; docs/design/audio.md) -------------

/** Read the microphone's features and the frames after `sinceSeq` (0 = the newest
 * the device holds, at most 64). Reply: audio_state. */
/** Ask the device to push sensor_state / audio_state / board_power_state at these
 * rates (per second, 0 = off) over this socket, instead of being polled. Reply:
 * telemetry_subscription with the rates granted (clamped; audio 0 without a mic). */
export interface SubscribeTelemetryMessage {
  type: "subscribe_telemetry";
  sensorHz?: number;
  audioHz?: number;
  powerHz?: number;
  /** Also stream raw microphone samples (audio_pcm pushes, ~16 KB/s). */
  pcm?: boolean;
  /** beat_debug pushes per second (max 10). */
  beatHz?: number;
}

export interface TelemetrySubscriptionMessage {
  type: "telemetry_subscription";
  sensorHz: number;
  audioHz: number;
  powerHz: number;
  pcm?: boolean;
  beatHz?: number;
}

/** One neighbour as a fixture's beat node sees it (BeatDebug.peers). */
export interface BeatPeerMessage {
  node?: number;
  ageMs?: number;
  oscBpm?: number;
  oscConf?: number;
  evidenceBpm?: number;
  evidenceConf?: number;
  /** Its beat phase minus ours, beats (-0.5..0.5); NaN (as received: "NaN") = unknown. */
  phaseDiff?: number | string;
  countDiff?: number;
}

/** A fixture's beat node for the beat-mesh debugger (proto BeatDebug; int64s arrive as
 * strings). */
export interface BeatDebugMessage {
  type: "beat_debug";
  tMeshUs?: string | number;
  node?: number;
  mesh?: boolean;
  solo?: boolean;
  mic?: boolean;
  livePeers?: number;
  consensusBpm?: number;
  coherence?: number;
  ownBpm?: number;
  ownConf?: number;
  ownTempoClarity?: number;
  ownPhaseClarity?: number;
  poolBpm?: number;
  poolConf?: number;
  poolStreams?: number;
  evidenceBpm?: number;
  evidenceConf?: number;
  oscBpm?: number;
  oscConf?: number;
  outBpm?: number;
  outPhase?: number;
  outCount?: number;
  outConf?: number;
  meshOffsetUs?: string | number;
  hopsDropped?: number;
  txOnsets?: number;
  txModels?: number;
  rxModels?: number;
  rxOnsets?: number;
  txDropped?: number;
  counterJumps?: number;
  adoptions?: number;
  octaveSwitches?: number;
  clockSteps?: number;
  peers?: BeatPeerMessage[];
}

/** Raw microphone samples (a subscribe_telemetry pcm push), as received: proto JSON
 * carries the uint64 as a string and the bytes as base64 (see LedMapperClient's
 * onTelemetry for the decoded form). */
export interface AudioPcmMessage {
  type: "audio_pcm";
  firstSample?: string | number;
  rateHz?: number;
  samples?: string;
  /** Mesh µs of firstSample (int64 as a string). */
  tMeshUs?: string | number;
  /** 0 = G.711 mu-law. */
  encoding?: number;
}

export interface GetAudioMessage {
  type: "get_audio";
  sinceSeq?: number;
}

/** The microphone's state (proto AudioState). Boards without a mic: supported = false. */
export interface AudioStateMessage {
  type: "audio_state";
  supported: boolean;
  /** Hops are arriving. */
  running: boolean;
  /** The part, e.g. "T5848". */
  mic: string;
  sampleRateHz: number;
  captureRateHz: number;
  /** µs between frames (10 000). */
  hopUs: number;
  /** The newest frame's sequence number. */
  seq: number;
  frameCount: number;
  /** base64: frameCount frames of frameBytes bytes, oldest first: level, peak,
   * bands[8], onset (0..255 = 0..1), flags (bit 0 clipped). */
  frames: string;
  frameBytes: number;
  /** The newest hop's uniforms (audio_level, audio_peak, audio_bands, audio_onset), 0..1. */
  level: number;
  peak: number;
  bands: number[];
  onset: number;
  levelDbfs: number;
  peakDbfs: number;
  floorDbfs: number;
  ceilingDbfs: number;
  bandDbfs: number[];
  /** Spectral flux and its < 200 Hz part, dB per bin. */
  flux: number;
  lowFlux: number;
  /** 9 edges for the 8 bands, Hz. */
  bandEdgesHz: number[];
  clipped: number;
  overflows: number;
  droppedHops: number;
  hops: number;
  /** CPU cycles per hop of the feature extraction. */
  hopCycles: number;
  /** Hops are stamped on mesh time (else local time). */
  meshTime: boolean;
  /** Capture → loop-task ingestion, µs. */
  ingestAgeUs: number;
  /** The beat as the renderer sees it (the audio_bpm / audio_beat_phase / audio_beat /
   * audio_beat_conf uniforms); all 0 until a beat is tracked. */
  beatBpm?: number;
  /** 0..1 through the current beat. */
  beatPhase?: number;
  beatCount?: number;
  /** 0..1 tracker confidence. */
  beatConf?: number;
  /** The beat node is allocated (a hop or a BEAT packet arrived). */
  beatActive?: boolean;
  beatDropped?: number;
}

/** proto FxLinkState (StoredEffect.link), as its JSON name. */
export type FxLinkState =
  | "FX_LINK_NONE"
  | "FX_LINK_OK"
  | "FX_LINK_NO_MODULE"
  | "FX_LINK_PARTIAL"
  | "FX_LINK_STALE";

/** Encode a bundle's proto fields (map, topology, groups) and nothing else: a
 * bundle read back with `LedMapperClient.pullStoredMap` carries the
 * device's `groupsHash` beside them, and a pulled, edited bundle must encode
 * without the caller stripping it first. */
export function encodeMappingBundle(bundle: MappingBundle): Uint8Array {
  const { map, topology, groups } = bundle;
  const fields: MappingBundle = groups === undefined ? { map, topology } : { map, topology, groups };
  const inner = trajectoryToProto(stripNulls(fields)) as Json;
  return toBinary(MappingBundleSchema, fromJson(MappingBundleSchema, inner as JsonValue));
}

export function decodeMappingBundle(data: Uint8Array): MappingBundle {
  const msg = fromBinary(MappingBundleSchema, data);
  const json = toJson(MappingBundleSchema, msg, { alwaysEmitImplicit: true }) as Json;
  const flat = trajectoryFromProto(json) as Json;
  const out: MappingBundle = {
    map: (flat["map"] ?? null) as unknown as OutputMap,
    topology: (flat["topology"] ?? null) as unknown as Topology,
  };
  const groups = flat["groups"] as Json | undefined;
  if (groups) {
    out.groups = {
      mapId: (groups["mapId"] as string | undefined) ?? "",
      groups: ((groups["groups"] as Json[] | undefined) ?? []).map((g) => {
        const def: LedGroupFlat = {
          path: (g["path"] as string | undefined) ?? "",
          ranges: ((g["ranges"] as number[] | undefined) ?? []).slice(),
        };
        const color = g["color"] as number | undefined;
        if (color) def.color = color;
        return def;
      }),
    };
  }
  return out;
}

function fromJsonEnvelope<T extends DescMessage>(
  schema: T,
  arm: string,
  inner: Json,
): MessageShape<T> {
  return fromJson(schema, { [arm]: inner } as JsonValue);
}
