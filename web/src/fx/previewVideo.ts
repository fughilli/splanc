/**
 * Render an effect to a looping 64×64 preview clip (FUG-80). Spatial effects run
 * one-LED-per-pixel over a flat 64×64 XY grid; TOPOLOGY-AWARE effects
 * (flood/pulse/comet/agentic — see {@link isTopologyAware}) run on a virtual tree
 * with real topology so wavefronts travel the strands and fork at junctions, then
 * rasterize into the same 64×64 frame. Both use the EXACT firmware VM already in
 * the browser (FxPreview / compileScript), so a tile matches the hardware.
 *
 * The per-frame producer built here is shared by two consumers: the offline webm
 * encoder ({@link renderEffectPreview}) and the live-canvas driver (livePreview.ts,
 * the fallback that never touches WebCodecs).
 */

import type { OutputMap, Topology } from "@ledmapper/protocol";
import { sceneUniformValues, type SceneUniforms } from "../effects/scene";
import type { LedGroupsDoc } from "../geom/ledGroups";
import { linkLayoutGroups } from "./groupLink";
import { compileScript, FxPreview, deriveLedTopology, type RoomPlace } from "./preview";
import { sharedSlots } from "./sharedState";
import { encodeWebmVideo } from "./videoEncode";
import { isStripEffect, isTopologyAware, usesPersistentPixels } from "./effectTopology";
import { buildVirtualTree } from "./treeGeometry";
import { makeGlowKernel, rasterizeLeds } from "./rasterize";
import { PREVIEW_SIZE, PREVIEW_FPS, buildGridPositions, rgbToRgba } from "./previewGrid";

export const PREVIEW_DURATION_S = 30;
/** Strips keep the LED count of the recorded 24 px thumbnails, so speeds match. */
const STRIP_LAYOUT_SIZE = 24;
const PREVIEW_FRAMES = PREVIEW_FPS * PREVIEW_DURATION_S;

/** A per-frame RGBA producer plus the LED count it ticks the VM with. */
export interface FrameProducer {
  /** Advance to frame `i` and return its RGBA pixels in a reused buffer. */
  frame: (i: number, paint?: boolean) => Uint8Array;
  /** The reused buffer `frame` fills. */
  pixels: Uint8Array;
  ledCount: number;
}

interface PreviewOptions {
  size?: number;
  showUnlit?: boolean;
  preferStrip?: boolean;
  /** Lay strands out the same at every `size` and only draw them sharper, so the
   * resolution can change while an effect runs. */
  scalable?: boolean;
  layout?: { map: OutputMap; topology?: Topology | undefined; groups?: LedGroupsDoc | undefined } | undefined;
  uniforms?: SceneUniforms | undefined;
  /** Where the `layout` is in the room. */
  room?: RoomPlace | undefined;
}

export interface PreparedEffectFrames extends FrameProducer {
  preview: FxPreview;
  /** Its `shared state` slots (sharedState.ts). */
  shared: [number, number][];
}

export async function prepareEffectFrames(
  source: string,
  options?: PreviewOptions,
): Promise<PreparedEffectFrames | null> {
  const compiled = await compileScript(source);
  if (!compiled.ok) return null;
  const preview = await FxPreview.create(compiled.bytecode);
  try {
    for (const u of sceneUniformValues(compiled.uniforms, options?.uniforms ?? {})) {
      preview.setUniform(u.slot, u.value);
    }
    await linkLayoutGroups(preview, compiled.bytecode, options?.layout);
    return { preview, shared: sharedSlots(compiled.bytecode), ...makeFrameProducer(preview, source, options) };
  } catch (err) {
    preview.dispose();
    throw err;
  }
}

/**
 * Wire an already-compiled {@link FxPreview} to the right render path for its
 * source: a flat XY grid for spatial effects, or a virtual tree (topology fed to
 * the VM) rasterized as glowing dots for topology-aware ones.
 */
export function makeFrameProducer(
  preview: FxPreview,
  source: string,
  { size = PREVIEW_SIZE, showUnlit = false, preferStrip = false, scalable = false, layout, room }: PreviewOptions = {},
): FrameProducer {
  const dt = 1 / PREVIEW_FPS;
  const shadeEveryTick = usesPersistentPixels(source);
  const strip = preferStrip && isStripEffect(source);
  const savedLayout = layout?.map.leds.length ? layout : null;
  const strandSize = !scalable ? size : strip ? STRIP_LAYOUT_SIZE : PREVIEW_SIZE;
  const fixture = savedLayout
    ? { ...savedLayout, ...projectMap(savedLayout.map) }
    : strip || isTopologyAware(source)
      ? buildVirtualTree({ size: strandSize, ...(strip ? { depth: 0, spacingPx: 1 } : {}) })
      : null;
  if (fixture) {
    preview.setTopology(deriveLedTopology(fixture.map, fixture.topology));
    preview.setRoom(fixture.positions, room ?? null);
    const ledCount = fixture.map.leds.length;
    let radius = savedLayout || strip ? 1.1 : 1.5;
    if (scalable) {
      radius *= size / (savedLayout ? STRIP_LAYOUT_SIZE : strandSize);
      // Dense fixtures get dots about as wide as their LED spacing, not a blur.
      if (savedLayout) radius = Math.max(1.1, Math.min(radius, (0.6 * size) / Math.sqrt(ledCount)));
    }
    const kernel = makeGlowKernel(radius);
    const accum = new Float32Array(size * size * 3);
    const rgba = new Uint8Array(size * size * 4);
    let gain: Float32Array | undefined;
    if (savedLayout) {
      // Measure overlap once so a dense projection preserves the shader's
      // colors instead of clipping much of the fixture to white.
      rasterizeLeds(size, fixture.coords2d, new Uint8Array(ledCount * 3).fill(1), kernel, accum, rgba);
      gain = Float32Array.from({ length: size * size }, (_, i) => 1 / Math.max(1, accum[i * 3]!));
    }
    return {
      ledCount,
      pixels: rgba,
      frame: (i, paint = true) => {
        preview.tick(i * dt, dt, i, ledCount);
        if (!paint && !shadeEveryTick) return rgba;
        const rgb = preview.shadeAll(fixture.positions);
        if (paint) {
          if (showUnlit) {
            // The dim strands give sparse effects the same spatial context as
            // the LEDs in the fixture view.
            for (let offset = 0; offset < rgb.length; offset += 3) {
              if (rgb[offset]! + rgb[offset + 1]! + rgb[offset + 2]! >= 12) continue;
              rgb[offset] = 16;
              rgb[offset + 1] = 16;
              rgb[offset + 2] = 22;
            }
          }
          rasterizeLeds(size, fixture.coords2d, rgb, kernel, accum, rgba, gain);
        }
        return rgba;
      },
    };
  }
  const positions = buildGridPositions(size);
  preview.setRoom(positions, null);
  const ledCount = size * size;
  const rgba = new Uint8Array(ledCount * 4);
  return {
    ledCount,
    pixels: rgba,
    frame: (i, paint = true) => {
      preview.tick(i * dt, dt, i, ledCount);
      if (!paint && !shadeEveryTick) return rgba;
      const rgb = preview.shadeAll(positions);
      if (paint) rgbToRgba(rgb, rgba);
      return rgba;
    },
  };
}

/** Fit a fixed three-quarter view once, keeping the shader's XYZ unchanged. */
function projectMap(map: OutputMap): { positions: Float32Array; coords2d: Float32Array } {
  const positions = new Float32Array(map.leds.length * 3);
  const coords2d = new Float32Array(map.leds.length * 2);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const yaw = 0.42;
  const pitch = 0.24;
  const cosA = Math.cos(yaw), sinA = Math.sin(yaw);
  const cosP = Math.cos(pitch), sinP = Math.sin(pitch);
  for (let i = 0; i < map.leds.length; i++) {
    const xyz = map.leds[i]!.xyz;
    positions.set(xyz, i * 3);
    const [x, y, z] = xyz;
    const px = x * cosA + z * sinA;
    const py = y * cosP - (-x * sinA + z * cosA) * sinP;
    minX = Math.min(minX, px);
    maxX = Math.max(maxX, px);
    minY = Math.min(minY, py);
    maxY = Math.max(maxY, py);
    coords2d.set([px, py], i * 2);
  }
  const scale = 0.84 / Math.max(maxX - minX, maxY - minY, 1e-6);
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  for (let i = 0; i < coords2d.length; i += 2) {
    coords2d[i] = 0.5 + (coords2d[i]! - centerX) * scale;
    coords2d[i + 1] = 0.5 + (coords2d[i + 1]! - centerY) * scale;
  }
  return { positions, coords2d };
}

/**
 * Compile + run an effect and encode a looping preview .webm. Returns null when
 * the source doesn't compile (nothing worth previewing). `onProgress` (0..1) is
 * called occasionally so callers can yield / show state.
 */
export async function renderEffectPreview(
  source: string,
  onProgress?: (frac: number) => void,
): Promise<Blob | null> {
  const producer = await prepareEffectFrames(source);
  if (!producer) return null;
  try {
    return await encodeWebmVideo({
      width: PREVIEW_SIZE,
      height: PREVIEW_SIZE,
      fps: PREVIEW_FPS,
      frameCount: PREVIEW_FRAMES,
      frame: producer.frame,
      onProgress: async (i) => {
        onProgress?.(i / PREVIEW_FRAMES);
        // Yield a macrotask so scrolling stays responsive during the render.
        await new Promise((r) => setTimeout(r, 0));
      },
    });
  } finally {
    producer.preview.dispose();
  }
}
