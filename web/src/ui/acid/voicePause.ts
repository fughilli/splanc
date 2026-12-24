/**
 * How long the voice agent waits after you stop talking before it acts: the
 * silence that ends an utterance (owner request, 2026-12-24 — a tester found
 * the agent started on the first phrase, mid-thought).
 *
 * Kept in its own small module (localStorage `splanc.voicePause`, per device)
 * so voice.ts, which the lazy Acid Mode chunk loads, can read it without
 * pulling in the speech-output stack (tts.ts / Kokoro). Edited in
 * Settings ▸ AI ▸ Voice.
 */

/** Shortest selectable pause. */
export const VOICE_PAUSE_MIN_MS = 500;
/** Longest selectable pause. */
export const VOICE_PAUSE_MAX_MS = 5000;
/** Slider grid. */
export const VOICE_PAUSE_STEP_MS = 250;
/** The default: room to breathe mid-sentence without a long wait at the end. */
export const VOICE_PAUSE_DEFAULT_MS = 2000;

const STORAGE = "splanc.voicePause";

/** Clamp to the range and snap to the slider grid; junk gives the default. */
export function normalizeVoicePauseMs(raw: unknown): number {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return VOICE_PAUSE_DEFAULT_MS;
  const clamped = Math.min(VOICE_PAUSE_MAX_MS, Math.max(VOICE_PAUSE_MIN_MS, n));
  return Math.round(clamped / VOICE_PAUSE_STEP_MS) * VOICE_PAUSE_STEP_MS;
}

let cached: number | null = null;

export function getVoicePauseMs(): number {
  if (cached !== null) return cached;
  let raw: unknown = null;
  try {
    raw = localStorage.getItem(STORAGE);
  } catch {
    raw = null;
  }
  cached = normalizeVoicePauseMs(raw);
  return cached;
}

export function setVoicePauseMs(ms: number): number {
  const v = normalizeVoicePauseMs(ms);
  cached = v;
  try {
    localStorage.setItem(STORAGE, String(v));
  } catch {
    // private mode / quota: still applies for this session
  }
  return v;
}

/** "2 s", "1.5 s", "0.75 s". */
export function formatVoicePause(ms: number): string {
  return `${Number((ms / 1000).toFixed(2))} s`;
}

/** Tests: forget the cached value. */
export function resetVoicePauseCache(): void {
  cached = null;
}
