/**
 * Board telemetry (route /device/telemetry): a read-only live view of the
 * connected board's electrical power and sensors, for bring-up and debugging.
 *
 * - Power (get_board_power, splanc.mini): the input's PD contract and the strip
 *   budget, the LED rail (setpoint vs driven, measured V/mA, state), each output
 *   port and the Qwiic port, and rolling 2-minute plots of rail V, rail / port
 *   current and power, with window min/avg/max and the budget as a dashed line.
 * - Sensors: the native motion sensor (get_sensors) and the loaded sensor
 *   driver's exports (get_driver_state), as numbers with sparklines.
 * - Pose: the fused orientation as a rendered board (world frame, north to the right
 *   once the compass is locked), roll / pitch / heading, the compass's calibration
 *   state, and the barometer's pressure and height (get_sensors).
 * - Microphone (get_audio, audioPanel.ts): a VU meter with peak hold and a scrolling
 *   spectrogram of the 8 bands, fed by the frames since the last poll.
 *
 * Updates: the device pushes the sensors (20 Hz), microphone (20 Hz) and power (5 Hz)
 * over the socket (subscribe_telemetry, renewed per connection); firmware without it is
 * polled instead, one self-paced loop per stream. Driver state is polled at 1 Hz. Stopped
 * (and the pushes ended) on unmount. Nothing here changes the board: rail and port
 * settings live in hardware setup and the agent.
 */

import { Card } from "../kit";
import { AudioPanel } from "./audioPanel";
import type { Router, Screen } from "../app/router";
import { appState } from "../app/state";
import type { BoardPowerStateMessage, DriverStateMessage, SensorStateMessage } from "../../net/proto";
import {
  POWER_SERIES,
  Series,
  compassLabel,
  headingDeg,
  poseSegments,
  sampleAt,
  accelSegments,
  worldAccel,
  G,
  LIN_MIN_MS2,
  tiltDeg,
  fmtA,
  fmtTemp,
  fmtV,
  fmtW,
  inputLabel,
  limiterPct,
  norm,
  powerSampleValues,
  railSetpointLabel,
  railStateLabel,
  windowStats,
  type PowerSeriesKey,
  type Sample,
} from "./boardTelemetryModel";

const WINDOW_MS = 120_000;
const SPARK_MS = 30_000;
/** Minimum gap between one stream's requests (each waits for its reply first). */
const SENSOR_GAP_MS = 50;
const AUDIO_GAP_MS = 100;
const POWER_GAP_MS = 250;
const DRIVER_GAP_MS = 1000;
/** Push rates asked of the device (subscribe_telemetry), and how often to check that
 * the current connection is subscribed. */
const PUSH_SENSOR_HZ = 20;
const PUSH_AUDIO_HZ = 20;
const PUSH_POWER_HZ = 5;
const SUBSCRIBE_CHECK_MS = 1000;

let stylesInstalled = false;
function installStyles(): void {
  if (stylesInstalled || typeof document === "undefined") return;
  stylesInstalled = true;
  const style = document.createElement("style");
  style.textContent = `
.screen--telemetry { display:flex; flex-direction:column; gap:var(--sp-3); }
.tm-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:var(--sp-3); }
.tm-h { font-weight:600; margin-bottom:var(--sp-1); }
.tm-row { display:flex; justify-content:space-between; gap:var(--sp-2); font-size:13px; padding:2px 0; }
.tm-row > span:first-child { color:var(--text-dim); }
.tm-row > span:last-child { font-variant-numeric:tabular-nums; text-align:right; }
.tm-big { font-size:1.4rem; font-weight:700; font-variant-numeric:tabular-nums; }
.tm-note { color:var(--text-dim); font-size:13px; }
.tm-warn { color:var(--warn); }
.tm-err { color:var(--err); }
.tm-ok { color:var(--ok); }
.tm-plot { width:100%; height:140px; display:block; border-radius:var(--sp-1); }
.tm-plot-head { display:flex; justify-content:space-between; font-size:12px; color:var(--text-dim); margin-top:var(--sp-2); }
.tm-spark { width:100%; height:28px; display:block; }
.tm-vu { width:100%; height:18px; display:block; border-radius:var(--sp-1); margin:var(--sp-2) 0; }
.tm-spec { width:100%; height:160px; display:block; border-radius:var(--sp-1); }
.tm-sensor { display:grid; grid-template-columns:7rem 1fr 7rem; gap:var(--sp-2); align-items:center; font-size:13px; }
.tm-sensor > span:last-child { font-variant-numeric:tabular-nums; text-align:right; }
.tm-pose { display:grid; grid-template-columns:minmax(160px,220px) 1fr; gap:var(--sp-3); align-items:start; }
.tm-pose canvas { width:100%; aspect-ratio:1; display:block; }
`;
  document.head.appendChild(style);
}

function row(label: string): { el: HTMLElement; set: (v: string, cls?: string) => void } {
  const el = document.createElement("div");
  el.className = "tm-row";
  const a = document.createElement("span");
  a.textContent = label;
  const b = document.createElement("span");
  b.textContent = "—";
  el.append(a, b);
  return {
    el,
    set: (v, cls) => {
      b.textContent = v;
      b.className = cls ?? "";
    },
  };
}

function heading(text: string): HTMLElement {
  const h = document.createElement("div");
  h.className = "tm-h";
  h.textContent = text;
  return h;
}

function note(text: string): HTMLElement {
  const n = document.createElement("div");
  n.className = "tm-note";
  n.textContent = text;
  return n;
}

/** A pointer over a plot (CSS px in the canvas), set by {@link hoverable}. */
type Hover = { x: number; y: number } | null;

/** Track the pointer over `canvas`; `redraw` runs on every move and on leave. */
function hoverable(canvas: HTMLCanvasElement, redraw: () => void): { get: () => Hover } {
  let h: Hover = null;
  canvas.style.cursor = "crosshair";
  canvas.addEventListener("pointermove", (e) => {
    const r = canvas.getBoundingClientRect();
    h = { x: e.clientX - r.left, y: e.clientY - r.top };
    redraw();
  });
  canvas.addEventListener("pointerleave", () => {
    h = null;
    redraw();
  });
  return { get: () => h };
}

/** Draw a series on a canvas: auto-ranged (or `range`), an optional dashed limit line, and
 * with `hover` a crosshair reading the y value under the pointer and each line's sample
 * at that time (formatted with `fmt`). */
function drawSeries(
  canvas: HTMLCanvasElement,
  lines: { samples: readonly Sample[]; color: string; label?: string | undefined }[],
  opts: {
    windowMs: number;
    now: number;
    limit?: number | undefined;
    range?: [number, number];
    grid?: boolean;
    hover?: Hover;
    fmt?: (v: number) => string;
  },
): void {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return;
  // Draw at the canvas's displayed size x the device pixel ratio (the width/height attributes
  // are only the initial layout size): a fixed backing store, stretched by CSS, renders blurry
  // and blocky on high-DPI screens.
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
  const pad = opts.grid ? 8 : 2;
  let lo = Infinity;
  let hi = -Infinity;
  for (const l of lines) for (const p of l.samples) {
    if (p.v < lo) lo = p.v;
    if (p.v > hi) hi = p.v;
  }
  if (opts.limit !== undefined && opts.limit > 0) hi = Math.max(hi, opts.limit * 1.05);
  if (opts.range) [lo, hi] = [Math.min(lo, opts.range[0]), Math.max(hi, opts.range[1])];
  if (!Number.isFinite(lo)) return;
  if (hi - lo < 1e-6) {
    hi += 0.5;
    lo -= 0.5;
  }
  const span = hi - lo;
  hi += span * 0.08;
  lo -= span * 0.08;
  const yFor = (v: number): number => H - pad - ((v - lo) / (hi - lo)) * (H - pad * 2);
  const xFor = (t: number): number => pad + (1 - (opts.now - t) / opts.windowMs) * (W - pad * 2);
  if (opts.grid) {
    ctx.strokeStyle = "rgba(154,154,162,0.18)";
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const y = pad + (i / 4) * (H - pad * 2);
      ctx.beginPath();
      ctx.moveTo(pad, y);
      ctx.lineTo(W - pad, y);
      ctx.stroke();
    }
    ctx.fillStyle = "#9a9aa2";
    ctx.font = "11px system-ui, sans-serif";
    ctx.fillText(hi.toPrecision(3), pad + 2, pad + 11);
    ctx.fillText(lo.toPrecision(3), pad + 2, H - pad - 3);
  }
  if (opts.limit !== undefined && opts.limit > 0) {
    const y = yFor(opts.limit);
    ctx.strokeStyle = "#e3b341";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(pad, y);
    ctx.lineTo(W - pad, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#e3b341";
    ctx.font = "11px system-ui, sans-serif";
    ctx.fillText("budget", W - pad - 44, y - 4);
  }
  for (const l of lines) {
    if (l.samples.length === 0) continue;
    ctx.strokeStyle = l.color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    l.samples.forEach((p, i) => (i === 0 ? ctx.moveTo(xFor(p.t), yFor(p.v)) : ctx.lineTo(xFor(p.t), yFor(p.v))));
    ctx.stroke();
  }
  const h = opts.hover;
  if (h && h.x >= pad && h.x <= W - pad) {
    const fmt = opts.fmt ?? ((v: number) => v.toPrecision(3));
    const vAt = lo + ((H - pad - h.y) / (H - pad * 2)) * (hi - lo);
    const tAt = opts.now - (1 - (h.x - pad) / (W - pad * 2)) * opts.windowMs;
    ctx.strokeStyle = "rgba(232,232,234,0.45)";
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(h.x, pad);
    ctx.lineTo(h.x, H - pad);
    ctx.moveTo(pad, h.y);
    ctx.lineTo(W - pad, h.y);
    ctx.stroke();
    ctx.setLineDash([]);
    // Each line's sample nearest the pointer's time (within 2% of the window).
    const parts: { text: string; color: string }[] = [{ text: fmt(vAt), color: "#e8e8ea" }];
    for (const l of lines) {
      const s = sampleAt(l.samples, tAt, opts.windowMs * 0.02);
      if (!s) continue;
      ctx.fillStyle = l.color;
      ctx.beginPath();
      ctx.arc(xFor(s.t), yFor(s.v), 3, 0, Math.PI * 2);
      ctx.fill();
      if (opts.grid) parts.push({ text: `${l.label ? `${l.label} ` : ""}${fmt(s.v)}`, color: l.color });
    }
    const ago = (opts.now - tAt) / 1000;
    if (opts.grid) parts.push({ text: `${ago.toFixed(ago < 10 ? 1 : 0)} s ago`, color: "#9a9aa2" });
    ctx.font = "11px system-ui, sans-serif";
    const gap = 8;
    const width = parts.reduce((a, p) => a + ctx.measureText(p.text).width, 0) + gap * (parts.length - 1) + 8;
    const lh = 15;
    // Beside the pointer, flipped to stay inside the canvas.
    let bx = h.x + 8;
    if (bx + width > W - 2) bx = h.x - 8 - width;
    let by = h.y - lh - 4;
    if (by < 2) by = h.y + 6;
    bx = Math.max(2, bx);
    by = Math.min(by, H - lh - 2);
    ctx.fillStyle = "rgba(20,20,24,0.88)";
    ctx.fillRect(bx, by, width, lh);
    let tx = bx + 4;
    for (const p of parts) {
      ctx.fillStyle = p.color;
      ctx.fillText(p.text, tx, by + 11);
      tx += ctx.measureText(p.text).width + gap;
    }
  }
}

const POSE_COLORS = {
  board: "#9a9aa2",
  top: "#e8e8ea",
  x: "#f2555a",
  y: "#37c871",
  z: "#5b7cfa",
  accel: "#f5a524",
  lin: "#e05cd6",
} as const;

/** The board at orientation `q` (fixture -> world, z up), drawn at the canvas's displayed
 * size x devicePixelRatio, with a north arrow when the compass holds the heading. */
function drawPose(canvas: HTMLCanvasElement, q: readonly number[], northLocked: boolean, accel: readonly number[] = []): void {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return;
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
  const size = Math.min(W, H);
  ctx.save();
  ctx.translate(W / 2, H / 2);
  for (const seg of [...poseSegments(q, size), ...accelSegments(q, accel, size)]) {
    ctx.strokeStyle = POSE_COLORS[seg.kind];
    ctx.lineWidth = seg.kind === "board" ? 1 : seg.kind === "accel" || seg.kind === "lin" ? 2.5 : 2;
    ctx.beginPath();
    ctx.moveTo(seg.a[0], seg.a[1]);
    ctx.lineTo(seg.b[0], seg.b[1]);
    ctx.stroke();
  }
  ctx.restore();
  ctx.fillStyle = "#9a9aa2";
  ctx.font = "11px system-ui, sans-serif";
  ctx.fillText(northLocked ? "world +x = magnetic north →" : "world +x (yaw not referenced) →", 6, H - 8);
  if (accel.length === 3) {
    ctx.fillStyle = POSE_COLORS.accel;
    ctx.fillText("accel (1 g ↑ at rest)", 6, 14);
    ctx.fillStyle = POSE_COLORS.lin;
    ctx.fillText("motion (accel − g, ×4)", 6, 28);
  }
}

interface Plot {
  el: HTMLElement;
  update: (now: number, limit?: number) => void;
}

/** A titled rolling plot of one or more series, with the window's min/avg/max. */
function plot(
  title: string,
  unit: (v: number) => string,
  lines: { series: Series; color: string; label: string }[],
): Plot {
  const el = document.createElement("div");
  const head = document.createElement("div");
  head.className = "tm-plot-head";
  const t = document.createElement("span");
  t.textContent = title;
  const stats = document.createElement("span");
  head.append(t, stats);
  const canvas = document.createElement("canvas");
  canvas.className = "tm-plot";
  canvas.width = 640;
  canvas.height = 140;
  el.append(head, canvas);
  let last: { now: number; limit: number | undefined } | null = null;
  const draw = (): void => {
    if (!last) return;
    drawSeries(
      canvas,
      lines.map((l) => ({ samples: l.series.samples, color: l.color, label: lines.length > 1 ? l.label : undefined })),
      { windowMs: WINDOW_MS, now: last.now, limit: last.limit, grid: true, range: [0, 0], hover: hover.get(), fmt: unit },
    );
  };
  const hover = hoverable(canvas, draw);
  return {
    el,
    update: (now, limit) => {
      last = { now, limit };
      draw();
      stats.textContent = lines
        .map((l) => {
          const s = windowStats(l.series.samples);
          const name = lines.length > 1 ? `${l.label} ` : "";
          return s ? `${name}min ${unit(s.min)} · avg ${unit(s.avg)} · max ${unit(s.max)}` : `${name}—`;
        })
        .join("   ");
    },
  };
}

export function BoardTelemetryScreen(_router: Router): Screen {
  installStyles();
  const el = document.createElement("div");
  el.className = "screen screen--telemetry";
  const client = appState.client;

  if (client === null || !client.isConnected) {
    el.append(Card(heading("Board telemetry"), note("Connect to a device to see its power and sensors.")));
    return { el };
  }

  // -- Power panels ---------------------------------------------------------
  const status = note("Reading the board…");
  const input = { line: row("Supply"), budget: row("Strip budget"), perPort: row("Per port"), limiter: row("Current limiter") };
  const rail = {
    setpoint: row("Setpoint"),
    state: row("State"),
    v: row("Measured"),
    a: row("Current"),
    temp: row("Board temperature"),
    errs: row("I2C errors"),
  };
  const ports = [0, 1].map((i) => ({
    i,
    head: heading(`Port ${i}`),
    state: row("State"),
    en: row("Enabled / EN"),
    v: row("Voltage"),
    a: row("Current"),
    trips: row("Trips"),
  }));
  const qwiic = { power: row("Power"), v: row("Voltage"), a: row("Current") };

  const powerGrid = document.createElement("div");
  powerGrid.className = "tm-grid";
  powerGrid.append(
    Card(heading("Input"), input.line.el, input.budget.el, input.perPort.el, input.limiter.el),
    Card(heading("LED rail"), rail.setpoint.el, rail.state.el, rail.v.el, rail.a.el, rail.temp.el, rail.errs.el),
    ...ports.map((p) => Card(p.head, p.state.el, p.en.el, p.v.el, p.a.el, p.trips.el)),
    Card(heading("Qwiic port"), qwiic.power.el, qwiic.v.el, qwiic.a.el),
  );

  const series = Object.fromEntries(POWER_SERIES.map((k) => [k, new Series(WINDOW_MS)])) as Record<PowerSeriesKey, Series>;
  const vPlot = plot("Rail voltage (2 min)", (v) => `${v.toFixed(2)} V`, [{ series: series.railV, color: "#5b7cfa", label: "rail" }]);
  const aPlot = plot("Current (2 min) — dashed: strip budget", fmtA, [
    { series: series.railMa, color: "#e8e8ea", label: "rail" },
    { series: series.port0Ma, color: "#37c871", label: "p0" },
    { series: series.port1Ma, color: "#e3b341", label: "p1" },
  ]);
  const wPlot = plot("Power (2 min)", fmtW, [
    { series: series.railW, color: "#5b7cfa", label: "rail" },
    { series: series.totalW, color: "#f2555a", label: "total" },
  ]);
  const plots = Card(heading("History"), vPlot.el, aPlot.el, wPlot.el);
  const powerWrap = document.createElement("div");
  powerWrap.className = "screen--telemetry";
  powerWrap.append(powerGrid, plots);

  // -- Sensor panel -----------------------------------------------------------
  const sensorNote = note("Reading sensors…");
  const sensorRows = document.createElement("div");
  const sensorCard = Card(heading("Sensors"), sensorNote, sensorRows);
  const sparks = new Map<string, { series: Series; value: HTMLElement; canvas: HTMLCanvasElement; draw: () => void }>();
  function spark(key: string, label: string, v: number, text: string): void {
    let s = sparks.get(key);
    if (!s) {
      const r = document.createElement("div");
      r.className = "tm-sensor";
      const name = document.createElement("span");
      name.textContent = label;
      const canvas = document.createElement("canvas");
      canvas.className = "tm-spark";
      canvas.width = 300;
      canvas.height = 28;
      const value = document.createElement("span");
      r.append(name, canvas, value);
      sensorRows.append(r);
      const series = new Series(SPARK_MS);
      const draw = (): void =>
        drawSeries(canvas, [{ samples: series.samples, color: "#5b7cfa" }], {
          windowMs: SPARK_MS,
          now: performance.now(),
          hover: hover.get(),
        });
      const hover = hoverable(canvas, draw);
      s = { series, value, canvas, draw };
      sparks.set(key, s);
    }
    s.series.push(performance.now(), v);
    s.value.textContent = text;
    s.draw();
  }

  const poseCanvas = document.createElement("canvas");
  poseCanvas.width = 220;
  poseCanvas.height = 220;
  const poseRows = {
    orient: row("Roll / pitch"),
    heading: row("Heading"),
    tilt: row("Tilt from level"),
    accel: row("Acceleration"),
    compass: row("Compass"),
    field: row("Field"),
    baro: row("Pressure"),
    alt: row("Height (since boot)"),
  };
  const poseInfo = document.createElement("div");
  poseInfo.append(...Object.values(poseRows).map((r) => r.el));
  const poseBody = document.createElement("div");
  poseBody.className = "tm-pose";
  poseBody.append(poseCanvas, poseInfo);
  const poseNote = note("Waiting for the motion sensor.");
  const pose = Card(heading("Pose"), poseNote, poseBody);
  poseBody.hidden = true;
  const mic = AudioPanel();

  el.append(status, powerWrap, sensorCard, pose, mic.el);

  // -- Rendering ----------------------------------------------------------------
  let supported: boolean | null = null;
  function showPower(s: BoardPowerStateMessage): void {
    if (!s.supported) {
      supported = false;
      powerWrap.hidden = true;
      status.textContent = "This board has no switchable LED power to report (no power monitors).";
      return;
    }
    supported = true;
    powerWrap.hidden = false;
    status.textContent = s.failsafe
      ? "Fail-safe: the last switch to 12 V reset the board, so it started at 5 V."
      : "Live · read-only (change the rail and ports in hardware setup).";
    status.className = s.failsafe ? "tm-note tm-warn" : "tm-note";
    input.line.set(inputLabel(s), s.pd ? "tm-ok" : "");
    input.budget.set(fmtA(s.budgetMa));
    input.perPort.set(fmtA(s.budgetPortMa));
    const lim = limiterPct(s.limitQ8);
    input.limiter.set(lim >= 100 ? "not limiting" : `limiting to ${lim}%`, lim >= 100 ? "" : "tm-warn");
    rail.setpoint.set(railSetpointLabel(s), s.failsafe ? "tm-warn" : "");
    rail.state.set(railStateLabel(s), s.railState === "fault" ? "tm-err" : s.railState === "ready" ? "tm-ok" : "");
    rail.v.set(fmtV(s.railMv));
    rail.a.set(fmtA(s.railMa));
    rail.temp.set(fmtTemp(s.tempMdeg));
    rail.errs.set(String(s.i2cErrors), s.i2cErrors > 0 ? "tm-warn" : "");
    for (const p of ports) {
      const d = s.ports[p.i];
      if (!d) continue;
      const bad = d.state === "backoff" || d.state === "lockout";
      p.state.set(d.state || "—", bad ? "tm-err" : d.state === "on" ? "tm-ok" : "");
      p.en.set(`${d.enabledByUser ? "yes" : "no"} / ${d.en ? "on" : "off"}`);
      p.v.set(fmtV(d.mv));
      p.a.set(fmtA(d.ma));
      p.trips.set(String(d.trips), d.trips > 0 ? "tm-warn" : "");
    }
    qwiic.power.set(s.qwiicPower ? "on" : "off");
    qwiic.v.set(fmtV(s.qwiicMv));
    qwiic.a.set(fmtA(s.qwiicMa));
    const now = performance.now();
    const vals = powerSampleValues(s);
    for (const k of POWER_SERIES) series[k].push(now, vals[k]);
    vPlot.update(now);
    aPlot.update(now, s.budgetMa);
    wPlot.update(now);
  }

  function showPose(st: SensorStateMessage | null): void {
    const running = st !== null && st.status === "SENSOR_STATUS_RUNNING" && st.quat.length === 4;
    poseBody.hidden = !running;
    poseNote.hidden = running;
    if (!running) return;
    const q = st.quat;
    const [w, x, y, z] = q as [number, number, number, number];
    const roll = (Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)) * 180) / Math.PI;
    const pitch = (Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x)))) * 180) / Math.PI;
    const locked = (st.magState ?? 0) >= 2;
    poseRows.orient.set(`${roll.toFixed(1)}° / ${pitch.toFixed(1)}°`);
    poseRows.heading.set(`${headingDeg(q).toFixed(1)}°${locked ? "" : " (drifts)"}`, locked ? "" : "tm-warn");
    poseRows.tilt.set(`${tiltDeg(q).toFixed(1)}°`);
    const c = compassLabel(st);
    poseRows.compass.set(c.text, c.cls);
    const m = st.magUt ?? [];
    poseRows.field.set(
      m.length === 3 && (st.magState ?? 0) >= 2
        ? `${norm(m).toFixed(1)} µT (expects ${(st.magFieldUt ?? 0).toFixed(1)})`
        : "—",
    );
    const pa = st.pressurePa ?? 0;
    poseRows.baro.set(pa > 0 ? `${(pa / 100).toFixed(2)} hPa · ${(st.baroTempC ?? 0).toFixed(1)} °C` : "no barometer");
    poseRows.alt.set(pa > 0 ? `${(st.baroAltM ?? 0).toFixed(2)} m` : "—");
    if (pa > 0) spark("alt", "baro height", st.baroAltM ?? 0, `${(st.baroAltM ?? 0).toFixed(2)} m`);
    if (st.accel.length === 3) {
      const { lin } = worldAccel(q, st.accel);
      const m = Math.hypot(...lin);
      poseRows.accel.set(`${(norm(st.accel) / G).toFixed(2)} g · motion ${m.toFixed(2)} m/s²`, m >= LIN_MIN_MS2 ? "tm-warn" : "");
    } else {
      poseRows.accel.set("—");
    }
    drawPose(poseCanvas, q, locked, st.accel);
  }

  function showSensors(st: SensorStateMessage | null, drv: DriverStateMessage | null): void {
    showPose(st);
    const parts: string[] = [];
    if (st && st.status === "SENSOR_STATUS_RUNNING") {
      parts.push(`${st.part} at 0x${st.i2cAddress.toString(16)} · ${st.sampleRateHz} Hz`);
      if (st.accel.length === 3) {
        st.accel.forEach((v, i) => spark(`a${i}`, `accel ${"xyz"[i]}`, v, `${v.toFixed(2)} m/s²`));
        spark("an", "|accel|", norm(st.accel), `${norm(st.accel).toFixed(2)} m/s²`);
      }
      if (st.gyro.length === 3) st.gyro.forEach((v, i) => spark(`g${i}`, `gyro ${"xyz"[i]}`, v, `${v.toFixed(3)} rad/s`));
      if (Number.isFinite(st.temperatureC) && st.temperatureC !== 0) {
        spark("t", "IMU temp", st.temperatureC, `${st.temperatureC.toFixed(1)} °C`);
      }
    } else if (st) {
      parts.push(`Native motion sensor: ${st.status.replace("SENSOR_STATUS_", "").toLowerCase().replace("_", " ")}`);
    }
    if (drv && drv.running) {
      parts.push(`Driver: ${drv.exports.length} exports · ${drv.polls} polls · ${drv.busErrors} bus errors`);
      for (const e of drv.exports) {
        e.value.forEach((v, i) => {
          const label = e.value.length > 1 ? `${e.name}[${i}]` : e.name;
          spark(`d:${label}`, label, v, Number.isInteger(v) ? String(v) : v.toFixed(3));
        });
      }
    } else if (drv) {
      parts.push("No sensor driver loaded.");
    }
    sensorNote.textContent = parts.join(" · ") || "No sensors reported.";
  }

  // -- Polling ------------------------------------------------------------------
  // One self-paced loop per stream: each sends its next request when its last reply
  // arrived and its minimum gap passed, so a slow link lowers the rate instead of
  // piling requests up, and a slow stream never holds the others back (they used to
  // run one after another in a single 200 ms tick: pose came out at ~1 Hz). Different
  // reply types may be in flight together (the client keys waiters by reply type).
  let alive = true;
  const timers = new Set<number>();
  let lastSensors: SensorStateMessage | null = null;
  let lastDriver: DriverStateMessage | null = null;
  let audioOk = true;

  /** Another caller's request of the same reply type was in flight (the client is
   * single-flight per type): not a verdict on the firmware, try again next round. */
  const busy = (e: unknown): boolean => e instanceof Error && /already pending/.test(e.message);

  function loop(gapMs: number, step: () => Promise<boolean>): void {
    const run = async (): Promise<void> => {
      if (!alive) return;
      const t0 = performance.now();
      let again = true;
      if (!document.hidden && client !== null && client.isConnected) again = await step();
      if (!alive || !again) return;
      const id = window.setTimeout(() => {
        timers.delete(id);
        void run();
      }, Math.max(0, gapMs - (performance.now() - t0)));
      timers.add(id);
    };
    void run();
  }

  // -- Pushes -------------------------------------------------------------------
  // The device pushes sensor_state / audio_state / board_power_state over the socket at
  // the subscribed rates (subscribe_telemetry); a subscription lasts one connection, so
  // it is renewed whenever the client's welcome changes. Firmware without it answers an
  // error: then the screen polls (startPolling).
  let offTelemetry: (() => void) | null = null;
  let subscribedFor: unknown = null;

  function startPushes(): void {
    offTelemetry = client!.onTelemetry({
      sensors: (st) => {
        lastSensors = st;
        if (alive) showSensors(lastSensors, lastDriver);
      },
      audio: (a) => {
        if (alive && audioOk) mic.show(a, performance.now());
      },
      power: (p) => {
        if (alive && supported !== false) showPower(p);
      },
    });
    loop(SUBSCRIBE_CHECK_MS, async () => {
      const w = client!.welcome;
      if (!w || w === subscribedFor) return true;
      try {
        const g = await client!.subscribeTelemetry({ sensorHz: PUSH_SENSOR_HZ, audioHz: PUSH_AUDIO_HZ, powerHz: PUSH_POWER_HZ });
        subscribedFor = w;
        if (g.audioHz === 0) {
          audioOk = false;
          mic.unavailable("This board has no microphone.");
        }
        return true;
      } catch (e) {
        if (busy(e)) return true;
        // Older firmware: poll instead.
        offTelemetry?.();
        offTelemetry = null;
        startPolling(false);
        return false;
      }
    });
    loop(DRIVER_GAP_MS, pollDriver);
  }

  async function pollDriver(): Promise<boolean> {
    try {
      lastDriver = await client!.getDriverState();
    } catch {
      lastDriver = null;
    }
    return true;
  }

  function startPolling(withDriver = true): void {
    // Board power: 4 Hz (the plots' resolution).
    loop(POWER_GAP_MS, async () => {
      try {
        showPower(await client!.getBoardPower());
        return supported !== false;
      } catch (e) {
        if (busy(e)) return true;
        supported = false;
        powerWrap.hidden = true;
        status.textContent = "This firmware doesn't report board power.";
        return false;
      }
    });
    // Microphone: 10 Hz; each reply carries every hop since the last (up to 640 ms).
    loop(AUDIO_GAP_MS, async () => {
      if (!audioOk) return false;
      try {
        const a = await client!.getAudio(mic.since());
        if (alive) mic.show(a, performance.now());
        if (!a.supported) audioOk = false;
      } catch (e) {
        if (busy(e)) return true;
        audioOk = false;
        mic.unavailable("This firmware doesn't report a microphone.");
      }
      return audioOk;
    });
    // Pose and the sensor sparklines: ~20 Hz.
    loop(SENSOR_GAP_MS, async () => {
      try {
        lastSensors = await client!.getSensors();
      } catch (e) {
        if (busy(e)) return true;
        lastSensors = null;
      }
      if (alive) showSensors(lastSensors, lastDriver);
      return true;
    });
    // The sensor driver's state changes rarely: 1 Hz.
    if (withDriver) loop(DRIVER_GAP_MS, pollDriver);
  }

  return {
    el,
    onMount: () => {
      alive = true;
      if (client) startPushes();
    },
    onUnmount: () => {
      alive = false;
      for (const id of timers) clearTimeout(id);
      timers.clear();
      offTelemetry?.();
      offTelemetry = null;
      // End the device's pushes (best-effort; closing the socket ends them too).
      if (subscribedFor !== null && client?.isConnected) {
        void client.subscribeTelemetry({ sensorHz: 0, audioHz: 0, powerHz: 0 }).catch(() => undefined);
      }
      subscribedFor = null;
    },
  };
}
