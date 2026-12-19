import { fxEngineId, setFxAssetRoot, warmFxRuntime } from "./preview";
import { renderThumbnail, type ThumbnailReply, type ThumbnailRequest } from "./thumbnailFrames";

const worker = self as unknown as {
  onmessage: (event: MessageEvent<ThumbnailRequest>) => void;
  postMessage: (message: ThumbnailReply) => void;
};
const running = new Map<number, AbortController>();
let nextPoster = Promise.resolve();

worker.onmessage = ({ data }) => {
  if ("warm" in data) {
    setFxAssetRoot(data.warm);
    void warmFxRuntime().catch(() => {});
    return;
  }
  if ("cancel" in data) {
    running.get(data.cancel)?.abort();
    return;
  }
  const job = data.render;
  const control = new AbortController();
  running.set(job.id, control);
  setFxAssetRoot(job.assetRoot);
  const previousPoster = nextPoster;
  let releasePoster!: () => void;
  nextPoster = new Promise<void>((resolve) => { releasePoster = resolve; });
  // Deliver each poster before starting the next VM; a dense mapped card should
  // not have to wait for the other cards to draw their first frames.
  void previousPoster.then(warmFxRuntime)
    .then(() => renderThumbnail(job, (poster) => {
      if (!control.signal.aborted) worker.postMessage({ id: job.id, poster });
      releasePoster();
    }, control.signal))
    .then(async (result) => {
      // The wasm this worker just ran is in the HTTP cache: digesting it costs
      // no download, and stamps the frames with the engine that made them.
      const engine = await fxEngineId().catch(() => undefined);
      if (!control.signal.aborted) worker.postMessage({ id: job.id, ...result, ...(engine ? { engine } : {}) });
    })
    .catch(() => {
      if (!control.signal.aborted) worker.postMessage({ id: job.id, error: true });
    })
    .finally(() => {
      releasePoster();
      running.delete(job.id);
    });
};
