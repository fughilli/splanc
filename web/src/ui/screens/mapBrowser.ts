/**
 * Map browser (design doc §4/§5.5 / §7.4) — search/filter/sort the local map
 * library, tap a row to inspect the map and open its editor, toolbar + → capture.
 * NEW screen (no equivalent in main.ts).
 */

import { ActionGrid, Button, Card, Chip, EmptyState, IconButton, Sheet, SheetField, SheetRow, confirmDialog, toast, icon } from "../kit";
import { mapNotOnLamp } from "../../store/mapNotOnLamp";
import { mapStore, renderThumbnail, isThumbnailStale, type StoredMapSummary } from "../../store/mapStore";
import { sampleMapCardTitle } from "../../store/sampleNames";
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
import { libraryViewControl } from "./libraryView";
import { formatMapCardDate, libraryCard, renderMapCardMeta } from "./libraryCard";
import { openLibraryTextEditor } from "./libraryTextEditor";
import type { Router, Screen } from "../app/router";
import type { AddAction } from "../app/shell";

type Sort = "updated" | "name" | "leds";

export function MapBrowserScreen(router: Router): Screen & { search: HTMLElement; addAction: AddAction; details: HTMLElement } {
  const el = document.createElement("div");
  el.className = "screen screen--maps";

  let search = "";
  let activeTags: string[] = [];
  let sort: Sort = "updated";

  // Library import / export-all live in the app drawer (below the divider,
  // as tab-context actions); registered on mount, cleared on unmount.
  const tabMenuItems = [
    { icon: "file-import" as const, label: "Import…", onClick: () => void importFromFile() },
    { icon: "file-export" as const, label: "Export library", onClick: () => void exportLibrary() },
    // Multi-fixture: place several mapped fixtures from one capture (room poses).
    { icon: "localize-room" as const, label: "Localize room…", onClick: () => router.navigate("/room") },
  ];

  const listEl = document.createElement("div");
  listEl.className = "maps-list";
  const view = libraryViewControl("maps", listEl, () => void refresh());

  const toolbar = librarySearch<Sort>({
    viewToggle: view.button,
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

  // "New map": confirm the LED count before opening the camera. The strip
  // length drives the code-book, so it must be right before the flashing
  // starts — the capture screen has no way to change it mid-walk (FUG-62).
  function startNewMap(): void {
    const prefill =
      prefs.getCaptureLedCount() ?? appState.client?.welcome?.codeParams.ledCount ?? 64;
    const sheet = Sheet("New map", { desktop: "details" });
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
          label: "Replace",
          icon: "download",
          onClick: () => void run("overwrite"),
        },
        {
          label: "Keep both",
          icon: "duplicate",
          onClick: () => void run("rename"),
        },
        {
          label: "Folder…",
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
  const emptyTitle = document.createElement("h2");
  emptyTitle.textContent = "No maps yet";
  const emptyHint = document.createElement("p");
  emptyHint.textContent = "Capture a fixture’s LED positions to use in effects.";
  const emptyLibrary = Card(
    emptyTitle,
    emptyHint,
    Button({ label: "New map", icon: "plus", block: true, onClick: startNewMap }),
  );
  emptyLibrary.classList.add("map-start-card");
  emptyLibrary.hidden = true;
  overview.append(emptyLibrary, deviceCard.el);
  if (bridgeNote) overview.append(bridgeNote);
  el.append(overview, tagRow, listEl);

  let refreshVersion = 0;
  async function refresh(): Promise<void> {
    const version = ++refreshVersion;
    const all = await mapStore.list();
    if (version !== refreshVersion) return;
    // Tag chips from all maps (not the filtered set) so filtering never hides
    // the very chip that would clear the filter.
    const tags = new Set(activeTags);
    for (const m of all) for (const tag of m.tags) tags.add(tag);
    tagRow.replaceChildren();
    for (const tag of [...tags].sort()) {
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
    emptyLibrary.hidden = all.length > 0 || Boolean(search.trim());
    listEl.innerHTML = "";
    if (rows.length === 0) {
      if (emptyLibrary.hidden) {
        listEl.append(EmptyState({ icon: "map", title: "No maps match your search" }));
      }
      return;
    }
    appendGrouped(listEl, rows, (m) => m.folder, row, { scope: "maps" });
  }

  function row(m: StoredMapSummary): HTMLElement {
    const thumb = document.createElement("span");
    thumb.className = "map-thumb";
    // Show the cached image immediately when present (even if stale, to avoid an
    // icon flash), otherwise a placeholder icon.
    if (m.thumbnail) {
      const img = document.createElement("img");
      img.src = m.thumbnail;
      img.alt = "";
      thumb.appendChild(img);
    } else {
      thumb.appendChild(icon("map"));
    }
    // (Re-)render lazily on first view when the thumbnail is missing or was
    // produced by an older engine (design doc §5.4/§9.7) — so a framing change
    // like FUG-81 retroactively refreshes thumbnails cached by the old grid/
    // triad renderer.
    if (isThumbnailStale(m)) queueThumb(m.id, thumb);

    const info = document.createElement("span");
    info.className = "map-info map-info--with-date";
    const name = document.createElement("span");
    name.className = "map-name";
    name.textContent = sampleMapCardTitle(m.deviceMapId, m.name);
    if (name.textContent !== m.name) name.title = m.name;
    const meta = document.createElement("span");
    meta.className = "map-meta metric";
    const rms = Number(m.rmsReprojPx.toFixed(1));
    renderMapCardMeta(meta, {
      ledCount: m.ledCount,
      detail: `rms ${rms}px`,
      date: formatMapCardDate(m.updatedAt),
    });
    info.append(name, meta);
    if (m.tags.length > 0) {
      const tags = document.createElement("span");
      tags.className = "map-rowtags";
      tags.textContent = m.tags.map((t) => `#${t}`).join(" ");
      info.append(tags);
    }

    const card = libraryCard("map-row", m.id, () => openMapSheet(m), thumb, info);
    if (view.view() === "tiles") card.title = name.textContent;
    return card;
  }

  function openMapSheet(m: StoredMapSummary): void {
    let current = m;
    let closed = false;
    const sheet = Sheet(sampleMapCardTitle(m.deviceMapId, m.name), {
      desktop: "details",
      onClose: () => { closed = true; },
    });
    sheet.body.className = "sheet-stack";
    sheet.actions.append(
      IconButton("edit", {
        title: "Rename map",
        onClick: () => openLibraryTextEditor("Rename map", "Map name", current.name, (name) =>
          updateDetails(mapStore.rename(m.id, name)),
        ),
      }),
      IconButton("duplicate", {
        title: "Duplicate map",
        onClick: () => void mapStore.duplicate(m.id).then(async (copy) => {
          if (!copy) return;
          await refresh();
          toast("Map duplicated");
        }).catch(() => toast("Couldn’t duplicate the map", { error: true })),
      }),
      IconButton("trash", { title: "Delete map", className: "k-sheet-danger", onClick: () => void remove() }),
    );
    const description = document.createElement("div");
    description.className = "sheet-section";
    const renderDetails = (): void => {
      sheet.title.textContent = sampleMapCardTitle(current.deviceMapId, current.name);
      sheet.subtitle.textContent = [
        `${current.ledCount} LEDs`,
        `RMS ${Number(current.rmsReprojPx.toFixed(1))} px`,
        formatMapCardDate(current.updatedAt, true),
      ].filter(Boolean).join(" · ");
      const descriptionRow = SheetRow({
        label: current.description ? "Description" : "Add description",
        ...(current.description ? { value: current.description } : {}),
        onClick: () => openLibraryTextEditor("Edit description", "Map description", current.description, (value) =>
          updateDetails(mapStore.setDescription(m.id, value)),
        ),
      });
      if (current.description) descriptionRow.classList.add("map-description-row");
      description.replaceChildren(descriptionRow);
      sheet.fields.replaceChildren(
        SheetField({
          label: "Folder",
          icon: "folder",
          value: current.folder ?? "",
          emptyLabel: "Add folder",
          onClick: () => void mapStore.folders().then((existing) => {
            if (closed) return;
            openFolderPicker({
              current: current.folder ?? "",
              existing,
              onPick: (folder) => void updateDetails(mapStore.setFolder(m.id, folder))
                .catch(() => toast("Couldn’t move the map", { error: true })),
            });
          }).catch(() => toast("Couldn’t load folders", { error: true })),
        }),
        SheetField({
          label: "Tags",
          icon: "tag",
          value: current.tags.map((tag) => `#${tag}`).join(" "),
          emptyLabel: "Add tags",
          onClick: () => openLibraryTextEditor("Edit tags", "Tags (space-separated)", current.tags.join(" "), (tags) =>
            updateDetails(mapStore.setTags(m.id, tags.split(/\s+/))),
          ),
        }),
      );
    };
    async function updateDetails(save: Promise<void>): Promise<void> {
      await save;
      await refresh();
      const saved = await mapStore.getSummary(m.id);
      if (!saved || closed) return;
      current = saved;
      renderDetails();
    }
    renderDetails();
    sheet.body.append(
      description,
      SheetRow({ label: "Export map bundle", icon: "download", onClick: () => void exportMap(current) }),
    );
    sheet.footer.append(
      Button({
        label: "Open map details",
        icon: "map",
        block: true,
        onClick: () => {
          sheet.close();
          router.navigate(`/map/${m.id}`);
        },
      }),
    );
    async function remove(): Promise<void> {
      const ok = await confirmDialog({
        title: "Delete map",
        message: `Delete “${current.name}”? This cannot be undone.`,
        confirmLabel: "Delete",
        danger: true,
      });
      if (!ok) return;
      try {
        await mapStore.delete(m.id);
        mapNotOnLamp.clear(m.id, true);
        sheet.close();
        await refresh();
        toast("Map deleted");
      } catch {
        toast("Couldn’t delete the map", { error: true });
      }
    }
  }

  return {
    el,
    details: overview,
    search: toolbar.el,
    addAction: { label: "New map", run: startNewMap },
    onMount: () => {
      setTabMenuItems(tabMenuItems);
      deviceCard.refresh();
      return refresh();
    },
    onUnmount: () => {
      deviceCard.dispose();
      toolbar.closeSort();
      setTabMenuItems([]);
    },
  };
}

// One at a time: a new thumbnail engine makes every map in the library stale at once.
let thumbQueue: Promise<void> = Promise.resolve();
function queueThumb(id: string, thumb: HTMLElement): void {
  thumbQueue = thumbQueue.then(() => (thumb.isConnected ? lazyThumb(id, thumb) : undefined)).catch(() => {});
}

async function lazyThumb(id: string, thumb: HTMLElement): Promise<void> {
  const rec = await mapStore.get(id);
  if (!rec) return;
  const url = await renderThumbnail(rec.map, undefined, rec.mesh).catch(() => "");
  if (!url) return;
  await mapStore.setThumbnail(id, url);
  thumb.innerHTML = "";
  const img = document.createElement("img");
  img.src = url;
  img.alt = "";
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
