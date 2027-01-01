/**
 * Calibration orchestration (docs/design/perf-monitoring.md §"Calibration
 * flow"). Runs the micro-benchmarks on a connected device and fits a cost
 * table:
 *   1. compile each benchmark `.fxb` in-browser,
 *   2. abstract-interpret it for the predicted opcode counts,
 *   3. upload + activate it, set_perf(FULL), read back a stable PerfReport,
 *   4. least-squares fit opcode costs + fixed overheads,
 *   5. produce a StoredCostTable (metadata + observations for re-derivation),
 *   6. the caller restores the user's effect.
 *
 * Browser-only at RUNTIME (device + compiler wasm) but module-safe under the
 * CJS test build: the compiler is loaded via fx/preview's dynamic import; no
 * import.meta here.
 */

import { compileScript } from "../fx/preview";
import { parseFxb, walkEntry, costFor, OPCODE_NAMES, histWithDispatch } from "./costModel";
import type { OpHistogram } from "./costModel";
import {
  benchmarksForTier,
  FITTED_OPCODES,
  type Benchmark,
  type BenchTier,
} from "./calibrationBenchmarks";
import { fitCosts, presentFeatures, type BenchSample } from "./calibrationFit";
import {
  BUDGET_MS,
  CURRENT_TABLE_VERSION,
  DEFAULT_COSTS,
  DEFAULT_CPU_HZ,
  DEFAULT_FIXED,
  DEFAULT_SOC,
  type CalibObservation,
  type StoredCostTable,
} from "../store/costTableStore";
import type { LedMapperClient } from "../net/client";
import type { PerfReportMessage } from "../net/proto";

/** A device driver seam so calibration is testable with a fake. */
export interface CalibDevice {
  submitEffect(effectId: string, fxb: Uint8Array, activate: boolean): Promise<unknown>;
  setPerf(mode: "OFF" | "BASIC" | "FULL", intervalMs: number): Promise<PerfReportMessage>;
  getPerfReport(): Promise<PerfReportMessage>;
}

export interface CalibProgress {
  step: number;
  total: number;
  label: string;
  /** live measured cycles for the current benchmark's target op, if known. */
  detail?: string;
}

/** Wrap the real client as a CalibDevice. */
export function clientDevice(client: LedMapperClient): CalibDevice {
  return {
    submitEffect: (id, fxb, act) => client.submitEffect(id, fxb, act),
    setPerf: (mode, iv) => client.setPerf(mode, iv),
    getPerfReport: () => client.getPerfReport(),
  };
}

/**
 * Abstract-interpret a benchmark's shade() opcode histogram (lane-weighted),
 * summed as the count for ONE shade() call. Uses the max-arm walk (benchmarks
 * are straight-line so min==max).
 */
function shadeHistogram(fxb: Uint8Array): OpHistogram {
  const hdr = parseFxb(fxb);
  return histWithDispatch(walkEntry(hdr.code, hdr.shadeEntry, hdr.consts));
}

/** FNV-1a 32-bit truncated hash of the bytecode (pins observations to a build). */
function hashFxb(fxb: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < fxb.length; i++) {
    h ^= fxb[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A stable per-frame cycle sample from a PerfReport window; null if empty.
 * Uses the window MINIMUM for frame cycles, not the mean: the VM is deterministic,
 * so interrupts (WiFi/BLE coexistence, the TLS task, timers on the single core)
 * only ADD cycles — the min frame is the interrupt-free one, i.e. the true
 * compute cost, with far lower run-to-run variance (this is why the tiny sweep16
 * bench used to flake, its ~100k base being swamped by a single ~0.2 ms IRQ).
 * (show/update report only a mean, so those keep it.) */
function stableCycles(r: PerfReportMessage): {
  frame: number;
  show: number;
  led: number;
  instrShade: number;
  stackMax: number;
} | null {
  const led = r.ticks.length > 0 ? r.ticks[r.ticks.length - 1]!.ledCount : 0;
  const instrShade = r.ticks.length > 0 ? r.ticks[r.ticks.length - 1]!.instrShade : 0;
  const stackMax = r.ticks.length > 0 ? r.ticks[r.ticks.length - 1]!.stackMax : 0;
  if (r.frameCyclesMean === 0 && (r.ticks.length === 0 || r.ticks[r.ticks.length - 1]!.frameCycles === 0))
    return null;
  // frame_cycles_min == u32::MAX means the window caught no frames — ignore it.
  const min = r.frameCyclesMin;
  const frameMin = min > 0 && min < 0xffffffff ? min : 0;
  const frame =
    frameMin || r.frameCyclesMean || (r.ticks.length > 0 ? r.ticks[r.ticks.length - 1]!.frameCycles : 0);
  const show = r.showCyclesMean || (r.ticks.length > 0 ? r.ticks[r.ticks.length - 1]!.showCycles : 0);
  return { frame, show, led, instrShade, stackMax };
}

export interface CalibrationResult {
  table: StoredCostTable;
  observations: CalibObservation[];
  /** cpu_hz read back from the device. */
  cpuHz: number;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Run the full calibration. Uploads/samples each benchmark, fits, and returns a
 * StoredCostTable. `onProgress` drives the progress UI. `settleMs` is how long
 * to let the device warm up before draining a stable window per benchmark.
 */
export async function runCalibration(
  device: CalibDevice,
  opts: {
    deviceLabel: string;
    firmwareBuild?: string;
    /** The board measured ("esp32c6", "esp32p4"); default the C6. */
    soc?: string;
    onProgress?: (p: CalibProgress) => void;
    settleMs?: number;
    /** Which benchmark tier to run. `full` (default) sweeps every opcode →
     * 100% coverage; `core` is a faster cost-dominant subset. */
    tier?: BenchTier;
  },
): Promise<CalibrationResult> {
  const settleMs = opts.settleMs ?? 800;
  const soc = opts.soc ?? DEFAULT_SOC;
  const benchmarks = benchmarksForTier(opts.tier ?? "full");
  const total = benchmarks.length;
  const samples: BenchSample[] = [];
  const observations: CalibObservation[] = [];
  let cpuHz = DEFAULT_CPU_HZ;

  for (let i = 0; i < benchmarks.length; i++) {
    const b: Benchmark = benchmarks[i]!;
    opts.onProgress?.({ step: i, total, label: `measuring ${b.label}…` });

    // memo off: an isolation chain must measure its op, not a per-LED cache hit.
    const compiled = await compileScript(b.source, { memo: false });
    if (!compiled.ok) {
      // A benchmark that doesn't compile is skipped (shouldn't happen); keep going.
      continue;
    }
    const fxb = compiled.bytecode;
    const hist = shadeHistogram(fxb);
    const hash = hashFxb(fxb);

    await device.submitEffect(`__calib_${b.id}`, fxb, true);
    await device.setPerf("FULL", 0);
    await sleep(settleMs);
    const report = await device.getPerfReport();
    if (report.cpuHz > 0) cpuHz = report.cpuHz;
    const stable = stableCycles(report);
    if (!stable) continue;

    // predicted with the DEFAULT table (for the observation record + a coarse
    // "measuring… N cyc" tick); the real fit uses measured cycles vs counts.
    const predicted = predictWithDefault(hist, stable.led);
    observations.push({
      bytecodeHash: hash,
      label: b.label,
      predicted,
      measured: stable.frame + stable.show,
    });
    opts.onProgress?.({
      step: i,
      total,
      label: b.label,
      detail: b.targetOp
        ? `${b.targetOp}: ${Math.round(stable.frame / Math.max(1, stable.led))} cyc/LED`
        : `${Math.round((stable.frame + stable.show) / 1000)}k cyc`,
    });

    // Build the fit row: per-LED op counts × led_count = total shade counts.
    const opCounts: Record<string, number> = {};
    for (const [op, n] of Object.entries(hist)) opCounts[op] = n * stable.led;
    samples.push({
      label: b.label,
      opCounts,
      updateRuns: 1,
      shadeRuns: stable.led,
      ledCount: stable.led,
      measuredFrameCycles: stable.frame,
      measuredShowCycles: stable.show,
      bytecodeHash: hash,
    });
  }

  await device.setPerf("OFF", 0);

  // Fit only the opcodes this run actually measured (presence-aware), so a
  // partial/`core` run never zeroes an op it didn't exercise.
  const fitted = presentFeatures(samples, FITTED_OPCODES);
  // Everything NOT fitted is priced as KNOWN at its seeded cost and subtracted
  // before solving — notably the interpreter's per-op `@dispatch` (fitted once
  // on the full HITL bundle; not separable from the ops in an M/2M isolation
  // design) and the structural loads/stores. So each fitted cost is that op's
  // compute alone, exactly the form estimateFrameTime prices with this table.
  const fit = fitCosts(samples, fitted, undefined, DEFAULT_COSTS);
  // Merge: measured opcodes override the default table; everything else
  // (unfit + not-measured) keeps its seeded default.
  const costs: Record<string, number> = { ...DEFAULT_COSTS };
  for (const op of fitted) {
    if (op in fit.costs && Number.isFinite(fit.costs[op])) costs[op] = fit.costs[op]!;
  }
  const fixed = {
    update_fixed: pickFinite(fit.fixed.update_fixed, DEFAULT_FIXED.update_fixed),
    shade_fixed: pickFinite(fit.fixed.shade_fixed, DEFAULT_FIXED.shade_fixed),
    show_fixed: pickFinite(fit.fixed.show_fixed, DEFAULT_FIXED.show_fixed),
    show_per_led: pickFinite(fit.fixed.show_per_led, DEFAULT_FIXED.show_per_led),
  };

  const table: StoredCostTable = {
    id: `${soc}@${cpuHz}#${CURRENT_TABLE_VERSION}`,
    soc,
    cpuHz,
    tableVersion: CURRENT_TABLE_VERSION,
    firmwareBuild: opts.firmwareBuild ?? "unknown",
    timestamp: new Date().toISOString(),
    residualError: fit.residualError,
    budgetMs: BUDGET_MS,
    fallbackCost: 8,
    costs,
    fixedOverhead: fixed,
    observations,
    deviceLabel: opts.deviceLabel,
    origin: "calibrated",
  };
  opts.onProgress?.({ step: total, total, label: "fitting model…" });
  return { table, observations, cpuHz };
}

function pickFinite(v: number, fallback: number): number {
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function predictWithDefault(hist: OpHistogram, ledCount: number): number {
  let perLed = 0;
  // costFor resolves math sub-keys (UnMath:sqrt) through the family base.
  for (const [op, n] of Object.entries(hist)) perLed += n * costFor(DEFAULT_COSTS, op, 8);
  return DEFAULT_FIXED.update_fixed + ledCount * (DEFAULT_FIXED.shade_fixed + perLed);
}

void OPCODE_NAMES;
