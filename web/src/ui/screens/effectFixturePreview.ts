import type { OutputMap, Topology } from "@ledmapper/protocol";
import { generateFixture } from "../../effects/fixtures";
import { sceneUniformValues } from "../../effects/scene";
import { linkLayoutGroups } from "../../fx/groupLink";
import type { LedGroupsDoc } from "../../geom/ledGroups";
import { isStripEffect, isTopologyAware } from "../../fx/effectTopology";
import { LiveEffectPreview } from "../../fx/livePreview";
import { compileScript, deriveLedTopology, FxPreview } from "../../fx/preview";
import { PREVIEW_FPS } from "../../fx/previewGrid";
import { planPreviewLevels, PreviewCost } from "../../fx/previewQuality";
import type { UniformValueFlat } from "../../net/proto";
import { getAppearance, renderSettings } from "../../store/appearance";
import type { StoredEffect } from "../../store/effectStore";
import { loadSceneLayout } from "../../store/previewMap";
import { extractTopology } from "../../topology/extract";
import { MapView } from "../mapview";

export interface FixtureLayout {
  map: OutputMap;
  topology?: Topology | undefined;
  groups?: LedGroupsDoc | undefined;
}

const MAX_STAGE_EDGE = 384;
const MIRROR_SIZE = 96;
/** Main-thread time per 60 Hz frame the stage may use at high quality. */
const STAGE_BUDGET_MS = 6;

/** One running VM supplies both the fixture stage and its matching card. */
export class EffectFixturePreview {
  readonly el = document.createElement("div");
  // The canvas on screen. Each prepare() renders into a fresh canvas, swapped in
  // on its first frame, so a switch keeps the current render up meanwhile.
  private canvas = EffectFixturePreview.makeCanvas();
  /** The previous render, kept (paused) on screen until the next one paints. */
  private outgoing: LiveEffectPreview | null = null;
  private readonly hint = document.createElement("span");
  private readonly reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  private readonly visible = new Set<Element>();
  private readonly observer = typeof IntersectionObserver === "undefined" ? null :
    new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (target !== this.el && target !== this.mirror?.parentElement) continue;
        if (isIntersecting) this.visible.add(target);
        else this.visible.delete(target);
      }
      if (this.hasFrame && entries.some(({ target, isIntersecting }) => target === this.el && isIntersecting)) {
        this.redraw?.();
      } else {
        this.copyFrame();
      }
      this.updateMotion();
    });
  private readonly resizeObserver = typeof ResizeObserver === "undefined" ? null :
    new ResizeObserver(() => {
      if (this.hasFrame && this.stageVisible()) this.redraw?.();
    });
  private effect: StoredEffect | null = null;
  private layout: FixtureLayout | null = null;
  private live: LiveEffectPreview | null = null;
  private redraw: (() => void) | null = null;
  private mirror: HTMLCanvasElement | null = null;
  private uniforms: readonly UniformValueFlat[] = [];
  private version = 0;
  private preparing = false;
  private playing = false;
  private hasFrame = false;

  private static makeCanvas(): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.setAttribute("role", "img");
    canvas.hidden = true;
    return canvas;
  }

  constructor() {
    this.el.className = "fxhome-stage";
    this.hint.className = "fxhome-stage-hint";
    this.el.append(this.canvas, this.hint);
    this.el.hidden = true;
    this.observer?.observe(this.el);
    this.resizeObserver?.observe(this.el);
    document.addEventListener("visibilitychange", this.updateMotion);
    this.reduceMotion?.addEventListener("change", this.updateMotion);
  }

  update(
    effect: StoredEffect | null,
    layout: FixtureLayout | null,
    playing: boolean,
    uniforms: readonly UniformValueFlat[],
    mirror: HTMLCanvasElement | null,
  ): void {
    if (mirror !== this.mirror) {
      if (this.mirror) {
        this.mirror.hidden = true;
        const previous = this.mirror.parentElement;
        if (previous) {
          this.observer?.unobserve(previous);
          this.visible.delete(previous);
        }
      }
      this.mirror = mirror;
      if (mirror?.parentElement) this.observer?.observe(mirror.parentElement);
      this.copyFrame();
    }
    const changed = effect?.id !== this.effect?.id || effect?.source !== this.effect?.source || layout !== this.layout;
    const uniformsChanged = this.uniforms !== uniforms;
    this.playing = playing;
    this.uniforms = uniforms;
    if (changed) {
      this.version++;
      this.preparing = false;
      // With a frame on screen and another effect/layout to show (e.g. the real
      // fixture layout arriving), keep that frame up, paused, until the new
      // render paints over it: no "Loading preview…" blip in between.
      const keep = !!effect && !this.canvas.hidden;
      this.dropOutgoing();
      if (keep) {
        this.live?.pause();
        this.outgoing = this.live;
      } else {
        this.live?.dispose();
      }
      this.live = null;
      this.redraw = null;
      this.effect = effect;
      this.layout = layout;
      this.hasFrame = false;
      this.el.hidden = !effect;
      if (!keep) {
        this.canvas.hidden = true;
        if (this.mirror) this.mirror.hidden = true;
      }
      if (effect) {
        this.el.style.backgroundColor = renderSettings().viewBg;
        this.canvas.setAttribute("aria-label", layout ? "Fixture preview" : "Sample effect preview");
        if (!keep) {
          this.hint.textContent = "Loading preview…";
          this.hint.hidden = false;
        }
      }
    } else if (uniformsChanged && this.live) {
      this.applyUniforms(this.live);
    }
    this.updateMotion();
  }

  private paint(canvas: HTMLCanvasElement): void {
    if (canvas !== this.canvas) {
      // The new render's first frame: swap it in for the one kept on screen.
      canvas.setAttribute("aria-label", this.canvas.getAttribute("aria-label") ?? "");
      this.canvas.replaceWith(canvas);
      this.canvas = canvas;
      this.dropOutgoing();
    }
    this.hasFrame = true;
    this.canvas.hidden = false;
    this.hint.hidden = true;
    this.copyFrame();
  }

  private dropOutgoing(): void {
    this.outgoing?.dispose();
    this.outgoing = null;
  }

  private copyFrame(): void {
    const mirror = this.mirror;
    if (document.hidden || !this.hasFrame || !mirror?.parentElement) return;
    if (this.observer && !this.visible.has(mirror.parentElement)) return;
    const ctx = mirror.getContext("2d");
    if (!ctx) return;
    // MapView fits the fixture inside the shorter side of the wide stage.
    const size = Math.min(this.canvas.width, this.canvas.height);
    const x = (this.canvas.width - size) / 2;
    const y = (this.canvas.height - size) / 2;
    ctx.drawImage(this.canvas, x, y, size, size, 0, 0, mirror.width, mirror.height);
    mirror.hidden = false;
  }

  private applyUniforms(live: LiveEffectPreview): void {
    for (const { slot, value } of this.uniforms) live.setUniform(slot, value);
  }

  private stageVisible(): boolean {
    return !document.hidden && (!this.observer || this.visible.has(this.el));
  }

  private updateMotion = (): void => {
    if (document.hidden || (this.observer && this.visible.size === 0)) {
      this.live?.pause();
      return;
    }
    if (this.effect && !this.preparing) {
      this.preparing = true;
      void this.prepare(this.effect, this.layout, this.version);
    }
    if (this.playing && !this.reduceMotion?.matches) {
      this.live?.play();
    } else {
      this.live?.pause();
      if (!this.hasFrame) this.live?.drawStill();
    }
  };

  private async prepare(effect: StoredEffect, layout: FixtureLayout | null, version: number): Promise<void> {
    try {
      const sample = !layout && effect.scene ? await loadSceneLayout(effect.scene.mapId) : undefined;
      if (version !== this.version) return;
      const fixture = layout ?? sample;
      const source = effect.source;
      const topologyAware = isTopologyAware(source);
      const kind = isStripEffect(source) ? "strip" : topologyAware ? "tree" : "grid";
      const map = fixture?.map ?? generateFixture(kind, {
        count: kind === "strip" ? 48 : 196, seed: 3, jitterFrac: 0,
      });
      const topology = fixture?.topology ??
        (topologyAware ? await extractTopology(map).catch(() => undefined) : undefined);
      if (version !== this.version) return;

      const compiled = await compileScript(source);
      if (version !== this.version) return;
      if (!compiled.ok) throw new Error("Preview unavailable");
      const ledCount = map.leds.length;
      const positions = Float32Array.from(map.leds.flatMap((led) => led.xyz));
      const canvas = EffectFixturePreview.makeCanvas();
      const view = new MapView(canvas, map).useThumbnailFraming();
      view.setOrbit(0.22, 0.18);
      // Keep dense maps legible in the desktop details rail at 1× pixel density.
      view.ledPointScale = Math.max(0.45, Math.min(1, Math.sqrt(450 / ledCount)));
      const preview = await FxPreview.create(compiled.bytecode);
      if (version !== this.version) {
        preview.dispose();
        return;
      }
      await linkLayoutGroups(preview, compiled.bytecode, fixture, () => version === this.version);
      if (version !== this.version) {
        preview.dispose();
        return;
      }
      const cost = getAppearance().effectPreviewQuality === "high" ? new PreviewCost() : null;
      let plannedAt = 0;
      const redraw = (): void => {
        const stageVisible = this.stageVisible();
        const mirrorSize = this.mirror?.width || MIRROR_SIZE;
        const width = stageVisible ? this.el.clientWidth || mirrorSize : mirrorSize;
        const height = stageVisible ? this.el.clientHeight || mirrorSize : mirrorSize;
        view.showLedGlow = stageVisible && ledCount <= 1024;
        const ratio = cost
          ? (stageVisible ? window.devicePixelRatio || 1 : 1) * cost.settings.scale
          : Math.min(1, MAX_STAGE_EDGE / Math.max(width, height));
        view.renderFrame(width, height, ratio);
        if (version === this.version) this.paint(canvas);
      };
      const dt = 1 / PREVIEW_FPS;
      const live = new LiveEffectPreview(preview, (frame, steps) => {
        const start = performance.now();
        for (let i = frame; i < frame + steps; i++) preview.tick(i * dt, dt, i, ledCount);
        view.setLedColors(preview.shadeAll(positions));
        redraw();
        if (!cost) return;
        const now = performance.now();
        cost.record(now - start, now);
        if (now - plannedAt < 500) return;
        plannedAt = now;
        cost.setLevel(planPreviewLevels([cost], STAGE_BUDGET_MS, now)[0]!);
      }, () => cost ? PREVIEW_FPS / cost.settings.every : ledCount > 4096 ? 15 : ledCount > 1024 ? 20 : 30);
      this.live = live;
      this.redraw = redraw;
      preview.setTopology(deriveLedTopology(map, topology));
      for (const { slot, value } of sceneUniformValues(compiled.uniforms, sample ? effect.scene?.uniforms ?? {} : {})) {
        live.setUniform(slot, value);
      }
      this.applyUniforms(live);
      this.updateMotion();
    } catch {
      if (version !== this.version) return;
      this.live?.dispose();
      this.live = null;
      this.redraw = null;
      this.dropOutgoing();
      this.canvas.hidden = true;
      if (this.mirror) this.mirror.hidden = true;
      this.hint.textContent = "Preview unavailable";
      this.hint.hidden = false;
    }
  }

  dispose(): void {
    this.update(null, null, false, [], null);
    this.observer?.disconnect();
    this.resizeObserver?.disconnect();
    this.visible.clear();
    document.removeEventListener("visibilitychange", this.updateMotion);
    this.reduceMotion?.removeEventListener("change", this.updateMotion);
  }
}
