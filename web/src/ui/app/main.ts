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

import { codeKernelReady } from "../../code/kernel";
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
import { OnboardingScreen } from "../screens/onboarding";
import { MapBrowserScreen } from "../screens/mapBrowser";
import { MapDetailScreen } from "../screens/mapDetail";
import { EffectsBrowserScreen } from "../screens/effectsBrowser";
import { DeviceBrowserScreen } from "../screens/deviceSheet";
import { openConnectPicker } from "../screens/connectPicker";
import { EffectDemoScreen } from "../screens/effectDemo";
import { EffectEditorScreen } from "../screens/effectEditor";
import { setTuneCompiler } from "../screens/effectTune";
import { FxCompilerWorker } from "../../effects/editor/compiler";
import { ShowModeScreen } from "../screens/showMode";
import { BridgeLiveScreen } from "../screens/bridgeLive";
import { BridgeSetupScreen } from "../screens/bridgeSetup";
import { CaptureScreen } from "../screens/capture";
import { RoomLocalizeScreen } from "../screens/roomLocalize";
import { PerfPanelScreen } from "../screens/perfPanel";
import { CalibrateScreen } from "../screens/calibrate";
import { PerfProfilesScreen } from "../screens/perfProfiles";
import { SettingsScreen } from "../screens/settings";
import { WifiNetworksScreen } from "../screens/wifiNetworks";
import { MidiScreen } from "../screens/midi";
import { ColorCorrectionScreen } from "../screens/colorCorrection";
import { PowerTransitionsScreen } from "../screens/powerTransitions";
import { ScheduleScreen } from "../screens/scheduleScreen";
import { LoopEditScreen, LoopsScreen } from "../screens/loopsScreen";
import { setLoopCompiler } from "../screens/loopBuilder";
import { SensorsScreen } from "../screens/sensors";
import { KitOnboardingScreen } from "../screens/kitOnboarding";
import { ShareScreen } from "../screens/shareScreen";
import { installAppLinks } from "../../net/appLinks";
import { HardwareSetupScreen } from "../screens/hardwareSetup";
import { NewFixtureScreen } from "../screens/newFixture";
import { installNewFixtureWatch } from "./newFixtureWatch";
import { AboutScreen } from "../screens/about";
import { AI_SETUP_ROUTE, AI_SETUP_TITLE, AiSetupScreen, finishOpenRouterRedirect } from "../screens/aiTierSheet";
import { CreditsFlowScreen, creditsReturnRoute } from "../screens/creditsFlow";
import { MeshFlowScreen } from "../screens/meshFlow";
import { BridgeMeshFlowScreen } from "../screens/bridgeMeshFlow";
import { MeshTopologyScreen } from "../screens/meshTopology";
import { warmActiveProvider } from "../../effects/ai/generate";
import { refreshFreeTierLimit } from "../../effects/ai/tiers";
import { AcidModeScreen } from "../screens/acidMode";
import { KioskVisitorScreen, forgetVisitorDevices, setKioskScratchOpener } from "../screens/kioskVisitor";
import { installKioskChip } from "../screens/kioskChip";
import { isKioskHash, kioskRoute, LEGACY_PLAY_PATH, legacyPlayRoute, rememberTarget, takePending } from "../../net/kioskVisitor";
import { installShakeToEnter } from "../acid/shake";
import { shakeConfirmLine, SHAKE_CONFIRM_LINES } from "../acid/narrate";
import { confirmDialog, toast } from "../kit";
import { initAppearance } from "../../store/appearance";
import { maybeShowSplash, parseWordmark } from "./splash";
import { maybeShowFirstRunHint } from "../guide/tour";
import { initWhatsNew } from "../whatsnew/whatsNew";
import { chatLogStore, chatLogDumpOnBootEnabled } from "../../store/chatLogStore";

async function main(): Promise<void> {
  // Diagnostics app log first, so boot errors land in it too.
  installAppLog();
  // Agent-feedback reports queued while offline go out when the app is back.
  installFeedbackFlusher();
  installCompileTelemetry();
  // The hue-code kernel (wasm) must be callable before any capture / decode /
  // sim render runs; already resolved wherever it compiled synchronously.
  await codeKernelReady;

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

  // The Effects tab's tune sheet compiles on tap: one lazily-made worker for the
  // app's lifetime (the compiler download is the slow part).
  let tuneWorker: FxCompilerWorker | null = null;
  setTuneCompiler((src) => (tuneWorker ??= new FxCompilerWorker()).compile(src));
  setLoopCompiler((src) => (tuneWorker ??= new FxCompilerWorker()).compile(src));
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
    appState.restoreActive(urlOverride);
    // A visit that ended without "Exit" (closed tab, crash) left its fixture record.
    forgetVisitorDevices();
  }

  const effectsHome = () => {
    const screen = EffectsBrowserScreen(router);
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
  const creditsParent = () => {
    const to = creditsReturnRoute().slice(1);
    const label = to.startsWith("/effects/edit/") ? "Effect editor"
      : to === "/settings/ai" ? "AI settings"
      : to === AI_SETUP_ROUTE ? AI_SETUP_TITLE
      : to === "/effects" ? "Effects" : "Previous screen";
    return { to, label };
  };

  router
    .add("/onboard", () => {
      shell.setChrome({ title: "Set up", view: "standalone" });
      return OnboardingScreen(router);
    })
    .add("/maps", () => {
      const screen = MapBrowserScreen(router);
      shell.setChrome({
        title: "Maps", view: "tab", activeTab: "maps", search: screen.search, add: screen.addAction,
        details: { title: "Map library", el: screen.details, contentBeforeActions: true },
      });
      return screen;
    })
    .add("/map/:id", (m) => {
      const screen = MapDetailScreen(router, m.params["id"]!);
      shell.setChrome({
        title: screen.title, view: "subpage", backTo: "/maps",
        details: { title: "Map tools", el: screen.details },
      });
      return screen;
    })
    .add("/device-map", () => {
      // Read-only preview of the connected device's map (Maps ▸ On <device>).
      const screen = MapDetailScreen(router, "", { preview: true });
      shell.setChrome({
        title: screen.title, view: "subpage", backTo: "/maps",
        details: { title: "Map actions", el: screen.details },
      });
      return screen;
    })
    .add("/map/:id/topology", (m) => {
      const screen = MapDetailScreen(router, m.params["id"]!, { topologyOpen: true });
      shell.setChrome({
        title: screen.title, view: "subpage", backTo: "/maps",
        details: { title: "Map tools", el: screen.details },
      });
      return screen;
    })
    .add("/map/:id/groups", (m) => {
      const screen = MapDetailScreen(router, m.params["id"]!, { groupsOpen: true });
      shell.setChrome({
        title: screen.title, view: "subpage", backTo: "/maps",
        details: { title: "Map tools", el: screen.details },
      });
      return screen;
    })
    .add("/effects", effectsHome)
    .add("/devices", () => {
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
    .add("/show", () => {
      // Live performance workspace (FUG-110): cue two decks + crossfade.
      shell.setChrome({ title: "Show mode", view: "subpage", desktopParent: effectsParent });
      return ShowModeScreen(router);
    })
    .add("/bridge/setup", () => {
      // Set up a bridge (#698): Wi-Fi over Bluetooth, online in four checked stages, pair.
      shell.setChrome({ title: "Set up a bridge", view: "subpage", desktopParent: bridgeParent });
      return BridgeSetupScreen(router);
    })
    .add("/bridge", () => {
      // Live VJ through a Splanc bridge: every fixture from one session
      // (docs/design/live-vj-relay.md).
      shell.setChrome({ title: "Live via bridge", view: "subpage" });
      return BridgeLiveScreen(router);
    })
    .add("/effects/edit/:id", (m) => {
      const id = m.params["id"]!;
      const screen = m.query.get("workspace") === "demo" ? EffectDemoScreen(router, id) : EffectEditorScreen(router, id);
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
    .add("/perf", () => {
      shell.setChrome({ title: "Performance", view: "subpage" });
      return PerfPanelScreen(router);
    })
    .add("/perf/calibrate", () => {
      shell.setChrome({ title: "Calibrate", view: "subpage", desktopParent: performanceParent });
      return CalibrateScreen(router);
    })
    .add("/perf/profiles", () => {
      shell.setChrome({ title: "Profiles", view: "subpage", desktopParent: performanceParent });
      return PerfProfilesScreen(router);
    })
    .add("/settings", () => {
      shell.setChrome({ title: "Settings", view: "subpage" });
      return SettingsScreen(router);
    })
    .add("/settings/midi", () => {
      shell.setChrome({ title: "MIDI", view: "subpage" });
      return MidiScreen(router);
    })
    .add("/settings/color-correction", () => {
      shell.setChrome({ title: "Color correction", view: "subpage", desktopParent: devicesParent });
      return ColorCorrectionScreen(router);
    })
    .add("/settings/wifi", () => {
      // Saved Wi-Fi networks (D-72): also reached from the connect picker.
      shell.setChrome({ title: "Wi-Fi networks", view: "subpage", desktopParent: settingsParent });
      return WifiNetworksScreen(router);
    })
    .add("/new-fixture", () => {
      // A new fixture's setup (D-259): name, LED count, colour order — one step
      // per screen, opened by installNewFixtureWatch on a fixture with no map.
      shell.setChrome({ title: "New fixture", view: "subpage", desktopParent: devicesParent });
      return NewFixtureScreen(router);
    })
    .add("/settings/hardware", () => {
      shell.setChrome({ title: "Hardware setup", view: "subpage", desktopParent: devicesParent });
      return HardwareSetupScreen(router);
    })
    .add("/device/transitions", () => {
      // Lamp power: the dedicated ON / OFF transitions flow (docs/design/lamp-power.md).
      shell.setChrome({ title: "Transitions", view: "subpage", desktopParent: devicesParent });
      return PowerTransitionsScreen(router);
    })
    .add("/device/schedule", () => {
      // Wall-clock schedules: the rule list + stepped editor (docs/design/schedule.md).
      shell.setChrome({ title: "Schedule", view: "subpage", desktopParent: devicesParent });
      return ScheduleScreen(router);
    })
    .add("/device/loops", () => {
      // Loop mode: the lamp's playlists (docs/design/loop-mode.md).
      shell.setChrome({ title: "Loops", view: "subpage", desktopParent: devicesParent });
      return LoopsScreen(router);
    })
    .add("/device/loops/:id", (m) => {
      // The loop builder (ui/screens/loopBuilder.ts): "new" or a loop id.
      shell.setChrome({ title: m.params["id"] === "new" ? "New loop" : "Edit loop", view: "subpage", backTo: "/device/loops", desktopParent: { to: "/device/loops", label: "Loops" } });
      return LoopEditScreen(router, m.params["id"]);
    })
    .add("/sensors", () => {
      // Sensor modules (a touch lid toggling power): agent chat + form + live test.
      shell.setChrome({ title: "Sensors", view: "subpage", desktopParent: devicesParent });
      return SensorsScreen(router);
    })
    .add("/kit/:id", (m) => {
      // Kit onboarding from the booklet QR (kits/kits.ts kitUrl).
      shell.setChrome({ title: "Set up your lamp", view: "standalone" });
      return KitOnboardingScreen(router, m.params["id"]);
    })
    .add("/share", (m) => {
      // A share link opened (docs/design/share-links.md): admin access to a mesh or a fixture.
      shell.setChrome({ title: "Splanc link", view: "standalone" });
      return ShareScreen(m.query);
    })
    .add("/settings/ai", () => {
      // Settings ▸ AI: the AI provider settings + Splanc AI credits account.
      shell.setChrome({ title: "Settings", view: "subpage" });
      return SettingsScreen(router, "ai");
    })
    .add(AI_SETUP_ROUTE, () => {
      const origin = router.origin();
      shell.setChrome({ title: AI_SETUP_TITLE, view: "subpage", backTo: origin ?? "/effects" });
      return AiSetupScreen(router, origin);
    })
    .add("/credits", () => {
      // The dedicated Splanc AI credits flow (one step per screen).
      shell.setChrome({ title: "Splanc AI credits", view: "subpage", desktopParent: creditsParent() });
      return CreditsFlowScreen(router, "buy");
    })
    .add("/credits/:mode", (m) => {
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
      else shell.setChrome({ title: "Splanc AI credits", view: "subpage", desktopParent: creditsParent() });
      return CreditsFlowScreen(router, known ? mode : "buy");
    })
    .add("/mesh/new", (m) => {
      // The dedicated "Create a mesh" flow (mesh M7; one step per screen).
      shell.setChrome({ title: "Create a mesh", view: "subpage", desktopParent: devicesParent });
      const from = m.query.get("from");
      return MeshFlowScreen(router, "new", from ? { from } : {});
    })
    .add("/mesh/add/:id", (m) => {
      shell.setChrome({ title: "Add to mesh", view: "subpage", desktopParent: devicesParent });
      const from = m.query.get("from");
      return MeshFlowScreen(router, "add", { meshId: Number(m.params["id"]) >>> 0, ...(from ? { from } : {}) });
    })
    .add("/mesh/bridge/:id", (m) => {
      // "Add bridge to mesh" (desk D-629): the paired bridge joins on its own radio, admitted
      // through a fixture of the mesh (one step per screen).
      shell.setChrome({ title: "Add bridge to mesh", view: "subpage", desktopParent: devicesParent });
      const from = m.query.get("from");
      return BridgeMeshFlowScreen(router, { meshId: Number(m.params["id"]) >>> 0, ...(from ? { from } : {}) });
    })
    .add("/mesh/topology", () => {
      // The mesh map: the connected fixture's mesh in 3D (room positions, links, health).
      shell.setChrome({ title: "Mesh map", view: "subpage", desktopParent: devicesParent });
      return MeshTopologyScreen(router);
    })
    .add("/room", () => {
      shell.setChrome({ title: "Localize room", view: "subpage", desktopParent: mapsParent });
      return RoomLocalizeScreen(router);
    })
    .add("/capture", (m) => {
      shell.setChrome({ title: "Capture", view: "immersive" });
      return CaptureScreen(router, m.query);
    })
    .add("/about", (m) => {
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
    .add("/acid", (m) => {
      // Overlay chrome: the mode owns the whole viewport (its own pill + exit).
      // `play=1` comes from the kiosk play mode (minimal chrome, free AI).
      shell.setChrome({ title: "Acid mode", view: "immersive" });
      return AcidModeScreen(router, { play: m.query.get("play") === "1" });
    })
    .setFallback(() => {
      // First run with no device → onboarding; else → home (Effects: see the
      // fixture, pick an effect, tune it — docs/ux/oobe-review.md).
      const hasDevices = deviceStore.list().length > 0;
      if (hasDevices || urlOverride) return effectsHome();
      shell.setChrome({ title: "Set up", view: "standalone" });
      return OnboardingScreen(router);
    });

  // Seed built-in sample maps once, before the first render, so the library is
  // populated on a fresh install (cheap no-op on subsequent loads).
  await seedBuiltinMaps();
  await seedBuiltinEffects();

  // OpenRouter sign-in coming back (free tier, docs/design/ai-tiers.md): store
  // the user's key and restore the route before any screen mounts.
  if (/[?&](code|error)=/.test(location.search)) {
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
  // approvals. A no-op elsewhere, or with credits off (effects/ai/iap.ts).
  void import("../../effects/ai/creditsAvailability")
    .then(({ refreshCreditsAvailability }) => refreshCreditsAvailability())
    .catch(() => false)
    .then(() => import("../../effects/ai/iap"))
    .then(({ startIapDelivery }) =>
      startIapDelivery((r) => toast(`Splanc AI credits: ${Math.floor(r.credited)} credits added.`)),
    )
    .catch(() => {});

  // Warm the offline firmware cache with the latest release in the background, so a
  // released image is flashable over USB even with no network later. Dynamic-imported
  // to keep the flash stack (and the esptool-js it can pull) off the initial bundle;
  // best-effort — prefetchLatestFirmware() self-guards offline / errors.
  void import("../../flash/firmwareRepo").then((m) => m.prefetchLatestFirmware()).catch(() => {});

  // Warm the AI provider in the background so the first chat turn in the effects
  // workspace is fast. Only the in-browser WebGPU model has anything to warm —
  // it loads onto the GPU in its Web Worker (off the main thread) and prefills
  // the chat system prompt; cloud / local-server providers no-op. Best-effort:
  // skips silently with no WebGPU, no selected model, or weights not yet cached.
  warmActiveProvider();
  // Free tier: re-check the OpenRouter daily allowance (it decides vision).
  void refreshFreeTierLimit();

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
  const whatsNewShown = initWhatsNew({ suppressed: cornerSuppressed });
  if (!cornerSuppressed && !whatsNewShown) maybeShowFirstRunHint(router);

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
