/**
 * Demo / capture mode (FUG-103 documentation screenshots).
 *
 * Activated ONLY by a `?demo=<scenario[,scenario…]>` query flag (see
 * `ui/app/main.ts`), and lazy-imported, so it is a complete no-op in every
 * normal load and never ships in the hot path. It drives the app into the
 * hardware-dependent states a headless browser can't reach for real, so the
 * user-guide capturer (`docs/capture_user_guide.py`) can screenshot them:
 *
 *   device     — a connected controller ("Living Room") with a plausible round trip,
 *                so the device sheet shows real connection status + latency.
 *   bluetooth  — a Web Bluetooth seam so the add-device BLE button appears
 *                (instead of the "not available in this browser" note).
 *   camera     — a simulated camera frame for the mapping/capture screen.
 *   fxstub     — effect compiles answered from the declared uniforms (no
 *                compiler wasm on a static screenshot server).
 *   devmap-none / devmap-saved / devmap-unsaved — `device`, plus a stored map
 *                on it (none; one this phone already has; one it doesn't) and a
 *                running IMU, for the Maps tab's "On <device>" card.
 *   noimu      — (with `devmap-*`) the same firmware (it still advertises
 *                imu_extrinsic) on a fixture with no IMU fitted: no Calibrate IMU.
 *   imu        — (with `device`) the connected controller has a running motion
 *                sensor, no saved capture settings, and answers the capture
 *                requests, so `#/capture?calibrate=__demo__` (the first library
 *                map) renders the Calibrate-IMU screen with its controls.
 *   mesh       — (with `device`) the controller is a mesh gateway with two other
 *                fixtures meshed with it (the device sheet's Mesh section, mesh M5).
 *                Its topology (the mesh map, #/mesh/topology) places all three in the room.
 *   meshtopo   — `mesh` plus two more fixtures for the mesh map: one with no room
 *                position, two hops away, and one on older firmware (no topology).
 *   meshbridge — `mesh` plus a Splanc bridge meshing on its own radio (issue #697): the
 *                mesh map draws it as a bridge (a square with a radio mark), not a fixture.
 *   meshsim    — (with `device`) simulated closed-mesh fixtures (demo/meshSim.ts):
 *                Living Room, Kitchen, Porch Arch and Stair Rail on mesh firmware, in
 *                no mesh, so "Create a mesh" (#/mesh/new) runs end to end.
 *   meshjoinlow — with `meshsim`: Porch Arch has too many LEDs to join with room to spare,
 *                so "Create a mesh" stops on it and offers "Join anyway" with what may happen.
 *   meshadmin  — `meshsim` with Living Room, Kitchen and Porch Arch already in a mesh
 *                this app created, and Stair Rail asking to join (Admit, remove, block).
 *   meshall    — `meshadmin` without the joiner and with "Control the whole mesh" on: an
 *                effect change reports each member's answer (mesh M6 effect sharing).
 *   meshmiss   — (with `meshall`) Kitchen doesn't answer an effect change.
 *   power      — (with `device`) the lamp has a power switch.
 *   meshnearby — `meshadmin` without the joiner: Stair Rail and two unnamed fixtures are in
 *                no mesh nearby, so the Mesh section lists them with a Join button each
 *                (docs/design/mesh-discovery-invite.md; one can't join until power-cycled).
 *   meshrecheck — (with `meshnearby`) one of them was not heard lately enough to invite it,
 *                and the first invite to Stair Rail comes too late: it is checked again.
 *   meshsilent — `meshadmin` without the joiner: Porch Arch is off for the first 40 s, so "Revoke"
 *                and "Block it for good…" name it, until it is back.
 *   mesholdkey — `meshadmin` without the joiner: the connected lamp was off while the mesh
 *                changed its key and is alone on the old one; after a minute the Mesh section
 *                says so and offers to remove it. `meshrejoin`: it is still asking to get in.
 *                `meshcantjoin`: it doesn't get in; after a minute the section says so.
 *   meshp4     — (with `meshall`) the connected lamp is an ESP32-P4 on firmware that can't
 *                be the mesh's gateway (no "mesh_gw"): the Mesh section says so instead of
 *                offering "Control the whole mesh".
 *   meshjoinbridge — `meshadmin` without the joiner, plus a paired Splanc bridge in no mesh
 *                (simulated `mesh` live query): "Add bridge to mesh" (#/mesh/bridge/<id>,
 *                desk D-629) runs end to end. `meshjoinbridge-noradio`: its software has no
 *                mesh radio; `meshjoinbridge-deaf`: no fixture ever hears it.
 *   meshleds   — (with `device`) a mesh-variant lamp in no mesh with 1024 LEDs configured: too
 *                little memory to listen for a mesh (MeshState.listen), so the Mesh section
 *                and Device information say so and what to do.
 *   safestart  — (with `device`) a lamp that kept crashing with its saved settings and started
 *                with safe ones (Welcome.safe_start): why, what is off, the way to the setting.
 *   bootwait   — (with `device`) a P4 lamp that couldn't start normally and only takes an update.
 *   trackeroff — (with `device`) a P4 lamp without memory for its tracker (feature "tracker_off").
 *   chipdue    — (with `device`) a P4 lamp about to update its Wi-Fi chip by itself; `chipstale`:
 *                it couldn't; `chipusb`: only USB can. With `meshall,meshp4`, the mesh hint too.
 *   curves     — (with `device`) after a restart the lamp reports the default color correction;
 *                the page (#/settings/color-correction) says they may not be its own.
 *   meshlow    — (with `device`) a mesh-variant lamp of 1024 LEDs that was in a mesh before an
 *                update: it rejoined, short of memory (MeshState.listen state 7), so the Mesh
 *                section and Device information say so and what to do.
 *   discovered — fixtures heard on the network (net/discovery.ts): two new ones
 *                ("Porch Arch", "Stair Rail") and a known "Kitchen" at a new
 *                address, so the lists show "On this network".
 *   stale      — a known "Bedroom" that was looked for and not found (a fixture
 *                moved to another Wi-Fi), so its row shows what to do about it.
 *   chipupdate — a known "Bedroom" that is away while it updates its Wi-Fi chip.
 *   newfixture — (with `device`) the controller answers the new-fixture flow's
 *                hardware reads/writes: two outputs (GPIO 20, 21), nothing
 *                counted, GRB, and accepts rename / probe / config nudges.
 *   ledroom    — (with `device`) a controller that started with fewer LEDs than configured
 *                (1024 + 1024 stored, room for 1650), for Hardware Setup's notice.
 *   bridge-<variant> — a scripted Splanc bridge for "Set up a bridge" (#698,
 *                #/bridge/setup): fresh, moved, browser, slow, joining, wrongpw,
 *                unreachable, relayblocked, notbridge, handoff (demo/bridgeSetupDemo.ts).
 *   bridgelive — Live via bridge (#/bridge, paired: seed splanc.bridge.v1) against a
 *                scripted bridge: fixtures connected / seen / unreachable / unknown,
 *                sends to the unreachable ones fail (demo/bridgeLiveDemo.ts). Also the
 *                bridge in Devices; `bridgelive-lan` (on the same Wi-Fi), `-old`, `-off`, `-reset`.
 *   nousb      — no Web Serial / WebUSB (an iPhone-like browser), so "Flash a
 *                new device" shows the plug-into-a-laptop pictogram.
 *   groups     — the "Resting Deer" sample gets nested LED groups and opens on its
 *                Groups panel (#/map/<id>/groups; demo/groupsDemo.ts).
 *   groups-device — `groups` (with `device`): the controller stores LED groups and
 *                holds this map with different ones (the "Device has different
 *                groups" banner).
 *   loops / loops-group — (with `device`) the controller keeps schedules, loops and
 *                an effect store (demo/loopDemo.ts): a 19:00–23:30 "Evening" loop block,
 *                the loop playing, 11 of 16 effects stored. `loops-group`: also a mesh
 *                gateway with whole-mesh control on (writes go through mesh_send).
 *                `kiosk` with either: kiosk v2 (guest code + QR setup sheet);
 *                `kiosk-down` (group): one member misses the group kiosk write;
 *                `kiosk-locked`: on already, set up by another phone; `kiosk-old`: the same
 *                on firmware without the way back in by the power switch.
 *   scenes     — (with `device`) `loops-group`, plus scenes (demo/sceneDemo.ts): the lamp
 *                keeps "mesh_scenes", its mesh has four lamps in two lamp sets, and this
 *                phone holds three scenes, for the library's Scenes list, the scene editor
 *                and Show Mode's Scenes list (`#/effects?kind=scenes`, `#/show?list=scenes`).
 *   devlog     — (with `device`) the controller speaks "device_log": the device sheet's
 *                "Device log" reads a canned log, closes and incidents, and its Events
 *                hold a lost connection the lamp explained plus its incidents
 *                (demo/deviceLogDemo.ts).
 *   missed     — (with `device`) the lamp's Events hold a schedule rule, a loop and a scene
 *                it missed while it was off (demo/missedDemo.ts).
 *   kiosk-visitor[-connect|-ios|-desktop|-busy|-refused|-nopass|-make] — the
 *                kiosk visitor screen (`#/kiosk`) on a simulated kiosk v2 fixture;
 *                see demo/kioskVisitorDemo.ts.
 *
 * These are genuine seams into the real stores/clients — no production path
 * calls them. Each scenario is independent so a shot can combine them
 * (`?demo=device,bluetooth`).
 */

import { appState } from "../ui/app/state";
import { deviceStore } from "../store/deviceStore";
import { LedMapperClient, ServerErrorReply } from "../net/client";
import { usableWelcome } from "../net/safeStart";
import { BRIDGE_FIRMWARE } from "../net/mesh";
import { decodeMappingBundle, encodeMappingBundle } from "../net/proto";
import { mapStore } from "../store/mapStore";
import type { CompileRequest } from "../effects/editor/compilerMessages";
import { setupBridgeSetupDemo } from "./bridgeSetupDemo";
import { setupBridgeLiveDemo } from "./bridgeLiveDemo";
import { setupLoopDemo } from "./loopDemo";
import { setupSceneDemo } from "./sceneDemo";
import { setupKioskVisitorDemo } from "./kioskVisitorDemo";
import { setupDeviceLogDemo } from "./deviceLogDemo";
import { setupMissedDemo } from "./missedDemo";
import { setupStorageDemo } from "./storageDemo";

/** Canvas that also exposes captureStream (not in the base DOM lib types). */
type CaptureCanvas = HTMLCanvasElement & { captureStream(fps?: number): MediaStream };

export function initDemoMode(scenarios: Set<string>): void {
  const devmap = [...scenarios].find((s) => s.startsWith("devmap-"))?.slice("devmap-".length);
  if (scenarios.has("device") || devmap) setupConnectedDevice();
  // `fxstub`: answer effect compiles from the declared uniforms (the static
  // screenshot server has no compiler wasm), e.g. for the Effects tab's tune sheet.
  if (scenarios.has("fxstub")) {
    stubPresetCompiler();
    // ...and the demo controller takes the upload (no socket behind it).
    const c = appState.client as unknown as Record<string, unknown> | null;
    if (c) {
      c["loadEffect"] = async (effectId: string) => ({ type: "result_ready", id: effectId });
      c["setUniforms"] = () => true;
    }
  }
  if (devmap) setupDeviceMap(devmap);
  if (scenarios.has("noimu") && appState.client) {
    const c = appState.client as unknown as Record<string, unknown>;
    c["getSensors"] = async () => ({ type: "sensor_state", status: "SENSOR_STATUS_ABSENT" });
  }
  if (scenarios.has("loops") || scenarios.has("loops-group") || scenarios.has("scenes")) {
    setupLoopDemo(scenarios.has("loops-group") || scenarios.has("scenes"), scenarios.has("kiosk"), scenarios.has("kiosk-down"), scenarios.has("kiosk-locked") || scenarios.has("kiosk-old"), scenarios.has("kiosk-old"));
  }
  if (scenarios.has("scenes")) setupSceneDemo();
  if (scenarios.has("power") && appState.client) {
    const client = appState.client;
    const w = client.welcome;
    Object.defineProperty(client, "welcome", { configurable: true, get: () => ({ ...w, features: [...(w?.features ?? []), "power"] }) });
    const power = { on: true, phase: 1, remainingMs: 0, source: "", seq: 1 };
    Object.assign(client, {
      getPower: async () => ({ ...power }),
      setPower: async (r: { on?: boolean }) => ({ ...Object.assign(power, { on: r.on ?? !power.on, seq: power.seq + 1 }) }),
    });
  }
  if (scenarios.has("devlog")) setupDeviceLogDemo();
  if (scenarios.has("missed")) setupMissedDemo();
  const storage = [...scenarios].find((s) => s.startsWith("storage-"));
  if (storage) setupStorageDemo(storage.slice("storage-".length));
  if (scenarios.has("bluetooth")) setupWebBluetooth();
  if (scenarios.has("camera")) setupFakeCamera();
  if (scenarios.has("effect")) setupEffectEditor();
  if (scenarios.has("flash")) setupFlashDemo();
  if (scenarios.has("imu")) setupImuDemo();
  if (scenarios.has("mesh") || scenarios.has("meshtopo") || scenarios.has("meshbridge")) setupMeshDemo(scenarios.has("meshtopo"), scenarios.has("meshbridge"));
  if (scenarios.has("meshleds")) setupMeshTooManyLeds();
  if (scenarios.has("safestart")) setupSafeStart();
  if (scenarios.has("bootwait")) setupBootWait();
  if (scenarios.has("trackeroff")) setupTrackerOff();
  if (scenarios.has("chipdue")) setupOldWifiChip("fe_update");
  if (scenarios.has("chipstale")) setupOldWifiChip("fe_stale");
  if (scenarios.has("chipusb")) setupOldWifiChip("fe_stale", "fe_usb");
  if (scenarios.has("curves")) setupCurvesAfterRestart();
  if (scenarios.has("meshlow")) setupMeshMemberLowMemory();
  if (scenarios.has("discovered")) void setupDiscovered();
  if (scenarios.has("stale")) void setupStale();
  if (scenarios.has("chipupdate")) void setupChipUpdate();
  if (scenarios.has("nousb")) setupNoUsb();
  if (scenarios.has("newfixture")) setupNewFixture();
  if (scenarios.has("ledroom")) setupNewFixture([1024, 1024], 1650);
  const live = [...scenarios].find((s) => s === "bridgelive" || s.startsWith("bridgelive-"));
  if (live) setupBridgeLiveDemo(live.slice("bridgelive-".length));
  if (scenarios.has("groups") || scenarios.has("groups-device")) {
    const withDevice = scenarios.has("groups-device");
    void import("./groupsDemo").then((m) => m.setupGroupsDemo(withDevice));
  }
  const bridge = [...scenarios].find((s) => s.startsWith("bridge-"));
  if (bridge) setupBridgeSetupDemo(bridge.slice("bridge-".length));
  const visitor = [...scenarios].find((s) => s === "kiosk-visitor" || s.startsWith("kiosk-visitor-"));
  if (visitor) {
    if (visitor === "kiosk-visitor-make") stubPresetCompiler();
    setupKioskVisitorDemo(visitor);
  }
  // Last: it wraps the (possibly fxstub'd) effect upload for whole-mesh control.
  const joinBridge = [...scenarios].find((s) => s === "meshjoinbridge" || s.startsWith("meshjoinbridge-"));
  const away = scenarios.has("mesholdkey") ? "oldkey" : scenarios.has("meshrejoin") ? "joining" : scenarios.has("meshcantjoin") ? "cantjoin" : null;
  if (scenarios.has("meshsim") || scenarios.has("meshadmin") || scenarios.has("meshall") || scenarios.has("meshnearby") || scenarios.has("meshsilent") || away || joinBridge) {
    const admin = scenarios.has("meshadmin") || scenarios.has("meshall") || scenarios.has("meshnearby") || scenarios.has("meshsilent") || !!away || !!joinBridge;
    const bridge = joinBridge ? ((joinBridge.split("-")[1] ?? "ok") as "ok" | "noradio" | "deaf") : null;
    void import("./meshSim").then((m) => m.setupMeshSim({ admin, all: scenarios.has("meshall"), away, bridge, p4: scenarios.has("meshp4"), nearby: scenarios.has("meshnearby"), silent: scenarios.has("meshsilent"), recheck: scenarios.has("meshrecheck"), lowMemory: scenarios.has("meshjoinlow"), miss: scenarios.has("meshmiss") }));
  }
}

/** The compiler wasm isn't served by the static screenshot server: answer the
 * kiosk visitor's "Make your own" compiles with the scalar uniforms declared in the source (enough
 * for the tiles' sliders). */
function stubPresetCompiler(): void {
  const Orig = globalThis.Worker;
  if (!Orig) return;
  const compile = (src: string): unknown => {
    const sliders = [...src.matchAll(/uniform\s+(float|int)\s+(\w+)\s*:\s*([-\d.]+)\s*\.\.\s*([-\d.]+)\s*=\s*([-\d.]+)/g)].map(
      (m) => ({
        at: m.index ?? 0,
        name: m[2],
        width: 1,
        // The compiler's native step (D-541): a float is continuous, an int whole.
        ui: { kind: "slider", min: Number(m[3]), max: Number(m[4]), step: m[1] === "int" ? 1 : 0 },
        default: [Number(m[5])],
      }),
    );
    // `uniform vec3 tint : color = r, g, b;` (the tune sheet's colour rows).
    const colors = [...src.matchAll(/uniform\s+vec3\s+(\w+)\s*:\s*color\s*=\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)/g)].map(
      (m) => ({
        at: m.index ?? 0,
        name: m[1],
        width: 3,
        ui: { kind: "color" },
        default: [Number(m[2]), Number(m[3]), Number(m[4])],
      }),
    );
    const uniforms = [...sliders, ...colors]
      .sort((a, b) => a.at - b.at)
      .map(({ at: _at, ...u }, i) => ({ ...u, slot: i }));
    return { ok: true, bytecode: new Uint8Array([0x46, 0x58, 0x42, 0x31]), uniforms, diagnostics: [] };
  };
  globalThis.Worker = function (this: unknown, url: string | URL, opts?: WorkerOptions): Worker {
    if (!String(url).includes("compile-worker")) return new Orig(url, opts);
    const w = {
      onmessage: null as ((ev: { data: unknown }) => void) | null,
      postMessage(req: CompileRequest) {
        if (req.kind === "warm") return;
        setTimeout(() => {
          const data = req.kind === "disassemble"
            ? { id: req.id, kind: "disassemble", text: "; Demo compiler uses placeholder bytecode." }
            : { id: req.id, kind: "compile", result: compile(req.src) };
          w.onmessage?.({ data });
        }, 20);
      },
      terminate() {},
      addEventListener() {},
      removeEventListener() {},
    };
    return w as unknown as Worker;
  } as unknown as typeof Worker;
}

/** The Calibrate-IMU screen without hardware (sensor-core.md §7.3): stub the
 * demo client's capture + sensor requests and resolve `__demo__` to the first
 * library map. */
function setupImuDemo(): void {
  const c = appState.client as unknown as Record<string, unknown> | null;
  if (c === null) return;
  const codeParams = {
    ledCount: 30,
    bits: 9,
    encoding: "hue",
    symbols: 4,
    bitPeriodMs: 66,
    syncPattern: "on_off",
    cycleFrames: 7,
    brightness: 0.6,
  };
  c["getCaptureProfile"] = async () => ({ mapId: "" }); // a map from before profiles
  c["syncClock"] = async () => ({ offsetMs: 0, rttMs: 24 });
  c["startMapping"] = async () => ({ type: "mapping_started", patternClockEpoch: 0, codeParams });
  c["configure"] = async () => ({ type: "pattern_state", active: true, patternClockEpoch: 0, codeParams });
  c["stopMappingNoSolve"] = async () => ({ type: "mapping_stopped" });
  c["getSensors"] = async () => ({
    type: "sensor_state",
    status: "SENSOR_STATUS_RUNNING",
    part: "MPU-6050",
    atRest: true,
    restUpImu: [0.02, -0.01, 0.999],
    restUpSigmaDeg: 0.3,
    restSamples: 240,
    mountQuat: [1, 0, 0, 0],
    gravity: [0, 0, -1],
  });
  const get = mapStore.get.bind(mapStore);
  (mapStore as unknown as { get: typeof mapStore.get }).get = async (id: string) => {
    if (id !== "__demo__") return get(id);
    const first = (await mapStore.list())[0];
    return first ? get(first.id) : undefined;
  };
}

/** Open the flash sheet showing a simulated ESP32-C6 esptool log (see
 * flashSheet.enableDemoFlash). Deferred so it lands over the mounted shell. */
function setupFlashDemo(): void {
  void import("../ui/screens/flashSheet").then((m) => {
    m.enableDemoFlash();
    setTimeout(() => void m.openFlashSheet(), 500);
  });
}

/** Inject a connected controller with a fixed round trip. */
function setupConnectedDevice(): void {
  const dev = deviceStore.upsert("wss://living-room.local:8443/ws", "Living Room");
  deviceStore.setActive(dev.id);
  const client = new LedMapperClient(dev.wssUrl);
  client.clock.update({ offsetMs: 0, rttMs: 24 });
  // (connectedMeta in deviceSheet.ts asks the client itself.) There's no real socket here, so force it.
  Object.defineProperty(client, "isConnected", { configurable: true, get: () => true });
  appState.setDemoConnection(client, {
    state: "connected",
    text: "connected",
    certUrl: null,
    error: null,
  });
}

/** The demo controller is a mesh gateway with two others meshed with it (mesh M5); with
 * `more`, two more for the mesh map (an unplaced one two hops away, one on old firmware). */
function setupMeshDemo(more = false, bridge = false): void {
  const client = appState.client;
  if (!client) return;
  const pose = (room: string, t: [number, number, number], yaw = 0) => ({
    room,
    translation: t,
    rotation: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
  });
  const nb = (node: number, rssi: number, txOkPct?: number) => ({ node, rssi, ...(txOkPct !== undefined ? { txOkPct } : {}) });
  const health = { fps: 80, sync: 2, firmware: 0x5e1f, uptimeS: 7260, heapFree: 61_000, heapMin: 38_000, brightness: 255 };
  const members: Record<string, unknown>[] = [
    {
      node: 0x7c02, rssi: -38, seenMsAgo: 400, ...health, hops: 1, poseState: "MESH_POSE_SET", topologyMsAgo: 2100,
      pose: pose("Living Room", [2.4, 1.1, -0.6], 1.2),
      neighbours: [nb(0x3a41, -39, 100), nb(0x91e4, -57, 98), ...(more ? [nb(0x52c7, -79, 71)] : []), ...(bridge ? [nb(0x2e5a, -63, 97)] : [])],
    },
    {
      node: 0x91e4, rssi: -44, seenMsAgo: 700, ...health, hops: 1, poseState: "MESH_POSE_SET", topologyMsAgo: 5400,
      pose: pose("Living Room", [0.3, 2.2, -2.8], -0.4), neighbours: [nb(0x3a41, -45, 99), nb(0x7c02, -58, 97), ...(bridge ? [nb(0x2e5a, -55, 100)] : [])],
    },
  ];
  if (bridge) {
    // A Pi bridge on its own radio (pimesh): bridge firmware marker, no frame rate, no pose.
    members.push({
      node: 0x2e5a, rssi: -51, seenMsAgo: 300, firmware: BRIDGE_FIRMWARE, fps: 0, sync: 2, uptimeS: 86_400, heapFree: 312_000_000,
      heapMin: 298_000_000, brightness: 0, hops: 1, poseState: "MESH_POSE_NONE", topologyMsAgo: 1800,
      neighbours: [nb(0x3a41, -52, 100), nb(0x91e4, -56, 100), nb(0x7c02, -64, 96)],
    });
  }
  if (more) {
    members.push(
      {
        node: 0x52c7, seenMsAgo: 1900, ...health, fps: 62, sync: 1, hops: 2, poseState: "MESH_POSE_NONE", topologyMsAgo: 8100,
        neighbours: [nb(0x7c02, -77, 74)],
      },
      { node: 0xa0f3, rssi: -66, seenMsAgo: 2600, ...health, lastError: 27, lastErrorOp: 41 },
    );
  }
  const state = {
    on: true,
    member: true,
    node: 0x3a41,
    meshId: 0x5e1f00d1,
    channel: 6,
    gateway: true,
    envelopeTrust: true,
    sync: 2,
    timeErrUs: 41,
    epochGen: 1,
    members: members.map(({ hops: _h, pose: _p, poseState: _s, neighbours: _n, topologyMsAgo: _t, ...m }) => m),
  };
  const topology = {
    ...state,
    members,
    poseState: "MESH_POSE_SET",
    pose: pose("Living Room", [0, 0.9, 0]),
    neighbours: [nb(0x7c02, -38, 100), nb(0x91e4, -44, 99), ...(more ? [nb(0xa0f3, -66)] : []), ...(bridge ? [nb(0x2e5a, -51, 100)] : [])],
  };
  // A mesh-variant player says so in welcome.features (the app's mesh UI is gated on it).
  const base = client.welcome;
  const welcome = { ...base, features: [...(base?.features ?? []), "mesh"] };
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });
  const c = client as unknown as Record<string, unknown>;
  c["getMesh"] = async () => {
    c["meshState_"] = state;
    return state;
  };
  c["getMeshTopology"] = async () => {
    c["meshState_"] = topology;
    return topology;
  };
}

/** `safestart`: the welcome of a lamp in a safe start (net/safeStart.ts). */
function setupSafeStart(): void {
  const client = appState.client;
  if (!client) return;
  const welcome = {
    ...client.welcome,
    safeStart: { reason: "CRASH_LOOP", off: ["leds", "led_pins", "effect"], failedStarts: 3 },
  };
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });
}

/** `bootwait`: a P4 lamp that couldn't start normally and only takes an update (#2435). */
function setupBootWait(): void {
  const client = appState.client;
  if (!client) return;
  const welcome = usableWelcome({
    ...client.welcome,
    features: ["ota", "ota_inapp"],
    safeStart: { reason: "CRASH_LOOP", failedStarts: 6, waitingForUpdate: true },
  });
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });
}

/** `curves`: a lamp after a restart reports the default color correction (#2706). */
function setupCurvesAfterRestart(): void {
  const client = appState.client;
  if (!client) return;
  const c = client as unknown as Record<string, unknown>;
  c["getColorCorrection"] = async () => ({ gammaR: 2.8, gammaG: 2.8, gammaB: 2.8, lumR: 625, lumG: 1250, lumB: 300 });
  c["setColorCorrection"] = async () => ({});
}

/** `trackeroff`: a P4 lamp that left its tracker off (net/trackerOff.ts). */
function setupTrackerOff(): void {
  const client = appState.client;
  if (!client) return;
  const base = client.welcome;
  const welcome = { ...base, features: [...(base?.features ?? []), "tracker_off"] };
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });
}

/** A P4 lamp whose Wi-Fi chip runs older firmware (net/frontEnd.ts); `state`: what it says about that. */
function setupOldWifiChip(...state: string[]): void {
  const client = appState.client;
  if (!client) return;
  const base = client.welcome;
  const welcome = { ...base, features: [...(base?.features ?? []), "ota_inapp", "fe:e360d973", ...state] };
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });
}

/** `meshlow`: a lamp of 1024 LEDs in a mesh before the update, rejoined short of memory
 * (the numbers measured on a C6 at 1024 LEDs: 19,768 B left after the block). */
function setupMeshMemberLowMemory(): void {
  const client = appState.client;
  if (!client) return;
  const state = {
    on: true,
    member: true,
    node: 0x3a41,
    meshId: 5,
    adminKey: false,
    sync: 2,
    members: [{ node: 0x7c02, rssi: -48, sync: 2, fps: 60 }],
    listen: { state: 7, free: 19768, needs: 24576, tooManyLeds: true, leds: 1024, maxLeds: 900 },
  };
  const base = client.welcome;
  const welcome = { ...base, features: [...(base?.features ?? []), "mesh"] };
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });
  const c = client as unknown as Record<string, unknown>;
  c["getMesh"] = async () => {
    c["meshState_"] = state;
    return state;
  };
}

/** `meshleds`: a mesh-variant lamp in no mesh that never has room to listen for one
 * (1024 LEDs; the numbers measured on a C6 at 1024 LEDs). */
function setupMeshTooManyLeds(): void {
  const client = appState.client;
  if (!client) return;
  const state = { on: false, listen: { state: 3, free: 76736, needs: 97760, tooManyLeds: true, leds: 1024, maxLeds: 500 } };
  const base = client.welcome;
  const welcome = { ...base, features: [...(base?.features ?? []), "mesh"] };
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });
  const c = client as unknown as Record<string, unknown>;
  c["getMesh"] = async () => {
    c["meshState_"] = state;
    return state;
  };
}

/** Give the demo controller a stored map + running IMU (the Maps tab's device
 * card): `none` = nothing stored, `saved` = the first library map (so the card
 * matches it), `unsaved` = the same geometry under a new id with a few LEDs
 * unmapped. */
function setupDeviceMap(kind: string): void {
  const client = appState.client;
  if (!client) return;
  const welcome = {
    type: "welcome",
    sessionId: "demo",
    deviceName: "Living Room",
    mac: "AA:BB:CC:12:34:56",
    features: ["effects", "stored_map", "sensors", "imu_extrinsic"],
    codeParams: { ledCount: 64 },
  };
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });
  let bytes: Promise<Uint8Array> | null = null;
  const stored = (): Promise<Uint8Array> =>
    (bytes ??= (async () => {
      // The app seeds its sample maps at boot; wait for one.
      for (let i = 0; i < 50; i++) {
        const first = (await mapStore.list({ sort: "name" }))[0];
        const rec = first && (await mapStore.get(first.id));
        if (rec) {
          const map = { ...rec.map };
          if (kind === "unsaved") {
            map.mapId = "demo-device-map";
            map.createdAt = "2026-09-14T19:20:00Z";
            map.unmapped = map.leds.slice(0, 6).map((l) => l.id);
            map.leds = map.leds.slice(6);
          }
          const topology = rec.topology ?? { mapId: map.mapId, branchPoints: [], segments: [], associations: [] };
          return encodeMappingBundle({ map, topology });
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error("no sample map");
    })());
  const chunk = async (offset: number, len: number) => {
    if (kind === "none") throw new ServerErrorReply("no_map", "no stored map to dump");
    const b = await stored();
    return { totalLen: b.length, data: b.subarray(offset, Math.min(b.length, offset + len)) };
  };
  const c = client as unknown as Record<string, unknown>;
  c["peekStoredMap"] = async (peekLen = 192) => {
    const w = await chunk(0, peekLen);
    return { totalLen: w.totalLen, hasTopology: true, prefix: w.data };
  };
  c["pullStoredMap"] = async (onProgress?: (done: number, total: number) => void) => {
    const w = await chunk(0, Number.MAX_SAFE_INTEGER);
    onProgress?.(w.totalLen, w.totalLen);
    return decodeMappingBundle(w.data);
  };
  c["getSensors"] = async () => ({ type: "sensor_state", status: "SENSOR_STATUS_RUNNING" });
}

/** Provide a minimal `navigator.bluetooth` so `bleAvailable()` (net/improv.ts)
 * is true and the add-device flow offers the Bluetooth button. */
function setupWebBluetooth(): void {
  if (typeof navigator === "undefined" || "bluetooth" in navigator) return;
  Object.defineProperty(navigator, "bluetooth", {
    configurable: true,
    value: {
      getAvailability: async (): Promise<boolean> => true,
      // Never actually invoked in a still screenshot; present so the API "exists".
      requestDevice: async (): Promise<never> => {
        throw new DOMException("demo mode", "NotFoundError");
      },
    },
  });
}

/** Feed a simulated fixture frame to the capture screen by returning a canvas
 * stream from getUserMedia — a dim room with a bright Y-fixture of LEDs. */
function setupFakeCamera(): void {
  if (typeof navigator === "undefined" || !navigator.mediaDevices) return;
  const canvas = document.createElement("canvas") as CaptureCanvas;
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  // A three-armed "Y" of LEDs (echoing the sample map), each a soft green dot,
  // over a dark room — reads clearly as "a fixture seen through the camera".
  const cx = canvas.width / 2;
  const cy = canvas.height / 2;
  const arms: [number, number][] = [
    [-140, -230],
    [220, 60],
    [-60, 250],
  ];
  ctx.fillStyle = "#0a0a0e";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const [dx, dy] of arms) {
    for (let i = 1; i <= 10; i++) {
      const x = cx + (dx * i) / 10;
      const y = cy + (dy * i) / 10;
      const g = ctx.createRadialGradient(x, y, 0, x, y, 16);
      g.addColorStop(0, "rgba(120,255,150,0.95)");
      g.addColorStop(1, "rgba(120,255,150,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, 16, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const stream = canvas.captureStream(30);
  const md = navigator.mediaDevices as MediaDevices & {
    getUserMedia: (c?: MediaStreamConstraints) => Promise<MediaStream>;
  };
  md.getUserMedia = async () => stream;
}

/**
 * Make the effect editor render its docked workspace with a compiled sample —
 * status, Uniforms panel and Disassembly all populated — WITHOUT the off-thread
 * wasm compiler (which 404s on the headless static server). We intercept the
 * `new Worker(new URL("./compile-worker.ts", …))` construction and hand back a
 * fake worker that answers `compile`/`disassemble` with a canned result. (The
 * live LED preview still needs the fx-vm wasm bundle served — a follow-up once
 * container memory allows building it; see WORKLOG.) */
function setupEffectEditor(): void {
  const Orig = globalThis.Worker;
  if (!Orig) return;
  const compiled = {
    ok: true,
    // A short, valid-looking .fxb-ish blob; only its length is shown in the UI.
    bytecode: new Uint8Array([0x46, 0x58, 0x42, 0x31, 0x10, 0x00, 0x2a, 0x07, 0x00, 0x00]),
    uniforms: [
      // Steps as the compiler emits them (D-541): float continuous, int whole.
      { name: "speed", slot: 0, width: 1, ui: { kind: "slider", min: 0, max: 5, step: 0 }, default: [1.5] },
      { name: "glow", slot: 1, width: 1, ui: { kind: "slider", min: 0, max: 1, step: 0 }, default: [0.35] },
      { name: "bands", slot: 2, width: 1, ui: { kind: "slider", min: 1, max: 12, step: 1 }, default: [4] },
      { name: "tint", slot: 3, width: 3, ui: { kind: "color" }, default: [0.95, 0.45, 0.12] },
    ],
    diagnostics: [] as { line: number; col: number; msg: string }[],
  };
  const disasm = [
    "; demo disassembly (mocked compiler)",
    "update:",
    "  load_ctx   time            ; t",
    "  push_f     1.500000        ; speed",
    "  mul                        ; phase = t * speed",
    "  store      g0",
    "shade:",
    "  load_ctx   led.pos.x",
    "  load       g0",
    "  add",
    "  hsv2rgb                    ; -> colour",
    "  ret_rgb",
  ].join("\n");

  const fake = (): Worker => {
    const w: {
      onmessage: ((ev: { data: unknown }) => void) | null;
      postMessage: (req: { id: number; kind?: string }) => void;
      terminate: () => void;
      addEventListener: () => void;
      removeEventListener: () => void;
    } = {
      onmessage: null,
      postMessage(req) {
        if (req.kind === "warm") return;
        const resp =
          req.kind === "disassemble"
            ? { id: req.id, kind: "disassemble", text: disasm }
            : { id: req.id, kind: "compile", result: compiled };
        setTimeout(() => w.onmessage?.({ data: resp }), 40);
      },
      terminate() {},
      addEventListener() {},
      removeEventListener() {},
    };
    return w as unknown as Worker;
  };

  const Patched = function (this: unknown, url: string | URL, opts?: WorkerOptions): Worker {
    if (String(url).includes("compile-worker")) return fake();
    return new Orig(url, opts);
  } as unknown as typeof Worker;
  globalThis.Worker = Patched;
}

/** Fixtures heard on the network (see the scenario list above). */
async function setupDiscovered(): Promise<void> {
  const { discovery } = await import("../net/discovery");
  const known = deviceStore.upsert("wss://192.168.1.23/ws", "Kitchen");
  deviceStore.applyWelcome(known.id, { mac: "AA:BB:CC:00:11:22", deviceName: "Kitchen" });
  const now = Date.now();
  const base = { source: "mdns" as const, seenAt: now, fw: "1.21.0" };
  discovery.report({ ...base, key: "AA:BB:CC:00:11:22", id: "AA:BB:CC:00:11:22", name: "Kitchen", host: "192.168.1.31", url: "wss://192.168.1.31/ws" });
  discovery.report({ ...base, key: "AA:BB:CC:33:44:55", id: "AA:BB:CC:33:44:55", name: "Porch Arch", host: "192.168.1.42", url: "wss://192.168.1.42/ws" });
  discovery.report({ ...base, key: "AA:BB:CC:66:77:88", id: "AA:BB:CC:66:77:88", name: "Stair Rail", host: "192.168.1.57", url: "wss://192.168.1.57/ws" });
}

/** A known fixture that isn't on this network (see the scenario list above). */
async function setupStale(): Promise<void> {
  const { deviceProber } = await import("../net/deviceProber");
  const dev = deviceStore.upsert("wss://192.168.1.77/ws", "Bedroom");
  deviceStore.applyWelcome(dev.id, { mac: "AA:BB:CC:99:00:77", deviceName: "Bedroom" });
  deviceProber.noteUnreachable(dev.id);
}

/** A known lamp that is away while it updates its Wi-Fi chip (net/chipUpdate.ts). */
async function setupChipUpdate(): Promise<void> {
  const { deviceProber } = await import("../net/deviceProber");
  const { chipUpdates } = await import("../net/chipUpdate");
  const mac = "AA:BB:CC:99:00:78";
  const dev = deviceStore.upsert("wss://192.168.1.78/ws", "Bedroom");
  deviceStore.applyWelcome(dev.id, { mac, deviceName: "Bedroom" });
  chipUpdates.seen({ mac, features: ["fe_update"] });
  chipUpdates.lost(mac);
  deviceProber.noteUnreachable(dev.id);
}

/** A browser without Web Serial or WebUSB (iPhone/iPad, Safari, Firefox). */
function setupNoUsb(): void {
  for (const k of ["serial", "usb"]) {
    try {
      delete (Navigator.prototype as unknown as Record<string, unknown>)[k];
      delete (navigator as unknown as Record<string, unknown>)[k];
    } catch {
      // not configurable here: the shot just shows the flasher instead
    }
  }
}

/** The new-fixture flow's device calls (see the scenario list above). */
function setupNewFixture(counts: [number, number] = [0, 0], ledCapacity = 0): void {
  const client = appState.client;
  if (!client) return;
  const c = client as unknown as Record<string, unknown>;
  const channels = [
    { channel: 0, gpio: 20, ledType: "ws2812", colorOrder: "GRB", ledCount: counts[0] },
    { channel: 1, gpio: 21, ledType: "ws2812", colorOrder: "GRB", ledCount: counts[1] },
  ];
  const board = { maxLeds: ledCapacity || 2048, maxLedsPerChannel: 1024, gpioPins: [], ledModes: [] };
  const state = () => ({ type: "hardware_config_state", channels: channels.map((x) => ({ ...x })), board, ledCapacity });
  c["getHardwareConfig"] = async () => state();
  c["setHardwareConfig"] = async (cfg: { channel?: number; ledCount?: number; colorOrder?: string }) => {
    const ch = channels.find((x) => x.channel === (cfg.channel ?? 0));
    if (ch && cfg.ledCount !== undefined) ch.ledCount = cfg.ledCount;
    if (ch && cfg.colorOrder !== undefined) ch.colorOrder = cfg.colorOrder;
    return state();
  };
  c["setCountingPattern"] = async () => ({ type: "counting_state" });
  c["setDeviceName"] = async (name: string) => ({ type: "welcome", deviceName: name, mac: "AA:BB:CC:12:34:56" });
}
