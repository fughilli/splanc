import { thumbnailCache } from "../store/previewCache";
import type { ThumbnailRequest } from "./thumbnailFrames";
import ThumbnailWorker from "./thumbnailWorker.ts?worker";

let checked = false;
let claimed = false;
let warming: Worker | undefined;

/** Warm the renderer during shell startup only when nothing has been cached yet. */
export function warmThumbnailWorker(): void {
  if (checked || claimed || document.hidden) return;
  checked = true;
  void thumbnailCache.empty().then((empty) => {
    if (!empty || document.hidden || claimed) return;
    warming = new ThumbnailWorker();
    const warm: ThumbnailRequest = { warm: new URL(".", document.baseURI).href };
    warming.postMessage(warm);
    const worker = warming;
    // A route redirect can leave the warm worker unclaimed.
    setTimeout(() => {
      if (warming !== worker) return;
      warming = undefined;
      worker.terminate();
    }, 3000);
  }).catch(() => {});
}

export function createThumbnailWorker(): Worker {
  const worker = warming;
  warming = undefined;
  // If a card needed a worker before the cache check finished, it owns startup.
  claimed = true;
  return worker ?? new ThumbnailWorker();
}
