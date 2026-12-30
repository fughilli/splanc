import { isTopologyAware, mayAnimate } from "./effectTopology";
import type { LiveRender, MixRender, MixSources, ShowSync } from "./liveTiles";
import { PREVIEW_FPS } from "./previewGrid";
import { prepareEffectFrames } from "./previewVideo";
import { blendThumbnailFrame, repeatsThumbnailStart, thumbnailDifference } from "./thumbnailLoop";
import { encodeThumbnailPng } from "./thumbnailPng";

const SIZE = 24;
const FPS = 6;
const STEPS_PER_FRAME = PREVIEW_FPS / FPS;
const MIN_LOOP_FRAMES = 3 * FPS;
const MAX_FRAMES = 12 * FPS;
const FADE_FRAMES = 5;

type ThumbnailOptions = NonNullable<Parameters<typeof prepareEffectFrames>[1]>;

export interface ThumbnailRender {
  id: number;
  assetRoot: string;
  source: string;
  animate: boolean;
  layout: ThumbnailOptions["layout"];
  uniforms: ThumbnailOptions["uniforms"];
}

export type ThumbnailRequest =
  | { warm: string }
  | { render: ThumbnailRender }
  | { live: LiveRender }
  | { pause: boolean }
  | { cancel: number }
  // Show mode's previews (liveTiles.ts): a tile that blends two others, and their controls.
  | { mix: MixRender }
  | { mixSources: MixSources }
  | { fader: { position: number; mode: number } }
  | { sync: ShowSync }
  | { freeze: { id: number; on: boolean } }
  | { values: { id: number; values: { slot: number; value: number[] }[] } };
interface ThumbnailResult {
  loop: Blob | null;
  still?: Blob;
}

export type ThumbnailReply =
  | { id: number; poster: Blob }
  | { id: number; painted: true }
  | ({ id: number } & ThumbnailResult)
  | { id: number; error: true };

export async function renderThumbnail(
  { source, layout, uniforms, animate }: ThumbnailRender,
  showPoster: (poster: Blob) => void,
  signal: AbortSignal,
): Promise<ThumbnailResult> {
  signal.throwIfAborted();
  const producer = await prepareEffectFrames(source, { size: SIZE, showUnlit: true, preferStrip: true, layout, uniforms });
  if (!producer) throw new Error("Effect could not be compiled");
  let frames: ImageData[] = [];
  let still: ImageData | undefined;
  try {
    signal.throwIfAborted();
    let tick = 0;
    const readFrame = (last: number): ImageData => {
      while (tick < last) producer.frame(tick++, false);
      const pixels = new Uint8ClampedArray(producer.frame(tick++));
      return new ImageData(pixels, SIZE, SIZE);
    };
    // An animated card can show its first real frame immediately. When motion
    // is off, advance a little so even a sparse wave is visible in the still.
    const topology = isTopologyAware(source);
    const start = animate ? 0 : topology ? 47 : 11;
    const first = readFrame(start);
    showPoster(await encodeThumbnailPng([first], FPS, signal));
    if (!animate) return { loop: null };
    await new Promise((resolve) => setTimeout(resolve, 0));
    signal.throwIfAborted();
    frames = [first];
    const canMove = mayAnimate(source);
    let travelled = 0;
    let alternatePhase = false;
    let yieldAt = performance.now() + 5;
    for (let i = 1; i < MAX_FRAMES; i++) {
      // Let cancel messages and other visible posters get through, even with
      // a dense fixture. Whole clips are recorded as fast as the VM can sample.
      if (performance.now() >= yieldAt) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        signal.throwIfAborted();
        yieldAt = performance.now() + 5;
      }
      const last = start + i * STEPS_PER_FRAME;
      const odd = i % 2 === 1;
      // Sampling a periodic effect at exactly its own frequency can freeze the
      // image. Probe between samples if the nominal rate has shown no motion.
      const between = odd && canMove && !travelled ? readFrame(last - STEPS_PER_FRAME / 2) : undefined;
      let frame = alternatePhase && odd ? readFrame(last - STEPS_PER_FRAME / 2) : readFrame(last);
      let distance = thumbnailDifference(first, frame);
      if (between && !distance) {
        const betweenDistance = thumbnailDifference(first, between);
        if (betweenDistance) {
          alternatePhase = true;
          frame = between;
          distance = betweenDistance;
        }
      }
      travelled = Math.max(travelled, distance);
      if (!canMove && !travelled && i >= MIN_LOOP_FRAMES) return { loop: null };
      // Keep a useful still alongside the animation for reduced-motion users.
      if (i === (topology ? 5 : 1)) still = frame;
      const fadeStart = MAX_FRAMES - FADE_FRAMES;
      if (i >= MIN_LOOP_FRAMES + 2 && i < fadeStart && repeatsThumbnailStart(frames, frame, travelled)) {
        frames.length = i - 2;
        break;
      }
      if (i >= fadeStart) blendThumbnailFrame(frame, frames[i - fadeStart]!, (i - fadeStart) / (FADE_FRAMES - 1));
      frames.push(frame);
    }
    if (!travelled) return { loop: null };
    if (frames.length === MAX_FRAMES) frames = frames.slice(FADE_FRAMES);
  } finally {
    producer.preview.dispose();
  }
  const loop = await encodeThumbnailPng(frames, FPS, signal);
  return still ? { loop, still: await encodeThumbnailPng([still], FPS, signal) } : { loop };
}
