/**
 * The microphone panel of the board telemetry screen (boardTelemetry.ts): the DOM-free
 * parts — decoding get_audio's packed frames, the frame history behind the scrolling
 * spectrogram (resumed by sequence number across polls), the VU meter's peak hold, the
 * spectrogram's colour map and the labels. Kept apart so node tests reach them.
 */

import { b64ToBytes, type AudioStateMessage } from "../../net/proto";

export const AUDIO_BANDS = 8;

/** One 10 ms hop as get_audio packs it (each value 0..1). */
export interface AudioFrame {
  seq: number;
  level: number;
  peak: number;
  bands: number[];
  onset: number;
  clipped: boolean;
}

/** Unpack `frames` (base64; frameBytes each, oldest first). Frame i is
 * seq − count + 1 + i. Frames shorter than the 12-byte layout are skipped. */
export function decodeAudioFrames(s: Pick<AudioStateMessage, "frames" | "frameCount" | "frameBytes" | "seq">): AudioFrame[] {
  const fb = s.frameBytes || 12;
  if (!s.frames || s.frameCount <= 0 || fb < 12) return [];
  const bytes = b64ToBytes(s.frames);
  const n = Math.min(s.frameCount, Math.floor(bytes.length / fb));
  const out: AudioFrame[] = [];
  for (let i = 0; i < n; i++) {
    const o = i * fb;
    const q = (k: number) => bytes[o + k]! / 255;
    const bands: number[] = [];
    for (let b = 0; b < AUDIO_BANDS; b++) bands.push(q(2 + b));
    out.push({
      seq: (s.seq - n + 1 + i) >>> 0,
      level: q(0),
      peak: q(1),
      bands,
      onset: q(10),
      clipped: (bytes[o + 11]! & 1) !== 0,
    });
  }
  return out;
}

/** The last `capacity` frames, fed poll by poll. `since` is what to ask for next. */
export class AudioHistory {
  readonly frames: AudioFrame[] = [];
  /** The newest seq held (0: none). */
  since = 0;
  /** Frames the device produced that never arrived (polls too far apart). */
  missed = 0;

  constructor(readonly capacity: number) {}

  /** Take a reply; returns the frames that were new. A seq that went backwards (the
   * board restarted) starts over. */
  ingest(s: AudioStateMessage): AudioFrame[] {
    if (this.since !== 0 && s.seq < this.since) this.clear();
    let fresh = decodeAudioFrames(s).filter((f) => this.since === 0 || f.seq > this.since);
    if (this.since !== 0 && fresh.length > 0) this.missed += Math.max(0, fresh[0]!.seq - this.since - 1);
    if (fresh.length > this.capacity) fresh = fresh.slice(fresh.length - this.capacity);
    this.frames.push(...fresh);
    if (this.frames.length > this.capacity) this.frames.splice(0, this.frames.length - this.capacity);
    if (s.seq > 0) this.since = s.seq;
    return fresh;
  }

  clear(): void {
    this.frames.length = 0;
    this.since = 0;
  }
}

/** A VU meter's peak marker: jumps up, holds `holdMs`, then falls `fallPerS` (0..1 units). */
export class PeakHold {
  value = 0;
  private heldAt = -Infinity;
  private lastT: number | null = null;

  constructor(
    readonly holdMs = 1000,
    readonly fallPerS = 0.8,
  ) {}

  update(peak: number, tMs: number): number {
    const last = this.lastT ?? tMs;
    this.lastT = tMs;
    if (peak >= this.value) {
      this.value = peak;
      this.heldAt = tMs;
    } else {
      // Fall only for the time past the hold.
      const from = Math.max(last, this.heldAt + this.holdMs);
      if (tMs > from) this.value = Math.max(peak, this.value - (this.fallPerS * (tMs - from)) / 1000);
    }
    return this.value;
  }
}

/** Spectrogram colour for 0..1: black → violet → orange → pale yellow. */
export function heat(v: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
  const stops: [number, number, number, number][] = [
    [0, 8, 8, 16],
    [0.35, 92, 30, 140],
    [0.7, 240, 120, 40],
    [1, 255, 240, 170],
  ];
  for (let i = 1; i < stops.length; i++) {
    const [x1, r1, g1, b1] = stops[i]!;
    const [x0, r0, g0, b0] = stops[i - 1]!;
    if (x <= x1) {
      const t = (x - x0) / (x1 - x0);
      return [Math.round(r0 + (r1 - r0) * t), Math.round(g0 + (g1 - g0) * t), Math.round(b0 + (b1 - b0) * t)];
    }
  }
  return [255, 240, 170];
}

export function fmtDbfs(db: number): string {
  return Number.isFinite(db) && db > -119 ? `${db.toFixed(1)} dBFS` : "silent";
}

/** "50–94 Hz" / "0.63–1.2 kHz" for band i of the 9 edges. */
export function bandLabel(edges: readonly number[], i: number): string {
  const lo = edges[i];
  const hi = edges[i + 1];
  if (lo === undefined || hi === undefined) return `band ${i}`;
  if (hi < 1000) return `${Math.round(lo)}–${Math.round(hi)} Hz`;
  const k = (hz: number) => (hz < 1000 ? (hz / 1000).toFixed(2) : (hz / 1000).toFixed(1));
  return `${k(lo)}–${k(hi)} kHz`;
}

/** The feature extraction's share of the CPU: cycles per hop over the cycles in a hop. */
export function hopCpuPct(hopCycles: number, hopUs: number, cpuHz = 160e6): number {
  if (!(hopUs > 0) || !(hopCycles > 0)) return 0;
  return (hopCycles / ((cpuHz * hopUs) / 1e6)) * 100;
}

/** The panel's status line. */
/** The beat line (get_audio's beat fields): what the audio_bpm / audio_beat* uniforms hold
 * now. `cls` marks a confident beat. Firmware without the fields reads as "not reported". */
export function beatLabel(s: AudioStateMessage): { text: string; cls: string } {
  if (s.beatActive === undefined && s.beatBpm === undefined) return { text: "Beat: not reported by this firmware", cls: "" };
  if (!s.beatActive) return { text: "Beat: no beat tracker yet (no sound or neighbour heard)", cls: "" };
  const bpm = s.beatBpm ?? 0;
  if (bpm <= 0) return { text: "Beat: listening, none found yet", cls: "" };
  const conf = s.beatConf ?? 0;
  const parts = [`Beat: ${bpm.toFixed(1)} BPM`, `confidence ${Math.round(conf * 100)} %`, `beat ${s.beatCount ?? 0}`];
  if (s.beatDropped) parts.push(`${s.beatDropped} dropped`);
  return { text: parts.join(" · "), cls: conf >= 0.5 ? "tm-ok" : "tm-warn" };
}

/** The beat dot's brightness at `phase` (0 = on the beat): a flash that decays over the
 * first quarter of the beat. */
export function beatFlash(phase: number): number {
  const p = phase - Math.floor(phase);
  return p < 0.25 ? 1 - p / 0.25 : 0;
}

export function audioStatusLabel(s: AudioStateMessage): string {
  if (!s.supported) return "This board has no microphone.";
  const head = `${s.mic || "Microphone"} · ${s.captureRateHz / 1000} kHz capture → ${s.sampleRateHz / 1000} kHz`;
  if (!s.running) return `${head} · not running (no samples)`;
  return `${head} · ${s.meshTime ? "mesh time" : "local time"}`;
}
