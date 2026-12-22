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
 * Polling: one request at a time (the client is single-flight), power and the
 * microphone every tick (~5 Hz) and the sensors on alternate ticks; paused while the page is
 * hidden and stopped on unmount. Nothing here changes the board: rail and port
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
const TICK_MS = 200;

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

/** Draw a series on a canvas: auto-ranged (or `range`), an optional dashed limit line. */
function drawSeries(
  canvas: HTMLCanvasElement,
  lines: { samples: readonly Sample[]; color: string }[],
  opts: { windowMs: number; now: number; limit?: number | undefined; range?: [number, number]; grid?: boolean },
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
}

const POSE_COLORS = { board: "#9a9aa2", top: "#e8e8ea", x: "#f2555a", y: "#37c871", z: "#5b7cfa" } as const;

/** The board at orientation `q` (fixture -> world, z up), drawn at the canvas's displayed
 * size x devicePixelRatio, with a north arrow when the compass holds the heading. */
function drawPose(canvas: HTMLCanvasElement, q: readonly number[], northLocked: boolean): void {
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
  for (const seg of poseSegments(q, size)) {
    ctx.strokeStyle = POSE_COLORS[seg.kind];
    ctx.lineWidth = seg.kind === "board" ? 1 : 2;
    ctx.beginPath();
    ctx.moveTo(seg.a[0], seg.a[1]);
    ctx.lineTo(seg.b[0], seg.b[1]);
    ctx.stroke();
  }
  ctx.restore();
  ctx.fillStyle = "#9a9aa2";
  ctx.font = "11px system-ui, sans-serif";
  ctx.fillText(northLocked ? "world +x = magnetic north →" : "world +x (yaw not referenced) →", 6, H - 8);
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
  return {
    el,
    update: (now, limit) => {
      drawSeries(
        canvas,
        lines.map((l) => ({ samples: l.series.samples, color: l.color })),
        { windowMs: WINDOW_MS, now, limit, grid: true, range: [0, 0] },
      );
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
  const sparks = new Map<string, { series: Series; value: HTMLElement; canvas: HTMLCanvasElement }>();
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
      s = { series: new Series(SPARK_MS), value, canvas };
      sparks.set(key, s);
    }
    s.series.push(performance.now(), v);
    s.value.textContent = text;
    drawSeries(s.canvas, [{ samples: s.series.samples, color: "#5b7cfa" }], { windowMs: SPARK_MS, now: performance.now() });
  }

  const poseCanvas = document.createElement("canvas");
  poseCanvas.width = 220;
  poseCanvas.height = 220;
  const poseRows = {
    orient: row("Roll / pitch"),
    heading: row("Heading"),
    tilt: row("Tilt from level"),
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
    drawPose(poseCanvas, q, locked);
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
  let timer: number | null = null;
  let alive = true;
  let tick = 0;
  let lastSensors: SensorStateMessage | null = null;
  let lastDriver: DriverStateMessage | null = null;
  let audioOk = true;

  async function poll(): Promise<void> {
    timer = null;
    if (!alive) return;
    if (!document.hidden && client !== null && client.isConnected) {
      tick++;
      if (supported !== false) {
        try {
          showPower(await client.getBoardPower());
        } catch {
          supported = false;
          powerWrap.hidden = true;
          status.textContent = "This firmware doesn't report board power.";
        }
      }
      if (audioOk) {
        try {
          const a = await client.getAudio(mic.since());
          if (alive) mic.show(a, performance.now());
          if (!a.supported) audioOk = false;
        } catch {
          audioOk = false;
          mic.unavailable("This firmware doesn't report a microphone.");
        }
      }
      if (tick % 2 === 0) {
        try {
          lastSensors = await client.getSensors();
        } catch {
          lastSensors = null;
        }
      } else {
        try {
          lastDriver = await client.getDriverState();
        } catch {
          lastDriver = null;
        }
      }
      if (alive) showSensors(lastSensors, lastDriver);
    }
    if (alive) timer = window.setTimeout(() => void poll(), TICK_MS);
  }

  return {
    el,
    onMount: () => {
      void poll();
    },
    onUnmount: () => {
      alive = false;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
