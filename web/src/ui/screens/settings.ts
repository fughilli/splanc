/**
 * Settings ▸ Appearance (design doc §2 design system). A user-configurable
 * theme surface: light/dark, accent palette (presets + a custom picker), a
 * workspace font stack + a monospace stack for the code editor, a UI scale, and
 * the 3D-view render knobs MapView honors (LED size, background, glow, grid /
 * triad defaults).
 *
 * Every control writes straight through {@link updateAppearance}, which
 * persists to localStorage and re-applies the CSS variables on `:root` live —
 * so the whole app (and any open 3D viewport) re-themes as you drag. Defaults
 * reproduce today's look, so this screen is purely opt-in.
 */

import { Card, Slider, Button, IconButton, TabHighlight, confirmDialog, icon, toast } from "../kit";
import type { Router, Screen } from "../app/router";
import { usesPlatformLaunchScreen } from "../app/pwa";
import {
  getAppearance,
  updateAppearance,
  resetAppearance,
  resolveAccent,
  renderSettings,
  ACCENT_HEX,
  type AppearanceSettings,
  type PreviewQuality,
  type ThemeMode,
  type FontChoice,
  type MonoChoice,
} from "../../store/appearance";
import { ColorSwatch } from "../kit/hsvPicker";
import { parseHex, rawDisplay, toHex } from "../../color/hsv";
import { installSettingsStyles } from "./settings.css";
import { MapView } from "../mapview";
import { generateFixture } from "../../effects/fixtures";
import { prefs, DEFAULT_MANUAL_EXPOSURE_CEILING_MS, DEFAULT_MIN_CAMERA_DIST_M } from "../../store/prefs";
import { startTour } from "../guide/tour";
import { resetTour } from "../guide/tourStore";
import { openDebugServerConnect } from "./debugServerConnect";
import {
  debugServerConnected,
  subscribeDebugServer,
  pingDebugServer,
} from "../../net/debugServer";
import {
  chatLogStore,
  chatLogDumpOnBootEnabled,
  setChatLogDumpOnBoot,
} from "../../store/chatLogStore";
import { remoteChatEnabled, setRemoteChatEnabled } from "../../net/remoteChat";
import { debugModeEnabled, setDebugModeEnabled } from "../../store/debugMode";
import { AI_CREDITS_FLAG, aiCreditsEnabled } from "../../effects/ai/providers/credits";
import { captureBundlesGroup } from "./captureBundles";
import { adaptiveDiffuseSupported, legacyDiffuseKnobsApply } from "../../cv/adaptiveSupport";
import { savedNetworks } from "../../store/savedNetworks";
import { backupGroup } from "./backupSection";
import { diagnosticsGroup } from "./diagnosticsSection";
import { privacyGroup } from "../privacyLink";

export type SettingsTab = "appearance" | "behavior" | "ai" | "debugging";

/** Each tab's deep link (the AI tab is #/settings/ai: the editor's "AI
 * settings" shortcut and Stripe-era links land on it). */
const TAB_ROUTE: Partial<Record<SettingsTab, string>> = { ai: "#/settings/ai" };
const TAB_LABELS: readonly [SettingsTab, string][] = [
  ["appearance", "Appearance"],
  ["behavior", "Behavior"],
  ["ai", "AI"],
  ["debugging", "Debugging"],
];

// The Debugging tab is hidden until the user opts in (Behavior ▸ "Enable Debug
// Settings"), so the developer affordances don't clutter the default surface.
// The same switch is the app's debug mode (store/debugMode).
const debugSettingsEnabled = debugModeEnabled;
const setDebugSettingsEnabled = setDebugModeEnabled;

const FONT_LABELS: Record<FontChoice, string> = {
  system: "System",
  humanist: "Humanist",
  grotesk: "Grotesk (Inter)",
  rounded: "Rounded",
  serif: "Serif",
};
const MONO_LABELS: Record<MonoChoice, string> = {
  system: "System mono",
  "ibm-plex": "IBM Plex Mono",
  fira: "Fira Code",
  courier: "Courier",
};

export function SettingsScreen(router: Router, initialTab: SettingsTab = "appearance"): Screen {
  installSettingsStyles();
  const el = document.createElement("div");
  el.className = "screen screen--settings";

  // The app bar already reads "Settings", so the body leads straight with the
  // tabs — Appearance (theme / fonts / 3D / startup) and Behavior (capture and,
  // later, other behavioural knobs). Each panel ends with its own "Reset".
  let tab: SettingsTab = initialTab;

  let s = getAppearance();
  const set = (patch: Partial<AppearanceSettings>): void => {
    s = updateAppearance(patch);
    // Re-render controls whose state depends on other controls (accent picker,
    // segmented toggles) so their selected state stays in sync.
    rerender();
  };
  // Continuous controls (the sliders, the background picker) write through with
  // `setLive`: it persists + applies the change but does NOT rebuild the
  // settings DOM. A full rerender (replaceChildren) tears out the <input> the
  // user is mid-drag on, aborting the gesture after a single step — the bug this
  // issue fixes. These controls need no structural resync: the Slider updates
  // its own readout, applyAppearance() re-applies the CSS vars, and the live 3D
  // preview reads renderSettings() each frame, so the value + preview track the
  // drag continuously without a rerender.
  const setLive = (patch: Partial<AppearanceSettings>): void => {
    s = updateAppearance(patch);
  };

  const body = document.createElement("div");
  body.className = "settings-body";
  const panelBody = document.createElement("div");
  panelBody.className = "settings-panels";
  panelBody.id = "settings-panel";
  panelBody.setAttribute("role", "tabpanel");
  const highlight = TabHighlight();
  const tabButtons = new Map<SettingsTab, HTMLButtonElement>();
  const bar = tabBar();
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let panelMotion: Animation | undefined;
  let tabObserver: ResizeObserver | undefined;
  body.append(bar, panelBody);
  el.appendChild(body);

  // -- live 3D preview -----------------------------------------------------
  // A small looping viewport in the "3D view" group so LED point size + glow
  // (and background) show their effect as you drag the sliders. It reuses
  // MapView, which reads renderSettings() every frame, so the render knobs are
  // honored live with no extra wiring. A ring of LEDs runs a traveling
  // "ring-pulse" animation tinted with the current accent.
  //
  // The canvas + MapView are built ONCE here (not inside rerender): viewGroup()
  // re-parents this element on each rebuild, so the MapView instance and its
  // animation survive intact (recreating them would restart/leak the loop).
  const preview = buildPreview();

  function rerender(): void {
    // The Debugging tab can vanish (toggle turned off) while it's selected — fall
    // back to Behavior so we never render an empty/orphaned tab.
    if (tab === "debugging" && !debugSettingsEnabled()) tab = "behavior";
    let panels: HTMLElement[];
    if (tab === "appearance") {
      panels = [themeGroup(), typeGroup(), viewGroup()];
      if (!usesPlatformLaunchScreen()) panels.push(startupGroup());
      panels.push(effectsGroup(), appearanceResetRow());
    } else if (tab === "ai") {
      panels = [aiPanel()];
    } else if (tab === "debugging") {
      panels = [
        debugServerGroup(),
        diagnosticsGroup(group, row, segmented),
        captureBundlesGroup(group, row, segmented),
        chatLogsDebugGroup(),
        previewsGroup(),
      ];
    } else {
      panels = [
        wifiGroup(),
        captureGroup(),
        diffuseGroup(),
        helpGroup(),
        backupGroup(group, row, segmented),
        privacyGroup(group, row),
        developerGroup(),
        captureResetRow(),
      ];
    }
    panelBody.dataset["tab"] = tab;
    panelBody.setAttribute("aria-labelledby", `settings-tab-${tab}`);
    panelBody.replaceChildren(...panels);
    tabButtons.get("debugging")!.hidden = !debugSettingsEnabled();
    for (const [id, button] of tabButtons) {
      const active = id === tab;
      button.classList.toggle("on", active);
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
    }
    positionHighlight();
  }

  // The AI tab (AI provider + Splanc AI credits) loads on demand: it pulls in
  // the on-device model runtimes, which the other tabs don't need.
  function aiPanel(): HTMLElement {
    const holder = document.createElement("div");
    void import("./aiSettings").then((m) => {
      if (tab === "ai") holder.replaceChildren(m.aiSettingsPanel(router));
    });
    return holder;
  }

  // Switch tabs. The 3D preview only lives in the Appearance panel, so pause its
  // render loop while it's off-screen and resume when it's back.
  function setTab(next: SettingsTab): void {
    if (next === tab) return;
    tab = next;
    // Preserve the AI deep link without remounting the screen.
    try {
      history.replaceState(history.state, "", TAB_ROUTE[next] ?? "#/settings");
    } catch {
      /* no history API (tests) */
    }
    rerender();
    if (next === "appearance") preview.start();
    else preview.stop();
    tabButtons.get(tab)?.focus();
    panelMotion?.cancel();
    if (!reduceMotion.matches) {
      panelMotion = panelBody.animate?.(
        [{ opacity: 0.6, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }],
        { duration: 180, easing: "ease-out" },
      );
    }
  }

  function positionHighlight(): void {
    highlight.position(tabButtons.get(tab) ?? null);
  }

  function tabBar(): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "settings-tabs";
    bar.setAttribute("role", "tablist");
    bar.setAttribute("aria-label", "Settings");
    bar.append(highlight.el);
    for (const [id, label] of TAB_LABELS) {
      const b = document.createElement("button");
      b.type = "button";
      b.id = `settings-tab-${id}`;
      b.className = "settings-tab";
      b.textContent = label;
      b.setAttribute("role", "tab");
      b.setAttribute("aria-controls", panelBody.id);
      b.addEventListener("click", () => setTab(id));
      tabButtons.set(id, b);
      bar.append(b);
    }
    bar.addEventListener("keydown", (event) => {
      const tabs = [...tabButtons].filter(([, button]) => !button.hidden);
      const current = tabs.findIndex(([id]) => id === tab);
      let next: number;
      switch (event.key) {
        case "ArrowLeft": next = (current - 1 + tabs.length) % tabs.length; break;
        case "ArrowRight": next = (current + 1) % tabs.length; break;
        case "Home": next = 0; break;
        case "End": next = tabs.length - 1; break;
        default: return;
      }
      event.preventDefault();
      setTab(tabs[next]![0]);
    });
    return bar;
  }

  // -- Startup (launch behavior) -------------------------------------------
  function startupGroup(): HTMLElement {
    const g = group("Startup");
    g.append(
      row(
        "Splash screen",
        "Show the Splanc splash when the app opens in a browser.",
        segmented<"on" | "off">(
          [
            ["off", "Off"],
            ["on", "On"],
          ],
          s.splash ? "on" : "off",
          (v) => set({ splash: v === "on" }),
        ),
      ),
    );
    return g;
  }

  function effectsGroup(): HTMLElement {
    const g = group("Effects");
    g.append(
      row(
        "Animate thumbnails",
        "Play effect previews while browsing the library.",
        segmented<"on" | "off">(
          [
            ["off", "Off"],
            ["on", "On"],
          ],
          s.animateEffectThumbnails ? "on" : "off",
          (v) => set({ animateEffectThumbnails: v === "on" }),
        ),
      ),
      row(
        "Preview quality",
        "High runs previews at full resolution and 60 frames per second, and lowers that by itself " +
          "when this device can't keep up. Low plays small recordings and uses less battery.",
        segmented<PreviewQuality>(
          [
            ["low", "Low"],
            ["high", "High"],
          ],
          s.effectPreviewQuality,
          (v) => set({ effectPreviewQuality: v }),
        ),
      ),
      row(
        "Ask before cueing live",
        "In Show mode, check with you before an effect goes to a deck while the crossfader isn't all the way " +
          "over to the other one, since the lights would change right away.",
        segmented<"on" | "off">(
          [
            ["off", "Off"],
            ["on", "On"],
          ],
          s.confirmLiveCue ? "on" : "off",
          (v) => set({ confirmLiveCue: v === "on" }),
        ),
      ),
    );
    return g;
  }

  // -- Capture (camera / mapping knobs) ------------------------------------
  function captureGroup(): HTMLElement {
    const g = group("Capture");
    const hint = document.createElement("div");
    hint.className = "settings-row-hint settings-full";
    hint.textContent =
      "The manual exposure slider (Advanced ▸ Manual override, while mapping) " +
      "ranges from the camera minimum up to this ceiling, in equal stops. Raise " +
      "it to light the frame under artificial light; the automatic exposure stays " +
      "capped for decode sharpness. Lower is finer: the whole slider spans this " +
      "range, so a tighter ceiling buys more precision where the LEDs sit.";
    g.append(
      fullRow(
        Slider({
          label: "Manual exposure ceiling",
          min: 5,
          max: 250,
          step: 5,
          value: prefs.getManualExposureCeilingMs(),
          format: (v) => `${Math.round(v)} ms`,
          // Not applied to anything on this screen, so commit on release.
          onChange: (v) => prefs.setManualExposureCeilingMs(v),
        }).el,
      ),
      hint,
      row(
        "Strip prior",
        "Treat LED numbers as wired in order along a strip, rope or string: the " +
          "solver keeps consecutive LEDs within one LED spacing of each other, " +
          "drops LEDs that break the chain, and places LEDs the capture missed " +
          "evenly between their neighbours. Turn off for fixtures not wired in order.",
        segmented<"on" | "off">(
          [
            ["off", "Off"],
            ["on", "On"],
          ],
          prefs.getStripPrior() ? "on" : "off",
          (v) => prefs.setStripPrior(v === "on"),
        ),
      ),
    );
    const floorHint = document.createElement("div");
    floorHint.className = "settings-row-hint settings-full";
    floorHint.textContent =
      "The solver measures a map's size from the phone's motion sensors. When they " +
      "can't (a slow orbit, a phone too busy to deliver them), the size can collapse. " +
      "No map is captured from closer than this, so a solve that lands closer is " +
      "scaled up to it. The shape is unaffected. 0 turns the floor off.";
    g.append(
      fullRow(
        Slider({
          label: "Closest capture distance",
          min: 0,
          max: 100,
          step: 5,
          value: Math.round(prefs.getMinCameraDistM() * 100),
          format: (v) => (v === 0 ? "off" : `${Math.round(v)} cm`),
          onChange: (v) => prefs.setMinCameraDistM(v / 100),
        }).el,
      ),
      floorHint,
    );
    return g;
  }

  // -- Diffuse capture (strided-blink engine params) -----------------------
  // App-global capture-engine knobs for diffuse/strided mapping (design:
  // diffuse_capture). The mode is toggled inline on the capture screen; the
  // per-device STRIDE lives on Hardware Setup. These tune the detector and are
  // reused on every re-map. The capture URL params (?anchor=, ?lcgain=,
  // ?threshold=, ?downscale=, ?flipv=) still override per run.
  function diffuseGroup(): HTMLElement {
    const g = group("Diffuse capture");
    const hint = document.createElement("div");
    hint.className = "settings-row-hint settings-full";
    hint.textContent =
      "For fixtures behind a diffuser. Enable the mode with the toggle on the " +
      "capture screen, and set the per-device stride on Hardware Setup. The " +
      "defaults suit most fixtures.";
    const p = prefs.getDiffuseParams();
    const legacy = legacyDiffuseKnobsApply(p.lcGain, adaptiveDiffuseSupported());
    g.append(
      hint,
      fullRow(
        Slider({
          label: "Anchor density",
          min: 3,
          max: 16,
          step: 1,
          value: p.anchorDensity,
          format: (v) => String(Math.round(v)),
          onChange: (v) => prefs.setDiffuseParams({ anchorDensity: Math.round(v) }),
        }).el,
      ),
      ...(legacy ? [
        fullRow(
          Slider({
            label: "Local-contrast gain",
            min: 0,
            max: 4,
            step: 0.1,
            value: p.lcGain,
            format: (v) => v.toFixed(1),
            onChange: (v) => prefs.setDiffuseParams({ lcGain: v }),
          }).el,
        ),
        fullRow(
          Slider({
            label: "Detection threshold (diffuse)",
            min: 0.02,
            max: 1,
            step: 0.02,
            value: p.threshold,
            format: (v) => v.toFixed(2),
            onChange: (v) => prefs.setDiffuseParams({ threshold: v }),
          }).el,
        ),
      ] : []),
      fullRow(
        Slider({
          label: "Downscale",
          min: 1,
          max: 8,
          step: 1,
          value: p.downscale,
          format: (v) => `${Math.round(v)}×`,
          onChange: (v) => prefs.setDiffuseParams({ downscale: Math.round(v) }),
        }).el,
      ),
      row(
        "Flip vertical",
        "Mirror the detection vertically (rare — only if the map comes out upside-down).",
        segmented<"on" | "off">(
          [
            ["off", "Off"],
            ["on", "On"],
          ],
          p.flipV ? "on" : "off",
          (v) => prefs.setDiffuseParams({ flipV: v === "on" }),
        ),
      ),
    );
    return g;
  }

  // -- Help & tutorial (FUG-103) -------------------------------------------
  // The interactive tutorial is dismissible and never nags after that, so this
  // is where it's re-launchable, with a reset that lets the first-run hint
  // appear again. (The full user-guide site is linked from About ▸ Documentation.)
  // Saved Wi-Fi networks (D-72): managed on their own screen.
  function wifiGroup(): HTMLElement {
    const g = group("Wi-Fi networks");
    const n = savedNetworks.list().length;
    g.append(
      row(
        "Saved Wi-Fi networks",
        n === 0
          ? "Networks you enter when connecting a fixture are saved here."
          : `${n} saved. Edit passwords, choose the default, or delete one.`,
        Button({
          label: "Manage",
          variant: "quiet",
          icon: "wifi",
          onClick: () => router.navigate("/settings/wifi"),
        }),
      ),
    );
    return g;
  }

  function helpGroup(): HTMLElement {
    const g = group("Help & tutorial");
    g.append(
      row(
        "Interactive tutorial",
        "Take a guided tour of the app's main features.",
        Button({
          label: "Start tutorial",
          variant: "primary",
          icon: "sparkles",
          onClick: () => startTour(router),
        }),
      ),
    );
    // (The full user-guide site lives under About ▸ Documentation ▸ User guide;
    // this group keeps just the interactive-tutorial controls.)
    g.append(
      row(
        "Reset tutorial",
        "Show the first-run tutorial hint again on next launch.",
        Button({
          label: "Reset",
          variant: "quiet",
          onClick: () => {
            resetTour();
            toast("Tutorial reset — the hint will show again");
          },
        }),
      ),
    );
    return g;
  }

  // -- Developer (Behavior tab) — gates the Debugging tab ------------------
  function developerGroup(): HTMLElement {
    const g = group("Developer");
    g.append(
      row(
        "Enable Debug Settings",
        "Debug mode. Shows the Debugging tab (debug server, AI chat logs, remote " +
          "chat drive) and logs a reproduction bundle for every failed or degenerate " +
          "mapping run (Debugging ▸ Mapping capture bundles).",
        segmented<"on" | "off">(
          [
            ["off", "Off"],
            ["on", "On"],
          ],
          debugSettingsEnabled() ? "on" : "off",
          (v) => {
            setDebugSettingsEnabled(v === "on");
            // Rebuild so the Debugging tab appears/disappears immediately.
            rerender();
            toast(v === "on" ? "Debug settings enabled" : "Debug settings hidden");
          },
        ),
      ),
    );
    return g;
  }

  // -- Feature previews (Debugging tab) -----------------------------------
  // The Splanc AI credits flag, switchable without a console: a TestFlight
  // build's web view can't be inspected, and the sandbox test needs it on.
  function creditsFlagMode(): "auto" | "on" | "off" {
    let v: string | null = null;
    try {
      v = localStorage.getItem(AI_CREDITS_FLAG);
    } catch {
      // storage blocked: automatic
    }
    return v === "1" ? "on" : v === "0" ? "off" : "auto";
  }

  function previewsGroup(): HTMLElement {
    const g = group("Feature previews");
    g.append(
      row(
        "Splanc AI credits",
        "Auto shows Splanc AI credits in Settings ▸ AI where they're on sale. On forces them on (on a sandbox relay: test purchases only).",
        segmented<"auto" | "on" | "off">(
          [
            ["auto", "Auto"],
            ["on", "On"],
            ["off", "Off"],
          ],
          creditsFlagMode(),
          (v) => {
            try {
              if (v === "auto") localStorage.removeItem(AI_CREDITS_FLAG);
              else localStorage.setItem(AI_CREDITS_FLAG, v === "on" ? "1" : "0");
            } catch {
              // storage blocked: nothing to remember
            }
            toast(
              aiCreditsEnabled()
                ? "Splanc AI credits on. Reopen the app to start App Store deliveries."
                : v === "auto"
                  ? "Splanc AI credits: automatic (not on sale here yet)"
                  : "Splanc AI credits hidden",
            );
          },
        ),
      ),
    );
    return g;
  }

  // -- Debug server (its own tab, shown once Debug Settings are enabled) ----
  // A camera-icon connect button (green when connected) over a status label,
  // then the actions on the connection — greyed out until connected. The connect
  // flow itself (viewfinder + Connect-by-URL) is openDebugServerConnect().
  function debugServerGroup(): HTMLElement {
    const g = group("Debug server");
    const connected = debugServerConnected();

    // Connect block: big camera button + status underneath.
    const connectWrap = document.createElement("div");
    connectWrap.className = "dbg-connect";
    connectWrap.append(
      IconButton("camera", {
        title: connected ? "Debug server connected" : "Connect debug server",
        className: "dbg-connect-btn" + (connected ? " on" : ""),
        onClick: () => openDebugServerConnect(),
      }),
    );
    const status = document.createElement("div");
    status.className = "dbg-connect-status" + (connected ? " on" : "");
    status.textContent = connected ? "Connected" : "Push to connect";
    connectWrap.append(status);
    g.append(connectWrap);

    return g;
  }

  // -- Chat-log tools (Debugging tab) — the auto-feature toggles stay usable
  // regardless of connection state.
  function chatLogsDebugGroup(): HTMLElement {
    const g = group("Chat logs");
    g.append(
      row(
        "Dump chat logs on launch",
        "Print the FX-agent chat logs to the device console at startup so " +
          "`ios_deploy --log` can capture them. Leave off unless debugging.",
        segmented<"on" | "off">(
          [
            ["off", "Off"],
            ["on", "On"],
          ],
          chatLogDumpOnBootEnabled() ? "on" : "off",
          (v) => {
            setChatLogDumpOnBoot(v === "on");
            toast(v === "on" ? "Will dump chat logs on next launch" : "Boot dump off");
          },
        ),
      ),
      row(
        "Dump chat logs now",
        "Print the current chat logs to the console immediately.",
        Button({
          label: "Dump to console",
          variant: "quiet",
          icon: "download",
          onClick: () => {
            void chatLogStore.dumpToConsole();
            toast("Chat logs dumped to console");
          },
        }),
      ),
      row(
        "Drive chat from debug server",
        "Let the debug server feed prompts into the FX-agent chat (while a chat " +
          "screen is open) to reproduce a session on-device without retyping. " +
          "Enqueue with: curl -X POST <server>/chatcmd -d '{\"text\":\"…\"}'.",
        segmented<"on" | "off">(
          [
            ["off", "Off"],
            ["on", "On"],
          ],
          remoteChatEnabled() ? "on" : "off",
          (v) => {
            setRemoteChatEnabled(v === "on");
            toast(v === "on" ? "Remote chat drive on" : "Remote chat drive off");
          },
        ),
      ),
    );
    return g;
  }

  // -- Theme (mode + accent) -----------------------------------------------
  function themeGroup(): HTMLElement {
    const g = group("Theme");

    g.append(
      row(
        "Mode",
        "Light or dark base palette.",
        segmented<ThemeMode>(
          [
            ["dark", "Dark"],
            ["light", "Light"],
          ],
          s.mode,
          // setLive (no rerender) so the whole screen recolors together via the
          // theme transition, instead of the cards snapping while the chrome fades.
          (v) => setLive({ mode: v }),
        ),
      ),
    );

    // Accent swatches (presets) + a custom color chip.
    const swatches = document.createElement("div");
    swatches.className = "settings-swatches";
    (Object.keys(ACCENT_HEX) as (keyof typeof ACCENT_HEX)[]).forEach((preset) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "settings-swatch" + (s.accentPreset === preset ? " on" : "");
      b.style.background = ACCENT_HEX[preset];
      b.title = preset;
      b.setAttribute("aria-label", `Accent ${preset}`);
      b.addEventListener("click", () => set({ accentPreset: preset }));
      swatches.appendChild(b);
    });
    // Custom: the app's own colour wheel. (A hidden native colour input doesn't open
    // from another button's click on iOS.) `setLive`, so the open picker isn't torn down.
    const custom = ColorSwatch({
      title: "Custom accent",
      value: parseHex(resolveAccent(s))?.rgb ?? [1, 1, 1],
      display: rawDisplay,
      onInput: (rgb) => {
        setLive({ accentPreset: "custom", accent: toHex(rgb.slice(0, 3)) });
        for (const el of swatches.children) el.classList.toggle("on", el === custom.el);
        custom.el.classList.add("settings-swatch--picked");
      },
    });
    const picked = s.accentPreset === "custom";
    custom.el.classList.add("settings-swatch", "settings-swatch--custom");
    custom.el.classList.toggle("on", picked);
    custom.el.classList.toggle("settings-swatch--picked", picked);
    custom.el.title = "Custom accent";
    custom.el.setAttribute("aria-label", "Custom accent");
    custom.el.append(icon("edit"));
    swatches.append(custom.el);

    g.append(row("Accent", "The app's primary color.", swatches));
    return g;
  }

  // -- Typography (font + mono + scale) ------------------------------------
  function typeGroup(): HTMLElement {
    const g = group("Typography");
    g.append(
      row(
        "Workspace font",
        "Used across the app UI.",
        select<FontChoice>(FONT_LABELS, s.font, (v) => set({ font: v })),
      ),
      row(
        "Code font",
        "Monospace, for the effect editor.",
        select<MonoChoice>(MONO_LABELS, s.mono, (v) => set({ mono: v })),
      ),
      // The code font isn't used anywhere else on this screen, so show a live
      // sample — otherwise the choice only becomes visible back in the editor.
      monoPreview(),
    );
    g.append(
      fullRow(
        Slider({
          label: "UI scale",
          min: 0.85,
          max: 1.4,
          step: 0.05,
          value: s.uiScale,
          format: (v) => `${Math.round(v * 100)}%`,
          // UI scale rescales the whole app's root font-size, so applying it on
          // every `input` reflows the entire UI mid-drag. Commit only on release
          // (`change`); the readout still previews the target value while dragging.
          onChange: (v) => set({ uiScale: v }),
        }).el,
      ),
    );
    return g;
  }

  // -- 3D view (renderer knobs MapView honors) -----------------------------
  function viewGroup(): HTMLElement {
    const g = group("3D view");
    g.classList.add("settings-view-group");
    const controls = document.createElement("div");
    controls.className = "settings-view-controls";
    g.append(preview.el, controls);
    controls.append(
      fullRow(
        Slider({
          label: "LED point size",
          min: 0.5,
          max: 2.5,
          step: 0.1,
          value: s.ledSize,
          format: (v) => `${v.toFixed(1)}×`,
          onInput: (v) => setLive({ ledSize: v }),
        }).el,
      ),
      fullRow(
        Slider({
          label: "Glow",
          min: 0,
          max: 2,
          step: 0.1,
          value: s.glow,
          format: (v) => `${Math.round(v * 100)}%`,
          onInput: (v) => setLive({ glow: v }),
        }).el,
      ),
    );

    // Background: a swatch that shows "Default" (near-black) or a chosen color.
    const bg = document.createElement("input");
    bg.type = "color";
    bg.className = "settings-color";
    bg.value = s.viewBg === "" ? "#111111" : s.viewBg;
    bg.addEventListener("input", () => setLive({ viewBg: bg.value }));
    const bgReset = Button({
      label: "Default",
      variant: "quiet",
      onClick: () => set({ viewBg: "" }),
    });
    const bgCtl = document.createElement("div");
    bgCtl.className = "settings-row-ctl";
    bgCtl.append(bg, bgReset);
    controls.append(row("Background", "3D viewport background color.", bgCtl));

    controls.append(
      row(
        "Ground grid",
        "Show the reference grid by default.",
        segmented<"on" | "off">(
          [
            ["off", "Off"],
            ["on", "On"],
          ],
          s.showGrid ? "on" : "off",
          (v) => set({ showGrid: v === "on" }),
        ),
      ),
      row(
        "Axes triad",
        "Show the world XYZ triad by default.",
        segmented<"on" | "off">(
          [
            ["off", "Off"],
            ["on", "On"],
          ],
          s.showTriad ? "on" : "off",
          (v) => set({ showTriad: v === "on" }),
        ),
      ),
      row(
        "Viewport labels",
        "Show the solve stats and control hints in the 3D view.",
        segmented<"on" | "off">(
          [
            ["off", "Off"],
            ["on", "On"],
          ],
          s.showStats ? "on" : "off",
          (v) => set({ showStats: v === "on" }),
        ),
      ),
    );
    return g;
  }

  function appearanceResetRow(): HTMLElement {
    return resetRow("Reset all appearance settings (theme, fonts, 3D view, startup) to their defaults?", () => {
      s = resetAppearance();
      rerender();
      toast("Appearance reset");
    });
  }

  function captureResetRow(): HTMLElement {
    return resetRow("Reset capture settings (incl. diffuse params) to their defaults?", () => {
      prefs.setManualExposureCeilingMs(DEFAULT_MANUAL_EXPOSURE_CEILING_MS);
      prefs.setStripPrior(true);
      prefs.setMinCameraDistM(DEFAULT_MIN_CAMERA_DIST_M);
      prefs.resetDiffuseParams();
      rerender();
      toast("Capture settings reset");
    });
  }

  /** A block "Reset to defaults" button that confirms before running `apply`. */
  function resetRow(confirmMsg: string, apply: () => void): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "settings-reset";
    wrap.append(
      Button({
        label: "Reset to defaults",
        variant: "quiet",
        block: true,
        onClick: () => {
          void confirmDialog({
            title: "Reset to defaults",
            message: confirmMsg,
            confirmLabel: "Reset",
          }).then((ok) => {
            if (ok) apply();
          });
        },
      }),
    );
    return wrap;
  }

  let unsubDebug: (() => void) | null = null;

  rerender();
  return {
    el,
    onMount: () => {
      positionHighlight();
      if (typeof ResizeObserver !== "undefined") {
        tabObserver = new ResizeObserver(positionHighlight);
        tabObserver.observe(bar);
        for (const button of tabButtons.values()) tabObserver.observe(button);
      }
      if (tab === "appearance") preview.start();
      // Reflect live connection state on the Debugging tab, and refresh it.
      unsubDebug = subscribeDebugServer(() => {
        if (tab === "debugging") rerender();
      });
      void pingDebugServer();
    },
    onUnmount: () => {
      tabObserver?.disconnect();
      panelMotion?.cancel();
      preview.stop();
      unsubDebug?.();
    },
  };
}

// -- 3D preview --------------------------------------------------------------

interface PreviewHandle {
  el: HTMLElement;
  start: () => void;
  stop: () => void;
}

/**
 * A self-contained looping 3D preview for the Appearance screen: a ring of LEDs
 * running a traveling "ring-pulse" so the size/glow/background knobs are visible
 * while you drag their sliders. It hosts a {@link MapView} (which reads the live
 * renderSettings() each frame, so the knobs apply with no extra plumbing) and
 * pushes fresh per-LED colours on its own rAF. `start`/`stop` are driven by the
 * screen's mount/unmount so the loop and canvas listeners don't leak.
 */
function buildPreview(): PreviewHandle {
  const wrap = document.createElement("div");
  wrap.className = "settings-preview";
  const canvas = document.createElement("canvas");
  canvas.className = "settings-preview-canvas";
  const cap = document.createElement("div");
  cap.className = "settings-preview-cap";
  cap.textContent = "Live preview — drag the sliders to see LED size & glow.";
  wrap.append(canvas, cap);

  const N = 72;
  const map = generateFixture("ring", { count: N, seed: 1, jitterFrac: 0 });
  // The fixture rings in the XY plane; MapView auto-orbits about +Y, which would
  // swing that ring edge-on. Lay it flat in the XZ (ground) plane so the orbit
  // always reads as a rotating disc.
  for (const led of map.leds) {
    const [x, y] = led.xyz;
    led.xyz = [x, 0, y];
  }
  const view = new MapView(canvas, map);
  view.showStats = false; // solver stats are meaningless for a synthetic preview
  const colors = new Uint8Array(N * 3);
  view.setLedColors(colors); // MapView reads this buffer each frame; we mutate in place

  let raf = 0;
  let t = 0;
  const paint = (): void => {
    // MapView only *seeds* grid/triad visibility from the Appearance defaults at
    // construction (per-view state owns it afterward), so drive them from the
    // live settings each frame here — that's what makes the two toggles show up
    // in this preview. ledSize/glow/background are already read live by MapView.
    const rs = renderSettings();
    view.showGrid = rs.showGrid;
    view.showTriad = rs.showTriad;
    // Accent-tinted comet chasing around the ring, over a dim base glow so the
    // whole fixture stays visible. `t` advances ~1/frame; head sweeps 0..1.
    const [ar, ag, ab] = hexToRgb(resolveAccent(getAppearance()));
    const head = (t * 0.004) % 1;
    const sigma = 0.09;
    for (let i = 0; i < N; i++) {
      const phase = i / N;
      let d = Math.abs(phase - head);
      d = Math.min(d, 1 - d); // wrap-around distance on the ring
      const pulse = Math.exp(-(d * d) / (2 * sigma * sigma));
      const level = 0.12 + 0.88 * pulse; // dim baseline → bright comet head
      colors[i * 3] = Math.round(ar * level);
      colors[i * 3 + 1] = Math.round(ag * level);
      colors[i * 3 + 2] = Math.round(ab * level);
    }
  };

  const loop = (): void => {
    raf = requestAnimationFrame(loop);
    t += 1;
    paint();
  };

  return {
    el: wrap,
    start: () => {
      paint();
      view.start();
      if (raf === 0) loop();
    },
    stop: () => {
      view.stop();
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    },
  };
}

/** Parse a #rrggbb string to an [r,g,b] triple (0–255); white on any miss. */
function hexToRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (!m) return [255, 255, 255];
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// -- small local builders ----------------------------------------------------


function group(legend: string): HTMLElement {
  const card = Card();
  card.classList.add("settings-group");
  const l = document.createElement("div");
  l.className = "settings-legend";
  l.textContent = legend;
  card.appendChild(l);
  return card;
}

function row(name: string, hint: string, control: HTMLElement): HTMLElement {
  const r = document.createElement("div");
  r.className = "settings-row";
  const label = document.createElement("div");
  label.className = "settings-row-label";
  const n = document.createElement("div");
  n.className = "settings-row-name";
  n.textContent = name;
  const h = document.createElement("div");
  h.className = "settings-row-hint";
  h.textContent = hint;
  label.append(n, h);
  const ctl = document.createElement("div");
  ctl.className = "settings-row-ctl";
  ctl.appendChild(control);
  r.append(label, ctl);
  return r;
}

/** A full-width sample of the current code font. Draws from `var(--font-mono)`
 * (set live on :root by updateAppearance), so it swaps the moment the picker
 * changes. The snippet packs the glyphs that separate monospace faces apart —
 * 0/O, 1/l/I, and the `=>`/`==`/`!=` sequences Fira Code renders as ligatures. */
function monoPreview(): HTMLElement {
  const pre = document.createElement("pre");
  pre.className = "settings-mono-preview";
  pre.setAttribute("aria-hidden", "true");
  pre.textContent = "// preview 0O o1lI\nfn hue(i) => (i * 137) != 0;";
  return pre;
}

/** A full-width row that hosts a slider (which supplies its own label). */
function fullRow(control: HTMLElement): HTMLElement {
  const r = document.createElement("div");
  r.className = "settings-row settings-full";
  r.appendChild(control);
  return r;
}

function segmented<T extends string>(
  options: [T, string][],
  value: T,
  onPick: (v: T) => void,
): HTMLElement {
  const seg = document.createElement("div");
  seg.className = "settings-seg";
  for (const [v, label] of options) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    if (v === value) b.classList.add("on");
    b.addEventListener("click", () => {
      // Reflect the choice immediately so callers that skip a full rerender (e.g.
      // the theme toggle, which animates instead) still show the selection.
      for (const sib of seg.children) sib.classList.remove("on");
      b.classList.add("on");
      onPick(v);
    });
    seg.appendChild(b);
  }
  return seg;
}

function select<T extends string>(
  labels: Record<T, string>,
  value: T,
  onPick: (v: T) => void,
): HTMLElement {
  const sel = document.createElement("select");
  sel.className = "settings-select";
  for (const key of Object.keys(labels) as T[]) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = labels[key];
    if (key === value) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.addEventListener("change", () => onPick(sel.value as T));
  return sel;
}
