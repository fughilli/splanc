/**
 * M6 decode stage: turn each track's per-frame COLOR history into an LED id
 * once per completed cycle, and emit `DetectionRecord`s (§7.4).
 *
 * The hue carrier keeps every LED lit every frame — the code is entirely in
 * color, so tracks never lose their blobs (the reason the old intensity
 * carrier was removed). Frame times are mapped onto the pattern clock via
 * the synced server clock (§8.2), then corrected by a **self-clocking
 * alignment** estimated from the data itself (§8.1): the ALL_OFF delimiter
 * renders saturated GREEN, so the decoder scans for the intra-cycle shift
 * that best concentrates the global green-blob census in that window. This
 * absorbs constant camera→rAF latency and residual clock-sync error, which
 * would otherwise smear every symbol window.
 *
 * Per cycle and per track: samples are bucketed into the cycle's frame
 * windows by CENTRALITY weight (near-transition samples barely vote — see
 * windowGuardFrac), the mean window color is normalized by the track's own
 * ALL_ON (white) window — cancelling white balance / color correction
 * exactly, and making static-hue clutter read neutral (failing the green
 * sync) — and each data window is classified to the NEAREST palette symbol.
 * The per-window margin is the normalized gap between the best and
 * runner-up palette match; a rolling margin EMA is exported as the chroma
 * SNR signal the symbol-alphabet negotiation keys on. Symbols Gray-decode
 * to an id through the SEC-DED FEC (codewords carry id+1 — see
 * code/gray.ts). One DetectionRecord per (track, cycle), anchored at the
 * track's measured position during the ALL_ON frame.
 */

import type { CodeParams, DetectionRecord } from "@ledmapper/protocol";
import {
  dataFrames,
  decodeCycleSymbols,
  FRAME_ALL_OFF,
  FRAME_ALL_ON,
  SYMBOL_COLORS,
  symbolAt,
} from "../code/gray";
import { cycleIndexAt, cycleMs, frameFractionAt, frameIndexAt } from "../code/timing";
import { ChannelQuality } from "./channelQuality";
import type { Track, TrackSample } from "./tracker";

export interface DecoderOptions {
  /**
   * Fraction of each symbol window with ZERO weight at BOTH edges
   * (transition guard). Above it, sample weight ramps with distance from
   * the edge. Keep below one camera-frame interval / bitPeriod (≈0.33 at
   * 30 fps, 100 ms windows) or windows can end up with no weighted samples.
   */
  windowGuardFrac?: number;
  /** Max data windows with no usable sample before the cycle is discarded. */
  maxMissingWindows?: number;
  /** EMA factor for the alignment-shift estimate. */
  alignBlend?: number;
  /** Alignment search resolution as a fraction of the window period. */
  alignStepFrac?: number;
  /**
   * Reject decodes whose worst window margin is below this. Marginal cycles
   * are exactly what washed-out chroma and reflections produce in bulk —
   * feeding them to the solver poisons it.
   */
  minConfidence?: number;
  /**
   * Minimum matched samples (weighted-in) across the cycle's windows for a
   * cycle to count. Margin measures agreement, not EVIDENCE: one sample per
   * window decodes with margin 1.0, which is how sparse noise chains
   * stitched by the coasting tracker forge clean codewords.
   */
  minOnSamples?: number;
  /**
   * A track's id is only trusted (labelled, recorded) once this many of its
   * consecutive decodes agree; a disagreeing decode revokes the label until
   * the new id is confirmed in turn. A tracker swap onto a neighbour, or a
   * one-off misread, otherwise stamps a wrong id on a position — and in the
   * dense VIO mode on every frame until the next cycle. 1 = trust the first.
   */
  confirmCycles?: number;
  /** Where confirmed decodes report their per-window hue errors (shared
   * across pipeline rebuilds: the estimate doesn't depend on the alphabet). */
  quality?: ChannelQuality;
}

export interface DecodeStats {
  cyclesCompleted: number;
  recordsEmitted: number;
  /** Distinct LED ids ever decoded. */
  uniqueIds: Set<number>;
  /** Current alignment shift estimate, ms. */
  alignShiftMs: number;
  /** Cycles rejected: bad sync delimiter (white ref / green window). */
  rejectedSync: number;
  /** Cycles rejected: too many empty windows. */
  rejectedGaps: number;
  /** Cycles rejected: decoded id out of range. */
  rejectedRange: number;
  /** Cycles rejected: SEC-DED detected an uncorrectable (double) error. */
  rejectedFec: number;
  /** Cycles where SEC-DED corrected a single misread bit. */
  correctedCycles: number;
  /** Cycles rejected: confidence below minConfidence. */
  rejectedLowConf: number;
  /** Cycles rejected: too few samples backing the decoded word. */
  rejectedSupport: number;
  /** Records rejected: no track sample near the anchor's exposure time, so
   * the pose pairing would carry motion × latency bias (frame-entry tracks). */
  rejectedPoseGap: number;
  /** Records dropped: another track decoded the same id this cycle, brighter. */
  rejectedDuplicate: number;
  /** Decodes held back: the track's id not yet confirmed (confirmCycles). */
  rejectedUnconfirmed: number;
  /**
   * Accepted decodes that CHANGED an already-labeled track's id. One physical
   * blob can only be one LED, so every flip means one of the two decodes was
   * wrong (or the tracker swapped blobs) — the ground-truth-free decoded-ID
   * error signal the mapping-link telemetry records (cv/linkTelemetry.ts).
   */
  idFlips: number;
  /**
   * EMA of per-cycle worst-window symbol margins over sync-valid cycles
   * (including ones later rejected for low confidence) — the measured
   * chroma SNR. The symbol-alphabet renegotiation reads this: chronically
   * low margins downgrade 4 → 2 symbols; high margins in a bright scene
   * upgrade. Null until the first sync-valid cycle.
   */
  marginEma: number | null;
  /** Staggered codes (hue code v2 phase 2; 0 under v1): per-track cycles
   * whose pilot was found. */
  pilotCycles: number;
  /** Staggered: a track lit through a whole cycle with no pilot found. */
  delimiterMisses: number;
  /** Staggered: FEC-valid decodes whose pilot phase disagreed with φ(id) + k
   * (hops, false delimiters). */
  phaseRejects: number;
  /** Staggered: valid decodes held back while the whole-frame latency k was
   * still unlocked. */
  rejectedPhaseUnlocked: number;
  /** Staggered: the locked whole-frame latency k (null until locked / v1). */
  phaseK: number | null;
}

/** A fresh, all-zero {@link DecodeStats}. */
export function newDecodeStats(): DecodeStats {
  return {
    cyclesCompleted: 0,
    recordsEmitted: 0,
    uniqueIds: new Set<number>(),
    alignShiftMs: 0,
    rejectedSync: 0,
    rejectedGaps: 0,
    rejectedRange: 0,
    rejectedFec: 0,
    correctedCycles: 0,
    rejectedLowConf: 0,
    rejectedSupport: 0,
    rejectedPoseGap: 0,
    rejectedDuplicate: 0,
    rejectedUnconfirmed: 0,
    idFlips: 0,
    marginEma: null,
    pilotCycles: 0,
    delimiterMisses: 0,
    phaseRejects: 0,
    rejectedPhaseUnlocked: 0,
    phaseK: null,
  };
}

/** What the pipeline drives: the v1 {@link Decoder} or the staggered one
 * (./staggerDecoder.ts), chosen by `CodeParams.syncPattern`. */
export interface CodeDecoder {
  readonly stats: DecodeStats;
  readonly quality: ChannelQuality;
  /** Feed one frame (after tracker.step); returns the records it decoded. */
  step(tracks: readonly Track[], tLocalMs: number, chromaSyncCount: number): DetectionRecord[];
  readonly lastCycle: number | null;
  cycleStartServerMs(cycleIndex: number): number;
  /** Track samples older than this (server ms) are no longer needed. */
  pruneCutoffServerMs(): number | null;
  /** Camera -> display latency (ms) once the decoder has locked it, else null. */
  readonly latencyMs?: number | null;
  /**
   * Start already locked on a latency measured by the decoder this one
   * replaces (a configure rebuilds the pipeline; the latency is the camera's,
   * not the code's). Decodes then emit from the first confirmed cycle instead
   * of first re-aligning and re-collecting phase votes.
   */
  seedLatency?(latencyMs: number): void;
}

interface GlobalSample {
  tServerMs: number;
  greenCount: number;
}

/** Cap on records a track holds while its id awaits confirmation. */
export const MAX_HELD = 64;

/** EMA factor for the margin statistic (~10 cycles of memory). */
const MARGIN_EMA_BLEND = 0.2;

export class Decoder implements CodeDecoder {
  private readonly guard: number;
  private readonly maxMissing: number;
  private readonly alignBlend: number;
  private readonly alignStep: number;
  private readonly minConfidence: number;
  private readonly minOnSamples: number;
  private readonly confirmCycles: number;
  readonly quality: ChannelQuality;
  private readonly nDataFrames: number;

  private lastCompletedCycle: number | null = null;
  private globalSamples: GlobalSample[] = [];
  private alignShift = 0;
  private alignInitialized = false;

  readonly stats: DecodeStats = newDecodeStats();

  constructor(
    private readonly params: CodeParams,
    private readonly epochMs: number,
    private readonly toServerTime: (tLocalMs: number) => number,
    opts: DecoderOptions = {},
  ) {
    this.guard = opts.windowGuardFrac ?? 0.15;
    this.maxMissing = opts.maxMissingWindows ?? 0;
    this.alignBlend = opts.alignBlend ?? 0.3;
    this.alignStep = (opts.alignStepFrac ?? 0.1) * params.bitPeriodMs;
    this.minConfidence = opts.minConfidence ?? 0.4;
    this.minOnSamples = opts.minOnSamples ?? 3;
    this.confirmCycles = Math.max(1, opts.confirmCycles ?? 2);
    this.quality = opts.quality ?? new ChannelQuality();
    this.nDataFrames = dataFrames(params);
  }

  /**
   * Feed one frame's global result (after tracker.step) and decode any cycle
   * that has just completed. Returns the records decoded from that cycle.
   *
   * `chromaSyncCount`: how many of this frame's blobs are saturated GREEN —
   * the delimiter signal the self-clocking alignment keys on.
   */
  step(tracks: readonly Track[], tLocalMs: number, chromaSyncCount: number): DetectionRecord[] {
    const tServer = this.toServerTime(tLocalMs);
    this.globalSamples.push({ tServerMs: tServer, greenCount: chromaSyncCount });

    const cycle = cycleIndexAt(tServer - this.alignShift, this.epochMs, this.params);
    if (this.lastCompletedCycle === null) {
      // First frame: start collecting from the NEXT cycle boundary; the
      // current cycle is partial.
      this.lastCompletedCycle = cycle;
      return [];
    }
    if (cycle <= this.lastCompletedCycle) return [];

    // Cycle(s) up to `cycle - 1` are complete. Decode the most recent
    // complete one (skipping any missed entirely due to a stall).
    const target = cycle - 1;
    this.lastCompletedCycle = cycle;

    this.updateAlignment();

    // Decode every track, then keep at most ONE record per LED id for this
    // cycle: the physical LED and any reflection of it blink the same code,
    // so same-id collisions are expected in shiny scenes — the direct
    // sighting is (almost always) the brightest. Without this, reflections
    // outvote the real LED in the solver.
    const bestById = new Map<number, { rec: DetectionRecord; intensity: number; released: DetectionRecord[] }>();
    let decoded = 0;
    for (const track of tracks) {
      const hit = this.decodeTrackCycle(track, target);
      if (hit === null) continue;
      decoded++;
      const prev = bestById.get(hit.rec.ledId);
      if (
        prev === undefined ||
        hit.intensity > prev.intensity ||
        (hit.intensity === prev.intensity && hit.rec.confidence > prev.rec.confidence)
      ) {
        bestById.set(hit.rec.ledId, hit);
      }
    }
    const records: DetectionRecord[] = [...bestById.values()].map((h) => h.rec);
    this.stats.rejectedDuplicate += decoded - records.length;
    // The winners' held (pre-confirmation) records go out with them.
    for (const h of bestById.values()) records.push(...h.released);
    this.stats.cyclesCompleted++;
    this.stats.recordsEmitted += records.length;
    this.stats.alignShiftMs = this.alignShift;

    // Keep global samples for ~2 cycles for the alignment estimator.
    const keepAfter = tServer - 2 * cycleMs(this.params);
    let firstKept = 0;
    while (firstKept < this.globalSamples.length && this.globalSamples[firstKept]!.tServerMs < keepAfter) firstKept++;
    if (firstKept > 0) this.globalSamples.splice(0, firstKept);

    return records;
  }

  /** Server-time (aligned) helper for pruning: start of the given cycle. */
  cycleStartServerMs(cycleIndex: number): number {
    return this.epochMs + this.alignShift + cycleIndex * cycleMs(this.params);
  }

  get lastCycle(): number | null {
    return this.lastCompletedCycle;
  }

  /** The start of the cycle before the last completed one (what the pipeline
   * has always pruned at). */
  pruneCutoffServerMs(): number | null {
    const last = this.lastCompletedCycle;
    return last === null ? null : this.cycleStartServerMs(last - 1);
  }

  // -- internals ----------------------------------------------------------

  /**
   * Self-clocking alignment (§8.1): find the shift that concentrates the
   * global green census in the ALL_OFF window (and out of ALL_ON, which is
   * white).
   */
  private updateAlignment(): void {
    const p = this.params;
    const cyc = cycleMs(p);
    // Estimating from less than ~1.5 cycles of data is worse than not
    // estimating: with a fraction of a cycle observed, the score plateau is
    // enormous and its center can land bit-periods away from the truth — an
    // error the EMA then takes several cycles to walk back, rejecting every
    // decode in the meantime. Until then alignShift stays 0.
    const nSamples = this.globalSamples.length;
    if (nSamples < p.cycleFrames) return;
    const span =
      this.globalSamples[nSamples - 1]!.tServerMs - this.globalSamples[0]!.tServerMs;
    if (span < 1.5 * cyc) return;
    const half = cyc / 2;
    const scores: number[] = [];
    for (let shift = -half; shift < half; shift += this.alignStep) {
      let offSum = 0;
      let offN = 0;
      let onSum = 0;
      let onN = 0;
      for (const s of this.globalSamples) {
        const idx = frameIndexAt(s.tServerMs - shift, this.epochMs, p);
        const frac = frameFractionAt(s.tServerMs - shift, this.epochMs, p);
        if (frac < this.guard || frac > 1 - this.guard) continue;
        if (idx === FRAME_ALL_OFF) {
          offSum += s.greenCount;
          offN++;
        } else if (idx === FRAME_ALL_ON) {
          onSum += s.greenCount;
          onN++;
        }
      }
      // The delimiter signal: green census maximal in ALL_OFF, near-zero in
      // the white ALL_ON window right before it.
      const contrast = onN === 0 || offN === 0 ? null : offSum / offN - onSum / onN;
      scores.push(contrast === null ? -Infinity : contrast);
    }
    const bestScore = Math.max(...scores);
    if (!Number.isFinite(bestScore) || bestScore <= 0) return; // no delimiter signal yet

    // The score is plateau-shaped (sparse samples: many shifts classify every
    // sample identically), so take the CENTER of the best plateau, not its
    // first index — centering maximizes guard margin against jitter. The
    // plateau can wrap around ±cycle/2; unwrap by scanning a doubled array.
    const n = scores.length;
    const isTop = (i: number) => scores[i % n]! >= bestScore - 1e-9;
    let runStart = 0;
    let bestRunStart = 0;
    let bestRunLen = 0;
    let runLen = 0;
    for (let i = 0; i < 2 * n; i++) {
      if (isTop(i)) {
        if (runLen === 0) runStart = i;
        runLen++;
        if (runLen > bestRunLen && runLen <= n) {
          bestRunLen = runLen;
          bestRunStart = runStart;
        }
      } else {
        runLen = 0;
      }
    }
    const centerIdx = bestRunStart + (bestRunLen - 1) / 2;
    let bestShift = -half + centerIdx * this.alignStep;
    if (bestShift >= half) bestShift -= cyc;
    if (!this.alignInitialized) {
      this.alignShift = bestShift;
      this.alignInitialized = true;
    } else {
      // Blend circularly-nearest estimate to avoid ±cycle/2 wraparound jumps.
      let delta = bestShift - this.alignShift;
      if (delta > half) delta -= cyc;
      if (delta < -half) delta += cyc;
      this.alignShift += this.alignBlend * delta;
    }
  }

  private decodeTrackCycle(
    track: Track,
    cycleIndex: number,
  ): { rec: DetectionRecord; intensity: number; released: DetectionRecord[] } | null {
    const p = this.params;

    // Bucket this cycle's samples into frame windows with centrality
    // weighting: weight ramps from 0 at the guard edge to max at the window
    // center, so near-transition samples barely vote but never starve a
    // window that has any mid-window sample.
    const windowOnW: number[] = new Array(p.cycleFrames).fill(0);
    const windowOnN: number[] = new Array(p.cycleFrames).fill(0);
    const windowR: number[] = new Array(p.cycleFrames).fill(0);
    const windowG: number[] = new Array(p.cycleFrames).fill(0);
    const windowB: number[] = new Array(p.cycleFrames).fill(0);
    let anchorSample: TrackSample | null = null;
    let anchorDist = Infinity;

    for (const s of track.samples) {
      const tAligned = this.toServerTime(s.tCaptureMs) - this.alignShift;
      if (cycleIndexAt(tAligned, this.epochMs, p) !== cycleIndex) continue;
      const frac = frameFractionAt(tAligned, this.epochMs, p);
      const w = Math.min(frac, 1 - frac) - this.guard;
      if (w <= 0) continue;
      const idx = frameIndexAt(tAligned, this.epochMs, p);
      if (s.on) {
        windowOnW[idx]! += w;
        windowOnN[idx]!++;
        windowR[idx]! += w * s.r;
        windowG[idx]! += w * s.g;
        windowB[idx]! += w * s.b;
      }
      // Anchor the record at the sample nearest the ALL_ON window center.
      if (idx === FRAME_ALL_ON && s.on) {
        const d = Math.abs(frac - 0.5);
        if (d < anchorDist) {
          anchorDist = d;
          anchorSample = s;
        }
      }
    }

    // The track's own ALL_ON (white) window is the color reference:
    // channel-wise division cancels white balance / color correction
    // exactly, and a static-hue blob (lamp, reflection) normalizes to
    // neutral in every window — failing the green sync below.
    if (windowOnW[FRAME_ALL_ON] === 0) {
      this.stats.rejectedGaps++;
      return null;
    }
    const refW = windowOnW[FRAME_ALL_ON]!;
    const wr = windowR[FRAME_ALL_ON]! / refW;
    const wg = windowG[FRAME_ALL_ON]! / refW;
    const wb = windowB[FRAME_ALL_ON]! / refW;
    if (Math.min(wr, wg, wb) < 0.02) {
      this.stats.rejectedSync++; // reference too dark/colored to normalize
      return null;
    }

    const palette = SYMBOL_COLORS[p.symbols]!;
    // Normalize margins so a PERFECT symbol read scores 1.0 whatever the
    // alphabet: the best-vs-runner-up similarity gap is at most
    // minPairDist/3 (L1 distance between the two closest palette targets).
    const minPairDist = p.symbols === 2 ? 2 : 1;

    let missing = 0;
    let minMargin = 1;
    const symbols: number[] = new Array(this.nDataFrames).fill(0);
    const seen: ([number, number, number] | null)[] = new Array(this.nDataFrames).fill(null);
    for (let k = 1; k < p.cycleFrames; k++) {
      if (windowOnW[k] === 0) {
        missing++;
        continue;
      }
      const rr = windowR[k]! / windowOnW[k]! / wr;
      const gg = windowG[k]! / windowOnW[k]! / wg;
      const bb = windowB[k]! / windowOnW[k]! / wb;
      const mx = Math.max(rr, gg, bb, 1e-6);
      if (k === FRAME_ALL_OFF) {
        // Chroma sync: the delimiter window must read GREEN.
        const gScore = (gg - (rr + bb) / 2) / mx;
        if (gScore < 0.25) {
          this.stats.rejectedSync++;
          return null;
        }
        minMargin = Math.min(minMargin, gScore);
      } else {
        // Nearest-palette symbol classification on the normalized color.
        const o: [number, number, number] = [rr / mx, gg / mx, bb / mx];
        let best = -Infinity;
        let second = -Infinity;
        let bestSym = 0;
        for (let v = 0; v < palette.length; v++) {
          const t = palette[v]!;
          const sim =
            1 -
            (Math.abs(o[0] - t[0]) + Math.abs(o[1] - t[1]) + Math.abs(o[2] - t[2])) / 3;
          if (sim > best) {
            second = best;
            best = sim;
            bestSym = v;
          } else if (sim > second) {
            second = sim;
          }
        }
        symbols[k - 2] = bestSym;
        seen[k - 2] = o;
        const margin = ((best - second) * 3) / minPairDist;
        minMargin = Math.min(minMargin, margin);
      }
    }
    if (missing > this.maxMissing) {
      this.stats.rejectedGaps++;
      return null;
    }
    if (anchorSample === null) return null;

    // Chroma-SNR telemetry: every sync-valid cycle's worst margin feeds the
    // EMA the symbol-alphabet renegotiation reads — including cycles the
    // confidence gate is about to reject (those ARE the low-SNR signal).
    this.stats.marginEma =
      this.stats.marginEma === null
        ? minMargin
        : this.stats.marginEma + MARGIN_EMA_BLEND * (minMargin - this.stats.marginEma);

    const dec = decodeCycleSymbols(symbols, p);
    if (dec.id === null) {
      if (dec.uncorrectable) this.stats.rejectedFec++;
      else this.stats.rejectedRange++;
      this.quality.noteCycle(false);
      return null;
    }
    const ledId = dec.id;
    // A corrected cycle means one window was decisively WRONG — the d=4 code
    // vouches for the fix (unless ≥3 bits lied), so the record stands;
    // count it so on-device sessions expose their real window-error rate.
    if (dec.corrected) this.stats.correctedCycles++;

    const confidence = Math.max(0, Math.min(1, minMargin));
    if (confidence < this.minConfidence) {
      this.stats.rejectedLowConf++;
      this.quality.noteCycle(false);
      return null;
    }

    // Evidence gate: margin says the windows AGREE, support says how many
    // real sightings back the decode. One-sample windows decode with margin
    // 1.0, which is how noise chains forge codewords. Every window is lit
    // under the hue carrier, so count all matched samples.
    let support = 0;
    for (let k = 0; k < p.cycleFrames; k++) support += windowOnN[k]!;
    if (support < this.minOnSamples) {
      this.stats.rejectedSupport++;
      return null;
    }
    this.quality.noteCycle(true);

    // Confirmation: consecutive agreeing decodes of THIS track. A
    // disagreement revokes the current label at once (one of the two decodes
    // is wrong, or the tracker swapped blobs) — better no records for a cycle
    // than a neighbour's position under this id.
    // Records decoded while the id is pending are HELD, not dropped: they are
    // released with the confirming decode, or discarded if it disagrees.
    if (track.pendingId === ledId) track.pendingCount++;
    else {
      track.pendingId = ledId;
      track.pendingCount = 1;
      track.held.length = 0;
      track.heldDense.length = 0;
    }
    if (track.ledId !== null && track.ledId !== ledId) {
      this.stats.idFlips++;
      track.ledId = null;
    }
    const confirmed = track.pendingCount >= this.confirmCycles;
    if (confirmed) {
      // Channel measurement: the id is trusted, so the symbol each window
      // carried is known — compare what was read against what was sent.
      for (let d = 0; d < this.nDataFrames; d++) {
        const o = seen[d];
        if (o != null) this.quality.add(o, symbolAt(ledId, d, p), symbols[d]!, p.symbols);
      }
      this.stats.uniqueIds.add(ledId);
      // Label the track for live UI feedback (id overlays in the camera view).
      track.ledId = ledId;
      track.ledConfidence = confidence;
    }

    // LATENCY-CORRECTED pose pairing: the anchor's pixels were EXPOSED
    // ~alignShift ms before the frame that delivered them (alignShift is the
    // self-clocked camera→display latency estimate — the same shift that
    // aligns the code windows). Pairing them with that frame's pose biases
    // every record by camera-motion × latency (~60 px at 0.3 m/s sweep,
    // fatal for partial-visibility sweeps); instead take the pose from the
    // track sample nearest the exposure time.
    let meta = anchorSample.meta;
    if (this.alignInitialized && this.alignShift > 0) {
      const tExposure = anchorSample.tCaptureMs - this.alignShift;
      let best = Infinity;
      for (const s of track.samples) {
        const d = Math.abs(s.tCaptureMs - tExposure);
        if (d < best) {
          best = d;
          meta = s.meta;
        }
      }
      // A track that entered the frame this cycle has no sample near the
      // exposure time — its pose pairing would be biased by motion × latency
      // no matter which sample we take. Skip; it decodes next cycle mature.
      if (best > 40) {
        this.stats.rejectedPoseGap++;
        return null;
      }
    }
    const rec: DetectionRecord = {
      ledId,
      tCaptureMs: anchorSample.tCaptureMs,
      u: anchorSample.u,
      v: anchorSample.v,
      imgW: meta.imgW,
      imgH: meta.imgH,
      K: meta.K,
      pose: meta.pose,
      confidence,
    };
    if (!confirmed) {
      this.stats.rejectedUnconfirmed++;
      if (track.held.length < MAX_HELD) track.held.push(rec);
      return null;
    }
    const released = track.held.splice(0);
    return { rec, intensity: anchorSample.intensity, released };
  }
}
