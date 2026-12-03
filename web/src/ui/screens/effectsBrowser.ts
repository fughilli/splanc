/**
 * Effects browser (the #/effects tab) — the effect library workspace: browse,
 * create, edit, and test shader effects. Replaces the old pulse/flood-simulator
 * Effects tab.
 *
 * This is the app's home (docs/ux/oobe-review.md): a fixture card on top (what
 * the app is connected to, and the next step), then the library in sections —
 * Starters, Examples, Your effects. Tapping an effect plays it on the fixture
 * and opens the tune sheet (effectTune.ts), which also leads to the code editor
 * and the item's library actions. Search + tag chips (the user's own tags) filter
 * to a flat list. The toolbar's "+" creates a new effect.
 */

import { Button, Chip, EmptyState, icon } from "../kit";
import { effectStore, isBuiltinEffect, type StoredEffect } from "../../store/effectStore";
import { deviceEffects } from "../../store/deviceEffects";
import { deviceStore } from "../../store/deviceStore";
import { appState } from "../app/state";
import { EffectPreviewTiles } from "./effectPreviewTiles";
import { appendGrouped } from "./folders";
import { isAiConfigured } from "../../effects/ai/provider";
import { openModelSetup } from "./aiTierSheet";
import { setTabMenuItems, type TabMenuItem } from "../app/tabMenu";
import { getAppearance } from "../../store/appearance";
import { effectSections, fixtureCard, starterBlurb, userTags } from "../../effects/quickPlay";
import { nowPlaying } from "../../store/nowPlaying";
import { openEffectTune } from "./effectTune";
import { openDeviceSheet } from "./deviceSheet";
import { installEffectsHomeStyles } from "./effectsHome.css";
import { librarySearch } from "./librarySearch";
import { libraryCard } from "./libraryCard";
import type { Router, Screen } from "../app/router";
import type { AddAction } from "../app/shell";

interface PlaybackState {
  playingId: string | null;
  onDeviceIds: ReadonlySet<string>;
  deviceName: string;
}

type Sort = "updated" | "name";

export function EffectsBrowserScreen(router: Router): Screen & { search: HTMLElement; addAction: AddAction; details: HTMLElement } {
  installEffectsHomeStyles();
  const el = document.createElement("div");
  el.className = "screen screen--effects-lib";

  // Library names by id, for the fixture card's "Playing …" line.
  let namesById = new Map<string, string>();

  // -- fixture card: what the app is connected to + the one next step --------
  const card = document.createElement("section");
  card.className = "fxhome-card library-overview";
  function renderCard(): void {
    const devId = deviceStore.activeId();
    const playingId = appState.client?.isConnected ? nowPlaying.get(devId) : null;
    const m = fixtureCard({
      state: appState.status.state,
      deviceName: appState.client?.welcome?.deviceName || deviceStore.active()?.label || null,
      playing: playingId ? namesById.get(playingId) ?? null : null,
    });
    card.dataset["kind"] = m.kind;
    const head = document.createElement("div");
    head.className = "fxhome-card-head";
    const dot = document.createElement("span");
    dot.className = "fxhome-card-dot";
    const title = document.createElement("h2");
    title.className = "fxhome-card-title";
    title.textContent = m.title;
    head.append(dot, title);
    const body = document.createElement("p");
    body.className = "fxhome-card-body";
    body.textContent = m.body;
    card.replaceChildren(head, body);
    if (m.action) {
      card.append(Button({ label: m.action.label, block: true, onClick: () => openDeviceSheet() }));
    }
  }

  // Ask the device what it's running (an effect played from another phone, or
  // before this session) so the card + "Playing" badge are right on arrival.
  let askedClient: unknown = null;
  function hydratePlaying(): void {
    const c = appState.client;
    if (!c?.isConnected || askedClient === c) return;
    askedClient = c;
    const devId = deviceStore.activeId();
    void c
      .getEffectUniforms()
      .then((r) => {
        if (appState.client !== c || deviceStore.activeId() !== devId || !c.isConnected) return;
        if (r.effectId && !nowPlaying.get(devId)) nowPlaying.set(devId, r.effectId);
      })
      .catch(() => undefined);
  }

  let search = "";
  let activeTags: string[] = [];
  let sort: Sort = "updated";

  let playback: PlaybackState = { playingId: null, onDeviceIds: new Set(), deviceName: "device" };
  const playbackRows = new Set<(state: PlaybackState) => void>();

  function renderPlayback(): void {
    const client = appState.client;
    const devId = client?.isConnected ? deviceStore.activeId() : null;
    playback = {
      playingId: nowPlaying.get(devId),
      onDeviceIds: new Set(deviceEffects.list(devId)),
      deviceName: client?.welcome?.deviceName || deviceStore.active()?.label || "device",
    };
    renderCard();
    for (const update of playbackRows) update(playback);
  }

  // Lazily renders each effect's 64×64 preview clip into its thumbnail when the
  // row scrolls into view, one render at a time (FUG-80).
  const tiles = new EffectPreviewTiles();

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

  const tabMenuItems: TabMenuItem[] = [
    {
      icon: "effect-to-device",
      label: "Show mode",
      onClick: () => router.navigate("/show"),
      desktop: "sidebar",
    },
  ];
  if (!isAiConfigured()) {
    tabMenuItems.push({ icon: "sparkles", label: "Set up AI", onClick: () => void openModelSetup(), desktop: "sidebar" });
  }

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
    namesById = new Map(all.map((e) => [e.id, e.name]));
    renderCard();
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
    // Rebuilding the list: drop the old tiles' observers/URLs before re-observing.
    tiles.reset();
    playbackRows.clear();
    listEl.replaceChildren();

    if (rows.length === 0 && all.length === 0) {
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
    // Ephemeral device section first (only when unfiltered, so the search view
    // stays a flat match list), then the normal folder-grouped library.
    if (search || activeTags.length > 0) {
      appendGrouped(listEl, rows, (e) => e.folder, row, { scope: "effects" });
      return;
    }
    // (No FUG-110 "On <device>" list here any more: the fixture card and the
    // Playing mark say what's on the lights; the green dot marks effects sent.)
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
    thumb.className = "map-thumb";
    thumb.appendChild(icon("sparkles"));
    // Lazily swap the placeholder icon for a looping 64×64 preview clip — gated
    // behind the experimental "Render FX previews" flag (off by default: the
    // preview rendering is slow/buggy on mobile). Off keeps the static icon.
    if (getAppearance().renderFxPreviews) tiles.observe(thumb, e.id, e.source);

    const info = document.createElement("span");
    info.className = "map-info";
    const name = document.createElement("span");
    name.className = "map-name";
    name.textContent = e.name;
    info.appendChild(name);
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
    const playing = document.createElement("span");
    playing.className = "fxhome-playing";
    playing.textContent = "Playing";
    const badge = document.createElement("span");
    badge.className = "fx-device-badge";
    let tags: HTMLElement | null = null;
    if (e.tags.length > 0 && !builtin) {
      tags = document.createElement("span");
      tags.className = "map-rowtags";
      tags.textContent = e.tags.map((t) => `#${t}`).join(" ");
      info.append(tags);
    }

    const r = libraryCard("map-row", () => openEffectTune(router, e, refresh), thumb, info);
    if (builtin) r.classList.add("fxhome-row--builtin");

    const updatePlayback = (state: PlaybackState): void => {
      const isPlaying = state.playingId === e.id;
      r.classList.toggle("fxhome-row--playing", isPlaying);
      if (isPlaying && !playing.parentNode) info.insertBefore(playing, tags);
      if (!isPlaying) playing.remove();

      if (state.onDeviceIds.has(e.id) && !isPlaying) {
        const label = "On " + state.deviceName;
        if (badge.title !== label) {
          badge.title = label;
          badge.setAttribute("aria-label", label);
        }
        if (!badge.parentNode) name.append(badge);
      } else {
        badge.remove();
      }
    };
    playbackRows.add(updatePlayback);
    updatePlayback(playback);

    return r;
  }

  const unsubs: Array<() => void> = [];

  return {
    el,
    details: card,
    search: toolbar.el,
    addAction: { label: "New effect", run: () => void newEffect() },
    onMount: () => {
      setTabMenuItems(tabMenuItems);
      unsubs.push(
        appState.subscribe(() => {
          hydratePlaying();
          renderPlayback();
        }),
      );
      unsubs.push(deviceEffects.subscribe(renderPlayback));
      unsubs.push(nowPlaying.subscribe(renderPlayback));
      renderPlayback();
      hydratePlaying();
      void refresh();
    },
    onUnmount: () => {
      refreshVersion++;
      playbackRows.clear();
      toolbar.closeSort();
      tiles.dispose();
      setTabMenuItems([]);
      for (const u of unsubs) u();
      unsubs.length = 0;
    },
  };
}

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
