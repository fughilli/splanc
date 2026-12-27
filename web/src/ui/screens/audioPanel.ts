/**
 * The board telemetry screen's microphone panel (get_audio, docs/design/audio.md): a VU
 * meter (level bar with a peak-hold marker, clip flag) and a scrolling spectrogram of the
 * 8 AGC'd bands with the onset strength under it, both on canvases drawn at the displayed
 * size x devicePixelRatio, plus the raw numbers. The logic is in audioTelemetryModel.ts.
 */

import { Card } from "../kit";
import type { AudioStateMessage } from "../../net/proto";
import {
  AUDIO_BANDS,
  AudioHistory,
  PeakHold,
  audioStatusLabel,
  bandLabel,
  beatFlash,
  beatLabel,
  fmtDbfs,
  heat,
  hopCpuPct,
  type AudioFrame,
} from "./audioTelemetryModel";

/** Spectrogram width: 4 s of 10 ms hops. */
const HISTORY = 400;

/** Size the backing store to the displayed size x DPR; returns the CSS-pixel size. */
function fit(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; W: number; H: number } | null {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return null;
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const W = canvas.clientWidth || canvas.width;
  const H = canvas.clientHeight || canvas.height;
  const bw = Math.max(1, Math.round(W * dpr));
  const bh = Math.max(1, Math.round(H * dpr));
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  return { ctx, W, H };
}

function drawVu(canvas: HTMLCanvasElement, level: number, hold: number, clipped: boolean): void {
  const c = fit(canvas);
  if (!c) return;
  const { ctx, W, H } = c;
  ctx.fillStyle = "rgba(154,154,162,0.15)";
  ctx.fillRect(0, 0, W, H);
  const grad = ctx.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0, "#37c871");
  grad.addColorStop(0.75, "#e3b341");
  grad.addColorStop(1, "#f2555a");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W * Math.min(1, Math.max(0, level)), H);
  const x = Math.round(W * Math.min(1, Math.max(0, hold)));
  ctx.fillStyle = "#e8e8ea";
  ctx.fillRect(Math.max(0, x - 2), 0, 2, H);
  if (clipped) {
    ctx.fillStyle = "#f2555a";
    ctx.font = "bold 11px system-ui, sans-serif";
    ctx.fillText("CLIP", W - 34, H / 2 + 4);
  }
}

function drawSpectrogram(canvas: HTMLCanvasElement, frames: readonly AudioFrame[]): void {
  const c = fit(canvas);
  if (!c) return;
  const { ctx, W, H } = c;
  ctx.fillStyle = "rgb(8,8,16)";
  ctx.fillRect(0, 0, W, H);
  const onsetH = Math.round(H * 0.18);
  const rowH = (H - onsetH - 2) / AUDIO_BANDS;
  const colW = W / HISTORY;
  const x0 = W - frames.length * colW; // newest at the right edge
  frames.forEach((f, i) => {
    const x = x0 + i * colW;
    for (let b = 0; b < AUDIO_BANDS; b++) {
      const [r, g, bl] = heat(f.bands[b] ?? 0);
      ctx.fillStyle = `rgb(${r},${g},${bl})`;
      // Band 0 (lowest) at the bottom.
      ctx.fillRect(x, (AUDIO_BANDS - 1 - b) * rowH, colW + 0.5, rowH + 0.5);
    }
    ctx.fillStyle = "#5b7cfa";
    const h = f.onset * onsetH;
    ctx.fillRect(x, H - h, colW + 0.5, h);
  });
}

export interface AudioPanel {
  el: HTMLElement;
  /** A get_audio reply. */
  show: (s: AudioStateMessage, nowMs: number) => void;
  /** No mic / no arm: a note instead. */
  unavailable: (text: string) => void;
  /** The `since_seq` for the next poll. */
  since: () => number;
}

export function AudioPanel(): AudioPanel {
  const head = document.createElement("div");
  head.className = "tm-h";
  head.textContent = "Microphone";
  const status = document.createElement("div");
  status.className = "tm-note";
  status.textContent = "Reading the microphone…";
  const vu = document.createElement("canvas");
  vu.className = "tm-vu";
  vu.width = 640;
  vu.height = 18;
  const spec = document.createElement("canvas");
  spec.className = "tm-spec";
  spec.width = 640;
  spec.height = 160;
  const axis = document.createElement("div");
  axis.className = "tm-plot-head";
  const nums = document.createElement("div");
  nums.className = "tm-note";
  // The beat: a dot that flashes on each beat (phase extrapolated between polls) + the line.
  const beatRow = document.createElement("div");
  beatRow.className = "tm-note";
  beatRow.style.display = "flex";
  beatRow.style.alignItems = "center";
  beatRow.style.gap = "8px";
  const dot = document.createElement("span");
  dot.style.cssText = "width:12px;height:12px;border-radius:50%;background:var(--ok);opacity:0.15;flex:none";
  const beatText = document.createElement("span");
  beatRow.append(dot, beatText);
  const body = document.createElement("div");
  body.append(vu, spec, axis, beatRow, nums);
  body.hidden = true;
  const el = Card(head, status, body);

  const history = new AudioHistory(HISTORY);
  // The last beat reading and when it came, to animate the dot between polls.
  let beat = { bpm: 0, phase: 0, at: 0 };
  let raf = 0;
  const animate = (): void => {
    raf = 0;
    if (beat.bpm <= 0 || !el.isConnected) {
      dot.style.opacity = "0.15";
      return;
    }
    const phase = beat.phase + ((performance.now() - beat.at) / 60_000) * beat.bpm;
    dot.style.opacity = String(0.15 + 0.85 * beatFlash(phase));
    raf = requestAnimationFrame(animate);
  };
  const hold = new PeakHold();
  let clipUntil = 0;

  return {
    el,
    since: () => history.since,
    unavailable: (text) => {
      status.textContent = text;
      body.hidden = true;
    },
    show: (s, nowMs) => {
      status.textContent = audioStatusLabel(s);
      if (!s.supported) {
        body.hidden = true;
        return;
      }
      body.hidden = false;
      const fresh = history.ingest(s);
      const peak = fresh.reduce((m, f) => Math.max(m, f.peak), s.peak);
      if (fresh.some((f) => f.clipped)) clipUntil = nowMs + 1500;
      drawVu(vu, s.level, hold.update(peak, nowMs), nowMs < clipUntil);
      drawSpectrogram(spec, history.frames);
      const edges = s.bandEdgesHz;
      axis.textContent = edges.length === AUDIO_BANDS + 1 ? `bottom ${bandLabel(edges, 0)} · top ${bandLabel(edges, AUDIO_BANDS - 1)} · 4 s · blue: onset` : "";
      const b = beatLabel(s);
      beatText.textContent = b.text;
      beatText.className = b.cls;
      beat = { bpm: s.beatBpm ?? 0, phase: s.beatPhase ?? 0, at: performance.now() };
      if (!raf) raf = requestAnimationFrame(animate);
      const cpu = hopCpuPct(s.hopCycles, s.hopUs);
      nums.textContent = [
        `level ${fmtDbfs(s.levelDbfs)} (floor ${fmtDbfs(s.floorDbfs)}, ceiling ${fmtDbfs(s.ceilingDbfs)})`,
        `peak ${fmtDbfs(s.peakDbfs)}`,
        `flux ${s.flux.toFixed(2)} dB · low ${s.lowFlux.toFixed(2)} dB`,
        s.hopCycles > 0 ? `${s.hopCycles} cycles/hop (${cpu.toFixed(1)} % CPU)` : "",
        `${s.clipped} clipped · ${s.overflows} overflows · ${s.droppedHops} dropped · ${history.missed} missed by the app`,
      ]
        .filter((x) => x)
        .join(" · ");
    },
  };
}
