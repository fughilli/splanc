/**
 * In-shell effect editor (replaces the detached /editor.html) — a first-class,
 * routed screen at #/effects/edit/:id. It loads the effect's `source` from the
 * EffectStore, compiles it off-thread (FxCompilerWorker) on idle, previews it
 * with the EXACT firmware VM (FxPreview) over a map, and autosaves edits back to
 * the store. When a device is connected (appState.client) it can push the
 * compiled .fxb and live uniform values.
 *
 * Editor features (see the task brief):
 *  1. A compile status chip that reflects the worker compile lifecycle
 *     (compiling… → ✓ compiled · N uniforms · M bytes / ✕ line L: msg), made
 *     visible the instant a compile is kicked off and race-safe against
 *     superseded compiles.
 *  2. A collapsible disassembly panel, refreshed on each successful compile —
 *     the .fxb is disassembled by the AUTHORITATIVE Rust disassembler exposed
 *     through the compiler wasm (fx_disassemble) via the worker.
 *  3. A lightweight syntax-highlight overlay (transparent textarea over a
 *     <pre><code> backdrop, see highlight.ts) — no heavy editor dependency.
 *  4. An interactive AI CHAT panel driving a tool-use loop (set_script /
 *     capture_preview vision + MIDI-mapping tools) against api.anthropic.com
 *     (BYO key).
 *  5. Key config moved into a ⋯ overflow menu in the
 *     editor header (out of the main body).
 *  6. A MIDI pane (FUG-9): bind hardware controls to this effect's uniforms via
 *     the mapping layer (never the source), with an AI "Remap" button. The
 *     shared MidiRouter moves the uniform controls live as knobs turn.
 */

import { linkGroupsBeforeSend, toastGroupWarnings } from "../../fx/groupSend";
import { CreditsConsentDeclined } from "../../effects/ai/creditsConsent";
import { forgetCreditsSession, formatCredits, isOutOfCredits, isSignedOut, takeLowBalanceWarning } from "../../effects/ai/providers/credits";
import { openCreditsFlow } from "./creditsFlow";
import type { OutputMap, Topology } from "@ledmapper/protocol";
import {
  FxPreview,
  deriveLedTopology,
  warningsFeedback,
  type FxCompiled,
  type FxDiagnostic,
  type FxUniform,
  type LedTopology,
} from "../../fx/preview";
import { applyClockUniforms, clockBindings } from "../../fx/clockUniforms";
import { ClockScrubber } from "../../effects/editor/clockScrubber";
import { MapView } from "../mapview";
import { generateFixture } from "../../effects/fixtures";
import { extractTopology } from "../../topology/extract";
import { FxCompilerWorker } from "../../effects/editor/compiler";
import { compilerStatusText, compilerUnavailableToolResult } from "../../fx/wasmLoad";
import { UniformPanel } from "../../effects/editor/uniform-panel";
import { deviceHasEffectStore, storeErrorText } from "../../net/effectStore";
import { CONTROLS_UNAVAILABLE_TEXT } from "../../net/uniformsGate";
import { sceneUniformValues, type EffectScene } from "../../effects/scene";
import { highlight } from "../../effects/editor/highlight";
import { formatFx } from "../../effects/editor/format";
import {
  closeBraceEdit,
  diagnosticsHtml,
  indentEdit,
  newlineEdit,
  rowColAt,
  type Mark,
  type TextEdit,
} from "../../effects/editor/editing";
import { complete, type CompletionItem } from "../../effects/editor/completions";
import {
  CONTINUE_NOTE,
  describeExhaustedTurn,
  editorContext,
  endsWithToolResults,
  pushUserAsk,
  runChatTurn,
  type ChatMessage,
  type ChatTraceEvent,
  type ChatTurnResult,
  type MidiMappingCall,
  type MeasureOnDeviceCall,
} from "../../effects/ai/generate";
import {
  describeLiveUniformResult,
  describeLiveUniforms,
  liveDeviceSink,
  planLiveUniformChange,
  retainedLiveNote,
  type LiveUniformCall,
} from "../../effects/ai/liveUniforms";
import {
  draftNotice,
  holdAgentAutoPush,
  optimizeAsk,
  type AgentTurnEnd,
  type DraftAction,
  type DraftBudget,
} from "../../effects/ai/agentDraft";
import { isAiConfigured, getAiConfig } from "../../effects/ai/provider";
import { isFreeTierLimit, OpenRouterError } from "../../effects/ai/providers/openrouter";
import { takePendingAsk } from "../../effects/ai/tiers";
import { openModelSetup } from "./aiTierSheet";
import { resolveFleetTargets } from "../../effects/fleet";
import { estimateAcrossDevices, describeFleet } from "../../effects/multiDevice";
import { estimateFrameTime, DEFAULT_BUDGET_MODEL, type BudgetModel } from "../../effects/costModel";
import { budgetFromEstimate } from "../../effects/budget";
import { costTableStore } from "../../store/costTableStore";
import { builtinCostsToPrompt } from "../../effects/perfContext";
import {
  canMeasure,
  measureOnDevice,
  perfDeviceFromClient,
  resolveUniforms,
  deviceGate,
  withDeviceLock,
} from "../../effects/devicePerf";
import { BudgetBar } from "./budgetBar";
import { MidiRouter, isAutoBindable } from "../../midi/router";
import {
  MIDI_REMAP_PROMPT,
  midiListSummary as sharedMidiListSummary,
  validateMidiMappings,
} from "../../midi/agentSummary";
import { MidiMapPanel } from "../../effects/editor/midi-panel";
import { midiStore } from "../../store/midiStore";
import { midiManager } from "../../midi/manager";
import { effectStore, isBuiltinEffect } from "../../store/effectStore";
import { deviceEffects } from "../../store/deviceEffects";
import { KeypointStrip } from "./keypointStrip";
import { deviceStore } from "../../store/deviceStore";
import {
  bytesEqual,
  needsPush,
  pushOutcomeNote,
  readAutoPush,
  shouldPushOnConnect,
  uncalibratedEstimateToolResult,
  writeAutoPush,
  type PushOutcome,
} from "../../effects/editor/autoPush";
import { chatLogStore, newChatLogSessionId } from "../../store/chatLogStore";
import { registerChatDriver } from "../../net/remoteChat";
import { mapStore } from "../../store/mapStore";
import { DEVICE_MAP, initialPreviewMap, learnDeviceMap, pickMap, pickedMap } from "../../store/previewMap";
import { deviceMapTitle, deviceMaps } from "./deviceMapCard";
import { openConnectionSheet } from "./deviceSheet";
import { aiFixtureTurnOpts, deviceConnected, linkFixtureGroups, type AiFixtureView } from "./aiFixture";
import { renderSettings } from "../../store/appearance";
import { appState } from "../app/state";
import { UPLOAD_HELP_TOAST_MS, UploadUnansweredError } from "../../net/client";
import { EffectNotPlayed, isReplaced } from "../../net/effectLane";
import { meshMemberName } from "../../store/meshSession";
import { progressWords } from "../effectProgress";
import { nodeLabel } from "./meshModel";
import { Button, IconButton, Sheet, confirmDialog, icon, toast, type IconName } from "../kit";
import { isImeComposing } from "../kit/keyboard";
import { aiSummary, appFileBugHook, confirmFilingText } from "../../bugs/appBugReport";
import { TurnHistory, TurnRecorder } from "../../feedback/agentTrace";
import type { FeedbackScreenContext } from "../../feedback/appFeedback";
import { recordEditorCompile } from "../../feedback/appCompileTelemetry";
import type { CompileDiagnostic } from "../../feedback/compileFailure";
import { compileFailureNote, maybeCompileFailureBubble } from "./compileFailureBubble";
import { openAgentFeedbackSheet, reportButton } from "./agentFeedbackSheet";
import { mountEffectsTour } from "../guide/effectsTour";
import { captureDemoPreview, makeDemoProvider } from "../../effects/ai/providers/demo";
import { FxLayout, NARROW_QUERY } from "../../effects/editor/layout";
import { setMenuOpen } from "../../effects/editor/menuMotion";
import { DocsPanel } from "../../effects/editor/docs-panel";
import { insertSnippetEdit, termAt } from "../../effects/editor/docs";
import { SelectionActions, type SelectionAction } from "../../effects/editor/selection-actions";
import { ExplainView } from "../../effects/editor/explainView";
import { ChatVoice } from "../../effects/editor/chatVoice";
import { appSpeaker, speakingNarrator } from "../../effects/ai/tts";
import { appKokoro } from "../../effects/ai/kokoro";
import { createVoice } from "../acid/voice";
import { kokoroFirstUseSheet } from "./voiceSettings";
import type { ExplainStep } from "../../effects/ai/explain";
import { WatchController } from "../../effects/editor/watch-panel";
import { VideoTexturePanel } from "../../effects/editor/videoTexture";
import { FxDebugPanel } from "../../effects/editor/fxDebugPanel";
import { renderMarkdown } from "../markdown";
import { loadChat, saveChat, clearChat, type ChatTranscriptEntry } from "../../store/chatStore";
import type { Router, Screen } from "../app/router";

const COMPILE_DEBOUNCE_MS = 300;
const SAVE_DEBOUNCE_MS = 800;
/** Apple keyboards label the format shortcut ⌘⇧F; everything else Ctrl+Shift+F. */
const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** window.localStorage, or null where touching it throws (blocked storage). */
function safeLocalStorage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}


export interface EffectEditorPage extends Screen {
  header: { title: HTMLElement; action: HTMLElement };
}

export function EffectEditorScreen(router: Router, effectId: string, screenOpts: { demo?: boolean } = {}): EffectEditorPage {
  let disposeTour: (() => void) | undefined;
  const chatAbort = new AbortController();
  const demoProvider = screenOpts.demo && !isAiConfigured() ? makeDemoProvider() : undefined;
  const el = document.createElement("div");
  el.className = "screen screen--fxedit";

  // -- live state -----------------------------------------------------------
  const worker = new FxCompilerWorker();
  // Fetch the compiler as soon as the editor opens, and narrate its download
  // (fx/wasmLoad.ts): "Downloading the effect compiler…" while a compile waits on
  // it, "couldn't download — retrying" on a flaky network, and a recompile once a
  // retried download lands (no edit needed to recover).
  worker.onStatus((s) => {
    if (disposed) return;
    const text = compilerStatusText(s);
    if ((s.phase === "downloading" || s.phase === "retrying") && text && statusEl.classList.contains("fxedit-status--busy")) {
      setStatusCompiling(text);
    } else if (s.phase === "failed" && text) {
      setStatusErr(text);
    } else if (s.phase === "ready" && s.recovered) {
      toast("Effect compiler downloaded");
      scheduleCompile();
    }
  });
  worker.warm();
  let currentMap: OutputMap | null = null;
  let mapView: MapView | null = null;
  // Preview grid/triad state, seeded from the Appearance defaults and toggled by
  // the view chips; applied to mapView whenever it's (re)created.
  let previewGrid = false;
  let previewTriad = false;
  let positions: Float32Array | null = null;
  let preview: FxPreview | null = null;
  // The Watch pane (D-541 PR 11): its own VM on the host watch build, fed the
  // live preview's inputs; it also owns pause / step / scrub of the preview.
  let watchCtl: WatchController | null = null;
  /** The preview clock while paused (s); resuming continues from it. */
  let pausedTime = 0;
  /** The source of the last clean compile (what the live preview runs). */
  let lastCompiledSrc = "";
  // Per-LED topology (led.seg/s/branch) for the current map, so the preview
  // matches the device. Recomputed async on map change; token guards staleness.
  let currentTopo: LedTopology | null = null;
  /** The program {@link preview} runs. */
  let previewFxb: Uint8Array | null = null;
  /** The map the preview shows, as the AI turn's target fixture (aiFixture.ts). */
  let aiView: AiFixtureView | null = null;
  /** The groups going into the preview (capture_preview waits for them). */
  let groupsLinked: Promise<void> = Promise.resolve();
  // The map's raw topology (stored or extracted) and the last good compile: the
  // FX debugger compares the device against the preview's own inputs + names
  // the VM's slots from the compiler's symbol table.
  let currentRawTopo: Topology | null = null;
  let lastCompiled: FxCompiled | null = null;
  // FX debugger overlay: device colours shown instead of the live preview, LED
  // rings, the selected LED and the tap handler (applied to each new MapView).
  let debugColors: Uint8Array | null = null;
  let debugMarks: Map<number, string> | null = null;
  let debugSelected: number | null = null;
  let debugPick: ((index: number) => void) | null = null;
  let topoToken = 0;
  let lastT = 0;
  let frame = 0;
  let startT = 0;
  let compileTimer: number | null = null;
  let saveTimer: number | null = null;
  let compileSeq = 0;
  // Latest successful-compile artefacts, fed to the AI as turn context.
  let lastCompileSummary = "not compiled yet";
  let lastDisassembly = "";
  let lastBytecode: Uint8Array | null = null;
  /** The last clean compile's warnings (the estimate's findings read the perf ones). */
  let lastWarnings: { line: number; col: number; msg: string }[] = [];
  // The .fxb last successfully pushed to the device — auto-push skips a compile
  // whose bytecode is byte-identical (e.g. a whitespace edit) so it doesn't
  // needlessly re-flash the device.
  let lastPushedFxb: Uint8Array | null = null;
  // …and the device it went to: a different device connecting still needs it.
  let lastPushedDevice: string | null = null;
  // What the latest clean compile did on the fixture (sent / not, and why): the
  // set_script result reports it, so the AI can't claim a push that didn't happen.
  let lastPushOutcome: Promise<PushOutcome> | null = null;
  let chatBusy = false;
  // An AI draft auto-push held back for being over budget (#443).
  let heldDraft: Uint8Array | null = null;
  // Chat persists per effect across navigation (restored below; saved each turn;
  // cleared only via "New chat"). `history` is the API conversation; `transcript`
  // is the visible bubble log.
  const chatSnapshot = loadChat(effectId);
  const chatHistory: ChatMessage[] = chatSnapshot.history;
  const transcript: ChatTranscriptEntry[] = chatSnapshot.transcript;
  // Persisted-log bookkeeping: one session id per editor screen; snapshot the
  // transcript after every turn so a failed agent run can be pulled off-device.
  const chatLogSessionId = newChatLogSessionId();
  let chatTurns = 0;
  // Agent feedback (docs/design/agent-feedback.md): the last few turns' traces,
  // in memory only, so a thumbs-down can report exactly what the AI did.
  const turnHistory = new TurnHistory();
  // Compile failures after AI edits (feedback/compileFailure.ts): set while the
  // AI's set_script compiles, so only its edits are ever recorded.
  let agentCompile = false;
  let agentProvider: string | null = null;
  /** This turn's first AI compile failure: the one-time bubble's subject. */
  let turnCompileFailure: CompileDiagnostic | null = null;
  const feedbackCtx: FeedbackScreenContext = {
    surface: "web-editor",
    history: turnHistory,
    conversation: () => transcript,
    client: () => appState.client,
  };
  /** Put "Report" under an AI reply for recorded turn `turn`. */
  function attachReport(row: HTMLElement, turn: number): void {
    const b = reportButton(() => {
      void openAgentFeedbackSheet(feedbackCtx, turn).then((done) => {
        if (!done) return;
        b.classList.add("afb-report--done");
        b.disabled = true;
        b.lastElementChild!.textContent = done === "sent" ? "Reported" : "Report saved, sending later";
      });
    });
    row.appendChild(b);
  }
  let unregisterChatDriver: (() => void) | null = null;
  let raf = 0;
  let disposed = false;

  // -- DOM ------------------------------------------------------------------
  const canvas = document.createElement("canvas");
  canvas.className = "fxedit-canvas";
  canvas.width = 640;
  canvas.height = 420;

  /** MapView now owns the preview canvas resolution (it tracks the element's CSS
   * box via a ResizeObserver and scales the context by devicePixelRatio), so a
   * relayout needs no manual resize here — kept as a hook point for onRelayout. */
  function resizePreviewCanvas(): void {
    /* no-op: MapView self-sizes to its display box */
  }

  // The shell title doubles as the inline rename control.
  let effectName = "Untitled effect";
  const name = document.createElement("span");
  name.className = "fxedit-name";
  const nameLabel = document.createElement("button");
  nameLabel.type = "button";
  nameLabel.className = "fxedit-namepill";
  nameLabel.title = "Rename effect";
  const nameText = document.createElement("span");
  const nameInput = document.createElement("input");
  nameInput.className = "fxedit-nameinput";
  nameInput.setAttribute("aria-label", "Effect name");
  nameInput.spellcheck = false;
  nameInput.autocapitalize = "off";
  nameInput.setAttribute("autocomplete", "off");
  nameInput.hidden = true;
  nameLabel.append(nameText, icon("edit"));
  name.append(nameLabel, nameInput);

  function setNameText(name: string): void {
    effectName = name;
    nameText.textContent = name;
    nameLabel.setAttribute("aria-label", `Rename effect: ${name}`);
  }
  function beginNameEdit(): void {
    nameInput.value = effectName;
    nameLabel.hidden = true;
    nameInput.hidden = false;
    nameInput.focus({ preventScroll: true });
    nameInput.select();
  }
  function commitNameEdit(): void {
    if (nameInput.hidden) return;
    const next = nameInput.value.trim() || "Untitled effect";
    nameInput.hidden = true;
    nameLabel.hidden = false;
    if (next !== effectName) {
      setNameText(next);
      void effectStore.rename(effectId, next);
    }
  }
  function cancelNameEdit(): void {
    nameInput.hidden = true;
    nameLabel.hidden = false;
  }
  setNameText(effectName);
  nameLabel.disabled = true;
  nameLabel.addEventListener("click", beginNameEdit);
  nameInput.addEventListener("keydown", (ev) => {
    if (isImeComposing(ev)) return;
    if (ev.key === "Enter") {
      ev.preventDefault();
      commitNameEdit();
      nameLabel.focus({ preventScroll: true });
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      cancelNameEdit();
      nameLabel.focus({ preventScroll: true });
    }
  });
  nameInput.addEventListener("blur", commitNameEdit);

  // -- code editor: transparent textarea layered над a highlighted backdrop --
  const editorWrap = document.createElement("div");
  editorWrap.className = "fxedit-editor";

  const codeWrap = document.createElement("div");
  codeWrap.className = "fxedit-codewrap";
  const backdrop = document.createElement("pre");
  backdrop.className = "fxedit-backdrop";
  backdrop.setAttribute("aria-hidden", "true");
  const backdropCode = document.createElement("code");
  backdrop.appendChild(backdropCode);
  const codeEl = document.createElement("textarea");
  codeEl.className = "fxedit-code";
  codeEl.spellcheck = false;
  codeEl.autocapitalize = "off";
  codeEl.setAttribute("autocomplete", "off");
  // Diagnostics layer (D-501): the same text, transparent, drawn over the
  // highlighted backdrop and under the textarea — a tinted band on every line
  // with an error / warning and a red / yellow squiggle under its span. It
  // takes no pointer events; hovering is hit-tested against its spans' boxes.
  const diagLayer = document.createElement("pre");
  diagLayer.className = "fxedit-diaglayer";
  diagLayer.setAttribute("aria-hidden", "true");
  const diagTip = document.createElement("div");
  diagTip.className = "fxdiag-tip";
  diagTip.id = `fxdiag-tip-${Math.random().toString(36).slice(2)}`;
  diagTip.setAttribute("role", "tooltip");
  diagTip.style.display = "none";
  codeWrap.append(backdrop, diagLayer, codeEl, diagTip);
  let marks: Mark[] = [];
  // Code walkthrough (explain_code, D-541): its layer goes under the
  // diagnostics; created once the chat log exists (below).
  let explainView: ExplainView | null = null;

  function paintHighlight(): void {
    backdropCode.innerHTML = highlight(codeEl.value);
    paintDiagnostics();
    explainView?.paint();
  }
  function paintDiagnostics(): void {
    diagLayer.innerHTML = diagnosticsHtml(codeEl.value, marks);
    diagLayer.scrollTop = codeEl.scrollTop;
    diagLayer.scrollLeft = codeEl.scrollLeft;
  }
  function syncScroll(): void {
    backdrop.scrollTop = codeEl.scrollTop;
    backdrop.scrollLeft = codeEl.scrollLeft;
    diagLayer.scrollTop = codeEl.scrollTop;
    diagLayer.scrollLeft = codeEl.scrollLeft;
    explainView?.syncScroll();
    if (popupOpen) positionPopup();
    hideDiagTip();
  }

  /** Show the tooltip for squiggle `sq` (a `.fxdiag-sq` in the layer). */
  function showDiagTip(sq: HTMLElement): void {
    const m = marks[Number(sq.dataset["i"])];
    if (!m) return hideDiagTip();
    diagTip.replaceChildren();
    const head = document.createElement("span");
    head.className = `fxdiag-tip-sev fxdiag-tip-sev--${m.severity}`;
    head.textContent = m.severity === "error" ? "Error" : "Warning";
    const body = document.createElement("span");
    body.textContent = m.msg.replace(/^warning:\s*/, "");
    diagTip.append(head, body);
    diagTip.style.display = "";
    // Below the span, flipped above it when that would leave the pane.
    const wrap = codeWrap.getBoundingClientRect();
    const r = sq.getBoundingClientRect();
    const tipH = diagTip.offsetHeight;
    const below = r.bottom - wrap.top + 4;
    const top = below + tipH > wrap.height && r.top - wrap.top - tipH - 4 >= 0 ? r.top - wrap.top - tipH - 4 : below;
    const left = Math.max(4, Math.min(r.left - wrap.left, wrap.width - diagTip.offsetWidth - 4));
    diagTip.style.top = `${top}px`;
    diagTip.style.left = `${left}px`;
    codeEl.setAttribute("aria-describedby", diagTip.id);
  }
  function hideDiagTip(): void {
    if (diagTip.style.display === "none") return;
    diagTip.style.display = "none";
    codeEl.removeAttribute("aria-describedby");
  }
  /** The squiggle under a viewport point (the whole line's height counts). */
  function squiggleAt(x: number, y: number): HTMLElement | null {
    for (const sq of diagLayer.querySelectorAll<HTMLElement>(".fxdiag-sq")) {
      for (const r of sq.getClientRects()) {
        if (x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 2 && y <= r.bottom + 2) return sq;
      }
    }
    return null;
  }
  /** The squiggle the caret sits in (keyboard / touch users get the tooltip too). */
  function squiggleAtCaret(): HTMLElement | null {
    if (marks.length === 0 || codeEl.selectionStart !== codeEl.selectionEnd) return null;
    const caret = codeEl.selectionStart;
    let off = 0;
    // Walk the layer's text nodes to find the span containing the caret offset.
    const walker = document.createTreeWalker(diagLayer, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const len = (n.textContent ?? "").replace(/\u200b/g, "").length;
      const sq = n.parentElement?.closest<HTMLElement>(".fxdiag-sq") ?? null;
      if (sq && caret >= off && caret <= off + len) return sq;
      off += len;
      if (off > caret) break;
    }
    return null;
  }
  let hoverRaf = 0;
  codeEl.addEventListener("mousemove", (ev) => {
    if (marks.length === 0) return;
    if (hoverRaf) cancelAnimationFrame(hoverRaf);
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0;
      const sq = squiggleAt(ev.clientX, ev.clientY);
      if (sq) showDiagTip(sq);
      else hideDiagTip();
    });
  });
  codeEl.addEventListener("mouseleave", hideDiagTip);

  /** Replace the compiler marks (errors, then warnings) and repaint them. */
  function setMarks(errors: readonly FxDiagnostic[], warnings: readonly FxDiagnostic[]): void {
    marks = [
      ...errors.map((d) => ({ ...d, severity: "error" as const })),
      ...warnings.map((d) => ({ ...d, severity: "warning" as const })),
    ];
    hideDiagTip();
    paintDiagnostics();
  }

  /** Apply a TextEdit through the browser's editing pipeline, so it lands on
   * the undo stack (Ctrl/Cmd+Z) like typing does; `input` then repaints,
   * recompiles and saves. Falls back to setRangeText where execCommand is gone. */
  function applyEdit(e: TextEdit): void {
    codeEl.setSelectionRange(e.from, e.to);
    const want = codeEl.value.slice(0, e.from) + e.text + codeEl.value.slice(e.to);
    let ok = false;
    try {
      ok = e.text === "" ? document.execCommand("delete") : document.execCommand("insertText", false, e.text);
    } catch {
      ok = false;
    }
    if (!ok || codeEl.value !== want) {
      codeEl.value = want;
      codeEl.dispatchEvent(new Event("input"));
    }
    codeEl.setSelectionRange(e.selStart, e.selEnd);
    updateCursorPos();
  }

  // -- autocomplete popup ---------------------------------------------------
  // A floating list anchored at the caret with per-item docstrings. Caret pixel
  // coordinates are computed via a hidden "mirror" <div> that duplicates the
  // textarea's text + font metrics up to the caret; the caret position is the
  // offset of a zero-width marker span inside the mirror (the standard trick).
  const popup = document.createElement("div");
  popup.className = "fxac";
  popup.style.display = "none";
  const popupList = document.createElement("div");
  popupList.className = "fxac-list";
  const popupDoc = document.createElement("div");
  popupDoc.className = "fxac-doc";
  popup.append(popupList, popupDoc);

  // Mirror for caret measurement. Hidden but laid out; styles are copied from
  // the textarea on demand so font/padding/line-height match exactly.
  const mirror = document.createElement("div");
  mirror.className = "fxac-mirror";
  mirror.setAttribute("aria-hidden", "true");
  const mirrorMark = document.createElement("span");
  codeWrap.append(popup, mirror);

  let popupOpen = false;
  let popupItems: CompletionItem[] = [];
  let popupFrom = 0;
  let popupActive = 0;
  let popupTimer: number | null = null;

  const KIND_BADGE: Record<CompletionItem["kind"], string> = {
    member: "mem",
    func: "fn",
    type: "ty",
    keyword: "kw",
    context: "ctx",
    uniform: "var",
    state: "state",
    swizzle: "sw",
  };

  function caretPixel(caret = codeEl.selectionEnd): { left: number; top: number } {
    // Copy the metrics that affect glyph flow from the textarea to the mirror.
    const cs = getComputedStyle(codeEl);
    const props = [
      "fontFamily",
      "fontSize",
      "fontWeight",
      "lineHeight",
      "letterSpacing",
      "paddingTop",
      "paddingRight",
      "paddingBottom",
      "paddingLeft",
      "borderTopWidth",
      "borderRightWidth",
      "borderBottomWidth",
      "borderLeftWidth",
      "boxSizing",
      "tabSize",
    ] as const;
    for (const p of props) mirror.style.setProperty(cssProp(p), cs[p as keyof CSSStyleDeclaration] as string);
    mirror.style.width = `${codeEl.clientWidth}px`;

    mirror.textContent = codeEl.value.slice(0, caret);
    mirror.appendChild(mirrorMark);
    mirrorMark.textContent = "​";

    const left = mirrorMark.offsetLeft - codeEl.scrollLeft;
    const top = mirrorMark.offsetTop - codeEl.scrollTop;
    return { left, top };
  }

  function cssProp(camel: string): string {
    return camel.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
  }

  function positionPopup(): void {
    const { left, top } = caretPixel();
    const lineH = parseFloat(getComputedStyle(codeEl).lineHeight) || 18;
    popup.style.left = `${Math.max(0, left)}px`;
    popup.style.top = `${top + lineH + 2}px`;
  }

  // When the keyboard shrinks the code pane, the browser can leave the
  // selected line below the textarea's new edge. Scroll only the textarea.
  let previousCodeHeight = 0;
  const codeSizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
    const height = codeEl.clientHeight;
    const shrank = height > 0 && height < previousCodeHeight;
    previousCodeHeight = height;
    if (!shrank || document.activeElement !== codeEl ||
        !document.documentElement.hasAttribute("data-ime")) return;
    const { top } = caretPixel();
    const lineHeight = parseFloat(getComputedStyle(codeEl).lineHeight) || 18;
    if (top < 0) codeEl.scrollTop += top;
    else if (top + lineHeight > height) codeEl.scrollTop += top + lineHeight - height;
    syncScroll();
    if (popupOpen) positionPopup();
  });

  function renderPopup(): void {
    popupList.replaceChildren();
    popupItems.forEach((it, i) => {
      const row = document.createElement("div");
      row.className = "fxac-row" + (i === popupActive ? " fxac-row--active" : "");
      const badge = document.createElement("span");
      badge.className = `fxac-badge fxac-badge--${it.kind}`;
      badge.textContent = KIND_BADGE[it.kind];
      const label = document.createElement("span");
      label.className = "fxac-label";
      label.textContent = it.label;
      const detail = document.createElement("span");
      detail.className = "fxac-detail";
      detail.textContent = it.detail;
      row.append(badge, label, detail);
      row.addEventListener("mousedown", (ev) => {
        // mousedown (not click) so the textarea doesn't blur before we accept.
        ev.preventDefault();
        popupActive = i;
        acceptCompletion();
      });
      row.addEventListener("mouseenter", () => {
        popupActive = i;
        highlightActive();
      });
      popupList.appendChild(row);
    });
    const active = popupItems[popupActive];
    popupDoc.textContent = active ? active.doc : "";
  }

  function highlightActive(): void {
    const rows = popupList.children;
    for (let i = 0; i < rows.length; i++) {
      rows[i]!.classList.toggle("fxac-row--active", i === popupActive);
    }
    const active = popupItems[popupActive];
    popupDoc.textContent = active ? active.doc : "";
    const el2 = rows[popupActive] as HTMLElement | undefined;
    el2?.scrollIntoView({ block: "nearest" });
  }

  function openPopup(): void {
    if (disposed) return;
    const caret = codeEl.selectionEnd;
    // Only trigger with a collapsed selection.
    if (codeEl.selectionStart !== caret) return closePopup();
    const { items, from } = complete(codeEl.value, caret);
    if (items.length === 0) return closePopup();
    popupItems = items;
    popupFrom = from;
    popupActive = 0;
    popupOpen = true;
    popup.style.display = "";
    renderPopup();
    positionPopup();
  }

  function closePopup(): void {
    if (!popupOpen) return;
    popupOpen = false;
    popup.style.display = "none";
    popupItems = [];
  }

  function schedulePopup(): void {
    if (popupTimer !== null) clearTimeout(popupTimer);
    popupTimer = window.setTimeout(openPopup, 60);
  }

  // selectionchange fires on any caret move (mouse click, arrow keys). If the
  // caret is no longer at the token the popup was opened for, dismiss it — we
  // don't reopen here to avoid a popup on every click; typing reopens it.
  function onSelectionChange(): void {
    if (document.activeElement === codeEl) {
      updateCursorPos();
      const sq = squiggleAtCaret();
      if (sq) showDiagTip(sq);
      else hideDiagTip();
    }
    if (!popupOpen) return;
    if (document.activeElement !== codeEl) return closePopup();
    const caret = codeEl.selectionEnd;
    if (caret < popupFrom) return closePopup();
    positionPopup();
  }

  function acceptCompletion(): void {
    const it = popupItems[popupActive];
    if (!it) return closePopup();
    const caret = codeEl.selectionEnd;
    const before = codeEl.value.slice(0, popupFrom);
    const after = codeEl.value.slice(caret);
    // Functions insert `name(` and leave the caret inside the parens.
    const insert = it.kind === "func" ? `${it.insertText}(` : it.insertText;
    codeEl.value = before + insert + after;
    const newCaret = before.length + insert.length;
    codeEl.selectionStart = codeEl.selectionEnd = newCaret;
    closePopup();
    // Repaint highlight + persist, but do NOT trigger a compile from an accept
    // beyond the normal edit path — reuse the same schedulers as typing.
    paintHighlight();
    syncScroll();
    scheduleCompile();
    scheduleSave();
    codeEl.focus();
  }

  /** Keydown handler for popup navigation; returns true if it consumed the key
   * (so the caller can preventDefault and skip other editor handling). */
  function popupKeydown(ev: KeyboardEvent): boolean {
    if (!popupOpen) return false;
    switch (ev.key) {
      case "ArrowDown":
        popupActive = (popupActive + 1) % popupItems.length;
        highlightActive();
        return true;
      case "ArrowUp":
        popupActive = (popupActive - 1 + popupItems.length) % popupItems.length;
        highlightActive();
        return true;
      case "Enter":
      case "Tab":
        acceptCompletion();
        return true;
      case "Escape":
        closePopup();
        return true;
      default:
        return false;
    }
  }

  // -- compile status chip --------------------------------------------------
  // The line holds the compile status (a text span that's rewritten on each
  // compile) plus a persistent collapse/expand arrow for the budget drawer.
  const statusEl = document.createElement("div");
  statusEl.className = "fxedit-status";
  const statusText = document.createElement("span");
  statusText.className = "fxedit-status-text";
  // Cursor readout (D-501), `row : col`, at the right end of the status line.
  const cursorPos = document.createElement("span");
  cursorPos.className = "fxedit-cursorpos";
  cursorPos.title = "Line : column";
  statusEl.append(statusText, cursorPos);
  function updateCursorPos(): void {
    const { row, col } = rowColAt(codeEl.value, codeEl.selectionEnd);
    cursorPos.textContent = `${row} : ${col}`;
    cursorPos.setAttribute("aria-label", `Line ${row}, column ${col}`);
  }

  // -- FUG-11 budget bar ----------------------------------------------------
  // The color-coded fraction of the frame budget the current program consumes,
  // estimated OFFLINE from the resolved device cost model (real-C6-calibrated
  // when a device profile is stored, else the shipped default) for the active
  // map's LED count. Shown right under the compile status so the "will this hit
  // framerate?" signal is visible while authoring — no device required.
  const PERF_COLLAPSE_KEY = "fxedit.perf.collapsed.v1";
  const budgetBar = BudgetBar();
  budgetBar.el.classList.add("fxedit-budget");
  // Collapsible perf meter: an arrow tab collapses the full bar down to a thin
  // colored strip at the bottom of the code tab (under the compile output). The
  // strip keeps its budget color, so the "am I over budget?" signal survives.
  const perfWrap = document.createElement("div");
  perfWrap.className = "fxedit-perf";
  perfWrap.style.display = "none";
  // Collapse/expand arrow, docked at the right end of the compiler-output line:
  // it opens/closes the verbose budget drawer (percent + ms), leaving just the
  // colored strip when collapsed.
  const perfToggle = document.createElement("button");
  perfToggle.type = "button";
  perfToggle.className = "fxedit-perf-toggle";
  perfToggle.title = "Show / hide budget details";
  perfToggle.setAttribute("aria-label", "Toggle budget details");
  perfToggle.append(icon("chevron-down"));
  const isPerfCollapsed = (): boolean => perfWrap.classList.contains("fxedit-perf--collapsed");
  const setPerfCollapsed = (collapsed: boolean): void => {
    perfWrap.classList.toggle("fxedit-perf--collapsed", collapsed);
    perfToggle.classList.toggle("fxedit-perf-toggle--collapsed", collapsed);
    perfToggle.setAttribute("aria-expanded", String(!collapsed));
    try {
      localStorage.setItem(PERF_COLLAPSE_KEY, collapsed ? "1" : "0");
    } catch {
      /* storage blocked — non-fatal */
    }
  };
  setPerfCollapsed(localStorage.getItem(PERF_COLLAPSE_KEY) === "1");
  perfToggle.addEventListener("click", () => setPerfCollapsed(!isPerfCollapsed()));
  statusEl.append(perfToggle);
  perfWrap.append(budgetBar.el);
  editorWrap.append(codeWrap, statusEl, perfWrap);

  async function updateBudgetBar(bytecode: Uint8Array | null): Promise<void> {
    if (bytecode === null) {
      perfWrap.style.display = "none";
      return;
    }
    const budget = await draftBudgetOf(bytecode);
    if (budget === null) {
      perfWrap.style.display = "none";
      return;
    }
    budgetBar.update(budget.status);
    perfWrap.style.display = "";
  }

  // The budget reading per compiled program (#443): the same estimate the bar
  // shows, cached by bytecode so auto-push and the end-of-turn notice agree.
  const draftBudgets = new WeakMap<Uint8Array, DraftBudget & { status: ReturnType<typeof budgetFromEstimate> }>();
  async function draftBudgetOf(
    bytecode: Uint8Array,
  ): Promise<(DraftBudget & { status: ReturnType<typeof budgetFromEstimate> }) | null> {
    const hit = draftBudgets.get(bytecode);
    if (hit) return hit;
    try {
      // "Calibrated" = a stored cost table whose origin is an on-device
      // benchmark of the user's board (StoredCostTable.origin, the notion the
      // estimation fleet uses), not the shipped default model.
      const { table, stored } = await costTableStore.resolveTable();
      const model: BudgetModel = table.budget ?? DEFAULT_BUDGET_MODEL;
      const ledCount = currentMap ? currentMap.leds.length : 256;
      const est = estimateFrameTime({ bytecode, ledCount, table });
      const status = budgetFromEstimate(est, model);
      const b = { fraction: status.fraction, source: "estimate" as const, calibrated: stored?.origin === "calibrated", status };
      draftBudgets.set(bytecode, b);
      return b;
    } catch {
      return null;
    }
  }

  function setStatusCompiling(label = "compiling…"): void {
    statusEl.className = "fxedit-status fxedit-status--busy";
    statusText.replaceChildren();
    const spin = document.createElement("span");
    spin.className = "fxedit-spinner";
    const txt = document.createElement("span");
    txt.textContent = label;
    statusText.append(spin, txt);
  }
  function setStatusOk(text: string): void {
    statusEl.className = "fxedit-status fxedit-status--ok";
    statusText.textContent = `✓ ${text}`;
  }
  function setStatusErr(text: string): void {
    statusEl.className = "fxedit-status fxedit-status--err";
    statusText.textContent = `✕ ${text}`;
  }

  // -- disassembly panel ----------------------------------------------------
  // The disassembly <pre> is a pane body (see FxLayout below); its show/hide is
  // driven by the layout, and mirrored by the ⋯ menu toggle.
  const disasmPre = document.createElement("pre");
  disasmPre.className = "fxedit-disasm";

  const uniformsHost = document.createElement("div");
  const uniHint = document.createElement("p");
  uniHint.className = "fxedit-muted";
  uniHint.textContent = "Compile a script to see its controls.";
  uniformsHost.appendChild(uniHint);

  const diagsEl = document.createElement("ul");
  diagsEl.className = "fxedit-diags";

  // Wall-clock uniforms (clock, clock_day, ...): the preview feeds the phone's
  // clock, or a picked time of day; the block shows only for an effect using them.
  const clockScrubber = new ClockScrubber();
  let clockBound: FxUniform[] = [];
  const uniformsPane = document.createElement("div");
  uniformsPane.append(clockScrubber.el, uniformsHost);

  const panel = new UniformPanel(
    uniformsHost,
    (slot, value) => {
      preview?.setUniform(slot, value);
      watchCtl?.setUniform(slot, value);
      const c = appState.client;
      // The live-control channel: latest value wins, paced on the device.
      if (c?.isConnected) c.live.setUniform(slot, value);
    },
    {
      // A release persists right away (firmware with uniform_commit) rather
      // than after the idle timer.
      onCommit: () => {
        const c = appState.client;
        if (c?.isConnected) c.live.commit();
      },
    },
  );

  // -- MIDI: route hardware controls into the SAME uniform seam as a manual
  // drag (moves the panel control → preview + device), plus a per-effect
  // mapping pane. The router/panel share the app-wide midiManager/midiStore.
  // Latest compiled uniform manifest, cached so the MIDI tools/panel can list
  // the effect's drivable uniforms without recompiling.
  let lastUniforms: FxUniform[] = [];
  let initialScene: EffectScene | undefined;
  let sceneUniformsApplied = false;
  const midiRouter = new MidiRouter(
    (u) => panel.applyExternal(u.slot, u.value),
    (u) => panelValue(u.slot),
  );
  midiRouter.setEffect(effectId);
  const midiPanel = new MidiMapPanel(effectId, { onRemap: () => runRemap() });

  // -- AI chat panel --------------------------------------------------------
  const chatLog = document.createElement("div");
  chatLog.className = "fxedit-chatlog";
  const chatHint = document.createElement("p");
  chatHint.className = "fxedit-muted";
  chatHint.textContent =
    "Ask the AI to write or tweak this effect, or to explain how it works. It can compile changes and see the live preview.";
  chatLog.appendChild(chatHint);
  explainView = new ExplainView({
    codeEl,
    codeWrap,
    chatLog,
    // Only when the Code pane is closed or behind another tab: a relayout
    // re-parents the panes (losing scroll and focus) for nothing otherwise.
    revealCode: () => {
      if (!codeWrap.isConnected || codeWrap.offsetParent === null) layout.revealPane("code");
    },
    onComplete: (text) => {
      if (chatHint.isConnected) chatHint.remove();
      transcript.push({ role: "assistant", text });
    },
  });
  codeWrap.insertBefore(explainView.layer, diagLayer);
  // Voice (D-541 PR 8): walkthrough steps are spoken when read-aloud is on.
  const speaker = appSpeaker();
  explainView.setNarrator(speakingNarrator(speaker));

  // The input is a textarea with the send control nested inline at its right as
  // an up-arrow button (so the box stays the dominant, legible element).
  const chatInput = document.createElement("textarea");
  chatInput.className = "fxedit-ask";
  chatInput.rows = 2;
  chatInput.placeholder = "e.g. make it a gentle blue breathing along the trunk";
  const chatSend = document.createElement("button");
  chatSend.type = "button";
  chatSend.className = "fxedit-asksend";
  chatSend.title = "Send (⌘/Ctrl + Enter)";
  chatSend.setAttribute("aria-label", "Send");
  chatSend.appendChild(icon("arrow-up"));
  chatSend.addEventListener("click", () => void runChat());
  const chatInputWrap = document.createElement("div");
  chatInputWrap.className = "fxedit-askwrap";
  chatInputWrap.append(chatInput, chatSend);
  // Push-to-talk + the read-aloud toggle, in their own row under the input.
  const chatVoice = new ChatVoice({
    input: chatInput,
    send: () => void runChat(),
    busy: () => chatBusy,
    speaker,
    kokoro: appKokoro(),
    createVoice,
    onBargeIn: () => explainView?.skip(),
    askKokoro: kokoroFirstUseSheet,
  });
  chatInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey) && !isImeComposing(ev)) {
      ev.preventDefault();
      void runChat();
    }
  });

  /** Render one bubble into the log (no persistence — used for live + replay). */
  function renderMsg(role: "user" | "assistant" | "tool", text: string): HTMLElement {
    if (chatHint.isConnected) chatHint.remove();
    const row = document.createElement("div");
    row.className = `fxedit-msg fxedit-msg--${role}`;
    if (role === "assistant") {
      // Assistant replies may use markdown (bold/italic/lists/code/links). User
      // and tool rows stay literal — the user typed theirs, and tool lines are
      // terse status labels. renderMarkdown builds DOM nodes directly (no
      // innerHTML), so untrusted model text can't inject markup.
      row.classList.add("fxedit-md");
      row.appendChild(renderMarkdown(text));
    } else {
      row.textContent = text;
    }
    chatLog.appendChild(row);
    chatLog.scrollTop = chatLog.scrollHeight;
    return row;
  }

  /** Append a bubble AND record it in the persisted transcript. */
  function appendChat(role: "user" | "assistant" | "tool", text: string): HTMLElement {
    transcript.push({ role, text });
    return renderMsg(role, text);
  }

  /** Persist the running conversation + visible transcript for this effect. */
  function persistChat(): void {
    saveChat(effectId, { history: chatHistory, transcript });
  }

  /** Clear the conversation (in memory, on screen, and in storage). */
  function resetChat(): void {
    if (chatBusy) return;
    chatHistory.length = 0;
    transcript.length = 0;
    turnHistory.clear();
    clearChatStatus();
    chatLog.replaceChildren(chatHint); // restore the first-run hint
    clearChat(effectId);
  }

  // Restore any saved transcript for this effect (chat survives navigation).
  for (const entry of transcript) renderMsg(entry.role, entry.text);

  // A live "what the model is doing" indicator (spinner + phase label), shown at
  // the foot of the log while a turn runs. It's a collapsible <details>: the
  // summary is the status line; expanding it reveals the live model transcript
  // (prompt in / tokens out / tool calls + results) for every internal round —
  // useful when a slow local model takes minutes before replying. Defaults
  // collapsed; frozen into the log after the turn so it stays inspectable.
  let chatStatusEl: HTMLDetailsElement | null = null;
  let chatStatusLabelEl: HTMLElement | null = null;
  let chatStatusSubEl: HTMLElement | null = null;
  let chatStatusSpinnerEl: HTMLElement | null = null;
  let chatTraceBodyEl: HTMLElement | null = null;
  let chatTraceOutEl: HTMLElement | null = null; // current round's streamed-output text node
  let chatStatusTimer: number | null = null;
  let chatStatusStartMs = 0;
  let chatHasRealStatus = false;
  const THINKING = "Thinking…";

  function fmtElapsed(ms: number): string {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }
  function paintChatSub(): void {
    if (chatStatusSubEl === null) return;
    // Just a ticking clock for liveness — the WHAT lives in the main label (the
    // model's own summary for a set_script, or a fixed verb for other tools).
    chatStatusSubEl.textContent = fmtElapsed(performance.now() - chatStatusStartMs);
  }
  /** Create the status <details> (once per turn) if it doesn't exist yet. */
  function ensureChatStatus(): void {
    if (chatStatusEl !== null) return;
    if (chatHint.isConnected) chatHint.remove();
    const d = document.createElement("details");
    d.className = "fxedit-chatstatus";
    const summary = document.createElement("summary");
    summary.className = "fxedit-chatstatus-summary";
    chatStatusSpinnerEl = document.createElement("span");
    chatStatusSpinnerEl.className = "fxedit-spinner";
    const col = document.createElement("span");
    col.className = "fxedit-chatstatus-col";
    chatStatusLabelEl = document.createElement("span");
    chatStatusLabelEl.className = "fxedit-chatstatus-label";
    chatStatusSubEl = document.createElement("span");
    chatStatusSubEl.className = "fxedit-chatstatus-sub";
    col.append(chatStatusLabelEl, chatStatusSubEl);
    summary.append(chatStatusSpinnerEl, col);
    chatTraceBodyEl = document.createElement("div");
    chatTraceBodyEl.className = "fxedit-trace";
    d.append(summary, chatTraceBodyEl);
    chatStatusEl = d;
    chatTraceOutEl = null;
    chatStatusStartMs = performance.now();
    chatStatusTimer = window.setInterval(paintChatSub, 1000);
    chatLog.appendChild(d);
  }
  /** Update the "model is working" indicator: a main label (the model's terse
   * summary, or a fixed tool verb) over a ticking-elapsed subtext. "Thinking…" is
   * a SOFT placeholder — once a real status (a model summary or tool verb) shows,
   * later "Thinking…" pings are ignored so it doesn't flick back between rounds. */
  function setChatStatus(label: string): void {
    if (label === THINKING && chatHasRealStatus) return;
    if (label !== THINKING) chatHasRealStatus = true;
    ensureChatStatus();
    chatStatusLabelEl!.textContent = label;
    paintChatSub();
    chatLog.appendChild(chatStatusEl!); // keep it pinned to the bottom
    if (!chatStatusEl!.open) chatLog.scrollTop = chatLog.scrollHeight; // don't yank while reading the trace
  }

  /** Append one line to the live model transcript. */
  function traceRow(cls: string, label: string, text: string): HTMLElement {
    const row = document.createElement("div");
    row.className = `fxedit-trace-row ${cls}`;
    if (label) {
      const l = document.createElement("span");
      l.className = "fxedit-trace-label";
      l.textContent = label;
      row.append(l);
    }
    const t = document.createElement("span");
    t.className = "fxedit-trace-text";
    t.textContent = text;
    row.append(t);
    return row;
  }
  /** Render one debug-trace event (chatTurn's onTrace) into the transcript. */
  function onChatTrace(ev: ChatTraceEvent): void {
    ensureChatStatus();
    const body = chatTraceBodyEl!;
    if (ev.kind === "round") {
      const d = document.createElement("div");
      d.className = "fxedit-trace-round";
      d.textContent = `round ${ev.round}`;
      body.append(d);
      chatTraceOutEl = null;
    } else if (ev.kind === "in") {
      body.append(traceRow("in", "in →", ev.text));
      chatTraceOutEl = null;
    } else if (ev.kind === "delta") {
      if (chatTraceOutEl === null) {
        const row = traceRow("out", "out ←", "");
        chatTraceOutEl = row.querySelector<HTMLElement>(".fxedit-trace-text");
        body.append(row);
      }
      if (chatTraceOutEl) chatTraceOutEl.textContent += ev.text;
    } else if (ev.kind === "out") {
      if (chatTraceOutEl) chatTraceOutEl.textContent = ev.text;
      else body.append(traceRow("out", "out ←", ev.text));
      chatTraceOutEl = null;
    } else if (ev.kind === "tool_call") {
      body.append(traceRow("tool", "🔧 call", `${ev.name}(${JSON.stringify(ev.input)})`));
      chatTraceOutEl = null;
    } else {
      // tool_result
      body.append(
        traceRow(ev.isError ? "tool-err" : "tool", ev.isError ? "🔧 error" : "🔧 result", `${ev.name}: ${ev.text}`),
      );
      chatTraceOutEl = null;
    }
    if (chatStatusEl?.open) body.scrollTop = body.scrollHeight;
  }

  /** End the current turn's indicator: stop the timer/spinner and FREEZE the
   * trace in the log (collapsed) so it stays inspectable, then null the live refs
   * so the next turn builds a fresh one. (resetChat wipes the log outright.) */
  function clearChatStatus(): void {
    if (chatStatusTimer !== null) {
      clearInterval(chatStatusTimer);
      chatStatusTimer = null;
    }
    if (chatStatusEl !== null) {
      chatStatusEl.classList.add("fxedit-chatstatus--done");
      chatStatusSpinnerEl?.remove();
      if (chatStatusLabelEl) chatStatusLabelEl.textContent = "Model trace";
    }
    chatStatusEl = null;
    chatStatusLabelEl = null;
    chatStatusSubEl = null;
    chatStatusSpinnerEl = null;
    chatTraceBodyEl = null;
    chatTraceOutEl = null;
    chatHasRealStatus = false; // next turn starts soft ("Thinking…") again
  }

  // -- device section -------------------------------------------------------
  const devStatus = document.createElement("div");
  devStatus.className = "fxedit-muted";
  // Push (send this effect) / Pull (load the RUNNING effect's uniforms) — icon+
  // label tiles, matching the map-detail treatment.
  const deviceTile = (ic: IconName, label: string, onClick: () => void): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "k-actiontile";
    b.append(icon(ic));
    const s = document.createElement("span");
    s.textContent = label;
    b.append(s);
    b.addEventListener("click", onClick);
    return b;
  };
  const sendBtn = deviceTile("effect-to-device", "Push", () => void sendToDevice());
  const hydrateBtn = deviceTile("effect-from-device", "Pull", () => void hydrateFromDevice());
  // Store (firmware "effect_store"): keep this effect in the device's own store
  // without running it (Device settings → Stored effects opens it later).
  const storeBtn = deviceTile("save", "Save", () => void storeOnDevice());
  const devTiles = document.createElement("div");
  devTiles.className = "k-actiongrid fxedit-devtiles";
  devTiles.append(sendBtn, hydrateBtn, storeBtn);

  // Auto-push: when on, every successful compile is sent to the device — and a
  // compile made while offline is sent when a device connects. On by default
  // (effects/editor/autoPush.ts): off only when the user turned it off.
  const autoPushRow = document.createElement("label");
  autoPushRow.className = "fxedit-autopush";
  const autoPushCb = document.createElement("input");
  autoPushCb.type = "checkbox";
  autoPushCb.checked = readAutoPush(safeLocalStorage());
  const autoPushTxt = document.createElement("span");
  autoPushTxt.textContent = "Auto-push on compile";
  autoPushRow.append(autoPushCb, autoPushTxt);
  autoPushCb.addEventListener("change", () => {
    writeAutoPush(safeLocalStorage(), autoPushCb.checked);
    // Just enabled with a program already compiled → push it right away.
    if (autoPushCb.checked && lastBytecode) void pushBytecode(lastBytecode);
  });

  // The effect id last reported as running on the device (null = unknown). When
  // it isn't this workspace's effect, the Device tab lights up (a warn tint) to
  // prompt the user to open it and push — instead of a floating pill.
  let runningEffectId: string | null = null;
  // Uniform keypoints of THIS effect, stored on the device (deck A): save the
  // tuned sliders as a named look, recall / morph between looks. Shown while the
  // device runs this effect; a recall re-pulls the sliders from the device.
  let kpPull = 0;
  const kpStrip = KeypointStrip({
    deck: 0,
    client: () => (runningEffectId === effectId ? appState.client : null),
    onApplied: () => {
      window.clearTimeout(kpPull);
      kpPull = window.setTimeout(() => void hydrateFromDevice(), 350);
    },
  });

  function refreshMismatch(): void {
    const mismatch = runningEffectId !== null && runningEffectId !== effectId;
    layout.setPaneAttention("diagnostics", mismatch);
    void kpStrip.refresh();
  }

  // FX debugger pane (docs/design/fx-debugger.md): pause / step the connected
  // device, compare its frame with a replay, and inspect a tapped LED.
  const fxDebugPanel = screenOpts.demo
    ? null
    : new FxDebugPanel({
        client: () => appState.client,
        bundle: () => (currentMap ? { map: currentMap, topology: currentRawTopo as Topology } : null),
        compiled: () =>
          lastCompiled?.ok ? { bytecode: lastCompiled.bytecode, ...(lastCompiled.symbols ? { symbols: lastCompiled.symbols } : {}) } : null,
        showColors: (c) => {
          debugColors = c;
          if (c === null && mapView && currentMap) mapView.setLedColors(new Uint8Array(currentMap.leds.length * 3));
        },
        mark: (m, sel) => {
          debugMarks = m;
          debugSelected = sel;
          mapView?.setLedMarks(m);
          mapView?.setSelectedLed(sel);
        },
        setPicker: (cb) => {
          debugPick = cb;
          if (mapView) mapView.onLedPick = cb;
        },
      });

  // Video → device-texture streaming panel (its own pane). It consumes the live
  // client + the latest compiled bytecode (to discover the effect's textures).
  const videoPanel = new VideoTexturePanel();

  let prevConnected = false;
  function refreshDevice(): void {
    const connected = appState.client?.isConnected ?? false;
    sendBtn.disabled = !connected;
    hydrateBtn.disabled = !connected;
    if (!connected) devStatus.textContent = "Connect a device from the editor menu to send this effect.";
    videoPanel.setSink(connected ? appState.client : null);
    fxDebugPanel?.refresh();
    // Newly connected with auto-push on and a compiled program this device
    // doesn't have yet (written while offline, or by the AI before the session
    // was ready) → push it now, instead of making the user leave and re-enter.
    // Otherwise pull whatever effect is running so its uniforms hydrate and any
    // mismatch surfaces without a manual tap. (Not both: a pull first would load
    // the device's other effect's values into this effect's sliders.)
    if (
      shouldPushOnConnect({
        autoPush: autoPushCb.checked,
        connected,
        wasConnected: prevConnected,
        compiled: lastBytecode,
        pushed: { fxb: lastPushedFxb, device: lastPushedDevice },
        device: deviceStore.activeId(),
        held: heldDraft !== null && bytesEqual(heldDraft, lastBytecode),
      })
    ) {
      void autoPushCompiled(lastBytecode!);
      if (selectedMapId) void followDeviceMap();
    } else if (connected && !prevConnected) {
      void hydrateFromDevice();
      if (selectedMapId) void followDeviceMap();
    }
    if (!connected) {
      runningEffectId = null;
      refreshMismatch();
    }
    prevConnected = connected;
  }

  // -- editor actions in the shared subpage header ---------------------------
  const TOOLBAR_KEY = "fxedit.drawer.collapsed.v1";
  const menuWrap = document.createElement("div");
  menuWrap.className = "fxedit-menuwrap";
  const kebab = IconButton("more", { title: "Editor menu", onClick: () => toggleMenu() });
  kebab.setAttribute("aria-controls", "fxedit-menu");
  kebab.setAttribute("aria-expanded", "false");

  function setToolbarHidden(hidden: boolean): void {
    el.classList.toggle("fxedit-toolbar-hidden", hidden);
    if (hidden) closeMenu();
    layout.refresh();
    if (!screenOpts.demo) {
      try {
        localStorage.setItem(TOOLBAR_KEY, hidden ? "1" : "0");
      } catch {
        /* The toolbar still works for this session. */
      }
    }
  }

  const menu = document.createElement("div");
  menu.className = "fxedit-menu fxmenu-motion";
  menu.id = "fxedit-menu";
  setMenuOpen(menu, false);
  menuWrap.append(kebab, menu);
  const miDevices = document.createElement("button");
  miDevices.type = "button";
  miDevices.className = "fxedit-menu-item";
  miDevices.textContent = "Device connection";
  miDevices.addEventListener("click", () => {
    closeMenu();
    openConnectionSheet();
  });
  const miKey = document.createElement("button");
  miKey.type = "button";
  miKey.className = "fxedit-menu-item";
  miKey.textContent = "AI settings…";
  miKey.addEventListener("click", () => {
    closeMenu();
    location.hash = "#/settings/ai";
  });
  const miNewChat = document.createElement("button");
  miNewChat.type = "button";
  miNewChat.className = "fxedit-menu-item";
  miNewChat.textContent = "New chat";
  miNewChat.addEventListener("click", () => {
    resetChat();
    closeMenu();
  });
  const miDocs = document.createElement("button");
  miDocs.type = "button";
  miDocs.className = "fxedit-menu-item";
  miDocs.textContent = "Language docs";
  miDocs.addEventListener("click", () => {
    closeMenu();
    openDocs(null);
  });
  const miFormat = document.createElement("button");
  miFormat.type = "button";
  miFormat.className = "fxedit-menu-item";
  const miFormatLabel = document.createElement("span");
  miFormatLabel.textContent = "Format code";
  const miFormatKbd = document.createElement("kbd");
  miFormatKbd.className = "fxedit-menu-kbd";
  miFormatKbd.textContent = IS_MAC ? "⌘⇧F" : "Ctrl+Shift+F";
  miFormat.append(miFormatLabel, miFormatKbd);
  miFormat.addEventListener("click", () => {
    formatCode();
    closeMenu();
  });
  const miReset = document.createElement("button");
  miReset.type = "button";
  miReset.className = "fxedit-menu-item";
  miReset.textContent = "Reset layout";
  miReset.addEventListener("click", () => {
    layout.resetLayout();
    closeMenu();
  });
  const miHideToolbar = document.createElement("button");
  miHideToolbar.type = "button";
  miHideToolbar.className = "fxedit-menu-item";
  miHideToolbar.textContent = "Hide toolbar";
  miHideToolbar.addEventListener("click", () => {
    setToolbarHidden(true);
    layout.root.querySelector<HTMLElement>(".fxlayout-expand-toggle")?.focus({ preventScroll: true });
  });
  // Recall section: one "Show <Pane>" item per closed pane, rebuilt whenever the
  // menu opens (a pane's hidden state changes as the user closes/reopens panes).
  const miRecall = document.createElement("div");
  miRecall.className = "fxedit-menu-recall";
  function refreshRecall(): void {
    miRecall.replaceChildren();
    const hidden = layout.hiddenPanes();
    if (hidden.length === 0) return;
    const sep = document.createElement("div");
    sep.className = "fxedit-menu-sep";
    sep.textContent = "Closed panes";
    miRecall.appendChild(sep);
    for (const pane of hidden) {
      const it = document.createElement("button");
      it.type = "button";
      it.className = "fxedit-menu-item";
      it.textContent = `Show ${pane.title}`;
      it.addEventListener("click", () => {
        layout.setVisible(pane.id, true);
        closeMenu();
      });
      miRecall.appendChild(it);
    }
  }
  menu.append(miDevices, miKey, miNewChat, miDocs, miFormat, miReset, miHideToolbar, miRecall);

  // Auto-format (re-indent) the buffer, keeping the caret at roughly the same
  // logical spot (measured in non-whitespace characters, which the reformat
  // preserves). Repaints, recompiles and autosaves like any edit.
  function formatCode(): void {
    const old = codeEl.value;
    const next = formatFx(old);
    if (next === old) {
      toast("Already formatted");
      return;
    }
    const caret = codeEl.selectionStart ?? 0;
    let before = 0;
    for (let i = 0; i < caret; i++) if (!/\s/.test(old[i]!)) before++;
    let seen = 0;
    let pos = next.length;
    if (before === 0) {
      pos = 0;
    } else {
      for (let i = 0; i < next.length; i++) {
        if (!/\s/.test(next[i]!) && ++seen === before) {
          pos = i + 1;
          break;
        }
      }
    }
    // One undoable edit (Ctrl/Cmd+Z restores the unformatted text).
    applyEdit({ from: 0, to: old.length, text: next, selStart: pos, selEnd: pos });
    syncScroll();
    toast("Formatted");
  }

  function toggleMenu(): void {
    if (!menu.inert) {
      closeMenu();
      return;
    }
    refreshRecall();
    miHideToolbar.hidden = !layout.root.firstElementChild || !layout.anyVisible();
    setMenuOpen(menu, true);
    kebab.setAttribute("aria-expanded", "true");
    document.addEventListener("click", onDocClick);
    document.addEventListener("keydown", onMenuKeyDown);
  }
  function closeMenu(): void {
    setMenuOpen(menu, false);
    kebab.setAttribute("aria-expanded", "false");
    document.removeEventListener("click", onDocClick);
    document.removeEventListener("keydown", onMenuKeyDown);
  }
  function onDocClick(ev: MouseEvent): void {
    if (!menuWrap.contains(ev.target as Node)) closeMenu();
  }
  function onMenuKeyDown(ev: KeyboardEvent): void {
    if (ev.key !== "Escape" || !menuWrap.contains(ev.target as Node)) return;
    closeMenu();
    kebab.focus({ preventScroll: true });
  }

  // -- map picker -----------------------------------------------------------
  // A circular overlay button (bottom-right of the preview) opens a dropdown
  // menu listing the available maps. Mirrors the ⋯ overflow-menu pattern, but
  // opens UPWARD since it sits at the bottom of the pane.
  const mapMenu = document.createElement("div");
  mapMenu.className = "fxedit-menu fxedit-menu--up fxmenu-motion fxmenu-motion--up";
  mapMenu.id = "fxedit-map-menu";
  setMenuOpen(mapMenu, false);

  function closeMapMenu(): void {
    setMenuOpen(mapMenu, false);
    mapBtn.setAttribute("aria-expanded", "false");
    document.removeEventListener("click", onMapDocClick);
    document.removeEventListener("keydown", onMapMenuKeyDown);
  }
  function toggleMapMenu(): void {
    if (!mapMenu.inert) {
      closeMapMenu();
      return;
    }
    setMenuOpen(mapMenu, true);
    mapBtn.setAttribute("aria-expanded", "true");
    document.addEventListener("click", onMapDocClick);
    document.addEventListener("keydown", onMapMenuKeyDown);
  }
  function onMapDocClick(ev: MouseEvent): void {
    if (!mapBtnWrap.contains(ev.target as Node)) closeMapMenu();
  }
  function onMapMenuKeyDown(ev: KeyboardEvent): void {
    if (ev.key !== "Escape" || !mapBtnWrap.contains(ev.target as Node)) return;
    closeMapMenu();
    mapBtn.focus({ preventScroll: true });
  }

  // The preview map (store/previewMap.ts): the user's pick for this fixture, else
  // the fixture's own map. DEVICE_MAP is the connected fixture's map when it isn't
  // in the library yet (previewed from memory, not saved).
  let selectedMapId = "";
  let deviceBundle: { label: string; map: OutputMap; topology?: Topology } | null = null;
  // The connected fixture's own map (library id or DEVICE_MAP) once followDeviceMap learns it.
  let deviceOwnMapId: string | null = null;
  function linkPreviewGroups(): void {
    const vm = preview;
    const view = aiView;
    if (vm && previewFxb) groupsLinked = linkFixtureGroups(vm, previewFxb, view, () => preview === vm && aiView === view);
    watchCtl?.linkGroups();
  }
  function showView(view: AiFixtureView): void {
    aiView = view;
    linkPreviewGroups();
  }

  /** Fill the map menu; returns the remembered choice (null: none) and the old
   * default (the app's selected map, else the newest). */
  async function populateMapPicker(): Promise<{ chosen: string | null; fallback: string | null }> {
    const maps = await mapStore.list({ sort: "updated" });
    const opts: { value: string; label: string }[] = [
      ...(deviceBundle ? [{ value: DEVICE_MAP, label: deviceBundle.label }] : []),
      { value: "__fixture__", label: "Sample fixture (tree)" },
      ...maps.map((m) => ({ value: m.id, label: m.name })),
    ];
    mapMenu.replaceChildren();
    for (const o of opts) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "fxedit-menu-item";
      item.dataset.value = o.value;
      item.textContent = o.label;
      item.addEventListener("click", () => {
        closeMapMenu();
        // Remembered per fixture; the fixture's own map means "follow the fixture".
        pickMap(deviceStore.lastId(), o.value);
        void selectMap(o.value);
      });
      mapMenu.appendChild(item);
    }
    markSelectedMap(selectedMapId);
    const available = new Set(opts.map((o) => o.value));
    return {
      chosen: initialPreviewMap(deviceStore.lastId(), available, null),
      fallback: appState.selectedMapId ?? maps[0]?.id ?? null,
    };
  }

  /** Learn the connected fixture's map and preview it, unless the user picked
   * another map for this fixture. */
  async function followDeviceMap(): Promise<void> {
    const c = appState.client;
    const dev = deviceStore.activeId();
    if (!c?.isConnected || !dev) return;
    const state = await deviceMaps.probe(c).catch(() => null);
    if (!state || disposed || deviceStore.activeId() !== dev) return;
    let own: string | null = null;
    if (state.kind === "saved") {
      own = state.local.id;
      learnDeviceMap(dev, own);
      deviceBundle = null;
    } else if (state.kind === "unsaved" && state.bundle?.map) {
      own = DEVICE_MAP;
      deviceBundle = { label: deviceMapTitle(state.info), map: state.bundle.map };
      if (state.bundle.topology) deviceBundle.topology = state.bundle.topology;
    } else {
      return;
    }
    deviceOwnMapId = own;
    await populateMapPicker();
    const pick = pickedMap(dev);
    if (pick && pick !== own) return; // the user's pick stands
    if (own !== selectedMapId) await selectMap(own);
  }

  // Reflect the active map in the menu (a check-marked item).
  function markSelectedMap(id: string): void {
    selectedMapId = id;
    for (const item of Array.from(mapMenu.children) as HTMLButtonElement[]) {
      item.classList.toggle("fxedit-menu-item--sel", item.dataset["value"] === id);
    }
  }

  async function selectMap(id: string): Promise<void> {
    markSelectedMap(id);
    if (id === DEVICE_MAP && deviceBundle) {
      loadMap(deviceBundle.map, deviceBundle.topology);
      showView({ map: deviceBundle.map, topology: deviceBundle.topology ?? null, source: { kind: "device", name: deviceBundle.label } });
      return;
    }
    if (id === "__fixture__") {
      const sample = generateFixture("tree", { count: 160, seed: 3, jitterFrac: 0.06 });
      loadMap(sample);
      showView({ map: sample, source: { kind: "sample" } });
      return;
    }
    const rec = await mapStore.get(id);
    if (rec) {
      loadMap(rec.map, rec.topology);
      mapView?.setMesh(rec.mesh ?? null);
      showView({
        map: rec.map,
        topology: rec.topology ?? null,
        groups: rec.groups ?? null,
        source: id === deviceOwnMapId ? { kind: "device", name: rec.name } : { kind: "library", name: rec.name, deviceConnected: deviceConnected() },
      });
    } else {
      const sample = generateFixture("tree", { count: 160, seed: 3, jitterFrac: 0.06 });
      loadMap(sample);
      showView({ map: sample, source: { kind: "sample" } });
    }
  }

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
      // Honour any chip toggles made before the view existed (the constructor
      // seeds from the same defaults, so this only matters after a user change).
      mapView.showGrid = previewGrid;
      mapView.showTriad = previewTriad;
      mapView.setLedColors(new Uint8Array(map.leds.length * 3));
      mapView.setLedMarks(debugMarks);
      mapView.setSelectedLed(debugSelected);
      mapView.onLedPick = debugPick;
      // The stats line stops short of the overlaid grid/axes/map buttons (lower right).
      mapView.statsRightInset = () => {
        const w = canvas.parentElement?.querySelector<HTMLElement>(".fxedit-previewoverlay")?.offsetWidth ?? 0;
        return w ? w + 8 : 0;
      };
      mapView.start();
    } else {
      mapView.update(map);
      mapView.setLedColors(new Uint8Array(map.leds.length * 3));
    }
    void refreshTopology(map, topology);
  }

  // Compute the current map's per-LED topology (led.seg/s/branch) so the preview
  // matches the device. Uses the stored topology when present, else extracts one
  // (the same path real data takes) so synthetic/junction fixtures preview their
  // topology too. Async + token-guarded: a newer map load supersedes an older
  // extraction that's still running.
  async function refreshTopology(map: OutputMap, topology?: Topology): Promise<void> {
    const token = ++topoToken;
    let topo = topology;
    if (topo === undefined) {
      topo = await extractTopology(map).catch(() => undefined);
    }
    if (token !== topoToken || disposed || currentMap !== map) return;
    currentRawTopo = topo ?? null;
    currentTopo = deriveLedTopology(map, topo);
    preview?.setTopology(currentTopo);
    watchCtl?.setTopology(currentTopo);
  }

  // -- compile --------------------------------------------------------------
  function scheduleCompile(): void {
    if (compileTimer !== null) clearTimeout(compileTimer);
    // Signal "compiling…" immediately on any edit; the worker call is debounced
    // but the UI shows intent right away.
    setStatusCompiling();
    compileTimer = window.setTimeout(() => void compileNow(), COMPILE_DEBOUNCE_MS);
  }

  function scheduleSave(): void {
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      void effectStore.save(effectId, codeEl.value);
    }, SAVE_DEBOUNCE_MS);
  }

  /** Auto-push one clean compile — unless it is an AI draft over the frame
   * budget (#443): that stays an optimizing preview, and the fixture keeps
   * playing what it has until the draft fits (or the user pushes it anyway). */
  async function autoPushCompiled(bytecode: Uint8Array): Promise<PushOutcome> {
    if (chatBusy) {
      // Only a calibrated estimate or a measurement can hold a draft
      // (holdAgentAutoPush / trustedBudget): an uncalibrated one never gates.
      const budget = await draftBudgetOf(bytecode);
      if (holdAgentAutoPush({ agentTurn: chatBusy, budget })) {
        heldDraft = bytecode;
        const at = `${Math.round((budget?.fraction ?? 0) * 100)}% of the frame budget`;
        devStatus.textContent =
          `Auto-push held: the AI draft is at ${at} ` +
          `(${budget?.source === "measured" ? "measured" : "calibrated estimate"}) — still optimizing; the device keeps the previous effect.`;
        return { kind: "held", detail: `held back — it is at ${at} (${budget?.source === "measured" ? "measured on the fixture" : "calibrated estimate"}); the fixture keeps the previous effect until it fits or the user pushes it anyway.` };
      }
    }
    if (bytecode !== lastBytecode) return { kind: "failed", error: "superseded by a newer compile" };
    return pushBytecode(bytecode);
  }

  /** Compile once and update all sinks. Returns the FxCompiled for callers that
   * need the result (the AI set_script tool). Superseded compiles no-op. */
  async function compileNow(): Promise<void> {
    // Mark busy synchronously so a compile kicked off programmatically (AI) is
    // visible before the worker returns.
    setStatusCompiling();
    const src = codeEl.value;
    const seq = ++compileSeq;
    lastPushOutcome = null;
    const byAgent = agentCompile;
    const r = await worker.compile(src);
    if (seq !== compileSeq || disposed) return; // a newer compile supersedes us
    const failed = recordEditorCompile("web-editor", {
      source: src,
      ok: r.ok,
      diagnostics: r.diagnostics,
      origin: byAgent ? "agent" : "human",
      ...(r.compilerUnavailable !== undefined ? { unavailable: true } : {}),
      provider: agentProvider,
      conversation: () => transcript,
    });
    if (byAgent && failed) turnCompileFailure ??= failed;

    const warnings = r.warnings ?? [];
    renderDiagnostics([...r.diagnostics, ...warnings]);
    setMarks(r.ok ? [] : r.diagnostics, warnings);
    if (!r.ok && r.compilerUnavailable !== undefined) {
      // The compiler couldn't be downloaded (retried in the background; the
      // status listener recompiles when it lands): a network problem, not an
      // error in the effect — say so, to the user and to the agent.
      setStatusErr(compilerStatusText(worker.lastStatus ?? { phase: "failed", attempt: 0 }) ?? "couldn't download the effect compiler");
      lastCompileSummary = compilerUnavailableToolResult(r.compilerUnavailable);
      lastDisassembly = "";
      lastBytecode = null;
      disasmPre.textContent = "";
      videoPanel.setBytecode(null);
      void updateBudgetBar(null);
      return;
    }
    if (!r.ok) {
      const first = r.diagnostics[0];
      const summary = first ? `line ${first.line}: ${first.msg}` : "compile failed";
      setStatusErr(summary);
      lastCompileSummary = `ERROR — ${summary}`;
      lastDisassembly = "";
      lastBytecode = null;
      disasmPre.textContent = "";
      videoPanel.setBytecode(null);
      void updateBudgetBar(null);
      return;
    }
    lastBytecode = r.bytecode;
    lastCompiled = r;
    lastWarnings = r.warnings ?? [];
    setStatusOk(`compiled · ${r.uniforms.length} uniforms · ${r.bytecode.length} bytes`);
    void updateBudgetBar(r.bytecode);
    videoPanel.setBytecode(r.bytecode);
    lastCompileSummary = `OK — ${r.uniforms.length} uniforms, ${r.bytecode.length} bytes${warningsFeedback(r.warnings)}`;
    panel.setManifest(r.uniforms);
    if (initialScene && !sceneUniformsApplied) {
      panel.hydrate(sceneUniformValues(r.uniforms, initialScene.uniforms));
      sceneUniformsApplied = true;
    }
    lastUniforms = r.uniforms;
    clockBound = clockBindings(r.uniforms);
    clockScrubber.setVisible(clockBound.length > 0);
    // Auto-push: a clean compile goes straight to the connected device — but only
    // when the .fxb actually changed, so a whitespace-only edit doesn't re-flash.
    if (!appState.client?.isConnected) {
      lastPushOutcome = Promise.resolve({ kind: "not_connected", autoPush: autoPushCb.checked });
    } else if (!autoPushCb.checked) {
      lastPushOutcome = Promise.resolve({ kind: "autopush_off" });
    } else if (needsPush(r.bytecode, { fxb: lastPushedFxb, device: lastPushedDevice }, deviceStore.activeId())) {
      lastPushOutcome = autoPushCompiled(r.bytecode);
    } else {
      lastPushOutcome = Promise.resolve({ kind: "already" });
    }
    midiRouter.setManifest(r.uniforms);
    // Auto-bind uniforms to like-named controls ("speed" uniform ↔ a knob named
    // "speed") — fills gaps only, never overrides an explicit binding. Emits, so
    // the panel re-renders; then refresh its manifest for the drivable list.
    midiStore.autoBind(effectId, r.uniforms.filter(isAutoBindable).map((u) => u.name));
    midiPanel.setManifest(r.uniforms);
    // A preview failure (e.g. the fx-vm module can't load) must not block the
    // rest of the compile pipeline — the status, uniforms and disassembly below
    // are independent of the live preview.
    try {
      await swapPreview(r.bytecode);
      lastCompiledSrc = src;
      watchCtl?.compiled(src);
    } catch (err) {
      console.warn("live preview unavailable:", err);
    }

    // Refresh disassembly (authoritative Rust disassembler via the worker).
    const disasm = await worker.disassemble(r.bytecode);
    if (seq !== compileSeq || disposed) return;
    lastDisassembly = disasm;
    disasmPre.textContent = disasm;
  }

  async function swapPreview(bytecode: Uint8Array): Promise<void> {
    preview?.dispose();
    preview = await FxPreview.create(bytecode);
    previewFxb = bytecode;
    if (disposed) {
      preview.dispose();
      preview = null;
      return;
    }
    for (const { slot, value } of panel.values()) preview.setUniform(slot, value);
    if (currentTopo !== null) preview.setTopology(currentTopo);
    linkPreviewGroups();
    startT = performance.now();
    frame = 0;
    pausedTime = 0;
  }

  function renderDiagnostics(diags: { line: number; col: number; msg: string }[]): void {
    diagsEl.replaceChildren();
    for (const d of diags) {
      const li = document.createElement("li");
      li.textContent = `line ${d.line}, col ${d.col}: ${d.msg}`;
      diagsEl.appendChild(li);
    }
  }

  // -- animation ------------------------------------------------------------
  function tick(t: number): void {
    raf = requestAnimationFrame(tick);
    const dt = lastT === 0 ? 16 : Math.min(100, t - lastT);
    lastT = t;
    if (mapView !== null && debugColors !== null) {
      // The FX debugger is showing the DEVICE's frame (or a diff) instead.
      mapView.setLedColors(debugColors);
      return;
    }
    watchCtl?.draw();
    // Paused (Watch pane): the frame stays; a scrubbed one is shown by the pane.
    if (watchCtl?.paused) return;
    runPreviewFrame((t - startT) / 1000, dt / 1000);
  }

  /** One live preview frame (the rAF loop, or a Watch step while paused). */
  function runPreviewFrame(time: number, dtS: number): void {
    if (preview === null || mapView === null || currentMap === null || positions === null) return;
    const n = frame++;
    feedClock(preview);
    preview.tick(time, dtS, n, currentMap.leds.length);
    mapView.setLedColors(preview.shadeAll(positions));
    watchCtl?.liveFrame(time, dtS, n, currentMap.leds.length, positions);
  }

  /** The clock uniforms the lamp's firmware writes, from the preview time. */
  function feedClock(p: FxPreview): void {
    if (clockBound.length > 0) applyClockUniforms(clockBound, clockScrubber.current(), (slot, v) => {
        p.setUniform(slot, v);
        watchCtl?.setUniform(slot, v);
      });
  }

  // -- AI chat: run one user turn through the tool-use loop ------------------
  async function runChat(): Promise<void> {
    const ask = chatInput.value.trim();
    if (!ask) return;
    chatVoice.onSend();
    // First prompt with no AI set up: the model-setup sheet picks a tier, then
    // this same prompt is sent (docs/design/ai-tiers.md). Dismissing it keeps
    // the typed text; a setup that leaves the page (OpenRouter sign-in,
    // Settings ▸ AI) sends it when the user comes back (takePendingAsk below).
    if (!screenOpts.demo && !isAiConfigured()) {
      if (!(await openModelSetup({ ask, route: location.hash }))) return;
      if (disposed) return;
    }
    chatInput.value = "";
    await submitChat(ask);
  }

  // The canned "magic remap" prompt (FUG-9): the model reads the effect's
  // uniforms + the named MIDI controls and wires them via the mapping layer —
  // never by editing the effect source.
  const REMAP_PROMPT = MIDI_REMAP_PROMPT;

  async function runRemap(): Promise<void> {
    if (chatBusy) return;
    // Surface the AI-chat pane so the user sees what the remap is doing.
    if (!layout.isVisible("chat")) layout.setVisible("chat", true);
    await submitChat(REMAP_PROMPT, { label: "Remap MIDI controls" });
  }

  /** Build the always-included MIDI context for the AI: the effect's drivable
   * uniforms (colours with their current value), the globally-named controls,
   * and the current bindings. */
  function midiListSummary(): string {
    return sharedMidiListSummary({
      uniforms: lastUniforms,
      values: (u) => panelValue(u.slot),
      semantics: midiStore.semantics(),
      bindings: midiStore.bindings(effectId),
      midiEnabled: midiManager.enabled,
    });
  }

  /** The editor panel's current value for a slot (undefined if unknown). */
  function panelValue(slot: number): number[] | undefined {
    return panel.values().find((v) => v.slot === slot)?.value;
  }

  /** Apply AI-proposed mappings to the mapping layer (never the source). */
  function applyMidiMappings(mappings: MidiMappingCall[]): string {
    const { applied, skipped } = validateMidiMappings(mappings, lastUniforms);
    midiStore.replaceBindings(effectId, applied);
    return `Applied ${applied.length} mapping(s)${
      skipped.length ? `; skipped: ${skipped.join(", ")}` : ""
    }. The effect source was not modified.`;
  }

  /** Estimate the current program across the AI estimation fleet and render the
   * per-device budget report for the AI (FUG-11 feedback signal). Falls back to
   * the map's LED count for any fleet target and to the active device / default
   * when no fleet is configured. */
  async function estimateFleetReport(): Promise<string> {
    if (lastBytecode === null) {
      return "No compiled program to estimate — the current source does not compile. Fix the errors (or call set_script) first, then estimate again.";
    }
    const fallbackLeds = currentMap ? currentMap.leds.length : 256;
    const targets = await resolveFleetTargets(fallbackLeds);
    // Until the cost model is calibrated on the user's board the simulator is
    // noise: no numbers for the AI (the budget bar still shows humans its
    // labelled estimate). The fixture's measurement is the gold standard.
    if (!targets.some((t) => t.calibrated)) {
      return uncalibratedEstimateToolResult(!screenOpts.demo && canMeasure(perfDeviceFromClient(appState.client)));
    }
    const fleet = estimateAcrossDevices(lastBytecode, targets);
    return describeFleet(fleet, { bytecode: lastBytecode, source: codeEl.value, warnings: lastWarnings });
  }

  /** measure_on_device: run the latest compile on the connected fixture and
   * report the measured perf stream (devicePerf.ts), next to the estimate. */
  async function measureCurrentOnDevice(args: MeasureOnDeviceCall): Promise<string> {
    const bytecode = lastBytecode;
    if (bytecode === null) {
      return "No compiled program to measure — the current source does not compile. Fix it (set_script) first.";
    }
    const { table, stored } = await costTableStore.resolveTable();
    const { values, unknown } = resolveUniforms(args.uniforms, lastUniforms);
    // The panel's current values (as a Push sends them), with the model's
    // operating point on top — the device starts an upload from defaults.
    const bySlot = new Map(panel.values().map((v) => [v.slot, v] as const));
    for (const v of values) bySlot.set(v.slot, v);
    const result = await measureOnDevice(perfDeviceFromClient(appState.client), {
      effectId,
      bytecode,
      alreadyRunning: runningEffectId === effectId && bytesEqual(bytecode, lastPushedFxb),
      seconds: args.seconds,
      uniforms: [...bySlot.values()],
      table,
      calibrated: stored !== null,
      predict: (ledCount) => {
        const est = estimateFrameTime({ bytecode, ledCount, table });
        return { totalMs: est.totalMs, lowMs: est.errorBand.lowMs, highMs: est.errorBand.highMs };
      },
    });
    // The fixture now runs this workspace's program (same as a manual Push).
    if (result.deployed) {
      lastPushedFxb = bytecode;
      lastPushedDevice = deviceStore.activeId();
      runningEffectId = effectId;
      if (heldDraft !== null && bytesEqual(heldDraft, bytecode)) heldDraft = null;
      refreshMismatch();
    }
    if (result.budgetFraction !== undefined) {
      measuredBudgets.set(bytecode, { fraction: result.budgetFraction, source: "measured" });
    }
    return unknown.length > 0
      ? `${result.text}\n(Ignored unknown uniforms: ${unknown.join(", ")}.)`
      : result.text;
  }

  /** The effective live uniform values for the agent's context (#452). */
  function liveUniformsContext(): string {
    return describeLiveUniforms(lastUniforms, panel.values(), midiStore.bindings(effectId));
  }

  /** set_live_uniforms (#452): change only the named live values — panel,
   * preview, and the fixture when it honestly runs this effect. */
  function applyLiveUniforms(call: LiveUniformCall): string {
    const plan = planLiveUniformChange(lastUniforms, panel.values(), call);
    const c = appState.client;
    const device = liveDeviceSink({
      demo: screenOpts.demo === true,
      connected: c?.isConnected ?? false,
      runningEffectId,
      effectId,
      pushedCurrent: lastBytecode !== null && bytesEqual(lastBytecode, lastPushedFxb),
    });
    for (const ch of plan.changes) {
      panel.setLive(ch.slot, ch.to);
      preview?.setUniform(ch.slot, ch.to);
      watchCtl?.setUniform(ch.slot, ch.to);
      if (c?.isConnected && (device === "sent" || device === "sent-maybe-stale")) c.live.setUniform(ch.slot, ch.to);
    }
    if (plan.changes.length > 0) scheduleSave();
    return describeLiveUniformResult(plan, {
      preview: preview !== null,
      device,
      midiBound: midiStore.bindings(effectId),
    });
  }

  // -- end-of-turn honesty (#451 exhausted turns, #443 over-budget drafts) ---
  let turnActionsEl: HTMLElement | null = null;
  function clearTurnActions(): void {
    turnActionsEl?.remove();
    turnActionsEl = null;
  }
  function renderTurnActions(actions: DraftAction[], budget: DraftBudget | null): void {
    clearTurnActions();
    if (actions.length === 0) return;
    const row = document.createElement("div");
    row.className = "fxedit-turnactions";
    const label: Record<DraftAction, string> = {
      continue: "Continue",
      optimize: "Keep optimizing",
      push: "Push anyway",
    };
    for (const a of actions) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "fxedit-turnaction";
      b.textContent = label[a];
      b.addEventListener("click", () => {
        if (chatBusy) return;
        clearTurnActions();
        if (a === "continue") void submitChat("Continue", { resume: true });
        else if (a === "optimize" && budget) void submitChat(optimizeAsk(budget), { label: "Keep optimizing" });
        else if (a === "push" && lastBytecode) void pushBytecode(lastBytecode);
      });
      row.appendChild(b);
    }
    chatLog.appendChild(row);
    chatLog.scrollTop = chatLog.scrollHeight;
    turnActionsEl = row;
  }

  // On-device measurements per compiled program (beat the estimate, #443).
  const measuredBudgets = new WeakMap<Uint8Array, DraftBudget>();

  /** After a turn: say plainly when the draft is not ready, and offer recovery. */
  async function showTurnActions(end: AgentTurnEnd, error: string | undefined, scripted: boolean): Promise<void> {
    const bytecode = lastBytecode;
    const canResume = endsWithToolResults(chatHistory);
    const budget = bytecode ? measuredBudgets.get(bytecode) ?? (await draftBudgetOf(bytecode)) : null;
    if (disposed || chatBusy) return;
    const stalled = end !== "complete" && end !== "finished-after-script";
    const notice =
      scripted || stalled
        ? draftNotice({
            end,
            budget,
            onDevice: bytecode !== null && bytesEqual(bytecode, lastPushedFxb) && runningEffectId === effectId,
            held: bytecode !== null && heldDraft !== null && bytesEqual(heldDraft, bytecode),
            connected: appState.client?.isConnected ?? false,
            error,
            canResume,
          })
        : null;
    if (notice) {
      const row = appendChat("assistant", notice.text);
      if (notice.tone !== "info") row.classList.add(notice.tone === "error" ? "fxedit-msg--alert" : "fxedit-msg--warn");
      persistChat();
      renderTurnActions(notice.actions, budget);
    } else if (canResume && stalled) {
      renderTurnActions(["continue"], budget);
    }
  }

  // A restored conversation that stopped on unassessed tool results can resume.
  if (endsWithToolResults(chatHistory)) renderTurnActions(["continue"], null);

  // A first prompt kept across a setup detour (OpenRouter sign-in redirect or
  // Settings ▸ AI): send it now that AI is set up. Deferred so the screen
  // finishes mounting first.
  if (!screenOpts.demo && isAiConfigured()) {
    const pendingAsk = takePendingAsk(location.hash);
    if (pendingAsk) {
      setTimeout(() => {
        if (!disposed) void submitChat(pendingAsk);
      }, 0);
    }
  }

  /** Shared body: ground the turn in the editor context, run the tool loop.
   * `resume` continues a turn that stopped on unassessed tool results (#451). */
  async function submitChat(ask: string, opts: { label?: string; resume?: boolean } = {}): Promise<void> {
    if (chatBusy) return;
    if (!screenOpts.demo && !isAiConfigured()) {
      // AI not set up yet: pick a tier first (no prompt kept for canned asks).
      if (!(await openModelSetup()) || disposed) return;
    }
    clearTurnActions();
    appendChat("user", opts.label ?? ask);

    // Ground the turn in the current editor + latest compile. Include the
    // disassembly ONLY for capable (cloud/WebGPU) models: it's ~1k extra prompt
    // tokens that a tiny on-device CPU model would spend minutes prefilling for
    // little benefit, so the wllama path drops it (it also gets the condensed
    // system spec — see generate.ts).
    const cpuMode = !demoProvider && getAiConfig().kind === "wllama";
    if (opts.resume && endsWithToolResults(chatHistory)) {
      // Deliberate continuation: the model picks up at the tool results it never
      // saw — nothing already executed is re-run.
      pushUserAsk(chatHistory, CONTINUE_NOTE);
    } else {
      const liveUniforms = liveUniformsContext();
      const ctx = editorContext({
        source: codeEl.value,
        compileSummary: lastCompileSummary,
        ...(lastDisassembly && !cpuMode ? { disassembly: lastDisassembly } : {}),
        ...(liveUniforms ? { liveUniforms } : {}),
      });
      pushUserAsk(chatHistory, `${ctx}\n\nUser: ${ask}`);
    }

    chatBusy = true;
    chatSend.disabled = true;
    chatTurns += 1;
    let turnError: string | undefined;
    let turnEnd: AgentTurnEnd = "complete";
    let scripted = false;
    const recorder = new TurnRecorder({ turn: chatTurns, ask: opts.label ?? ask, sourceBefore: codeEl.value });
    let replyRow: HTMLElement | null = null;
    let replyText = "";
    let explained = false;
    setChatStatus("Thinking…");

    // Per-device builtin cost listing (from the user's calibrated board if any,
    // else the default model) so the model knows the relative cost of each fn.
    let deviceCosts: string | undefined;
    try {
      const { table, stored } = await costTableStore.resolveTable();
      deviceCosts = builtinCostsToPrompt(table, stored !== null);
    } catch {
      deviceCosts = undefined;
    }

    try {
      const result: ChatTurnResult = await runChatTurn(
        chatHistory,
        {
        signal: chatAbort.signal,
        onThinking: () => setChatStatus("Thinking…"),
        // Live status as the response streams (thinking → tool verb → the model's
        // own set_script summary), so a long turn narrates itself in real time.
        onStatus: (label) => setChatStatus(label),
        onSetScript: async (source, summary) => {
          // Streaming already surfaced the summary live; keep it sticky through
          // the fast client-side compile instead of flicking to "Compiling…".
          if (summary) setChatStatus(summary);
          scripted = true;
          codeEl.value = source;
          paintHighlight();
          syncScroll();
          scheduleSave();
          agentCompile = true;
          try {
            await compileNow();
          } finally {
            agentCompile = false;
          }
          // Feed disassembly back only to capable models (see cpuMode above) — the
          // CPU path keeps every tool round lean.
          // Kept live values that now differ from the new defaults (#452): the
          // one case where a compiled source edit changes nothing on screen.
          const kept = lastCompileSummary.startsWith("OK") ? retainedLiveNote(lastUniforms, panel.values()) : "";
          // What reached the fixture, stated plainly (SENT / NOT SENT + why). No
          // budget estimate here: an uncalibrated simulator is noise and must
          // not steer send decisions; a calibrated one already gates auto-push
          // (holdAgentAutoPush), and the fixture's measurement is the standard.
          const outcome = lastCompileSummary.startsWith("OK") && lastPushOutcome ? pushOutcomeNote(await lastPushOutcome) : "";
          return `Compile result: ${lastCompileSummary}${outcome ? `\n\nDevice: ${outcome}` : ""}${kept ? `\n\n${kept}` : ""}${
            lastDisassembly && !cpuMode ? `\n\nDisassembly:\n${lastDisassembly}` : ""
          }`;
        },
        onCapturePreview: async () => {
          setChatStatus("Taking a screenshot of the preview…");
          return capturePreviewImage();
        },
        onListMidi: async () => {
          setChatStatus("Reading MIDI controls…");
          return midiListSummary();
        },
        onSetMidiMapping: async (mappings) => {
          setChatStatus("Mapping MIDI controls…");
          return applyMidiMappings(mappings);
        },
        onEstimatePerformance: async () => {
          setChatStatus("Running a performance pass…");
          return estimateFleetReport();
        },
        // Offered only while a perf-capable fixture is connected (else the
        // tool and its prompt guidance are withheld for this turn).
        ...(!screenOpts.demo && canMeasure(perfDeviceFromClient(appState.client))
          ? {
              onMeasureOnDevice: async (args: MeasureOnDeviceCall) => {
                setChatStatus("Measuring on the fixture…");
                return measureCurrentOnDevice(args);
              },
            }
          : {}),
        // file_bug (docs/design/agent-bug-reports.md): a GitHub link by default;
        // direct filing asks the user here first.
        ...(!screenOpts.demo
          ? {
              onFileBug: appFileBugHook({
                surface: "web-editor",
                source: () => codeEl.value,
                client: () => appState.client,
                ai: aiSummary,
                confirm: (issue) => confirmDialog(confirmFilingText(issue)),
              }),
            }
          : {}),
        // Not on the free demo relay: it accepts only its five DEMO_TOOLS
        // (web/_worker.js validPayload) and rejects a request offering more.
        ...(!demoProvider
          ? {
              onSetLiveUniforms: async (call: LiveUniformCall) => {
                setChatStatus("Setting live values…");
                return applyLiveUniforms(call);
              },
            }
          : {}),
        // Code walkthroughs (D-541): every tool-capable provider except the
        // in-browser models (generate.ts checks) and the free demo relay,
        // whose shared allowance caps the tools a request may carry.
        ...(!demoProvider && explainView
          ? {
              explain: {
                ...explainView.hooks(),
                onStep: (step: ExplainStep) => {
                  explained = true;
                  explainView?.hooks().onStep(step);
                },
              },
            }
          : {}),
        onToolUse: () => undefined,
        onPrompt: (info) => {
          agentProvider = info.provider;
          recorder.onPrompt(info);
        },
        onTrace: (ev) => {
          recorder.onTrace(ev);
          onChatTrace(ev);
        },
        },
        deviceCosts,
        undefined,
        demoProvider,
        await aiFixtureTurnOpts(aiView),
      );
      clearChatStatus();
      turnEnd = result.outcome;
      // An exhausted round cap is NOT a finished answer (#451): say what is
      // unresolved instead of recycling interim narration as the reply.
      if (result.outcome === "exhausted") {
        replyText = describeExhaustedTurn(result);
        replyRow = appendChat("assistant", replyText);
        replyRow.classList.add("fxedit-msg--warn");
      } else if (result.text || !explained) {
        replyText = result.text || "(done)";
        replyRow = appendChat("assistant", replyText);
        if (result.text) chatVoice.speakReply(result.text);
      } else {
        // A walkthrough is the whole answer: its step list is the reply.
        replyText = "(walkthrough)";
        replyRow = explainView?.lastCard ?? null;
      }
      // Splanc AI credits: a gentle heads-up once the balance runs low.
      const left = getAiConfig().kind === "credits" ? takeLowBalanceWarning() : null;
      if (left !== null) {
        const low = appendChat("assistant", `Heads-up: ${formatCredits(Math.max(0, left))} left on your Splanc AI account.`);
        low.classList.add("fxedit-msg--warn");
        low.append(Button({ label: "Buy more", icon: "ai", variant: "quiet", onClick: () => openCreditsFlow("buy") }));
      }
    } catch (e) {
      clearChatStatus();
      turnError = msg(e);
      turnEnd = "error";
      replyText = e instanceof CreditsConsentDeclined ? turnError : `AI error: ${turnError}`;
      replyRow = appendChat("assistant", replyText);
      // Free-tier limit / revoked key: offer the tier picker right there.
      if (isFreeTierLimit(e) || (e instanceof OpenRouterError && e.kind === "auth")) {
        replyRow.append(
          Button({ label: "Model setup…", icon: "ai", variant: "quiet", onClick: () => void openModelSetup() }),
        );
      }
      // Splanc AI credits ran out (402): straight into the buy flow.
      if (isOutOfCredits(e)) {
        replyRow.append(
          Button({ label: "Buy credits", icon: "ai", variant: "quiet", onClick: () => openCreditsFlow("buy") }),
        );
      }
      // Signed out (restored on another device, or deleted): restore here.
      if (isSignedOut(e)) {
        replyRow.append(
          Button({ label: "Restore account", variant: "quiet", onClick: () => (forgetCreditsSession(), openCreditsFlow("restore")) }),
        );
      }
    } finally {
      const trace = recorder.finish({ reply: replyText, outcome: turnEnd, error: turnError, sourceAfter: codeEl.value });
      turnHistory.push(trace);
      if (replyRow && !screenOpts.demo) attachReport(replyRow, trace.turn);
      // Automatic compile-error reports are opt-in (D-867): the first AI compile
      // failure on this install offers them, once.
      const cf = turnCompileFailure;
      turnCompileFailure = null;
      if (cf && !screenOpts.demo) {
        const bubble = maybeCompileFailureBubble({
          diagnostic: cf,
          onSend: () => void openAgentFeedbackSheet(feedbackCtx, trace.turn, { initialReasons: ["stuck"], initialNote: compileFailureNote(cf) }),
        });
        if (bubble) chatLog.appendChild(bubble);
      }
      chatBusy = false;
      chatSend.disabled = false;
      chatLog.scrollTop = chatLog.scrollHeight;
      persistChat(); // survive navigation; only "New chat" clears it
      // Snapshot the (whole) transcript for off-device debugging. Best-effort.
      void chatLogStore.record({
        id: chatLogSessionId,
        screen: "effectEditor",
        effectId,
        effectName,
        turns: chatTurns,
        errored: turnError !== undefined,
        lastError: turnError,
        outcome: turnEnd,
        messages: chatHistory,
      });
      void showTurnActions(turnEnd, turnError, scripted);
    }
  }

  /** Refresh the live frame before encoding. Free-demo screenshots are bounded
   * JPEGs; configured providers retain the full-resolution PNG capture. */
  async function capturePreviewImage(): Promise<string> {
    await groupsLinked;
    // (Not while the Watch pane holds the preview paused: capture that frame.)
    if (!watchCtl?.paused) {
      // MapView runs its own rAF loop, so pushing fresh colors updates the
      // canvas on the next frame; the capture reflects the current effect.
      // The Watch VM runs the same frame (it mirrors every live frame).
      runPreviewFrame((performance.now() - startT) / 1000, 1 / 60);
    }
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    return demoProvider ? captureDemoPreview(canvas) : canvas.toDataURL("image/png");
  }

  // -- device ---------------------------------------------------------------
  // Upload already-compiled bytecode + the current uniforms to the device. Shared
  // by the manual Push button and the auto-push-on-compile path.
  async function pushBytecode(bytecode: Uint8Array): Promise<PushOutcome> {
    // Serialized with measure_on_device: an upload mid-capture would mix two
    // programs' perf windows.
    // The newest program wins: one still waiting is replaced, not sent after it.
    return pushBytecodeNow(bytecode);
  }

  let pushSeq = 0;
  async function pushBytecodeNow(bytecode: Uint8Array): Promise<PushOutcome> {
    const c = appState.client;
    if (!c?.isConnected) return { kind: "not_connected", autoPush: autoPushCb.checked };
    const choice = c.chooseEffect();
    const push = ++pushSeq;
    const says = (text: string): void => {
      if (push === pushSeq) devStatus.textContent = text;
    };
    says("Starting…");
    const stop = c.onEffectProgress((p) => {
      if (p.choice !== choice || p.phase === "failed" || p.phase === "replaced") return;
      says(progressWords(p, {
        effect: effectName, lamp: c.welcome?.deviceName || "this lamp", nameOf: (n) => meshMemberName(c, n) ?? nodeLabel(n),
      }));
    });
    let groupWarns: Awaited<ReturnType<typeof linkGroupsBeforeSend>> | undefined;
    const pushed = (): void => {
      if (groupWarns) toastGroupWarnings(groupWarns);
      lastPushedFxb = bytecode; // flashed — auto-push dedupes against this
      lastPushedDevice = deviceStore.activeId();
      if (heldDraft !== null && bytesEqual(heldDraft, bytecode)) heldDraft = null;
      if (panel.values().length > 0) c.setUniforms(panel.values());
      // Remember this effect now lives on the connected device (green badge +
      // the "On <device>" folder in the effects browser, FUG-110).
      deviceEffects.markSent(deviceStore.activeId(), effectId);
      // This effect is now the one running on the device → clears any mismatch.
      runningEffectId = effectId;
      refreshMismatch();
    };
    try {
      // LED groups (led-groups §5.1): the fixture's group module first, so the
      // load links the first frame.
      groupWarns = await linkGroupsBeforeSend(c, bytecode);
      await c.submitEffect(effectId, bytecode, true, undefined, false, { choice, gate: deviceGate });
      pushed();
      const name = c.welcome?.deviceName;
      return { kind: "sent", groupWarnings: groupWarns, ...(name ? { device: name } : {}) };
    } catch (e) {
      if (isReplaced(e)) {
        says("Not playing: something else was chosen.");
      } else if (e instanceof UploadUnansweredError) {
        says(e.message);
        // An auto-push can fail while the Device pane is closed: then as a toast.
        if (!devStatus.offsetParent) toast(e.message, { error: true, ms: UPLOAD_HELP_TOAST_MS, until: e.late });
        // The lamp loaded it after all: say so, unless a newer push reports for itself.
        void e.late.then(() => {
          if (push === pushSeq && appState.client === c && c.isConnected) {
            pushed();
            says(`Playing on ${c.welcome?.deviceName || "this lamp"}`);
          }
        });
      } else {
        says(e instanceof EffectNotPlayed ? msg(e) : `Couldn't start it: ${msg(e)}`);
      }
      return { kind: "failed", error: msg(e) };
    } finally {
      stop();
    }
  }

  async function storeOnDevice(): Promise<void> {
    const c = appState.client;
    if (!c?.isConnected) return;
    if (!deviceHasEffectStore(c.welcome)) {
      devStatus.textContent = "This device's firmware has no effect store.";
      return;
    }
    const r = await worker.compile(codeEl.value);
    if (!r.ok) {
      devStatus.textContent = "Fix compile errors before storing.";
      return;
    }
    devStatus.textContent = "Storing…";
    try {
      await withDeviceLock(async () => {
        // A stored core with groups needs its module on the device too (§5.3).
        toastGroupWarnings(await linkGroupsBeforeSend(c, r.bytecode));
        return c.storeEffect(effectId, effectName, r.bytecode);
      });
      devStatus.textContent = "Stored on the device (Device settings → Stored effects).";
    } catch (e) {
      devStatus.textContent = `store failed: ${storeErrorText(e)}`;
    }
  }

  async function sendToDevice(): Promise<void> {
    const c = appState.client;
    if (!c?.isConnected) return;
    const r = await worker.compile(codeEl.value);
    if (!r.ok) {
      devStatus.textContent = "Fix compile errors before sending.";
      return;
    }
    await pushBytecode(r.bytecode);
  }

  // Pull the uniforms of whatever effect is CURRENTLY RUNNING on the device
  // (get_effect_uniforms with no id → the active effect). If that isn't this
  // workspace's effect, flag the mismatch in the corner.
  async function hydrateFromDevice(): Promise<void> {
    const c = appState.client;
    if (!c?.isConnected) return;
    try {
      const r = await c.getEffectUniforms();
      runningEffectId = r.effectId;
      refreshMismatch();
      if (r.unavailable) {
        devStatus.textContent = `${CONTROLS_UNAVAILABLE_TEXT} The values here stay as they are.`;
        return;
      }
      panel.hydrate(r.current.map((x) => ({ slot: x.slot, value: x.value })));
      for (const { slot, value } of r.current) {
        preview?.setUniform(slot, value);
        watchCtl?.setUniform(slot, value);
      }
      devStatus.textContent =
        r.effectId === effectId
          ? "Pulled uniforms from device."
          : "Pulled uniforms — device is running a different effect.";
    } catch (e) {
      devStatus.textContent = `pull failed: ${msg(e)}`;
    }
  }

  // -- layout ---------------------------------------------------------------
  // Circular icon toggle for a preview overlay (grid / triad). Flips
  // mapView.showGrid / showTriad; safe before mapView exists. `initial` seeds
  // the pressed state from the Appearance defaults so the button matches the
  // MapView, which also starts from those defaults.
  function overlayToggle(
    iconName: IconName,
    title: string,
    initial: boolean,
    apply: (on: boolean) => void,
  ): HTMLButtonElement {
    let on = initial;
    const b = document.createElement("button");
    b.type = "button";
    b.title = title;
    b.setAttribute("aria-pressed", String(on));
    b.className = "fxedit-ovbtn" + (on ? " fxedit-ovbtn--on" : "");
    b.appendChild(icon(iconName));
    b.addEventListener("click", () => {
      on = !on;
      b.classList.toggle("fxedit-ovbtn--on", on);
      b.setAttribute("aria-pressed", String(on));
      apply(on);
    });
    return b;
  }

  // Seed the overlay toggles (and, when it exists, the live view) from the
  // Appearance grid/triad defaults; thereafter the buttons own the preview's
  // overlay state.
  const viewDefaults = renderSettings();
  previewGrid = viewDefaults.showGrid;
  previewTriad = viewDefaults.showTriad;

  // Map-picker button: opens the map dropdown menu (anchored above it).
  const mapBtn = document.createElement("button");
  mapBtn.type = "button";
  mapBtn.title = "Preview map";
  mapBtn.setAttribute("aria-controls", mapMenu.id);
  mapBtn.setAttribute("aria-expanded", "false");
  mapBtn.className = "fxedit-ovbtn";
  mapBtn.appendChild(icon("map"));
  mapBtn.addEventListener("click", () => toggleMapMenu());
  const mapBtnWrap = document.createElement("div");
  mapBtnWrap.className = "fxedit-ovbtnwrap";
  mapBtnWrap.append(mapBtn, mapMenu);

  // A cluster of circular graphical buttons overlaid on the lower-right of the
  // 3D view (grid / triad overlay toggles + map picker), reclaiming the space
  // the old control strip took up below the canvas.
  const previewOverlay = document.createElement("div");
  previewOverlay.className = "fxedit-previewoverlay";
  previewOverlay.append(
    overlayToggle("grid", "Toggle floor grid", previewGrid, (v) => {
      previewGrid = v;
      if (mapView) mapView.showGrid = v;
    }),
    overlayToggle("triad", "Toggle world axes", previewTriad, (v) => {
      previewTriad = v;
      if (mapView) mapView.showTriad = v;
    }),
    mapBtnWrap,
  );

  // Preview pane content: the canvas fills the pane and the controls overlay
  // its lower-right corner. The canvas node is STABLE — it's created once and
  // only re-parented, so MapView keeps drawing to it.
  const previewBody = document.createElement("div");
  previewBody.className = "fxedit-previewbody";
  previewBody.append(canvas, previewOverlay);

  // Chat pane content. "New chat" (clear the persisted conversation) lives in the
  // ⋯ overflow menu rather than taking vertical space here.
  const chatBody = document.createElement("div");
  chatBody.className = "fxedit-chatbody";
  if (screenOpts.demo) {
    const note = document.createElement("div");
    note.className = "fxedit-chat-demo-note";
    if (demoProvider) {
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Free AI · public effects only · data use";
      const disclosure = document.createElement("p");
      disclosure.textContent = "OpenRouter and its model providers receive your chat, effect code, tool results and requested preview images. Providers may use these for model improvement. Don’t share private or personal information. Free usage is limited.";
      details.append(summary, disclosure);
      note.appendChild(details);
    } else note.textContent = "Using your configured AI provider";
    chatBody.appendChild(note);
  }
  chatBody.append(chatLog, chatInputWrap, chatVoice.el);
  // Keep the existing focused input usable when its dock is too short.
  const fitKeyboardInputs = (): void => {
    const active = document.activeElement;
    const keyboard = document.documentElement.hasAttribute("data-ime");
    const dockComposer = keyboard && active === chatInput &&
      chatBody.getBoundingClientRect().bottom - chatLog.getBoundingClientRect().top < chatInputWrap.offsetHeight;
    chatBody.toggleAttribute("data-ime-dock-composer", dockComposer);
    let dockCode = false;
    if (keyboard && active === codeEl) {
      const viewport = el.getBoundingClientRect();
      const pane = editorWrap.getBoundingClientRect();
      const available = Math.min(viewport.bottom, pane.bottom) - Math.max(viewport.top, pane.top);
      const style = getComputedStyle(codeEl);
      const line = parseFloat(style.lineHeight) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      dockCode = available < line;
    }
    editorWrap.toggleAttribute("data-ime-dock-code", dockCode);
  };
  const keyboardResize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fitKeyboardInputs);
  keyboardResize?.observe(el);
  keyboardResize?.observe(chatBody);
  keyboardResize?.observe(editorWrap);
  el.addEventListener("focusin", fitKeyboardInputs);
  el.addEventListener("focusout", () => requestAnimationFrame(fitKeyboardInputs));

  // "Device" pane content: the upload/download (send/hydrate) controls are the
  // primary surface; the compiler diagnostics list lives below under its own
  // label (both are "status" surfaces the user consults, not editing views).
  const diagBody = document.createElement("div");
  diagBody.className = "fxedit-diagbody";
  const diagsLegend = document.createElement("div");
  diagsLegend.className = "fxedit-legend";
  diagsLegend.textContent = "Diagnostics";
  diagBody.append(devTiles, autoPushRow, devStatus, kpStrip.el, diagsLegend, diagsEl);

  // Disassembly pane content (the .fxedit-disasm <pre>).
  const disasmBody = document.createElement("div");
  disasmBody.className = "fxedit-disasmbody";
  disasmBody.appendChild(disasmPre);

  // ---- docs pane + selection actions (D-541 PR 6) ---------------------------
  // Desktop: a dockable "Docs" pane. Phone: the same panel in a bottom sheet
  // (a fresh instance per open, so the pane's page stays where it was).
  /** Insert an example snippet on its own line above the caret's line. */
  function insertExample(snippet: string): void {
    codeEl.focus();
    const e = insertSnippetEdit(codeEl.value, codeEl.selectionStart, snippet);
    applyEdit(e);
    toast(`Inserted on line ${codeEl.value.slice(0, e.from).split("\n").length}`);
  }
  function copyText(text: string): void {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => toast("Copied"))
      .catch(() => toast("Couldn't copy: select the example and copy it", { error: true }));
  }
  const docsOpts = { onInsert: insertExample, onCopy: copyText };
  const docsPanel = new DocsPanel(docsOpts);
  let docsSheet: { close: () => void } | null = null;
  /** Open the docs at `term`'s page (or the index with the search focused). */
  function openDocs(term: string | null): void {
    if (window.matchMedia(NARROW_QUERY).matches) {
      docsSheet?.close();
      const sheet = Sheet("Docs", { onClose: () => (docsSheet = null) });
      sheet.body.classList.add("fxdocs-sheetbody");
      const panel = new DocsPanel({
        onInsert: (snippet) => {
          sheet.close();
          insertExample(snippet);
        },
        onCopy: copyText,
      });
      sheet.body.append(panel.node);
      if (term) panel.show(term);
      docsSheet = sheet;
      return;
    }
    layout.revealPane("docs");
    if (term) docsPanel.show(term);
    else docsPanel.focusSearch();
  }
  /** The selection (or caret) as a selection-action context. */
  function selectionContext(): { src: string; start: number; end: number; text: string; term: string | null } {
    const src = codeEl.value;
    const start = Math.min(codeEl.selectionStart, codeEl.selectionEnd);
    const end = Math.max(codeEl.selectionStart, codeEl.selectionEnd);
    return { src, start, end, text: src.slice(start, end), term: termAt(src, start, end) };
  }
  // ---- Watch pane (D-541 PR 11; host preview only, D-550) --------------------
  const watch = new WatchController({
    compileWatch: (src, ranges) => worker.compileWatch(src, ranges),
    live: () =>
      preview && currentMap && positions ? { preview, ledCount: currentMap.leds.length, positions } : null,
    uniforms: () => panel.values(),
    topology: () => currentTopo,
    linkGroups: (vm, fxb, live) => linkFixtureGroups(vm, fxb, aiView, live),
    showColors: (colors) => {
      if (mapView === null) return;
      if (colors) mapView.setLedColors(colors);
    },
    stepLive: () => {
      pausedTime += 1 / 60;
      runPreviewFrame(pausedTime, 1 / 60);
    },
    pausedChanged: (paused) => {
      const now = performance.now();
      if (paused) pausedTime = (now - startT) / 1000;
      else startT = now - pausedTime * 1000;
      lastT = 0;
    },
    selectCode: (start, end) => {
      codeEl.focus({ preventScroll: true });
      codeEl.setSelectionRange(start, end);
    },
  });
  watchCtl = watch;
  if (lastCompiledSrc) watch.compiled(lastCompiledSrc);
  /** Add the selection to the Watch pane and show it. */
  function addToWatch(ctx: { src: string; start: number; end: number }): void {
    void watch.add(ctx.src, ctx.start, ctx.end).then((ok) => {
      if (ok && !disposed) layout.revealPane("watch");
    });
  }
  const selectionActionList: SelectionAction[] = [
    {
      id: "docs",
      icon: "info",
      label: (ctx) => `Docs: ${ctx.term ?? ""}`,
      available: (ctx) => ctx.term !== null,
      run: (ctx) => openDocs(ctx.term),
    },
    {
      id: "watch",
      icon: "eye",
      label: () => "Add to Watch",
      // A selection (not a bare caret); the compiler decides if it is an expression.
      available: (ctx) => ctx.end > ctx.start && ctx.text.trim().length > 0,
      run: (ctx) => addToWatch(ctx),
    },
  ];
  const selectionActions = new SelectionActions({
    code: codeEl,
    wrap: codeWrap,
    caretPixel: (offset) => ({
      ...caretPixel(offset),
      lineH: parseFloat(getComputedStyle(codeEl).lineHeight) || 18,
    }),
    context: selectionContext,
    actions: () => selectionActionList,
  });

  // ---- pane model + slots -------------------------------------------------
  // Each pane wraps a STABLE content node (never recreated — only re-parented)
  // so the code textarea / MapView canvas / chat log preserve state across
  // relayouts. Panes live in "slots" (regions); the layout persists to
  // localStorage. On narrow viewports the wide layout is ignored: code +
  // uniforms are primary, the rest cycle through an overflow tab strip.
  const layout = new FxLayout({
    ...(screenOpts.demo ? { preset: "effects-demo" as const, storageKey: null } : {}),
    panes: [
      { id: "code", title: "Code", primary: true, node: editorWrap },
      { id: "uniforms", title: "Uniforms", primary: true, node: uniformsPane },
      { id: "preview", title: "Preview", node: previewBody },
      { id: "diagnostics", title: "Device", node: diagBody },
      { id: "disasm", title: "Disassembly", node: disasmBody },
      { id: "chat", title: "AI chat", node: chatBody },
      { id: "midi", title: "MIDI", node: midiPanel.node },
      { id: "video", title: "Video", node: videoPanel.node },
      { id: "docs", title: "Docs", node: docsPanel.node, wideOnly: true, home: "right" as const },
      { id: "watch", title: "Watch", node: watch.node, home: "bottom" as const },
      ...(fxDebugPanel ? [{ id: "fxdebug", title: "Debugger", node: fxDebugPanel.node }] : []),
    ],
    onRelayout: () => {
      resizePreviewCanvas();
      if (!mapMenu.inert && !mapBtn.isConnected) closeMapMenu();
      if (!layout.anyVisible() && el.classList.contains("fxedit-toolbar-hidden")) setToolbarHidden(false);
    },
    collapseToggle: {
      collapsed: () => el.classList.contains("fxedit-toolbar-hidden"),
      onExpand: () => {
        setToolbarHidden(false);
        kebab.focus({ preventScroll: true });
      },
    },
  });
  el.appendChild(layout.root);
  el.addEventListener("tutorial:reveal-pane", (event) => {
    const pane = (event as CustomEvent<unknown>).detail;
    if (typeof pane === "string") layout.revealPane(pane);
  });

  let loaded = false;
  let unsubAppState: (() => void) | null = null;

  async function load(): Promise<void> {
    const rec = await effectStore.get(effectId);
    if (disposed) return;
    if (!rec) {
      el.replaceChildren();
      const warn = document.createElement("div");
      warn.className = "screen-sub";
      warn.textContent = "Effect not found.";
      menuWrap.hidden = true;
      el.appendChild(warn);
      return;
    }
    setNameText(rec.name);
    nameLabel.disabled = false;
    codeEl.value = rec.source;
    loaded = true;
    initialScene = rec.scene;
    paintHighlight();

    // Preset source is read-only. Offer a copy for editing it.
    if (isBuiltinEffect(effectId)) {
      codeEl.readOnly = true;
      // The banner lives INSIDE the code-wrap (not the screen root) so it's
      // confined to the Code pane: it grays out the read-only code behind a
      // centered card and leaves every other control — uniform sliders,
      // preview, device — reachable. (effectStore.save is a no-op for built-ins
      // too, as a backstop.)
      const banner = document.createElement("div");
      banner.className = "fxedit-builtin";
      const card = document.createElement("div");
      card.className = "fxedit-builtin-card";
      const label = document.createElement("span");
      label.textContent = "Built-in effect";
      const sep = document.createElement("span");
      sep.className = "fxedit-builtin-sep";
      card.append(
        label,
        sep,
        Button({
          label: "Duplicate",
          icon: "duplicate",
          onClick: async () => {
            const nid = await effectStore.duplicate(effectId);
            if (nid) router.navigate(`/effects/edit/${nid}`);
          },
        }),
      );
      banner.appendChild(card);
      codeWrap.appendChild(banner);
    }

    try {
      // The remembered pick / the fixture's map first, then a demo scene's own map.
      const { chosen, fallback } = await populateMapPicker();
      const sceneMapId = initialScene
        ? (await mapStore.list()).find(map => map.deviceMapId === initialScene!.mapId)?.id
        : undefined;
      await selectMap(chosen ?? sceneMapId ?? fallback ?? "__fixture__");
    } catch (e) {
      // A preview/map hiccup must not disable the rest of the editor.
      console.error("effect editor: preview/map init failed", e);
      toast("Preview unavailable — editing still works", { error: true });
    }

    refreshDevice();
    // Offline video preview (FUG-39): stream the Video panel's frames into the
    // live preview VM, so camera/file input maps onto the effect's texture with
    // no hardware. `preview`/`currentMap` are captured mutably (both are swapped
    // on recompile / map change), so the adapter always targets the current VM.
    videoPanel.setPreview({
      setTexture: (texIndex, w, h, rgba) => {
        if (preview && currentMap) preview.setTexture(texIndex, w, h, rgba, currentMap.leds.length);
        if (currentMap) watchCtl?.setTexture(texIndex, w, h, rgba, currentMap.leds.length);
      },
    });
    if (disposed) return;
    try {
      if (!screenOpts.demo && layout.anyVisible() && localStorage.getItem(TOOLBAR_KEY) === "1") {
        el.classList.add("fxedit-toolbar-hidden");
      }
    } catch {
      /* Start with the toolbar shown. */
    }
    layout.mount();
    if (screenOpts.demo) disposeTour = mountEffectsTour(layout);
    resizePreviewCanvas();
    unsubAppState = appState.subscribe(() => refreshDevice());
    // Start routing MIDI into the uniform seam (moves the panel + preview +
    // device). Enabling access is a separate, user-gesture step in the MIDI pane.
    midiRouter.attach();

    raf = requestAnimationFrame(tick);
    scheduleCompile();
  }

  // Wire editor interactions SYNCHRONOUSLY (not inside the async load(), whose
  // awaits — map picker / preview — could throw and skip attachment, leaving the
  // textarea "dead": edits wouldn't repaint the backdrop and scroll wouldn't sync.
  codeEl.addEventListener("input", () => {
    paintHighlight();
    syncScroll();
    scheduleCompile();
    scheduleSave();
    schedulePopup();
    updateCursorPos();
  });
  codeEl.addEventListener("scroll", syncScroll);
  // Escape, then Tab, leaves the editor (Tab indents otherwise, so keyboard
  // users still have a way out — the convention code editors use).
  let tabLeaves = false;
  codeEl.addEventListener("keydown", (ev) => {
    if (isImeComposing(ev)) return;
    if (popupKeydown(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    hideDiagTip();
    // F1: the docs for the word under the caret (or the index).
    if (ev.key === "F1") {
      ev.preventDefault();
      openDocs(selectionContext().term);
      return;
    }
    const isF = ev.code === "KeyF" || ev.key === "F" || ev.key === "f";
    // Cmd+Shift+F (Mac) / Ctrl+Shift+F → auto-format; Shift+Alt+F (VS Code) too.
    if (isF && ev.shiftKey && (ev.metaKey || ev.ctrlKey || ev.altKey)) {
      ev.preventDefault();
      formatCode();
      return;
    }
    if (ev.key === "Escape") {
      tabLeaves = true;
      return;
    }
    const plain = !ev.metaKey && !ev.ctrlKey && !ev.altKey;
    if (ev.key === "Tab" && plain) {
      if (tabLeaves) {
        tabLeaves = false;
        return; // default: move focus
      }
      ev.preventDefault();
      const e = indentEdit(codeEl.value, codeEl.selectionStart, codeEl.selectionEnd, ev.shiftKey);
      if (e) applyEdit(e);
      return;
    }
    tabLeaves = false;
    if (ev.key === "Enter" && plain && !ev.shiftKey) {
      ev.preventDefault();
      applyEdit(newlineEdit(codeEl.value, codeEl.selectionStart, codeEl.selectionEnd));
      return;
    }
    if (ev.key === "}" && plain) {
      const e = closeBraceEdit(codeEl.value, codeEl.selectionStart, codeEl.selectionEnd);
      if (e) {
        ev.preventDefault();
        applyEdit(e);
      }
    }
  });
  codeEl.addEventListener("keyup", (ev) => {
    if (["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(ev.key)) return;
    schedulePopup();
  });
  codeEl.addEventListener("blur", () => closePopup());
  document.addEventListener("selectionchange", onSelectionChange);

  return {
    el,
    header: { title: name, action: menuWrap },
    onMount: () => {
      // Keep document scroll outside the workspace locked while panes resize.
      document.documentElement.classList.add("is-locked");
      document.body.classList.add("is-locked");
      codeSizeObserver?.observe(codeEl);
      void load();
      // Remote chat drive (repro-on-device): feed queued prompts into this turn.
      unregisterChatDriver = registerChatDriver((text) => submitChat(text));
    },
    onUnmount: () => {
      disposed = true;
      keyboardResize?.disconnect();
      chatAbort.abort();
      explainView?.dispose();
      chatVoice.dispose();
      disposeTour?.();
      unregisterChatDriver?.();
      document.documentElement.classList.remove("is-locked");
      document.body.classList.remove("is-locked");
      closeMenu();
      closeMapMenu();
      closePopup();
      codeSizeObserver?.disconnect();
      document.removeEventListener("selectionchange", onSelectionChange);
      if (raf) cancelAnimationFrame(raf);
      if (compileTimer !== null) clearTimeout(compileTimer);
      if (saveTimer !== null) clearTimeout(saveTimer);
      if (popupTimer !== null) clearTimeout(popupTimer);
      if (loaded) void effectStore.save(effectId, codeEl.value);
      unsubAppState?.();
      midiRouter.detach();
      midiPanel.dispose();
      videoPanel.dispose();
      clockScrubber.dispose();
      fxDebugPanel?.dispose();
      selectionActions.dispose();
      watch.dispose();
      docsSheet?.close();
      layout.unmount();
      preview?.dispose();
      worker.dispose();
      mapView?.stop();
      mapView = null;
    },
  };
}
