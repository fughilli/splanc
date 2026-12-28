/**
 * App bootstrap (design doc §7.7) — mounts the shell + router into #app. The
 * old single-page capture app (ui/main.ts) is decomposed into screens; this is
 * the thin entry that wires them together.
 *
 * Routes (§3.3): #/onboard, #/maps, #/map/:id, #/map/:id/topology, #/effects,
 * #/capture. `?url=<wss>` still selects/links a device on load (back-compat).
 */

import { installAppLog } from "../../store/appLogStore";
import { installFeedbackFlusher } from "../../feedback/appFeedback";
import { installCompileTelemetry } from "../../feedback/appCompileTelemetry";
import "../kit/fonts.css";
import "../kit/tokens.css";
import "./app.css";
import "./desktop.css";

import { installIconSprite } from "../kit";
import { initKeyboardViewport } from "../kit/keyboard";
import { Router } from "./router";
import { Shell } from "./shell";
import { initPwa } from "./pwa";
import { deviceProber } from "../../net/deviceProber";
import { appState } from "./state";
import { mapStore } from "../../store/mapStore";
import { seedBuiltinMaps } from "../../store/seedMaps";
import { seedBuiltinEffects } from "../../store/seedEffects";
import { deviceStore } from "../../store/deviceStore";
import { prefs } from "../../store/prefs";
import { warmThumbnailWorker } from "../../fx/thumbnailStartup";
import { EffectsBrowserScreen } from "../screens/effectsBrowser";
import { FxCompilerWorker } from "../../effects/editor/compiler";
import { installAppLinks } from "../../net/appLinks";
import { isIosNative, isNativePlatform } from "../../net/native";
import { installNewFixtureWatch } from "./newFixtureWatch";
import { AI_SETUP_ROUTE, AI_SETUP_TITLE } from "./aiSetupRoute";
import { KioskVisitorScreen, forgetVisitorDevices, setKioskScratchOpener } from "../screens/kioskVisitor";
import { installKioskChip } from "../screens/kioskChip";
import { isKioskHash, kioskRoute, LEGACY_PLAY_PATH, legacyPlayRoute, rememberTarget, takePending } from "../../net/kioskVisitor";
import { installShakeToEnter } from "../acid/shake";
import { shakeConfirmLine, SHAKE_CONFIRM_LINES } from "../acid/narrate";
import { confirmDialog, toast } from "../kit";
import { initAppearance } from "../../store/appearance";
import { maybeShowSplash, parseWordmark } from "./splash";
import { loadTourState, shouldShowHint } from "../guide/tourStore";
import { chatLogStore, chatLogDumpOnBootEnabled } from "../../store/chatLogStore";

async function main(): Promise<void> {
  const initialPath = location.hash.replace(/^#/, "").split("?")[0] || "/";
  const startsInEffects = initialPath === "/effects" ||
    (initialPath === "/" && (deviceStore.list().length > 0 ||
      new URLSearchParams(location.search).has("url") || prefs.hasCompletedOnboarding()));
  if (startsInEffects) warmThumbnailWorker();
  const ensureCodeKernel = () => import("../../code/kernel").then(({ codeKernelReady }) => codeKernelReady);
  let effectToolsWarmed = false;
  const warmEffectTools = () => {
    if (effectToolsWarmed) return;
    effectToolsWarmed = true;
    void import("../../effects/ai/generate").then(({ warmActiveProvider }) => warmActiveProvider()).catch(() => {});
    void import("../../effects/ai/tiers").then(({ refreshFreeTierLimit }) => refreshFreeTierLimit()).catch(() => {});
  };

  // Diagnostics app log first, so boot errors land in it too.
  installAppLog();
  // Agent-feedback reports queued while offline go out when the app is back.
  installFeedbackFlusher();
  installCompileTelemetry();
  // The hue-code kernel is required for capture and calibration, but the
  // Effects library can mount without downloading or compiling it.
  if (!startsInEffects) await ensureCodeKernel();

  // Apply the saved appearance (theme / fonts / scale) before the shell mounts
  // so there's no flash of the default palette.
  initAppearance();
  initKeyboardViewport();

  // The installed app's first launch after a kiosk visit (loop/kiosk spec §3.4): the tab
  // left the fixture in localStorage (30 min) because the installed app opens at its
  // start_url and the QR's fragment is lost. Take it once and go back to that kiosk.
  if (!isKioskHash(location.hash)) {
    const launched = new URLSearchParams(location.search).get("source") === "pwa";
    const pending = launched ? takePending(localStorageOrNull()) : null;
    if (pending) {
      rememberTarget(sessionStorageOrNull(), pending);
      history.replaceState(history.state, "", `${location.pathname}${location.search}#${kioskRoute(pending)}`);
    }
  }

  // A kiosk QR (`#/kiosk?…`, or an old Halloween `#/play?f=…`): a visitor goes straight to
  // the lights — no splash, no onboarding, no tour hint, none of this phone's own lamps.
  const startedInPlay = isKioskHash(location.hash);

  if (!startedInPlay) {
    // Both through the build: the canonical motion (hash-pinned) and the logo
    // whose wordmark follows it, in one lazy chunk loaded only when it plays.
    void maybeShowSplash(async () => {
      const [{ titleFrames }, logo] = await Promise.all([
        import("../../../../shared/brand/splash/frames.json"),
        import("../../../public/icons/splanc.svg?raw"),
      ]);
      return { titleFrames, wordmark: parseWordmark(logo.default) };
    });
  }

  // HITL BLE upload benchmark (pi/hitl/phone/android_ble_perf.py): `?blebench` replaces
  // the app with one tap-to-start page (driver/bleBench.ts). No-op in every normal load.
  if (new URLSearchParams(location.search).has("blebench")) {
    const { initBleBench } = await import("../../driver/bleBench");
    initBleBench();
    return;
  }

  installIconSprite();

  const mount = document.getElementById("app") ?? document.body;
  const shell = new Shell();
  mount.appendChild(shell.root);

  // PWA: register the service worker + offer the install banner / ⋯-menu entry.
  initPwa({ dev: import.meta.env.DEV });

  // Demo/capture mode (FUG-103 docs screenshots): a `?demo=<scenario>` flag lazy-
  // loads a seam that mocks hardware (connected device + RTT, camera, Bluetooth)
  // so the user guide can screenshot those states. No-op in every normal load.
  const demoParam = new URLSearchParams(location.search).get("demo");

  // Phone-in-the-loop HITL: a `?driver=<ws-url>` flag lazy-loads the app-driver
  // control channel (drives the real user journeys over a WebSocket + substitutes
  // a virtual BLE device / synthetic camera). No-op in every normal load.
  const driverParam = new URLSearchParams(location.search).get("driver");

  // Lazily probe known devices' liveness in the background (1/min → 1/10min).
  // Skipped in demo/driver mode so a real probe can't override the driven state.
  if (!demoParam && !driverParam) deviceProber.start();

  const router = new Router(shell.outlet);
  let mapSeeding: Promise<void> | undefined;
  const ensureBuiltinMaps = () => (
    mapSeeding ??= Promise.all([ensureCodeKernel(), seedBuiltinMaps()]).then(() => undefined, (error: unknown) => {
      mapSeeding = undefined; // the next visit tries again
      throw error;
    })
  );

  // The Effects tab's tune sheet compiles on tap: one lazily-made worker for the
  // app's lifetime (the compiler download is the slow part).
  let tuneWorker: FxCompilerWorker | null = null;
  // Loop builders (schedule, kiosk setup, loops) share loopBuilder's module: hand it
  // the same compiler once its chunk loads, without pulling it into the app bundle.
  void import("../screens/loopBuilder").then(({ setLoopCompiler }) =>
    setLoopCompiler((src) => (tuneWorker ??= new FxCompilerWorker()).compile(src)),
  );
  // The scene editor stores each entry's compiled effect on the lamps (sceneEditor.ts).
  void import("../screens/sceneEditor").then(({ setSceneCompiler }) =>
    setSceneCompiler((src) => (tuneWorker ??= new FxCompilerWorker()).compile(src)),
  );
  // The kiosk visitor's "Make your own" sheet (it compiles with the worker).
  setKioskScratchOpener((ctx) => void import("../screens/kioskScratch").then((m) => m.openKioskScratch(ctx)));
  shell.attach(router);

  // Ask for persistent storage so the library isn't evicted (design doc §9.6).
  void mapStore.requestPersistence();

  // Back-compat: ?url=<wss> auto-adds/selects a device on load.
  const qs = new URLSearchParams(location.search);
  const urlOverride = qs.get("url");
  if (demoParam) {
    const { initDemoMode } = await import("../../demo/init");
    initDemoMode(new Set(demoParam.split(",")));
  } else if (driverParam) {
    // `?ble=real` drives with the OS Web Bluetooth stack (emulator real-BLE lane,
    // pairing with a software Bumble peripheral); default is the in-app virtual mock.
    const { setDriverBleMode } = await import("../../driver/guard");
    setDriverBleMode(qs.get("ble") === "real" ? "real" : "virtual");
    // Install the driver (sets driverActive + opens the control WS) BEFORE
    // router.start() so the BLE/capture swaps are live before any screen mounts.
    const { initDriver } = await import("../../driver/harness");
    await initDriver(driverParam, router);
  } else if (!startedInPlay) {
    void appState.restoreActive(urlOverride);
    // A visit that ended without "Exit" (closed tab, crash) left its fixture record.
    forgetVisitorDevices();
  }

  const effectsHome = () => {
    let tuneRequest = 0;
    const screen = EffectsBrowserScreen(router, (effect, onChange) => {
      const request = ++tuneRequest;
      void import("../screens/effectTune").then(({ openEffectTune, setTuneCompiler }) => {
        if (!screen.el.isConnected || request !== tuneRequest) return;
        setTuneCompiler((src) => (tuneWorker ??= new FxCompilerWorker()).compile(src));
        openEffectTune(router, effect, onChange);
      });
    });
    shell.setChrome({
      title: "Effects", view: "tab", activeTab: "effects", search: screen.search, add: screen.addAction,
      details: { title: "Fixture", el: screen.details },
    });
    return screen;
  };

  const effectsParent = { to: "/effects", label: "Effects" };
  const mapsParent = { to: "/maps", label: "Maps" };
  const devicesParent = { to: "/devices", label: "Devices" };
  const performanceParent = { to: "/perf", label: "Performance" };
  const bridgeParent = { to: "/bridge", label: "Live via bridge" };
  const settingsParent = { to: "/settings", label: "Settings" };
  const creditsParent = (creditsReturnRoute: () => string) => {
    const to = creditsReturnRoute().slice(1);
    const label = to.startsWith("/effects/edit/") ? "Effect editor"
      : to === "/settings/ai" ? "AI settings"
      : to === AI_SETUP_ROUTE ? AI_SETUP_TITLE
      : to === "/effects" ? "Effects" : "Previous screen";
    return { to, label };
  };

  router
    .addLazy("/onboard", () => import("../screens/onboarding"), ({ OnboardingScreen }) => {
      shell.setChrome({ title: "Set up", view: "standalone" });
      return OnboardingScreen(router);
    })
    .addLazy("/maps", () => Promise.all([import("../screens/mapBrowser"), ensureBuiltinMaps()]), ([{ MapBrowserScreen }]) => {
      const screen = MapBrowserScreen(router);
      shell.setChrome({
        title: "Maps", view: "tab", activeTab: "maps", search: screen.search, add: screen.addAction,
        details: { title: "Map library", el: screen.details, contentBeforeActions: true },
      });
      return screen;
    })
    .addLazy("/map/:id", () => Promise.all([import("../screens/mapDetail"), ensureBuiltinMaps()]), ([{ MapDetailScreen }], m) => {
      const screen = MapDetailScreen(router, m.params["id"]!);
      shell.setChrome({
        title: screen.title, view: "subpage", backTo: "/maps",
        details: { title: "Map tools", el: screen.details },
      });
      return screen;
    })
    .addLazy("/device-map", () => Promise.all([import("../screens/mapDetail"), ensureBuiltinMaps()]), ([{ MapDetailScreen }]) => {
      // Read-only preview of the connected device's map (Maps ▸ On <device>).
      const screen = MapDetailScreen(router, "", { preview: true });
      shell.setChrome({
        title: screen.title, view: "subpage", backTo: "/maps",
        details: { title: "Map actions", el: screen.details },
      });
      return screen;
    })
    .addLazy("/map/:id/topology", () => Promise.all([import("../screens/mapDetail"), ensureBuiltinMaps()]), ([{ MapDetailScreen }], m) => {
      const screen = MapDetailScreen(router, m.params["id"]!, { topologyOpen: true });
      shell.setChrome({
        title: screen.title, view: "subpage", backTo: "/maps",
        details: { title: "Map tools", el: screen.details },
      });
      return screen;
    })
    .addLazy("/map/:id/groups", () => Promise.all([import("../screens/mapDetail"), ensureBuiltinMaps()]), ([{ MapDetailScreen }], m) => {
      const screen = MapDetailScreen(router, m.params["id"]!, { groupsOpen: true });
      shell.setChrome({
        title: screen.title, view: "subpage", backTo: "/maps",
        details: { title: "Map tools", el: screen.details },
      });
      return screen;
    })
    .add("/effects", effectsHome)
    .addLazy("/devices", () => Promise.all([import("../screens/deviceSheet"), import("../screens/connectPicker")]),
      ([{ DeviceBrowserScreen }, { openConnectPicker }]) => {
      const screen = DeviceBrowserScreen();
      shell.setChrome({
        title: "Devices",
        view: "tab",
        activeTab: "device",
        search: screen.search,
        add: { label: "Connect a fixture", run: () => openConnectPicker() },
        details: { title: "Fixtures" },
      });
      return screen;
    })
    .addLazy("/show", () => import("../screens/showMode"), ({ ShowModeScreen }) => {
      // Live performance workspace (FUG-110): cue two decks + crossfade.
      const screen = ShowModeScreen(router);
      shell.setChrome({ title: "Show mode", view: "subpage", desktopParent: effectsParent, action: screen.action });
      return screen;
    })
    .addLazy("/bridge/setup", () => import("../screens/bridgeSetup"), ({ BridgeSetupScreen }) => {
      // Set up a bridge (#698): Wi-Fi over Bluetooth, online in four checked stages, pair.
      shell.setChrome({ title: "Set up a bridge", view: "subpage", desktopParent: bridgeParent });
      return BridgeSetupScreen(router);
    })
    .addLazy("/bridge", () => import("../screens/bridgeLive"), ({ BridgeLiveScreen }) => {
      // Live VJ through a Splanc bridge: every fixture from one session
      // (docs/design/live-vj-relay.md).
      shell.setChrome({ title: "Live via bridge", view: "subpage" });
      return BridgeLiveScreen(router);
    })
    .addLazy("/effects/edit/:id", async (m) => {
      warmEffectTools();
      const editor = m.query.get("workspace") === "demo"
        ? import("../screens/effectDemo").then(({ EffectDemoScreen }) => EffectDemoScreen)
        : import("../screens/effectEditor").then(({ EffectEditorScreen }) => EffectEditorScreen);
      return Promise.all([editor, ensureBuiltinMaps()]);
    }, ([openEditor], m) => {
      const id = m.params["id"]!;
      const screen = openEditor(router, id);
      shell.setChrome({
        title: screen.header?.title ?? "Edit effect",
        view: "subpage",
        backTo: "/effects",
        workspace: true,
        hideStatus: true,
        ...(screen.header ? { action: screen.header.action } : {}),
      });
      return screen;
    })
    .addLazy("/perf", () => import("../screens/perfPanel"), ({ PerfPanelScreen }) => {
      shell.setChrome({ title: "Performance", view: "subpage" });
      return PerfPanelScreen(router);
    })
    .addLazy("/perf/calibrate", () => Promise.all([import("../screens/calibrate"), ensureCodeKernel()]), ([{ CalibrateScreen }]) => {
      shell.setChrome({ title: "Calibrate", view: "subpage", desktopParent: performanceParent });
      return CalibrateScreen(router);
    })
    .addLazy("/perf/profiles", () => import("../screens/perfProfiles"), ({ PerfProfilesScreen }) => {
      shell.setChrome({ title: "Profiles", view: "subpage", desktopParent: performanceParent });
      return PerfProfilesScreen(router);
    })
    .addLazy("/settings", () => import("../screens/settings"), ({ SettingsScreen }) => {
      shell.setChrome({ title: "Settings", view: "subpage" });
      return SettingsScreen(router);
    })
    .addLazy("/settings/midi", () => import("../screens/midi"), ({ MidiScreen }) => {
      shell.setChrome({ title: "MIDI", view: "subpage" });
      return MidiScreen(router);
    })
    .addLazy("/settings/color-correction", () => import("../screens/colorCorrection"), ({ ColorCorrectionScreen }) => {
      shell.setChrome({ title: "Color correction", view: "subpage", desktopParent: devicesParent });
      return ColorCorrectionScreen(router);
    })
    .addLazy("/settings/wifi", () => import("../screens/wifiNetworks"), ({ WifiNetworksScreen }) => {
      // Saved Wi-Fi networks (D-72): also reached from the connect picker.
      shell.setChrome({ title: "Wi-Fi networks", view: "subpage", desktopParent: settingsParent });
      return WifiNetworksScreen(router);
    })
    .addLazy("/new-fixture", () => import("../screens/newFixture"), ({ NewFixtureScreen }) => {
      // A new fixture's setup (D-259): name, LED count, colour order — one step
      // per screen, opened by installNewFixtureWatch on a fixture with no map.
      shell.setChrome({ title: "New fixture", view: "subpage", desktopParent: devicesParent });
      return NewFixtureScreen(router);
    })
    .addLazy("/settings/hardware", () => import("../screens/hardwareSetup"), ({ HardwareSetupScreen }) => {
      shell.setChrome({ title: "Hardware setup", view: "subpage", desktopParent: devicesParent });
      return HardwareSetupScreen(router);
    })
    .addLazy("/device/transitions", () => import("../screens/powerTransitions"), ({ PowerTransitionsScreen }) => {
      // Lamp power: the dedicated ON / OFF transitions flow (docs/design/lamp-power.md).
      shell.setChrome({ title: "Transitions", view: "subpage", desktopParent: devicesParent });
      return PowerTransitionsScreen(router);
    })
    .addLazy("/device/telemetry", () => import("../screens/boardTelemetry"), ({ BoardTelemetryScreen }) => {
      // Board power (PD input, LED rail, ports) and sensor readouts, read-only.
      shell.setChrome({ title: "Board telemetry", view: "subpage", desktopParent: devicesParent });
      return BoardTelemetryScreen(router);
    })
    .addLazy("/device/fieldcapture", () => import("../screens/fieldCapture"), ({ FieldCaptureScreen }) => {
      // Record fixtures' microphones and beat nodes until stopped (net/fieldSession.ts).
      shell.setChrome({ title: "Field capture", view: "subpage", desktopParent: devicesParent });
      return FieldCaptureScreen(router);
    })
    .addLazy("/device/schedule", () => import("../screens/scheduleScreen"), ({ ScheduleScreen }) => {
      // Wall-clock schedules: the rule list + stepped editor (docs/design/schedule.md).
      shell.setChrome({ title: "Schedule", view: "subpage", desktopParent: devicesParent });
      return ScheduleScreen(router);
    })
    .addLazy("/device/loops", () => import("../screens/loopsScreen"), ({ LoopsScreen }) => {
      // Loop mode: the lamp's playlists (docs/design/loop-mode.md).
      shell.setChrome({ title: "Loops", view: "subpage", desktopParent: devicesParent });
      return LoopsScreen(router);
    })
    .addLazy("/device/loops/:id", () => import("../screens/loopsScreen"), ({ LoopEditScreen }, m) => {
      // The loop builder (ui/screens/loopBuilder.ts): "new" or a loop id.
      shell.setChrome({ title: m.params["id"] === "new" ? "New loop" : "Edit loop", view: "subpage", backTo: "/device/loops", desktopParent: { to: "/device/loops", label: "Loops" } });
      return LoopEditScreen(router, m.params["id"]);
    })
    .addLazy("/sensors", () => import("../screens/sensors"), ({ SensorsScreen }) => {
      // Sensor modules (a touch lid toggling power): agent chat + form + live test.
      shell.setChrome({ title: "Sensors", view: "subpage", desktopParent: devicesParent });
      return SensorsScreen(router);
    })
    .addLazy("/kit/:id", () => import("../screens/kitOnboarding"), ({ KitOnboardingScreen }, m) => {
      // Kit onboarding from the booklet QR (kits/kits.ts kitUrl).
      shell.setChrome({ title: "Set up your lamp", view: "standalone" });
      return KitOnboardingScreen(router, m.params["id"]);
    })
    .addLazy("/share", () => import("../screens/shareScreen"), ({ ShareScreen }, m) => {
      // A share link opened (docs/design/share-links.md): admin access to a mesh or a fixture.
      shell.setChrome({ title: "Splanc link", view: "standalone" });
      return ShareScreen(m.query);
    })
    .addLazy("/settings/ai", () => import("../screens/settings"), ({ SettingsScreen }) => {
      warmEffectTools();
      // Settings ▸ AI: the AI provider settings + Splanc AI credits account.
      shell.setChrome({ title: "Settings", view: "subpage" });
      return SettingsScreen(router, "ai");
    })
    .addLazy(AI_SETUP_ROUTE, () => import("../screens/aiTierSheet"), ({ AiSetupScreen }) => {
      warmEffectTools();
      const origin = router.origin();
      shell.setChrome({ title: AI_SETUP_TITLE, view: "subpage", backTo: origin ?? "/effects" });
      return AiSetupScreen(router, origin);
    })
    .addLazy("/credits", () => import("../screens/creditsFlow"), ({ CreditsFlowScreen, creditsReturnRoute }) => {
      // The dedicated Splanc AI credits flow (one step per screen).
      shell.setChrome({ title: "Splanc AI credits", view: "subpage", desktopParent: creditsParent(creditsReturnRoute) });
      return CreditsFlowScreen(router, "buy");
    })
    .addLazy("/credits/:mode", () => import("../screens/creditsFlow"), ({ CreditsFlowScreen, creditsReturnRoute }, m) => {
      const mode = m.params["mode"];
      const known =
        mode === "return" ||
        mode === "restore" ||
        mode === "email" ||
        mode === "removeEmail" ||
        mode === "delete" ||
        mode === "signin" ||
        mode === "signout" ||
        mode === "unlinkApple" ||
        mode === "unlinkGoogle";
      // Coming back from Stripe: no app-bar Back (it would return to Stripe).
      if (mode === "return") shell.setChrome({ title: "Splanc AI credits", view: "standalone" });
      else shell.setChrome({ title: "Splanc AI credits", view: "subpage", desktopParent: creditsParent(creditsReturnRoute) });
      return CreditsFlowScreen(router, known ? mode : "buy");
    })
    .addLazy("/mesh/new", () => import("../screens/meshFlow"), ({ MeshFlowScreen }, m) => {
      // The dedicated "Create a mesh" flow (mesh M7; one step per screen).
      shell.setChrome({ title: "Create a mesh", view: "subpage", desktopParent: devicesParent });
      const from = m.query.get("from");
      return MeshFlowScreen(router, "new", from ? { from } : {});
    })
    .addLazy("/mesh/add/:id", () => import("../screens/meshFlow"), ({ MeshFlowScreen }, m) => {
      shell.setChrome({ title: "Add to mesh", view: "subpage", desktopParent: devicesParent });
      const from = m.query.get("from");
      return MeshFlowScreen(router, "add", { meshId: Number(m.params["id"]) >>> 0, ...(from ? { from } : {}) });
    })
    .addLazy("/mesh/bridge/:id", () => import("../screens/bridgeMeshFlow"), ({ BridgeMeshFlowScreen }, m) => {
      // "Add bridge to mesh" (desk D-629): the paired bridge joins on its own radio, admitted
      // through a fixture of the mesh (one step per screen).
      shell.setChrome({ title: "Add bridge to mesh", view: "subpage", desktopParent: devicesParent });
      const from = m.query.get("from");
      return BridgeMeshFlowScreen(router, { meshId: Number(m.params["id"]) >>> 0, ...(from ? { from } : {}) });
    })
    .addLazy("/mesh/topology", () => import("../screens/meshTopology"), ({ MeshTopologyScreen }) => {
      // The mesh map: the connected fixture's mesh in 3D (room positions, links, health).
      shell.setChrome({ title: "Mesh map", view: "subpage", desktopParent: devicesParent });
      return MeshTopologyScreen(router);
    })
    .addLazy("/room", () => Promise.all([import("../screens/roomLocalize"), ensureBuiltinMaps()]), ([{ RoomLocalizeScreen }]) => {
      shell.setChrome({ title: "Localize room", view: "subpage", desktopParent: mapsParent });
      return RoomLocalizeScreen(router);
    })
    .addLazy("/capture", () => Promise.all([import("../screens/capture"), ensureBuiltinMaps()]), ([{ CaptureScreen }], m) => {
      shell.setChrome({ title: "Capture", view: "immersive" });
      return CaptureScreen(router, m.query);
    })
    .addLazy("/about", () => import("../screens/about"), ({ AboutScreen }, m) => {
      shell.setChrome({ title: "About", view: "subpage" });
      return AboutScreen(router, m.query.get("tab") === "docs" ? "docs" : "about");
    })
    .add("/kiosk", (m) => {
      // The visitor screen at a public install: it owns the viewport (no tabs, no ⋯ menu).
      shell.setChrome({ title: "Play", view: "immersive" });
      return KioskVisitorScreen(router, m.query);
    })
    .add(LEGACY_PLAY_PATH, (m) => {
      // Halloween play mode retired: old printed QR codes (`#/play?f=X`) land on the kiosk
      // screen for that fixture (no pass).
      const to = legacyPlayRoute(m.query);
      history.replaceState(history.state, "", `${location.pathname}${location.search}#${to}`);
      shell.setChrome({ title: "Play", view: "immersive" });
      return KioskVisitorScreen(router, new URLSearchParams(to.split("?")[1] ?? ""));
    })
    .addLazy("/acid", () => import("../screens/acidMode"), ({ AcidModeScreen }, m) => {
      // Overlay chrome: the mode owns the whole viewport (its own pill + exit).
      // `play=1` comes from the kiosk play mode (minimal chrome, free AI).
      shell.setChrome({ title: "Acid mode", view: "immersive" });
      return AcidModeScreen(router, { play: m.query.get("play") === "1" });
    })
    .setFallback(() => {
      // Returning users go to Effects even if they chose to work offline.
      const hasDevices = deviceStore.list().length > 0;
      if (hasDevices || urlOverride || prefs.hasCompletedOnboarding()) return effectsHome();
      return import("../screens/onboarding").then(({ OnboardingScreen }) => () => {
        shell.setChrome({ title: "Set up", view: "standalone" });
        return OnboardingScreen(router);
      });
    });

  // The map library and map workspaces seed their examples on entry.
  // Effects can load before downloading the sample map geometry.
  if (!startsInEffects) await ensureBuiltinMaps();
  await seedBuiltinEffects();

  // OpenRouter sign-in coming back (free tier, docs/design/ai-tiers.md): store
  // the user's key and restore the route before any screen mounts.
  if (/[?&](code|error)=/.test(location.search)) {
    const { finishOpenRouterRedirect } = await import("../screens/aiTierSheet");
    await finishOpenRouterRedirect();
  }
  // Stripe Checkout coming back (?checkout=success|cancel): show the credits
  // flow's return screen whatever route the return URL carried (older builds
  // returned to #/settings/ai).
  if (/[?&]checkout=(success|cancel)\b/.test(location.search) && !location.hash.startsWith("#/credits/return")) {
    history.replaceState(history.state, "", `${location.pathname}${location.search}#/credits/return`);
  }
  router.start();
  // Universal links (share links) handed to the native app: open their in-app route.
  installAppLinks();
  // A brand-new fixture (no stored map) opens its setup flow once; a name typed
  // while flashing / setting it up is applied when it connects (D-259).
  if (!demoParam && !driverParam && !startedInPlay) installNewFixtureWatch(router);

  // Splanc AI credits are on where the relay sells them for real on this
  // platform (D-149): ask it once per launch (cached; offline keeps the last
  // answer). Then, on iOS, App Store purchases still waiting for their credit
  // (a crash or no network between paying and crediting) and Ask to Buy
  // approvals; elsewhere the purchase module is never loaded (effects/ai/iap.ts).
  void import("../../effects/ai/creditsAvailability")
    .then(({ refreshCreditsAvailability }) => refreshCreditsAvailability())
    .catch(() => false)
    .then(() => (isIosNative() ? import("../../effects/ai/iap") : undefined))
    .then((iap) =>
      iap?.startIapDelivery((r) => toast(`Splanc AI credits: ${Math.floor(r.credited)} credits added.`)),
    )
    .catch(() => {});

  // Warm the offline firmware cache with the latest release in the background, so a
  // released image is flashable over USB even with no network later. Dynamic-imported
  // to keep the flash stack (and the esptool-js it can pull) off the initial bundle;
  // best-effort — prefetchLatestFirmware() self-guards offline / errors.
  if (window.isSecureContext || isNativePlatform()) {
    void import("../../flash/firmwareRepo").then((m) => m.prefetchLatestFirmware()).catch(() => {});
  }

  // Once the first screen has settled, load the other main ones, one at a time, so
  // the first visit to each opens as fast as the next.
  setTimeout(() => {
    void (async () => {
      for (const load of [
        () => import("../screens/mapBrowser"),
        () => Promise.all([import("../screens/deviceSheet"), import("../screens/connectPicker")]),
        () => import("../screens/settings"),
        () => import("../screens/showMode"),
        () => import("../screens/midi"),
        ensureBuiltinMaps,
      ]) await load();
    })().catch(() => {}); // a visit loads what is missing, and reports it
  }, 1500);

  // Browsing starters does not need the editor's model or account data.
  if (!startsInEffects) warmEffectTools();

  // FX-agent chat-log console dump (debugging, Option 1): a manual trigger from
  // DevTools, plus an on-boot dump when the "dump on launch" toggle is set — the
  // latter lets `bazel run //tools:ios_deploy -- --log` capture the transcripts
  // off a physical iPhone via the device console.
  (globalThis as { __dumpChatLogs?: () => void }).__dumpChatLogs = () =>
    void chatLogStore.dumpToConsole();
  if (chatLogDumpOnBootEnabled()) void chatLogStore.dumpToConsole();

  // First-run tutorial hint (FUG-103): a dismissible "?" affordance offering the
  // guided tour. No-op once the tutorial has been taken or dismissed; always
  // recallable from Settings ▸ Help & tutorial.
  const effectsDemo = router.path().startsWith("/effects/edit/") &&
    new URLSearchParams(location.hash.split("?")[1]).get("workspace") === "demo";
  //
  // "What's new?" (release notes) runs first: after an update it shows a sparkle
  // bubble in the same corner and the tour hint stays away this launch; on a
  // fresh install it stays quiet and the tour hint owns the corner.
  const cornerSuppressed = effectsDemo || startedInPlay || isKioskHash(location.hash);
  void import("../whatsnew/whatsNew").then(({ initWhatsNew }) => {
    const whatsNewShown = initWhatsNew({ suppressed: cornerSuppressed });
    if (!cornerSuppressed && !whatsNewShown && shouldShowHint(loadTourState())) {
      void import("../guide/tour").then(({ maybeShowFirstRunHint }) => maybeShowFirstRunHint(router));
    }
  });

  // Kiosk countdown chip on every screen but play mode (effects workspace, Acid
  // Mode…) while the connected device is in kiosk mode.
  installKioskChip();

  // Shake-to-enter Acid Mode (FUG-106): a vigorous side-to-side shake pops a
  // (humorous) confirmation; on OK we drop into the hands-free mode. Guarded so
  // it can't fire while already there or while the confirm is up. No-op where
  // DeviceMotion is unavailable (desktop).
  let shakePrompting = false;
  installShakeToEnter(() => {
    const path = location.hash.replace(/^#/, "").split("?")[0];
    // Not on the visitor screen: a visitor gets none of the owner's modes.
    if (shakePrompting || path === "/acid" || isKioskHash(location.hash)) return;
    shakePrompting = true;
    // Rotate the line so repeat shakers don't see the same quip every time.
    const line = shakeConfirmLine(Math.floor(Date.now() / 1000) % SHAKE_CONFIRM_LINES.length);
    void confirmDialog({
      title: "🫨 Acid Mode?",
      message: line,
      confirmLabel: "Let's go 🌀",
      cancelLabel: "Nope",
      trippy: true,
    }).then((ok) => {
      shakePrompting = false;
      if (ok) router.navigate("/acid");
    });
  });
}

void main();

function localStorageOrNull(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}
function sessionStorageOrNull(): Storage | null {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}
