/**
 * Effects runtime — browser seam (docs/design/effects-runtime.md,
 * effects-compiler.md). Loads the compiler wasm (//fx_compiler:fx_compiler_web,
 * served at /fx-compiler) and the VM wasm (//firmware/fx_vm:fx_vm_web, at
 * /fx-vm), and wraps them:
 *   - compileScript(src) → { ok, bytecode, uniforms, diagnostics }
 *   - FxPreview: runs the EXACT firmware VM over a map's LED positions each
 *     tick → flat RGB, fed to MapView.setLedColors() for an offline preview.
 * Running the same VM as the device means the preview can't drift. Mirrors the
 * pulse-wasm loading pattern in effects/sim.ts.
 */

import { assetUrl } from "../assetBase";
import type { ReplayVm } from "./fxDebug";
import { createRetryingLoader, retryUrl } from "./wasmLoad";

export type FxUiKind =
  // A scalar, or a RANGED vector (vec2..vec4 with a declared range: one slider
  // per component; min/max may be negative). An unranged vec3/vec4 is "color".
  | { kind: "slider"; min: number; max: number; step: number }
  | { kind: "color" }
  | { kind: "toggle" }
  | { kind: "dropdown"; options: string[] }
  // mat3 / mat4 (width 9 / 16), column-major as in GLSL.
  | { kind: "matrix"; min: number; max: number }
  // `: vector` on a vec2/vec3 (D-541 PR 4, .fxb format 2): an XY pad (+ z
  // slider). min/max is the envelope; per-component `mins`/`maxs` may refine it.
  | { kind: "vector"; min: number; max: number; step: number }
  // `: direction` on a vec2/vec3: a unit vector (angle dial / sphere).
  | { kind: "direction" }
  // `: transform2d` on a mat3 (D-541 PR 10, D-556, .fxb format 2): a 2D
  // homogeneous affine (translation in column 2). A plain mat3 (`matrix`) is a
  // 3D rotation / linear transform; a mat4 a full 3D transform.
  | { kind: "transform2d"; min: number; max: number };

export interface FxUniform {
  name: string;
  slot: number;
  width: number;
  ui: FxUiKind;
  default: number[];
  /** Declared range (newer compilers; for a per-component vector range, the
   * envelope of `mins`/`maxs`). */
  min?: number | undefined;
  max?: number | undefined;
  /** Per-component range of a vector declared `vecN(lo..) .. vecN(hi..)`. */
  mins?: number[] | undefined;
  maxs?: number[] | undefined;
  unit?: string | undefined;
  doc?: string | undefined;
}

export interface FxDiagnostic {
  line: number;
  col: number;
  msg: string;
}

/** A named VM slot range (the compiler's FX-debugger symbol table). */
export interface FxSymbol {
  name: string;
  kind: "state" | "local" | "param" | "buffer";
  /** The function of a local / param ("" for state). */
  func: string;
  slot: number;
  width: number;
}

export interface FxCompiled {
  ok: boolean;
  bytecode: Uint8Array;
  uniforms: FxUniform[];
  diagnostics: FxDiagnostic[];
  /** Non-fatal lints (e.g. a rate uniform multiplying `time` in a phase); each
   * msg starts "warning: ". Undefined from compiler bundles that predate them. */
  warnings?: FxDiagnostic[] | undefined;
  /** Absent from compiler builds that predate the FX debugger. */
  symbols?: FxSymbol[];
  /** The LED group queries the effect makes (docs/design/led-groups.md), one
   * per import slot; absent from compiler builds that predate groups. */
  imports?: FxImport[];
  /** Set (to the load error) when the compile failed because the compiler bundle
   * itself could not be downloaded — a network problem being retried
   * (src/fx/wasmLoad.ts), not an error in the source. */
  compilerUnavailable?: string;
}

/** One LED group query of a compiled effect (a `.fxb` format-6 import). */
export interface FxImport {
  slot: number;
  /** "in_group" | "group_index" | "group_count" | "group_t" | "group_child_t". */
  fn: string;
  /** The group path, e.g. "tips.tip3". */
  group: string;
  /** 0 = per-LED, 1 = per-fixture constant. */
  class: number;
  /** 0 = bool, 1 = int, 2 = unit (0..1). */
  ret: number;
  /** `fn:group`. */
  sym: string;
}

/** A fixture's group module for one compiled effect (fx_compiler `group_module`). */
export interface FxGroupModule {
  ok: boolean;
  /** The `.fxm` bytes (empty when no query resolves: the effect runs its defaults). */
  fxm: Uint8Array;
  /** The generator report: per-slot encoding/state, missing paths, warnings; or
   * `{error}` when the inputs are bad. */
  report: {
    error?: string;
    module_hash?: number;
    import_hash?: number;
    fxm_bytes?: number;
    slots?: Array<{ slot: number; sym: string; state: string; encoding: string; bytes: number; lane_bits: number }>;
    missing?: string[];
    warnings?: string[];
  };
}

/** A fixture's LED groups in the shape the compiler reads (LedGroups). */
export interface FxGroups {
  map_id: string;
  groups: Array<{ path: string; ranges: number[]; color?: number }>;
}

/** What linking a group module into the preview did (fx_vm `LinkReport`). */
export interface FxLinkReport {
  /** 0 none (no queries), 1 ok, 2 partial, 3 no module (defaults). */
  state: number;
  consts?: number;
  lanes?: number;
  live?: number;
  empty?: number;
  bytes?: number;
  module_ok?: boolean;
}

interface CompilerResult {
  readonly ok: boolean;
  readonly bytecode: Uint8Array;
  readonly manifest: string;
  readonly diagnostics: string;
  /** JSON warnings (absent in compiler bundles that predate them). */
  readonly warnings?: string;
  readonly symbols?: string;
  /** JSON FxImport[] (absent in compiler bundles that predate LED groups). */
  readonly imports?: string;
}
interface GroupModuleResultWasm {
  readonly ok: boolean;
  readonly fxm: Uint8Array;
  readonly report: string;
}
interface CompilerModule {
  default(wasm: string): Promise<unknown>;
  fx_compile(src: string): CompilerResult;
  /** Compile with the variance pass (per-frame hoisting + per-LED memo) off.
   * Optional: older compiler bundles lack it. */
  fx_compile_no_memo?(src: string): CompilerResult;
  /** Compile for a target's slot arrays (absent from compilers before .fxb format 3). */
  fx_compile_for?(src: string, stateSlots: number, uniformSlots: number): CompilerResult;
  /** LED groups (absent from compilers before .fxb format 6). */
  fx_group_module?(coreFxb: Uint8Array, groupsJson: string, ledCount: number, groupsHash: number, maxBytes: number): GroupModuleResultWasm;
  fx_imports?(fxb: Uint8Array): string;
}
interface FxPreviewWasm {
  set_uniform(slot: number, vals: Float32Array): void;
  set_topology(seg: Int32Array, s: Float32Array, branch: Uint8Array, dist: Float32Array): void;
  set_graph(segLen: Float32Array, segA: Int32Array, segB: Int32Array): void;
  set_texture(texIndex: number, width: number, height: number, rgba: Uint8Array, ledCount: number): void;
  update(time: number, dt: number, frame: number, ledCount: number): void;
  shade_all(positions: Float32Array): Uint8Array;
  /** LED groups (absent from VM builds before .fxb format 6). */
  link_module?(fxm: Uint8Array, ledCount: number, groupsHash: number): string;
  clear_link?(): void;
  // The Watch VM's accessors (D-541); absent from VM builds that predate them.
  state?(): Uint32Array;
  set_state?(words: Uint32Array): void;
  arena?(): Uint8Array;
  set_arena?(bytes: Uint8Array): void;
  /** Absent from VM builds before Show Mode's shared preview clock. */
  seek?(ticks: number): void;
  /** As {@link seek}. */
  set_room?(positions: Float32Array, pose: Float32Array, bounds: Float32Array): void;
  buffer?(id: number, ledCount: number): Uint8Array;
  free(): void;
}
interface VmModule {
  default(wasm: string): Promise<unknown>;
  FxPreview: new (fxb: Uint8Array) => FxPreviewWasm;
  // The FX debugger's host replay (fxDebug.ts ReplayVm).
  FxReplay?: ReplayVm["FxReplay"];
  fx_blend_rgb8?: ReplayVm["fx_blend_rgb8"];
}

// Modules a host installed (installFxModules); otherwise the retrying loaders below.
let compilerMod: Promise<CompilerModule> | null = null;
let vmMod: Promise<VmModule> | null = null;

/** The wasm-bindgen modules after their init (the shapes {@link compileScript} and
 * {@link FxPreview} call into). */
export interface FxModules {
  compiler?: Pick<CompilerModule, "fx_compile">;
  vm?: Pick<VmModule, "FxPreview" | "FxReplay" | "fx_blend_rgb8">;
}

/**
 * Supply already-initialized compiler / VM modules instead of fetching them from
 * the deploy root — for hosts with no document to resolve asset URLs against
 * (the Node MCP bridge, //agent, which loads the same wasm packages from its
 * bundle's compiler/ and simulator/ directories). Call before the first
 * {@link compileScript} / {@link FxPreview.create}.
 */
export function installFxModules(m: FxModules): void {
  if (m.compiler) compilerMod = Promise.resolve(m.compiler as CompilerModule);
  if (m.vm) vmMod = Promise.resolve(m.vm as VmModule);
}

// Vite serves workers away from the app's deploy root. The worker host passes
// the page's root so both WASM bundles resolve correctly on subpath installs.
let workerAssetRoot: string | undefined;

export function setFxAssetRoot(root: string): void {
  workerAssetRoot = root;
}

function fxAssetUrl(path: string): string {
  return workerAssetRoot ? new URL(path, workerAssetRoot).href : assetUrl(path);
}

// Retrying, cache-busting loads (wasmLoad.ts): a transient download failure is
// retried with a fresh URL instead of poisoning the module map for the session.
const compilerLoader = createRetryingLoader<CompilerModule>({
  load: async (attempt) => {
    const base = fxAssetUrl("fx-compiler");
    const mod = (await import(/* @vite-ignore */ retryUrl(`${base}/fx_compiler_wasm_pkg.js`, attempt))) as CompilerModule;
    await mod.default(retryUrl(`${base}/fx_compiler_wasm_pkg_bg.wasm`, attempt));
    return mod;
  },
});
const vmLoader = createRetryingLoader<VmModule>({
  load: async (attempt) => {
    const base = fxAssetUrl("fx-vm");
    const mod = (await import(/* @vite-ignore */ retryUrl(`${base}/fx_vm_wasm_pkg.js`, attempt))) as VmModule;
    await mod.default(retryUrl(`${base}/fx_vm_wasm_pkg_bg.wasm`, attempt));
    return mod;
  },
});

function loadCompiler(): Promise<CompilerModule> {
  return compilerMod ?? compilerLoader.get();
}

function loadVm(): Promise<VmModule> {
  return vmMod ?? vmLoader.get();
}

/** Start both downloads without waiting for one to instantiate first. */
export async function warmFxRuntime(): Promise<void> {
  await Promise.all([loadCompiler(), loadVm()]);
}

/** The VM wasm's FX-debugger replay surface (fxDebug.ts), from the same module
 * as the preview. Throws on a VM build that predates it. */
export async function loadReplayVm(): Promise<ReplayVm> {
  const mod = await loadVm();
  if (!mod.FxReplay || !mod.fx_blend_rgb8) throw new Error("this VM build has no FX debugger replay");
  return { FxReplay: mod.FxReplay, fx_blend_rgb8: mod.fx_blend_rgb8 };
}

/** Compile GLSL-ish effect source to `.fxb` bytecode + a uniform manifest. */
export interface CompileScriptOptions {
  /** Run the variance pass (hoisting + per-LED memoization). Default true; the
   * calibration micro-benchmarks turn it off so they measure the raw ops (a
   * memoized chain would measure a cache load). */
  memo?: boolean;
  /** The target player's slot arrays ({@link FX_WIDE_LIMITS} for a player whose
   * features include "fx_wide"); default the C6's 128 / 128. */
  limits?: FxLimits;
}

/** A target VM's state / uniform slot counts (fx_compiler `Limits`). */
export interface FxLimits {
  stateSlots: number;
  uniformSlots: number;
}

/** The P4 / host player / preview VM: 512 of each, `.fxb` format 3 past 255. */
export const FX_WIDE_LIMITS: FxLimits = { stateSlots: 512, uniformSlots: 512 };

/** A player's slot limits from its advertised features (undefined: the default C6's). */
export function fxLimitsFor(features: Iterable<string>): FxLimits | undefined {
  for (const f of features) if (f === "fx_wide") return FX_WIDE_LIMITS;
  return undefined;
}

export async function compileScript(src: string, opts: CompileScriptOptions = {}): Promise<FxCompiled> {
  const mod = await loadCompiler();
  const r =
    opts.memo === false && mod.fx_compile_no_memo
      ? mod.fx_compile_no_memo(src)
      : opts.limits && mod.fx_compile_for
        ? mod.fx_compile_for(src, opts.limits.stateSlots, opts.limits.uniformSlots)
        : mod.fx_compile(src);
  const syms = r.ok ? r.symbols : undefined;
  return {
    ok: r.ok,
    bytecode: r.bytecode,
    uniforms: r.ok ? (JSON.parse(r.manifest) as FxUniform[]) : [],
    diagnostics: JSON.parse(r.diagnostics) as FxDiagnostic[],
    // undefined (not []) from a compiler bundle that predates warnings, so a
    // host can tell "no lints" from "this compiler can't lint" (agent/src/fxhost.ts).
    warnings: r.warnings === undefined ? undefined : (JSON.parse(r.warnings) as FxDiagnostic[]),
    ...(typeof syms === "string" ? { symbols: JSON.parse(syms) as FxSymbol[] } : {}),
    ...(r.ok && typeof r.imports === "string" ? { imports: JSON.parse(r.imports) as FxImport[] } : {}),
  };
}

/** The module's default size cap (docs/design/led-groups.md §4.3). */
export const GROUP_MODULE_MAX_BYTES = 4096;
/** The cap on a lamp with the wide limits (feature "fx_wide"). */
export const GROUP_MODULE_MAX_BYTES_WIDE = 16384;

/** The LED group queries in a compiled effect ([] for none, or a compiler that
 * predates groups). */
export async function fxbImports(fxb: Uint8Array): Promise<FxImport[]> {
  const mod = await loadCompiler();
  return mod.fx_imports ? (JSON.parse(mod.fx_imports(fxb)) as FxImport[]) : [];
}

/** Generate the group module of a compiled effect for a fixture's groups
 * (`null`: the fixture has none, every query reads its default). */
export async function generateGroupModule(
  coreFxb: Uint8Array,
  groups: FxGroups | null,
  ledCount: number,
  groupsHash = 0,
  maxBytes = GROUP_MODULE_MAX_BYTES,
): Promise<FxGroupModule> {
  const mod = await loadCompiler();
  if (!mod.fx_group_module) {
    return { ok: false, fxm: new Uint8Array(0), report: { error: "this compiler build has no LED groups" } };
  }
  const r = mod.fx_group_module(coreFxb, groups ? JSON.stringify(groups) : "", ledCount, groupsHash >>> 0, maxBytes);
  return { ok: r.ok, fxm: r.fxm, report: JSON.parse(r.report) as FxGroupModule["report"] };
}

/** Warnings as text for an AI's compile feedback ("" when there are none). */
export function formatWarnings(ws: readonly FxDiagnostic[]): string {
  return ws.map((w) => `line ${w.line}: ${w.msg}`).join("\n");
}

/** The message prefix of a compiler perf warning (fx_compiler
 * `PERF_WARNING_PREFIX`); every other warning is a correctness lint. */
export const PERF_WARNING_PREFIX = "warning: perf: ";

/** A compiler warning's kind: a correctness lint (e.g. a rate uniform
 * multiplying `time` inside a phase: fix it) or a perf warning (it runs, but
 * slower than it should: a float literal in fixed maths, `pow(x, 2.0)`, ...). */
export type FxWarningKind = "correctness" | "perf";

export function warningKind(w: Pick<FxDiagnostic, "msg">): FxWarningKind {
  return w.msg.startsWith(PERF_WARNING_PREFIX) ? "perf" : "correctness";
}

/** Compile warnings as feedback for the author (the AI's compile result), each
 * kind with its own framing: correctness lints "fix these", perf warnings "it
 * runs, but slower than it should". "" when there are none; else starts with a
 * newline, to append to a one-line compile summary. */
export function warningsFeedback(ws: readonly FxDiagnostic[] | undefined): string {
  const all = ws ?? [];
  const fix = all.filter((w) => warningKind(w) === "correctness");
  const perf = all.filter((w) => warningKind(w) === "perf");
  let out = "";
  if (fix.length > 0) out += `\nWarnings (fix these):\n${formatWarnings(fix)}`;
  if (perf.length > 0) out += `\nPerf warnings (it runs, but slower than it should):\n${formatWarnings(perf)}`;
  return out;
}

/** Offline preview: the exact device VM run over a map in the browser. */
/** A fixture's place in the room. */
export interface RoomPlace {
  /** Translation xyz, rotation quaternion xyzw, scale (0 = 1). */
  pose: number[];
  /** The room's box, min xyz then max xyz; absent: the fixture's own. */
  bounds?: number[] | undefined;
}

export class FxPreview {
  private constructor(private readonly inner: FxPreviewWasm) {}

  static async create(bytecode: Uint8Array): Promise<FxPreview> {
    const mod = await loadVm();
    return new FxPreview(new mod.FxPreview(bytecode));
  }

  setUniform(slot: number, vals: number[]): void {
    this.inner.set_uniform(slot, new Float32Array(vals));
  }

  /**
   * Feed per-LED topology (LED order) so `shade()` sees `led.seg`/`led.s`/
   * `led.branch` exactly as the device does. Pass the result of
   * {@link deriveLedTopology}; call again (or with empty arrays) when the map or
   * topology changes.
   */
  setTopology(topo: LedTopology): void {
    this.inner.set_topology(topo.seg, topo.s, topo.branch, topo.dist);
    this.inner.set_graph(topo.segLen, topo.segA, topo.segB);
  }

  /**
   * Write a full-resolution RGBA frame (width*height*4 bytes, row-major) into
   * texture `texIndex`'s buffer, so the offline preview shows live video input
   * without a device (FUG-39). Frames come from the editor's Video panel; the
   * dimensions must match the effect's declared `texture` (mismatches are
   * dropped). `ledCount` must match the value passed to {@link tick}.
   */
  setTexture(
    texIndex: number,
    width: number,
    height: number,
    rgba: Uint8Array,
    ledCount: number,
  ): void {
    this.inner.set_texture(texIndex, width, height, rgba, ledCount);
  }

  /** Sub-tick remainder of the dts given so far (see {@link tick}). */
  private dtCarry = 0;
  /** The VM's clock, in ticks (wrapping). */
  private ticks = 0;

  /**
   * Advance one frame (runs update()). `dt` is handed to the VM as a whole
   * number of Q16.16 ticks (2^-16 s) with the remainder carried to the next
   * frame, like the device's dt on a shared time base (time_base_frame): the
   * ticks sum to the elapsed time exactly, so `dt_fix` telescopes and a
   * `phase_step()` phase in the preview is the device's at the same elapsed time,
   * whatever the browser's frame rate (D-678). A non-positive dt passes through.
   */
  tick(time: number, dt: number, frame: number, ledCount: number): void {
    let q = dt;
    if (dt > 0 && Number.isFinite(dt)) {
      const exact = dt * 65536 + this.dtCarry;
      const ticks = Math.floor(exact);
      this.dtCarry = exact - ticks;
      this.ticks = (this.ticks + ticks) % 2 ** 32;
      q = ticks / 65536;
    }
    this.inner.update(time, q, frame, ledCount);
  }

  /** Put the effect clock at `time` seconds without running anything (a preview joining a
   * running show); the next {@link tick} carries on from there. */
  seek(time: number): void {
    const exact = time * 65536;
    const ticks = Math.floor(exact);
    this.clock = { ticks: ((ticks % 2 ** 32) + 2 ** 32) % 2 ** 32, carry: exact - ticks };
  }

  /** Exactly where the effect clock is, to come back to. */
  get clock(): { ticks: number; carry: number } {
    return { ticks: this.ticks, carry: this.dtCarry };
  }
  set clock({ ticks, carry }: { ticks: number; carry: number }) {
    this.ticks = ticks;
    this.dtCarry = carry;
    this.inner.seek?.(ticks);
  }

  /** Where the fixture is in the room (nowhere in particular: null), for led.room and
   * room.min / room.max. `positions` as for {@link shadeAll}. */
  setRoom(positions: Float32Array, room: RoomPlace | null): void {
    this.inner.set_room?.(positions, new Float32Array(room?.pose ?? []), new Float32Array(room?.bounds ?? []));
  }

  /** Shade every LED. `positions` is flat xyz (3*N); returns flat RGB (3*N). */
  shadeAll(positions: Float32Array): Uint8Array {
    return this.inner.shade_all(positions);
  }

  /** Link a group module ({@link generateGroupModule}'s `fxm`; empty = none)
   * so group queries preview as on the device. Null on a VM build without
   * LED groups (the queries then read their defaults). */
  linkModule(fxm: Uint8Array, ledCount: number, groupsHash = 0): FxLinkReport | null {
    if (!this.inner.link_module) return null;
    return JSON.parse(this.inner.link_module(fxm, ledCount, groupsHash >>> 0)) as FxLinkReport;
  }

  /** Unbind the group module: every group query reads its default. */
  clearLink(): void {
    this.inner.clear_link?.();
  }

  /** Whether this VM build has the Watch accessors below. */
  get canWatch(): boolean {
    const i = this.inner;
    return !!(i.state && i.set_state && i.arena && i.set_arena && i.buffer);
  }

  /** The state words (slots, then the flood field), raw: a read-only copy. */
  state(): Uint32Array {
    return this.inner.state?.() ?? new Uint32Array(0);
  }

  setState(words: Uint32Array): void {
    this.inner.set_state?.(words);
  }

  /** The buffer arena (a copy). */
  arena(): Uint8Array {
    return this.inner.arena?.() ?? new Uint8Array(0);
  }

  setArena(bytes: Uint8Array): void {
    this.inner.set_arena?.(bytes);
  }

  /** Buffer `id`'s bytes for `ledCount` LEDs. */
  buffer(id: number, ledCount: number): Uint8Array {
    return this.inner.buffer?.(id, ledCount) ?? new Uint8Array(0);
  }

  dispose(): void {
    this.inner.free();
  }
}

/** Per-LED topology in LED order, ready to hand to {@link FxPreview.setTopology}. */
export interface LedTopology {
  seg: Int32Array; // segment index, -1 = no association
  s: Float32Array; // normalized arclength 0..1 along the segment (from endpoint a)
  branch: Uint8Array; // 1 = within BRANCH_DIST of a junction (degree >= 3), else 0
  dist: Float32Array; // geodesic distance from the topology root, normalized 0..1
  // Topology graph (per segment, indexed like `seg`) for the graph-query
  // intrinsics: arclength + the two endpoint node ids (branch points get a
  // stable id; each free end gets its own leaf id).
  segLen: Float32Array;
  segA: Int32Array;
  segB: Int32Array;
}

/** An LED is "at a junction" within this arclength (m) of a degree>=3 endpoint. */
const FX_BRANCH_DIST_M = 0.05;

/**
 * Derive per-LED `led.seg` / `led.s` / `led.branch` from a map + its topology,
 * in LED order. This is the BROWSER MIRROR of the device's cache builder
 * (firmware/player_app/ffi.rs `fx_rebuild_topo`) — keep the two in sync so the
 * preview matches the hardware:
 *   - seg = index of the LED's segment in `topology.segments` (-1 if none)
 *   - s   = footArclength / segment.length, clamped to 0..1
 *   - branch = the LED is within FX_BRANCH_DIST_M of an endpoint whose branch
 *     point is a real junction (>=3 segments meet there)
 * Returns all-default topology (seg=-1) when there is no topology.
 */
export function deriveLedTopology(
  map: { leds: { id: number }[] },
  topology?: {
    branchPoints: { id: number }[];
    segments: { id: number; a: number; b: number; length: number }[];
    associations: { ledId: number; segmentId: number; footArclength: number }[];
  },
): LedTopology {
  const n = map.leds.length;
  const seg = new Int32Array(n).fill(-1);
  const s = new Float32Array(n);
  const branch = new Uint8Array(n);
  const dist = new Float32Array(n);
  if (!topology || topology.segments.length === 0)
    return {
      seg,
      s,
      branch,
      dist,
      segLen: new Float32Array(0),
      segA: new Int32Array(0),
      segB: new Int32Array(0),
    };

  // Branch points with degree >= 3 are true junctions (a pass-through is 2).
  const degree = new Map<number, number>();
  for (const g of topology.segments) {
    if (g.a >= 0) degree.set(g.a, (degree.get(g.a) ?? 0) + 1);
    if (g.b >= 0) degree.set(g.b, (degree.get(g.b) ?? 0) + 1);
  }
  const isJunction = (bpId: number): boolean => bpId >= 0 && (degree.get(bpId) ?? 0) >= 3;

  // Geodesic distance: build the segment graph (branch points + one synthetic
  // leaf per free end), find a far root (double Dijkstra sweep ≈ a diameter
  // endpoint), then each LED's distance is the shorter of "reach endpoint a then
  // walk footArc" vs "reach endpoint b then walk the remainder". Normalized to
  // 0..1, this is a global coordinate that sweeps the whole structure and
  // branches at junctions — what flood/pulse ride on.
  const nodeKey = (g: { id: number; a: number; b: number }, side: 0 | 1): string => {
    const bp = side === 0 ? g.a : g.b;
    return bp >= 0 ? `b${bp}` : `e${g.id}.${side}`;
  };
  const adj = new Map<string, { to: string; w: number }[]>();
  const edge = (u: string, v: string, w: number): void => {
    (adj.get(u) ?? adj.set(u, []).get(u)!).push({ to: v, w });
  };
  for (const g of topology.segments) {
    const u = nodeKey(g, 0);
    const v = nodeKey(g, 1);
    edge(u, v, g.length);
    edge(v, u, g.length);
  }

  // Integer node ids (stable per nodeKey) for the graph-query intrinsics, and
  // the per-segment length + endpoint node ids, indexed like `seg`.
  const nodeId = new Map<string, number>();
  const idOf = (k: string): number => {
    let id = nodeId.get(k);
    if (id === undefined) {
      id = nodeId.size;
      nodeId.set(k, id);
    }
    return id;
  };
  const segLen = new Float32Array(topology.segments.length);
  const segA = new Int32Array(topology.segments.length);
  const segB = new Int32Array(topology.segments.length);
  topology.segments.forEach((g, i) => {
    segLen[i] = g.length;
    segA[i] = idOf(nodeKey(g, 0));
    segB[i] = idOf(nodeKey(g, 1));
  });
  const dijkstra = (src: string): Map<string, number> => {
    const d = new Map<string, number>();
    for (const k of adj.keys()) d.set(k, Infinity);
    d.set(src, 0);
    const seen = new Set<string>();
    for (;;) {
      let u: string | null = null;
      let best = Infinity;
      for (const [k, dk] of d) if (!seen.has(k) && dk < best) ((best = dk), (u = k));
      if (u === null) break;
      seen.add(u);
      for (const e of adj.get(u) ?? []) {
        const nd = d.get(u)! + e.w;
        if (nd < (d.get(e.to) ?? Infinity)) d.set(e.to, nd);
      }
    }
    return d;
  };
  // Root = a deterministic strand end: the first free end in segment order (a
  // real terminal is a free end, endpoint id -1), else the first segment's
  // 'a' endpoint. The firmware picks the root by the identical rule, so the
  // preview's geodesic field matches the device's.
  let root: string | undefined;
  for (const g of topology.segments) {
    if (g.a < 0) {
      root = nodeKey(g, 0);
      break;
    }
    if (g.b < 0) {
      root = nodeKey(g, 1);
      break;
    }
  }
  if (root === undefined && topology.segments.length > 0) root = nodeKey(topology.segments[0]!, 0);
  const D = root !== undefined ? dijkstra(root) : new Map<string, number>();

  const segById = new Map(topology.segments.map((g, i) => [g.id, { i, g }]));
  const assocByLed = new Map(topology.associations.map((a) => [a.ledId, a]));
  const raw = new Float32Array(n);
  let maxGeo = 0;
  for (let i = 0; i < n; i++) {
    const a = assocByLed.get(map.leds[i]!.id);
    if (a === undefined) continue;
    const hit = segById.get(a.segmentId);
    if (hit === undefined) continue;
    seg[i] = hit.i;
    const len = hit.g.length;
    s[i] = len > 1e-6 ? Math.min(1, Math.max(0, a.footArclength / len)) : 0;
    const nearA = a.footArclength <= FX_BRANCH_DIST_M;
    const nearB = len - a.footArclength <= FX_BRANCH_DIST_M;
    branch[i] = (nearA && isJunction(hit.g.a)) || (nearB && isJunction(hit.g.b)) ? 1 : 0;
    const da = D.get(nodeKey(hit.g, 0)) ?? Infinity;
    const db = D.get(nodeKey(hit.g, 1)) ?? Infinity;
    const geo = Math.min(da + a.footArclength, db + (len - a.footArclength));
    raw[i] = Number.isFinite(geo) ? geo : 0;
    if (raw[i]! > maxGeo) maxGeo = raw[i]!;
  }
  if (maxGeo > 1e-6) for (let i = 0; i < n; i++) dist[i] = raw[i]! / maxGeo;
  return { seg, s, branch, dist, segLen, segA, segB };
}
