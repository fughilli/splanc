/**
 * Voice-input wrapper for Acid Mode (FUG-106) — a thin, typed shim over the Web
 * Speech API (`SpeechRecognition` / `webkitSpeechRecognition`). The browser's
 * lib.dom types don't ship SpeechRecognition, so we declare the minimal surface
 * we use and feature-detect at runtime; where it's absent the screen falls back
 * to a text box.
 *
 * The mic is push-to-talk from the UI's perspective: `start()` begins listening,
 * interim results stream to `onPartial`, and the settled utterance arrives via
 * `onFinal` (also on `stop()`/end).
 *
 * End of utterance is OURS, not the platform's: the session ends only after the
 * configured pause (voicePause.ts, Settings ▸ AI ▸ Voice) of silence, measured
 * from the last change in the transcript. A recognizer that ends on its own
 * first (Chrome's endpointer, Android, SFSpeechRecognizer's final result or
 * its no-speech error) is restarted and its text carried over, so a mid-thought
 * breath no longer sends half a sentence. `stop()` (a tap, a hold released)
 * still ends it at once.
 */

import { registerPlugin } from "@capacitor/core";
import { isIosNative } from "../../net/native";
import { getVoicePauseMs } from "./voicePause";

interface SpeechRecognitionAlternative {
  transcript: string;
}
interface SpeechRecognitionResult {
  readonly length: number;
  isFinal: boolean;
  [index: number]: SpeechRecognitionAlternative;
}
interface SpeechRecognitionResultList {
  readonly length: number;
  [index: number]: SpeechRecognitionResult;
}
export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: SpeechRecognitionResultList;
}
export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
}
export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function recognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** True when we can do speech recognition (else use the text box). */
export function voiceSupported(): boolean {
  // iOS WKWebView exposes `webkitSpeechRecognition` but it aborts immediately
  // with no transcript (the Web Speech API only functions in Safari, not a
  // WKWebView). On iOS native we instead drive the native SFSpeechRecognizer via
  // @capacitor-community/speech-recognition (see NativeVoiceSession), so voice IS
  // supported there — createVoice() returns the plugin-backed session.
  if (isIosNative()) return true;
  return recognitionCtor() !== null;
}

export interface VoiceHooks {
  /** Interim (not-yet-final) transcript as the user speaks. */
  onPartial?: (text: string) => void;
  /** The settled utterance once the user stops. Empty string → heard nothing. */
  onFinal: (text: string) => void;
  /** Recognition error (permission denied, no-speech, etc.). */
  onError?: (message: string) => void;
  /** Listening ended (naturally or via stop()). */
  onEnd?: () => void;
}

export interface VoiceSession {
  start(): void;
  stop(): void;
  readonly listening: boolean;
}

export interface VoiceOptions {
  /** The silence (ms) that ends an utterance; read at each (re)arm, so a
   * settings change applies to the next pause. Default: the saved setting. */
  pauseMs?: () => number;
}

/** Auto-stop if the user never speaks at all (mic opened, nothing heard). The
 * configured pause wins if it is longer. */
export const NO_SPEECH_MS = 5000;
/** A platform recognizer that ends on its own this many times in a row
 * without new words is given up on (the utterance so far is sent). */
export const MAX_QUIET_RESTARTS = 3;
/** After we ask the recognizer to stop, finish anyway if it never says it ended. */
export const STOP_GRACE_MS = 2000;

/** Join transcript pieces from separate recognizer runs with one space. */
function joinText(a: string, b: string): string {
  const x = a.trim();
  const y = b.trim();
  return x && y ? `${x} ${y}` : x || y;
}

/** What counts as "the transcript changed": the words, not the punctuation or
 * casing a recognizer adds when it finalises what it already showed. */
function wordsOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Chrome on Android repeats earlier results in `continuous` mode, so there we
 * run one phrase per recognizer and restart between phrases instead. */
function preferContinuous(): boolean {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
  return !/Android/i.test(ua);
}

/** Create a voice session, or null if unsupported. */
export function createVoice(hooks: VoiceHooks, opts: VoiceOptions = {}): VoiceSession | null {
  const pauseMs = opts.pauseMs ?? getVoicePauseMs;
  // iOS: the Web Speech API is dead in a WKWebView — use the native plugin.
  if (isIosNative()) return new NativeVoiceSession(hooks, speechBridge, pauseMs);

  const Ctor = recognitionCtor();
  if (Ctor === null) return null;
  return new WebVoiceSession(Ctor, hooks, pauseMs, { continuous: preferContinuous() });
}

/**
 * The Web Speech path (Chrome, Edge, Safari). Listens until `pauseMs()` of
 * silence after the last new words (or NO_SPEECH_MS if nothing is said), then
 * stops the recognizer and sends the whole transcript. If the recognizer ends
 * before that (its own end-of-speech, a `no-speech` error after speech, a
 * network blip), it is started again and the text carries over.
 */
export class WebVoiceSession implements VoiceSession {
  private readonly rec: SpeechRecognitionLike;
  /** The session (across recognizer restarts) is live. */
  private active = false;
  /** The platform recognizer is running (between start() and onend). */
  private running = false;
  /** We decided to end (pause elapsed, stop(), or a fatal error). */
  private ending = false;
  /** Text from earlier recognizer runs in this session. */
  private committed = "";
  private runFinal = "";
  private runInterim = "";
  private lastWords = "";
  private heard = false;
  private quietRestarts = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    Ctor: SpeechRecognitionCtor,
    private readonly hooks: VoiceHooks,
    private readonly pauseMs: () => number,
    opts: { continuous?: boolean } = {},
  ) {
    const rec = new Ctor();
    rec.lang = typeof navigator !== "undefined" ? navigator.language || "en-US" : "en-US";
    rec.continuous = opts.continuous ?? true;
    rec.interimResults = true;
    rec.onresult = (ev): void => this.onResult(ev);
    rec.onerror = (ev): void => this.onError(ev.error ?? "voice error");
    rec.onend = (): void => this.onEnd();
    this.rec = rec;
  }

  get listening(): boolean {
    return this.active;
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.ending = false;
    this.committed = "";
    this.runFinal = "";
    this.runInterim = "";
    this.lastWords = "";
    this.heard = false;
    this.quietRestarts = 0;
    if (!this.startRecognizer()) {
      // start() throws if called while already starting — ignore.
      this.active = false;
      return;
    }
    this.arm();
  }

  stop(): void {
    if (!this.active) return;
    this.end();
  }

  private text(): string {
    return joinText(this.committed, this.runFinal + this.runInterim);
  }

  private startRecognizer(): boolean {
    try {
      this.rec.start();
      this.running = true;
      return true;
    } catch {
      return false;
    }
  }

  private onResult(ev: SpeechRecognitionEventLike): void {
    if (!this.active) return;
    // Rebuild this run's text from the whole list (not just from resultIndex):
    // robust to a recognizer revising earlier results.
    let fin = "";
    let interim = "";
    for (let i = 0; i < ev.results.length; i++) {
      const res = ev.results[i]!;
      const alt = res[0];
      if (!alt) continue;
      if (res.isFinal) fin += alt.transcript;
      else interim += alt.transcript;
    }
    this.runFinal = fin;
    this.runInterim = interim;
    const text = this.text();
    const words = wordsOf(text);
    if (!words || words === this.lastWords) return;
    this.lastWords = words;
    this.heard = true;
    this.quietRestarts = 0;
    this.hooks.onPartial?.(text);
    if (!this.ending) this.arm(); // new words: the pause starts again
  }

  private onError(code: string): void {
    if (!this.active) return;
    // Silence after speech is ours to judge: the recognizer ends, we restart
    // it (onEnd) and the pause timer decides when the utterance is over.
    if (code === "no-speech" && this.heard) return;
    if (this.ending && code === "aborted") return;
    this.ending = true;
    this.clearTimer();
    this.hooks.onError?.(code);
    // onend follows and finishes (onFinal with whatever was heard, then onEnd).
    this.timer = setTimeout(() => this.finish(), STOP_GRACE_MS);
  }

  private onEnd(): void {
    this.running = false;
    this.committed = joinText(this.committed, this.runFinal + this.runInterim);
    this.runFinal = "";
    this.runInterim = "";
    if (!this.active) return;
    if (this.ending) {
      this.finish();
      return;
    }
    // Ended before the pause elapsed: listen on.
    if (this.quietRestarts >= MAX_QUIET_RESTARTS || !this.startRecognizer()) {
      this.finish();
      return;
    }
    this.quietRestarts++;
  }

  /** (Re)start the silence countdown. */
  private arm(): void {
    this.clearTimer();
    const pause = Math.max(0, this.pauseMs());
    this.timer = setTimeout(
      () => {
        this.timer = null;
        if (this.active && !this.ending) this.end();
      },
      this.heard ? pause : Math.max(NO_SPEECH_MS, pause),
    );
  }

  /** End the utterance: stop the recognizer and finish on its onend. */
  private end(): void {
    if (this.ending && this.running) return;
    this.ending = true;
    this.clearTimer();
    if (!this.running) {
      this.finish();
      return;
    }
    try {
      this.rec.stop();
    } catch {
      this.finish();
      return;
    }
    // A recognizer that never fires onend must not hold the session open.
    this.timer = setTimeout(() => this.finish(), STOP_GRACE_MS);
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private finish(): void {
    if (!this.active) return;
    this.active = false;
    this.clearTimer();
    if (this.running) {
      // Only on the grace path: the recognizer never ended — cut it off.
      this.running = false;
      try {
        this.rec.abort();
      } catch {
        // ignore
      }
    }
    this.hooks.onFinal(this.text());
    this.hooks.onEnd?.();
  }
}

/** A subscription handle (Capacitor's PluginListenerHandle) — typed structurally
 * so this module needs no value import from the plugin. */
interface Sub {
  remove(): Promise<void>;
}

/** The first-party native speech plugin (web/native-plugins/speech-bridge) — an
 * SFSpeechRecognizer wrapper registered under "SpeechBridge". Only the surface we
 * call is typed here; addListener resolves Capacitor's PluginListenerHandle. */
export interface SpeechBridgePlugin {
  requestPermissions(): Promise<{ speechRecognition: string }>;
  start(opts: { language?: string; partialResults?: boolean }): Promise<{ matches?: string[] } | void>;
  stop(): Promise<void>;
  addListener(event: "partialResults", cb: (data: { matches: string[] }) => void): Promise<Sub>;
  addListener(event: "listeningState", cb: (data: { status: "started" | "stopped" }) => void): Promise<Sub>;
}

// Bind the plugin through @capacitor/core's registerPlugin. voice.ts is reached
// ONLY via the lazy Acid Mode chunk, so this static import keeps @capacitor/core
// in that chunk — never the browser PWA main bundle. (A *dynamic* import here
// deadlocks: a nested lazy-chunk fetch under capacitor://localhost never resolves,
// verified on-device — the mic hung at "getting bridge".) registerPlugin returns
// a synchronous proxy, cached here.
let srPlugin: SpeechBridgePlugin | null = null;
function speechBridge(): SpeechBridgePlugin {
  if (!srPlugin) srPlugin = registerPlugin<SpeechBridgePlugin>("SpeechBridge");
  return srPlugin;
}

/**
 * iOS native voice session (docs/design/ios-support.md §4.4). WKWebView's Web
 * Speech API aborts with no transcript, so on iOS we drive the native
 * SFSpeechRecognizer through the @splanc/speech-bridge plugin, adapted to the
 * SAME VoiceSession seam the web path uses — so acidMode.ts is unchanged.
 * End-of-speech is the configured pause after the last new words (armSilence),
 * the same rule as the web path. SFSpeechRecognizer can end a task on its own
 * (a final result, its no-speech error, the one-minute cap); before the pause
 * has elapsed the task is restarted and its transcript carried over.
 */
export class NativeVoiceSession implements VoiceSession {
  private active = false;
  /** We asked the engine to stop: its "stopped" finishes the session. */
  private stopping = false;
  private subs: Sub[] = [];
  /** Transcript of earlier native tasks in this session. */
  private committed = "";
  /** The current native task's best transcript. */
  private lastPartial = "";
  private lastWords = "";
  private heardSpeech = false;
  private quietRestarts = 0;
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly hooks: VoiceHooks,
    private readonly bridge: () => SpeechBridgePlugin = speechBridge,
    private readonly pauseMs: () => number = getVoicePauseMs,
  ) {}

  get listening(): boolean {
    return this.active;
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.stopping = false;
    this.committed = "";
    this.lastPartial = "";
    this.lastWords = "";
    this.heardSpeech = false;
    this.quietRestarts = 0;
    void this.run();
  }

  private text(): string {
    return joinText(this.committed, this.lastPartial);
  }

  // (Re)arm on start and on every change in the words; stop when it lapses —
  // the configured pause after the last word, or NO_SPEECH_MS if nothing was said.
  private armSilence(): void {
    if (this.silenceTimer !== null) clearTimeout(this.silenceTimer);
    const pause = Math.max(0, this.pauseMs());
    this.silenceTimer = setTimeout(
      () => {
        this.silenceTimer = null;
        this.stop(); // → native stop → "stopped" → finish() → onFinal(transcript)
      },
      this.heardSpeech ? pause : Math.max(NO_SPEECH_MS, pause),
    );
  }

  private language(): string {
    return typeof navigator !== "undefined" ? navigator.language || "en-US" : "en-US";
  }

  private async run(): Promise<void> {
    try {
      const bridge = this.bridge();
      const perm = await bridge.requestPermissions();
      if (perm.speechRecognition !== "granted") {
        this.fail("not-allowed");
        return;
      }
      // Interim transcripts stream as the user speaks (each is the current
      // task's whole transcript); re-arm the end-of-speech timer on new words.
      this.subs.push(
        await bridge.addListener("partialResults", (data) => {
          if (!this.active) return;
          const t = data.matches?.[0] ?? "";
          if (!t) return;
          this.lastPartial = t;
          const text = this.text();
          const words = wordsOf(text);
          if (!words || words === this.lastWords) return;
          this.lastWords = words;
          this.heardSpeech = true;
          this.quietRestarts = 0;
          this.hooks.onPartial?.(text);
          if (!this.stopping) this.armSilence();
        }),
      );
      // "stopped" comes for the silence auto-stop, the user tapping stop, and
      // for a task SFSpeechRecognizer ended itself (final result or error).
      this.subs.push(
        await bridge.addListener("listeningState", (data) => {
          if (data.status === "stopped") this.onStopped();
        }),
      );
      // With partialResults, start() resolves as soon as the engine is RUNNING
      // (not at end), so we must NOT finalize on its resolution — the session
      // stays live until "stopped". (Its value is undefined; don't read it.)
      await bridge.start({ language: this.language(), partialResults: true });
      if (this.active && !this.stopping) this.armSilence(); // start the no-speech countdown
    } catch (e) {
      this.fail(e instanceof Error ? e.message : String(e));
    }
  }

  private onStopped(): void {
    if (!this.active) return;
    if (this.stopping) {
      this.finish(this.text());
      return;
    }
    // The native task ended before the pause elapsed: keep its words and listen on.
    this.committed = this.text();
    this.lastPartial = "";
    if (this.quietRestarts >= MAX_QUIET_RESTARTS) {
      this.finish(this.committed);
      return;
    }
    this.quietRestarts++;
    this.bridge()
      .start({ language: this.language(), partialResults: true })
      .catch(() => this.finish(this.committed));
  }

  stop(): void {
    if (!this.active) return;
    this.stopping = true;
    if (this.silenceTimer !== null) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
    // Ending the engine drives "stopped" → finish().
    void this.bridge()
      .stop()
      .catch(() => undefined);
  }

  private cleanup(): void {
    if (this.silenceTimer !== null) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
    const subs = this.subs;
    this.subs = [];
    for (const s of subs) void s.remove();
    // Always stop the native engine when the JS session ends (finish OR fail) —
    // otherwise a JS-side error leaves SFSpeechRecognizer running and the next
    // start() rejects with "Ongoing speech recognition". stop() is idempotent.
    void this.bridge()
      .stop()
      .catch(() => undefined);
  }

  private finish(text: string): void {
    if (!this.active) return;
    this.active = false;
    this.cleanup();
    this.hooks.onFinal(text.trim());
    this.hooks.onEnd?.();
  }

  private fail(err: string): void {
    if (!this.active) return;
    this.active = false;
    this.cleanup();
    // onError (acidMode resets the button + shows the message); no utterance, so
    // no onFinal.
    this.hooks.onError?.(err);
    this.hooks.onEnd?.();
  }
}
