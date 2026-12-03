/**
 * Effects browser (the #/effects tab) — the effect library workspace: browse,
 * create, edit, and test shader effects. Replaces the old pulse/flood-simulator
 * Effects tab.
 *
 * The fixture overview shows live playback next to the effect library. The
 * current thumbnail controls playback, and each card opens the shared effect
 * details with its adjustments, editor, and library actions.
 */

import { Button, Chip, EmptyState, icon, toast } from "../kit";
import { sheetFocusTarget } from "../kit/details";
import { effectStore, isBuiltinEffect, type StoredEffect } from "../../store/effectStore";
import { deviceEffects } from "../../store/deviceEffects";
import { deviceSupportsStoredMap } from "../../store/deviceMap";
import { deviceStore } from "../../store/deviceStore";
import { appState } from "../app/state";
import { EffectThumbnailLoops } from "./effectThumbnailLoops";
import { EffectFixturePreview, type FixtureLayout } from "./effectFixturePreview";
import { appendGrouped } from "./folders";
import { getAppearance } from "../../store/appearance";
import { effectSections, fixtureCard, starterBlurb, userTags } from "../../effects/quickPlay";
import { nowPlaying } from "../../store/nowPlaying";
import { compileEffectForPlayback, openEffectTune } from "./effectTune";
import { deviceMaps } from "./deviceMapCard";
import { openDeviceSheet } from "./deviceSheet";
import { installEffectsHomeStyles } from "./effectsHome.css";
import { librarySearch } from "./librarySearch";
import { libraryCard } from "./libraryCard";
import { withDeviceLock } from "../../effects/devicePerf";
import { ServerErrorReply, type LedMapperClient } from "../../net/client";
import { inLoader } from "../../net/otaUpdate";
import type { UniformValueFlat } from "../../net/proto";
import type { Router, Screen } from "../app/router";
import type { AddAction } from "../app/shell";

type Sort = "updated" | "name";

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
  paused: Playback | null;
  pending: string | null;
  reading: boolean;
  revision: number;
}

interface EffectCard {
  control: HTMLButtonElement;
  mirror: HTMLCanvasElement;
  badge: HTMLElement;
}

export function EffectsBrowserScreen(router: Router): Screen & { search: HTMLElement; addAction: AddAction; details: HTMLElement } {
  installEffectsHomeStyles();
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
  const selectedId = (): string | null => playingId() ?? fixture?.paused?.id ?? null;

  function updatePreview(): void {
    const id = selectedId();
    const playback = playingId() ? fixture?.playback : fixture?.paused;
    preview.update(
      id ? effectsById.get(id) ?? null : null,
      fixture?.layout ?? null,
      !!playingId(),
      playback && playback.id === id ? playback.uniforms : [],
      id ? cards.get(id)?.mirror ?? null : null,
    );
  }

  function renderCard(): void {
    const id = selectedId();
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
      const status = playingId() ? "Playing" : "Paused";
      body.textContent = fixture?.loadingLayout
        ? `${status} · Loading fixture layout…`
        : fixture?.layout ? status : `${status} · Sample preview`;
      summary.append(current);
    } else {
      body.textContent = playingId() ? "Playing an effect outside your library." : m.body;
    }
    summary.append(body);
    if (m.action) {
      summary.append(Button({ label: m.action.label, block: true, onClick: () => openDeviceSheet() }));
    }
  }

  function renderPlayback(): void {
    renderCard();
    const active = playingId();
    const current = selectedId();
    const onDevice = new Set(fixture ? deviceEffects.list(fixture.deviceId) : []);
    for (const [id, row] of cards) {
      const effect = effectsById.get(id);
      if (!effect) continue;
      const mode = id === active ? "pause" : "play";
      row.badge.hidden = id === active || !onDevice.has(id);
      row.badge.title = `On ${fixture?.client.welcome?.deviceName || deviceStore.active()?.label || "device"}`;
      row.badge.setAttribute("aria-label", row.badge.title);
      row.control.hidden = id !== current;
      if (row.control.hidden) continue;
      row.control.setAttribute("aria-disabled", String(!!fixture?.pending));
      if (row.control.dataset["mode"] !== mode) {
        row.control.dataset["mode"] = mode;
        row.control.setAttribute("aria-label", `${mode === "pause" ? "Pause" : "Play"} ${effect.name}`);
        row.control.replaceChildren(icon(mode));
      }
    }
    updatePreview();
  }

  async function readPlayback(target: Fixture): Promise<void> {
    if (target.reading || target.pending || document.hidden) return;
    target.reading = true;
    const revision = target.revision;
    const previousId = playingId();
    try {
      const result = await target.client.getEffectUniforms().catch((err: unknown) => {
        if (err instanceof ServerErrorReply && err.code === "no_effect") return null;
        throw err;
      });
      if (fixture !== target || target.revision !== revision || playingId() !== previousId) return;
      const id = result?.effectId || null;
      target.playback = id ? { id, uniforms: result?.current ?? [] } : null;
      if (id) target.paused = null;
      if (previousId !== id) nowPlaying.set(target.deviceId, id);
      else updatePreview();
    } catch {
      // A transient read failure keeps the most recently confirmed playback.
    } finally {
      target.reading = false;
    }
  }

  async function loadLayout(target: Fixture): Promise<void> {
    try {
      const { bundle: { map, topology } } = await deviceMaps.pull(target.client);
      if (map?.leds.length) target.layout = { map, topology };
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
    if (!client?.isConnected || !deviceId || appState.status.state !== "connected" || inLoader(client.welcome)) {
      fixture = null;
      clearInterval(pollTimer);
      pollTimer = undefined;
    } else if (fixture?.client !== client || fixture.deviceId !== deviceId || fixture.session !== session) {
      clearInterval(pollTimer);
      const target: Fixture = {
        client,
        deviceId,
        session,
        layout: null,
        loadingLayout: deviceSupportsStoredMap(client.welcome),
        playback: null,
        paused: null,
        pending: null,
        reading: false,
        revision: 0,
      };
      fixture = target;
      void readPlayback(target);
      if (target.loadingLayout) void loadLayout(target);
      pollTimer = setInterval(() => void readPlayback(target), 2000);
    }
    renderPlayback();
  }

  async function togglePlayback(e: StoredEffect): Promise<void> {
    const target = fixture;
    if (!target || target.pending || selectedId() !== e.id) return;
    const { client, deviceId } = target;
    const isCurrent = (): boolean => fixture === target && appState.client === client && client.isConnected;
    const pausing = playingId() === e.id;
    target.pending = e.id;
    target.revision++;
    renderPlayback();
    try {
      const compiled = pausing ? null : await compileEffectForPlayback(e.source);
      if (compiled && !compiled.ok) throw new Error("Open it in the editor to fix the effect.");
      await withDeviceLock(async () => {
        if (!isCurrent()) return;
        if (!compiled) {
          if (playingId() !== e.id) return;
          await client.setEffect("");
          if (!isCurrent()) return;
          target.paused = target.playback?.id === e.id ? target.playback : { id: e.id, uniforms: [] };
          target.playback = null;
          nowPlaying.set(deviceId, null);
          return;
        }
        const uniforms = target.paused?.id === e.id ? target.paused.uniforms : [];
        await client.submitEffect(e.id, compiled.bytecode, true);
        if (!isCurrent()) return;
        if (uniforms.length) client.setUniforms(uniforms);
        target.paused = null;
        target.playback = { id: e.id, uniforms };
        deviceEffects.markSent(deviceId, e.id);
        nowPlaying.set(deviceId, e.id);
      });
    } catch (err) {
      if (isCurrent()) {
        const why = err instanceof Error ? err.message : String(err);
        toast(`Couldn't ${pausing ? "pause" : "play"} ${e.name}. ${why}`, { error: true });
      }
    } finally {
      target.pending = null;
      if (isCurrent()) {
        renderPlayback();
        void readPlayback(target);
      }
    }
  }

  let search = "";
  let activeTags: string[] = [];
  let sort: Sort = "updated";

  const animateThumbnails = getAppearance().animateEffectThumbnails &&
    !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const tiles = new EffectThumbnailLoops(animateThumbnails);

  const toolbar = librarySearch<Sort>({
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

  const listEl = document.createElement("div");
  listEl.className = "maps-list";

  async function newEffect(): Promise<void> {
    const id = await effectStore.create({ name: "New effect" });
    router.navigate(`/effects/edit/${id}`);
  }

  el.append(card, tagRow, listEl);

  let refreshVersion = 0;
  async function refresh(): Promise<void> {
    const version = ++refreshVersion;
    const all = await effectStore.list();
    if (version !== refreshVersion) return;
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

    const rows = await effectStore.list({ search, tags: activeTags, sort });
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

  function row(e: StoredEffect): HTMLElement {
    const builtin = isBuiltinEffect(e.id);
    const thumb = document.createElement("span");
    thumb.className = "map-thumb fxhome-thumb";
    const media = document.createElement("span");
    media.className = "fxhome-thumb-media";
    media.setAttribute("aria-hidden", "true");
    const mirror = document.createElement("canvas");
    mirror.width = 96;
    mirror.height = 96;
    mirror.className = "fxhome-thumb-live";
    mirror.hidden = true;
    mirror.setAttribute("aria-hidden", "true");
    const control = document.createElement("button");
    control.className = "fxhome-playback";
    control.type = "button";
    control.hidden = true;
    control.addEventListener("click", () => void togglePlayback(e));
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
    name.append(badge);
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

    const open = libraryCard("map-row", e.id, () => openEffectTune(router, e, refresh), thumb, info);
    open.setAttribute("aria-label", `Open ${e.name}`);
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
    addAction: { label: "New effect", run: () => void newEffect() },
    onMount: () => {
      unsubs.push(appState.subscribe(syncConnection));
      unsubs.push(deviceEffects.subscribe(renderPlayback));
      unsubs.push(nowPlaying.subscribe(renderPlayback));
      syncConnection();
      void refresh();
    },
    onUnmount: () => {
      refreshVersion++;
      fixture = null;
      clearInterval(pollTimer);
      pollTimer = undefined;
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
