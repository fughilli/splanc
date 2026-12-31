/**
 * Map Detail / mapping workspace (design doc §4.3 / §7.4) — the working surface
 * for a single captured map: inspect the 3D solve, edit + clean the skelgraph
 * topology, align a digital-twin mesh, send to a device, and export.
 *
 * Reuses MapView (3D), topology/extract.ts (unchanged, incl. cooperative
 * AbortSignal + onProgress), and net/client for upload/download. The topology
 * panel exposes the full ExtractOptions set behind a "Fine-tune" disclosure
 * with a single Cleanup knob up front (owner guidance in §9 Q4).
 */

import type { OutputMap, Topology } from "@ledmapper/protocol";
import {
  extractTopology,
  stripTopologyDebug,
  type ExtractOptions,
  type TopologyDebug,
} from "../../topology/extract";
import { fmtLen, summarizeTopologyDebug } from "../../topology/debugSummary";
import {
  autoscaleToUnitBox,
  mapBounds,
  recenterToCentroid,
  transformMap,
  type MapXform,
} from "../../geom/mapTransform";
import { MeshPanel } from "./meshPanel";
import { GroupsPanel, type GroupsPanelHandle } from "./groupsPanel";
import { deviceGroupsLink } from "./groupDevice";
import { MapView } from "../mapview";
import { Button, Card, Slider, TabHighlight, toast, icon, type IconName } from "../kit";
import { mapStore, type StoredMap } from "../../store/mapStore";
import { MAP_NOT_ON_LAMP_TEXT, mapNotOnLamp } from "../../store/mapNotOnLamp";
import { appState } from "../app/state";
import { openDeviceSheet } from "./deviceSheet";
import { openMapExportSheet } from "./mapExportSheet";
import type { Router, Screen } from "../app/router";
import { debugModeEnabled } from "../../store/debugMode";
import { captureBundleStore } from "../../store/captureBundleStore";
import { bundleFromSavedMap, deviceInfo } from "../../solver/captureBundle";
import { appBuildInfo } from "../../buildInfo";
import {
  calibrateRoute,
  deviceImuAvailability,
  deviceSupportsImuCalibration,
  knownImuAvailability,
} from "../../store/deviceMap";
import { calibrateFromDevice, deviceMaps, devicePreviewRecord } from "./deviceMapCard";
import { isPartialMap, PARTIAL_MAP_SEND_TEXT, PARTIAL_MAP_TEXT } from "../../geom/mapComplete";

// The five raw ExtractOptions and the single-knob "Cleanup" curve over them.
// Cleanup 0..1 sweeps the two perceptually-dominant knobs (radius + prune);
// Fine-tune reveals all five (owner: expose the full set + a reticle overlay).
interface RawOpts {
  radiusFactor: number;
  pruneFactor: number;
  loopFactor: number;
  simplifyFrac: number;
  maxPolyline: number;
  /** Tubiform contraction passes (0 = off); see topology/relax.ts. */
  relaxIterations: number;
}

const DEFAULTS: RawOpts = {
  radiusFactor: 2.5,
  pruneFactor: 3,
  loopFactor: 2,
  simplifyFrac: 0.5,
  maxPolyline: 64,
  relaxIterations: 0,
};

function cleanupToOptions(cleanup: number, base: RawOpts): RawOpts {
  // cleanup 0 = light touch (small radius, little pruning); 1 = aggressive.
  return {
    ...base,
    radiusFactor: 1.6 + cleanup * 4.4, // 1.6 .. 6.0
    pruneFactor: cleanup * 6, // 0 .. 6
  };
}

function editorPanel(id: string, contentClass = "") {
  const el = document.createElement("div");
  el.className = "detail-panel";
  el.id = `map-panel-${id}`;
  el.tabIndex = -1;
  el.inert = true;
  el.setAttribute("role", "region");
  el.setAttribute("aria-labelledby", `map-tool-${id}`);
  const content = document.createElement("div");
  content.className = `detail-panel-content ${contentClass}`.trim();
  el.append(content);
  return { el, content, tool: null as HTMLButtonElement | null };
}

export function MapDetailScreen(
  router: Router,
  mapId: string,
  opts: { topologyOpen?: boolean; groupsOpen?: boolean; preview?: boolean } = {},
): Screen & { title: HTMLElement; details: HTMLElement } {
  const title = document.createElement("span");
  title.className = "detail-title";
  title.textContent = opts.preview ? "Device map" : opts.topologyOpen ? "Topology" : opts.groupsOpen ? "Groups" : "Map";
  const el = document.createElement("div");
  el.className = "screen screen--detail";

  const canvas = document.createElement("canvas");
  canvas.className = "detail-canvas";
  canvas.width = 640;
  canvas.height = 420;

  const metaStrip = document.createElement("div");
  metaStrip.className = "detail-meta metric";

  // 3D view controls: toggle grid + world triad + camera path. Small round
  // buttons overlaid in the viewport corner (not eating scroll-column height).
  const viewToggles = document.createElement("div");
  viewToggles.className = "detail-viewtoggles";

  const stage = document.createElement("div");
  stage.className = "detail-stage";
  stage.append(canvas, viewToggles, metaStrip);

  const dock = document.createElement("div");
  dock.className = "detail-dock";
  const toolRow = document.createElement("div");
  toolRow.className = "detail-toolrow";
  toolRow.addEventListener("scroll", updateToolRowFade, { passive: true });
  const tools = document.createElement("div");
  tools.className = "detail-tools";
  tools.setAttribute("role", "group");
  tools.setAttribute("aria-label", opts.preview ? "Map actions" : "Map editor tools");
  const toolHighlight = TabHighlight();
  if (!opts.preview) tools.append(toolHighlight.el);
  toolRow.append(tools);
  // The editor's actions (Export, Push, …) get their own row under the panel
  // tabs, so on a phone they start on screen instead of past the tabs in one
  // scrolling strip. A preview has no panels: its few actions use the tool row.
  const actionRow = document.createElement("div");
  actionRow.className = "detail-toolrow detail-actionrow";
  actionRow.addEventListener("scroll", updateToolRowFade, { passive: true });
  const actions = opts.preview ? tools : document.createElement("div");
  if (!opts.preview) {
    actions.className = "detail-tools detail-actions";
    actions.setAttribute("role", "group");
    actions.setAttribute("aria-label", "Map actions");
    actionRow.append(actions);
  }

  const panels = {
    xform: editorPanel("xform", "detail-xform"),
    topo: editorPanel("topo"),
    // LED groups (docs/design/led-groups.md §7) — filled in load().
    groups: editorPanel("groups", "detail-groups"),
    mesh: editorPanel("mesh"),
  };
  type PanelId = keyof typeof panels;
  let activePanel: PanelId | null = null;
  let dockObserver: ResizeObserver | null = null;
  const panelRegion = document.createElement("div");
  panelRegion.className = "detail-panelregion";
  panelRegion.append(panels.xform.el, panels.topo.el, panels.groups.el, panels.mesh.el);
  if (!opts.preview) dock.append(panelRegion);
  dock.append(toolRow);
  if (!opts.preview) dock.append(actionRow);
  const controls = document.createElement("div");
  controls.className = "detail-controls";
  controls.append(dock);
  // The lamp doesn't have this map yet: why, and a way to send it again. Stays until the
  // lamp has confirmed the map (store/mapNotOnLamp.ts).
  const unsent = document.createElement("div");
  unsent.className = "detail-unsent";
  unsent.setAttribute("role", "status");
  unsent.hidden = true;
  const unsentText = document.createElement("p");
  const sendAgain = Button({ label: "Send again", onClick: () => void sendToDevice() });
  unsent.append(unsentText, sendAgain);
  el.append(stage, unsent, controls);
  let sending = false;
  let stopUnsent: (() => void)[] = [];
  let askedLamp: unknown = null;

  // The map + topology being edited live on `rec`/`currentTopology` (in memory);
  // transforms mutate those and re-render, and Save persists them. `dirty` gates
  // the Save button; Reset re-reads the stored record.
  let dirty = false;
  let disposed = false;

  let view: MapView | null = null;
  let stopCalibrationCheck: (() => void) | undefined;
  let rec: StoredMap | null = null;
  let currentTopology: Topology | null = null;
  let topoAbort: AbortController | null = null;
  let fineTune = false;
  let cleanup = 0.5;
  const raw = { ...DEFAULTS };

  let groups: GroupsPanelHandle | null = null;
  // Topology "Save" (floppy) — greyed until the working topology differs from the
  // one stored in the record. `storedTopoSig` is that record's signature.
  let topoSaveBtn: HTMLButtonElement | null = null;
  let storedTopoSig = "";
  // Transform "Save" tile — greyed until there are unsaved transform edits.
  let xformSaveTile: HTMLButtonElement | null = null;
  // Cleanup slider (the all-in-one) — greyed while the Fine-tune section is open,
  // since fine-tune drives the extraction directly then.
  let cleanupSliderEl: HTMLElement | null = null;
  let cleanupInput: HTMLInputElement | null = null;

  // Diagnostics (Debug section): master toggle gates the extra `debug: true`
  // compute; the three layer flags drive the MapView overlay. All off ⇒ no cost.
  let diagnostics = false;
  const debugFlags = { coincident: false, edges: false, chords: false };
  let lastDebug: TopologyDebug | null = null;
  // Stage scrubber: 0 = off (show the final topology); 1..N select stages[idx-1].
  let stageIdx = 0;

  // Show the currently-selected pipeline stage (or clear it when off / no report).
  const applyStage = (): void => {
    const stages = lastDebug?.stages ?? [];
    view?.setStage(stageIdx > 0 ? (stages[stageIdx - 1] ?? null) : null);
  };

  // Text pill toggle (used for in-panel diagnostics layer toggles).
  const setToggle = (label: string, on: boolean, fn: (v: boolean) => void): HTMLElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "toggle-chip" + (on ? " toggle-chip--on" : "");
    b.textContent = label;
    b.addEventListener("click", () => {
      on = !on;
      b.classList.toggle("toggle-chip--on", on);
      fn(on);
    });
    return b;
  };

  // Small round overlay toggle (icon + tooltip) for the viewport corner.
  const iconToggle = (
    name: IconName,
    title: string,
    on: boolean,
    fn: (v: boolean) => void,
  ): HTMLElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "viewtoggle" + (on ? " viewtoggle--on" : "");
    b.title = title;
    b.setAttribute("aria-label", title);
    b.setAttribute("aria-pressed", String(on));
    b.appendChild(icon(name));
    b.addEventListener("click", () => {
      on = !on;
      b.classList.toggle("viewtoggle--on", on);
      b.setAttribute("aria-pressed", String(on));
      fn(on);
    });
    return b;
  };

  // An icon+label action tile (shared `.k-actiontile` look). Toggle tiles get
  // their `--on` (accent) state driven by setActivePanel().
  const actionTile = (name: IconName, label: string, onClick: (event: MouseEvent) => void): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "k-actiontile";
    b.append(icon(name));
    const s = document.createElement("span");
    s.textContent = label;
    b.appendChild(s);
    b.addEventListener("click", onClick);
    return b;
  };

  const panelTool = (id: PanelId, name: IconName, label: string): HTMLButtonElement => {
    const panel = panels[id];
    const button = actionTile(name, label, (event) => {
      const next = activePanel === id ? null : id;
      setActivePanel(next);
      // The panel sits above its trigger in tab order. Move keyboard activation
      // into the panel so the next Tab reaches its controls.
      if (next && event.detail === 0) panel.el.focus({ preventScroll: true });
    });
    button.id = `map-tool-${id}`;
    button.setAttribute("aria-controls", panel.el.id);
    button.setAttribute("aria-expanded", "false");
    panel.tool = button;
    return button;
  };

  // Grey out a tile that can't run, keeping it visible: a tap says why (and its
  // tooltip does too) instead of the action disappearing without explanation.
  const disabledReason = (tile: HTMLElement, reason: string | null): HTMLElement => {
    if (reason === null) return tile;
    tile.classList.add("k-actiontile--unavailable");
    tile.title = reason;
    tile.setAttribute("aria-disabled", "true");
    tile.addEventListener(
      "click",
      (e) => {
        e.stopImmediatePropagation();
        toast(reason);
      },
      { capture: true },
    );
    return tile;
  };

  // A collapsible-section header: a chevron (rotates when open) + a label. The
  // caller wires the click to toggle its body and the `--open` class.
  const collapsibleHeader = (label: string, open: boolean): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "topo-disclosure" + (open ? " topo-disclosure--open" : "");
    b.setAttribute("aria-expanded", String(open));
    b.append(icon("chevron-down"));
    const s = document.createElement("span");
    s.textContent = label;
    b.appendChild(s);
    return b;
  };

  // Signature of a topology (cheap content fingerprint) so "Save" can grey out
  // when the working topology already matches the one stored on the record.
  const topoSig = (t: Topology | null): string => {
    if (!t || t.segments.length === 0) return "none";
    let verts = 0;
    let len = 0;
    for (const s of t.segments) {
      verts += s.polyline.length;
      len += s.length;
    }
    return `${t.segments.length}|${t.branchPoints.length}|${verts}|${len.toFixed(4)}|${t.associations.length}`;
  };
  const refreshTopoSave = (): void => {
    if (!topoSaveBtn) return;
    const cur = topoSig(currentTopology);
    topoSaveBtn.disabled = cur === "none" || cur === storedTopoSig;
  };
  const refreshXformSave = (): void => {
    if (xformSaveTile) xformSaveTile.disabled = !dirty;
  };

  async function load(): Promise<void> {
    if (opts.preview) return loadPreview();
    const saved = await mapStore.get(mapId);
    if (disposed) return;
    if (!saved) {
      controls.hidden = true;
      el.replaceChildren(Card("Map not found."));
      return;
    }
    rec = saved;
    paintUnsent();
    title.textContent = rec.name || "Map";
    title.title = title.textContent;
    appState.setSelectedMap(mapId);
    const map: OutputMap = rec.map;
    view = new MapView(canvas, map);
    // The hint line stops short of the view toggles in the top-right corner.
    view.hintRightInset = () => (viewToggles.offsetWidth ? viewToggles.offsetWidth + 8 : 0);
    view.setTrajectory(map.trajectory ?? null);
    view.setMesh(rec.mesh ?? null);
    view.start();
    metaStrip.textContent =
      `${map.ledCount} LEDs · rms ${(rec.rmsReprojPx || 0).toFixed(1)} px · ${new Date(rec.updatedAt).toLocaleDateString()}` +
      (isPartialMap(map) ? ` · ${PARTIAL_MAP_TEXT}` : "");

    // Seed the toggle pressed-state from the view's grid/triad, which MapView
    // initialised from the Appearance defaults — so an on-by-default overlay
    // shows the button lit and can be toggled back off from here.
    viewToggles.append(
      iconToggle("grid", "Grid", view.showGrid, (v) => setViewFlag("showGrid", v)),
      iconToggle("triad", "World triad", view.showTriad, (v) => setViewFlag("showTriad", v)),
      iconToggle("camera-path", "Camera path", false, (v) => {
        if (view) view.showTrajectory = v;
      }),
    );

    panels.mesh.content.append(MeshPanel(mapId, rec.mesh ?? null, (mesh) => view?.setMesh(mesh)));
    groups = GroupsPanel({
      mapId,
      map: () => rec!.map,
      topology: () => currentTopology ?? rec?.topology ?? null,
      view: () => view,
      screenEl: el,
      stage,
      initial: rec.groups ?? null,
      onLayout: () => refreshPanelHeight(),
    });
    panels.groups.content.append(groups.el);
    tools.append(
      panelTool("xform", "move", "Transform"),
      panelTool("topo", "tree", "Topology"),
      panelTool("groups", "groups", "Groups"),
      panelTool("mesh", "cube", "Digital twin"),
    );
    actions.append(
      // Export for other show software (TouchDesigner CSV / Chromatik .lxf).
      // Export and Push lead the action row, on screen at phone widths.
      actionTile("download", "Export", () => {
        if (rec) void exportMap(rec, currentTopology ?? rec.topology ?? null);
      }),
      actionTile("map-to-device", "Push", () => void sendToDevice()),
    );
    // Supplemental capture (FUG-112): re-scan and fuse into this map to fill
    // gaps / raise confidence. A map that kept its raw observations also gets a
    // joint re-solve; one without (pulled off a device, imported, captured
    // before FUG-112) is registered to its stored positions and fused with
    // them. Shown for every map; disabled (with the reason) only when it can't run.
    const noLeds = rec.map.leds.length === 0;
    actions.append(
      disabledReason(
        actionTile("camera", "Add scan", () =>
          router.navigate(`/capture?supplement=${encodeURIComponent(mapId)}`),
        ),
        noLeds ? "This map has no solved LEDs to register a new scan to." : null,
      ),
    );
    // Debug mode: turn this map's saved capture into a reproduction bundle
    // (Settings ▸ Debugging ▸ Mapping capture bundles) — how a run from before
    // bundles existed, or one that saved a degenerate map, can be replayed.
    // Needs the raw observations, so it's disabled (with why) without them.
    if (debugModeEnabled()) {
      actions.append(
        disabledReason(
          actionTile("alert", "Bundle", () => void saveCaptureBundle()),
          rec.supplementable
            ? null
            : "A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).",
        ),
      );
    }
    const imuLabel = rec.imuCalibration?.yawResolved ? "Recalibrate" : "Calibrate";
    addCalibrationAction(actions, imuLabel, () => router.navigate(calibrateRoute(mapId)));

    // Seed topology: prefer a stored one (pulled/imported maps carry it) over
    // re-extraction, matching §4.3 "skip re-extraction unless the user opts to".
    if (rec.topology && rec.topology.segments.length > 0) {
      // Strip a debug report a pre-fix save may have persisted alongside it.
      currentTopology = stripTopologyDebug(rec.topology);
      view.setTopology(currentTopology);
    }
    storedTopoSig = topoSig(rec.topology ?? null);
    buildTopoPanel();
    // Deep-linked / remounted onto the topology route: open the panel WITHOUT
    // navigating — navigating to the route we're already on would re-resolve the
    // router and remount this screen in an infinite loop (blank/thrashing page).
    if (opts.topologyOpen) setActivePanel("topo");
    else if (opts.groupsOpen) setActivePanel("groups");
  }

  // Read-only preview of the connected device's map, pulled into memory but not
  // saved (Maps tab ▸ On <device> ▸ Preview). Inspect it in 3D, export it, or
  // save it; editing and Calibrate IMU need a library copy, so they save first.
  function loadPreview(): void {
    rec = devicePreviewRecord();
    if (rec === null) {
      controls.hidden = true;
      el.replaceChildren(Card("Nothing to preview. Open the Maps tab with the device connected."));
      return;
    }
    const map: OutputMap = rec.map;
    view = new MapView(canvas, map);
    // The hint line stops short of the view toggles in the top-right corner.
    view.hintRightInset = () => (viewToggles.offsetWidth ? viewToggles.offsetWidth + 8 : 0);
    view.setTrajectory(map.trajectory ?? null);
    view.start();
    const counts = deviceMaps.lastPulled()?.info;
    metaStrip.textContent =
      `${map.ledCount} LEDs` +
      (counts?.mapped !== undefined ? ` · ${counts.mapped} mapped · ${counts.interpolated ?? 0} interpolated` : "");
    viewToggles.append(
      iconToggle("grid", "Grid", view.showGrid, (v) => setViewFlag("showGrid", v)),
      iconToggle("triad", "World triad", view.showTriad, (v) => setViewFlag("showTriad", v)),
    );
    if (rec.topology && rec.topology.segments.length > 0) {
      currentTopology = stripTopologyDebug(rec.topology);
      view.setTopology(currentTopology);
    }

    const note = document.createElement("p");
    note.className = "detail-preview-note";
    const partial = isPartialMap(map);
    note.textContent = partial
      ? PARTIAL_MAP_TEXT
      : `Preview of the map on ${counts?.deviceName ?? "the device"}. It hasn't been saved to your library.`;
    const save = Button({
      label: "Save to library",
      icon: "download",
      block: true,
      onClick: () => {
        save.disabled = true;
        const c = appState.client;
        if (!c?.isConnected) {
          toast("No device connected", { error: true });
          save.disabled = false;
          return;
        }
        void deviceMaps
          .save(c)
          .then((id) => {
            toast("Map saved to library");
            router.navigate(`/map/${id}`);
          })
          .catch((e: unknown) => {
            save.disabled = false;
            toast(`Couldn't save the map: ${e instanceof Error ? e.message : e}`, { error: true });
          });
      },
    });
    tools.append(
      actionTile("download", "Export", () => {
        if (rec) void exportMap(rec, currentTopology ?? null);
      }),
    );
    if (partial) {
      // Never saved (it could be sent back and replace the full map on the lamp).
      controls.prepend(Card(note));
      return;
    }
    addCalibrationAction(tools, "Calibrate", () => void calibrateFromDevice((r) => router.navigate(r)));
    controls.prepend(Card(note, save));
  }

  function addCalibrationAction(container: HTMLElement, label: string, run: () => void): void {
    if (disposed) return;
    const tile = actionTile("camera", label, run);
    tile.disabled = true;
    tile.classList.add("k-fade-disabled");
    let checkedClient: typeof appState.client = null;
    let checkedSession: string | undefined;
    let revision = 0;

    function sync(): void {
      const client = appState.client;
      const eligible = client?.isConnected && deviceSupportsImuCalibration(client.welcome) ? client : null;
      const session = eligible?.welcome?.sessionId;
      if (eligible === checkedClient && session === checkedSession) return;
      checkedClient = eligible;
      checkedSession = session;
      const check = ++revision;
      // Shown only once the sensor probe found an IMU (every firmware advertises
      // imu_extrinsic); the answer is kept per connection, so it doesn't flicker.
      const show = (imu: string | undefined): void => {
        if (imu === undefined) return;
        tile.disabled = imu !== "ready";
        if (imu === "none") tile.remove();
        else if (!tile.parentNode) container.append(tile);
      };
      tile.disabled = true;
      if (!eligible) {
        tile.remove();
        return;
      }
      const known = knownImuAvailability(eligible);
      if (known === undefined) tile.remove();
      show(known);
      void deviceImuAvailability(eligible).then((imu) => {
        if (check === revision) show(imu);
      });
    }

    const unsubscribe = appState.subscribe(sync);
    stopCalibrationCheck = () => {
      revision++;
      unsubscribe();
    };
    sync();
  }

  function setViewFlag(flag: "showGrid" | "showTriad", v: boolean): void {
    // MapView may not implement these yet; set defensively so the build stays
    // green whether or not the renderer has the grid/triad (owner request).
    if (view) (view as unknown as Record<string, boolean>)[flag] = v;
  }

  /** The export sheet, with the map's saved LED groups (the CSV's groups column):
   * read at click time, so groups saved in the panel since load are included. */
  const exportMap = async (r: NonNullable<typeof rec>, topology: Topology | null) => {
    const groups = (await mapStore.get(mapId).catch(() => undefined))?.groups ?? r.groups ?? null;
    openMapExportSheet({ name: r.name, map: r.map, topology, groups });
  };

  // Measure the content independently of the animated scrollport. CSS caps the
  // panel against the available height so the canvas always has room.
  function refreshPanelHeight(): void {
    const height = activePanel ? panels[activePanel].content.offsetHeight : 0;
    panelRegion.style.setProperty("--detail-panel-content-height", `${height}px`);
  }

  function positionToolHighlight(): void {
    toolHighlight.position(activePanel ? panels[activePanel].tool : null);
  }

  function updateToolRowFade(): void {
    for (const [row, group] of [[toolRow, tools], [actionRow, actions]] as const) {
      const { scrollLeft, scrollWidth, clientWidth } = row;
      const remaining = scrollWidth - clientWidth - scrollLeft;
      // Focusing a tool can scroll away the row's padding without hiding a button.
      const inset = group.querySelector("button")?.offsetLeft ?? 0;
      row.toggleAttribute("data-scroll-left", scrollLeft > inset + 1);
      row.toggleAttribute("data-scroll-right", remaining > inset + 1);
    }
  }

  function setActivePanel(which: PanelId | null): void {
    const previous = activePanel ? panels[activePanel] : null;
    const next = which ? panels[which] : null;
    if (previous?.el.contains(document.activeElement)) {
      (next?.tool ?? previous.tool)?.focus({ preventScroll: true });
    }
    activePanel = which;
    if (which === "xform" && !xformBuilt) {
      buildTransformPanel();
      xformBuilt = true;
    }
    for (const panel of Object.values(panels)) {
      const open = panel === next;
      panel.el.inert = !open;
      panel.el.classList.toggle("detail-panel--show", open);
      panel.tool?.classList.toggle("k-actiontile--on", open);
      panel.tool?.setAttribute("aria-expanded", String(open));
    }
    if (previous) dockObserver?.unobserve(previous.content);
    if (next) dockObserver?.observe(next.content);
    // Groups colours LEDs by group while its panel is open.
    el.classList.toggle("detail--groups-open", which === "groups");
    if (which === "groups") groups?.activate();
    else groups?.deactivate();
    refreshPanelHeight();
    positionToolHighlight();
    if (which === "topo" && currentTopology === null) void previewTopology();
  }

  // -- transform tools (translate / rotate / scale + auto-fixes) --------------
  // A purely local panel (no routing — it isn't deep-linked). Transforms mutate
  // the in-memory rec.map (+ currentTopology) and re-render; Save persists.
  let xformBuilt = false;

  function markDirty(): void {
    dirty = true;
    refreshTopoSave(); // a transform also moves/scales the topology
    refreshXformSave();
  }

  /** Apply a transform to the working map (and topology) and re-render. */
  function applyXform(x: MapXform): void {
    if (rec === null) return;
    const out = transformMap(rec.map, currentTopology ?? undefined, x);
    rec.map = out.map;
    if (out.topology) currentTopology = out.topology;
    view?.update(rec.map);
    if (currentTopology) view?.setTopology(currentTopology);
    markDirty();
  }

  /** Compose per-axis rotations (degrees) about the map centroid and apply. */
  function applyRotateXYZ(deg: [number, number, number]): void {
    if (rec === null) return;
    const pivot = pivotCentroid();
    let map = rec.map;
    let topo: Topology | undefined = currentTopology ?? undefined;
    let changed = false;
    (["x", "y", "z"] as const).forEach((axis, i) => {
      if (!deg[i]) return;
      const out = transformMap(map, topo, { rot: { axis, deg: deg[i]! }, pivot });
      map = out.map;
      topo = out.topology;
      changed = true;
    });
    if (!changed) return;
    rec.map = map;
    if (topo) currentTopology = topo;
    view?.update(rec.map);
    if (currentTopology) view?.setTopology(currentTopology);
    markDirty();
  }

  function pivotCentroid(): [number, number, number] {
    const b = rec ? mapBounds(rec.map) : null;
    return b ? b.centroid : [0, 0, 0];
  }

  function autoSnap(): void {
    if (rec === null) return;
    const out = recenterToCentroid(rec.map, currentTopology ?? undefined);
    rec.map = out.map;
    if (out.topology) currentTopology = out.topology;
    view?.update(rec.map);
    if (currentTopology) view?.setTopology(currentTopology);
    markDirty();
    toast("Centered on origin");
  }

  function autoScale(): void {
    if (rec === null) return;
    const out = autoscaleToUnitBox(rec.map, currentTopology ?? undefined);
    rec.map = out.map;
    if (out.topology) currentTopology = out.topology;
    view?.update(rec.map);
    if (currentTopology) view?.setTopology(currentTopology);
    markDirty();
    toast("Scaled to unit box");
  }

  async function resetEdits(): Promise<void> {
    const fresh = await mapStore.get(mapId);
    if (!fresh) return;
    rec = fresh;
    currentTopology =
      fresh.topology && fresh.topology.segments.length > 0 ? fresh.topology : null;
    view?.update(rec.map);
    view?.setTopology(currentTopology);
    dirty = false;
    refreshTopoSave();
    refreshXformSave();
    toast("Reverted edits");
  }

  async function saveEdits(): Promise<void> {
    if (rec === null || !dirty) return;
    await mapStore.setMap(mapId, rec.map, currentTopology ?? undefined);
    dirty = false;
    refreshXformSave();
    // The record now holds these edits, so the topology matches too.
    storedTopoSig = topoSig(currentTopology);
    refreshTopoSave();
    toast("Transform saved");
  }

  function buildTransformPanel(): void {
    // A labelled X/Y/Z entry row with an Apply button. `def` is the identity value
    // (0 for move/rotate deltas, 1 for scale) the fields reset to after applying.
    const xyzRow = (
      label: string,
      def: number,
      onApply: (v: [number, number, number]) => void,
    ): HTMLElement => {
      const row = document.createElement("div");
      row.className = "xform-row";
      const l = document.createElement("span");
      l.className = "xform-label";
      l.textContent = label;
      const fields = document.createElement("div");
      fields.className = "xform-fields";
      const inputs: HTMLInputElement[] = [];
      for (const axis of ["X", "Y", "Z"]) {
        const field = document.createElement("label");
        field.className = "xform-field";
        const cap = document.createElement("span");
        cap.textContent = axis;
        const inp = document.createElement("input");
        inp.type = "number";
        inp.step = "any";
        inp.inputMode = "decimal";
        inp.value = String(def);
        field.append(cap, inp);
        fields.append(field);
        inputs.push(inp);
      }
      const apply = Button({
        label: "Apply",
        onClick: () => {
          const v = inputs.map((i) => parseFloat(i.value) || def) as [number, number, number];
          onApply(v);
          inputs.forEach((i) => (i.value = String(def)));
        },
      });
      row.append(l, fields, apply);
      return row;
    };

    // Move / Rotate (deg, about the centroid) / Scale (per-axis, about the centroid).
    const move = xyzRow("Move", 0, (v) => applyXform({ translate: v }));
    const rotate = xyzRow("Rotate", 0, (v) => applyRotateXYZ(v));
    const scale = xyzRow("Scale", 1, (v) => applyXform({ scale: v, pivot: pivotCentroid() }));

    // Icon+label tools: Center (bullseye), Autoscale (fit-to-bounds), Reset, Save.
    xformSaveTile = actionTile("save", "Save", () => void saveEdits());
    const tools = document.createElement("div");
    tools.className = "xform-tools";
    tools.append(
      actionTile("center", "Center", autoSnap),
      actionTile("autoscale", "Autoscale", autoScale),
      actionTile("reset", "Reset", () => void resetEdits()),
      xformSaveTile,
    );

    panels.xform.content.append(move, rotate, scale, tools);
    refreshXformSave();
  }

  const summaryEl = document.createElement("div");
  summaryEl.className = "topo-summary metric";
  const progressEl = document.createElement("div");
  progressEl.className = "topo-progress";
  progressEl.style.display = "none";

  // Debug section: a summary line, a hint, and a compact coincident-pair list.
  const debugSummaryEl = document.createElement("div");
  debugSummaryEl.className = "topo-debug-summary metric";
  const debugHintEl = document.createElement("div");
  debugHintEl.className = "topo-debug-hint";
  debugHintEl.style.display = "none";
  debugHintEl.textContent =
    "Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.";
  const debugListEl = document.createElement("div");
  debugListEl.className = "topo-debug-list metric";

  /** Repaint the Debug section's summary/hint/list from the latest report. */
  function refreshDebugReport(): void {
    if (!diagnostics) {
      debugSummaryEl.textContent = "";
      debugSummaryEl.classList.remove("topo-debug-summary--warn");
      debugHintEl.style.display = "none";
      debugListEl.innerHTML = "";
      return;
    }
    if (lastDebug === null) {
      debugSummaryEl.textContent = "Diagnostics on — extracting…";
      debugSummaryEl.classList.remove("topo-debug-summary--warn");
      debugHintEl.style.display = "none";
      debugListEl.innerHTML = "";
      return;
    }
    const d = lastDebug;
    debugSummaryEl.textContent = summarizeTopologyDebug(d);
    // Prominent warning colour when there's a coincident pair (bridge suspect).
    debugSummaryEl.classList.toggle("topo-debug-summary--warn", d.coincident.length > 0);
    debugHintEl.style.display = d.coincident.length > 0 ? "" : "none";
    debugListEl.innerHTML = "";
    // Eyeball list of the closest coincident pairs (cap so it stays compact).
    const pairs = [...d.coincident].sort((a, b) => a.dist - b.dist).slice(0, 8);
    for (const p of pairs) {
      const row = document.createElement("div");
      row.className = "topo-debug-pair";
      row.textContent = `● coincident pair · ${fmtLen(p.dist)}`;
      debugListEl.append(row);
    }
    if (d.coincident.length > pairs.length) {
      const more = document.createElement("div");
      more.className = "topo-debug-pair topo-debug-pair--more";
      more.textContent = `…and ${d.coincident.length - pairs.length} more`;
      debugListEl.append(more);
    }
  }

  function buildTopoPanel(): void {
    const topoPanel = panels.topo.content;
    const head = document.createElement("div");
    head.className = "topo-head";
    head.textContent = "Topology";
    topoPanel.append(head, summaryEl);

    const cleanupSlider = Slider({
      label: "Cleanup",
      min: 0,
      max: 1,
      step: 0.02,
      value: cleanup,
      format: (v) => (v < 0.05 ? "light" : v > 0.95 ? "max" : v.toFixed(2)),
      onInput: (v) => {
        cleanup = v;
        void previewTopology();
      },
    });
    topoPanel.append(cleanupSlider.el);
    cleanupSliderEl = cleanupSlider.el;
    cleanupInput = cleanupSlider.input;

    // Fine-tune collapsible section: the full five ExtractOptions. While it's
    // open it drives the extraction directly, so the all-in-one Cleanup slider is
    // greyed out.
    const disclosure = collapsibleHeader("Fine-tune", fineTune);
    const fine = document.createElement("div");
    fine.className = "topo-fine";
    fine.style.display = fineTune ? "" : "none";
    const syncCleanup = (): void => {
      cleanupSliderEl?.classList.toggle("k-slider--disabled", fineTune);
      if (cleanupInput) cleanupInput.disabled = fineTune;
    };
    syncCleanup();
    disclosure.addEventListener("click", () => {
      fineTune = !fineTune;
      fine.style.display = fineTune ? "" : "none";
      disclosure.classList.toggle("topo-disclosure--open", fineTune);
      disclosure.setAttribute("aria-expanded", String(fineTune));
      syncCleanup();
    });
    const addRaw = (
      key: keyof RawOpts,
      label: string,
      min: number,
      max: number,
      step: number,
    ): void => {
      fine.append(
        Slider({
          label,
          min,
          max,
          step,
          value: raw[key],
          format: (v) => (step >= 1 ? String(Math.round(v)) : v.toFixed(1)),
          onInput: (v) => {
            raw[key] = v;
            void previewTopology(true);
          },
        }).el,
      );
    };
    addRaw("radiusFactor", "neighbour radius", 1.2, 8, 0.2);
    addRaw("pruneFactor", "prune spurs", 0, 8, 0.5);
    addRaw("loopFactor", "close loops", 0, 4, 0.2);
    addRaw("simplifyFrac", "simplify", 0, 2, 0.1);
    addRaw("maxPolyline", "max verts/segment", 4, 128, 4);
    addRaw("relaxIterations", "tube relax", 0, 20, 1);
    topoPanel.append(disclosure, fine, progressEl);

    // -- Debug collapsible section: diagnostics master + overlay layer toggles -
    const dbgDisclosure = collapsibleHeader("Debug", false);
    let dbgOpen = false;
    const dbgBody = document.createElement("div");
    dbgBody.className = "topo-fine topo-debug";
    dbgBody.style.display = "none";
    dbgDisclosure.addEventListener("click", () => {
      dbgOpen = !dbgOpen;
      dbgBody.style.display = dbgOpen ? "" : "none";
      dbgDisclosure.classList.toggle("topo-disclosure--open", dbgOpen);
      dbgDisclosure.setAttribute("aria-expanded", String(dbgOpen));
    });

    // Layer sub-toggles live in their own row; disabled visually until the
    // master Diagnostics toggle is on (they still work, just have no report).
    const layerRow = document.createElement("div");
    layerRow.className = "topo-debug-layers";
    const layerToggle = (
      label: string,
      key: keyof typeof debugFlags,
    ): HTMLElement =>
      setToggle(label, false, (v) => {
        debugFlags[key] = v;
        view?.setDebugOverlay(lastDebug, debugFlags);
      });
    layerRow.append(
      layerToggle("Flag coincident LEDs", "coincident"),
      layerToggle("Show graph edges", "edges"),
      layerToggle("Highlight loop-chords", "chords"),
    );
    // Stage scrubber: step through each pipeline stage's raw output. Names come
    // from the report; the pipeline always emits the same 7 in order.
    const STAGE_NAMES = [
      "k-NN graph",
      "MST forest",
      "loop chords",
      "prune + retrace",
      "segments",
      "merge junctions",
      "dissolve (final)",
    ];
    const stageLabel = (v: number): string =>
      v === 0 ? "off" : (lastDebug?.stages[v - 1]?.name ?? STAGE_NAMES[v - 1] ?? `stage ${v}`);
    const stageSlider = Slider({
      label: "Stage",
      min: 0,
      max: STAGE_NAMES.length,
      step: 1,
      value: stageIdx,
      format: stageLabel,
      onInput: (v) => {
        stageIdx = v;
        applyStage();
      },
    });
    stageSlider.el.classList.add("topo-debug-stage");

    const syncLayerRow = (): void => {
      layerRow.classList.toggle("topo-debug-layers--off", !diagnostics);
      stageSlider.el.classList.toggle("topo-debug-layers--off", !diagnostics);
    };
    syncLayerRow();

    const masterToggle = setToggle("Diagnostics", diagnostics, (v) => {
      diagnostics = v;
      syncLayerRow();
      if (v) {
        // Re-run with debug on so the report is available.
        void previewTopology();
      } else {
        // Off: drop the report + overlay + stage view and clear the section.
        lastDebug = null;
        stageIdx = 0;
        stageSlider.input.value = "0";
        stageSlider.setValueText(stageLabel(0));
        view?.setStage(null);
        view?.setDebugOverlay(null, debugFlags);
        refreshDebugReport();
      }
    });

    dbgBody.append(masterToggle, layerRow, stageSlider.el, debugSummaryEl, debugHintEl, debugListEl);
    topoPanel.append(dbgDisclosure, dbgBody);
    refreshDebugReport();

    // Just a Save (floppy) — pushing to the device is the top-level "Push" tile.
    // Greyed until the working topology differs from the one stored on the record.
    topoSaveBtn = Button({ label: "Save", icon: "save", onClick: () => void saveTopology() });
    const btns = document.createElement("div");
    btns.className = "topo-btns";
    btns.append(topoSaveBtn);
    topoPanel.append(btns);
    refreshTopoSave();
  }

  async function previewTopology(useFine = false): Promise<void> {
    if (rec === null || view === null) return;
    const map = rec.map;
    const options: ExtractOptions = useFine || fineTune ? { ...raw } : cleanupToOptions(cleanup, raw);
    // Only pay for the debug report when the master Diagnostics toggle is on.
    if (diagnostics) options.debug = true;
    topoAbort?.abort();
    const ac = new AbortController();
    topoAbort = ac;
    const delay = window.setTimeout(() => {
      if (topoAbort === ac) progressEl.style.display = "";
    }, 300);
    try {
      const topo = await extractTopology(map, options, {
        signal: ac.signal,
        onProgress: (frac) => (progressEl.textContent = `Extracting… ${Math.round(frac * 100)}%`),
      });
      if (ac.signal.aborted) return;
      topo.mapId = map.mapId;
      // The debug report only feeds the overlay below; the working topology is
      // what gets saved and sent, so it must be the plain wire message.
      currentTopology = stripTopologyDebug(topo);
      view.setTopology(currentTopology);
      // Refresh the diagnostics report + overlay (or clear it when Diagnostics
      // is off), then update the Debug section's summary + coincident list.
      lastDebug = diagnostics ? (topo.debug ?? null) : null;
      view.setDebugOverlay(lastDebug, debugFlags);
      applyStage(); // refresh the stage overlay against the new report
      refreshDebugReport();
      refreshTopoSave();
      const verts = topo.segments.reduce((n, s) => n + s.polyline.length, 0);
      const lenM = topo.segments.reduce((a, s) => a + s.length, 0);
      summaryEl.textContent =
        `${topo.branchPoints.length} junc · ${topo.segments.length} seg · ${verts} verts · ` +
        `${lenM.toFixed(2)} m · ${topo.associations.length}/${map.leds.length} LEDs`;
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) {
        toast(`Topology failed: ${e instanceof Error ? e.message : e}`, { error: true });
      }
    } finally {
      if (topoAbort === ac) {
        topoAbort = null;
        clearTimeout(delay);
        progressEl.style.display = "none";
      }
    }
  }

  async function saveTopology(): Promise<void> {
    if (currentTopology === null || currentTopology.segments.length === 0) {
      toast("No topology to save", { error: true });
      return;
    }
    await mapStore.setTopology(mapId, currentTopology);
    if (rec) rec.topology = currentTopology; // record now matches → Save greys out
    storedTopoSig = topoSig(currentTopology);
    refreshTopoSave();
    toast("Topology saved");
  }

  async function saveCaptureBundle(): Promise<void> {
    if (!rec) return;
    const obs = await mapStore.getObservations(mapId);
    if (!obs) {
      toast("This map kept no capture data", { error: true });
      return;
    }
    const bundle = bundleFromSavedMap({ name: rec.name, map: rec.map }, obs, {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      app: { version: appBuildInfo.version ?? null, gitCommit: appBuildInfo.gitCommit, gitDirty: appBuildInfo.gitDirty },
      solver: { version: null, wasmSha256: null },
      device: deviceInfo(),
    });
    const meta = await captureBundleStore.save(bundle);
    toast(
      meta
        ? `Capture bundle saved (${meta.outcome}) — Settings ▸ Debugging to export or share`
        : "Couldn't save the capture bundle",
      meta ? {} : { error: true },
    );
  }

  function paintUnsent(): void {
    if (disposed) return;
    const e = opts.preview || rec === null ? null : mapNotOnLamp.get(mapId);
    unsent.hidden = e === null;
    sendAgain.disabled = sending;
    if (e === null) return;
    const text = sending ? "Sending the map to the lamp…" : `${MAP_NOT_ON_LAMP_TEXT} ${e.reason}`;
    if (unsentText.textContent !== text) unsentText.textContent = text;
    // The answer to the upload was lost, not necessarily the map: ask the lamp, once per
    // connection, which map it holds.
    const client = appState.client;
    if (!e.maybeThere || sending || !client?.isConnected || askedLamp === client.welcome) return;
    askedLamp = client.welcome;
    void deviceMaps.probe(client).then((s) => {
      if (!disposed && "info" in s && s.info.mapId === rec?.map.mapId) mapNotOnLamp.clear(mapId);
    });
  }

  async function sendToDevice(): Promise<void> {
    if (sending) return;
    const client = appState.client;
    if (client === null || !client.isConnected) {
      toast("No device connected", { error: true });
      openDeviceSheet();
      return;
    }
    if (rec === null) return;
    if (isPartialMap(rec.map)) {
      // A lamp's partial copy (saved before the library refused them, or imported): sent,
      // it would replace the full map on the lamp.
      toast(PARTIAL_MAP_SEND_TEXT, { error: true, ms: 9000 });
      return;
    }
    sending = true;
    paintUnsent();
    try {
      // Owner (§9 Q3): the device should get both the 3D map AND the topology.
      const failed = await mapNotOnLamp.trySend(client, rec.map, mapNotOnLamp.get(mapId)?.maybeThere);
      mapNotOnLamp.record(mapId, failed);
      if (failed !== null) return; // the line above the tools says why
      if (currentTopology && currentTopology.segments.length > 0) {
        await client.submitTopology(currentTopology);
      }
      // A new map makes the device drop its groups (D-704): send this map's
      // saved groups back with it (same map, so the LED count matches).
      const saved = (await mapStore.get(mapId))?.groups ?? null;
      const link = deviceGroupsLink();
      if (saved && saved.groups.length > 0 && link.supported(client)) {
        await link.send(client, { ...saved, mapId: rec.map.mapId }, rec.map.ledCount);
        toast(`Sent to device with ${saved.groups.length} LED group${saved.groups.length === 1 ? "" : "s"}`);
      } else {
        toast("Sent to device");
      }
    } catch (e) {
      toast(`Send failed: ${e instanceof Error ? e.message : e}`, { error: true });
    } finally {
      sending = false;
      paintUnsent();
    }
  }

  return {
    el,
    title,
    details: controls,
    onMount: () => {
      dockObserver = new ResizeObserver(() => {
        updateToolRowFade();
        if (activePanel) {
          refreshPanelHeight();
          positionToolHighlight();
        }
      });
      dockObserver.observe(toolRow);
      dockObserver.observe(tools);
      if (!opts.preview) {
        dockObserver.observe(actionRow);
        dockObserver.observe(actions);
      }
      if (!opts.preview) stopUnsent = [mapNotOnLamp.subscribe(paintUnsent), appState.subscribe(paintUnsent)];
      void load();
    },
    onUnmount: () => {
      disposed = true;
      for (const stop of stopUnsent) stop();
      dockObserver?.disconnect();
      stopCalibrationCheck?.();
      topoAbort?.abort();
      groups?.dispose();
      view?.stop();
      view = null;
    },
  };
}
