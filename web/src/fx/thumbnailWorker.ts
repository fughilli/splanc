import { LiveTiles } from "./liveTiles";
import { setFxAssetRoot, warmFxRuntime } from "./preview";
import { renderThumbnail, type ThumbnailReply, type ThumbnailRequest } from "./thumbnailFrames";

const worker = self as unknown as {
  onmessage: (event: MessageEvent<ThumbnailRequest>) => void;
  postMessage: (message: ThumbnailReply) => void;
};
const running = new Map<number, AbortController>();
const live = new LiveTiles((id) => worker.postMessage({ id, painted: true }));
let nextPoster = Promise.resolve();

worker.onmessage = ({ data }) => {
  if ("warm" in data) {
    setFxAssetRoot(data.warm);
    void warmFxRuntime().catch(() => {});
    return;
  }
  if ("cancel" in data) {
    running.get(data.cancel)?.abort();
    live.remove(data.cancel);
    return;
  }
  if ("pause" in data) {
    live.setPaused(data.pause);
    return;
  }
  if ("live" in data) {
    const { id, assetRoot } = data.live;
    setFxAssetRoot(assetRoot);
    live.add(data.live).catch(() => {
      live.remove(id);
      worker.postMessage({ id, error: true });
    });
    return;
  }
  if ("mix" in data) return live.addMix(data.mix);
  if ("mixSources" in data) return live.setMixSources(data.mixSources);
  if ("fader" in data) return live.setFader(data.fader.position, data.fader.mode);
  if ("sync" in data) return live.sync(data.sync);
  if ("freeze" in data) return live.setFrozen(data.freeze.id, data.freeze.on);
  if ("values" in data) return live.setValues(data.values.id, data.values.values);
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
    .then((result) => {
      if (!control.signal.aborted) worker.postMessage({ id: job.id, ...result });
    })
    .catch(() => {
      if (!control.signal.aborted) worker.postMessage({ id: job.id, error: true });
    })
    .finally(() => {
      releasePoster();
      running.delete(job.id);
    });
};
