/**
 * M7 — WebSocket control-plane client (design doc §6 M7, §7).
 *
 * One `LedMapperClient` owns the socket to the Pi: hello/welcome handshake,
 * SNTP-style clock sync ({@link syncClock}), start/stop mapping, detection
 * batching, and status/pattern polling.
 *
 * Reliability model: detection batches are appended to an outbound queue and
 * only dropped once written to an OPEN socket; if the socket drops, the queue
 * survives, the client reconnects with backoff, re-runs the hello handshake,
 * and flushes. The §7 contract has no per-batch ack, so an in-flight batch on
 * a dying socket can still be lost — acceptable at ~1 batch/second against a
 * 70-observation-per-LED capture.
 *
 * The transport is injectable (`SocketFactory`) so the whole state machine is
 * unit-testable with a fake socket.
 */

import type {
  ClientMessage,
  CodeParams,
  ConfigureOptions,
  DetectionRecord,
  ExposureStats,
  FrameTimingMessage,
  ImuSample,
  LiveMapMessage,
  MappingStartedMessage,
  MappingStoppedMessage,
  OutputMap,
  PatternStateMessage,
  PlaybackParams,
  PlaybackStateMessage,
  Topology,
  ResultReadyMessage,
  ServerMessage,
  SolveStatusMessage,
  StartMappingOptions,
  StatusMessage,
  StoredMapChunkMessage,
  WelcomeMessage,
} from "@ledmapper/protocol";
import {
  FX_DEBUG_ACTION,
  type ChunkAckMessage,
  type DeviceLogMessage,
  type GetDeviceLogMessage,
  type ColorCorrectionStateMessage,
  type ColorOrder,
  decodeMappingBundle,
  type BlendOptions,
  type EffectListMessage,
  type LoadStoredEffectMessage,
  type StoredEffectListMessage,
  type EffectUniformsMessage,
  type KeypointListMessage,
  type KeypointMessage,
  type KeypointWeightFlat,
  type FixturePoseFlat,
  type HardwareConfigStateMessage,
  type MappingBundle,
  type LedGroups,
  type UploadKind,
  type OtaStatusMessage,
  type PerfMode,
  type PerfReportMessage,
  type SetTextureMessage,
  type TlsInfoMessage,
  type StorageInfoMessage,
  type FpsStateMessage,
  flatFpsState,
  type SensorStateMessage,
  type SensorCalibration,
  type I2cScanResultMessage,
  type DriverStateMessage,
  type UniformValueFlat,
  type DebugFxLedMessage,
  type FxDebugControlMessage,
  type FxDebugMessage,
  type GetFxSnapshotMessage,
} from "./proto";
import { EffectLane, FETCH_MS, type EffectChoice, type EffectProgress, type Gate } from "./effectLane";
import { MESH_REPLY_MS, MeshResend, type MeshTo } from "./meshResend";
import type { SavedLooksMessage } from "./savedLooks";
import type { ColorBlock } from "@ledmapper/protocol";
import { bestSample, ServerClock, syncSample, type SyncSample } from "./clocksync";
import { decodeServer, encodeClient, type KioskStatusMessage, type SetKioskConfigMessage, type SetTopicMessage } from "./proto";
import {
  flatPowerState,
  type PowerState,
  type PowerStateMessage,
  type SetPowerConfigMessage,
} from "./proto";
import {
  flatClockState,
  type ClockState,
  type ClockStateMessage,
  type SetClockConfigMessage,
  type SetWallClockMessage,
} from "./wallClock";
import {
  flatScheduleState,
  type DeleteScheduleMessage,
  type ScheduleState,
  type ScheduleStateMessage,
  type SetScheduleMessage,
} from "./schedule";
import {
  flatLoopState,
  type DeleteLoopMessage,
  type LoopControlMessage,
  type LoopState,
  type LoopStateMessage,
  type SetLoopMessage,
} from "./loop";
import { flatSceneState, sceneMessage, type SceneDef, type SceneState } from "./scenes";
import type { SceneStateMessage } from "./proto";
import { LiveControl, applyAt } from "./liveControl";
import { fxbFormatProblem } from "./fxbFormat";
import { fxbSizeProblem, meshMemberSizeProblem } from "./fxbSize";
import { CLOSE_AFTER_ASK_MS, forgetUniforms, UniformsGate, type RunningEffect } from "./uniformsGate";
import {
  meshAdminMessage,
  meshTopologyRequest,
  readMeshTopology,
  meshResultCode,
  meshResultError,
  meshLargeSender,
  meshRoute,
  wrapForMesh,
  deviceCanGateway,
  deviceHasMesh,
  isMeshReceipt,
  MESH_DIRECT_FALLBACK,
  MESH_GATEWAY_LAMPS,
  MESH_NO_GATEWAY,
  MESH_RELAY_TYPES,
  MESH_INNER_MAX,
  MESH_TARGET_NODES_MAX,
  MESH_VISITOR_EXTRA_TYPES,
  MESH_VISITOR_FALLBACK,
  meshOpId,
  meshPeers,
  type MeshAdminOp,
  type MeshAdminResultInfo,
  type MeshInfoMessage,
  type MeshResultInfo,
  type MeshStateInfo,
} from "./mesh";
import { meshDriverMessage, meshEffectMessage, meshModuleMessage, meshShareMessage, type MeshModuleOptions, type MeshShareOptions } from "./meshEffect";
export type { MeshShareOptions } from "./meshEffect";

/** {@link LedMapperClient.pullStoredMap}'s result: the bundle plus the device's
 * `groups_hash` of its stored LED groups (0 = none). */
export type PulledMappingBundle = MappingBundle & { groupsHash: number };
export { applyAt } from "./liveControl";
import type { CaptureProfileFlat } from "../capture/captureProfile";
import type { UpdateLink } from "./otaUpdate";
import { usableWelcome, waitsForUpdate, WAITING_ERROR } from "./safeStart";
import { normalizeWifiPolicy, wifiPolicyMessage, type WifiPolicy, type WifiPolicyRequest } from "./wifiPolicy";
import {
  configToWire as ethConfigToWire,
  controllersFromWire,
  protocolToWire as ethProtocolToWire,
  stateFromWire as ethStateFromWire,
  type DiscoveredController,
  type EthernetConfig,
  type EthernetState,
  type NetworkOutput,
} from "./ethernet";
import {
  peerCause,
  RECENT_SENDS,
  timeoutOf,
  type AppCloseCause,
  type CloseCause,
  type SocketCloseInfo,
} from "./closeReason";
export type { SocketCloseInfo } from "./closeReason";

/** Why a lamp that answered must not be used (lampCert.ts decides). */
export interface CertRefusal {
  /** The MAC the lamp gave, and the certificate it proved ("" when that isn't known). */
  mac: string;
  reported: string;
  deviceName: string;
  /** "changed": the lamp remembered under this MAC had another certificate. "other": the
   * lamp saved at this address had another certificate, and a lamp not met before answers. */
  kind: "changed" | "other";
}

/** The subset of the WebSocket API the client uses (fakeable in tests). */
export interface SocketLike {
  readonly readyState: number;
  binaryType?: string;
  send(data: string | Uint8Array): void;
  close(): void;
  onopen: ((ev?: unknown) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  /** Bytes queued but not yet handed to the network (WebSocket.bufferedAmount);
   * absent when the transport can't tell. Paces the live-control channel. */
  readonly bufferedAmount?: number;
  /** The same for a transport whose queue must not pace live control (BLE): bytes accepted by
   * `send` that haven't left yet. An upload's deadline runs only while nothing moves. */
  readonly unsentBytes?: number;
  /** SHA-256 of the certificate the handshake proved, for a transport that knows it. */
  readonly certSha256?: string;
  /** The connection failed because the server's certificate wasn't accepted (a server outside
   * the user's networks, in the iOS app). */
  readonly certRejected?: boolean;
  /** Asked with the first welcome: why this lamp must not be used (lampCert.ts), or null.
   * A refused socket is closed with nothing but the hello sent on it. */
  refuses?(w: WelcomeMessage): CertRefusal | null;
  /** Set by a transport whose own flow control keeps the device's receive buffer from
   * overrunning (BLE writes without response, bleTransport.ts): sharded uploads use
   * `bytes` windows and keep `depth` of them in flight instead of awaiting each ack. */
  readonly uploadWindow?: { bytes: number; depth: number } | undefined;
  /** A transport that must know which reply a message waits for (bridgeSocket.ts) has this;
   * the client sets it right before `send`. */
  nextReply?: string | null;
  /** Live-control updates that may be under way at once (default 1). */
  readonly controlDepth?: number;
}

export type SocketFactory = (url: string) => SocketLike;

const SOCKET_OPEN = 1; // WebSocket.OPEN
const SOCKET_CLOSED = 3; // WebSocket.CLOSED

/** Backoff cap while a caller waits for the device to come back (waitForWelcome):
 * short, so a device that just finished rebooting is picked up within ~2 s. Each
 * attempt is still bounded by connectTimeoutMs, so this can't storm the device. */
export const AWAITED_RECONNECT_MAX_MS = 2000;

// Byte-window size for sharded uploads (submit_map / submit_topology). Kept
// well under a TLS record so the player's mbedtls allocates a small (~this-big)
// record buffer per window on its fragmented heap, instead of one ~15 KB block
// that OOMs the C6's handshake. A whole frame <= this is sent as one window.
const CHUNK_BYTES = 4096;

/** How long a pipelined upload window may wait for its chunk_ack once it has left the phone
 * (a map window's flash append is tens of ms; past this the link or the device has lost it). */
const CHUNK_ACK_TIMEOUT_MS = 20_000;
/** How long an effect upload may stand still (nothing leaving the phone, no answer) before it
 * counts as unanswered. The clock restarts with every byte that leaves, so a big effect on a
 * weak link is never cut off while it moves; it counts seconds the page really ran, so a
 * phone that slept doesn't use it up. A lamp short of memory can drop an upload without a
 * word while the link stays up: without this the app said "Uploading…" for ever.
 * An ESP32-C6 answers within 2.5 s of the last piece over Bluetooth (580 + 580 LEDs in a mesh,
 * 41 uploads); a P4's front end gives its P4 10 s for a load, and passes on an answer up to
 * 20 s late. One that is later still replaces the message ({@link UploadUnansweredError.late}). */
export const UPLOAD_REPLY_TIMEOUT_MS = 20_000;
/** How often a waiting upload checks whether it still moves. */
export const UPLOAD_CHECK_MS = 1000;
/** How long a toast with {@link UploadUnansweredError}'s message stays: three sentences to read. */
export const UPLOAD_HELP_TOAST_MS = 12_000;

/** Default deadline (ms) for a short request/reply RPC that opts into a timeout
 * (get/set hardware config). A firmware too old to know a request type, or one
 * on a wedged link, otherwise never answers and leaves the promise — and the UI
 * waiting on it — pending forever. Long-running calls (map solve -> result_ready)
 * pass NO timeout and keep the wait-forever behavior. Sized to comfortably clear
 * a heap-tight C6's worst-case post-welcome round trip. */
const REQUEST_TIMEOUT_MS = 8000;

/** Messages that may start another effect (see net/uniformsGate.ts). */
const EFFECT_CHANGE_TYPES = new Set(["set_effect", "submit_effect", "load_stored_effect", "loop_control", "cue_scene"]);

/** Deadline for a sensor driver setup or removal (submit_driver / remove_driver ->
 * driver_state), after which the app says the lamp didn't answer and offers "Try again".
 * Measured on a C6 over wss (HITL lamp_power, 8 setups): 79-200 ms per submit_driver,
 * 13-24 ms per get_driver_state. Budget: 0.2 s measured worst + ~1 s through a P4's
 * front-end relay + 2 s for two 1 s TCP retransmits on a weak link + up to 3 s more if
 * the lamp starts checking the driver before it answers (a firmware change being
 * considered) = 6.2 s; 10 s leaves margin without leaving the user waiting long on a
 * lamp that is gone. */
export const DRIVER_SETUP_TIMEOUT_MS = 10_000;

/** After the gateway refused a whole-mesh change and the app sent it to the connected
 * fixture alone, live control stays local this long before trying the mesh again. */
export const MESH_DIRECT_BACKOFF_MS = 15_000;
/** Whole-mesh sends remembered for that fallback (they are answered in order, at once). */
const MESH_SENT_KEEP = 32;
/** After a storage reset was accepted, the lamp clears the storage and is down by then. */
export const STORAGE_RESET_RESTART_MS = 5000;
/** A P4 lamp's C6 front end answers `hello` with error{player_unavailable} while its P4 is
 * starting (a reboot, an update, reflashing the C6's image). The session is up and the front
 * end is answering, so ask again on it this often instead of dropping it at the connect
 * timeout and handshaking again. The same for a C6 lamp short of memory (error{busy}). */
export const HELLO_RETRY_MS = 1000;
/** ...for at most this long (a P4 that never comes up falls back to the normal timeout). */
export const HELLO_RETRY_MAX_MS = 180_000;
/** How long {@link LedMapperClient.checkAlive} waits for any answer from the lamp. Generous:
 * a P4 lamp's front end answers a ping only after its P4 (up to 1 s), and a lamp may be busy. */
export const ALIVE_CHECK_TIMEOUT_MS = 6000;
/** How long after a whole-mesh send an error{unsupported} is taken as that fixture saying it
 * can't be the gateway (and the other mesh_sends' identical answers are dropped). */
const MESH_NO_GATEWAY_WINDOW_MS = 3000;

/**
 * The in-use reply watchdog (soak finding F2). A lamp that reboots or loses Wi-Fi sends no
 * FIN or RST: the phone's socket stays "open", the pill stays "connected", and every slider
 * goes nowhere until TCP gives up, minutes later (the soak measured 115 s and 664 frames with
 * no reply). checkAlive only runs on foreground/online; this watches while the app is in use.
 *
 * Suspect the link when, while the app is sending frames that expect an answer:
 *  - A: nothing at all came in for REPLY_WATCHDOG_SILENCE_MS and the oldest such frame
 *    sent since the last inbound frame is at least that old; or
 *  - B: REPLY_WATCHDOG_FRAMES such frames in a row got nothing back, with at least
 *    REPLY_WATCHDOG_MIN_SILENCE_MS of silence.
 * A suspect link is not dropped yet: one ping (REPLY_WATCHDOG_PING_MS) confirms. Only
 * silence through the ping too recycles the socket, and the normal fast reconnect follows.
 * Worst case from the first unanswered frame to the recycle: 3 s + 1.5 s (+ timer slack).
 *
 * Why these bounds are tight but not flaky:
 *  - ANY inbound frame proves the link, not just the reply awaited. Firmware may drop a
 *    live-control control_ack when its send window is full (SetUniforms.seq in
 *    ledmapper.proto), so missing acks alone never count; a P4 front end whose P4 is down
 *    answers error{player_unavailable}, which is inbound traffic and so means alive.
 *  - A healthy C6 answers a ping within ~100 ms; a P4 lamp's front end within ~1 s (it
 *    waits on its P4, and says player_unavailable after 350 ms of not hearing it). 1.5 s
 *    clears both; 3 s of total silence while frames await answers never happens on a live
 *    lamp that is not doing long work (debounced controls that send >3 s apart are fine:
 *    the clock runs from the oldest UNANSWERED frame, and nothing is unanswered between them).
 *  - Long server-side work does not count until its own deadline passes (or
 *    LONG_WORK_GRACE_MS when it has none), and suspends the watchdog meanwhile: a P4 loads
 *    an effect for up to 10 s (submit_effect / result_ready), OTA steps erase and verify
 *    flash (ota_status, 30-60 s deadlines), a mesh forward takes ~1 s per hop, a rename
 *    regenerates the TLS certificate. See {@link longWorkAllowance}.
 *  - Not while the page is hidden: the phone suspends sockets and timers in the background;
 *    the foreground check (checkAlive) covers the resume.
 */
export const REPLY_WATCHDOG_SILENCE_MS = 3000;
/** Condition B: this many reply-expecting frames in a row with nothing back. A live-control
 * stream with no acks sends ~2.5 batches/s (400 ms ack timeout), so B only fires sooner than
 * A on a burst of requests. */
export const REPLY_WATCHDOG_FRAMES = 16;
/** Condition B also needs this much silence (a burst sent in one go is not "no reply"). */
export const REPLY_WATCHDOG_MIN_SILENCE_MS = 1000;
/** The confirming ping's deadline (see above). */
export const REPLY_WATCHDOG_PING_MS = 1500;
/**
 * The idle check. An open app that nobody touches sends nothing, so neither the reply watchdog
 * nor checkAlive runs, and a lamp that restarted or lost power stayed "connected" on screen for
 * minutes. While the page is visible and nothing has come in for IDLE_CHECK_SILENCE_MS, send one
 * ping and give it IDLE_CHECK_PING_MS: together the loss shows within 9 s. The lamp doesn't
 * count a ping as use (firmware session_takeover.h), so an idle app still makes room for others.
 * The deadline is longer than the reply watchdog's: nobody is waiting, and weak Wi-Fi may need
 * a few TCP retransmissions. Not on Bluetooth, which reports a lost link itself.
 */
export const IDLE_CHECK_SILENCE_MS = 4000;
export const IDLE_CHECK_PING_MS = 5000;
/** Long work with no deadline of its own suspends the watchdog at most this long (1.5x a
 * P4's slowest effect load). Not much longer: a dead socket under a pending long request
 * (an effect switch, say) stays unnoticed this long. */
export const LONG_WORK_GRACE_MS = 15_000;
/** ...except an on-device map solve (stop_mapping -> result_ready), which can run longer. */
const SOLVE_GRACE_MS = 120_000;
/** Replies whose request may keep the lamp busy (and possibly silent) for seconds. */
const LONG_WORK_REPLIES = new Set([
  "result_ready", // submit/store/load effect or module, map, topology, groups; on-device solve
  "chunk_ack", // sharded upload windows streamed to flash
  "ota_status", // OTA begin/finish/abort/reboot (otaChunk is tracked through otaFifo)
  "mapping_stopped", // stop_mapping (its own 3 s deadline recycles a stalled socket)
  "playback_state", // set_effect: a P4 loads the effect before it answers
  "stored_effect_list", // delete_stored_effect: a flash erase
  "keypoint_list", // save/delete keypoint: a flash write
  "driver_state", // submit/remove driver: compile + flash
  "hardware_config_state",
  "ethernet_state",
  "wifi_policy_state",
  "color_correction_state",
  "sensor_state", // calibration runs for seconds
  "mesh", // mesh admin / topology: forwarded over the mesh
  "fx_debug",
]);
/** Sent frames that expect no answer (or that the watchdog tracks another way). */
const NO_REPLY_TYPES = new Set([
  "hello", // the handshake has its own connect/hello timeouts
  "time_sync_ping", // pings have their own deadlines (and confirm the watchdog)
  "detections",
  "exposure_report",
  "imu_batch",
  "set_texture", // video frames: fire-and-forget
  "ota_chunk", // tracked through otaFifo (30 s deadline each)
]);

/** Deadline for an OTA begin/chunk reply (see otaChunk). */
export const OTA_TRANSFER_TIMEOUT_MS = 30_000;

/** A {@link LedMapperClient} request that opted into a deadline got no reply in
 * time. Distinct from a generic failure so callers (e.g. Hardware Setup) can
 * tell "the firmware never answered this request" (likely too old to implement
 * it) apart from "the firmware answered, with nothing to report". */
/** Most blocks one set_counting_pattern may carry (proto SetCountingPattern):
 * players refuse more with error bad_message; firmware before that silently
 * drew only the first 32. A pattern REPLACES the previous one, so a bigger set
 * can't be split across calls — callers send several frames instead. */
export const MAX_COUNTING_BLOCKS = 32;

/** The connection ended while a request was waiting for its answer. */
export class SocketClosedError extends Error {
  constructor() {
    super("socket closed");
    this.name = "SocketClosedError";
  }
}

/** set_counting_pattern was handed more than MAX_COUNTING_BLOCKS blocks. Thrown
 * before anything is sent, so older firmware can't truncate it silently. */
export class TooManyCountingBlocksError extends Error {
  constructor(readonly count: number) {
    super(`set_counting_pattern takes at most ${MAX_COUNTING_BLOCKS} blocks (got ${count})`);
    this.name = "TooManyCountingBlocksError";
  }
}

export class RequestTimeoutError extends Error {
  constructor(
    readonly replyType: string,
    readonly timeoutMs: number,
  ) {
    super(`timed out after ${timeoutMs} ms waiting for ${replyType}`);
    this.name = "RequestTimeoutError";
  }
}

/** The lamp never answered an effect upload (see {@link UPLOAD_REPLY_TIMEOUT_MS}). Its
 * message is for the user: what happened and what to do. Whether the lamp got the effect
 * isn't known, so it doesn't claim either. `mesh`: the effect was for the whole mesh. */
export class UploadUnansweredError extends RequestTimeoutError {
  constructor(
    replyType: string,
    readonly mesh: boolean,
    /** Resolves if the lamp confirms the upload after all (never rejects; may stay pending):
     * the message is then wrong and must go. */
    readonly late: Promise<ResultReadyMessage> = new Promise(() => undefined),
  ) {
    super(replyType, UPLOAD_REPLY_TIMEOUT_MS);
    this.name = "UploadUnansweredError";
    this.message = mesh
      ? "The lamp didn't answer, so the effect may not have reached your fixtures. Try again. " +
        "If that doesn't help, restart the lamp this app is connected to (switch it off and on), or pick a simpler effect."
      : "The lamp didn't answer, so the effect may not have arrived. Try again. " +
        "If that doesn't help, restart the lamp (switch it off and on), or pick a simpler effect.";
  }
}

/** How long {@link LedMapperClient.stopMappingNoSolve} waits for the device's
 * mapping_stopped. A player answers it straight away (no solve runs); a reply
 * this late means the link has stalled (e.g. the player's receive path wedged
 * with the socket still open), and nobody should wait on it. */
export const STOP_ACK_TIMEOUT_MS = 3000;

export interface ClientOptions {
  socketFactory?: SocketFactory;
  /** Local monotonic clock, ms (performance.now in the browser). */
  now?: () => number;
  /** setTimeout-compatible scheduler (fakeable in tests). */
  schedule?: (fn: () => void, ms: number) => void;
  /** Reconnect backoff steps, ms. */
  backoffMs?: number[];
  /** Give up on a socket that hasn't reached `welcome` this long and retry.
   * The browser's own WS/TCP connect timeout is tens of seconds on mobile, so
   * without this a not-yet-reachable player (e.g. just after it joins WiFi)
   * hangs the UI at "connecting…". This is the REAL per-attempt ceiling (it
   * fires before any outer race, e.g. the prober's), so it must EXCEED the
   * device's real worst-case time-to-welcome — otherwise it aborts a legitimate
   * (just slow) handshake mid-flight, which emits the -0x7780 fatal alert and is
   * itself the storm. HITL measurement (//pi/hitl/harness:slot_guard): a served
   * welcome is ~2.5–4s normally but stretches to ~8.3s when both TLS slots are
   * contended (a reconnect racing a held session). 10000 covers that with margin;
   * 7000/5000 do NOT (a slot-contended welcome misses them) — the reason not to
   * shrink this. The real fix for the storm is keeping the app <=2 concurrent
   * (net/connectionRegistry single-flight), not a shorter timeout. Default 10000. */
  connectTimeoutMs?: number;
  appVersion?: string;
  /** Ask the lamp for its address in the greeting (Welcome.address, #2168). Only for a direct
   * Wi-Fi connection: through a bridge it must not leave the network. Default false. */
  askAddress?: boolean;
  clientName?: string;
  /** How many times to attempt a socket that has NEVER reached `welcome` before
   * giving up, when the target needs a self-signed-cert trust (cross-origin
   * wss). Past this, stop auto-retrying and wait for an explicit reconnect — the
   * cert won't get trusted without the user, and each doomed handshake burns a
   * heap-tight TLS slot the cert-approval page needs. Default 1. */
  coldRetryLimit?: number;
  /** Like coldRetryLimit but for a target we HAD welcomed on, whose reconnects
   * then keep failing without re-welcoming — the tell-tale of a rotated cert (a
   * rename regenerates the device's self-signed cert; FUG-83). Higher than the
   * cold limit so an ordinary reboot (same cert) reconnects within the backoff
   * instead of prematurely dropping the user to "trust needed". Default 4. */
  warmRetryLimit?: number;
  /** Whether a manual self-signed-cert approval is even POSSIBLE on this
   * transport. True for a browser WebSocket. False when the socket is opened by
   * the native bridge (net/nativeSocket.ts), whose URLSession delegate already
   * trusts the device cert and shares nothing with WebKit's cert store — there,
   * a failure is never "the user hasn't trusted the cert", so retry with backoff
   * instead of dead-ending on an affordance that cannot fix anything. Default
   * true. (Independent of certApprovalUrl(), which only compares origins and is
   * ALWAYS non-null in the wrapper, whose page origin is capacitor://localhost.) */
  certTrustPossible?: boolean;
  /** This browser has completed a wss welcome with this exact host before, so its
   * certificate was trusted here (KnownDevice.wssOkAt). A fresh client then treats
   * its failures like a warm reconnect's: a device that is busy (the netstack player
   * serves ONE wss session and RST-refuses a second client while it is live) or
   * briefly unreachable fails exactly like an untrusted cert to a browser
   * WebSocket, and a once-trusted device's cert almost never changes (it is derived
   * from the MAC; only a factory reset replaces it). Default false. */
  trustedBefore?: boolean;
  /** Byte-window size for sharded uploads (submit_map / submit_topology /
   * submit_effect). Defaults to {@link CHUNK_BYTES} (4096), sized for the wss
   * heap. The BLE transport passes a smaller value so each upload window — and
   * so each length-prefixed GATT frame — fits the device's small BLE reassembly
   * cap (esp. the heapless netstack build). Only affects windowing, not
   * correctness: the device reassembles any window size. */
  uploadChunkBytes?: number;
  /** Deadline (ms) for short RPCs that opt into a timeout (get/set hardware
   * config). Callers that may legitimately run long (map solve) never pass it.
   * Default {@link REQUEST_TIMEOUT_MS}. */
  requestTimeoutMs?: number;
  /** Is the page hidden (backgrounded)? The reply watchdog does not run then. Default:
   * document.visibilityState === "hidden" (never hidden outside a browser). */
  pageHidden?: () => boolean;
  /** The in-use reply watchdog (see {@link REPLY_WATCHDOG_SILENCE_MS}). Default true. */
  replyWatchdog?: boolean;
  /** The idle check (see {@link IDLE_CHECK_SILENCE_MS}); a function is asked once per session.
   * Default: on, except over ble://. */
  idleCheck?: boolean | (() => boolean);
}

/** A pattern a client leaves lit on the lamp: a capture's code, or the LED test. */
export type LitPattern = "mapping" | "test";
/** While one is lit, a small request this often (see armLitKeepalive). */
export const LIT_KEEPALIVE_MS = 60_000;
/** An LED test nobody has touched for this long no longer counts as in use. */
export const LED_TEST_IN_USE_MS = 5 * 60_000;

export interface ClientEvents {
  /** Connection state changes (true right after welcome). */
  onConnected?: (welcome: WelcomeMessage) => void;
  onDisconnected?: () => void;
  /** Fired at the start of each connect attempt (attempt is 1-based within a
   * run; resets after a successful welcome), for progress UI. */
  onConnecting?: (attempt: number, url: string) => void;
  /** Any server error message not consumed by a pending request. */
  onServerError?: (code: string, message: string) => void;
  /** A fire-and-forget whole-mesh change the gateway kept refusing as busy, after the
   * app's own re-sends (net/meshResend.ts BUSY_GIVE_UP_MS): for the lamp's Events, not a toast. */
  onMeshChangeLost?: (message: string) => void;
  /** Fired when we stop auto-retrying a never-connected cert-trust target (see
   * coldRetryLimit): the UI should show the "trust the cert" affordance and wait
   * for the user rather than expect a background reconnect. */
  onCertTrustNeeded?: (url: string) => void;
  /** The lamp answered with another certificate than the one remembered (lampCert.ts) and
   * was not used. The client tries again slowly. */
  onCertRefused?: (r: CertRefusal) => void;
  /** Fired when an attempt fails before `welcome`, with why: "timeout" = nothing
   * answered within connectTimeoutMs (device off this network, rebooting, a new IP,
   * or its single slot silently held) — never a certificate problem, a browser
   * rejects an untrusted cert quickly; "failed" = the socket was closed or refused
   * (an untrusted/changed cert, or the device refusing a second client). */
  onAttemptFailed?: (kind: ConnectFailureKind, attempt: number) => void;
  /** The device closed this session because another client took it over (WS close
   * {@link WS_CLOSE_TAKEN_OVER}; the player hands an IDLE session to a newcomer, #444).
   * The client does NOT reconnect by itself — that would take the session straight back
   * and the two would fight. A fresh {@link LedMapperClient.connect} resumes. */
  onTakenOver?: (reason: string) => void;
  /** A P4 lamp's front end answered that its player did not start (error player_failed). The
   * client keeps asking; `message` says what the user can do. At most once per socket. */
  onPlayerFailed?: (message: string) => void;
  /** Every socket this client loses, with why (net/closeReason.ts): the close code,
   * reason and wasClean, who closed it and on which path, the timeout that fired, how
   * long the session was up, what was sent last and still awaited, and what the client
   * does next. Exactly once per socket. */
  onSocketClosed?: (info: SocketCloseInfo) => void;
  /** Every message as it arrived, before the client handles it (the bridge passes them on). */
  onFrame?: (data: unknown) => void;
}

/** WS close code a player sends when a new client took over its idle session (#444;
 * netstack_transport.cpp kWsCloseTakenOver). */
export const WS_CLOSE_TAKEN_OVER = 4001;

/** Why a connect attempt failed before `welcome` (see ClientEvents.onAttemptFailed). */
export type ConnectFailureKind = "timeout" | "failed";

/** The rejection of {@link LedMapperClient.connect}: carries the failure kind. */
export class ConnectFailedError extends Error {
  constructor(
    readonly kind: ConnectFailureKind,
    /** The lamp answered, with another certificate than the remembered one. */
    readonly refusal: CertRefusal | null = null,
  ) {
    super(refusal ? "its security certificate is not the one remembered for it" : kind === "timeout" ? "connection timed out" : "connection failed");
    this.name = "ConnectFailedError";
  }
}

/** Backoff between the slow retries a once-trusted client keeps making after it has
 * surfaced the trust affordance (ms). One attempt per this period costs the device's
 * TLS slot about a second at most, and lets a busy or rejoining device reconnect on
 * its own once it frees up, instead of dead-ending at "trust needed". */
export const GAVE_UP_RETRY_MS = 15_000;

/** Default WebSocket URL for the page's own origin (wss on https pages). */
export function defaultWsUrl(loc: { protocol: string; host: string } = location): string {
  const scheme = loc.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${loc.host}/ws`;
}

/**
 * The player origin to visit for a one-tap self-signed-certificate approval
 * (R2 trust flow — firmware/landing/README.md). Browsers never show a cert
 * interstitial for a WebSocket, so a hosted app targeting a cross-origin
 * `wss:` player with an untrusted cert fails with no user-visible fix; the
 * fix is a TOP-LEVEL visit to the player's own origin. Null when the socket
 * targets the serving origin (loading the page already took the approval)
 * or the target is not `wss:`.
 */
export function certApprovalUrl(
  wsUrl: string,
  loc: { host: string } | undefined = typeof location !== "undefined" ? location : undefined,
): string | null {
  try {
    if (!loc) return null; // no page origin (e.g. a unit-test/node context)
    const u = new URL(wsUrl);
    if (u.protocol !== "wss:" || u.host === loc.host) return null;
    return `https://${u.host}/`;
  } catch {
    return null;
  }
}

/** Messages that count as visitor activity in kiosk mode (each restarts the
 * device's idle timer; firmware kiosk.md): effect deploys/switches, uniforms
 * (live included), brightness, crossfade, keypoint blends, textures, playback. */
const KIOSK_ACTIVITY_TYPES = new Set([
  "submit_effect",
  "set_effect",
  "set_uniforms",
  "set_brightness",
  "blend_keypoints",
  "set_crossfade",
  "set_texture",
  "set_playback",
]);

/** Does a request keep the lamp busy long enough that the reply watchdog must wait? Returns
 * how long it suspends the watchdog (its own deadline, else a grace), or 0 for an ordinary
 * request. Long: the replies in LONG_WORK_REPLIES, and a rename (set_device_name: the lamp
 * regenerates its TLS certificate before it answers with a welcome). Not every welcome reply
 * is long: a brightness change answers at once. */
export function longWorkAllowance(msgType: string, replyType: string, timeoutMs = 0): number {
  const long = LONG_WORK_REPLIES.has(replyType) || msgType === "set_device_name";
  if (!long) return 0;
  // An upload's deadline is longer than the grace: a dead link is still noticed as early.
  if (replyType === "result_ready" || replyType === "chunk_ack") timeoutMs = Math.min(timeoutMs, LONG_WORK_GRACE_MS);
  if (timeoutMs > 0 && Number.isFinite(timeoutMs)) return timeoutMs;
  return msgType === "stop_mapping" && replyType === "result_ready" ? SOLVE_GRACE_MS : LONG_WORK_GRACE_MS;
}

interface UnansweredUpload {
  /** What was sent: a second try of the same upload takes the first one's late answer. */
  frame: Uint8Array;
  /** The id its result_ready carries (null: unknown, a mesh share). */
  id: string | null;
  sock: SocketLike | null;
  late: Promise<ResultReadyMessage>;
  answered: (r: ResultReadyMessage) => void;
}

export class LedMapperClient {
  private sock: SocketLike | null = null;
  private readonly factory: SocketFactory;
  private readonly customFactory: boolean;
  private readonly now: () => number;
  private readonly schedule: (fn: () => void, ms: number) => void;
  private readonly backoffMs: number[];
  private readonly connectTimeoutMs: number;
  private readonly appVersion: string;
  private readonly askAddress: boolean;
  private readonly clientName: string;

  private welcome_: WelcomeMessage | null = null;
  private closed = false;
  private backoffIdx = 0;
  private attempt = 0;
  // Whether this client has EVER completed a welcome. Distinguishes a cold
  // never-connected socket (likely an untrusted cert) from a warm drop (a
  // genuine disconnect that should reconnect with backoff).
  private everWelcomed = false;
  // Consecutive reconnects that closed without reaching welcome (reset on every
  // welcome). On a cert-trust target a run of these means the TLS handshake can't
  // complete without the user — the cert was never trusted (cold) OR it rotated
  // under us (warm; e.g. a rename regenerates the device's self-signed cert).
  private failsSinceWelcome = 0;
  // Set when onclose stopped auto-retrying (cert-trust give-up); cleared by connect().
  private gaveUp = false;
  // The device handed this session to another client (WS close 4001); cleared by connect().
  private takenOver_ = false;
  // Once-trusted (warm, or trustedBefore): after a give-up, keep retrying slowly.
  private readonly trustedBefore: boolean;
  // onCertTrustNeeded already fired for this run of failures (reset on welcome), so
  // the slow retries after a give-up don't re-announce it every round.
  private trustSurfaced = false;
  // A backoff reconnect is already scheduled (never stack two).
  private reconnectScheduled = false;
  private reconnectGen = 0;
  private readonly needsTrust: boolean;
  private readonly coldRetryLimit: number;
  private readonly warmRetryLimit: number;

  /** Outbound detection batches not yet written to an open socket. */
  private pendingBatches: DetectionRecord[][] = [];

  // Monotonic id grouping the frames of one sharded upload (see sendChunked).
  /** Bytes handed to the socket (with its unsent count: how much has left the phone). */
  private bytesQueued = 0;
  /** The last effect upload the lamp didn't answer in time: its answer may still come. */
  private unanswered: UnansweredUpload | null = null;
  private uploadSeq = 0;
  // Upload window size (see ClientOptions.uploadChunkBytes).
  private readonly chunkBytes: number;
  // Deadline for short RPCs that opt into a timeout (see requestTimeoutMs).
  private readonly requestTimeoutMs: number;

  // Single-flight response waiters, keyed by the reply's message type.
  private waiters = new Map<string, { resolve: (m: ServerMessage) => void; reject: (e: Error) => void }>();
  /** OTA chunks in flight, oldest first: the device answers each with an ota_status, in
   * order, so pipelined chunks (otaUpdate.ts `window`) are matched first-in first-out. */
  private otaFifo: { resolve: (m: ServerMessage) => void; reject: (e: Error) => void }[] = [];
  /** otaChunk may be called again before the last one is answered (see otaFifo). */
  readonly otaPipelined = true;
  /** Upload windows in flight (SocketLike.uploadWindow depth > 1), oldest first: the device
   * handles windows in order and acks each, so chunk_acks match first-in first-out. */
  private ackFifo: { uploadId: number; seq: number; resolve: () => void; reject: (e: Error) => void }[] = [];
  /** The lamp said that it only waits for an update (net/safeStart.ts). */
  private saidWaiting = false;
  // One-shot listeners for the next handshake's welcome (waitForWelcome).
  private welcomeListeners = new Set<(w: WelcomeMessage) => void>();
  /** Messages received on the current socket (checkAlive: any answer proves the link). */
  private rxCount = 0;
  private readonly idleCheckOn: () => boolean;
  /** Why the app is closing a socket (set just before it closes it; absent: the peer did). */
  private closeIntent = new WeakMap<SocketLike, { cause: CloseCause; detail?: string }>();
  /** Per socket: report its close now (close() reports at once; the browser's onclose
   * may come much later, or never, from a peer that stopped answering). */
  private closeReporters = new WeakMap<SocketLike, () => void>();
  /** The messages sent last (type, this.now()), for the close record. */
  private sentLog: { type: string; at: number }[] = [];
  private pingWaiters = new Map<number, { resolve: (m: ServerMessage) => void; reject: (e: Error) => void }>();

  // -- In-use reply watchdog (REPLY_WATCHDOG_SILENCE_MS) --
  private readonly pageHidden: () => boolean;
  private readonly watchdogOn: boolean;
  /** When the current socket last received anything (this.now()). */
  private lastRxAt = 0;
  /** Reply-expecting frames sent since the last inbound frame: when the oldest went, how many. */
  private unansweredSince: number | null = null;
  private unansweredCount = 0;
  /** Long work in flight (longWorkAllowance): the time until which each suspends the watchdog and
   * when it was sent. Removed when the request settles. */
  private longWork = new Set<{ sentAt: number; until: number }>();
  /** send() is writing a long-work frame (set by request() / meshSend around it). */
  private sendingLong = false;
  /** The armed watchdog check (a token: a stale timer finds another one here and stops). */
  private watchdogTimer: { at: number } | null = null;
  /** A confirming ping is out. */
  private watchdogPinging = false;

  // Perf-report subscribers: perf_report arrives both as a reply to
  // set_perf/get_perf_report AND unsolicited while a stream is active, so it
  // can't be a single-flight waiter. The panel subscribes here for live frames.
  private perfSubs = new Set<(r: PerfReportMessage) => void>();

  // fps_state subscribers (FUG-82): fps_state is both the set_fps reply AND an
  // unsolicited push when the effect starts or stops lagging (below its target),
  // so — like perf_report — it fans out rather than going to a single waiter.
  private fpsSubs = new Set<(s: FpsStateMessage) => void>();
  // Kiosk mode: visitor activity this client sends (the countdown restarts on it).
  private activitySubs = new Set<() => void>();
  private kioskSubs = new Set<(s: KioskStatusMessage) => void>();
  private meshSubs = new Set<(r: MeshResultInfo) => void>();
  /** Live control drives every fixture meshed with this one (mesh M5; net/mesh.ts). */
  private meshAll_ = false;
  /** A screen's own choice of members, over {@link meshAll} (see {@link setMeshTargets}). */
  private meshTargets_: "all" | readonly number[] | null = null;
  private meshVisitor_ = false;
  /** Whole-mesh sends by the op id this client gave them: what to send the connected
   * fixture alone if the gateway refuses one (MESH_DIRECT_FALLBACK), and the reply type a
   * request() awaits for it (null: fire-and-forget, e.g. a slider batch). The newest few. */
  private meshSent = new Map<number, { msg: ClientMessage; awaits: string | null }>();
  /** The reply type request() is sending for right now (see meshSent). */
  private sendingFor: string | null = null;
  /** The reply type awaited for the last mesh_send this client built itself (an effect or
   * module share): the gateway numbers those ops, so a refusal of an op not in meshSent
   * answers that one. */
  private directMeshAwaits: string | null = null;
  /** Ops a meshSend() caller is waiting on: it gets the refusal itself, so it isn't also
   * reported as an error nobody asked for. */
  private meshAwaitedOps = new Set<number>();
  private meshOp = 0;
  /** Sends a change again to the lamps that missed it. */
  private readonly resend: MeshResend;
  /** Effects, and what would cut across one: one at a time, the newest choice first. */
  private readonly lane: EffectLane;
  /** After such a refusal, live control goes to this fixture alone until then (this.now()),
   * then tries the mesh again (a member may be back). */
  private meshDirectUntil = 0;
  private meshFallbackSubs = new Set<(code: string) => void>();
  /** This connection's fixture answered a mesh_send with error{unsupported}: it can't be the
   * gateway (an ESP32-P4 lamp whose firmware predates "mesh_gw"), so whole-mesh changes go
   * to it alone until the next welcome. */
  private meshNoGateway_ = false;
  /** When that was found (this.now()): the other mesh_sends in flight answer the same, and
   * those answers are dropped for a moment. */
  private meshNoGatewayAt = -Infinity;
  private meshNoGatewayToldAt = -Infinity;
  /** The whole-mesh sends of the last moments, with when they went: re-sent to the fixture
   * alone when it turns out it can't be the gateway. */
  private meshRecent: { msg: ClientMessage; at: number }[] = [];
  /** Effect shares (meshShareEffect) waiting on their reply. */
  private meshSharing_ = 0;
  private meshOps_ = 0;
  private meshState_: MeshStateInfo | null = null;
  /** The mesh requests' turn (meshRequest): settles when the last one queued does. */
  private meshLane: Promise<unknown> = Promise.resolve();
  private meshQueued = 0;
  /** The driver_state requests' turn (driverRequest), like meshLane. */
  private driverLane: Promise<unknown> = Promise.resolve();
  private driverQueued = 0;
  // Lamp power: power_state replies AND the device's unsolicited pushes.
  private powerSubs = new Set<(s: PowerState) => void>();

  /**
   * A stop_mapping(solveOnHost=false) the device has not acknowledged (it timed
   * out on a stalled link, or the socket was down). Re-sent after the next
   * welcome so the player's mapping pattern really stops; cleared by an ack, a
   * `no_session` error (nothing left to stop), or a new {@link startMapping}.
   */
  stopPending = false;
  /** The pattern this client left lit on the lamp ({@link litPattern}), and when it was
   * last asked for. */
  private lit: { kind: LitPattern; at: number } | null = null;
  /** The armed pattern keepalive (a token: a stale timer finds another one and stops). */
  private litTimer: object | null = null;
  readonly clock: ServerClock;
  events: ClientEvents = {};

  /** The device's render rate as last reported (fps_state / perf_report; 0 = unknown). */
  private renderFps_ = 0;

  /**
   * The real-time control channel (docs/design/live-control.md). EVERY live
   * control — sliders, MIDI, faders, the agent's live mux — goes through it:
   * latest value wins per uniform, at most one update in flight (paced on the
   * device's ack) and never faster than the device renders, so a knob stream of
   * any length never builds a backlog on the device.
   */
  readonly live: LiveControl;

  constructor(readonly url: string, opts: ClientOptions = {}) {
    this.factory = opts.socketFactory ?? ((u) => new WebSocket(u) as unknown as SocketLike);
    this.customFactory = opts.socketFactory !== undefined;
    this.now = opts.now ?? (() => performance.now());
    this.schedule = opts.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    // Gentle by default: a wss player (self-signed cert) rejects the socket
    // fast until the user accepts the cert, and a heap-tight ESP can only hold
    // ~2 TLS sessions — hammering every 250 ms fills both slots and starves the
    // cert-approval page load. Spacing retries out (1–8 s) keeps a slot free for
    // it and still reconnects within ~8 s once the cert is trusted.
    this.chunkBytes = opts.uploadChunkBytes && opts.uploadChunkBytes > 0 ? opts.uploadChunkBytes : CHUNK_BYTES;
    this.requestTimeoutMs = opts.requestTimeoutMs && opts.requestTimeoutMs > 0 ? opts.requestTimeoutMs : REQUEST_TIMEOUT_MS;
    this.backoffMs = opts.backoffMs ?? [1000, 2000, 4000, 8000];
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 10_000;
    this.coldRetryLimit = opts.coldRetryLimit ?? 1;
    this.warmRetryLimit = opts.warmRetryLimit ?? 4;
    this.needsTrust = (opts.certTrustPossible ?? true) && certApprovalUrl(url) !== null;
    this.trustedBefore = opts.trustedBefore ?? false;
    this.appVersion = opts.appVersion ?? "0.1.0";
    this.askAddress = opts.askAddress ?? false;
    this.clientName = opts.clientName ?? "android-web";
    this.pageHidden = opts.pageHidden ?? (() => typeof document !== "undefined" && document.visibilityState === "hidden");
    this.watchdogOn = opts.replyWatchdog ?? true;
    const idleCheck = opts.idleCheck ?? !url.startsWith("ble:");
    this.idleCheckOn = typeof idleCheck === "function" ? idleCheck : () => idleCheck;
    this.clock = new ServerClock({ offsetMs: 0, rttMs: Infinity }, this.now);
    this.live = new LiveControl(
      {
        sendFlat: (m) => this.send(m as unknown as ClientMessage),
        features: () => this.welcome_?.features ?? [],
        renderFps: () => this.renderFps_,
        bufferedAmount: () => this.bufferedAmount,
      },
      { now: this.now, schedule: this.schedule, maxInFlight: () => this.sock?.controlDepth ?? 1 },
    );
    this.resend = new MeshResend({
      now: this.now,
      schedule: this.schedule,
      ask: (m) => this.askWhatItHas(m),
      repeat: (m, nodes) => this.repeatOnMesh(m, nodes),
      again: (m, to) => this.sendAgain(m, to),
      lost: (why) => this.events.onMeshChangeLost?.(why),
      report: (r) => {
        this.lane.onResult(r);
        for (const fn of this.meshSubs) fn(r);
      },
    });
    this.lane = new EffectLane({
      // (Not performance.now(): it may stand still while a phone sleeps.)
      now: opts.now ?? Date.now,
      schedule: this.schedule,
      isBusy: (e) => e instanceof MeshSendRefused && e.reason === "MESH_SEND_BUSY",
      alone: async () => this.meshNodes(await this.getMesh()).length === 0,
    });
  }

  get welcome(): WelcomeMessage | null {
    return this.welcome_;
  }

  /** Refuse, before sending, an effect stamped with a newer `.fxb` format than
   * the device reports (net/fxbFormat.ts, D-557): a `fxb_too_new` error naming
   * the firmware update instead of the device's bare `bad_fxb`. */
  private checkFxbFormat(fxb: Uint8Array): void {
    const why = fxbFormatProblem(fxb, this.welcome_?.fxbFormat);
    if (why !== null) throw new ServerErrorReply("fxb_too_new", why);
  }

  /** An effect bigger than this device holds is refused here, as the device would
   * (effect_too_large), before any of it is sent. Through a gateway it is the gateway
   * that must hold the whole effect to share it; a member that holds less answers
   * its own refusal in the mesh result. */
  private checkFxbSize(fxb: Uint8Array): void {
    const why = fxbSizeProblem(fxb, this.welcome_?.features ?? []);
    if (why !== null) throw new ServerErrorReply("effect_too_large", why);
  }

  /** Bytes the socket hasn't put on the wire yet (0 when closed or unknown): the
   * per-connection backpressure signal the live-control channel gates on — reuse
   * it (with LatestWinsSender) for other paced streams. */
  get bufferedAmount(): number {
    return this.sock?.bufferedAmount ?? 0;
  }

  /** Whether this client has ever reached `welcome`. */
  get everConnected(): boolean {
    return this.everWelcomed;
  }

  /** Whether the device handed this session to another client (and it isn't retrying). */
  get takenOver(): boolean {
    return this.takenOver_;
  }

  /** Whether it stopped (or slowed) auto-retrying at the cert-trust limit. */
  get hasGivenUp(): boolean {
    return this.gaveUp;
  }

  /** Whether a failed connect left a backoff retry pending (not closed, not given up):
   * the client will try again by itself and may still reach `welcome`. */
  get retrying(): boolean {
    return !this.closed && !this.gaveUp && !this.takenOver_ && this.reconnectScheduled;
  }

  /** The certificate this connection's handshake proved, if the transport knows it. */
  get certSha256(): string | undefined {
    return this.sock?.certSha256;
  }

  /** The latest attempt failed on the server's certificate ({@link SocketLike.certRejected}). */
  get certRejected(): boolean {
    return this.sock?.certRejected === true;
  }

  /** Whether the socket comes from an explicit factory (BLE, the native bridge). */
  get viaFactory(): boolean {
    return this.customFactory;
  }

  get isConnected(): boolean {
    return this.sock !== null && this.sock.readyState === SOCKET_OPEN && this.welcome_ !== null;
  }

  /** Open the socket and complete the hello/welcome handshake. */
  connect(): Promise<WelcomeMessage> {
    this.closed = false;
    this.gaveUp = false;
    this.takenOver_ = false;
    this.reconnectScheduled = false;
    this.reconnectGen++; // cancels a backoff reconnect still pending
    // Counted outside the optional call: `?.(++x)` skips the increment with no listener.
    const myAttempt = ++this.attempt;
    this.events.onConnecting?.(myAttempt, this.url);
    return new Promise((resolve, reject) => {
      let settled = false;
      let welcomed = false;
      let timedOut = false;
      let refusal: CertRefusal | null = null;
      const sock = this.factory(this.url);
      sock.binaryType = "arraybuffer"; // binary protobuf frames (proto-comms)
      this.sock = sock;
      // The close record (net/closeReason.ts): when this socket was made, opened, welcomed.
      const createdAt = this.now();
      let openedAt = -1;
      let welcomedAt = -1;
      let reported = false;
      const closeInfo = (
        ev: unknown,
        retryInMs: number | null,
        stopped: SocketCloseInfo["stopped"],
      ): SocketCloseInfo => {
        const now = this.now();
        const e = (ev ?? {}) as { code?: unknown; reason?: unknown; wasClean?: unknown };
        const code = typeof e.code === "number" ? e.code : null;
        const intent = this.closeIntent.get(sock);
        const opened = openedAt >= 0;
        const cause: CloseCause = intent?.cause ?? peerCause(code, opened, WS_CLOSE_TAKEN_OVER);
        const inFlight = [...this.waiters.keys()];
        if (this.otaFifo.length > 0) inFlight.push(`ota_status x${this.otaFifo.length}`);
        if (this.pingWaiters.size > 0) inFlight.push("time_sync_pong");
        const info: SocketCloseInfo = {
          code,
          reason: typeof e.reason === "string" ? e.reason : "",
          wasClean: typeof e.wasClean === "boolean" ? e.wasClean : null,
          closedBy: intent ? "app" : "peer",
          cause,
          timeout: timeoutOf(cause),
          phase: welcomedAt >= 0 ? "session" : opened ? "handshake" : "connecting",
          sessionMs: welcomedAt >= 0 ? now - welcomedAt : null,
          socketMs: now - createdAt,
          recent: this.sentLog
            .filter((r) => r.at >= createdAt)
            .slice(-RECENT_SENDS)
            .map((r) => ({ type: r.type, agoMs: now - r.at })),
          inFlight,
          bufferedAmount: typeof sock.bufferedAmount === "number" ? sock.bufferedAmount : null,
          attempt: myAttempt,
          retryInMs,
          stopped,
        };
        if (intent?.detail) info.timeoutDetail = intent.detail;
        return info;
      };
      const reportClose = (info: SocketCloseInfo): void => {
        if (reported) return;
        reported = true;
        this.closeReporters.delete(sock);
        try {
          this.events.onSocketClosed?.(info);
        } catch {
          /* a listener never breaks the close path */
        }
      };
      this.closeReporters.set(sock, () => reportClose(closeInfo(undefined, null, "closed")));
      // Bounded open timeout: if this socket hasn't reached `welcome` in time,
      // force it closed so onclose runs the (short) backoff retry instead of
      // waiting out the browser's tens-of-seconds TCP timeout. Guarded by
      // `welcomed` and scoped to this captured `sock`, so it's a no-op once
      // connected or once a newer socket has replaced this one.
      // The front end's last "player_unavailable" answer before the welcome (this.now()), and
      // the first: while it keeps answering, the session is alive (HELLO_RETRY_MS).
      let answeredAt = -1;
      let firstAnsweredAt = -1;
      let failedSeen = false; // onPlayerFailed fired for this socket
      const onConnectTimeout = (): void => {
        if (
          !welcomed &&
          this.sock === sock &&
          sock.readyState === SOCKET_OPEN &&
          answeredAt >= 0 &&
          this.now() - answeredAt < this.connectTimeoutMs &&
          this.now() - firstAnsweredAt < HELLO_RETRY_MAX_MS
        ) {
          this.schedule(onConnectTimeout, this.connectTimeoutMs);
          return;
        }
        if (!welcomed) {
          if (sock.readyState !== SOCKET_CLOSED) {
            timedOut = true;
            // Opened but no welcome: the lamp never finished the hello handshake.
            const cause = sock.readyState === SOCKET_OPEN ? "hello_timeout" : "connect_timeout";
            if (!this.closeIntent.has(sock)) this.closeIntent.set(sock, { cause });
          }
          try {
            sock.close();
          } catch {
            // already closing — fine
          }
        }
      };
      this.schedule(onConnectTimeout, this.connectTimeoutMs);
      sock.onopen = () => {
        openedAt = this.now();
        this.sendHello();
      };
      sock.onmessage = (ev) => {
        if (this.sock === sock) {
          this.rxCount++;
          this.noteRx();
          this.events.onFrame?.(ev.data);
        }
        if (refusal) return;
        let msg = this.parse(ev.data);
        if (msg === null) return;
        if (msg.type === "welcome" && !welcomed) {
          refusal = sock.refuses?.(msg) ?? null;
          if (refusal) {
            this.closeIntent.set(sock, { cause: "closed" });
            this.abandonSocket(sock);
            return;
          }
        }
        if (msg.type === "welcome") {
          msg = usableWelcome(msg);
          if (waitsForUpdate(msg)) this.saidWaiting = true;
          // A new welcome (a reconnect, or an update since) says afresh what it can relay.
          if (!welcomed) this.meshNoGateway_ = false;
          this.welcome_ = msg;
          if (welcomed) {
            // A re-welcome on an already-connected socket: the device echoes a
            // fresh welcome (updated identity) as the REPLY to set_device_name /
            // set_color_correction. Resolve that pending request, but do NOT
            // re-run the connect handshake — onConnected drives the UI to
            // "syncing clock…", and nothing follows up to put it back to
            // "connected" (that only happens in the initial connect() chain), so
            // firing it again would strand the pill mid-sync after a rename.
            this.dispatch(msg);
            return;
          }
          this.backoffIdx = 0;
          this.attempt = 0;
          this.everWelcomed = true;
          this.failsSinceWelcome = 0;
          this.trustSurfaced = false;
          welcomed = true;
          welcomedAt = this.now();
          this.resetWatchdog();
          if (this.idleCheckOn()) this.armIdleCheck(sock, IDLE_CHECK_SILENCE_MS);
          this.redeliverOwedStop();
          this.flushBatches();
          this.events.onConnected?.(msg);
          for (const l of [...this.welcomeListeners]) l(msg);
          if (!settled) {
            settled = true;
            resolve(msg);
          }
          return;
        }
        if (!welcomed && msg.type === "error" && ["player_unavailable", "player_failed", "busy"].includes(msg.code)) {
          // A P4 lamp's front end, its P4 not up yet: keep this session, ask again. (Also when
          // it says the P4 failed to start: a power cycle of the P4 alone may bring it back; and
          // when a lamp is "busy", short of memory for a moment.)
          if (msg.code === "player_failed" && !failedSeen) {
            failedSeen = true;
            this.events.onPlayerFailed?.(msg.message ?? "");
          }
          const now = this.now();
          if (firstAnsweredAt < 0) firstAnsweredAt = now;
          answeredAt = now;
          this.schedule(() => {
            if (!welcomed && this.sock === sock && sock.readyState === SOCKET_OPEN) {
              this.sendHello();
            }
          }, HELLO_RETRY_MS);
          return;
        }
        this.dispatch(msg);
        // A P4 lamp restarted behind its front end, which kept this connection: its welcome
        // is from before. Connect afresh, once, to hear what the lamp is now.
        if (msg.type === "error" && msg.code === WAITING_ERROR && !this.saidWaiting) {
          this.saidWaiting = true;
          this.expectRestart();
        }
      };
      sock.onerror = () => {
        // onclose always follows; reconnect handled there.
      };
      sock.onclose = (ev?: unknown) => {
        // Snapshot what was in flight before the waiters are failed below.
        const pre = reported ? null : closeInfo(ev, null, null);
        const hadWelcome = this.welcome_ !== null;
        const code = (ev as { code?: unknown } | undefined)?.code;
        if (code === WS_CLOSE_TAKEN_OVER && this.sock === sock && !this.closed) {
          // Another client took this (idle) session over: stop here, no reconnect.
          const reason = String((ev as { reason?: unknown }).reason ?? "") || "taken over by another client";
          this.closed = true;
          this.takenOver_ = true;
          this.reconnectGen++; // cancel any pending backoff
          this.reconnectScheduled = false;
          this.welcome_ = null;
          this.live.onDisconnect();
          this.resend.reset();
          this.lane.reset(new SocketClosedError());
          this.failWaiters(new Error(`the player was ${reason}`));
          if (hadWelcome) this.events.onDisconnected?.();
          this.events.onTakenOver?.(reason);
          reportClose(closeInfo(ev, null, "taken_over"));
          if (!settled) {
            settled = true;
            reject(new ConnectFailedError("failed"));
          }
          return;
        }
        this.welcome_ = null;
        this.live.onDisconnect();
        this.resend.reset();
        this.lane.reset(new SocketClosedError());
        this.failWaiters(new SocketClosedError());
        if (hadWelcome) this.events.onDisconnected?.();
        const kind: ConnectFailureKind = timedOut ? "timeout" : "failed";
        if (!hadWelcome && !this.closed && !refusal) this.events.onAttemptFailed?.(kind, this.attempt);
        if (!this.closed) {
          // A run of reconnects that never reach `welcome` against a cert-trust
          // target is almost certainly failing on the self-signed cert: retrying
          // is futile (only the user can trust it) and actively harmful on the
          // heap-tight ESP — every doomed TLS handshake holds one of the player's
          // two TLS slots, starving BOTH the cert-approval page load and any
          // concurrent wss. So past a limit, surface the trust affordance and stop
          // (a fresh connect() resumes once the user accepts).
          //
          // A cold client (never welcomed) is untrusted from the start → give up
          // fast (coldRetryLimit, default 1). A warm client that starts failing is
          // the rotated-cert case (a rename regenerates the device cert; FUG-83) —
          // but an ordinary reboot brings the SAME cert back, so allow more
          // attempts (warmRetryLimit) to reconnect within the backoff before we
          // conclude the cert changed and ask the user to re-trust.
          //
          // EXCEPT while someone is waiting for this device to come back
          // (waitForWelcome — an OTA handoff, resume, install or health check). The
          // device told us it is restarting, with the SAME identity and cert, and an
          // app -> loader handoff takes a reboot + Wi-Fi join (scan, auth, DHCP) + TLS
          // identity load: easily longer than the warm budget, and a give-up there
          // stranded the update at "Restarting into the updater…" with nothing left
          // reconnecting. So keep retrying the same target until the waiter's own
          // deadline, at a short capped backoff so the device is picked up promptly.
          //
          // A TIMEOUT is never counted: a browser rejects an untrusted cert within the
          // handshake (well under a second), so an attempt nothing answered for
          // connectTimeoutMs is a device that is off this network, rebooting, on a new
          // address, or still holding its single slot. Calling that "trust needed"
          // sent users to a cert page that could not load either (#444); retry it.
          //
          // A once-trusted client (warm, or trustedBefore) surfaces the trust
          // affordance at its limit but does NOT stop: its cert is derived from the
          // MAC and survives reboots and renames, so far likelier causes are another
          // client holding the device's only session (the agent, another phone or
          // tab) or a network drop, both of which clear by themselves. It keeps
          // retrying slowly (GAVE_UP_RETRY_MS) so control comes back on its own.
          const warm = this.everWelcomed || this.trustedBefore;
          const limit = warm ? this.warmRetryLimit : this.coldRetryLimit;
          const awaited = this.welcomeListeners.size > 0;
          const counts = kind !== "timeout";
          const certGiveUp = this.needsTrust && counts && ++this.failsSinceWelcome >= limit && !awaited;
          if (refusal) {
            this.scheduleReconnect(GAVE_UP_RETRY_MS);
            if (pre) pre.retryInMs = GAVE_UP_RETRY_MS;
          } else if (certGiveUp) {
            this.gaveUp = true;
            if (!this.trustSurfaced) this.events.onCertTrustNeeded?.(this.url);
            this.trustSurfaced = true;
            if (warm) this.scheduleReconnect(GAVE_UP_RETRY_MS);
            if (pre) {
              pre.stopped = "cert_trust";
              pre.retryInMs = warm ? GAVE_UP_RETRY_MS : null;
            }
          } else {
            let delay = this.backoffMs[Math.min(this.backoffIdx++, this.backoffMs.length - 1)]!;
            if (awaited) delay = Math.min(delay, AWAITED_RECONNECT_MAX_MS);
            this.scheduleReconnect(delay);
            if (pre) pre.retryInMs = delay;
          }
        } else if (pre) {
          pre.stopped = "closed";
        }
        if (pre) reportClose(pre);
        if (!settled) {
          settled = true;
          reject(new ConnectFailedError(kind, refusal));
        }
        if (refusal && !this.closed) this.events.onCertRefused?.(refusal);
      };
    });
  }

  /** Reconnect right away, superseding a slow post-give-up retry still pending. */
  private reconnectNow(): void {
    this.reconnectGen++;
    this.reconnectScheduled = false;
    this.scheduleReconnect(0);
  }

  /** Schedule one backoff reconnect (at most one outstanding). */
  private scheduleReconnect(delay: number): void {
    if (this.reconnectScheduled) return;
    this.reconnectScheduled = true;
    const gen = this.reconnectGen;
    this.schedule(() => {
      if (gen !== this.reconnectGen) return; // superseded by an explicit connect()
      this.reconnectScheduled = false;
      if (!this.closed) void this.connect().catch(() => undefined);
    }, delay);
  }

  /**
   * The device said it is about to restart (an OTA handoff into its loader, or the
   * loader booting a just-installed app). A restart sends no TCP FIN/RST, so the
   * socket would sit half-open — nothing closes it until TCP keepalive probes the
   * new boot (Chromium: 45 s idle, then 45 s apart), which is longer than the restart
   * itself. Drop it now so the reconnect path runs; pair with
   * {@link waitForWelcome}, which keeps that path retrying until the device is back.
   * Also the recovery for a link that stopped answering (a request timed out).
   */
  expectRestart(): void {
    const sock = this.sock;
    if (this.closed) return;
    if (sock !== null && sock.readyState !== SOCKET_CLOSED) {
      this.closeIntent.set(sock, { cause: "expect_restart" });
      this.abandonSocket(sock);
      return;
    }
    // No live socket: make sure something is reconnecting (e.g. after a give-up).
    if (this.gaveUp) this.reconnectNow();
  }

  /** Close for good (no reconnect). `why` names the caller's path in the close record
   * (net/closeReason.ts): the user disconnecting, switching lamps, or another flow. */
  close(why: AppCloseCause = "closed"): void {
    this.closed = true;
    const sock = this.sock;
    if (sock) {
      if (!this.closeIntent.has(sock)) this.closeIntent.set(sock, { cause: why });
      this.closeReporters.get(sock)?.();
    }
    this.sock?.close();
    this.sock = null;
    this.welcome_ = null;
    this.failWaiters(new Error("client closed"));
  }

  /**
   * §7.3: N ping/pong rounds; keeps the min-RTT sample and updates
   * {@link clock}. Resolves with the winning sample.
   */
  async syncClock(rounds = 8): Promise<SyncSample> {
    const samples: SyncSample[] = [];
    for (let i = 0; i < rounds; i++) {
      const t0 = this.now();
      const pong = await this.roundtripPing(t0);
      const t3 = this.now();
      if (pong.type !== "time_sync_pong") throw new Error(`expected time_sync_pong, got ${pong.type}`);
      samples.push(syncSample(pong.t0, pong.t1, pong.t2, t3));
    }
    const best = bestSample(samples);
    this.clock.update(best);
    return best;
  }

  /**
   * Begin a capture. The client is the configuration authority (§7.1): pass
   * the negotiated encoding/bitPeriodMs in `config`; omitted fields fall back
   * to server defaults.
   */
  async startMapping(
    ledCount: number,
    config: Omit<StartMappingOptions, "ledCount"> = {},
  ): Promise<MappingStartedMessage> {
    // A new capture supersedes an owed stop from the previous one: re-sending it
    // later would kill THIS capture's pattern.
    this.stopPending = false;
    const reply = await this.request(
      { type: "start_mapping", options: { ledCount, ...config } },
      "mapping_started",
    );
    this.setLit("mapping");
    return reply as MappingStartedMessage;
  }

  /**
   * Mid-capture renegotiation (§7.1 configure): overlay the given fields on
   * the active capture's code-book. The server restamps the pattern epoch;
   * the reply carries the new epoch + params to rebuild the decode pipeline
   * against. Detections already sent are preserved server-side.
   */
  async configure(options: ConfigureOptions): Promise<PatternStateMessage> {
    return (await this.request({ type: "configure", options }, "pattern_state")) as PatternStateMessage;
  }

  /**
   * Fire-and-forget exposure telemetry (§7.1 exposure_report). Unlike
   * detections these are snapshots, not evidence — a report lost to a
   * reconnect is stale by the time the socket is back, so no queueing.
   */
  sendExposureReport(report: ExposureStats): void {
    this.send({ type: "exposure_report", report });
  }

  /** set_topic on this device alone (feature "mesh_topics"; net/proto.ts SetTopicMessage):
   * a topic's value and/or how it publishes. No reply; false when not connected. Over the
   * mesh it goes as a mesh_send instead. */
  setTopic(m: Omit<SetTopicMessage, "type">): boolean {
    return this.send({ type: "set_topic", ...m } as unknown as ClientMessage);
  }

  /**
   * Fire-and-forget inertial batch (§7.1 imu_batch, WebXR-free path). A
   * batch lost to a reconnect leaves a dead-reckoning gap the solver bridges
   * (or degrades around) — queueing stale motion data isn't worth the
   * complexity at this stage.
   */
  sendImuBatch(samples: ImuSample[]): void {
    if (samples.length === 0) return;
    this.send({ type: "imu_batch", samples });
  }

  /**
   * Stop the capture. The server runs reconstruction before answering, so
   * this can take seconds; resolves with the result_ready message.
   */
  async stopMapping(): Promise<ResultReadyMessage> {
    this.setLit(null);
    const reply = await this.request({ type: "stop_mapping" }, "result_ready");
    return reply as ResultReadyMessage;
  }

  /**
   * Stop the capture WITHOUT a host solve (solver placement chose the
   * phone): the server persists the session log and replies immediately;
   * the caller solves locally and uploads via {@link submitMap}.
   *
   * Bounded: the reply is awaited at most `timeoutMs`. A device that has not
   * answered by then has a stalled link (socket open, nothing read) — the stop
   * rejects, the wedged socket is recycled (the normal reconnect follows), and
   * the stop is re-sent after the next welcome ({@link stopPending}) so the
   * pattern stops once the player is reachable again. Callers that solve on the
   * phone must not gate the solve on this.
   */
  async stopMappingNoSolve(timeoutMs = STOP_ACK_TIMEOUT_MS): Promise<MappingStoppedMessage> {
    this.stopPending = true;
    this.setLit(null);
    try {
      const reply = await this.request(
        { type: "stop_mapping", solveOnHost: false },
        "mapping_stopped",
        timeoutMs,
      );
      this.stopPending = false;
      return reply as MappingStoppedMessage;
    } catch (e) {
      this.settleOwedStop(e);
      if (e instanceof RequestTimeoutError) this.recycleStalledSocket("request_timeout", e.replyType);
      throw e;
    }
  }

  /** A server error reply means the device processed the stop (e.g.
   * `no_session`: it has no capture to stop) — nothing is owed any more. A
   * transport failure / timeout leaves the stop owed. */
  private settleOwedStop(e: unknown): void {
    if (e instanceof ServerErrorReply) this.stopPending = false;
  }

  /** Close a socket that stopped answering so the reconnect path replaces it
   * (onclose fails the remaining waiters and schedules the backoff retry). */
  private recycleStalledSocket(cause: "request_timeout" | "liveness_check" | "idle_check" | "reply_watchdog", detail?: string): void {
    const sock = this.sock;
    if (sock === null || sock.readyState !== SOCKET_OPEN) return;
    this.closeIntent.set(sock, detail ? { cause, detail } : { cause });
    this.abandonSocket(sock);
  }

  /** Close `sock` and run its close path NOW. A browser's close() starts the
   * closing handshake and only fires onclose once the peer answers it — a peer
   * that restarted or stalled never does, so Chrome sat in CLOSING for ~60 s
   * before any reconnect could start (measured on the HITL rig, web OTA
   * handoff). Detach its handlers, close it in the background, and run onclose
   * (fail the waiters, schedule the reconnect) ourselves. */
  private abandonSocket(sock: SocketLike): void {
    const onclose = sock.onclose;
    sock.onclose = null;
    sock.onmessage = null;
    sock.onerror = null;
    sock.onopen = null;
    try {
      sock.close();
    } catch {
      // already closing
    }
    onclose?.();
  }

  /** After a (re)welcome: deliver a stop the device never acknowledged. */
  private redeliverOwedStop(): void {
    if (!this.stopPending) return;
    this.request({ type: "stop_mapping", solveOnHost: false }, "mapping_stopped", STOP_ACK_TIMEOUT_MS)
      .then(() => {
        this.stopPending = false;
      })
      .catch((e: unknown) => this.settleOwedStop(e));
  }

  /** Upload a phone-solved OutputMap; the server persists it and acks. Large
   * maps are sharded (see {@link sendChunked}) so the player's mbedtls never
   * has to allocate a big contiguous TLS record buffer on its fragmented heap. */
  async submitMap(map: OutputMap): Promise<ResultReadyMessage> {
    return this.sendChunked("MAP", { type: "submit_map", map });
  }

  /** Upload the extracted graph topology for an already-submitted map; the
   * player persists it (keyed to map_id) for the pulse engine. Sharded like
   * {@link submitMap}. */
  async submitTopology(topology: Topology): Promise<ResultReadyMessage> {
    return this.sendChunked("TOPOLOGY", { type: "submit_topology", topology });
  }

  /** Store this fixture's LED groups (feature "led_groups"; docs/design/led-groups.md).
   * `groups.mapId` must be the device's stored map (else error `map_mismatch`). The
   * device persists the exact bytes, deletes every stored group module (they were
   * built for the old groups) and echoes the groups in {@link pullStoredMap}.
   * Sharded (kind GROUPS) like {@link submitMap}. Reply: result_ready{mapId}; errors
   * `no_map`, `map_mismatch`, `bad_groups`, `groups_too_large`. */
  async submitGroups(groups: LedGroups): Promise<ResultReadyMessage> {
    return this.sendChunked("GROUPS", {
      type: "submit_groups",
      groups: {
        mapId: groups.mapId,
        groups: groups.groups.map((g) => ({ path: g.path, ranges: [...g.ranges], color: (g.color ?? 0) >>> 0 })),
      },
    } as unknown as ClientMessage);
  }

  /** Remove this fixture's stored LED groups (and every group module). Reply:
   * result_ready. */
  async clearGroups(): Promise<ResultReadyMessage> {
    return (await this.request(
      { type: "submit_groups", clear: true } as unknown as ClientMessage,
      "result_ready",
    )) as ResultReadyMessage;
  }

  /** Send a group module (FXM1, feature "fx_link") for the loaded/stored cores whose
   * import table it was generated for. Sharded (kind MODULE). Reply:
   * result_ready{mapId: "fxm:%08x"}; errors `bad_module`, `module_too_large`,
   * `stale_module`. Firmware without "fx_link" answers `unsupported`. */
  async submitModule(fxm: Uint8Array): Promise<ResultReadyMessage> {
    return this.sendChunked("MODULE", { type: "submit_module", fxm } as unknown as ClientMessage);
  }

  /** Start/stop a topology-aware playback effect (`"off"`, `"pulse"`, or
   * `"flood"`); the player runs it against the stored topology. Reply: the
   * effective state. */
  async setPlayback(effect: string, params?: PlaybackParams): Promise<PlaybackStateMessage> {
    return (await this.request(
      { type: "set_playback", effect, ...(params ? { params } : {}) },
      "playback_state",
    )) as PlaybackStateMessage;
  }

  /** Upload a compiled effect (`.fxb` = bytecode + embedded uniform manifest)
   * to the connected device. `activate` makes it the running effect on receipt
   * (the editor's "Send to device" path). `deck` (FUG-110) cues it onto FX deck
   * A or B (0, 1) for crossfading. Left out, the effect is to be seen: it goes on deck A
   * and the crossfader, which Show Mode may have left on deck B, to it. `hold` (firmware feature "fx_hold"):
   * checked and kept, not loaded; a later {@link setEffect} with the same id and deck
   * loads it, on its `applyAtMs` frame (D-680). Reply: result_ready (id=effectId).
   *
   * One that is to play waits while another is on its way, and the newest choice wins
   * (net/effectLane.ts): `play.choice`, taken with {@link chooseEffect} at the tap, says when it
   * was made. Resolves once every lamp plays it, or the ones that didn't are known (`play.early`: once
   * the connected one has it). */
  async submitEffect(
    effectId: string,
    fxb: Uint8Array,
    activate = true,
    deck?: number,
    hold = false,
    play: { choice?: EffectChoice; gate?: Gate; early?: boolean } = {},
  ): Promise<ResultReadyMessage> {
    if (!activate || hold) return this.loadEffect(effectId, fxb, activate, deck ?? 0, hold);
    const load = (): Promise<ResultReadyMessage> => this.lane.run({
      decks: [deck === 1 ? 1 : 0],
      ...play,
      show: { effectId, nodes: () => this.playNodes() },
      fetchMs: FETCH_MS,
      send: (shared) => this.loadEffect(effectId, fxb, true, deck ?? 0, false, shared),
    });
    if (deck !== undefined) return load();
    const show = (): void => {
      if (this.welcome_?.features?.includes("crossfade")) this.sendCrossfade(0, (this.welcome_ as { crossfadeMode?: number }).crossfadeMode ?? 0);
      for (const fn of this.playSubs) fn();
    };
    try {
      const r = await load();
      show();
      return r;
    } catch (e) {
      if (e instanceof UploadUnansweredError) void e.late.then(show, () => undefined);
      throw e;
    }
  }

  private playSubs = new Set<() => void>();
  /** Hear when an effect was put on the lights ({@link submitEffect} without a deck). */
  onPlayed(fn: () => void): () => void {
    this.playSubs.add(fn);
    return () => this.playSubs.delete(fn);
  }

  /** The user chose what plays on `deck`: what still waits for it won't be sent. */
  chooseEffect(deck: 0 | 1 = 0): EffectChoice {
    return this.lane.choose(deck);
  }

  /** For something the app puts on `deck` by itself: any choice replaces it. */
  effectBackground(deck: 0 | 1): EffectChoice {
    return this.lane.background(deck);
  }

  /** How effects put on the lights are getting on. While somebody listens, a lamp that missed
   * one is theirs to show ({@link showsEffectResult}). */
  onEffectProgress(fn: (p: EffectProgress) => void): () => void {
    return this.lane.onProgress(fn);
  }

  /** Whether a screen shows how the effect `r` reports on is getting on. */
  showsEffectResult(r: MeshResultInfo): boolean {
    return this.lane.shows(r);
  }

  /** The other lamps an effect goes to now. */
  private playNodes(): number[] {
    return this.meshRouting() ? this.meshNodes(this.meshState_) : [];
  }

  /** The other lamps of the mesh that live control reaches. */
  private meshNodes(s: MeshStateInfo | null): number[] {
    const all = meshPeers(s).map((m) => m.node);
    return this.meshTargetNodes.length > 0 ? [...this.meshTargetNodes] : all;
  }

  private async loadEffect(
    effectId: string, fxb: Uint8Array, activate: boolean, deck: number, hold: boolean, shared?: (op: number | null) => void,
  ): Promise<ResultReadyMessage> {
    this.checkFxbSize(fxb);
    // Sharded like submit_map: a compiled effect can exceed one window, and on
    // the BLE transport a whole-frame send would blow the small per-frame cap.
    // Small effects still take the single-window fast path inside sendChunked.
    // Whole-mesh control (mesh M6): every member loads it, all on one frame.
    if (this.meshRouting() && !hold) {
      try {
        const opId = shared ? this.nextMeshOp() : 0;
        shared?.(opId);
        return await this.shareEffect(effectId, fxb, { activate, deck, nodes: [...this.meshTargetNodes], opId, ...(shared ? { timeoutMs: FETCH_MS } : {}) });
      } catch (e) {
        shared?.(0);
        // A fixture that can't be the gateway (an ESP32-P4 lamp on firmware before
        // "mesh_gw": its player core answers mesh_send "unsupported") loaded nothing:
        // load it here alone, and say so.
        if (e instanceof ServerErrorReply && !(e instanceof MeshSendRefused) && e.code === "unsupported") {
          this.noGatewayFound();
        } else {
          // The gateway refused it and loaded nothing (alone in its mesh, or this
          // connection's session is gone): load it on this fixture, and say so.
          if (!(e instanceof MeshSendRefused) || !this.meshFallbackCodes().has(e.reason)) throw e;
          this.meshFellBack(e.reason);
        }
      }
    }
    this.checkFxbFormat(fxb);
    // A held load changes nothing yet: its set_effect resets the deck.
    if (!hold) {
      this.live.resetDeck(deck);
      this.resend.sent({ type: "submit_effect", effectId, deck, durationMs: 12_000 } as unknown as ClientMessage, []);
    }
    // A sharded upload goes out as upload_chunk frames: count it as activity here.
    for (const fn of this.activitySubs) fn();
    return this.sendChunked("EFFECT", {
      type: "submit_effect",
      effectId,
      fxb,
      activate,
      deck,
      ...(hold ? { hold: true } : {}),
    } as unknown as ClientMessage);
  }

  /** Share a compiled effect with the whole mesh through this fixture (mesh M6;
   * net/meshEffect.ts): any size up to the player's effect limit. This fixture answers as
   * a load would (result_ready{effectId}, or the error); it and every member then load it
   * on one show-clock frame once all of them hold it (members joining later catch up).
   * With `wantReply` (the default) the per-member outcome is pushed to
   * {@link onMeshResult} subscribers. Only for players in a mesh (see {@link getMesh}). */
  async meshShareEffect(effectId: string, fxb: Uint8Array, opts: MeshShareOptions = {}): Promise<ResultReadyMessage> {
    if (opts.hold || opts.applyAtMs !== undefined || opts.opId) return this.shareEffect(effectId, fxb, opts);
    return this.lane.run({
      decks: [],
      send: (shared) => {
        const opId = this.nextMeshOp();
        shared(opts.wantReply === false ? 0 : opId);
        return this.shareEffect(effectId, fxb, { ...opts, opId });
      },
    });
  }

  private async shareEffect(effectId: string, fxb: Uint8Array, opts: MeshShareOptions): Promise<ResultReadyMessage> {
    this.checkFxbSize(fxb);
    // ... and so must every member it goes to: the smallest one that says ("fx_max" in the
    // mesh's member list, as last read) refuses it here, before any of it is sent.
    const why = meshMemberSizeProblem(fxb, this.meshState_?.members ?? [], opts);
    if (why !== null) throw new ServerErrorReply("effect_too_large", why);
    this.live.resetDeck(opts.deck ?? 0);
    this.resend.sent({ type: "submit_effect", effectId, deck: opts.deck ?? 0, durationMs: 12_000 } as unknown as ClientMessage, opts.nodes?.length ? opts.nodes : "all", !opts.skipGateway);
    for (const fn of this.activitySubs) fn();
    const inner = encodeClient(meshEffectMessage(effectId, fxb, opts));
    // Its own error{unsupported} (a fixture that can't be the gateway) goes to its waiter.
    this.meshSharing_++;
    try {
      return await this.sendChunked("EFFECT", meshShareMessage(inner, opts));
    } finally {
      this.meshSharing_--;
    }
  }

  /** Send an LED group module to mesh members (docs/design/led-groups.md §5.2; members
   * with feature "fx_link"): one `mesh_send{inner: submit_module}` to `o.nodes` (at most
   * 8), the gateway skipped by default (it takes its own module directly). A module that
   * fits one mesh packet is relayed as one; a bigger one goes as a mesh blob (sharded like
   * an effect share). Resolves with the members' answers (the pushed mesh.result: a member
   * whose groups changed answers code 0xb020, meshEffect.ts MESH_MEMBER_STALE_MODULE). */
  async meshShareModule(fxm: Uint8Array, o: MeshModuleOptions): Promise<MeshResultInfo> {
    return this.meshShareToNodes(meshModuleMessage(fxm), o);
  }

  /** Load a sensor driver on mesh members (docs/design/mesh-messaging.md §5; members with
   * feature "mesh_topics"): like {@link meshShareModule}, a blob to `o.nodes` that each
   * loads on arrival (the gateway skipped by default: load its own directly). `name` (a
   * library id) is what the members' records report for it. Resolves with the members'
   * answers (a load error is a member's FAILED answer). */
  async meshShareDriver(
    fxb: Uint8Array,
    d: { name?: string; pollIntervalMs?: number; feedImu?: boolean },
    o: MeshModuleOptions,
  ): Promise<MeshResultInfo> {
    return this.meshShareToNodes(meshDriverMessage(fxb, d), o);
  }

  /** One program for named members only (a group module or a driver): relayed as one
   * mesh_send when it fits a mesh packet, else as a sharded blob share. */
  private async meshShareToNodes(innerMsg: ClientMessage, o: MeshModuleOptions): Promise<MeshResultInfo> {
    if (this.gatewayless()) throw this.noGatewayRefusal();
    const inner = encodeClient(innerMsg);
    const skipGateway = o.skipGateway ?? true;
    if (inner.length <= MESH_INNER_MAX) {
      return this.meshSend(innerMsg, { nodes: o.nodes, skipGateway, ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}) });
    }
    const opId = o.opId || this.nextMeshOp();
    const wait = (o.timeoutMs || 12_000) + 5000;
    let off: () => void = () => undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = new Promise<MeshResultInfo>((resolve, reject) => {
      timer = setTimeout(() => {
        off();
        reject(new Error(`no mesh result for op ${opId} in ${wait} ms`));
      }, wait);
      off = this.onMeshResult((r) => {
        if ((r.opId ?? 0) >>> 0 !== opId && meshResultError(r) === null) return;
        clearTimeout(timer);
        off();
        resolve(r);
      });
    });
    try {
      await this.sendChunked(
        "EFFECT",
        meshShareMessage(inner, {
          nodes: o.nodes,
          skipGateway,
          wantReply: true,
          opId,
          ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
        }),
      );
    } catch (e) {
      clearTimeout(timer);
      off();
      throw e;
    }
    return result;
  }

  /** Select the active effect by id ("" or "off" clears it). `deck` (FUG-110)
   * targets deck A (0, default) or B (1). `applyAtMs` (firmware feature
   * "apply_at") schedules it on the shared time base instead of on arrival.
   * Reply: playback_state. */
  async setEffect(effectId: string, deck = 0, applyAtMs?: number): Promise<PlaybackStateMessage> {
    const send = async (): Promise<PlaybackStateMessage> => {
      this.live.resetDeck(deck);
      return (await this.request(
        { type: "set_effect", effectId, deck, ...applyAt(applyAtMs) } as unknown as ClientMessage,
        "playback_state",
      )) as PlaybackStateMessage;
    };
    // (A scheduled one is part of a show that keeps its own order.)
    return applyAtMs === undefined ? this.lane.run({ decks: [deck === 1 ? 1 : 0], send }) : send();
  }

  /**
   * Push live uniform values on a deck's effect (slider drags). `deck` (FUG-110)
   * targets deck A (0, default) or B (1). Fire-and-forget on purpose: a live push
   * has no reply worth awaiting, and — crucially — it must NOT go through the
   * single-flight request() path. request() rejects (and never sends) a second
   * call while a prior reply of the same type is still pending, so a rapid drag
   * (many set_uniforms, each awaiting one ~50-200ms playback_state) had
   * all-but-the-first-per-window SILENTLY DROPPED before hitting the wire —
   * frequently including the final value the user let go on. The device applies
   * each set_uniforms it receives in order (TCP, no coalescing), so just send them
   * all and the last one wins. Returns false if the socket isn't open.
   */
  setUniforms(values: UniformValueFlat[], commit?: boolean, deck = 0): boolean {
    // `commit: false` applies the values live without persisting them (honoured by
    // firmware advertising "uniform_commit"; omitted = persist, today's behaviour).
    // `deck` targets FX deck A (0, default) or B (1) on firmware advertising "decks".
    // One-shot sets only (an effect's defaults after a submit): a STREAM of moves
    // (drag, MIDI) goes through {@link live}, which paces itself on the device.
    this.live.noteValues(values, deck);
    const msg: Record<string, unknown> = { type: "set_uniforms", values };
    if (commit !== undefined) msg.commit = commit;
    if (deck) msg.deck = deck;
    return this.send(msg as unknown as ClientMessage);
  }

  /** Set the global FX crossfade: `position` 0.0 (all deck A) .. 1.0 (all deck
   * B), `mode` 0 = linear RGB, 1 = HSV. The device blends the two decks' per-LED
   * output. Runtime-only (a reboot returns to 0.0 / RGB). Reply: welcome (echoes
   * the applied crossfade; a scheduled one — `applyAtMs`, as setEffect — echoes
   * the position before it). */
  async setCrossfade(
    position: number,
    mode = 0,
    applyAtMs?: number,
    glide?: { durationMs: number; curve?: number },
  ): Promise<WelcomeMessage> {
    const p = Math.min(1, Math.max(0, position));
    // `glide` (firmware feature "xf_ramp"): the device glides there over durationMs
    // (curve 0 linear, 1 ease); older firmware ignores it and cuts.
    const ramp = glide && glide.durationMs > 0 ? { durationMs: Math.min(600_000, Math.round(glide.durationMs)), curve: glide.curve ?? 1 } : {};
    return (await this.request(
      { type: "set_crossfade", position: p, mode, ...applyAt(applyAtMs), ...ramp } as unknown as ClientMessage,
      "welcome",
    )) as unknown as WelcomeMessage;
  }

  /** Live crossfade (a fader drag at MIDI rate): through the {@link live}
   * channel — the last position wins, paced on the device. False when not
   * connected. */
  sendCrossfade(position: number, mode = 0): boolean {
    if (!this.isConnected) return false;
    this.live.setCrossfade(position, mode);
    return true;
  }

  // -- Uniform keypoints (docs/design/uniform-keypoints.md) ------------------

  /** Save (or overwrite by name) a keypoint of the effect on `deck`. Omit
   * `values` to save the device's live uniforms. Reply: keypoint_list. */
  async saveKeypoint(name: string, deck = 0, values?: UniformValueFlat[]): Promise<KeypointListMessage> {
    return (await this.request(
      { type: "save_keypoint", name, deck, ...(values ? { values } : {}) } as unknown as ClientMessage,
      "keypoint_list",
    )) as unknown as KeypointListMessage;
  }

  /** Delete a keypoint by name. Reply: keypoint_list. */
  async deleteKeypoint(name: string, deck = 0, effectId?: string): Promise<KeypointListMessage> {
    return (await this.request(
      {
        type: "delete_keypoint",
        name,
        deck,
        ...(effectId !== undefined ? { effectId } : {}),
      } as unknown as ClientMessage,
      "keypoint_list",
    )) as unknown as KeypointListMessage;
  }

  /** List an effect's keypoints (the one on `deck`, or `effectId`). */
  async listKeypoints(deck = 0, effectId?: string): Promise<KeypointListMessage> {
    return (await this.request(
      {
        type: "list_keypoints",
        deck,
        ...(effectId !== undefined ? { effectId } : {}),
      } as unknown as ClientMessage,
      "keypoint_list",
    )) as unknown as KeypointListMessage;
  }

  /** One keypoint's values (by uniform name, and resolved to slots). */
  async getKeypoint(name: string, deck = 0, effectId?: string): Promise<KeypointMessage> {
    return (await this.request(
      {
        type: "get_keypoint",
        name,
        deck,
        ...(effectId !== undefined ? { effectId } : {}),
      } as unknown as ClientMessage,
      "keypoint",
    )) as unknown as KeypointMessage;
  }

  /** Blend a deck's uniforms toward a weighted mix of keypoints, on the device.
   * `seconds` > 0 morphs there; 0 applies at once. Fire-and-forget (the fader /
   * MIDI path: the last one wins); errors arrive as an `error` message. */
  blendKeypoints(weights: KeypointWeightFlat[], opts: BlendOptions = {}): boolean {
    // Through the live channel: the last blend per deck wins, paced on the device.
    if (!this.isConnected) return false;
    this.live.blendKeypoints(weights, opts);
    return true;
  }

  /** Rename the player: sets its display name, which becomes the Bluetooth-
   * advertised name too and is persisted on the device. Reply: welcome (echoing
   * the new device_name + mac). */
  async setDeviceName(name: string): Promise<WelcomeMessage> {
    return (await this.request(
      { type: "set_device_name", name } as unknown as ClientMessage,
      "welcome",
    )) as unknown as WelcomeMessage;
  }

  /** Configure the LED strip's per-channel color correction: either a built-in
   * profile name (e.g. "ws2812b") or explicit per-channel gamma + relative
   * luminance. The device rebuilds its flash LUTs and applies them to the
   * running effect immediately, so this can be pushed live while dialing in
   * curves. Reply: welcome. */
  async setColorCorrection(cc: {
    profile?: string;
    gamma?: [number, number, number];
    luminance?: [number, number, number];
    /** Persist to flash (default). Pass false for live preview so a rapid drag
     * stream stays in device RAM; send one commit:true when done. */
    commit?: boolean;
  }): Promise<WelcomeMessage> {
    const msg: Record<string, unknown> = { type: "set_color_correction" };
    if (cc.profile !== undefined) msg.profile = cc.profile;
    if (cc.gamma) {
      msg.gammaR = cc.gamma[0];
      msg.gammaG = cc.gamma[1];
      msg.gammaB = cc.gamma[2];
    }
    if (cc.luminance) {
      msg.lumR = cc.luminance[0];
      msg.lumG = cc.luminance[1];
      msg.lumB = cc.luminance[2];
    }
    if (cc.commit !== undefined) msg.commit = cc.commit;
    return (await this.request(
      msg as unknown as ClientMessage,
      "welcome",
    )) as unknown as WelcomeMessage;
  }

  /** Set the global output brightness — a single scale (0..1) applied to every
   * rendered LED just before the strip write (1.0 = the effect's own output).
   * Runtime-only on the device (a reboot returns to full brightness). Used as a
   * master dimmer and by the performance-measurement driver, which sets it to 0
   * while it runs the calibration effects (so a fixture on a low-ampacity supply
   * doesn't brown out and drop its link) and restores the user setpoint after.
   * Reply: welcome (echoes the applied brightness). */
  async setBrightness(brightness: number, applyAtMs?: number): Promise<WelcomeMessage> {
    const b = Math.min(1, Math.max(0, brightness));
    const msg: Record<string, unknown> = { type: "set_brightness", brightness: b, ...applyAt(applyAtMs) };
    return (await this.request(
      msg as unknown as ClientMessage,
      "welcome",
    )) as unknown as WelcomeMessage;
  }

  /** Configure an LED output channel's hardware wiring: which GPIO drives it, the
   * LED type ("ws281x"), and the wire color order ("GRB" etc). Every field is
   * optional — nudge one at a time; an unset field is left unchanged. `commit`
   * false applies from RAM only (the color-order test previews without wearing
   * flash). `ledCount` is how many LEDs are wired to the channel (0 clears it);
   * the channels' LEDs form one global index space in channel order. Reply:
   * hardware_config_state (the resulting per-channel config). */
  async setHardwareConfig(cfg: {
    channel?: number;
    gpio?: number;
    ledType?: string;
    colorOrder?: ColorOrder;
    ledCount?: number;
    commit?: boolean;
  }): Promise<HardwareConfigStateMessage> {
    const msg: Record<string, unknown> = { type: "set_hardware_config" };
    if (cfg.channel !== undefined) msg.channel = cfg.channel;
    if (cfg.gpio !== undefined) msg.gpio = cfg.gpio;
    if (cfg.ledType !== undefined) msg.ledType = cfg.ledType;
    if (cfg.colorOrder !== undefined) msg.colorOrder = cfg.colorOrder;
    if (cfg.ledCount !== undefined) msg.ledCount = cfg.ledCount;
    if (cfg.commit !== undefined) msg.commit = cfg.commit;
    return (await this.request(
      msg as unknown as ClientMessage,
      "hardware_config_state",
      this.requestTimeoutMs,
    )) as unknown as HardwareConfigStateMessage;
  }

  /** Fetch the device's per-channel hardware config (GPIO, LED type, wire color
   * order) for the Hardware Setup page to hydrate. Reply: hardware_config_state.
   * A firmware too old to know `get_hardware_config` never replies, so this opts
   * into a timeout and rejects with {@link RequestTimeoutError} rather than
   * hanging — the caller tells that apart from an answered-but-empty config. */
  async getHardwareConfig(): Promise<HardwareConfigStateMessage> {
    return (await this.request(
      { type: "get_hardware_config" } as unknown as ClientMessage,
      "hardware_config_state",
      this.requestTimeoutMs,
    )) as unknown as HardwareConfigStateMessage;
  }

  /** Fetch the device's current color correction — the resolved per-channel
   * gamma + relative luminance it is applying (what the last setColorCorrection
   * stored). Lets the Color Correction page hydrate its curves from the device
   * on open (instead of only the last locally-remembered profile), and lets a
   * gamma HITL journey assert the device reports the gamma it was set to. Reply:
   * color_correction_state (the WS2812B default on a freshly-booted device). */
  /** List the effects the device stores (proto ListEffects; one slot today).
   * Needs firmware advertising the "list_effects" feature. */
  async listEffects(): Promise<EffectListMessage> {
    return (await this.request(
      { type: "list_effects" } as unknown as ClientMessage,
      "effect_list",
    )) as unknown as EffectListMessage;
  }

  /** Keep a compiled effect in the device's effect store WITHOUT loading it
   * (submit_effect{store: true}; the "effect_store" feature,
   * docs/design/effect-store.md). An effect with the same id is replaced. Sharded
   * like submitEffect. Reply: result_ready (id=effectId). */
  async storeEffect(effectId: string, name: string, fxb: Uint8Array): Promise<ResultReadyMessage> {
    this.checkFxbFormat(fxb);
    for (const fn of this.activitySubs) fn();
    return this.sendChunked("EFFECT", {
      type: "submit_effect",
      effectId,
      fxb,
      store: true,
      name,
    } as unknown as ClientMessage);
  }

  /** The effects in the device's store, with their names and uniform names. */
  async listStoredEffects(): Promise<StoredEffectListMessage> {
    return (await this.request(
      { type: "list_stored_effects" } as unknown as ClientMessage,
      "stored_effect_list",
    )) as unknown as StoredEffectListMessage;
  }

  /** Load a stored effect onto `deck` (0 = A) as if it had been submitted there;
   * `activate` makes it the running effect. Landing on deck A, activated, it is
   * also what the device resumes on boot. Reply: result_ready. */
  async loadStoredEffect(effectId: string, deck = 0, activate = true): Promise<ResultReadyMessage> {
    return this.lane.run({
      decks: [deck === 1 ? 1 : 0],
      show: { effectId, nodes: () => this.playNodes() },
      small: true,
      send: (shared) => {
        const mesh = this.meshRouting();
        const op = this.meshOp;
        const reply = this.loadStored(effectId, deck, activate);
        if (mesh) shared(this.meshOp === op ? null : this.meshOp);
        return reply;
      },
    });
  }

  private async loadStored(effectId: string, deck: number, activate: boolean): Promise<ResultReadyMessage> {
    this.live.resetDeck(deck);
    const msg: LoadStoredEffectMessage = { type: "load_stored_effect", effectId, deck, activate };
    const wire = msg as unknown as ClientMessage;
    if (this.unanswered) {
      const done = await this.settleUnanswered(encodeClient(wire));
      if (done) return done;
    }
    try {
      return (await this.request(wire, "result_ready", UPLOAD_REPLY_TIMEOUT_MS, true)) as ResultReadyMessage;
    } catch (e) {
      throw this.uploadFailure(e, wire);
    }
  }

  /** Remove an effect from the store (a deck it is loaded on keeps it). Reply: what
   * is left. */
  async deleteStoredEffect(effectId: string): Promise<StoredEffectListMessage> {
    return (await this.request(
      { type: "delete_stored_effect", effectId } as unknown as ClientMessage,
      "stored_effect_list",
    )) as unknown as StoredEffectListMessage;
  }

  /** The device's TLS identity: its state ("generating" until the first-boot key +
   * certificate exist, then "ready") and the certificate SHA-256 to pin per device
   * id (net/deviceTrust.ts). Needs the "tls_info" feature; answers over BLE too. */
  async getTlsInfo(): Promise<TlsInfoMessage> {
    const r = (await this.request(
      { type: "get_tls_info" } as unknown as ClientMessage,
      "tls_info",
    )) as unknown as Partial<TlsInfoMessage>;
    return {
      type: "tls_info",
      state: r.state ?? "",
      certSha256: r.certSha256 ?? "",
      persisted: r.persisted ?? false,
    };
  }

  /** How full the device's storage is, as it last measured it (feature "storage";
   * net/storage.ts storageSummary turns it into the device card's line). */
  async getStorage(timeoutMs = 5000): Promise<StorageInfoMessage> {
    const r = (await this.request(
      { type: "get_storage" } as unknown as ClientMessage,
      "storage_info",
      timeoutMs,
    )) as unknown as Partial<StorageInfoMessage>;
    return {
      type: "storage_info",
      usedBytes: r.usedBytes ?? 0,
      totalBytes: r.totalBytes ?? 0,
      reserveBytes: r.reserveBytes ?? 0,
      ...(r.unavailable ? { unavailable: true, linkOnly: r.linkOnly ?? false } : {}),
    };
  }

  /** One page of the looks stored on the lamp, by effect (feature "look_cleanup";
   * net/savedLooks.ts reads them all). Owner only. */
  async getSavedLooks(after: number, timeoutMs = 5000): Promise<SavedLooksMessage> {
    const msg = { type: "get_saved_looks", after } as unknown as ClientMessage;
    return (await this.request(msg, "saved_looks", timeoutMs)) as unknown as SavedLooksMessage;
  }

  /** Remove some of the looks of these effects (at most 16 keys); net/savedLooks.ts
   * removeLooks repeats it until none are left. Owner only. */
  async removeSavedLooks(keys: number[], timeoutMs = 10000): Promise<SavedLooksMessage> {
    const msg = { type: "remove_saved_looks", keys } as unknown as ClientMessage;
    return (await this.request(msg, "saved_looks", timeoutMs)) as unknown as SavedLooksMessage;
  }

  /** Clear a storage the lamp couldn't read (feature "storage_reset"): the lamp answers, then
   * restarts. It refuses with "storage_ok" when the storage works. Ask the user first
   * (net/storageLost.ts). */
  async resetStorage(timeoutMs = 8000): Promise<void> {
    await this.request({ type: "reset_storage" } as unknown as ClientMessage, "storage_info", timeoutMs);
    // The restart closes nothing: drop the socket ourselves once the lamp has gone down, or the
    // app would sit there "connected".
    const sock = this.sock;
    this.schedule(() => {
      if (this.sock === sock && this.isConnected) this.expectRestart();
    }, STORAGE_RESET_RESTART_MS);
  }

  /** One page of the device's retained log, close records or incidents (feature
   * "device_log"; docs/design/device-log.md). Page with net/deviceLog.ts fetchDeviceLog. */
  async getDeviceLog(req: Omit<GetDeviceLogMessage, "type">, timeoutMs = 8000): Promise<DeviceLogMessage> {
    return (await this.request(
      { type: "get_device_log", ...req } as unknown as ClientMessage,
      "device_log",
      timeoutMs,
    )) as unknown as DeviceLogMessage;
  }

  /** Resolve on the next connection handshake (a reconnect's welcome) that satisfies
   * `pred` — e.g. the device coming back up in its update loader after a handoff.
   * Rejects after `timeoutMs`. Needs the auto-reconnect of a client that was
   * welcomed at least once. */
  waitForWelcome(pred: (w: WelcomeMessage) => boolean, timeoutMs: number): Promise<WelcomeMessage> {
    return new Promise((resolve, reject) => {
      const done = (w: WelcomeMessage): void => {
        if (!pred(w)) return;
        this.welcomeListeners.delete(done);
        resolve(w);
      };
      this.welcomeListeners.add(done);
      // While anyone waits, the client keeps reconnecting (see onclose). If it had
      // already given up (cert-trust budget spent before this wait began), restart it.
      if (this.gaveUp && !this.closed) this.reconnectNow();
      this.schedule(() => {
        if (!this.welcomeListeners.delete(done)) return;
        reject(new RequestTimeoutError("welcome", timeoutMs));
      }, timeoutMs);
    });
  }

  // -- firmware update over the air (docs/design/ota.md; driver: net/otaUpdate.ts) --

  private async ota(msg: Record<string, unknown>, timeoutMs = this.requestTimeoutMs): Promise<OtaStatusMessage> {
    const r = (await this.request(msg as unknown as ClientMessage, "ota_status", timeoutMs)) as unknown as Partial<OtaStatusMessage>;
    return otaStatusFrom(r);
  }

  /** The device's update state (needs the "ota" feature). */
  getOtaStatus(): Promise<OtaStatusMessage> {
    return this.ota({ type: "get_ota_status" });
  }

  /** This connection runs over Bluetooth. */
  get overBluetooth(): boolean {
    return this.url.startsWith("ble:");
  }

  /** For the update's Wi-Fi check (net/otaUpdate.ts updateWifiProblem). */
  async updateLink(): Promise<UpdateLink> {
    const bluetooth = this.overBluetooth;
    if (!(this.welcome?.features ?? []).includes("wifi_policy")) return { bluetooth, wifi: null };
    try {
      const p = await this.getWifiPolicy();
      return { bluetooth, wifi: p.state, ssid: p.ssid };
    } catch (e) {
      if (bluetooth) return { bluetooth, wifi: null }; // refused either way
      throw e;
    }
  }

  /** Offer a signed image (its 108-byte manifest). The app answers STATE_REBOOTING
   * (it restarts into the loader); the loader answers STATE_RECEIVING + the offset;
   * a pull device (Splanc MAX, feature "ota_pull") answers STATE_DOWNLOADING and
   * fetches the image itself (from `sourceUrl`, else the release). */
  otaBegin(manifest: Uint8Array, allowDowngrade = false, keyEpoch?: Uint8Array, sourceUrl?: string): Promise<OtaStatusMessage> {
    return this.ota(
      {
        type: "ota_begin",
        manifest,
        allowDowngrade,
        ...(keyEpoch ? { keyEpoch } : {}),
        ...(sourceUrl ? { sourceUrl } : {}),
      },
      Math.max(this.requestTimeoutMs, OTA_TRANSFER_TIMEOUT_MS),
    );
  }

  /** One stop-and-wait chunk. Its deadline is the transfer's, not the 8 s short-RPC
   * one: on a lossy Wi-Fi a 4 KB chunk can ride out several TCP retransmits (and the
   * loader a flash erase), and giving up early costs a fresh TLS handshake + resume
   * for a link that was about to deliver (the Python client waits 30 s too). */
  otaChunk(offset: number, data: Uint8Array, inflatedLen = 0): Promise<OtaStatusMessage> {
    const timeoutMs = Math.max(this.requestTimeoutMs, OTA_TRANSFER_TIMEOUT_MS);
    const reply = new Promise<ServerMessage>((resolve, reject) => {
      const msg = inflatedLen > 0 ? { type: "ota_chunk", offset, data, inflatedLen } : { type: "ota_chunk", offset, data };
      if (!this.send(msg as unknown as ClientMessage)) {
        reject(new Error("not connected"));
        return;
      }
      let settled = false;
      const waiter = {
        resolve: (m: ServerMessage) => {
          if (settled) return;
          settled = true;
          resolve(m);
        },
        reject: (e: Error) => {
          if (settled) return;
          settled = true;
          reject(e);
        },
      };
      this.otaFifo.push(waiter);
      this.schedule(() => {
        const i = this.otaFifo.indexOf(waiter);
        if (i >= 0) this.otaFifo.splice(i, 1);
        waiter.reject(new RequestTimeoutError("ota_status", timeoutMs));
      }, timeoutMs);
    });
    return reply.then((r) => otaStatusFrom(r as unknown as Partial<OtaStatusMessage>));
  }

  /** Verify (a SHA-256 read-back of ~2 MB) and select the new app. */
  otaFinish(): Promise<OtaStatusMessage> {
    return this.ota({ type: "ota_finish" }, Math.max(this.requestTimeoutMs, 60_000));
  }

  otaAbort(): Promise<OtaStatusMessage> {
    return this.ota({ type: "ota_abort" });
  }

  /** Restart into the app or (recovery) the loader. */
  otaReboot(target: "TARGET_APP" | "TARGET_LOADER"): Promise<OtaStatusMessage> {
    return this.ota({ type: "ota_reboot", target });
  }

  // -- Ethernet + network LED outputs (docs/design/p4-ethernet-ddp.md; net/ethernet.ts) --

  /** The P4's Ethernet config, link state and network outputs. Older firmware
   * (and non-P4 players) never reply: this times out with RequestTimeoutError. */
  async getEthernetState(): Promise<EthernetState> {
    const r = await this.request(
      { type: "get_ethernet_state" } as unknown as ClientMessage,
      "ethernet_state",
      this.requestTimeoutMs,
    );
    return ethStateFromWire(r);
  }

  /** Replace the Ethernet config (the player restarts Ethernet if it changed).
   * Reply: the resulting state; `error` says why a config was refused. */
  async setEthernetConfig(config: EthernetConfig, commit = true): Promise<EthernetState> {
    const r = await this.request(
      { type: "set_ethernet_config", config: ethConfigToWire(config), commit } as unknown as ClientMessage,
      "ethernet_state",
      this.requestTimeoutMs,
    );
    return ethStateFromWire(r);
  }

  /** Point LED channel `channel` (2..) at a controller; ip 0 clears it. Its LED
   * count is set with setHardwareConfig({channel, ledCount}). */
  async setNetworkOutput(output: NetworkOutput, commit = true): Promise<EthernetState> {
    const r = await this.request(
      {
        type: "set_network_output",
        output: {
          channel: output.channel,
          protocol: ethProtocolToWire(output.protocol),
          ip: output.ip >>> 0,
          port: output.port,
          name: output.name,
          universe: output.universe,
          sync: output.sync,
        },
        commit,
      } as unknown as ClientMessage,
      "ethernet_state",
      this.requestTimeoutMs,
    );
    return ethStateFromWire(r);
  }

  /** Look for WLED boards on the Ethernet network. The player waits up to
   * `timeoutMs` (capped at 800) and returns every board it knows, so a second
   * call picks up boards that answered late. */
  async discoverControllers(timeoutMs = 600): Promise<{ controllers: DiscoveredController[]; error: string }> {
    const r = await this.request(
      { type: "discover_controllers", timeoutMs } as unknown as ClientMessage,
      "controller_list",
      Math.max(this.requestTimeoutMs, timeoutMs + 2000),
    );
    return controllersFromWire(r);
  }

  // -- Wi-Fi rejoin policy (docs/design/wifi-rejoin-policy.md; net/wifiPolicy.ts) --

  /** The device's Wi-Fi rejoin policy + link state. Needs the "wifi_policy"
   * feature; answers over BLE too (the only way to reach an offline unit). */
  async getWifiPolicy(): Promise<WifiPolicy> {
    const r = await this.request({ type: "get_wifi_policy" } as unknown as ClientMessage, "wifi_policy_state");
    return normalizeWifiPolicy(r as unknown as Record<string, unknown>);
  }

  /** Change the rejoin policy (unset fields keep their value). Going to manual /
   * offline while a fresh update is unconfirmed comes back `refused:
   * "ota_pending"` (nothing applied) unless `force`. Reply: the resulting state. */
  async setWifiPolicy(req: WifiPolicyRequest): Promise<WifiPolicy> {
    const r = await this.request(wifiPolicyMessage(req) as unknown as ClientMessage, "wifi_policy_state");
    return normalizeWifiPolicy(r as unknown as Record<string, unknown>);
  }

  // -- Kiosk mode (docs/design/kiosk-mode.md; the "kiosk" feature) --------------

  private sendHello(): void {
    const ask = this.askAddress ? { wantAddress: true } : {};
    this.send({ type: "hello", client: this.clientName, appVersion: this.appVersion, ...ask });
  }

  /** The kiosk state (send right after hello when welcome.features has "kiosk"). */
  async getKioskStatus(timeoutMs = 5000): Promise<KioskStatusMessage> {
    const r = await this.request({ type: "get_kiosk_status" } as unknown as ClientMessage, "kiosk_status", timeoutMs);
    return r as unknown as KioskStatusMessage;
  }

  /** Owner configuration (unset fields keep their value). Rejects with a
   * ServerErrorReply "kiosk_locked" unless the kiosk is disabled or this
   * connection is owner-unlocked. */
  async setKioskConfig(cfg: Omit<SetKioskConfigMessage, "type">, timeoutMs = 5000): Promise<KioskStatusMessage> {
    const msg = { type: "set_kiosk_config", ...cfg } as unknown as ClientMessage;
    return (await this.request(msg, "kiosk_status", timeoutMs)) as unknown as KioskStatusMessage;
  }

  /** A visitor presents the kiosk QR's guest pass (feature "kiosk_pass", D-715): this
   * connection may then play until it drops. Rejects with a ServerErrorReply
   * "kiosk_bad_pass" (wrong pass or generation; a 2 s lockout follows) or
   * "kiosk_pass_expired". `gen` 0 = any generation. */
  async kioskVisitorHello(pass: Uint8Array, gen: number, timeoutMs = 5000): Promise<KioskStatusMessage> {
    const msg = { type: "kiosk_visitor_hello", pass, gen: Math.max(0, Math.floor(gen)) >>> 0 } as unknown as ClientMessage;
    return (await this.request(msg, "kiosk_status", timeoutMs)) as unknown as KioskStatusMessage;
  }

  /** Owner-unlock this connection until it drops. Rejects with a ServerErrorReply
   * "kiosk_bad_secret" on a wrong secret. */
  async kioskUnlock(secret: string, timeoutMs = 5000): Promise<KioskStatusMessage> {
    const msg = { type: "kiosk_unlock", secret } as unknown as ClientMessage;
    return (await this.request(msg, "kiosk_status", timeoutMs)) as unknown as KioskStatusMessage;
  }

  // -- The mesh gateway (docs/design/mesh.md §8; net/mesh.ts) -------------------

  /** The mesh this fixture is in. Only for players advertising "mesh" (net/mesh.ts
   * deviceHasMesh); others reject with an error ("unsupported", or "bad_message" on firmware
   * older than the mesh arms). On a dev
   * mesh this also opens the gateway session for this connection. */
  async getMesh(timeoutMs = 5000): Promise<MeshStateInfo> {
    const r = (await this.meshRequest({ type: "get_mesh" } as unknown as ClientMessage, timeoutMs)) as unknown as MeshInfoMessage;
    this.meshState_ = r.state ?? {};
    return this.meshState_;
  }

  /** The mesh with its topology (the mesh map): every member's room pose, hops and radio
   * neighbours, and this fixture's own; read in as many pages as the mesh needs. Older
   * firmware answers a plain state (no topology fields). */
  async getMeshTopology(timeoutMs = 5000): Promise<MeshStateInfo> {
    const s = await readMeshTopology(async (from) => {
      const r = (await this.meshRequest(meshTopologyRequest(from), timeoutMs)) as unknown as MeshInfoMessage;
      return r.state ?? {};
    });
    this.meshState_ = s;
    return s;
  }

  /** Membership and administration (mesh M7): provision this fixture into a mesh, unlock
   * it as the gateway with the admin's grant, admit, revoke, leave. Resolves with the
   * fixture's answer (check it with net/mesh.ts meshAdminError). */
  async meshAdmin(op: MeshAdminOp, timeoutMs = 8000): Promise<MeshAdminResultInfo> {
    const r = (await this.meshRequest(meshAdminMessage(op), timeoutMs)) as unknown as MeshInfoMessage;
    return r.admin ?? {};
  }

  /** A request answered by a `mesh` reply (get_mesh, its topology pages, mesh_admin). The
   * reply carries no request id, so one is in flight at a time, and these take turns: a
   * second one waits for the first to settle (reply, error or timeout) instead of being
   * refused unsent. The Mesh section polls get_mesh every 3 s; a Remove, Admit, Join or
   * mode switch confirmed while that poll waited for its answer used to fail with
   * "request already pending for mesh" and never reach the fixture (mesh_app_e2e's
   * eject, train 1225-409). Each request's own timeout starts when it is sent. */
  private meshRequest(msg: ClientMessage, timeoutMs: number): Promise<ServerMessage> {
    const go = () => this.request(msg, "mesh", timeoutMs);
    // With none in flight it goes now (synchronously, as before); else after the last one.
    const run = this.meshQueued === 0 ? go() : this.meshLane.then(go);
    this.meshQueued++;
    const settled = (): void => {
      this.meshQueued--;
    };
    this.meshLane = run.then(settled, settled);
    return run;
  }

  /** The number of a new mesh command, from the clock so two apps rarely share one. */
  private nextMeshOp(): number {
    return meshOpId(Date.now(), this.meshOps_++);
  }

  /** Relay one ClientMessage to this fixture's mesh (mesh_send, want_reply; the agent's
   * mesh_send tool): `inner` must be on the relay allow-list (net/mesh.ts MESH_RELAY_TYPES)
   * and fit one mesh packet. Resolves with the MeshResult the gateway pushes once its
   * members answered (or its refusal); rejects on a timeout. The gateway also applies it
   * itself unless `skipGateway`. Needs this connection unlocked on a mesh with an admin key
   * (net/meshAdmin.ts unlockFixture). */
  async meshSend(
    inner: ClientMessage,
    opts: { nodes?: number[]; group?: number; skipGateway?: boolean; leadMs?: number; timeoutMs?: number } = {},
  ): Promise<MeshResultInfo> {
    // A loop started or stopped while an effect is on its way would be overtaken by it.
    if ((inner.type as string) === "loop_control") return this.lane.run({ decks: [0, 1], send: () => this.meshSendNow(inner, opts) });
    return this.meshSendNow(inner, opts);
  }

  private async meshSendNow(
    inner: ClientMessage,
    opts: { nodes?: number[]; group?: number; skipGateway?: boolean; leadMs?: number; timeoutMs?: number },
  ): Promise<MeshResultInfo> {
    if (this.gatewayless()) throw this.noGatewayRefusal();
    const bytes = encodeClient(inner);
    const opId = this.nextMeshOp();
    this.resend.sent(inner, opts.nodes?.length ? opts.nodes : "all", !opts.skipGateway);
    this.resend.collect(opId, opts.timeoutMs ?? MESH_REPLY_MS);
    const wait = (opts.timeoutMs ?? 2000) + 3000;
    const wire = {
      type: "mesh_send",
      opId,
      targets: {
        ...(opts.nodes?.length ? { nodes: opts.nodes } : {}),
        ...(opts.group ? { group: opts.group } : {}),
        ...(opts.skipGateway ? { skipGateway: true } : {}),
      },
      inner: bytes,
      wantReply: true,
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
      ...(opts.leadMs ? { leadMs: opts.leadMs } : {}),
    } as unknown as ClientMessage;
    return new Promise<MeshResultInfo>((resolve, reject) => {
      this.meshAwaitedOps.add(opId);
      const t = setTimeout(() => {
        off();
        endLong?.();
        reject(new Error(`no mesh result for op ${opId} in ${wait} ms`));
      }, wait);
      let endLong: (() => void) | null = null;
      const unsubscribe = this.onMeshResult((r) => {
        if ((r.opId ?? 0) >>> 0 !== opId && meshResultError(r) === null) return;
        if (opts.skipGateway && isMeshReceipt(r)) return;
        clearTimeout(t);
        off();
        endLong?.();
        resolve(r);
      });
      const off = (): void => {
        this.meshAwaitedOps.delete(opId);
        unsubscribe();
      };
      // A mesh forward: long work for the reply watchdog, until its own deadline.
      this.sendingLong = true;
      let sent: boolean;
      try {
        sent = this.send(wire);
      } finally {
        this.sendingLong = false;
      }
      if (!sent) {
        clearTimeout(t);
        off();
        reject(new Error("not connected"));
        return;
      }
      endLong = this.beginLongWork(wait).end;
    });
  }

  /** The last mesh state read with {@link getMesh} (null before). */
  get meshState(): MeshStateInfo | null {
    return this.meshState_;
  }

  /** Whether live control (effect, sliders, brightness, crossfade) goes to the whole mesh
   * through this fixture. */
  get meshAll(): boolean {
    return this.meshAll_;
  }

  setMeshAll(on: boolean): void {
    this.meshAll_ = on;
    this.meshDirectUntil = 0;
    if (!on) {
      this.meshVisitor_ = false;
      this.resend.reset();
    }
  }

  /** Which other members live control reaches while a screen picks them (Show mode's
   * fixtures): every one, these mesh nodes (at most {@link MESH_TARGET_NODES_MAX}; none =
   * the connected fixture alone), or null to follow {@link meshAll} again. The connected
   * fixture always takes the change too: it passes it on, and its reply answers the app. */
  setMeshTargets(targets: "all" | readonly number[] | null): void {
    if (Array.isArray(targets) && targets.length > MESH_TARGET_NODES_MAX) {
      throw new Error(`at most ${MESH_TARGET_NODES_MAX} mesh nodes can be picked`);
    }
    this.meshTargets_ = targets;
    this.meshDirectUntil = 0;
  }

  /** The nodes live control is limited to; empty = every member. */
  get meshTargetNodes(): readonly number[] {
    return this.meshTargets_ === null || this.meshTargets_ === "all" ? [] : this.meshTargets_;
  }

  /** Live control goes to other members too, by the switch or a screen's choice. */
  private controlsMesh(): boolean {
    if (this.meshTargets_ === null) return this.meshAll_;
    return this.meshTargets_ === "all" || this.meshTargets_.length > 0;
  }

  /** A kiosk visitor's plays for the kiosk's whole group (D-720): whole-mesh control
   * through this lamp, with the visitor's extra relay types (a stored effect load, "Back to
   * the show") and the visitor's fallback (a refusal, NOT_ALLOWED included, sends the play
   * to this lamp alone). The gateway picks the group; the visitor holds no mesh session. */
  setMeshVisitor(on: boolean): void {
    this.setMeshAll(on);
    this.meshVisitor_ = on;
  }

  get meshVisitor(): boolean {
    return this.meshVisitor_;
  }

  /** The refusals after which a whole-mesh change goes to this fixture alone. */
  private meshFallbackCodes(): ReadonlySet<string> {
    return this.meshVisitor_ ? MESH_VISITOR_FALLBACK : MESH_DIRECT_FALLBACK;
  }

  /** Hear when a whole-mesh change went to the connected fixture alone because the gateway
   * refused it (`code`: the MeshSendError name, one of MESH_DIRECT_FALLBACK). */
  onMeshFallback(fn: (code: string) => void): () => void {
    this.meshFallbackSubs.add(fn);
    return () => this.meshFallbackSubs.delete(fn);
  }

  /** Whole-mesh control on, through a fixture that can relay it, and not backing off after
   * a refusal. */
  private meshRouting(): boolean {
    return this.controlsMesh() && this.now() >= this.meshDirectUntil && !this.gatewayless();
  }

  /** The connected fixture is in a mesh but can't be its gateway (net/mesh.ts
   * deviceCanGateway, or it answered a mesh_send "unsupported"). */
  private gatewayless(): boolean {
    if (this.meshNoGateway_) return true;
    const w = this.welcome_;
    return w !== null && deviceHasMesh(w) && !deviceCanGateway(w);
  }

  /** Whether whole-mesh control is on AND reaches the other fixtures: off while the
   * connected fixture can't be the gateway (its changes then go to it alone). */
  get meshRelays(): boolean {
    return this.controlsMesh() && !this.gatewayless();
  }

  /** A whole-mesh change went to this fixture alone because it can't be the gateway: tell
   * the subscribers (the app throttles the notice). */
  private noteNoGateway(): void {
    if (!this.controlsMesh() || !this.gatewayless()) return;
    // Once per change, not per frame of it (a share found out, then sent again direct).
    const now = this.now();
    if (now - this.meshNoGatewayToldAt < 1000) return;
    this.meshNoGatewayToldAt = now;
    for (const fn of this.meshFallbackSubs) fn(MESH_NO_GATEWAY);
  }

  /** What an explicit mesh send (group writes, a module share, the agent's mesh_send) fails
   * with on a fixture that can't be the gateway. */
  private noGatewayRefusal(): MeshSendRefused {
    return new MeshSendRefused(MESH_NO_GATEWAY, `this lamp can't pass changes on to the rest of its mesh (${MESH_GATEWAY_LAMPS})`);
  }

  /** This fixture answered a mesh_send "unsupported": from now on (until the next welcome)
   * whole-mesh changes go to it alone. */
  private noGatewayFound(): void {
    this.meshNoGateway_ = true;
    this.meshNoGatewayAt = this.now();
    this.noteNoGateway();
  }

  private meshFellBack(code: string): void {
    this.meshDirectUntil = this.now() + MESH_DIRECT_BACKOFF_MS;
    for (const fn of this.meshFallbackSubs) fn(code);
  }

  /** Subscribe to pushed mesh results (a mesh_send with want_reply). */
  onMeshResult(fn: (r: MeshResultInfo) => void): () => void {
    this.meshSubs.add(fn);
    return () => this.meshSubs.delete(fn);
  }

  /** Subscribe to kiosk_status frames: replies AND the unsolicited pushes (idle
   * revert, first activity after a revert, config change). Returns an unsubscribe fn. */
  onKioskStatus(fn: (s: KioskStatusMessage) => void): () => void {
    this.kioskSubs.add(fn);
    return () => this.kioskSubs.delete(fn);
  }

  // -- Lamp power (docs/design/lamp-power.md; the "power" feature) -------------

  /** Turn the lamp on (`on`) / off, or `toggle` it. The configured ON/OFF
   * transition plays unless `instant`; `durationMs` overrides its length for
   * this change. Reply: the new power state. */
  async setPower(
    req: { on?: boolean; toggle?: boolean; instant?: boolean; durationMs?: number },
    timeoutMs = 5000,
  ): Promise<PowerState> {
    // Switched off: an effect that still waits won't start in the dark, or later.
    if (!req.on) this.lane.choose(0, 1);
    const msg = { type: "set_power", ...req } as unknown as ClientMessage;
    return flatPowerState((await this.request(msg, "power_state", timeoutMs)) as unknown as PowerStateMessage);
  }

  /** Set the lamp's wall clock (UTC at a device-clock instant) and/or its zone
   * (a POSIX TZ rule): firmware feature "wall_clock". Usually through
   * net/wallClock.ts pushWallClock, which syncs first. Reply: clock_state. */
  async setWallClock(req: Omit<SetWallClockMessage, "type">, timeoutMs = 5000): Promise<ClockState> {
    const msg = { type: "set_wall_clock", ...req } as unknown as ClientMessage;
    return flatClockState((await this.request(msg, "clock_state", timeoutMs)) as unknown as ClockStateMessage);
  }

  /** The clock's config: network time (feature "sntp": on/off, the DHCP-offered servers,
   * an override of up to 2 names or IPv4 literals, or a round now) and the hardware RTC
   * chip (feature "rtc": "auto", "off" or a chip at `rtcAddr`, 0 = its default), and the
   * location for sunrise / sunset rules (feature "schedule": 1e-4 degrees; net/schedule.ts
   * locationRequest rounds it to 0.1°). Owner only. Reply: clock_state. */
  async setClockConfig(req: Omit<SetClockConfigMessage, "type">, timeoutMs = 5000): Promise<ClockState> {
    const msg = { type: "set_clock_config", ...req } as unknown as ClientMessage;
    return flatClockState((await this.request(msg, "clock_state", timeoutMs)) as unknown as ClockStateMessage);
  }

  /** The lamp's wall clock (feature "wall_clock"). */
  async getClock(timeoutMs = 5000): Promise<ClockState> {
    const msg = { type: "get_clock" } as unknown as ClientMessage;
    return flatClockState((await this.request(msg, "clock_state", timeoutMs)) as unknown as ClockStateMessage);
  }

  /** Wall-clock schedules (feature "schedule", docs/design/schedule.md): upsert rules
   * (<= 4 per frame), replace them all, or take / release a live-show hold. */
  async setSchedule(req: Omit<SetScheduleMessage, "type">, timeoutMs = 5000): Promise<ScheduleState> {
    const msg = { type: "set_schedule", ...req } as unknown as ClientMessage;
    return flatScheduleState((await this.request(msg, "schedule_state", timeoutMs)) as unknown as ScheduleStateMessage);
  }

  /** Delete one rule (`id`) or `all`. */
  async deleteSchedule(req: Omit<DeleteScheduleMessage, "type">, timeoutMs = 5000): Promise<ScheduleState> {
    const msg = { type: "delete_schedule", ...req } as unknown as ClientMessage;
    return flatScheduleState((await this.request(msg, "schedule_state", timeoutMs)) as unknown as ScheduleStateMessage);
  }

  /** One page (4 rules) of the schedule; net/schedule.ts readSchedule reads them all. */
  async getSchedule(page = 0, timeoutMs = 5000): Promise<ScheduleState> {
    const msg = { type: "get_schedule", page } as unknown as ClientMessage;
    return flatScheduleState((await this.request(msg, "schedule_state", timeoutMs)) as unknown as ScheduleStateMessage);
  }

  /** Loops (feature "loop", docs/design/loop-mode.md; net/loop.ts): the list and the run,
   * or with `loopId` that loop and up to 8 of its entries from `entryOffset`. */
  async getLoops(loopId = 0, entryOffset = 0, timeoutMs = 5000): Promise<LoopState> {
    const msg = { type: "get_loops", ...(loopId ? { loopId } : {}), ...(entryOffset ? { entryOffset } : {}) } as unknown as ClientMessage;
    return flatLoopState((await this.request(msg, "loop_state", timeoutMs)) as unknown as LoopStateMessage);
  }

  /** Add or replace a loop, one page of entries at a time (net/loop.ts saveLoop pages it). */
  async setLoop(req: Omit<SetLoopMessage, "type">, timeoutMs = 5000): Promise<LoopState> {
    const msg = { type: "set_loop", ...req } as unknown as ClientMessage;
    return flatLoopState((await this.request(msg, "loop_state", timeoutMs)) as unknown as LoopStateMessage);
  }

  /** Delete one loop (`id`) or `all`. A running loop that is deleted stops. */
  async deleteLoop(req: Omit<DeleteLoopMessage, "type">, timeoutMs = 5000): Promise<LoopState> {
    const msg = { type: "delete_loop", ...req } as unknown as ClientMessage;
    return flatLoopState((await this.request(msg, "loop_state", timeoutMs)) as unknown as LoopStateMessage);
  }

  /** Play / stop / skip / pause / resume the loop run (net/loop.ts loopControlMessage). */
  async loopControl(req: Omit<LoopControlMessage, "type">, timeoutMs = 5000): Promise<LoopState> {
    const msg = { type: "loop_control", ...req } as unknown as ClientMessage;
    return this.lane.run({
      decks: [0, 1],
      send: async () => flatLoopState((await this.request(msg, "loop_state", timeoutMs)) as unknown as LoopStateMessage),
    });
  }

  /** Scenes (feature "mesh_scenes", net/scenes.ts): the ids this lamp keeps, the scene it
   * shows, and with `id` that scene whole. */
  async getScenes(id = "", timeoutMs = 5000): Promise<SceneState> {
    const msg = { type: "get_scenes", ...(id ? { id } : {}) } as unknown as ClientMessage;
    return flatSceneState((await this.request(msg, "scene_state", timeoutMs)) as unknown as SceneStateMessage);
  }

  /** Keep a scene on this lamp (replacing one with its id). Members get it by mesh_send. */
  async storeScene(scene: SceneDef, timeoutMs = 5000): Promise<SceneState> {
    const msg = { type: "store_scene", scene: sceneMessage(scene) } as unknown as ClientMessage;
    return flatSceneState((await this.request(msg, "scene_state", timeoutMs)) as unknown as SceneStateMessage);
  }

  async deleteScene(id: string, timeoutMs = 5000): Promise<SceneState> {
    const msg = { type: "store_scene", deleteId: id } as unknown as ClientMessage;
    return flatSceneState((await this.request(msg, "scene_state", timeoutMs)) as unknown as SceneStateMessage);
  }

  /** Show this lamp's own entry of a stored scene (from `anchorUnixMs`, mesh time; 0 = now). */
  async cueScene(sceneId: string, opts: { anchorUnixMs?: number; transitionMs?: number } = {}, timeoutMs = 5000): Promise<SceneState> {
    const msg = {
      type: "cue_scene",
      sceneId,
      ...(opts.anchorUnixMs ? { anchorUnixMs: String(Math.round(opts.anchorUnixMs)) } : {}),
      ...(opts.transitionMs ? { transitionMs: opts.transitionMs } : {}),
    } as unknown as ClientMessage;
    return flatSceneState((await this.request(msg, "scene_state", timeoutMs)) as unknown as SceneStateMessage);
  }

  /** Keep a compiled effect in the store of every fixture of this one's mesh (gateway
   * feature "mesh_store"): an effect share whose submit_effect has `store`. This fixture
   * answers as a store would (result_ready, or its error); the members' answers come back
   * as the mesh result (a full store: FAILED with code 0xb021). Needs this connection
   * unlocked on the mesh, as {@link meshSend}. */
  async meshStoreEffect(
    effectId: string,
    name: string,
    fxb: Uint8Array,
    opts: { timeoutMs?: number } = {},
  ): Promise<{ reply: ResultReadyMessage; mesh: MeshResultInfo | null }> {
    this.checkFxbFormat(fxb);
    for (const fn of this.activitySubs) fn();
    const opId = this.nextMeshOp();
    const inner = encodeClient({ type: "submit_effect", effectId, fxb, store: true, name } as unknown as ClientMessage);
    const wait = (opts.timeoutMs ?? 12_000) + 3000;
    let off: () => void = () => {};
    const result = new Promise<MeshResultInfo | null>((resolve) => {
      const t = setTimeout(() => {
        off();
        resolve(null);
      }, wait);
      off = this.onMeshResult((r) => {
        if ((r.opId ?? 0) >>> 0 !== opId) return;
        clearTimeout(t);
        off();
        resolve(r);
      });
    });
    let reply: ResultReadyMessage;
    try {
      reply = await this.sendChunked("EFFECT", meshShareMessage(inner, { opId, wantReply: true, ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}) }));
    } catch (e) {
      off();
      throw e;
    }
    return { reply, mesh: await result };
  }

  /** The lamp's power state + config. */
  async getPower(timeoutMs = 5000): Promise<PowerState> {
    const msg = { type: "get_power" } as unknown as ClientMessage;
    return flatPowerState((await this.request(msg, "power_state", timeoutMs)) as unknown as PowerStateMessage);
  }

  /** Configure boot behaviour / the ON + OFF transitions (unset fields keep
   * their value). Reply: the new power state. */
  async setPowerConfig(cfg: Omit<SetPowerConfigMessage, "type">, timeoutMs = 5000): Promise<PowerState> {
    const msg = { type: "set_power_config", ...cfg } as unknown as ClientMessage;
    return flatPowerState((await this.request(msg, "power_state", timeoutMs)) as unknown as PowerStateMessage);
  }

  /** Store a compiled effect on the device as the ON (`slot` 1) or OFF (2)
   * transition effect (SubmitEffect.power_slot). It is validated and kept, not
   * played: a transition with style EFFECT plays it. deck 1 + activate false
   * keep it harmless on firmware without the "power" feature. Reply:
   * result_ready (the new power state is pushed too). */
  async storeTransitionEffect(slot: 1 | 2, effectId: string, fxb: Uint8Array): Promise<ResultReadyMessage> {
    this.checkFxbFormat(fxb);
    for (const fn of this.activitySubs) fn();
    return this.sendChunked("EFFECT", {
      type: "submit_effect",
      effectId,
      fxb,
      activate: false,
      deck: 1,
      powerSlot: slot,
    } as unknown as ClientMessage);
  }

  /** Subscribe to power_state frames: replies AND the unsolicited pushes (a lid
   * tap, another client, a transition settling). Returns an unsubscribe fn. */
  onPowerState(fn: (s: PowerState) => void): () => void {
    this.powerSubs.add(fn);
    return () => this.powerSubs.delete(fn);
  }

  /** The motion sensor's live state (docs/design/sensor-core.md). Needs the
   * "sensors" feature. */
  async getSensors(): Promise<SensorStateMessage> {
    const r = (await this.sensorRequest({ type: "get_sensors" } as unknown as ClientMessage)) as unknown as
      Partial<SensorStateMessage>;
    return normalizeSensorState(r);
  }

  /** get_sensors / calibrate_sensors / set_sensor_mount all answer
   * sensor_state, and request() is single-flight per reply type: a poll in
   * flight made a concurrent set_sensor_mount reject ("request already
   * pending") before it was ever sent — the Calibrate IMU save was silently
   * lost that way. Queue them instead, each with a deadline so one lost reply
   * can't wedge every later sensor request. */
  private sensorRequest(msg: ClientMessage): Promise<ServerMessage> {
    const run = this.sensorChain.then(() => this.request(msg, "sensor_state", this.requestTimeoutMs));
    this.sensorChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
  private sensorChain: Promise<void> = Promise.resolve();

  /** Run a sensor calibration action. Applied by the device's sensor task at its
   * next poll: the reply is the state BEFORE it ran — poll getSensors until
   * calibrationSeq advances, then read calibrationResult. */
  async calibrateSensors(action: SensorCalibration): Promise<SensorStateMessage> {
    const actions: Record<SensorCalibration, string> = {
      gyro_bias: "ACTION_GYRO_BIAS",
      level: "ACTION_LEVEL",
      reset: "ACTION_RESET",
    };
    const r = (await this.sensorRequest({
      type: "calibrate_sensors",
      action: actions[action],
    } as unknown as ClientMessage)) as unknown as Partial<SensorStateMessage>;
    return normalizeSensorState(r);
  }

  /** Install the IMU -> map extrinsic R_fi (sensor-core.md §7; feature
   * "imu_extrinsic"). Applied at the sensor's next sample: poll getSensors
   * until calibrationSeq advances. */
  async setSensorMount(
    quat: number[],
    meta: { residualDeg: number; poses: number; yawResolved: boolean; atMs?: number },
  ): Promise<SensorStateMessage> {
    const r = (await this.sensorRequest({
      type: "set_sensor_mount",
      quat,
      residualDeg: meta.residualDeg,
      poses: meta.poses,
      yawResolved: meta.yawResolved,
      calibratedAtMs: String(meta.atMs ?? Date.now()),
    } as unknown as ClientMessage)) as unknown as Partial<SensorStateMessage>;
    return normalizeSensorState(r);
  }

  /** Store the capture profile next to the device's map (feature
   * "capture_profile"); the device drops it when a new map is uploaded. */
  async setCaptureProfile(profile: CaptureProfileFlat): Promise<CaptureProfileFlat> {
    const r = (await this.request(
      {
        type: "set_capture_profile",
        profile: { ...profile, capturedAtMs: String(profile.capturedAtMs) },
      } as unknown as ClientMessage,
      "capture_profile",
    )) as unknown as Partial<CaptureProfileFlat>;
    return normalizeProfile(r);
  }

  /** The stored map's capture profile (mapId "" = none stored). */
  async getCaptureProfile(): Promise<CaptureProfileFlat> {
    // Deadline: the Calibrate IMU screen awaits this before starting the code,
    // so a device that never answers must not leave it stuck.
    const r = (await this.request(
      { type: "get_capture_profile" } as unknown as ClientMessage,
      "capture_profile",
      this.requestTimeoutMs,
    )) as unknown as Partial<CaptureProfileFlat>;
    return normalizeProfile(r);
  }

  /** Probe the sensor I2C bus (FUG-107 "drivers" feature): ACKing addresses. */
  async scanI2c(): Promise<number[]> {
    const r = (await this.request(
      { type: "scan_i2c" } as unknown as ClientMessage,
      "i2c_scan_result",
    )) as unknown as Partial<I2cScanResultMessage>;
    return r.addresses ?? [];
  }

  /** Load a compiled sensor driver (a program with `void poll()` + `export`s);
   * its exports reach effect uniforms of the same name. `feedImu` routes an
   * MPU-6050 driver's imu_raw_* exports into the native fusion instead. Rejects with a
   * {@link RequestTimeoutError} after `timeoutMs` without an answer. */
  async submitDriver(
    fxb: Uint8Array,
    pollIntervalMs = 10,
    feedImu = false,
    timeoutMs = DRIVER_SETUP_TIMEOUT_MS,
  ): Promise<DriverStateMessage> {
    return normalizeDriverState(
      (await this.driverRequest(
        { type: "submit_driver", fxb, pollIntervalMs, feedImu } as unknown as ClientMessage,
        timeoutMs,
      )) as unknown as Partial<DriverStateMessage>,
    );
  }

  async removeDriver(timeoutMs = DRIVER_SETUP_TIMEOUT_MS): Promise<DriverStateMessage> {
    return normalizeDriverState(
      (await this.driverRequest({ type: "remove_driver" } as unknown as ClientMessage, timeoutMs)) as unknown as Partial<DriverStateMessage>,
    );
  }

  async getDriverState(timeoutMs = this.requestTimeoutMs): Promise<DriverStateMessage> {
    return normalizeDriverState(
      (await this.driverRequest({ type: "get_driver_state" } as unknown as ClientMessage, timeoutMs)) as unknown as Partial<DriverStateMessage>,
    );
  }

  /** Requests answered by a `driver_state` reply (submit, remove, get): it carries no
   * request id, so one is in flight at a time and these take turns, as meshRequest's do.
   * The Sensors page polls get_driver_state every 0.8 s; a setup tapped while a poll waited
   * for its answer used to fail with "request already pending for driver_state" and was
   * never sent. Each request's own timeout starts when it is sent. */
  private driverRequest(msg: ClientMessage, timeoutMs: number): Promise<ServerMessage> {
    const go = () => this.request(msg, "driver_state", timeoutMs);
    const run = this.driverQueued === 0 ? go() : this.driverLane.then(go);
    this.driverQueued++;
    const settled = (): void => {
      this.driverQueued--;
    };
    this.driverLane = run.then(settled, settled);
    return run;
  }

  /** Whether a driver_state request is in flight or waiting its turn (a poller skips its
   * tick then, so polls don't queue up behind a setup). */
  get driverBusy(): boolean {
    return this.driverQueued > 0;
  }

  /** Place this fixture in a shared room frame (or clear it); resolves with the
   * echoing welcome. Needs the "fixture_pose" feature. */
  async setFixturePose(
    pose: FixturePoseFlat | null,
    commit?: boolean,
  ): Promise<Record<string, unknown>> {
    const msg: Record<string, unknown> = { type: "set_fixture_pose" };
    if (pose) msg.pose = pose;
    else msg.clear = true;
    if (commit !== undefined) msg.commit = commit;
    return (await this.request(
      msg as unknown as ClientMessage,
      "welcome",
    )) as unknown as Record<string, unknown>;
  }

  /** Align effect time to `epochMs` in the device's clock (null clears). Needs
   * the "time_base" feature. */
  async setTimeBase(epochMs: number | null): Promise<Record<string, unknown>> {
    const msg =
      epochMs === null
        ? { type: "set_time_base", epochMs: 0, clear: true }
        : { type: "set_time_base", epochMs };
    return (await this.request(
      msg as unknown as ClientMessage,
      "welcome",
    )) as unknown as Record<string, unknown>;
  }

  async getColorCorrection(): Promise<ColorCorrectionStateMessage> {
    return (await this.request(
      { type: "get_color_correction" } as unknown as ClientMessage,
      "color_correction_state",
    )) as unknown as ColorCorrectionStateMessage;
  }

  /** Paint a static color-block pattern on a channel (proto SetCountingPattern):
   * each block lights [start, start+count) — relative to THAT channel's strip
   * start — a solid [r,g,b] in [0,1]; everything else (incl. the other
   * channels) is off. Used by the Hardware Setup color-order test to drive three R/G/B
   * segments. Reply: counting_state. Pass empty `blocks` to clear.
   *
   * `colorOrder` (a permutation of "RGB") drives the probe through its OWN wire
   * order, independent of the channel's committed color order — so the color-
   * order test previews a candidate (or drives raw with "RGB") without mutating
   * the persisted config. Omit -> identity "RGB" (raw wire bytes).
   *
   * At most MAX_COUNTING_BLOCKS blocks: more rejects with
   * TooManyCountingBlocksError before sending (and the player refuses them with
   * a bad_message error, the current pattern untouched). */
  async setCountingPattern(
    blocks: ColorBlock[],
    channel?: number,
    colorOrder?: ColorOrder,
  ): Promise<ServerMessage> {
    if (blocks.length > MAX_COUNTING_BLOCKS) throw new TooManyCountingBlocksError(blocks.length);
    const msg: Record<string, unknown> = { type: "set_counting_pattern", blocks };
    if (channel !== undefined) msg.channel = channel;
    if (colorOrder !== undefined) msg.colorOrder = colorOrder;
    const reply = await this.request(msg as unknown as ClientMessage, "counting_state");
    this.setLit(blocks.length > 0 ? "test" : null);
    return reply;
  }

  /** What this client has running on the lamp's LEDs: a capture, an LED test, or null. It
   * outlives a dropped socket (the lamp keeps it lit), until it is stopped. */
  get litPattern(): LitPattern | null {
    return this.lit?.kind ?? null;
  }

  private setLit(kind: LitPattern | null): void {
    this.lit = kind === null ? null : { kind, at: this.now() };
    if (kind === null) this.litTimer = null;
    else if (this.litTimer === null) this.armLitKeepalive();
  }

  /** A lamp hands a session whose client sent nothing for 30 min to the next client that
   * asks, even with its pattern lit (firmware session_takeover.h: the page was left open). A
   * capture sends nothing by itself on a lamp that doesn't solve, so say something now and
   * then: any capture on a visible page, an LED test while somebody is still at it. */
  private armLitKeepalive(): void {
    const token = {};
    this.litTimer = token;
    this.schedule(() => {
      if (this.litTimer !== token || this.lit === null) return;
      if (this.closed) {
        this.litTimer = null;
        return;
      }
      const inUse = this.lit.kind === "mapping" || this.now() - this.lit.at < LED_TEST_IN_USE_MS;
      if (inUse && this.isConnected && !this.pageHidden()) void this.getStatus().catch(() => undefined);
      this.armLitKeepalive();
    }, LIT_KEEPALIVE_MS);
  }

  /** Stream a video frame into a loaded effect's 2D texture. Build the message
   * with the textureCodec (quantize + optional XOR-delta + RLE); fire-and-forget
   * so a high frame rate isn't gated on a round trip. Returns false if the
   * socket isn't open (the frame is dropped — video is lossy by nature). */
  setTexture(msg: SetTextureMessage): boolean {
    return this.send(msg as unknown as ClientMessage);
  }

  /** Fetch an effect's uniform manifest + current live values for UI
   * hydration. Omit `effectId` for the active effect. `deck` (FUG-110) targets
   * deck A (0, default) or B (1). Without `timeoutMs` the usual request deadline
   * applies. An effect with too many controls for the lamp's firmware comes back
   * with its id, no controls and `unavailable` set (net/uniformsGate.ts). */
  async getEffectUniforms(effectId?: string, deck = 0, timeoutMs = 0): Promise<EffectUniformsMessage> {
    const w = this.welcome_;
    const gate = new UniformsGate(this.url, `${w?.fwVersion ?? ""}|${w?.fwGitCommit ?? ""}`, deck);
    const wait = timeoutMs > 0 ? timeoutMs : this.requestTimeoutMs;
    const unavailable = (id: string, fxbBytes = 0): EffectUniformsMessage =>
      ({ type: "effect_uniforms", effectId: id, manifest: new Uint8Array(), current: [], deck, unavailable: { fxbBytes } });
    const suspicious = gate.suspicious;
    const running = suspicious ? await this.runningEffect(deck, wait) : null;
    // Another effect, asked for by name: nothing is known about that one.
    const other = effectId !== undefined && running !== null && effectId !== running.effectId;
    if (!other && gate.blocks(running)) return unavailable(running?.effectId ?? gate.effectId, running?.fxbBytes);
    const askedAt = this.now();
    try {
      const r = (await this.request(
        {
          type: "get_effect_uniforms",
          ...(effectId !== undefined ? { effectId } : {}),
          deck,
        } as unknown as ClientMessage,
        "effect_uniforms",
        wait,
      )) as unknown as EffectUniformsMessage;
      if (!other) gate.clear();
      return r;
    } catch (e) {
      if (other) throw e;
      if (e instanceof ServerErrorReply) {
        if (e.code !== "too_large") throw e;
        const now = running ?? (await this.runningEffect(deck, wait));
        gate.block(now);
        return unavailable(now?.effectId ?? effectId ?? "", now?.fxbBytes);
      }
      if (e instanceof RequestTimeoutError) {
        if (!this.url.startsWith("ble:")) throw e;
        // Bluetooth delivers in order: if a later question is answered and this one still
        // isn't, no answer to it is coming.
        const late: { reply: EffectUniformsMessage | null } = { reply: null };
        const waiter = {
          resolve: (m: ServerMessage) => {
            late.reply = m as unknown as EffectUniformsMessage;
          },
          reject: () => undefined,
        };
        if (this.waiters.has("effect_uniforms")) throw e;
        this.waiters.set("effect_uniforms", waiter);
        let now: RunningEffect | null;
        try {
          now = await this.runningEffect(deck, wait);
        } finally {
          if (this.waiters.get("effect_uniforms") === waiter) this.waiters.delete("effect_uniforms");
        }
        if (late.reply !== null) return late.reply;
        if (now === null) throw e;
        gate.block(now);
        return unavailable(now.effectId, now.fxbBytes);
      }
      if (e instanceof SocketClosedError && this.now() - askedAt <= CLOSE_AFTER_ASK_MS) gate.closed(running);
      throw e;
    }
  }

  /** The effect loaded on `deck`, or null if the lamp can't say. */
  private async runningEffect(deck: number, timeoutMs: number): Promise<RunningEffect | null> {
    if (!(this.welcome_?.features ?? []).includes("list_effects")) return null;
    try {
      const r = (await this.request({ type: "list_effects" } as unknown as ClientMessage, "effect_list", timeoutMs)) as unknown as EffectListMessage;
      const on = (r.effects ?? []).find((x) => (x.deck ?? 0) === deck);
      return { effectId: on?.effectId ?? "", fxbBytes: on?.fxbBytes ?? 0 };
    } catch (e) {
      if (e instanceof ServerErrorReply) return null;
      throw e;
    }
  }

  /** Configure effect perf instrumentation (perf-monitoring.md). `mode` picks
   * the tier (OFF/BASIC/FULL); `intervalMs` > 0 asks the device to push
   * perf_report unsolicited (0 = poll-only). Reply: an immediate perf_report
   * for the current window. */
  async setPerf(mode: PerfMode, intervalMs = 0): Promise<PerfReportMessage> {
    return (await this.request(
      { type: "set_perf", mode, intervalMs } as unknown as ClientMessage,
      "perf_report",
    )) as unknown as PerfReportMessage;
  }

  /** Drain the perf ring + rolling-window summary now (perf-monitoring.md).
   * Reply: perf_report. Used when interval_ms == 0 (poll-only). */
  async getPerfReport(): Promise<PerfReportMessage> {
    return (await this.request(
      { type: "get_perf_report" } as unknown as ClientMessage,
      "perf_report",
    )) as unknown as PerfReportMessage;
  }

  /** FX debugger (docs/design/fx-debugger.md): pause / resume / step the FX
   * engine, or read its state (`action` = FX_DEBUG_ACTION.*). Reply: fx_debug
   * with `state`. Needs the "fx_debug" feature. */
  async fxDebugControl(
    msg: Omit<FxDebugControlMessage, "type">,
    timeoutMs = 10_000,
  ): Promise<FxDebugMessage> {
    return (await this.request(
      { type: "fx_debug_control", ...msg } as unknown as ClientMessage,
      "fx_debug",
      timeoutMs,
    )) as unknown as FxDebugMessage;
  }

  /** One window of an FX debugger snapshot section. Reply: fx_debug with `chunk`. */
  async getFxSnapshot(
    msg: Omit<GetFxSnapshotMessage, "type">,
    timeoutMs = 10_000,
  ): Promise<FxDebugMessage> {
    return (await this.request(
      { type: "get_fx_snapshot", ...msg } as unknown as ClientMessage,
      "fx_debug",
      timeoutMs,
    )) as unknown as FxDebugMessage;
  }

  /** Re-run one LED of a paused frame with its VM locals. Reply: fx_debug with `led`. */
  async debugFxLed(msg: Omit<DebugFxLedMessage, "type">, timeoutMs = 10_000): Promise<FxDebugMessage> {
    return (await this.request(
      { type: "debug_fx_led", ...msg } as unknown as ClientMessage,
      "fx_debug",
      timeoutMs,
    )) as unknown as FxDebugMessage;
  }

  /** Subscribe to perf_report frames — both replies and unsolicited pushes.
   * Returns an unsubscribe fn. The perf panel drives its live graph from here. */
  onPerfReport(fn: (r: PerfReportMessage) => void): () => void {
    this.perfSubs.add(fn);
    return () => this.perfSubs.delete(fn);
  }

  /** Override the effect framerate (FUG-82; the "fps" feature). `targetFps` 0
   * returns to autoscale, any other value pins that rate (snapped to the 5-fps
   * ladder). An effect that can't hold the rate keeps running, slower (fps_state
   * `lagging`); the player never parks it. Reply: the adopted fps_state. */
  async setFps(targetFps: number): Promise<FpsStateMessage> {
    const r = await this.request({ type: "set_fps", targetFps } as unknown as ClientMessage, "fps_state");
    return flatFpsState(r as unknown as Partial<FpsStateMessage>);
  }

  /** Subscribe to fps_state frames: set_fps replies and the unsolicited
   * `lagging` change push. Returns an unsubscribe fn. */
  onFpsState(fn: (s: FpsStateMessage) => void): () => void {
    this.fpsSubs.add(fn);
    return () => this.fpsSubs.delete(fn);
  }

  /** Subscribe to visitor activity sent on this client (effect deploys, uniform
   * and brightness changes) — the kiosk idle timer restarts on each. */
  onActivity(fn: () => void): () => void {
    this.activitySubs.add(fn);
    return () => this.activitySubs.delete(fn);
  }

  /** Pull the player's stored map+topology (and LED groups, firmware "led_groups")
   * back off the device — streamed in chunks and decoded as a MappingBundle.
   * `groupsHash` is the device's hash of its stored groups (0 = none): use it, never
   * a hash recomputed from the decoded groups. Rejects if the player has nothing
   * stored (server error `no_map`). `onProgress(done, total)` tracks assembly. */
  async pullStoredMap(
    onProgress?: (done: number, total: number) => void,
    chunkLen = 1024,
  ): Promise<PulledMappingBundle> {
    let assembled = new Uint8Array(0);
    let total = 0;
    let groupsHash: number | undefined;
    for (;;) {
      const reply = (await this.request(
        { type: "get_stored_map", offset: assembled.length, maxLen: chunkLen },
        "stored_map_chunk",
      )) as StoredMapChunkMessage;
      total = reply.totalLen;
      groupsHash ??= reply.groupsHash ?? 0;
      const data = b64ToBytes(reply.data);
      if (data.length === 0) break;
      const next = new Uint8Array(assembled.length + data.length);
      next.set(assembled);
      next.set(data, assembled.length);
      assembled = next;
      onProgress?.(assembled.length, total);
      if (assembled.length >= total) break;
    }
    if (total === 0 || assembled.length === 0) throw new Error("device has no stored map");
    return { ...decodeMappingBundle(assembled), groupsHash: groupsHash ?? 0 };
  }

  /** Read just the first `peekLen` bytes of the player's stored bundle: one small
   * get_stored_map window, enough for the map header (map_id, led_count; see
   * store/deviceMap.ts parseBundleHeader) plus the whole bundle's size, without
   * pulling every LED. Rejects with a {@link ServerErrorReply} (`no_map`, or
   * `unsupported` on a player without the dump) like {@link pullStoredMap}. */
  async peekStoredMap(
    peekLen = 192,
    timeoutMs = 8000,
  ): Promise<{ totalLen: number; hasTopology: boolean; prefix: Uint8Array; hasGroups: boolean; groupsHash: number }> {
    const reply = (await this.request(
      { type: "get_stored_map", offset: 0, maxLen: peekLen },
      "stored_map_chunk",
      timeoutMs,
    )) as StoredMapChunkMessage;
    return {
      totalLen: reply.totalLen,
      hasTopology: reply.hasTopology,
      prefix: b64ToBytes(reply.data),
      hasGroups: reply.hasGroups ?? false,
      groupsHash: reply.groupsHash ?? 0,
    };
  }

  /** Host solver-benchmark score from welcome (ms); null while measuring. */
  get hostSolverBenchMs(): number | null {
    return this.welcome_?.solverBenchMs ?? null;
  }

  async getStatus(): Promise<StatusMessage> {
    return (await this.request({ type: "get_status" }, "status")) as StatusMessage;
  }

  async getPattern(): Promise<PatternStateMessage> {
    return (await this.request({ type: "get_pattern" }, "pattern_state")) as PatternStateMessage;
  }

  /** Drain the player's rendered-frame timing log (monotonic-clock time of
   * each mapping-pattern frame it pushed to the LEDs). Polled while tracing so
   * the samples can be forwarded to the trace server for stutter diagnosis. */
  async getFrameTiming(): Promise<FrameTimingMessage> {
    return (await this.request(
      { type: "get_frame_timing" },
      "frame_timing",
    )) as FrameTimingMessage;
  }

  /** Poll the continuous solver for the latest interim reconstruction. */
  async getLiveMap(): Promise<LiveMapMessage> {
    return (await this.request({ type: "get_live_map" }, "live_map")) as LiveMapMessage;
  }

  /** Poll the FINAL solve's progress while stopMapping() is pending. */
  async getSolveStatus(): Promise<SolveStatusMessage> {
    return (await this.request({ type: "get_solve_status" }, "solve_status")) as SolveStatusMessage;
  }

  /** Queue a detection batch; delivered now or after reconnect. */
  sendDetections(batch: DetectionRecord[]): void {
    if (batch.length === 0) return;
    this.pendingBatches.push(batch);
    this.flushBatches();
  }

  get pendingBatchCount(): number {
    return this.pendingBatches.length;
  }

  /** Code params for the capture: from mapping_started if running, else welcome. */
  get codeParams(): CodeParams | null {
    return this.welcome_?.codeParams ?? null;
  }

  // -- internals ----------------------------------------------------------

  private parse(data: unknown): ServerMessage | null {
    // Binary protobuf frames (proto-comms). Anything else is not our wire.
    try {
      if (data instanceof ArrayBuffer) return decodeServer(new Uint8Array(data));
      if (data instanceof Uint8Array) return decodeServer(data);
      return null;
    } catch {
      return null;
    }
  }

  /** Put an already encoded message on the wire (the bridge passing an app's on). */
  sendFrame(frame: Uint8Array): boolean {
    if (!this.isConnected) return false;
    try {
      this.sock!.send(frame);
      this.bytesQueued += frame.length;
      return true;
    } catch {
      return false;
    }
  }

  private send(msg: ClientMessage): boolean {
    if (this.sock === null || this.sock.readyState !== SOCKET_OPEN) return false;
    try {
      // Whole-mesh control: relayable messages go through this fixture to every member; the
      // reply is still this fixture's own (net/mesh.ts). One too big for a mesh packet (an
      // effect program) goes here directly and to the others through mesh effect sharing.
      const extra = this.meshVisitor_ ? MESH_VISITOR_EXTRA_TYPES : undefined;
      const route = this.meshRouting() ? meshRoute(msg, encodeClient, extra, this.meshTargetNodes) : ({ kind: "direct" } as const);
      // Whole-mesh control on a fixture that can't relay it: this fixture alone, and say so.
      if (route.kind === "direct" && this.controlsMesh() && (MESH_RELAY_TYPES.has(msg.type as string) || !!extra?.has(msg.type as string))) {
        this.noteNoGateway();
      }
      if (route.kind !== "wrap") {
        this.resend.sent(msg, route.kind === "direct" ? [] : this.meshTargetNodes.length > 0 ? this.meshTargetNodes : "all");
      }
      if (this.sendingFor !== null) this.resend.asks(this.sendingFor, (msg as unknown as { effectId?: string }).effectId !== undefined && this.sendingFor === "effect_uniforms");
      if (route.kind !== "direct") this.noteRecent(msg);
      else if ((msg.type as string) === "mesh_send") this.directMeshAwaits = this.sendingFor;
      const bytes = encodeClient(route.kind === "wrap" ? this.tagMeshSend(route.wire, msg) : msg);
      if (this.sock.nextReply !== undefined) this.sock.nextReply = this.sendingFor;
      this.sock.send(bytes);
      this.bytesQueued += bytes.length;
      this.noteSent(msg.type as string);
      // A lamp that can't name its running effect: this may start another one.
      if (EFFECT_CHANGE_TYPES.has(msg.type as string) && !(this.welcome_?.features ?? []).includes("list_effects")) forgetUniforms(this.url);
      this.noteAwaitingReply(msg.type as string);
      if (route.kind === "large") meshLargeSender()?.share(this, msg, route.inner);
      if (KIOSK_ACTIVITY_TYPES.has(msg.type as string)) for (const fn of this.activitySubs) fn();
      return true;
    } catch {
      return false;
    }
  }

  /** Remember what was sent last, for the close record (see sentLog). */
  private noteSent(type: string): void {
    this.sentLog.push({ type, at: this.now() });
    if (this.sentLog.length > RECENT_SENDS * 2) this.sentLog.splice(0, this.sentLog.length - RECENT_SENDS);
  }

  /** Remember a whole-mesh send for a moment (see {@link meshRecent}). */
  private noteRecent(msg: ClientMessage): void {
    const now = this.now();
    this.meshRecent.push({ msg, at: now });
    while (this.meshRecent.length > MESH_SENT_KEEP || (this.meshRecent.length > 0 && now - this.meshRecent[0]!.at > MESH_NO_GATEWAY_WINDOW_MS)) {
      this.meshRecent.shift();
    }
  }

  /** Give a wrapped message an op id of this client's (the gateway answers a refusal with
   * it) and remember what it carried. */
  private tagMeshSend(wire: ClientMessage, msg: ClientMessage): ClientMessage {
    this.meshOp = (this.meshOp % 0x3fff_ffff) + 1; // below the gateway's own ids (0x4000_0000+)
    this.meshSent.set(this.meshOp, { msg, awaits: this.sendingFor });
    if (this.meshSent.size > MESH_SENT_KEEP) this.meshSent.delete(this.meshSent.keys().next().value!);
    const to = this.meshTargetNodes.length > 0 ? this.meshTargetNodes : "all";
    this.resend.sent(msg, to);
    if (this.sendingFor === null) this.resend.unawaited(this.meshOp, msg, to);
    // (A kiosk visitor can't pick lamps: the gateway does.)
    if ((wire as unknown as { wantReply?: boolean }).wantReply && !this.meshVisitor_) this.resend.awaits(this.meshOp, msg);
    return { ...(wire as unknown as Record<string, unknown>), opId: this.meshOp } as unknown as ClientMessage;
  }

  /** Read what this lamp has now for what `msg` sets (net/meshResend.ts sees the answer). */
  private async askWhatItHas(msg: ClientMessage): Promise<void> {
    const { type, deck } = msg as unknown as { type: string; deck?: number };
    if (type === "set_brightness" || type === "set_crossfade") {
      await this.fxDebugControl({ action: FX_DEBUG_ACTION.status }, MESH_REPLY_MS);
      return;
    }
    if (type !== "set_uniforms" && (this.welcome_?.features ?? []).includes("list_effects")) {
      // Which effect runs: a small answer, also for one with more controls than the lamp can send.
      this.resend.asks("effect_uniforms");
      const r = (await this.request({ type: "list_effects" } as unknown as ClientMessage, "effect_list", MESH_REPLY_MS)) as unknown as EffectListMessage;
      const on = (r.effects ?? []).find((x) => (x.deck ?? 0) === (deck ?? 0) && x.active);
      this.resend.saw({ type: "effect_uniforms", deck: deck ?? 0, effectId: on?.effectId ?? "" } as { type: string });
      return;
    }
    try {
      const r = await this.getEffectUniforms(undefined, deck ?? 0, MESH_REPLY_MS);
      if (r.unavailable) throw new Error("the lamp can't say what its controls are set to");
    } catch (e) {
      if (!(e instanceof ServerErrorReply) || e.code !== "no_effect") throw e;
      this.resend.saw({ type: "effect_uniforms", deck: deck ?? 0 } as { type: string });
    }
  }

  /** Send a refused `msg` as a new change, to the lamps it was for whatever the screen has
   * picked since (net/meshResend.ts). */
  private sendAgain(msg: ClientMessage, to: MeshTo): number | null {
    const before = this.meshOp;
    const picked = this.meshTargets_;
    this.meshTargets_ = to;
    try {
      return this.isConnected && this.send(msg) && this.meshOp !== before ? this.meshOp : null;
    } finally {
      this.meshTargets_ = picked;
    }
  }

  /** Send `msg` once more, to these other lamps only (net/meshResend.ts). */
  private repeatOnMesh(msg: ClientMessage, nodes: number[]): number | null {
    if (this.sock?.readyState !== SOCKET_OPEN || this.gatewayless()) return null;
    // A scheduled change's moment has passed: it gets a new one, as any change.
    const { applyAtMs: _past, ...now } = msg as unknown as Record<string, unknown>;
    const wire = wrapForMesh(now as unknown as ClientMessage, encodeClient, undefined, nodes);
    if (!wire) return null;
    this.meshOp = (this.meshOp % 0x3fff_ffff) + 1;
    try {
      const bytes = encodeClient({ ...wire, opId: this.meshOp, targets: { nodes, skipGateway: true } } as unknown as ClientMessage);
      this.sock.send(bytes);
      this.bytesQueued += bytes.length;
      this.noteSent("mesh_send");
      return this.meshOp;
    } catch {
      return null;
    }
  }

  private flushBatches(): void {
    while (this.pendingBatches.length > 0 && this.isConnected) {
      const batch = this.pendingBatches[0]!;
      if (!this.send({ type: "detections", batch })) return;
      this.pendingBatches.shift();
    }
  }

  private dispatch(msg: ServerMessage): void {
    // The live-control channel paces on acks + legacy replies (consumes only acks).
    if (this.live.onServerMessage(msg as unknown as { type: string } & Record<string, unknown>)) return;
    this.resend.saw(msg);
    if (msg.type === "time_sync_pong") {
      const w = this.pingWaiters.get(msg.t0);
      if (w) {
        this.pingWaiters.delete(msg.t0);
        w.resolve(msg);
      }
      return;
    }
    if ((msg.type as string) === "perf_report") {
      // Fan out to subscribers (live panel) first, then resolve any pending
      // set_perf/get_perf_report waiter — the same frame satisfies both.
      const report = msg as unknown as PerfReportMessage;
      if ((report.currentFps ?? 0) > 0) this.renderFps_ = report.currentFps!;
      for (const fn of this.perfSubs) fn(report);
      const pw = this.waiters.get("perf_report");
      if (pw) {
        this.waiters.delete("perf_report");
        pw.resolve(msg);
      }
      return;
    }
    if ((msg.type as string) === "fps_state") {
      // Subscribers (live readout + the abort notice) first, then any pending
      // set_fps waiter — one frame satisfies both (FUG-82).
      const state = flatFpsState(msg as unknown as Partial<FpsStateMessage>);
      if (state.currentFps > 0) this.renderFps_ = state.currentFps;
      for (const fn of this.fpsSubs) fn(state);
      const fw = this.waiters.get("fps_state");
      if (fw) {
        this.waiters.delete("fps_state");
        fw.resolve(msg);
      }
      return;
    }
    if ((msg.type as string) === "mesh") {
      const info = msg as unknown as MeshInfoMessage;
      if (info.result) {
        if (this.resend.onResult(info.result)) return;
        this.lane.onResult(info.result);
        const err = meshResultError(info.result);
        const code = meshResultCode(info.result);
        const op = (info.result.opId ?? 0) >>> 0;
        const tagged = op ? this.meshSent.get(op) : undefined;
        const sent = tagged?.msg;
        if (tagged && err !== null) this.meshSent.delete(op);
        // A whole-mesh change the gateway refused without applying it anywhere, for a reason
        // that leaves this fixture reachable (alone in its mesh, or no session): send it here
        // directly. Its own reply then answers whoever waits for it; the user is told.
        if (sent && code !== null && this.meshFallbackCodes().has(code) && this.sock?.readyState === SOCKET_OPEN) {
          try {
            this.sock.send(encodeClient(sent));
            this.meshFellBack(code);
            return;
          } catch {
            /* the socket went: fall through to the error */
          }
        }
        // A mesh_send the gateway refused: the waiter for its inner's reply gets the error,
        // and only that one. A refused fire-and-forget send (a slider batch: nothing awaits
        // it) must not fail an unrelated request in flight (a brightness, an OTA status
        // poll, a uniforms read): that used to reject whichever waiter came first, and a
        // refused slider move then failed, e.g., the update's get_ota_status, whose failure
        // drops the socket. Unknown ops (sent before a reconnect) fail nothing either.
        if (code === "MESH_SEND_BUSY" && this.resend.busy(op, err ?? code)) {
          for (const fn of this.meshSubs) fn(info.result);
          return;
        }
        if (err !== null && code !== null) {
          const awaits = tagged ? tagged.awaits : this.directMeshAwaits;
          const pending = awaits !== null ? this.waiters.get(awaits) : undefined;
          if (awaits !== null && pending) {
            this.waiters.delete(awaits);
            pending.reject(new MeshSendRefused(code, err));
            return;
          }
          if (!this.meshAwaitedOps.has(op)) this.events.onServerError?.("mesh", err);
        }
        for (const fn of this.meshSubs) fn(info.result);
        // Never the answer to a get_mesh or mesh_admin in flight: those get a state or an
        // admin answer. Taken as one, it emptied meshState, and the next whole-mesh change
        // went to the connected fixture alone.
        return;
      }
    }
    if ((msg.type as string) === "kiosk_status") {
      // Subscribers see every kiosk_status (pushes included), then any waiter.
      for (const fn of this.kioskSubs) fn(msg as unknown as KioskStatusMessage);
    }
    if ((msg.type as string) === "ota_status" && this.otaFifo.length > 0) {
      this.otaFifo.shift()!.resolve(msg);
      return;
    }
    if ((msg.type as string) === "power_state" && this.powerSubs.size > 0) {
      // Likewise power_state: every push reaches the subscribers, then a waiter.
      const st = flatPowerState(msg as unknown as PowerStateMessage);
      for (const fn of this.powerSubs) fn(st);
    }
    if ((msg.type as string) === "chunk_ack" && this.ackFifo.length > 0) {
      const a = msg as unknown as ChunkAckMessage;
      const head = this.ackFifo.shift()!;
      if (a.uploadId !== head.uploadId || a.seq !== head.seq) {
        head.reject(new Error(`chunk_ack mismatch: got ${a.uploadId}/${a.seq}, want ${head.uploadId}/${head.seq}`));
      } else {
        head.resolve();
      }
      return;
    }
    if (msg.type === "result_ready" && this.takeLateAnswer(msg)) return;
    const w = this.waiters.get(msg.type);
    if (w) {
      this.waiters.delete(msg.type);
      w.resolve(msg);
      return;
    }
    if (msg.type === "error" && msg.code === "unsupported" && this.controlsMesh() && this.unsupportedMeshSend()) return;
    if (msg.type === "error" && this.ackFifo.length > 0) {
      // The device refused an upload window (the oldest one in flight).
      this.ackFifo.shift()!.reject(new ServerErrorReply(msg.code, msg.message));
      return;
    }
    if (msg.type === "error") {
      // An error can be the failure-reply to any single pending request
      // (e.g. stop_mapping -> reconstruction_failed). Fail the oldest waiter.
      const first = this.waiters.entries().next();
      if (!first.done) {
        const [key, waiter] = first.value;
        this.waiters.delete(key);
        waiter.reject(new ServerErrorReply(msg.code, msg.message));
        return;
      }
      // Or the answer to an ota_chunk: a P4 lamp's front end answers one its P4 couldn't take
      // in time error{busy} (relay_main.cpp). The update then resumes from the device's
      // offset at once, on the same connection, instead of waiting out the chunk's 30 s.
      const chunk = this.otaFifo.shift();
      if (chunk) {
        chunk.reject(new ServerErrorReply(msg.code, msg.message));
        return;
      }
      if (msg.code === WAITING_ERROR && this.pingWaiters.size > 0) {
        // The answer to a liveness ping: the link works, and nothing was changed.
        const [t0, ping] = this.pingWaiters.entries().next().value!;
        this.pingWaiters.delete(t0);
        ping.reject(new ServerErrorReply(msg.code, msg.message));
        return;
      }
      this.events.onServerError?.(msg.code, msg.message);
    }
  }

  /** An error{unsupported} while whole-mesh sends are in flight: the fixture can't be the
   * gateway (an ESP32-P4 lamp on firmware before "mesh_gw" answers every mesh_send so, and
   * applies nothing). The first one re-sends the recent whole-mesh changes to it alone (their
   * replies then answer whoever waits for them) and says so; the answers to the other
   * mesh_sends in flight are dropped. True if it was handled here. */
  private unsupportedMeshSend(): boolean {
    const now = this.now();
    if (this.meshSharing_ > 0) return false;
    if (this.meshNoGateway_) return now - this.meshNoGatewayAt <= MESH_NO_GATEWAY_WINDOW_MS;
    const recent = this.meshRecent.filter((r) => now - r.at <= MESH_NO_GATEWAY_WINDOW_MS);
    if (recent.length === 0 || this.sock?.readyState !== SOCKET_OPEN) return false;
    this.meshRecent = [];
    this.noGatewayFound();
    try {
      for (const r of recent) this.sock.send(encodeClient(r.msg));
    } catch {
      /* the socket went: its waiters fail with it */
    }
    return true;
  }

  // -- In-use reply watchdog (see REPLY_WATCHDOG_SILENCE_MS for the bounds and why) --

  /** Anything arrived on the current socket: the link is alive, nothing is unanswered. */
  private noteRx(): void {
    this.lastRxAt = this.now();
    this.unansweredSince = null;
    this.unansweredCount = 0;
  }

  /** A new session (welcome): start the watchdog afresh. */
  private resetWatchdog(): void {
    this.noteRx();
    this.longWork.clear();
    this.watchdogTimer = null;
    this.watchdogPinging = false;
  }

  /** send() wrote `type` on a live session: if it expects an answer, the watchdog waits for
   * one (any inbound frame will do). Long work is tracked by {@link beginLongWork} instead. */
  private noteAwaitingReply(type: string): void {
    if (!this.watchdogOn || this.welcome_ === null || this.sendingLong || NO_REPLY_TYPES.has(type)) return;
    const now = this.now();
    if (this.unansweredSince === null) this.unansweredSince = now;
    this.unansweredCount++;
    this.armWatchdog(
      this.unansweredCount >= REPLY_WATCHDOG_FRAMES
        ? Math.max(now, this.lastRxAt + REPLY_WATCHDOG_MIN_SILENCE_MS)
        : this.unansweredSince + REPLY_WATCHDOG_SILENCE_MS,
    );
  }

  /** Long work went out: it suspends the watchdog for `allowanceMs` or until the returned
   * function is called (its reply, its failure). Past its allowance, unanswered, it counts
   * as an unanswered frame like any other. It arms no check of its own: the watchdog runs
   * while the app sends (a long request alone has its own deadline, or is a caller's wait).
   * `renew` starts the allowance again (an upload that is still leaving the phone). */
  private beginLongWork(allowanceMs: number): { end: () => void; renew: () => void } {
    const sentAt = this.now();
    const w = { sentAt, until: sentAt + allowanceMs };
    this.longWork.add(w);
    return {
      end: () => void this.longWork.delete(w),
      renew: () => void (w.until = this.now() + allowanceMs),
    };
  }

  /** Make sure a check runs by `at` (this.now() time). */
  private armWatchdog(at: number): void {
    if (this.watchdogTimer !== null && this.watchdogTimer.at <= at) return;
    const token = { at };
    this.watchdogTimer = token;
    this.schedule(() => {
      if (this.watchdogTimer !== token) return;
      this.watchdogTimer = null;
      this.watchdogCheck();
    }, Math.max(0, at - this.now()));
  }

  /** Is the link suspect? Re-arms itself while frames still await an answer. */
  private watchdogCheck(): void {
    if (!this.isConnected || this.watchdogPinging) return;
    const now = this.now();
    if (this.pageHidden()) {
      // Backgrounded: the phone may suspend the socket; the foreground check covers it.
      this.unansweredSince = null;
      this.unansweredCount = 0;
      return;
    }
    // Long work in progress (or an OTA chunk awaiting its ota_status): the lamp may be
    // silent while it works. Check again when the earliest allowance ends.
    let suspendUntil = -Infinity;
    let oldest = this.unansweredSince ?? Infinity;
    let expired = 0;
    for (const w of this.longWork) {
      if (w.until > now) suspendUntil = Math.max(suspendUntil, w.until);
      // Past its allowance with nothing heard since it went out: it counts.
      else if (w.sentAt >= this.lastRxAt) {
        oldest = Math.min(oldest, w.until - REPLY_WATCHDOG_SILENCE_MS);
        expired++;
      }
    }
    if (this.otaFifo.length > 0) return; // each chunk has its own 30 s deadline
    if (suspendUntil > now) {
      this.armWatchdog(suspendUntil);
      return;
    }
    if (oldest === Infinity) return; // nothing awaits an answer
    const silentMs = now - this.lastRxAt;
    const byAge = silentMs >= REPLY_WATCHDOG_SILENCE_MS && now - oldest >= REPLY_WATCHDOG_SILENCE_MS;
    const byCount = this.unansweredCount >= REPLY_WATCHDOG_FRAMES && silentMs >= REPLY_WATCHDOG_MIN_SILENCE_MS;
    if (!byAge && !byCount) {
      this.armWatchdog(Math.max(oldest, this.lastRxAt) + REPLY_WATCHDOG_SILENCE_MS);
      return;
    }
    const frames = this.unansweredCount + expired;
    const detail = byAge
      ? `no reply to ${frames} frame${frames === 1 ? "" : "s"} in ${((now - oldest) / 1000).toFixed(1)} s`
      : `no reply to ${frames} frames in a row (${(silentMs / 1000).toFixed(1)} s silent)`;
    void this.watchdogConfirm(detail);
  }

  /** One ping before dropping a suspect link: any answer (the pong, or anything else) keeps
   * it; silence recycles the socket ("reply watchdog: ..." in the close record). */
  private async watchdogConfirm(detail: string): Promise<void> {
    const sock = this.sock;
    const rx = this.rxCount;
    this.watchdogPinging = true;
    let timedOut = false;
    try {
      await this.ping(REPLY_WATCHDOG_PING_MS);
    } catch (e) {
      timedOut = e instanceof RequestTimeoutError;
    } finally {
      if (this.sock === sock) this.watchdogPinging = false;
    }
    if (this.sock !== sock || !this.isConnected) return;
    if (!timedOut || this.rxCount !== rx || this.pageHidden()) {
      // Alive (or hidden meanwhile): keep watching whatever is still unanswered.
      if (this.unansweredSince !== null) this.armWatchdog(this.unansweredSince + REPLY_WATCHDOG_SILENCE_MS);
      return;
    }
    this.recycleStalledSocket("reply_watchdog", `${detail}, ping unanswered in ${(REPLY_WATCHDOG_PING_MS / 1000).toFixed(1)} s`);
  }

  /** The idle check of one session (see IDLE_CHECK_SILENCE_MS); it ends with its socket. */
  private armIdleCheck(sock: SocketLike, delay: number): void {
    this.schedule(() => {
      if (this.sock !== sock || !this.isConnected) return;
      const quiet = this.now() - this.lastRxAt;
      // Hidden: timers and sockets may be suspended; the foreground check covers the return.
      // Long work, or the reply watchdog's own ping: each has its own deadline.
      if (this.pageHidden() || [...this.longWork].some((w) => w.until > this.now()) || this.watchdogPinging) {
        this.armIdleCheck(sock, IDLE_CHECK_SILENCE_MS);
      } else if (quiet < IDLE_CHECK_SILENCE_MS) {
        this.armIdleCheck(sock, IDLE_CHECK_SILENCE_MS - quiet);
      } else {
        void this.checkAlive(IDLE_CHECK_PING_MS, "idle_check").then(() => this.armIdleCheck(sock, IDLE_CHECK_SILENCE_MS));
      }
    }, delay);
  }

  /**
   * Is the link still carrying anything? For when the app comes back to the foreground or
   * the network changes: a phone that slept, or roamed, can hold a socket that looks open
   * but reaches nothing (no FIN or RST ever arrived). Sliders then do nothing, silently, while
   * the app shows the lamp as connected, until TCP gives up minutes later.
   *
   * Sends one ping. Any message from the lamp within `timeoutMs` (the pong, or anything
   * else: a P4 front end may answer player_unavailable) proves the link, and so does a
   * request in flight, whose own deadline governs. Only silence recycles the socket (the
   * normal reconnect follows). Resolves true while the link is alive.
   */
  async checkAlive(
    timeoutMs = ALIVE_CHECK_TIMEOUT_MS,
    cause: "liveness_check" | "idle_check" = "liveness_check",
  ): Promise<boolean> {
    if (!this.isConnected) return false;
    if (this.waiters.size > 0 || this.otaFifo.length > 0 || this.ackFifo.length > 0) return true;
    const sock = this.sock;
    const rx = this.rxCount;
    try {
      await this.ping(timeoutMs);
      return true;
    } catch (e) {
      if (this.sock !== sock || !this.isConnected) return false;
      if (this.rxCount !== rx) return true;
      // Backgrounded, or a request went out, while the ping waited: no verdict from this one.
      if (cause === "idle_check" && (this.pageHidden() || this.waiters.size > 0 || this.otaFifo.length > 0)) return true;
      if (e instanceof RequestTimeoutError) {
        this.recycleStalledSocket(cause);
        return false;
      }
      return true;
    }
  }

  /** One time_sync_ping round trip as a liveness check (the clock is left alone):
   * resolves with the RTT (ms), rejects when the socket is down or no pong comes
   * within `timeoutMs`. */
  async ping(timeoutMs: number): Promise<number> {
    let t0 = this.now();
    while (this.pingWaiters.has(t0)) t0 += 1e-3; // a concurrent syncClock round
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.roundtripPing(t0),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new RequestTimeoutError("time_sync_pong", timeoutMs)), timeoutMs);
        }),
      ]);
      return this.now() - t0;
    } finally {
      clearTimeout(timer);
      this.pingWaiters.delete(t0);
    }
  }

  private roundtripPing(t0: number): Promise<ServerMessage> {
    return new Promise((resolve, reject) => {
      if (!this.send({ type: "time_sync_ping", t0 })) {
        reject(new Error("not connected"));
        return;
      }
      this.pingWaiters.set(t0, { resolve, reject });
    });
  }

  /** Upload a large control frame (submit_map / submit_topology) as a stream of
   * small UploadChunk windows, so no single frame makes the player's mbedtls
   * allocate a big contiguous TLS record buffer on its fragmented heap (the C6
   * OOMs its handshake/read trying to alloc a ~15 KB record for a whole map).
   *
   * We encode the full envelope once, then send it in <=CHUNK_BYTES slices. Each
   * non-final window is awaited to a chunk_ack BEFORE the next send: the await
   * lets the browser's TLS layer flush one small record per window instead of
   * re-coalescing queued writes back into one big record (which would defeat the
   * whole point). The device reassembles the identical bytes and decodes them
   * through the normal submit_map / submit_topology path on `last`.
   *
   * Small frames (<= CHUNK_BYTES) still go as a single window — one send, one
   * result_ready — so the common case keeps its single round trip. */
  private async sendChunked(
    kind: UploadKind,
    msg: ClientMessage,
  ): Promise<ResultReadyMessage> {
    // Shard anything past one window. On wss this dodges the big contiguous TLS
    // record that OOMs the C6's fragmented heap; on both transports it lets the
    // player stream the upload to flash instead of holding a whole frame in RAM.
    // A frame that already fits one window takes the ordinary single-frame path.
    const frame = encodeClient(msg);
    // A flow-controlled transport (BLE writes without response) takes bigger windows and
    // keeps several in flight: the next window is already arriving while the device
    // writes the last one to flash, instead of the link idling for every ack's round trip.
    const win = this.sock?.uploadWindow;
    const chunkBytes = win ? Math.max(win.bytes, 1) : this.chunkBytes;
    const depth = win ? Math.max(1, win.depth) : 1;
    // An effect (or its group module) that gets no answer fails; a map keeps waiting (a solve
    // may follow it).
    const effect = kind === "EFFECT" || kind === "MODULE";
    const replyMs = effect ? UPLOAD_REPLY_TIMEOUT_MS : 0;
    if (effect && this.unanswered) {
      const done = await this.settleUnanswered(frame);
      if (done) return done;
    }
    if (frame.length <= chunkBytes) {
      try {
        return (await this.request(msg, "result_ready", replyMs, effect)) as ResultReadyMessage;
      } catch (e) {
        throw effect ? this.uploadFailure(e, msg) : e;
      }
    }
    const uploadId = (this.uploadSeq = (this.uploadSeq + 1) >>> 0);
    const inFlight: Promise<void>[] = [];
    let seq = 0;
    try {
      for (let off = 0; off < frame.length; off += chunkBytes) {
        const end = Math.min(off + chunkBytes, frame.length);
        const last = end >= frame.length;
        const chunk = {
          type: "upload_chunk",
          uploadId,
          seq,
          last,
          kind,
          // A copy: encodeClient's bytes-field path base64s the payload, and a subarray
          // view would keep the whole frame's backing buffer alive.
          payload: frame.slice(off, end),
          ...(seq === 0 ? { total: frame.length } : {}),
        } as unknown as ClientMessage;
        if (depth > 1) {
          if (last) {
            await Promise.all(inFlight.splice(0)); // every window acked: the upload is whole
            return (await this.request(chunk, "result_ready", replyMs, effect)) as ResultReadyMessage;
          }
          const p = this.sendWindow(chunk, uploadId, seq);
          p.catch(() => undefined); // awaited below; never an unhandled rejection meanwhile
          inFlight.push(p);
          while (inFlight.length >= depth) await inFlight.shift();
          seq++;
          continue;
        }
        if (last) {
          return (await this.request(chunk, "result_ready", replyMs, effect)) as ResultReadyMessage;
        }
        const ack = (await this.request(chunk, "chunk_ack", replyMs, effect)) as unknown as ChunkAckMessage;
        if (ack.uploadId !== uploadId || ack.seq !== seq) {
          throw new Error(`chunk_ack mismatch: got ${ack.uploadId}/${ack.seq}, want ${uploadId}/${seq}`);
        }
        seq++;
      }
    } catch (e) {
      // Windows of this upload still in flight are moot now.
      const moot = this.ackFifo.filter((w) => w.uploadId === uploadId);
      this.ackFifo = this.ackFifo.filter((w) => w.uploadId !== uploadId);
      for (const w of moot) w.reject(e instanceof Error ? e : new Error(String(e)));
      throw effect ? this.uploadFailure(e, msg) : e;
    }
    // Unreachable: the loop always sends a `last` window and returns from it.
    throw new Error("chunked upload produced no final frame");
  }

  /** What a failed effect upload rejects with: words for the user when the lamp never
   * answered. The link is checked too: if the lamp is gone, not just silent, the socket is
   * recycled and the usual reconnect follows. */
  private uploadFailure(e: unknown, msg: ClientMessage): unknown {
    if (!(e instanceof RequestTimeoutError) || e instanceof UploadUnansweredError) return e;
    const m = msg as unknown as { type: string; effectId?: string };
    let answered!: (r: ResultReadyMessage) => void;
    const late = new Promise<ResultReadyMessage>((resolve) => (answered = resolve));
    this.unanswered = {
      frame: encodeClient(msg),
      id: m.type === "submit_module" ? "fxm:" : (m.effectId ?? null),
      sock: this.sock,
      late,
      answered,
    };
    void this.checkAlive();
    return new UploadUnansweredError(e.replyType, m.type === "mesh_send", late);
  }

  /** The answer to an upload already given up on? It goes there, never to the request now
   * waiting for a result_ready of its own. */
  private takeLateAnswer(msg: ServerMessage): boolean {
    const u = this.unanswered;
    if (u === null) return false;
    if (u.sock !== this.sock) {
      this.unanswered = null;
      return false;
    }
    const id = (msg as ResultReadyMessage).mapId;
    const known = u.id === "fxm:" ? id.startsWith("fxm:") : u.id !== null && id === u.id;
    if (!known && (this.waiters.has("result_ready") || (u.id !== null && id !== ""))) return false;
    this.unanswered = null;
    u.answered(msg as ResultReadyMessage);
    return true;
  }

  /** Before another upload follows one that got no answer: the lamp may still be loading that
   * one, and its answer would pass for the new upload's. It answers in order, so its reply to
   * a ping means nothing older is coming. Resolves with the late answer if it came and was for
   * the same upload (nothing to send again); rejects if the lamp still doesn't answer. */
  private async settleUnanswered(frame: Uint8Array): Promise<ResultReadyMessage | null> {
    const u = this.unanswered!;
    if (u.sock !== this.sock) {
      this.unanswered = null;
      return null;
    }
    let done: ResultReadyMessage | null = null;
    void u.late.then((r) => (done = r));
    try {
      await this.ping(UPLOAD_REPLY_TIMEOUT_MS);
    } catch (e) {
      if (!(e instanceof RequestTimeoutError)) throw e;
      if (done === null) throw new UploadUnansweredError("time_sync_pong", u.id === null, u.late);
    }
    if (this.unanswered === u) this.unanswered = null;
    const same = frame.length === u.frame.length && frame.every((b, i) => b === u.frame[i]);
    return same ? done : null;
  }

  /** Send one non-final upload window; resolves on its chunk_ack (FIFO, see ackFifo). */
  private sendWindow(chunk: ClientMessage, uploadId: number, seq: number): Promise<void> {
    return new Promise((resolve, reject) => {
      // Like the other upload windows: on a weak link one may take longer to leave than the
      // reply watchdog waits.
      this.sendingLong = true;
      let sent: boolean;
      try {
        sent = this.send(chunk);
      } finally {
        this.sendingLong = false;
      }
      if (!sent) {
        reject(new Error("not connected"));
        return;
      }
      const long = this.beginLongWork(LONG_WORK_GRACE_MS);
      const w = {
        uploadId,
        seq,
        resolve: () => {
          long.end();
          resolve();
        },
        reject: (e: Error) => {
          long.end();
          reject(e);
        },
      };
      this.ackFifo.push(w);
      this.whenStill(CHUNK_ACK_TIMEOUT_MS, () => !this.ackFifo.includes(w), long.renew, () => {
        this.ackFifo.splice(this.ackFifo.indexOf(w), 1);
        w.reject(new RequestTimeoutError("chunk_ack", CHUNK_ACK_TIMEOUT_MS));
      });
    });
  }

  /** Single-flight request keyed by the reply message type. `timeoutMs > 0` opts
   * into a deadline: if no matching reply arrives in time the promise rejects
   * with a {@link RequestTimeoutError} and the waiter is reaped — otherwise a
   * firmware that never answers (too old to know the request, or a wedged link)
   * would leave it pending forever. Callers that may legitimately take a long
   * time (map solve -> result_ready) pass no timeout and keep that behavior. With `whileStill`
   * the deadline runs only while none of the message leaves the phone (uploads). */
  private request(msg: ClientMessage, replyType: string, timeoutMs = 0, whileStill = false): Promise<ServerMessage> {
    return new Promise((resolve, reject) => {
      if (this.waiters.has(replyType)) {
        reject(new Error(`request already pending for ${replyType}`));
        return;
      }
      this.sendingFor = replyType;
      const longMs = longWorkAllowance(msg.type as string, replyType, timeoutMs);
      this.sendingLong = longMs > 0;
      let sent: boolean;
      try {
        sent = this.send(msg);
      } finally {
        this.sendingFor = null;
        this.sendingLong = false;
      }
      if (!sent) {
        reject(new Error("not connected"));
        return;
      }
      // Long work suspends the reply watchdog until it settles or its allowance passes.
      const long = longMs > 0 ? this.beginLongWork(longMs) : null;
      // Wrap resolve/reject so the first of {reply, timeout, disconnect} wins and
      // the timer firing after a resolve is a harmless no-op.
      let settled = false;
      const waiter = {
        resolve: (m: ServerMessage) => {
          if (settled) return;
          settled = true;
          long?.end();
          resolve(m);
        },
        reject: (e: Error) => {
          if (settled) return;
          settled = true;
          long?.end();
          reject(e);
        },
      };
      this.waiters.set(replyType, waiter);
      const expire = (): void => {
        // A later same-type request may have replaced our waiter; only reap ours.
        if (this.waiters.get(replyType) === waiter) this.waiters.delete(replyType);
        waiter.reject(new RequestTimeoutError(replyType, timeoutMs));
      };
      if (whileStill) this.whenStill(timeoutMs, () => settled, () => long?.renew(), expire);
      else if (timeoutMs > 0 && Number.isFinite(timeoutMs)) this.schedule(expire, timeoutMs);
    });
  }

  /** Bytes that have left the phone, as far as the transport can tell. */
  private bytesLeft(): number {
    return this.bytesQueued - (this.sock?.unsentBytes ?? this.sock?.bufferedAmount ?? 0);
  }

  /** The deadline of the message just sent: `expire` runs once none of it has left the phone
   * for `ms` (all of it gone counts as still). Later messages don't extend it. */
  private whenStill(ms: number, settled: () => boolean, moved: () => void, expire: () => void): void {
    const end = this.bytesQueued;
    let left = this.bytesLeft();
    let still = 0;
    const check = (): void => {
      if (settled()) return;
      const now = this.bytesLeft();
      if (left < end && now > left) {
        still = 0;
        moved();
      } else {
        still += UPLOAD_CHECK_MS;
      }
      left = Math.max(left, now);
      if (still >= ms) expire();
      else this.schedule(check, UPLOAD_CHECK_MS);
    };
    this.schedule(check, UPLOAD_CHECK_MS);
  }

  private failWaiters(err: Error): void {
    for (const w of this.waiters.values()) w.reject(err);
    this.waiters.clear();
    for (const w of this.otaFifo.splice(0)) w.reject(err);
    for (const w of this.ackFifo.splice(0)) w.reject(err);
    for (const w of this.pingWaiters.values()) w.reject(err);
    this.pingWaiters.clear();
  }
}

/** The device answered a request with a protocol `error` message. */
export class ServerErrorReply extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "ServerErrorReply";
  }
}

/** The gateway refused a whole-mesh send (`reason`: the MeshSendError name). */
export class MeshSendRefused extends ServerErrorReply {
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super("mesh", message);
    this.name = "MeshSendRefused";
  }
}

/** Decode a base64 string (a proto `bytes` field over the JSON-parity boundary)
 * to raw bytes. */
function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Fill a decoded SensorState's absent fields (proto3 omits defaults). */
function normalizeSensorState(r: Partial<SensorStateMessage>): SensorStateMessage {
  return {
    type: "sensor_state",
    status: r.status ?? "SENSOR_STATUS_UNSPECIFIED",
    part: r.part ?? "",
    i2cAddress: r.i2cAddress ?? 0,
    whoAmI: r.whoAmI ?? 0,
    sdaGpio: r.sdaGpio ?? -1,
    sclGpio: r.sclGpio ?? -1,
    accel: r.accel ?? [],
    gyro: r.gyro ?? [],
    quat: r.quat ?? [],
    gravity: r.gravity ?? [],
    linearAccel: r.linearAccel ?? [],
    gyroBias: r.gyroBias ?? [],
    temperatureC: r.temperatureC ?? 0,
    shake: r.shake ?? 0,
    tapCount: r.tapCount ?? 0,
    shakeCount: r.shakeCount ?? 0,
    atRest: r.atRest ?? false,
    sampleRateHz: r.sampleRateHz ?? 0,
    samples: r.samples ?? 0,
    fifoOverflows: r.fifoOverflows ?? 0,
    busErrors: r.busErrors ?? 0,
    fifo: r.fifo ?? false,
    calibrated: r.calibrated ?? false,
    accelScaleCorrected: r.accelScaleCorrected ?? false,
    fusionCycles: r.fusionCycles ?? 0,
    calibrationSeq: r.calibrationSeq ?? 0,
    calibrationResult: r.calibrationResult ?? "",
    intGpio: r.intGpio ?? -1,
    restUpImu: r.restUpImu ?? [],
    restUpSigmaDeg: r.restUpSigmaDeg ?? 0,
    restSamples: r.restSamples ?? 0,
    mountQuat: r.mountQuat ?? [],
    mountExtrinsic: r.mountExtrinsic ?? false,
    mountYawResolved: r.mountYawResolved ?? false,
    mountPoses: r.mountPoses ?? 0,
    mountResidualDeg: r.mountResidualDeg ?? 0,
    mountCalibratedAtMs: Number(r.mountCalibratedAtMs ?? 0),
  };
}

function normalizeDriverState(r: Partial<DriverStateMessage>): DriverStateMessage {
  return {
    type: "driver_state",
    running: r.running ?? false,
    pollIntervalMs: r.pollIntervalMs ?? 0,
    exports: (r.exports ?? []).map((e) => ({ name: e.name ?? "", value: e.value ?? [] })),
    lastPoll: r.lastPoll ?? "",
    polls: r.polls ?? 0,
    busErrors: r.busErrors ?? 0,
    pollCyclesMean: r.pollCyclesMean ?? 0,
    pollCyclesMax: r.pollCyclesMax ?? 0,
    pollInstrsMean: r.pollInstrsMean ?? 0,
    busOps: r.busOps ?? 0,
    heapBytes: r.heapBytes ?? 0,
    jitterUsMax: r.jitterUsMax ?? 0,
    feedImu: r.feedImu ?? false,
  };
}

function normalizeProfile(r: Partial<CaptureProfileFlat>): CaptureProfileFlat {
  return {
    mapId: r.mapId ?? "",
    diffuse: r.diffuse ?? false,
    strideSpacing: r.strideSpacing ?? 0,
    anchorDensity: r.anchorDensity ?? 0,
    symbols: r.symbols ?? 0,
    bitPeriodMs: r.bitPeriodMs ?? 0,
    brightness: r.brightness ?? 0,
    detectThreshold: r.detectThreshold ?? 0,
    downscale: r.downscale ?? 0,
    lcGain: r.lcGain ?? 0,
    capturedAtMs: Number(r.capturedAtMs ?? 0),
    exposure: r.exposure ?? 0,
  };
}

/** An ota_status reply with every field defaulted. */
function otaStatusFrom(r: Partial<OtaStatusMessage>): OtaStatusMessage {
  return {
    type: "ota_status",
    mode: r.mode ?? "MODE_UNKNOWN",
    state: r.state ?? "STATE_IDLE",
    version: r.version ?? 0,
    size: r.size ?? 0,
    offset: r.offset ?? 0,
    error: r.error ?? "",
    appVersion: r.appVersion ?? 0,
    appFwVersion: r.appFwVersion ?? "",
    loaderReason: r.loaderReason ?? "",
    lastResult: r.lastResult ?? "",
    loaderVersion: r.loaderVersion ?? 0,
    maxChunk: r.maxChunk ?? 0,
    slotSize: r.slotSize ?? 0,
    board: r.board ?? "",
  };
}
