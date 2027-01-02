/**
 * Effects browser (the #/effects tab) — the effect library workspace: browse,
 * create, edit, and test shader effects. Replaces the old pulse/flood-simulator
 * Effects tab.
 *
 * The fixture overview shows live playback next to the effect library. The
 * current thumbnail controls playback, and each card opens the shared effect
 * details with its adjustments, editor, and library actions.
 *
 * Scenes are the library's second kind (desk D-956): the Effects / Scenes switch lists
 * the saved scenes (which effect each lamp set shows), and a scene opens its own editor
 * (sceneEditor.ts). `#/effects?kind=scenes` opens on the scenes.
 */

import { Button, Chip, EmptyState, icon } from "../kit";
import { sheetFocusTarget } from "../kit/details";
import { effectStore, isBuiltinEffect, type StoredEffect } from "../../store/effectStore";
import { deviceEffects } from "../../store/deviceEffects";
import { deviceSupportsStoredMap } from "../../store/deviceMap";
import { deviceStore } from "../../store/deviceStore";
import { appState } from "../app/state";
import { EffectThumbnailLoops } from "./effectThumbnailLoops";
import { EffectFixturePreview, type FixtureLayout } from "./effectFixturePreview";
import { appendGrouped } from "./folders";
import { getAppearance, subscribeAppearance } from "../../store/appearance";
import { effectSections, fixtureCard, starterBlurb, userTags } from "../../effects/quickPlay";
import { nowPlaying } from "../../store/nowPlaying";
import { installEffectsHomeStyles } from "./effectsHome.css";
import { librarySearch } from "./librarySearch";
import { libraryViewControl } from "./libraryView";
import { libraryCard } from "./libraryCard";
import { createThumbnailWorker } from "../../fx/thumbnailStartup";
import { ServerErrorReply, type LedMapperClient } from "../../net/client";
import { sceneDetail, sceneStore, sceneUnsaved, type SceneRecord } from "../../store/sceneStore";
import { installSceneStyles } from "./scenes.css";
import { onlyUpdates } from "../../net/otaUpdate";
import type { UniformValueFlat } from "../../net/proto";
import type { Router, Screen } from "../app/router";
import type { AddAction } from "../app/shell";

type Sort = "updated" | "name";
const PLAYBACK_POLL_MS = 2000;
const PLAYBACK_TIMEOUT_MS = 1500;
const NO_UNIFORMS: readonly UniformValueFlat[] = [];

interface Playback {
  id: string;
  uniforms: UniformValueFlat[];
}

interface Fixture {
  client: LedMapperClient;
  deviceId: string;
  session: string | undefined;
  layout: FixtureLayout | null;
  loadingLayout: boolean;
  playback: Playback | null;
  reading: boolean;
  askedAt: number;
}

interface EffectCard {
  control: HTMLButtonElement;
  mirror: HTMLCanvasElement;
  badge: HTMLElement;
}

export function EffectsBrowserScreen(
  router: Router,
  openTune: (effect: StoredEffect, onChange: () => Promise<void>) => void,
): Screen & { search: HTMLElement; addAction: AddAction; details: HTMLElement } {
  installEffectsHomeStyles();
  installSceneStyles();
  const el = document.createElement("div");
  el.className = "screen screen--effects-lib";

  let effectsById = new Map<string, StoredEffect>();
  const cards = new Map<string, EffectCard>();
  let fixture: Fixture | null = null;
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  const card = document.createElement("section");
  card.className = "fxhome-card library-overview";
  const preview = new EffectFixturePreview();
  const summary = document.createElement("div");
  summary.className = "fxhome-summary";
  card.append(preview.el, summary);

  const playingId = (): string | null => nowPlaying.get(fixture?.deviceId);
  const previewPaused = (): boolean => !!fixture && nowPlaying.isPreviewPaused(fixture.deviceId);

  function updatePreview(): void {
    const id = playingId();
    const playback = fixture?.playback;
    preview.update(
      id ? effectsById.get(id) ?? null : null,
      fixture?.layout ?? null,
      !!id && !previewPaused(),
      playback && playback.id === id ? playback.uniforms : NO_UNIFORMS,
      id ? cards.get(id)?.mirror ?? null : null,
    );
  }

  function renderCard(): void {
    const id = playingId();
    const effect = id ? effectsById.get(id) : undefined;
    const m = fixtureCard({
      state: appState.status.state,
      deviceName: appState.client?.welcome?.deviceName || deviceStore.active()?.label || null,
      playing: effect?.name ?? null,
    });
    card.dataset["kind"] = m.kind;
    card.toggleAttribute("data-preview", !!effect);
    const head = document.createElement("div");
    head.className = "fxhome-card-head";
    const dot = document.createElement("span");
    dot.className = "fxhome-card-dot";
    const title = document.createElement(effect ? "span" : "h2");
    title.className = "fxhome-card-title";
    title.textContent = m.title;
    head.append(dot, title);
    const body = document.createElement("p");
    body.className = "fxhome-card-body";
    summary.replaceChildren(head);
    if (effect) {
      const current = document.createElement("h2");
      current.className = "fxhome-current";
      current.textContent = effect.name;
      const status = previewPaused() ? "Playing · Preview paused" : "Playing";
      body.textContent = fixture?.loadingLayout
        ? `${status} · Loading fixture layout…`
        : fixture?.layout ? status : `${status} · Sample preview`;
      summary.append(current);
    } else {
      body.textContent = playingId() ? "Playing an effect outside your library." : m.body;
    }
    summary.append(body);
    if (m.action) {
      summary.append(Button({
        label: m.action.label, icon: "link", block: true,
        onClick: () => void import("./deviceSheet").then(({ openDeviceSheet }) => openDeviceSheet()),
      }));
    }
  }

  function renderPlayback(): void {
    renderCard();
    const active = playingId();
    const mode = previewPaused() ? "play" : "pause";
    const onDevice = new Set(fixture ? deviceEffects.list(fixture.deviceId) : []);
    for (const [id, row] of cards) {
      const effect = effectsById.get(id);
      if (!effect) continue;
      row.badge.hidden = id === active || !onDevice.has(id);
      row.badge.title = `On ${fixture?.client.welcome?.deviceName || deviceStore.active()?.label || "device"}`;
      row.badge.setAttribute("aria-label", row.badge.title);
      row.control.hidden = id !== active;
      if (row.control.hidden) continue;
      if (row.control.dataset["mode"] !== mode) {
        row.control.dataset["mode"] = mode;
        row.control.setAttribute("aria-label", `${mode === "pause" ? "Pause" : "Resume"} ${effect.name} preview`);
        row.control.replaceChildren(icon(mode));
      }
    }
    updatePreview();
  }

  async function readPlayback(target: Fixture): Promise<void> {
    if (target.reading || document.hidden) return;
    target.reading = true;
    target.askedAt = Date.now();
    const previousId = playingId();
    try {
      const result = await target.client.getEffectUniforms(undefined, 0, PLAYBACK_TIMEOUT_MS).catch((err: unknown) => {
        if (err instanceof ServerErrorReply && err.code === "no_effect") return null;
        throw err;
      });
      if (fixture !== target || playingId() !== previousId) return;
      const id = result?.effectId || null;
      target.playback = id ? { id, uniforms: result?.current ?? [] } : null;
      if (previousId !== id) nowPlaying.set(target.deviceId, id);
      else updatePreview();
    } catch {
      // A transient read failure keeps the most recently confirmed playback.
    } finally {
      target.reading = false;
    }
  }

  function syncPolling(): void {
    clearInterval(pollTimer);
    pollTimer = undefined;
    const target = fixture;
    if (!target || document.hidden) return;
    void readPlayback(target);
    pollTimer = setInterval(() => {
      if (appState.mayAskInBackground(target.askedAt)) void readPlayback(target);
    }, PLAYBACK_POLL_MS);
  }

  async function loadLayout(target: Fixture): Promise<void> {
    try {
      const { deviceMaps } = await import("./deviceMapCard");
      const { bundle: { map, topology, groups } } = await deviceMaps.pull(target.client);
      if (map?.leds.length) target.layout = { map, topology, groups };
    } catch {
      // A device without an available map can still show the sample preview.
    } finally {
      target.loadingLayout = false;
      if (fixture === target) renderPlayback();
    }
  }

  function syncConnection(): void {
    const client = appState.client;
    const deviceId = deviceStore.activeId();
    const session = client?.welcome?.sessionId;
    if (!client?.isConnected || !deviceId || appState.status.state !== "connected" || onlyUpdates(client.welcome)) {
      if (fixture) {
        fixture = null;
        syncPolling();
      }
    } else if (fixture?.client !== client || fixture.deviceId !== deviceId || fixture.session !== session) {
      const target: Fixture = {
        client,
        deviceId,
        session,
        layout: null,
        loadingLayout: deviceSupportsStoredMap(client.welcome),
        playback: null,
        reading: false,
        askedAt: -Infinity,
      };
      fixture = target;
      syncPolling();
      if (target.loadingLayout) void loadLayout(target);
    }
    renderPlayback();
  }

  let search = "";
  let activeTags: string[] = [];
  let sort: Sort = "updated";

  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const animateThumbnails = (): boolean => getAppearance().animateEffectThumbnails && !reduceMotion?.matches;
  const liveThumbnails = (): boolean => getAppearance().effectPreviewQuality === "high";
  const tiles = new EffectThumbnailLoops(animateThumbnails(), createThumbnailWorker, liveThumbnails());
  const syncThumbnailMotion = (): void => tiles.setAnimate(animateThumbnails(), liveThumbnails());

  const listEl = document.createElement("div");
  listEl.className = "maps-list";
  const view = libraryViewControl("effects", listEl, () => void refresh(), () => tiles.resize());

  const toolbar = librarySearch<Sort>({
    viewToggle: view.button,
    label: "Search effects",
    sorts: [["updated", "Recent"], ["name", "Name"]],
    onSearch: (query) => {
      search = query;
      el.toggleAttribute("data-searching", Boolean(query.trim()));
      void refresh();
    },
    onSort: (value) => {
      sort = value;
      void refresh();
    },
  });

  const tagRow = document.createElement("div");
  tagRow.className = "maps-tags";

  // The library's kinds: effects, or scenes (which effect each lamp set shows).
  type Kind = "effects" | "scenes";
  let kind: Kind = /[?&]kind=scenes\b/.test(location.hash) ? "scenes" : "effects";
  const tabs = document.createElement("div");
  tabs.className = "scn-tabs";
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "Library");
  const tabButtons = (["effects", "scenes"] as const).map((k) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "scn-tab";
    b.setAttribute("role", "tab");
    b.dataset["kind"] = k;
    b.textContent = k === "effects" ? "Effects" : "Scenes";
    b.addEventListener("click", () => {
      if (kind === k) return;
      kind = k;
      syncTabs();
      void refresh();
    });
    return b;
  });
  tabs.append(...tabButtons);
  function syncTabs(): void {
    for (const b of tabButtons) b.setAttribute("aria-selected", String(b.dataset["kind"] === kind));
    el.dataset["kind"] = kind;
    tagRow.hidden = kind === "scenes";
  }

  async function newEffect(): Promise<void> {
    const id = await effectStore.create({ name: "New effect" });
    router.navigate(`/effects/edit/${id}`);
  }

  el.append(card, tabs, tagRow, listEl);
  syncTabs();

  async function openScene(scene: SceneRecord | null): Promise<void> {
    const { openSceneEditor } = await import("./sceneEditor");
    await openSceneEditor({ scene, onDone: () => void refresh() });
  }

  let refreshVersion = 0;
  async function refresh(): Promise<void> {
    const version = ++refreshVersion;
    const all = await effectStore.list();
    if (version !== refreshVersion) return;
    if (kind === "scenes") {
      const scenes = await sceneStore.list();
      if (version !== refreshVersion) return;
      effectsById = new Map(all.map((e) => [e.id, e]));
      tiles.reset();
      cards.clear();
      // One pane across the library grid's columns (maps-list is a grid on wide screens).
      const pane = document.createElement("div");
      pane.className = "scn-pane";
      pane.append(...renderScenes(scenes));
      listEl.replaceChildren(pane);
      renderPlayback();
      return;
    }
    // Chips only for the user's own tags (plus any filter already on): the
    // seeded #starter/#demo/#test tags are what the sections already say.
    tagRow.replaceChildren();
    for (const tag of [...new Set([...userTags(all), ...activeTags])].sort()) {
      tagRow.appendChild(
        Chip({
          label: `#${tag}`,
          on: activeTags.includes(tag),
          onClick: () => {
            activeTags = activeTags.includes(tag)
              ? activeTags.filter((t) => t !== tag)
              : [...activeTags, tag];
            void refresh();
          },
        }),
      );
    }

    const rows = search.trim() || activeTags.length || sort !== "updated"
      ? await effectStore.list({ search, tags: activeTags, sort })
      : all;
    if (version !== refreshVersion) return;
    const focusTarget = listEl.contains(document.activeElement) ? sheetFocusTarget() : undefined;
    effectsById = new Map(all.map((e) => [e.id, e]));
    tiles.reset();
    cards.clear();
    listEl.replaceChildren();
    renderLibrary(rows, all.length);
    renderPlayback();
    focusTarget?.()?.focus({ preventScroll: true });
  }

  function renderLibrary(rows: StoredEffect[], total: number): void {
    if (rows.length === 0 && total === 0) {
      listEl.append(
        EmptyState({
          icon: "sparkles",
          title: "No effects yet — create one",
          action: Button({ label: "New effect", icon: "plus", onClick: () => void newEffect() }),
        }),
      );
      return;
    }
    if (rows.length === 0) {
      listEl.append(EmptyState({ icon: "sparkles", title: "No effects match your search" }));
      return;
    }
    if (search || activeTags.length > 0) {
      appendGrouped(listEl, rows, (e) => e.folder, row, { scope: "effects" });
      return;
    }
    for (const sec of effectSections(rows)) {
      const head = document.createElement("h3");
      head.className = "library-section-head";
      head.dataset["section"] = sec.id;
      head.textContent = sec.title;
      listEl.append(head);
      if (sec.id === "mine") appendGrouped(listEl, sec.items, (e) => e.folder, row, { scope: "effects" });
      else for (const e of sec.items) listEl.append(row(e));
    }
  }

  function renderScenes(all: SceneRecord[]): HTMLElement[] {
    const q = search.trim().toLowerCase();
    const rows = q ? all.filter((s) => s.name.toLowerCase().includes(q)) : all;
    const intro = document.createElement("p");
    intro.className = "scn-intro";
    intro.textContent =
      "A scene says which effect each lamp set of your mesh shows. Cue it from Show mode, a loop or the schedule, and every lamp crossfades to its own part at the same moment.";
    const newBtn = Button({ label: "New scene", icon: "plus", onClick: () => void openScene(null) });
    newBtn.classList.add("scn-new");
    if (all.length === 0) return [intro, EmptyState({ icon: "sparkles", title: "No scenes yet", action: newBtn })];
    if (rows.length === 0) return [EmptyState({ icon: "sparkles", title: "No scenes match your search" })];
    const list = document.createElement("div");
    list.className = "scn-list";
    for (const sc of rows) list.append(sceneRow(sc));
    return [intro, list, newBtn];
  }

  function sceneRow(sc: SceneRecord): HTMLElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "scn-row";
    b.setAttribute("aria-label", `Open scene ${sc.name}`);
    const sw = document.createElement("span");
    sw.className = "scn-swatch";
    sw.setAttribute("aria-hidden", "true");
    sc.entries.slice(0, 6).forEach((_, i) => {
      const d = document.createElement("span");
      d.dataset["i"] = String(i);
      sw.append(d);
    });
    const text = document.createElement("span");
    text.className = "scn-row-text";
    const name = document.createElement("span");
    name.className = "scn-row-name";
    name.textContent = sc.name || sc.id;
    const meta = document.createElement("span");
    meta.className = "scn-row-meta";
    meta.textContent = sceneDetail(sc, (id) => effectsById.get(id)?.name);
    text.append(name, meta);
    const badge = document.createElement("span");
    badge.className = "scn-badge";
    const unsaved = sceneUnsaved(sc);
    badge.dataset["state"] = unsaved ? "unsaved" : "saved";
    badge.textContent = unsaved ? "Not on the lamps" : "On the lamps";
    b.append(sw, text, badge);
    b.addEventListener("click", () => void openScene(sc));
    return b;
  }

  function row(e: StoredEffect): HTMLElement {
    const builtin = isBuiltinEffect(e.id);
    const tile = view.view() === "tiles";
    const thumb = document.createElement("span");
    thumb.className = "map-thumb fxhome-thumb";
    const media = document.createElement("span");
    media.className = "fxhome-thumb-media";
    media.setAttribute("aria-hidden", "true");
    const mirror = document.createElement("canvas");
    mirror.width = mirror.height = Math.min(256, Math.max(96, Math.round((tile ? 112 : 64) * window.devicePixelRatio || 0)));
    mirror.className = "fxhome-thumb-live";
    mirror.hidden = true;
    mirror.setAttribute("aria-hidden", "true");
    const control = document.createElement("button");
    control.className = "fxhome-playback";
    control.type = "button";
    control.hidden = true;
    control.addEventListener("click", () => {
      if (fixture && playingId() === e.id) nowPlaying.togglePreview(fixture.deviceId);
    });
    thumb.append(media, mirror);
    tiles.observe(media, e.id, e.source, e.scene);

    const info = document.createElement("span");
    info.className = "map-info";
    const name = document.createElement("span");
    name.className = "map-name";
    name.textContent = e.name;
    info.appendChild(name);
    const badge = document.createElement("span");
    badge.className = "fx-device-badge";
    badge.hidden = true;
    (tile ? thumb : name).append(badge);
    // Built-ins: one plain line about the look (their seed date means nothing).
    const blurb = starterBlurb(e.id);
    if (blurb) {
      const b = document.createElement("span");
      b.className = "fxhome-blurb";
      b.textContent = blurb;
      info.appendChild(b);
    } else if (!builtin) {
      const meta = document.createElement("span");
      meta.className = "map-meta metric";
      meta.textContent = shortDate(e.updatedAt);
      info.appendChild(meta);
    }
    if (e.tags.length > 0 && !builtin) {
      const tags = document.createElement("span");
      tags.className = "map-rowtags";
      tags.textContent = e.tags.map((t) => `#${t}`).join(" ");
      info.append(tags);
    }

    const open = libraryCard("map-row", e.id, () => openTune(e, refresh), thumb, info);
    open.setAttribute("aria-label", `Open ${e.name}`);
    if (tile) open.title = e.name;
    if (builtin) open.classList.add("fxhome-row--builtin");
    const r = document.createElement("div");
    r.className = "fxhome-row";
    r.append(open, control);
    cards.set(e.id, { control, mirror, badge });
    return r;
  }

  const unsubs: Array<() => void> = [];

  return {
    el,
    details: card,
    search: toolbar.el,
    // On the Scenes view the add button makes a scene.
    addAction: { label: "New effect", run: () => void (kind === "scenes" ? openScene(null) : newEffect()) },
    onMount: () => {
      document.addEventListener("visibilitychange", syncPolling);
      reduceMotion?.addEventListener("change", syncThumbnailMotion);
      unsubs.push(subscribeAppearance(syncThumbnailMotion));
      unsubs.push(appState.subscribe(syncConnection));
      unsubs.push(deviceEffects.subscribe(renderPlayback));
      unsubs.push(nowPlaying.subscribe(renderPlayback));
      unsubs.push(sceneStore.subscribe(() => {
        if (kind === "scenes") void refresh();
      }));
      syncConnection();
      return refresh();
    },
    onUnmount: () => {
      refreshVersion++;
      fixture = null;
      document.removeEventListener("visibilitychange", syncPolling);
      reduceMotion?.removeEventListener("change", syncThumbnailMotion);
      syncPolling();
      preview.dispose();
      toolbar.closeSort();
      tiles.dispose();
      cards.clear();
      for (const u of unsubs) u();
      unsubs.length = 0;
    },
  };
}

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
