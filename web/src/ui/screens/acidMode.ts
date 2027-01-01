/**
 * Acid Mode (FUG-106) — the "I'm too zonked to figure out this UI right now"
 * surface. A full-screen, hands-free mode reachable from the ⋯ menu or by
 * vigorously shaking the device (see acid/shake.ts). It shows ONLY a device
 * connectivity indicator and a big voice-input button; everything else is done
 * by a lighting agent on the other end of the mic.
 *
 * The agent runs the SAME tool-use loop as the effect editor (effects/ai:
 * chatTurn) so it can author effects, compile them, upload them to the device,
 * configure MIDI, and check performance — but here the tools are fulfilled
 * headlessly and every step is narrated to a plain-language "stream of
 * consciousness" feed so a hands-off user can follow along. The live LED preview
 * doubles as the trippy backdrop AND the agent's eyes (capture_preview).
 */

import type { OutputMap, Topology } from "@ledmapper/protocol";
import { FxPreview, deriveLedTopology, warningsFeedback, type FxUniform, type LedTopology } from "../../fx/preview";
import { MapView } from "../mapview";
import { generateFixture } from "../../effects/fixtures";
import { extractTopology } from "../../topology/extract";
import { FxCompilerWorker } from "../../effects/editor/compiler";
import { compilerStatusText, compilerUnavailableToolResult } from "../../fx/wasmLoad";
import {
  CONTINUE_NOTE,
  describeExhaustedTurn,
  editorContext,
  endsWithToolResults,
  pushUserAsk,
  runChatTurn,
  type ChatMessage,
  type MidiMappingCall,
  type MeasureOnDeviceCall,
} from "../../effects/ai/generate";
import { isAiConfigured, type AiProvider } from "../../effects/ai/provider";
import { captureDemoPreview, isDemoAiBusy, makeDemoProvider, DEMO_AI_ENDPOINT } from "../../effects/ai/providers/demo";
import {
  ACID_FREE_TIMEOUT_MS,
  ACID_PLAY_BUDGET_LEDS,
  ACID_PLAY_EXAMPLES,
  ACID_PLAY_MAX_BUDGET_FRACTION,
  ACID_PLAY_SYSTEM,
  ACID_PLAY_TURN,
  ACID_PLAY_HISTORY_WISHES,
  ACID_SYSTEM,
  scriptAccepted,
  trimToRecentWishes,
} from "../../effects/ai/acidPersona";
import { connectedEstimate, connectedLamp, resolveFleetTargets } from "../../effects/fleet";
import { estimateAcrossDevices, describeFleet } from "../../effects/multiDevice";
import { costTableStore } from "../../store/costTableStore";
import { builtinCostsToPrompt } from "../../effects/perfContext";
import { estimateFrameTime } from "../../effects/costModel";
import {
  canMeasure,
  measureOnDevice,
  perfDeviceFromClient,
  resolveUniforms,
  withDeviceLock,
} from "../../effects/devicePerf";
import { isAutoBindable, MidiRouter } from "../../midi/router";
import { ColorSwatch, type ColorSwatchHandle } from "../kit/hsvPicker";
import {
  describeLiveUniformResult,
  liveDeviceSink,
  planLiveUniformChange,
  type LiveUniformCall,
} from "../../effects/ai/liveUniforms";
import {
  midiListSummary as sharedMidiListSummary,
  validateMidiMappings,
} from "../../midi/agentSummary";
import { midiStore } from "../../store/midiStore";
import { enableIfMapped, hasNamedControls } from "../../midi/autoEnable";
import { midiManager } from "../../midi/manager";
import { effectStore } from "../../store/effectStore";
import { chatLogStore, newChatLogSessionId } from "../../store/chatLogStore";
import { registerChatDriver } from "../../net/remoteChat";
import { mapStore } from "../../store/mapStore";
import { deviceMapTitle, deviceMaps } from "./deviceMapCard";
import { appState } from "../app/state";
import { aiFixtureTurnOpts, deviceConnected, linkFixtureGroups, type AiFixtureView } from "./aiFixture";
import { deviceStore } from "../../store/deviceStore";
import { noModelEstimateToolResult, sentGroupNote, shouldPushOnConnect } from "../../effects/editor/autoPush";
import { UploadUnansweredError } from "../../net/client";
import { linkGroupsBeforeSend, toastGroupWarnings } from "../../fx/groupSend";
import { StatusPill, confirmDialog, icon, toast, type PillState } from "../kit";
import { aiSummary, appFileBugHook, confirmFilingText } from "../../bugs/appBugReport";
import { TurnHistory, TurnRecorder } from "../../feedback/agentTrace";
import { recordEditorCompile } from "../../feedback/appCompileTelemetry";
import type { CompileDiagnostic } from "../../feedback/compileFailure";
import { compileFailureNote, maybeCompileFailureBubble } from "./compileFailureBubble";
import type { FeedbackScreenContext } from "../../feedback/appFeedback";
import { openAgentFeedbackSheet, reportButton } from "./agentFeedbackSheet";
import { installAcidStyles } from "./acidMode.css";
import { narrateTool } from "../acid/narrate";
import { createVoice, voiceSupported, type VoiceSession } from "../acid/voice";
import { guardVerdict } from "../acid/playGuard";
import { createAcidKioskCountdown, type AcidPlayExtra } from "../acid/playExtras";
import type { Router, Screen } from "../app/router";

// Stable id the acid-mode effect is stored + uploaded under, so a session can
// pick up where it left off and the effect is later findable in the library.
const ACID_EFFECT_ID = "acid-mode";
const ACID_EFFECT_NAME = "Acid Mode";

// Personas live in effects/ai/acidPersona.ts (pure, unit-tested): ACID_SYSTEM for
// the owner's hands-free mode, ACID_PLAY_SYSTEM for a Halloween visitor.

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** What an upload the lamp never answered returns (it may have arrived). */
const UNANSWERED = "unanswered";

export interface AcidModeOptions {
  /** `#/acid?play=1`: a visitor at a kiosk install — minimal chrome, a Halloween
   * persona, the free AI with a one-request turn budget, and guarded uploads. */
  play?: boolean;
}

export function AcidModeScreen(router: Router, opts: AcidModeOptions = {}): Screen {
  installAcidStyles();
  const play = opts.play === true;

  const el = document.createElement("div");
  el.className = play ? "screen screen--acid acid--play" : "screen screen--acid";
  el.setAttribute("data-keyboard-surface", "");
  el.dataset["state"] = "idle";

  // No provider configured → the hosted demo AI (docs/design/effects-demo.md):
  // zero setup for a stranger. Play mode sees previews too (the owner, 2026-10-31:
  // a visitor's conversation should be as good as the editor's).
  const demoProvider = makeDemoProvider(DEMO_AI_ENDPOINT, {
    timeoutMs: ACID_FREE_TIMEOUT_MS,
    ...(play ? { maxTokens: ACID_PLAY_TURN.maxTokens } : {}),
  });
  const freeAi = (): AiProvider | undefined => (isAiConfigured() ? undefined : demoProvider);

  // -- live preview state (mirrors the editor's headless preview path) --------
  const worker = new FxCompilerWorker();
  let currentMap: OutputMap | null = null;
  let mapView: MapView | null = null;
  let positions: Float32Array | null = null;
  let preview: FxPreview | null = null;
  let currentTopo: LedTopology | null = null;
  /** The program {@link preview} runs. */
  let previewFxb: Uint8Array | null = null;
  /** The map the preview shows, as the AI turn's target fixture (aiFixture.ts). */
  let aiView: AiFixtureView | null = null;
  /** The groups going into the preview (capture_preview waits for them). */
  let groupsLinked: Promise<void> = Promise.resolve();
  let topoToken = 0;
  let lastBytecode: Uint8Array | null = null;
  /** The last clean compile's warnings (the estimate's findings read the perf ones). */
  let lastWarnings: { line: number; col: number; msg: string }[] = [];
  /** The program last uploaded to the device (measure_on_device skips re-upload). */
  let uploadedFxb: Uint8Array | null = null;
  /** The device uploadedFxb went to (a different device connecting still needs it). */
  let uploadedTo: string | null = null;
  let lastUniforms: FxUniform[] = [];
  let currentSource = "";
  /** The last source that compiled AND passed the guard (what the fixture plays). */
  let lastGoodSource = "";
  let startT = 0;
  let frame = 0;
  let lastT = 0;
  let raf = 0;
  let disposed = false;
  /** A set_script that failed only because the compiler couldn't be downloaded:
   * applied as soon as the (background-retried) download lands. */
  let pendingAfterDownload = false;

  // -- backdrop canvas + scrim ------------------------------------------------
  const canvas = document.createElement("canvas");
  canvas.className = "acid-canvas";
  const scrim = document.createElement("div");
  scrim.className = "acid-scrim";

  /** Live uniform values by slot for the current program (lastUniforms), as moved by
   * the colour swatches, MIDI and set_live_uniforms; cleared on each new effect. */
  const liveVals = new Map<number, number[]>();
  const swatches = new Map<number, ColorSwatchHandle>();

  // MIDI: turn knobs into live uniform moves (preview + device), just like the
  // editor, but with no on-screen panel to reflect.
  const midiRouter = new MidiRouter((u) => {
    liveVals.set(u.slot, u.value);
    preview?.setUniform(u.slot, u.value);
    const c = appState.client;
    if (c?.isConnected) c.live.setUniform(u.slot, u.value);
  });
  midiRouter.setEffect(ACID_EFFECT_ID);

  // -- overlay: pill + exit ---------------------------------------------------
  const overlay = document.createElement("div");
  overlay.className = "acid-overlay";

  const top = document.createElement("div");
  top.className = "acid-top";
  const pill = StatusPill();
  pill.el.classList.add("acid-pill");
  const exitBtn = document.createElement("button");
  exitBtn.type = "button";
  exitBtn.className = "acid-exit";
  exitBtn.textContent = play ? "← Back to the show" : "I'm good ✕";
  exitBtn.addEventListener("click", () => router.back());
  top.append(pill.el);
  // Kiosk idle countdown, supplied by play mode (see acid/playExtras.ts).
  let kioskExtra: AcidPlayExtra | null = null;
  if (play) {
    kioskExtra = createAcidKioskCountdown();
    if (kioskExtra) {
      kioskExtra.el.classList.add("acid-kiosk");
      top.append(kioskExtra.el);
    }
  }
  top.append(exitBtn);

  const syncPill = (): void => {
    const s = appState.status;
    pill.set(s.state as PillState, s.text);
  };
  const unsubPill = appState.subscribe(() => {
    syncPill();
    if (!disposed) pushOnConnect();
    // Follow the connected fixture's map (as the effect editor does).
    if (!playMapIsFixture) void loadFixtureMap();
  });
  syncPill();

  const title = document.createElement("h1");
  title.className = "acid-title";
  title.textContent = play ? "🎤 Acid Mode" : "Acid Mode";
  const sub = document.createElement("p");
  sub.className = "acid-sub";
  sub.textContent = play
    ? "Tap the mic and tell the lights what to do. Try:"
    : "Tap the mic and just tell me what you want your lights to do.";

  // Play mode: three tappable example prompts (also the no-mic path).
  const examples = document.createElement("div");
  examples.className = "acid-examples";
  if (play) {
    for (const ex of ACID_PLAY_EXAMPLES) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "acid-example";
      chip.textContent = `“${ex}”`;
      chip.addEventListener("click", () => void ask(ex));
      examples.appendChild(chip);
    }
  }

  // "AI is busy" card: the shared free quota ran out or every model is down.
  const busyCard = document.createElement("div");
  busyCard.className = "acid-busy";
  busyCard.hidden = true;
  const busyText = document.createElement("p");
  busyText.textContent = play
    ? "The free AI is busy. Try again in a minute, or pick an effect on the light's screen."
    : "The free AI is busy right now. Try again in a minute, or set up your own AI provider.";
  const busyBtn = document.createElement("button");
  busyBtn.type = "button";
  busyBtn.className = "acid-busy-btn";
  busyBtn.textContent = play ? "Back to the effects" : "AI settings";
  busyBtn.addEventListener("click", () => {
    if (play) router.back();
    else location.hash = "#/settings/ai";
  });
  busyCard.append(busyText, busyBtn);

  // Small free-AI disclosure (only shown while the free demo AI is in use).
  const freeNote = document.createElement("details");
  freeNote.className = "acid-free-note";
  const freeSummary = document.createElement("summary");
  freeSummary.textContent = "Free AI · shared & limited";
  const freeText = document.createElement("p");
  freeText.textContent =
    "Your words and the effect code go to OpenRouter and its free model providers, which may use them for model improvement. Don’t share private or personal information.";
  freeNote.append(freeSummary, freeText);

  // -- stream-of-consciousness feed ------------------------------------------
  const feed = document.createElement("div");
  feed.className = "acid-feed";

  function scrollFeed(): void {
    feed.scrollTop = feed.scrollHeight;
  }
  function appendMsg(kind: "you" | "agent" | "think", text: string): HTMLElement {
    const m = document.createElement("div");
    m.className = `acid-msg acid-msg--${kind}`;
    m.textContent = text;
    feed.appendChild(m);
    scrollFeed();
    return m;
  }

  // A single live "thinking…" indicator that hops to the bottom while the agent
  // reasons, then gives way to the concrete tool-narration lines.
  let liveThink: HTMLElement | null = null;
  let acidHasRealStatus = false;
  function showThinking(label: string): void {
    // "Thinking…" is soft: once a streamed status (tool verb / model summary)
    // shows, don't let a later "Thinking…" flick over it (reset each tool round).
    if (label === "Thinking…" && acidHasRealStatus) return;
    if (label !== "Thinking…") acidHasRealStatus = true;
    if (liveThink === null) {
      liveThink = document.createElement("div");
      liveThink.className = "acid-msg acid-msg--think acid-live";
    }
    liveThink.textContent = label;
    feed.appendChild(liveThink); // moves it to the bottom
    scrollFeed();
  }
  function clearThinking(): void {
    acidHasRealStatus = false;
    if (liveThink !== null) {
      liveThink.remove();
      liveThink = null;
    }
  }

  // -- live colour pickers ------------------------------------------------------
  // One round swatch per colour uniform of the playing effect: it opens the
  // live HSV picker (D-541) and streams every move to the preview and the
  // lights, exactly like a MIDI knob. Reset to the defaults on each new effect.
  const colorsRow = document.createElement("div");
  colorsRow.className = "acid-colors";
  colorsRow.hidden = true;
  function renderColors(uniforms: FxUniform[]): void {
    liveVals.clear();
    swatches.clear();
    const colors = uniforms.filter((u) => u.ui.kind === "color");
    colorsRow.replaceChildren(
      ...colors.map((u) => {
        const item = document.createElement("label");
        item.className = "acid-color";
        const swatch = ColorSwatch({
          value: u.default,
          alpha: u.width >= 4,
          title: u.name.replace(/_/g, " "),
          onInput: (v) => {
            liveVals.set(u.slot, v);
            preview?.setUniform(u.slot, v);
            const c = appState.client;
            if (c?.isConnected) c.live.setUniform(u.slot, v);
          },
        });
        swatches.set(u.slot, swatch);
        const name = document.createElement("span");
        name.textContent = u.name.replace(/_/g, " ");
        item.append(swatch.el, name);
        return item;
      }),
    );
    colorsRow.hidden = colors.length === 0;
  }

  // -- mic + fallback ---------------------------------------------------------
  const micBtn = document.createElement("button");
  micBtn.type = "button";
  micBtn.className = "acid-mic";
  micBtn.setAttribute("aria-label", "Hold to talk");
  micBtn.appendChild(icon("mic"));

  const micHint = document.createElement("div");
  micHint.className = "acid-mic-hint";
  micHint.textContent = "Tap to talk";

  let busy = false;
  let voice: VoiceSession | null = null;
  /** Set by a recognition error so the following end/final doesn't overwrite it. */
  let voiceError: string | null = null;
  let doneTimer: ReturnType<typeof setTimeout> | undefined;

  /** One visible state for the whole surface: idle → listening → thinking → done. */
  type AcidState = "idle" | "listening" | "thinking" | "done" | "busy";
  function setState(state: AcidState, hint?: string): void {
    el.dataset["state"] = state;
    if (doneTimer !== undefined) clearTimeout(doneTimer);
    micBtn.classList.toggle("acid-mic--listening", state === "listening");
    micBtn.classList.toggle("acid-mic--thinking", state === "thinking");
    micBtn.setAttribute("aria-label", state === "listening" ? "Stop listening" : "Tap to talk");
    micHint.textContent =
      hint ??
      (state === "listening"
        ? "Listening… tap when you're done"
        : state === "thinking"
          ? "✨ Making it…"
          : state === "done"
            ? "✓ Done! Tap to try another"
            : "Tap to talk");
    // "Done" relaxes back to idle so the next visitor sees a plain prompt.
    if (state === "done") doneTimer = setTimeout(() => setState("idle"), 8000);
  }
  function setMicListening(on: boolean): void {
    setState(on ? "listening" : busy ? "thinking" : "idle");
  }

  if (voiceSupported()) {
    voice = createVoice({
      onPartial: (t) => {
        micHint.textContent = t || "Listening…";
      },
      onFinal: (t) => {
        const said = t.trim();
        if (said) {
          voiceError = null;
          void ask(said);
          return;
        }
        // Keep an error's hint (web fires onerror THEN onend → onFinal("")).
        if (voiceError !== null) setState("idle", voiceError);
        else setState("idle", "Didn't hear anything — tap and talk");
      },
      onError: (e) => {
        if (e === "not-allowed" || e === "service-not-allowed") {
          voiceError = "Mic is blocked — type it below instead";
          fallback.style.display = ""; // reveal the text box
        } else if (e === "no-speech") voiceError = "Didn't hear anything — tap and talk";
        else if (e === "aborted") voiceError = null;
        else voiceError = "Didn't catch that — tap to try again";
        setState("idle", voiceError ?? undefined);
      },
    });
    // The first tap starts listening (the browser asks for the mic once, here,
    // inside the gesture); a second tap ends the utterance.
    micBtn.addEventListener("click", () => {
      if (busy) return;
      if (voice!.listening) voice!.stop();
      else {
        voiceError = null;
        setState("listening");
        voice!.start();
      }
    });
  }

  // Text fallback when speech recognition isn't available (e.g. Firefox).
  const fallback = document.createElement("form");
  fallback.className = "acid-fallback";
  const fallbackInput = document.createElement("input");
  fallbackInput.type = "text";
  fallbackInput.placeholder = "…or type what you want here";
  fallback.appendChild(fallbackInput);
  fallback.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const said = fallbackInput.value.trim();
    if (said && !busy) {
      fallbackInput.value = "";
      void ask(said);
    }
  });
  // With no speech recognition, hide the inert mic and lean on the text box.
  if (voiceSupported()) {
    fallback.style.display = "none";
  } else {
    micBtn.style.display = "none";
    micHint.textContent = play
      ? "Tap an idea above, or type your own below."
      : "Type below — voice input isn't supported in this browser.";
  }

  overlay.append(top, title, sub);
  if (play) overlay.append(examples);
  overlay.append(feed, colorsRow, busyCard, micBtn, micHint, fallback, freeNote);
  el.append(canvas, scrim, overlay);

  // -- the agent turn ---------------------------------------------------------
  const chatHistory: ChatMessage[] = [];
  // Persisted-log bookkeeping (see chatLogStore) — one session per acid screen.
  const chatLogSessionId = newChatLogSessionId();
  let chatTurns = 0;
  // Agent feedback (docs/design/agent-feedback.md), owner mode only: play mode
  // is for visitors on their own phones, who don't report on the owner's setup.
  const turnHistory = new TurnHistory();
  const feedLog: { role: "user" | "assistant"; text: string }[] = [];
  let agentProvider: string | null = null;
  /** This turn's first AI compile failure: the one-time bubble's subject. */
  let turnCompileFailure: CompileDiagnostic | null = null;
  const feedbackCtx: FeedbackScreenContext = {
    surface: "web-acid",
    history: turnHistory,
    conversation: () => feedLog,
    client: () => appState.client,
  };
  function attachReport(m: HTMLElement, turn: number): void {
    const b = reportButton(() => {
      void openAgentFeedbackSheet(feedbackCtx, turn).then((done) => {
        if (!done) return;
        b.classList.add("afb-report--done");
        b.disabled = true;
        b.lastElementChild!.textContent = done === "sent" ? "Reported" : "Report saved, sending later";
      });
    });
    b.classList.add("acid-report");
    m.appendChild(b);
  }
  let unregisterChatDriver: (() => void) | null = null;

  // "Continue" for a turn that ran out of tool steps (#451; owner mode only).
  let continueBtn: HTMLButtonElement | null = null;
  function clearContinue(): void {
    continueBtn?.remove();
    continueBtn = null;
  }
  function offerContinue(): void {
    clearContinue();
    const b = document.createElement("button");
    b.type = "button";
    b.className = "acid-busy-btn acid-continue";
    b.textContent = "Continue";
    b.addEventListener("click", () => {
      if (busy) return;
      clearContinue();
      void ask("Continue", { resume: true });
    });
    feed.appendChild(b);
    scrollFeed();
    continueBtn = b;
  }

  async function ask(text: string, opts: { resume?: boolean } = {}): Promise<void> {
    if (busy) return;
    const provider = freeAi();
    freeNote.hidden = provider === undefined;
    busyCard.hidden = true;
    clearContinue();
    notSent = null;
    appendMsg("you", text);

    // Ground the turn in the current effect (if any) so refinements build on it.
    // Play mode grounds in the last GOOD effect (what the lights play) and keeps
    // the conversation (each visitor is on their own phone), trimmed to the last
    // ACID_PLAY_HISTORY_WISHES wishes so requests stay quick.
    const groundSource = play ? lastGoodSource : currentSource;
    const ctx = editorContext({
      source: groundSource || "(no effect yet)",
      compileSummary: play
        ? groundSource ? "OK (playing now)" : "nothing playing yet"
        : lastBytecode
          ? `OK — ${lastUniforms.length} uniforms, ${lastBytecode.length} bytes`
          : "nothing compiled yet",
    });
    if (play) trimToRecentWishes(chatHistory, ACID_PLAY_HISTORY_WISHES - 1);
    const historyBefore = chatHistory.length;
    const resume = opts.resume === true && !play && endsWithToolResults(chatHistory);
    const previewNote = play
      ? playMapIsFixture
        ? `\n\nPreview: the fixture's real layout (${currentMap?.leds.length ?? 0} LEDs).`
        : "\n\nPreview: a stand-in grid (the fixture's layout isn't available)."
      : "";
    // pushUserAsk keeps the history well-formed after a turn that stopped on
    // unassessed tool results; a resume adds only the Continue note (#451).
    pushUserAsk(chatHistory, resume ? CONTINUE_NOTE : `${ctx}${previewNote}\n\nUser (spoken): ${text}`);

    busy = true;
    micBtn.disabled = true;
    setState("thinking");
    chatTurns += 1;
    let turnError: string | undefined;
    let turnOutcome: string | undefined;
    const goodBefore = lastGoodSource;
    const recorder = new TurnRecorder({ turn: chatTurns, ask: text, sourceBefore: currentSource });
    feedLog.push({ role: "user", text });
    let replyEl: HTMLElement | null = null;
    showThinking("Thinking");

    let deviceCosts: string | undefined;
    if (!play) {
      try {
        const { table, stored } = await costTableStore.resolveTable();
        deviceCosts = builtinCostsToPrompt(table, stored !== null);
      } catch {
        deviceCosts = undefined;
      }
    }

    try {
      const result = await runChatTurn(
        chatHistory,
        {
          onThinking: () => showThinking("Thinking…"),
          // Live streamed status (thinking → tool verb → the model's summary).
          onStatus: (label) => showThinking(label),
          onToolUse: (name) => {
            clearThinking();
            appendMsg("think", narrateTool(name));
          },
          onSetScript: (source) => onSetScript(source),
          onPrompt: (info) => {
            agentProvider = info.provider;
            recorder.onPrompt(info);
          },
          onTrace: (ev) => recorder.onTrace(ev),
          onCapturePreview: async () => {
            await groupsLinked;
            return capturePreviewPng(provider !== undefined);
          },
          // Tool groups. The free relay allows only set_script, capture_preview,
          // estimate_performance and the two MIDI tools, so measure_on_device and
          // file_bug are configured-provider only (an anonymous visitor must not
          // file GitHub issues). Play mode keeps just set_script: the guard runs
          // the estimate itself, and every extra tool round is another request.
          ...(play
            ? {}
            : {
                onListMidi: async () => midiListSummary(),
                onSetMidiMapping: async (mappings: MidiMappingCall[]) => applyMidiMappings(mappings),
                onEstimatePerformance: async () => estimateFleetReport(),
              }),
          // set_live_uniforms, as in the effect editor (not on the free relay: it
          // accepts only its five DEMO_TOOLS; not in play mode: set_script only).
          ...(provider === undefined && !play
            ? { onSetLiveUniforms: async (call: LiveUniformCall) => applyLiveUniforms(call) }
            : {}),
          ...(provider === undefined && canMeasure(perfDeviceFromClient(appState.client))
            ? { onMeasureOnDevice: async (args: MeasureOnDeviceCall) => measureOnFixture(args) }
            : {}),
          ...(provider === undefined
            ? {
                onFileBug: appFileBugHook({
                  surface: "web-acid",
                  source: () => currentSource,
                  client: () => appState.client,
                  ai: aiSummary,
                  confirm: (issue) => confirmDialog({ ...confirmFilingText(issue), trippy: true }),
                }),
              }
            : {}),
        },
        deviceCosts,
        play ? ACID_PLAY_SYSTEM : ACID_SYSTEM,
        provider,
        {
          ...(play ? { ...ACID_PLAY_TURN, finishAfterScript: scriptAccepted } : {}),
          // The same FIXTURE context and LED groups as the effect editor's agent.
          ...(await aiFixtureTurnOpts(aiView)),
        },
      );
      clearThinking();
      turnOutcome = result.outcome;
      const finalText = result.text;
      if (play && lastGoodSource === goodBefore) {
        // Nothing new reached the lights (compile error / guard): say so kindly.
        appendMsg("agent", "That one didn't come out right, so the lights kept the last effect. Try saying it another way!");
        setState("idle");
        if (result.outcome === "exhausted") chatHistory.length = Math.min(chatHistory.length, historyBefore);
      } else if (result.outcome === "exhausted") {
        // Out of tool steps (#451): never present interim narration as done.
        if (play) {
          // A visitor gets a plain-language note; the conversation is closed off
          // so the next wish starts clean (no unassessed tool results linger).
          chatHistory.push({ role: "assistant", content: [{ type: "text", text: "(Stopped: out of steps.)" }] });
          appendMsg("agent", "Here's what I got to so far — I ran out of steps before finishing it. Ask again to keep tweaking!");
        } else {
          replyEl = appendMsg("agent", describeExhaustedTurn(result));
          offerContinue();
        }
        setState("idle", "Stopped before finishing");
      } else {
        replyEl = appendMsg("agent", finalText || "Done.");
        if (notSent !== null) setState("idle", notSent);
        else setState("done");
      }
    } catch (e) {
      clearThinking();
      turnError = msg(e);
      turnOutcome = "error";
      // Never leave a half-finished turn in a play conversation.
      if (play) chatHistory.length = Math.min(chatHistory.length, historyBefore);
      if (isDemoAiBusy(e)) {
        // Quota / rate limit / every model down or slow: point at the presets.
        busyCard.hidden = false;
        setState("busy", e.retryAfterS ? `Try again in ${Math.ceil(e.retryAfterS)}s` : "Try again in a minute");
      } else {
        replyEl = appendMsg("agent", play ? "Hmm, that didn't work — try again, or pick a preset!" : `Hmm, that didn't work: ${turnError}`);
        setState("idle");
        // Tools already ran before the failure: resume from their results.
        if (!play && endsWithToolResults(chatHistory)) offerContinue();
      }
    } finally {
      busy = false;
      micBtn.disabled = false;
      const reply = replyEl?.textContent ?? "";
      feedLog.push({ role: "assistant", text: reply });
      while (feedLog.length > 40) feedLog.shift();
      const trace = recorder.finish({ reply, outcome: turnOutcome ?? "complete", error: turnError, sourceAfter: currentSource });
      turnHistory.push(trace);
      if (replyEl && !play && provider === undefined) attachReport(replyEl, trace.turn);
      // Automatic compile-error reports are opt-in (D-867): the first AI compile
      // failure on this install offers them, once.
      const cf = turnCompileFailure;
      turnCompileFailure = null;
      if (cf && !play) {
        const bubble = maybeCompileFailureBubble({
          diagnostic: cf,
          ...(provider === undefined
            ? { onSend: () => void openAgentFeedbackSheet(feedbackCtx, trace.turn, { initialReasons: ["stuck"], initialNote: compileFailureNote(cf) }) }
            : {}),
        });
        if (bubble) feed.appendChild(bubble);
      }
      scrollFeed();
      // Snapshot the transcript for off-device debugging. Best-effort.
      void chatLogStore.record({
        id: chatLogSessionId,
        screen: "acidMode",
        effectId: ACID_EFFECT_ID,
        effectName: "Acid Mode",
        turns: chatTurns,
        errored: turnError !== undefined,
        lastError: turnError,
        outcome: turnOutcome,
        messages: chatHistory,
      });
    }
  }

  // -- tool fulfilment (headless) --------------------------------------------
  async function onSetScript(source: string): Promise<string> {
    currentSource = source;
    const r = await worker.compile(source);
    // Compile failures after AI edits (feedback/compileFailure.ts). Every compile
    // here is the AI's; play mode is a visitor's phone, which never chose this.
    if (!play) {
      turnCompileFailure ??= recordEditorCompile("web-acid", {
        source,
        ok: r.ok,
        diagnostics: r.diagnostics,
        origin: "agent",
        ...(r.compilerUnavailable !== undefined ? { unavailable: true } : {}),
        provider: agentProvider,
        conversation: () => feedLog,
      });
    }
    if (!r.ok && r.compilerUnavailable !== undefined) {
      // The compiler bundle couldn't be downloaded (a network problem, retried
      // in the background): not the script's fault. Keep the last good effect,
      // apply this one once the download lands, and tell the agent so.
      pendingAfterDownload = true;
      return compilerUnavailableToolResult(r.compilerUnavailable);
    }
    pendingAfterDownload = false;
    if (!r.ok) {
      const first = r.diagnostics[0];
      lastBytecode = null;
      return `Compile failed${first ? ` — line ${first.line}: ${first.msg}` : ""}. Fix and retry.`;
    }
    // Play mode: refuse a dark or hopelessly slow effect before it touches the
    // preview or the fixture, so the last good effect keeps playing.
    if (play) {
      const refused = await playGuard(r.bytecode, r.uniforms);
      if (refused !== null) {
        appendMsg("think", "🔁 Not quite right — trying again");
        return refused;
      }
    }
    lastBytecode = r.bytecode;
    lastWarnings = r.warnings ?? [];
    lastUniforms = r.uniforms;
    lastGoodSource = source;
    await swapPreview(r.bytecode, r.uniforms);
    midiRouter.setManifest(r.uniforms);
    midiStore.autoBind(ACID_EFFECT_ID, r.uniforms.filter(isAutoBindable).map((u) => u.name));

    // Persist so the effect survives the session + is findable in the library
    // (not for a kiosk visitor: their phone's library is not the owner's).
    if (!play) void persistSource(source);

    // Upload to the device (with default uniform values), if connected. If not,
    // it goes out as soon as a device connects (the appState listener below).
    let deviceNote =
      "NOT SENT: no device is connected yet — it's in the preview only, NOT on the lights (don't say it's playing); it will be sent automatically as soon as a device connects";
    let groupNote = "";
    const c = appState.client;
    if (c?.isConnected) {
      const up = await uploadToDevice(c, r.bytecode, r.uniforms);
      if (up === null) groupNote = sentGroupNote(uploadGroupWarnings);
      deviceNote =
        up === null
          ? "SENT: uploaded and now playing on your device"
          : up === UNANSWERED
            ? "NOT CONFIRMED: the device didn't answer, so it may or may not be on the lights (don't say it's playing). The user was told how to try again"
            : `NOT SENT: the upload failed (${up}) — it is NOT on the lights`;
    } else {
      appendMsg("think", "💡 Wrote it — it'll go to your lights when one connects");
    }
    return `Compiled OK — ${r.uniforms.length} uniforms, ${r.bytecode.length} bytes; ${deviceNote}.${groupNote}${warningsFeedback(r.warnings)}`;
  }

  /** set_live_uniforms (#452), as in the effect editor: change only the named live
   * values — preview, the colour swatches, and the fixture when it plays this effect. */
  function applyLiveUniforms(call: LiveUniformCall): string {
    const live = lastUniforms.map((u) => ({ slot: u.slot, value: liveVals.get(u.slot) ?? u.default }));
    const plan = planLiveUniformChange(lastUniforms, live, call);
    const c = appState.client;
    const playing = uploadedFxb !== null && uploadedTo === deviceStore.activeId();
    const device = liveDeviceSink({
      demo: false,
      connected: c?.isConnected ?? false,
      runningEffectId: playing ? ACID_EFFECT_ID : null,
      effectId: ACID_EFFECT_ID,
      pushedCurrent: lastBytecode !== null && uploadedFxb === lastBytecode,
    });
    for (const ch of plan.changes) {
      liveVals.set(ch.slot, ch.to);
      swatches.get(ch.slot)?.set(ch.to);
      preview?.setUniform(ch.slot, ch.to);
      if (c?.isConnected && (device === "sent" || device === "sent-maybe-stale")) c.live.setUniform(ch.slot, ch.to);
    }
    return describeLiveUniformResult(plan, {
      preview: preview !== null,
      device,
      midiBound: midiStore.bindings(ACID_EFFECT_ID),
    });
  }

  let uploadSeq = 0;
  /** LED groups the last sent effect uses that the lamp lacks. */
  let uploadGroupWarnings: readonly string[] = [];
  /** The last upload didn't make it (or wasn't confirmed): the turn doesn't end in "Done". */
  let notSent: string | null = null;
  /** Upload a compiled program + its default uniforms; null on success, else the
   * error. Shared by set_script and the push-on-connect path. */
  async function uploadToDevice(c: NonNullable<typeof appState.client>, bytecode: Uint8Array, uniforms: FxUniform[]): Promise<string | null> {
    const upload = ++uploadSeq;
    notSent = null;
    const sent = (): void => {
      if (notSent !== null && !busy && el.dataset["state"] === "idle") setState("done");
      notSent = null;
      uploadedFxb = bytecode;
      uploadedTo = deviceStore.activeId();
      // Defaults, except colours the user has picked live since (same program).
      const defaults = uniforms.map((u) => ({ slot: u.slot, value: liveVals.get(u.slot) ?? u.default }));
      if (defaults.length > 0) c.setUniforms(defaults);
      appendMsg("think", "📤 Sent it to your lights");
    };
    try {
      const groupWarns = await withDeviceLock(async () => {
        // LED groups: the fixture's group module first, so the load links the first frame.
        const warns = await linkGroupsBeforeSend(c, bytecode);
        await c.submitEffect(ACID_EFFECT_ID, bytecode, true);
        return warns;
      });
      toastGroupWarnings(groupWarns);
      uploadGroupWarnings = groupWarns;
      sent();
      return null;
    } catch (e) {
      notSent = e instanceof UploadUnansweredError ? "No answer from your lights" : "Not sent to your lights";
      if (e instanceof UploadUnansweredError) {
        const note = appendMsg("think", `⚠️ ${e.message}`);
        // The lamp loaded it after all: say so, unless a newer upload reports for itself.
        void e.late.then(() => {
          note.remove();
          if (upload === uploadSeq && appState.client === c && c.isConnected) sent();
        });
        return UNANSWERED;
      } else {
        appendMsg("think", "⚠️ Couldn't reach your device");
      }
      return msg(e);
    }
  }

  /** A device connected (or the session became ready) after the last effect was
   * written: send it now, so the user doesn't have to leave and come back.
   * Acid Mode always plays what it writes (set_script uploads unconditionally),
   * so this is not gated on the editor's auto-push toggle; the dedupe is the
   * editor's (effects/editor/autoPush.ts), per device. */
  let wasConnected = appState.client?.isConnected ?? false;
  function pushOnConnect(): void {
    const c = appState.client;
    const connected = c?.isConnected ?? false;
    const push = shouldPushOnConnect({
      autoPush: true,
      connected,
      wasConnected,
      compiled: lastBytecode,
      pushed: { fxb: uploadedFxb, device: uploadedTo },
      device: deviceStore.activeId(),
    });
    wasConnected = connected;
    if (push && c && lastBytecode) void uploadToDevice(c, lastBytecode, lastUniforms);
  }

  /** Run a candidate on a throwaway preview: sample a few frames for darkness and
   * estimate its C6 cost for an unmapped curtain + rope (playGuard.ts). */
  async function playGuard(bytecode: Uint8Array, uniforms: FxUniform[]): Promise<string | null> {
    const frames: Uint8Array[] = [];
    if (currentMap !== null && positions !== null) {
      let probe: FxPreview | null = null;
      try {
        probe = await FxPreview.create(bytecode);
        for (const u of uniforms) probe.setUniform(u.slot, u.default);
        if (currentTopo !== null) probe.setTopology(currentTopo);
        // (An effect that lights only some groups isn't dark.)
        await linkFixtureGroups(probe, bytecode, aiView);
        const n = currentMap.leds.length;
        // Advance ~2 s at 30 fps, sampling a few frames (fade-ins start dark).
        for (let f = 0; f <= 60; f++) {
          probe.tick(f / 30, 1 / 30, f, n);
          if (f === 1 || f === 20 || f === 40 || f === 60) frames.push(probe.shadeAll(positions).slice());
        }
      } catch {
        // A preview failure is not proof of darkness; let the estimate decide.
      } finally {
        probe?.dispose();
      }
    }
    let fraction = Number.NaN;
    try {
      const leds = Math.max(currentMap?.leds.length ?? 0, ACID_PLAY_BUDGET_LEDS);
      const target = connectedEstimate(connectedLamp(appState.client), await costTableStore.list(), leds).targets[0];
      // Only a cost model calibrated on the user's board may refuse an effect as
      // too slow: the uncalibrated simulator is noise (lag beats a cut-out, and
      // the fixture's measurement is the gold standard).
      if (!target?.calibrated) {
        fraction = 0;
      } else {
        const est = estimateAcrossDevices(bytecode, [target]);
        fraction = est.binding?.budget.fraction ?? Number.NaN;
      }
    } catch {
      fraction = 0; // no cost model available: don't block on it
    }
    return guardVerdict({ frames, budgetFraction: fraction, maxBudgetFraction: ACID_PLAY_MAX_BUDGET_FRACTION });
  }

  /** Save the acid effect to the library under a stable id (create if new).
   * `effectStore.save` no-ops for an unknown id, so create it the first time. */
  async function persistSource(source: string): Promise<void> {
    try {
      const existing = await effectStore.get(ACID_EFFECT_ID);
      if (existing) await effectStore.save(ACID_EFFECT_ID, source);
      else {
        const now = new Date().toISOString();
        await effectStore.createWithId({
          id: ACID_EFFECT_ID,
          name: ACID_EFFECT_NAME,
          source,
          tags: ["acid"],
          createdAt: now,
          updatedAt: now,
        });
      }
    } catch {
      // Persistence is best-effort; a failed save must not break the session.
    }
  }

  async function swapPreview(bytecode: Uint8Array, uniforms: FxUniform[]): Promise<void> {
    preview?.dispose();
    preview = await FxPreview.create(bytecode);
    previewFxb = bytecode;
    if (disposed) {
      preview.dispose();
      preview = null;
      return;
    }
    for (const u of uniforms) preview.setUniform(u.slot, u.default);
    renderColors(uniforms);
    if (currentTopo !== null) preview.setTopology(currentTopo);
    linkPreviewGroups();
    startT = performance.now();
    frame = 0;
  }

  /** Render the live preview to a PNG data URL for the vision tool (a bounded
   * JPEG for the free relay, which caps request size). */
  function capturePreviewPng(bounded = false): string {
    if (preview !== null && mapView !== null && currentMap !== null && positions !== null) {
      const time = (performance.now() - startT) / 1000;
      preview.tick(time, 1 / 60, frame++, currentMap.leds.length);
      mapView.setLedColors(preview.shadeAll(positions));
    }
    return bounded ? captureDemoPreview(canvas) : canvas.toDataURL("image/png");
  }

  function midiListSummary(): string {
    return sharedMidiListSummary({
      uniforms: lastUniforms,
      semantics: midiStore.semantics(),
      bindings: midiStore.bindings(ACID_EFFECT_ID),
      midiEnabled: midiManager.enabled,
    });
  }

  function applyMidiMappings(mappings: MidiMappingCall[]): string {
    const { applied, skipped } = validateMidiMappings(mappings, lastUniforms);
    midiStore.replaceBindings(ACID_EFFECT_ID, applied);
    return `Applied ${applied.length} mapping(s)${skipped.length ? `; skipped ${skipped.join(", ")}` : ""}.`;
  }

  async function estimateFleetReport(): Promise<string> {
    if (lastBytecode === null) return "Nothing compiles yet — author an effect first.";
    const fallbackLeds = currentMap ? currentMap.leds.length : 256;
    const { targets, noModelFor, noDevice } = await resolveFleetTargets(fallbackLeds, connectedLamp(appState.client));
    if (noModelFor) return noModelEstimateToolResult(noModelFor, canMeasure(perfDeviceFromClient(appState.client)));
    return describeFleet(
      estimateAcrossDevices(lastBytecode, targets),
      { bytecode: lastBytecode, source: currentSource, warnings: lastWarnings },
      noDevice,
    );
  }

  /** measure_on_device: set_script already uploads, so this usually just
   * captures the device's perf stream for the playing program. */
  async function measureOnFixture(args: MeasureOnDeviceCall): Promise<string> {
    const bytecode = lastBytecode;
    if (bytecode === null) return "Nothing compiles yet — author an effect first.";
    const { table, stored } = await costTableStore.resolveTable();
    const { values, unknown } = resolveUniforms(args.uniforms, lastUniforms);
    const r = await measureOnDevice(perfDeviceFromClient(appState.client), {
      effectId: ACID_EFFECT_ID,
      bytecode,
      alreadyRunning: uploadedFxb === bytecode,
      seconds: args.seconds,
      uniforms: values,
      table,
      calibrated: stored !== null,
      predict: (ledCount) => {
        const est = estimateFrameTime({ bytecode, ledCount, table });
        return { totalMs: est.totalMs, lowMs: est.errorBand.lowMs, highMs: est.errorBand.highMs };
      },
    });
    if (r.deployed) {
      uploadedFxb = bytecode;
      uploadedTo = deviceStore.activeId();
    }
    return unknown.length > 0 ? `${r.text}\n(Ignored unknown uniforms: ${unknown.join(", ")}.)` : r.text;
  }

  // -- map + animation loop ---------------------------------------------------
  function loadMap(map: OutputMap, topology?: Topology): void {
    mapView?.setMesh(null);
    currentMap = map;
    positions = new Float32Array(map.leds.length * 3);
    for (let i = 0; i < map.leds.length; i++) {
      const p = map.leds[i]!.xyz;
      positions[i * 3] = p[0];
      positions[i * 3 + 1] = p[1];
      positions[i * 3 + 2] = p[2];
    }
    if (mapView === null) {
      mapView = new MapView(canvas, map);
      // Acid Mode is a full-screen immersive visual — drop the solver-stats
      // footer + "drag orbit …" hint regardless of the Appearance default.
      mapView.showStats = false;
      mapView.setLedColors(new Uint8Array(map.leds.length * 3));
      mapView.start();
    } else {
      mapView.update(map);
      mapView.setLedColors(new Uint8Array(map.leds.length * 3));
    }
    void refreshTopology(map, topology);
  }

  async function refreshTopology(map: OutputMap, topology?: Topology): Promise<void> {
    const token = ++topoToken;
    let topo = topology;
    if (topo === undefined) {
      topo = await extractTopology(map).catch(() => undefined);
    }
    if (token !== topoToken || disposed || currentMap !== map) return;
    currentTopo = deriveLedTopology(map, topo);
    preview?.setTopology(currentTopo);
  }

  function tick(t: number): void {
    raf = requestAnimationFrame(tick);
    const dt = lastT === 0 ? 16 : Math.min(100, t - lastT);
    lastT = t;
    if (preview === null || mapView === null || currentMap === null || positions === null) return;
    const time = (t - startT) / 1000;
    preview.tick(time, dt / 1000, frame++, currentMap.leds.length);
    mapView.setLedColors(preview.shadeAll(positions));
  }

  /** Show the connected fixture's own layout (the map it stores; play mode's screen
   * fetched it already, else fetch it now), so the preview and the AI's FIXTURE context
   * are the lights the effect goes to. Keeps the current backdrop when there's no
   * fixture or it has no map. */
  let playMapIsFixture = false;
  function linkPreviewGroups(): void {
    const vm = preview;
    const view = aiView;
    if (vm && previewFxb) groupsLinked = linkFixtureGroups(vm, previewFxb, view, () => preview === vm && aiView === view);
  }
  function showView(view: AiFixtureView): void {
    aiView = view;
    linkPreviewGroups();
  }
  let fixtureMapClient: unknown = null;
  async function loadFixtureMap(): Promise<void> {
    const c = appState.client;
    // Only once connected: a client still connecting has no map to read yet, and
    // claiming it here would stop the retry when it connects.
    if (!c?.isConnected || c === fixtureMapClient) return;
    fixtureMapClient = c;
    try {
      // Play mode imports the fixture's map (its screen needs it); otherwise only
      // read it, as the effect editor does (deviceMaps.probe): a map already in the
      // library, or a small unsaved one the probe pulled.
      let id: string | null = null;
      let unsaved: { map: OutputMap; topology?: Topology; name: string } | null = null;
      if (play) id = await deviceMaps.ensureLocal(c);
      else {
        const state = await deviceMaps.probe(c);
        if (state.kind === "saved") id = state.local.id;
        else if (state.kind === "unsaved" && state.bundle?.map) {
          unsaved = { map: state.bundle.map, name: deviceMapTitle(state.info) };
          if (state.bundle.topology) unsaved.topology = state.bundle.topology;
        }
      }
      if (unsaved) {
        if (disposed || appState.client !== c) return;
        loadMap(unsaved.map, unsaved.topology);
        mapView?.setMesh(null);
        playMapIsFixture = true;
        showView({ map: unsaved.map, topology: unsaved.topology ?? null, source: { kind: "device", name: unsaved.name } });
        return;
      }
      const rec = id ? await mapStore.get(id) : undefined;
      if (disposed || appState.client !== c || !rec) return;
      loadMap(rec.map, rec.topology);
      mapView?.setMesh(rec.mesh ?? null);
      playMapIsFixture = true;
      showView({ map: rec.map, topology: rec.topology ?? null, groups: rec.groups ?? null, source: { kind: "device", name: rec.name } });
    } catch {
      // No stored map / older firmware / link dropped: the grid stays.
    }
  }

  // Pick the most-recent map for the backdrop, else a sample fixture.
  async function initMap(): Promise<void> {
    // Play mode: a serpentine grid reads like the curtain (and doubles as the
    // darkness probe's positions) until the connected fixture's own layout loads.
    const sample = (kind: "grid" | "tree"): void => {
      const m =
        kind === "grid"
          ? generateFixture("grid", { count: 240, seed: 31, jitterFrac: 0.04 })
          : generateFixture("tree", { count: 160, seed: 3, jitterFrac: 0.06 });
      loadMap(m);
      showView({ map: m, source: { kind: "sample" } });
    };
    if (play) {
      sample("grid");
      void loadFixtureMap();
      return;
    }
    // Otherwise the selected (or most recent) library map until the connected
    // fixture's own map loads.
    try {
      const id = appState.selectedMapId ?? (await mapStore.list({ sort: "updated" }))[0]?.id ?? null;
      const rec = id ? await mapStore.get(id) : undefined;
      if (disposed) return;
      if (rec && !playMapIsFixture) {
        loadMap(rec.map, rec.topology);
        mapView?.setMesh(rec.mesh ?? null);
        showView({
          map: rec.map,
          topology: rec.topology ?? null,
          groups: rec.groups ?? null,
          source: { kind: "library", name: rec.name, deviceConnected: deviceConnected() },
        });
      } else if (!rec && !playMapIsFixture) sample("tree");
    } catch {
      if (!disposed && !playMapIsFixture) sample("tree");
    }
    void loadFixtureMap();
  }

  // The effect compiler's download (fx/wasmLoad.ts): fetch it as soon as Acid Mode
  // opens (the first wish shouldn't wait on it), say plainly when it fails and is
  // being retried, and apply the agent's script once it lands.
  let compilerNote: HTMLElement | null = null;
  const unsubCompiler = worker.onStatus((s) => {
    if (disposed) return;
    // A first download that just works stays quiet.
    const text = s.phase === "downloading" ? null : compilerStatusText(s);
    if (text) {
      if (compilerNote?.isConnected) compilerNote.textContent = text;
      else compilerNote = appendMsg("think", text);
    }
    if (s.phase === "ready") compilerNote = null;
    if (s.phase === "ready" && s.recovered && pendingAfterDownload && currentSource) {
      pendingAfterDownload = false;
      void onSetScript(currentSource);
    }
  });

  return {
    el,
    onMount: () => {
      worker.warm();
      void initMap();
      raf = requestAnimationFrame(tick);
      midiRouter.attach();
      enableIfMapped(hasNamedControls());
      // Remote chat drive (repro-on-device): feed queued prompts into ask().
      unregisterChatDriver = registerChatDriver((text) => ask(text));
      freeNote.hidden = isAiConfigured();
      if (!play && !isAiConfigured()) {
        appendMsg("agent", "Using the free AI — no setup needed. (Add your own in ⋯ → AI settings for more.)");
      }
    },
    onUnmount: () => {
      disposed = true;
      unregisterChatDriver?.();
      kioskExtra?.dispose?.();
      if (doneTimer !== undefined) clearTimeout(doneTimer);
      cancelAnimationFrame(raf);
      unsubPill();
      unsubCompiler();
      midiRouter.detach();
      voice?.stop();
      preview?.dispose();
      mapView?.stop();
      worker.dispose();
      toast("Left Acid Mode");
    },
  };
}
