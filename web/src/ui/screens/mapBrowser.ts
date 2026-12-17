/**
 * Map browser (design doc §4/§5.5 / §7.4) — search/filter/sort the local map
 * library, tap a row to open Map Detail, ⋯ for CRUD, FAB "+ New" → capture.
 * NEW screen (no equivalent in main.ts).
 */

import { ActionGrid, Button, Chip, EmptyState, IconButton, Sheet, confirmDialog, toast, icon } from "../kit";
import { mapStore, renderThumbnail, isThumbnailStale, type StoredMapSummary } from "../../store/mapStore";
import {
  decodeLibraryBundle,
  looksLikeLibraryBundle,
  type ConflictMode,
} from "../../store/mapBundle";
import { appendGrouped, openFolderPicker } from "./folders";
import { BridgeMapNote, DeviceMapCard } from "./deviceMapCard";
import { appState } from "../app/state";
import { setTabMenuItems } from "../app/tabMenu";
import { prefs } from "../../store/prefs";
import { saveFile } from "../saveFile";
import { librarySearch } from "./librarySearch";
import { openLibraryTextEditor } from "./libraryTextEditor";
import type { Router, Screen } from "../app/router";

type Sort = "updated" | "name" | "leds";

export function MapBrowserScreen(router: Router): Screen {
  const el = document.createElement("div");
  el.className = "screen screen--maps";

  let search = "";
  let activeTags: string[] = [];
  let sort: Sort = "updated";

  // Library import / export-all live in the app-bar ⋯ menu (below the divider,
  // as tab-context actions); registered on mount, cleared on unmount.
  const tabMenuItems = [
    { icon: "file-import" as const, label: "Import…", onClick: () => void importFromFile() },
    { icon: "file-export" as const, label: "Export library", onClick: () => void exportLibrary() },
    // Multi-fixture: place several mapped fixtures from one capture (room poses).
    { icon: "localize-room" as const, label: "Localize room…", onClick: () => router.navigate("/room") },
  ];

  const toolbar = librarySearch<Sort>({
    label: "Search maps",
    sorts: [["updated", "Recent"], ["name", "Name"], ["leds", "LEDs"]],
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

  // Circular icon-only FAB. Lives on document.body (NOT inside `el`): the
  // `.screen` enter animation applies a `transform`, which would make this
  // `position: fixed` button anchor to the animating screen and visibly snap
  // into place. Body-mounted, it's anchored to the viewport from frame one.
  const fab = document.createElement("button");
  fab.type = "button";
  fab.className = "fab library-fab";
  fab.title = "New map";
  fab.setAttribute("aria-label", "New map");
  fab.appendChild(icon("plus"));
  fab.addEventListener("click", () => startNewMap());

  // "New map": confirm the LED count before opening the camera. The strip
  // length drives the code-book, so it must be right before the flashing
  // starts — the capture screen has no way to change it mid-walk (FUG-62).
  function startNewMap(): void {
    const prefill =
      prefs.getCaptureLedCount() ?? appState.client?.welcome?.codeParams.ledCount ?? 64;
    const sheet = Sheet("New map");
    sheet.body.className = "sheet-form";
    const label = document.createElement("label");
    label.className = "k-field";
    const cap = document.createElement("span");
    cap.className = "k-field-label";
    cap.textContent = "Number of LEDs on the fixture";
    const input = document.createElement("input");
    input.type = "number";
    input.min = "1";
    input.step = "1";
    input.inputMode = "numeric";
    input.required = true;
    input.value = String(Math.max(1, prefill));
    label.append(cap, input);
    const hint = document.createElement("p");
    hint.className = "sheet-hint metric";
    hint.id = "new-map-led-count-hint";
    input.setAttribute("aria-describedby", hint.id);
    hint.setAttribute("aria-live", "polite");
    const countHint = "This is the strip length the device will flash and map.";
    hint.textContent = countHint;
    input.addEventListener("input", () => {
      if (!input.hasAttribute("aria-invalid")) return;
      input.removeAttribute("aria-invalid");
      hint.textContent = countHint;
    });
    const go = Button({
      label: "Start mapping",
      icon: "camera",
      block: true,
      onClick: () => {
        if (!input.validity.valid) {
          hint.textContent = "Enter a whole number of LEDs, starting at 1.";
          input.setAttribute("aria-invalid", "true");
          input.focus({ preventScroll: true });
          return;
        }
        const n = input.valueAsNumber;
        prefs.setCaptureLedCount(n);
        sheet.close();
        router.navigate(`/capture?leds=${n}`);
      },
    });
    sheet.body.append(label, hint, go);
    sheet.setPrimaryAction(go);
  }

  // Prompt for a file, then route it: a multi-map library bundle opens the
  // conflict-mode chooser; a single-map .binpb imports straight into the
  // library (same store path as a device pull) and opens.
  async function importFromFile(): Promise<void> {
    const file = await pickFile(".binpb,.mapbundle,application/octet-stream");
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (looksLikeLibraryBundle(bytes)) {
        openImportSheet(bytes);
        return;
      }
      const id = await mapStore.importBundle(bytes, { source: "import" });
      toast("Map imported");
      await refresh();
      router.navigate(`/map/${id}`);
    } catch (e) {
      toast(`Import failed: ${e instanceof Error ? e.message : e}`, { error: true });
    }
  }

  // Ask how same-name collisions should be handled, then import the bundle.
  function openImportSheet(bytes: Uint8Array): void {
    let count = 0;
    try {
      count = decodeLibraryBundle(bytes).length;
    } catch (e) {
      toast(`Import failed: ${e instanceof Error ? e.message : e}`, { error: true });
      return;
    }
    const sheet = Sheet(`Import ${count} map${count === 1 ? "" : "s"}`);
    const run = async (mode: ConflictMode, folder?: string): Promise<void> => {
      sheet.close();
      try {
        const opts = folder === undefined ? { mode } : { mode, folder };
        const r = await mapStore.importLibraryBundle(bytes, opts);
        const bits = [];
        if (r.imported) bits.push(`${r.imported} added`);
        if (r.overwritten) bits.push(`${r.overwritten} overwritten`);
        toast(bits.length ? `Imported (${bits.join(", ")})` : "Nothing to import");
        await refresh();
      } catch (e) {
        toast(`Import failed: ${e instanceof Error ? e.message : e}`, { error: true });
      }
    };
    sheet.body.append(
      ActionGrid([
        {
          label: "Overwrite same-name",
          icon: "download",
          onClick: () => void run("overwrite"),
        },
        {
          label: "Keep both (rename)",
          icon: "duplicate",
          onClick: () => void run("rename"),
        },
        {
          label: "Into new folder…",
          icon: "folder",
          onClick: () => {
            sheet.close();
            void mapStore.folders().then((existing) =>
              openFolderPicker({
                title: "Import into folder",
                current: "",
                existing,
                onPick: (folder) => void run("folder", folder),
              }),
            );
          },
        },
      ]),
    );
  }

  async function exportLibrary(): Promise<void> {
    try {
      const all = await mapStore.list();
      if (all.length === 0) {
        toast("No maps to export", { error: true });
        return;
      }
      const bytes = await mapStore.exportLibraryBundle();
      downloadBytes(bytes, "maps.mapbundle");
    } catch (e) {
      toast(`Export failed: ${e instanceof Error ? e.message : e}`, { error: true });
    }
  }

  // The connected device's own map, above the library (a fresh install's way to
  // the map a fixture already holds).
  const deviceCard = DeviceMapCard(router);
  const bridgeNote = BridgeMapNote();
  const overview = document.createElement("div");
  overview.className = "library-overview";
  overview.append(deviceCard.el);
  if (bridgeNote) overview.append(bridgeNote);
  el.append(toolbar, overview, tagRow, listEl);

  let refreshVersion = 0;
  async function refresh(): Promise<void> {
    const version = ++refreshVersion;
    const all = await mapStore.list();
    if (version !== refreshVersion) return;
    // Tag chips from all maps (not the filtered set) so filtering never hides
    // the very chip that would clear the filter.
    const tagCounts = new Map<string, number>();
    for (const m of all) for (const t of m.tags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
    tagRow.innerHTML = "";
    for (const [tag] of [...tagCounts.entries()].sort()) {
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

    const rows = await mapStore.list({ search, tags: activeTags, sort });
    if (version !== refreshVersion) return;
    listEl.innerHTML = "";
    if (rows.length === 0) {
      listEl.append(
        EmptyState({
          icon: "map",
          title: all.length === 0 ? "No maps yet — map a fixture" : "No maps match your search",
          action:
            all.length === 0
              ? Button({ label: "New map", icon: "plus", onClick: () => startNewMap() })
              : undefined,
        }),
      );
      return;
    }
    appendGrouped(listEl, rows, (m) => m.folder, row, { scope: "maps" });
  }

  function row(m: StoredMapSummary): HTMLElement {
    const r = document.createElement("div");
    r.className = "map-row";
    r.addEventListener("click", () => router.navigate(`/map/${m.id}`));

    const thumb = document.createElement("div");
    thumb.className = "map-thumb";
    // Show the cached image immediately when present (even if stale, to avoid an
    // icon flash), otherwise a placeholder icon.
    if (m.thumbnail) {
      const img = document.createElement("img");
      img.src = m.thumbnail;
      thumb.appendChild(img);
    } else {
      thumb.appendChild(icon("map"));
    }
    // (Re-)render lazily on first view when the thumbnail is missing or was
    // produced by an older engine (design doc §5.4/§9.7) — so a framing change
    // like FUG-81 retroactively refreshes thumbnails cached by the old grid/
    // triad renderer.
    if (isThumbnailStale(m)) void lazyThumb(m.id, thumb);

    const info = document.createElement("div");
    info.className = "map-info";
    const name = document.createElement("div");
    name.className = "map-name";
    name.textContent = m.name;
    const meta = document.createElement("div");
    meta.className = "map-meta metric";
    meta.textContent = `${m.ledCount} LEDs · rms ${m.rmsReprojPx.toFixed(1)}px · ${shortDate(m.updatedAt)}`;
    info.append(name, meta);
    if (m.tags.length > 0) {
      const tags = document.createElement("div");
      tags.className = "map-rowtags";
      tags.textContent = m.tags.map((t) => `#${t}`).join(" ");
      info.append(tags);
    }

    const more = IconButton("more", {
      title: "More",
      onClick: () => {},
    });
    more.addEventListener("click", (e) => {
      e.stopPropagation();
      openContextSheet(m);
    });

    r.append(thumb, info, more);
    return r;
  }

  function openContextSheet(m: StoredMapSummary): void {
    const sheet = Sheet(m.name);
    const act = (fn: () => void) => (): void => {
      sheet.close();
      fn();
    };
    sheet.body.append(
      ActionGrid([
        {
          label: "Rename",
          icon: "edit",
          onClick: act(() =>
            openLibraryTextEditor("Rename", "Map name", m.name, (v) => mapStore.rename(m.id, v).then(refresh)),
          ),
        },
        {
          label: "Description",
          icon: "edit",
          onClick: act(() =>
            openLibraryTextEditor("Description", "Map description", m.description, (v) =>
              mapStore.setDescription(m.id, v).then(refresh),
            ),
          ),
        },
        {
          label: "Tags",
          icon: "tag",
          onClick: act(() =>
            openLibraryTextEditor("Tags", "Map tags (space-separated)", m.tags.join(" "), (v) =>
              mapStore.setTags(m.id, v.split(/\s+/)).then(refresh),
            ),
          ),
        },
        {
          label: "Move",
          icon: "folder",
          onClick: act(() =>
            void mapStore.folders().then((existing) =>
              openFolderPicker({
                current: m.folder ?? "",
                existing,
                onPick: (folder) => void mapStore.setFolder(m.id, folder).then(refresh),
              }),
            ),
          ),
        },
        {
          label: "Duplicate",
          icon: "duplicate",
          onClick: act(() =>
            void mapStore.duplicate(m.id).then(() => {
              toast("Duplicated");
              void refresh();
            }),
          ),
        },
        { label: "Export", icon: "download", onClick: act(() => void exportMap(m)) },
        {
          label: "Delete",
          icon: "trash",
          variant: "danger",
          onClick: () => {
            void confirmDialog({
              title: "Delete map",
              message: `Delete "${m.name}"? This cannot be undone.`,
              confirmLabel: "Delete",
              danger: true,
            }).then((ok) => {
              if (!ok) return;
              sheet.close();
              void mapStore.delete(m.id).then(() => {
                toast("Deleted");
                void refresh();
              });
            });
          },
        },
      ]),
    );
  }

  return {
    el,
    onMount: () => {
      document.body.appendChild(fab);
      setTabMenuItems(tabMenuItems);
      deviceCard.refresh();
      void refresh();
    },
    onUnmount: () => {
      deviceCard.dispose();
      fab.remove();
      setTabMenuItems([]);
    },
  };
}

async function lazyThumb(id: string, thumb: HTMLElement): Promise<void> {
  const rec = await mapStore.get(id);
  if (!rec) return;
  const url = await renderThumbnail(rec.map, 128, rec.mesh).catch(() => "");
  if (!url) return;
  await mapStore.setThumbnail(id, url);
  thumb.innerHTML = "";
  const img = document.createElement("img");
  img.src = url;
  thumb.appendChild(img);
}

async function exportMap(m: StoredMapSummary): Promise<void> {
  try {
    const bytes = await mapStore.exportBundle(m.id);
    downloadBytes(bytes, `${m.name.replace(/[^\w.-]+/g, "_") || "map"}.binpb`);
  } catch (e) {
    toast(`Export failed: ${e instanceof Error ? e.message : e}`, { error: true });
  }
}

/** Open the OS file picker and resolve with the chosen file (or null). */
function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.style.display = "none";
    let settled = false;
    const done = (f: File | null): void => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(f);
    };
    input.addEventListener("change", () => done(input.files?.[0] ?? null));
    // Cancelling the dialog fires no 'change'; window regains focus instead.
    window.addEventListener(
      "focus",
      () => setTimeout(() => done(input.files?.[0] ?? null), 300),
      { once: true },
    );
    document.body.append(input);
    input.click();
  });
}

export function downloadBytes(bytes: Uint8Array, name: string): void {
  void saveFile(bytes, name, "application/octet-stream");
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
