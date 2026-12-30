/**
 * The voice agent's configurable pause (owner request 2026-12-24): the
 * silence that ends an utterance (src/ui/acid/voicePause.ts), how both voice
 * paths honour it (src/ui/acid/voice.ts: the Web Speech session and the iOS
 * native session), and its control in Settings ▸ AI ▸ Voice.
 *
 * Deterministic: node:test's mock timers drive logical time (no real sleeps);
 * the recognizer and the native plugin are fakes the test steps by hand.
 */

import "./moduleStubs";

import assert from "node:assert/strict";
import { after, beforeEach, mock, test } from "node:test";

import { asFake, installFakeDom, textOf, typeInto, type FakeElement } from "./fakeDom";

installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
after(() => mock.timers.reset());

import {
  VOICE_PAUSE_DEFAULT_MS,
  VOICE_PAUSE_MAX_MS,
  VOICE_PAUSE_MIN_MS,
  formatVoicePause,
  getVoicePauseMs,
  normalizeVoicePauseMs,
  resetVoicePauseCache,
  setVoicePauseMs,
} from "../src/ui/acid/voicePause";
import {
  MAX_QUIET_RESTARTS,
  NO_SPEECH_MS,
  NativeVoiceSession,
  STOP_GRACE_MS,
  WebVoiceSession,
  createVoice,
  type SpeechBridgePlugin,
  type SpeechRecognitionEventLike,
  type VoiceHooks,
} from "../src/ui/acid/voice";
import { voiceSettingsCard } from "../src/ui/screens/voiceSettings";
import { Speaker } from "../src/effects/ai/tts";

const tick = (ms: number): void => mock.timers.tick(ms);
/** Let promise chains run (microtasks only — no timers involved). */
async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

beforeEach(() => {
  localStorage.clear();
  resetVoicePauseCache();
});

// -- fakes ------------------------------------------------------------------------

/** A SpeechRecognition the test drives: say(), finalise(), end(), error(). */
class FakeRecognition {
  static last: FakeRecognition | null = null;
  lang = "";
  continuous = false;
  interimResults = false;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null = null;
  onerror: ((ev: { error?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  starts = 0;
  stops = 0;
  aborts = 0;
  /** This run's results: [transcript, isFinal]. */
  results: [string, boolean][] = [];
  constructor() {
    FakeRecognition.last = this;
  }
  start(): void {
    this.starts++;
    this.results = [];
  }
  stop(): void {
    this.stops++;
  }
  abort(): void {
    this.aborts++;
  }
  private emit(): void {
    const list = this.results.map(([t, f]) => Object.assign([{ transcript: t }], { isFinal: f }));
    this.onresult?.({ resultIndex: 0, results: list as unknown as SpeechRecognitionEventLike["results"] });
  }
  /** The current (last) result is interim with this text. */
  say(text: string): void {
    const lastRes = this.results[this.results.length - 1];
    if (lastRes && !lastRes[1]) lastRes[0] = text;
    else this.results.push([text, false]);
    this.emit();
  }
  /** The current interim result becomes final (optionally re-cased/punctuated). */
  finalise(text?: string): void {
    const lastRes = this.results[this.results.length - 1];
    if (!lastRes) return;
    lastRes[1] = true;
    if (text !== undefined) lastRes[0] = text;
    this.emit();
  }
  end(): void {
    this.onend?.();
  }
  error(code: string): void {
    this.onerror?.({ error: code });
  }
}

interface Log {
  partials: string[];
  finals: string[];
  errors: string[];
  ends: number;
}
function hooks(): VoiceHooks & { log: Log } {
  const log: Log = { partials: [], finals: [], errors: [], ends: 0 };
  return {
    log,
    onPartial: (t) => log.partials.push(t),
    onFinal: (t) => log.finals.push(t),
    onError: (e) => log.errors.push(e),
    onEnd: () => log.ends++,
  };
}

function webSession(pause: number | (() => number), opts: { continuous?: boolean } = {}) {
  const h = hooks();
  const s = new WebVoiceSession(FakeRecognition, h, typeof pause === "number" ? () => pause : pause, opts);
  const rec = FakeRecognition.last!;
  return { s, rec, log: h.log };
}

// -- the setting ------------------------------------------------------------------

test("voice pause: defaults to 2 s, clamps to 0.5-5 s on a 0.25 s grid, persists per device", () => {
  assert.equal(VOICE_PAUSE_DEFAULT_MS, 2000);
  assert.equal(getVoicePauseMs(), 2000);
  assert.equal(normalizeVoicePauseMs(100), VOICE_PAUSE_MIN_MS);
  assert.equal(normalizeVoicePauseMs(99999), VOICE_PAUSE_MAX_MS);
  assert.equal(normalizeVoicePauseMs(1620), 1500, "snaps to the nearest 0.25 s");
  assert.equal(normalizeVoicePauseMs(1630), 1750);
  assert.equal(normalizeVoicePauseMs("3000"), 3000);
  assert.equal(normalizeVoicePauseMs("junk"), VOICE_PAUSE_DEFAULT_MS);
  assert.equal(normalizeVoicePauseMs(null), VOICE_PAUSE_DEFAULT_MS);
  setVoicePauseMs(3500);
  assert.equal(localStorage.getItem("splanc.voicePause"), "3500");
  resetVoicePauseCache();
  assert.equal(getVoicePauseMs(), 3500, "survives a reload");
  localStorage.setItem("splanc.voicePause", "{bad");
  resetVoicePauseCache();
  assert.equal(getVoicePauseMs(), VOICE_PAUSE_DEFAULT_MS);
  assert.equal(formatVoicePause(2000), "2 s");
  assert.equal(formatVoicePause(1500), "1.5 s");
  assert.equal(formatVoicePause(750), "0.75 s");
});

// -- Web Speech -------------------------------------------------------------------

test("web: the recognizer runs continuously; interim results keep extending the wait", () => {
  const { s, rec, log } = webSession(2000);
  assert.equal(rec.continuous, true);
  assert.equal(rec.interimResults, true);
  s.start();
  assert.equal(rec.starts, 1);
  rec.say("turn the");
  tick(1900);
  rec.say("turn the lights");
  tick(1900); // 3.8 s since start, but only 1.9 s since the last new words
  assert.equal(rec.stops, 0);
  assert.equal(log.finals.length, 0);
  rec.say("turn the lights blue");
  tick(1999);
  assert.equal(rec.stops, 0, "not before the full pause");
  tick(1);
  assert.equal(rec.stops, 1, "the pause elapsed: stop the recognizer");
  assert.equal(s.listening, true, "finishes on the recognizer's onend");
  rec.finalise("Turn the lights blue.");
  rec.end();
  assert.deepEqual(log.finals, ["Turn the lights blue."]);
  assert.equal(log.ends, 1);
  assert.equal(s.listening, false);
  assert.deepEqual(log.partials, ["turn the", "turn the lights", "turn the lights blue"]);
});

test("web: a recognizer finalising what it already showed does not restart the pause", () => {
  const { s, rec, log } = webSession(2000);
  s.start();
  rec.say("make it red");
  tick(800);
  rec.finalise("Make it red."); // same words, new punctuation: not speech
  tick(1200);
  assert.equal(rec.stops, 1, "2 s after the last WORDS, not after the finalisation");
  rec.end();
  assert.deepEqual(log.finals, ["Make it red."]);
});

test("web: a recognizer that ends early (Chrome's endpointer, Android) is restarted; text carries over", () => {
  const { s, rec, log } = webSession(2000, { continuous: false });
  assert.equal(rec.continuous, false);
  s.start();
  rec.say("make the kitchen");
  tick(600);
  rec.finalise();
  rec.end(); // the platform decided the utterance was over after a breath
  assert.equal(rec.starts, 2, "listening again");
  assert.equal(log.finals.length, 0, "nothing sent mid-thought");
  assert.equal(s.listening, true);
  tick(900); // 1.5 s since the last words: still inside the pause
  rec.say("slowly pulse purple");
  assert.equal(log.partials.at(-1), "make the kitchen slowly pulse purple");
  tick(1500);
  rec.finalise();
  rec.end(); // ends again before the pause: restarted again
  assert.equal(rec.starts, 3);
  tick(499);
  assert.equal(log.finals.length, 0);
  tick(1); // 2 s after "purple"
  assert.equal(log.finals.length, 0);
  assert.equal(rec.stops, 1);
  rec.end();
  assert.deepEqual(log.finals, ["make the kitchen slowly pulse purple"]);
  assert.equal(log.ends, 1);
});

test("web: 'no-speech' after the user has spoken is just silence (restart), not an error", () => {
  const { s, rec, log } = webSession(3000);
  s.start();
  rec.say("hello");
  rec.finalise();
  tick(1000);
  rec.error("no-speech");
  rec.end();
  assert.deepEqual(log.errors, []);
  assert.equal(rec.starts, 2);
  rec.say("there");
  tick(3000);
  rec.end();
  assert.deepEqual(log.finals, ["hello there"]);
});

test("web: nothing said ends after the no-speech wait with an empty utterance", () => {
  const { s, rec, log } = webSession(2000);
  s.start();
  tick(NO_SPEECH_MS - 1);
  assert.equal(rec.stops, 0);
  tick(1);
  assert.equal(rec.stops, 1);
  rec.end();
  assert.deepEqual(log.finals, [""]);
});

test("web: a pause longer than the no-speech wait also stretches it", () => {
  const { s, rec } = webSession(VOICE_PAUSE_MAX_MS + 1000);
  s.start();
  tick(NO_SPEECH_MS);
  assert.equal(rec.stops, 0);
  tick(1000);
  assert.equal(rec.stops, 1);
});

test("web: stop() (a tap, a released hold) sends at once, without waiting for the pause", () => {
  const { s, rec, log } = webSession(5000);
  s.start();
  rec.say("blue");
  tick(100);
  s.stop();
  assert.equal(rec.stops, 1);
  rec.end();
  assert.deepEqual(log.finals, ["blue"]);
  // The old timer is gone: nothing fires later.
  tick(10000);
  assert.equal(rec.stops, 1);
  assert.equal(log.finals.length, 1);
});

test("web: a fatal error is reported once and not restarted", () => {
  const { s, rec, log } = webSession(2000);
  s.start();
  rec.error("not-allowed");
  rec.end();
  assert.deepEqual(log.errors, ["not-allowed"]);
  assert.equal(rec.starts, 1);
  assert.deepEqual(log.finals, [""]);
  assert.equal(log.ends, 1);
  assert.equal(s.listening, false);
});

test("web: a recognizer that keeps ending with no new words is given up on", () => {
  const { s, rec, log } = webSession(5000);
  s.start();
  rec.say("on");
  for (let i = 0; i < MAX_QUIET_RESTARTS; i++) rec.end();
  assert.equal(rec.starts, 1 + MAX_QUIET_RESTARTS);
  assert.equal(log.finals.length, 0);
  rec.end();
  assert.deepEqual(log.finals, ["on"]);
});

test("web: a recognizer that never reports its end can't hold the session open", () => {
  const { s, rec, log } = webSession(1000);
  s.start();
  rec.say("dim");
  tick(1000);
  assert.equal(rec.stops, 1);
  tick(STOP_GRACE_MS);
  assert.deepEqual(log.finals, ["dim"]);
  assert.equal(rec.aborts, 1);
  rec.end(); // a late onend changes nothing
  assert.equal(log.finals.length, 1);
});

test("web: the pause is read each time it re-arms (a settings change applies to the next pause)", () => {
  let pause = 500;
  const { s, rec } = webSession(() => pause);
  s.start();
  rec.say("one");
  pause = 4000;
  tick(500);
  assert.equal(rec.stops, 1, "armed with the old value");
  rec.end();
  s.start();
  rec.say("two");
  tick(3999);
  assert.equal(rec.stops, 1);
  tick(1);
  assert.equal(rec.stops, 2);
});

test("createVoice uses the saved pause on the web path", () => {
  const g = globalThis as unknown as Record<string, unknown>;
  (g["window"] as Record<string, unknown>)["webkitSpeechRecognition"] = FakeRecognition;
  setVoicePauseMs(3000);
  const h = hooks();
  const s = createVoice(h)!;
  assert.ok(s);
  const rec = FakeRecognition.last!;
  s.start();
  rec.say("warmer");
  tick(2999);
  assert.equal(rec.stops, 0);
  tick(1);
  assert.equal(rec.stops, 1);
  rec.end();
  assert.deepEqual(h.log.finals, ["warmer"]);
  delete (g["window"] as Record<string, unknown>)["webkitSpeechRecognition"];
});

// -- iOS native -------------------------------------------------------------------

/** The SpeechBridge plugin, driven by the test. */
function fakeBridge() {
  const partialCbs: ((d: { matches: string[] }) => void)[] = [];
  const stateCbs: ((d: { status: "started" | "stopped" }) => void)[] = [];
  const b = {
    starts: 0,
    stops: 0,
    partial(t: string): void {
      for (const cb of partialCbs) cb({ matches: t ? [t] : [] });
    },
    stopped(): void {
      for (const cb of stateCbs) cb({ status: "stopped" });
    },
    plugin: {
      requestPermissions: async () => ({ speechRecognition: "granted" }),
      start: async () => {
        b.starts++;
      },
      stop: async () => {
        b.stops++;
      },
      addListener: async (event: string, cb: (d: never) => void) => {
        if (event === "partialResults") partialCbs.push(cb as (d: { matches: string[] }) => void);
        else stateCbs.push(cb as (d: { status: "started" | "stopped" }) => void);
        return { remove: async () => undefined };
      },
    } as unknown as SpeechBridgePlugin,
  };
  return b;
}

test("iOS: partials extend the wait; it stops only after the configured pause", async () => {
  const b = fakeBridge();
  const h = hooks();
  const s = new NativeVoiceSession(h, () => b.plugin, () => 2000);
  s.start();
  await settle();
  assert.equal(b.starts, 1);
  b.partial("set the");
  tick(1500); // the old fixed 1.4 s would already have stopped here
  assert.equal(b.stops, 0);
  b.partial("set the mood");
  tick(1999);
  assert.equal(b.stops, 0);
  tick(1);
  await settle();
  assert.equal(b.stops, 1);
  b.stopped();
  await settle();
  assert.deepEqual(h.log.finals, ["set the mood"]);
  assert.equal(h.log.ends, 1);
});

test("iOS: a task SFSpeechRecognizer ends itself is restarted and its words kept", async () => {
  const b = fakeBridge();
  const h = hooks();
  const s = new NativeVoiceSession(h, () => b.plugin, () => 2000);
  s.start();
  await settle();
  b.partial("fade the porch");
  tick(700);
  b.stopped(); // a final result / its own end of speech, not ours
  b.partial(""); // the native error path sends an empty partial too
  await settle();
  assert.equal(b.starts, 2, "listening again");
  assert.equal(h.log.finals.length, 0);
  b.partial("to amber");
  assert.equal(h.log.partials.at(-1), "fade the porch to amber");
  tick(2000);
  await settle();
  assert.equal(b.stops, 1);
  b.stopped();
  await settle();
  assert.deepEqual(h.log.finals, ["fade the porch to amber"]);
  assert.equal(s.listening, false);
});

test("iOS: a tap while listening sends straight away", async () => {
  const b = fakeBridge();
  const h = hooks();
  const s = new NativeVoiceSession(h, () => b.plugin, () => 5000);
  s.start();
  await settle();
  b.partial("brighter");
  s.stop();
  await settle();
  assert.equal(b.stops, 1);
  b.stopped();
  await settle();
  assert.deepEqual(h.log.finals, ["brighter"]);
});

// -- the control ------------------------------------------------------------------

function group(legend: string): HTMLElement {
  const card = document.createElement("section");
  const h = document.createElement("h2");
  h.textContent = legend;
  card.appendChild(h);
  return card;
}

test("Settings ▸ AI ▸ Voice: 'Pause before I respond' slider, 0.5-5 s, saved as it moves", () => {
  const g = globalThis as unknown as Record<string, unknown>;
  g["webkitSpeechRecognition"] = FakeRecognition; // speech input available
  const speaker = new Speaker({ system: null, kokoro: null });
  const card = asFake(voiceSettingsCard(group, { speaker, kokoro: null }));
  assert.match(textOf(card), /Pause before I respond/);
  assert.match(textOf(card), /2 s/);
  const block = card.querySelector(".vset-pause")!;
  assert.ok(block, "its own block, not squeezed into a row");
  const input = block.querySelectorAll("input").find((i: FakeElement) => i.type === "range")!;
  assert.equal(input.min, "500");
  assert.equal(input.max, "5000");
  assert.equal(input.step, "250");
  assert.equal(input.value, "2000");
  typeInto(input, "3500", true);
  assert.equal(getVoicePauseMs(), 3500);
  assert.equal(localStorage.getItem("splanc.voicePause"), "3500");
  assert.match(textOf(block), /3\.5 s/);
  delete g["webkitSpeechRecognition"];
});

test("Settings ▸ AI ▸ Voice: no speech recognition, no pause control", () => {
  const speaker = new Speaker({ system: null, kokoro: null });
  const card = asFake(voiceSettingsCard(group, { speaker, kokoro: null }));
  assert.equal(card.querySelector(".vset-pause"), null);
});
