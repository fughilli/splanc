/**
 * Connection sheet, Devices library, and device details (design doc §6.2 / §7.4).
 * The header opens the current connection and its setup actions. The device list shows
 * known devices by name, shows reachability (probed over the wss the app already
 * uses — a device answers `welcome` with its MAC + name), and lets the user
 * connect, re-discover over Bluetooth when unreachable, rename, and forget.
 *
 * Fixtures on the network are found by themselves (net/discovery.ts: native mDNS
 * in the iOS app, a paired bridge's view, the background prober): known ones
 * light up as reachable with their current address, new ones are listed under
 * "On this network" with a Connect button. Nothing to pull down or refresh.
 * Adding one more goes through the one labelled "Connect a fixture" button (the
 * connect picker, shared with the welcome screen), with "Flash a new device" on
 * its own row below it (D-72).
 *
 * The connected fixture's row leads on with one primary "Choose an effect" (the
 * Effects tab), so connecting here is never a dead end. Known fixtures that were
 * looked for and not found go in a collapsed "Inactive" section at the bottom, with
 * ONE note on what to do (a network move needs Wi-Fi set up again over Bluetooth,
 * never a reflash) and one "Set up Wi-Fi again" action, not a note per row.
 *
 * Meshes (mesh M7, meshStore): the fixtures of a mesh this app administers are listed
 * under their gateway (the connected member, else one on the network), in a
 * collapsible "Mesh members" group, rather than as separate top-level rows.
 *
 * Each row connects and disconnects with a plug icon button (accent: connect, red:
 * disconnect, grey and pulsing: connecting).
 *
 * Each row's 3-dots (⋮) menu opens a detail popup with the recorded LAN address,
 * MAC, Bluetooth name (rows don't repeat the address: it clips on a phone), the editable display name (reflected to the device — and
 * its Bluetooth advertisement — on connect), Update firmware (the connected fixture,
 * over Wi-Fi) and Forget. Delete lives in there, not as a one-tap top-level button, so
 * it can't be hit by accident.
 */

import { firmwareCardFields, type FirmwareCardFields } from "../../buildInfo";
import { ActionGrid, Button, EmptyState, IconButton, Sheet, icon, toast, type SheetHandle } from "../kit";
import { isImeComposing } from "../kit/keyboard";
import { ClockSection } from "./clockSection";
import { deviceHasWallClock } from "../../net/wallClock";
import { ScheduleSection } from "./scheduleSection";
import { deviceHasSchedule } from "../../net/schedule";
import { appState } from "../app/state";
import { deviceProber } from "../../net/deviceProber";
import {
  deviceStore,
  deviceHost,
  deviceDisambiguator,
  type KnownDevice,
} from "../../store/deviceStore";
import { bleRediscover, connectOverBle, openAddDevice } from "./addDevice";
import { discovery, type FoundFixture } from "../../net/discovery";
import { ConnectActions, FoundList, openFlashEntry } from "./connectPicker";
import type { Screen } from "../app/router";
import { setTabMenuItems } from "../app/tabMenu";
import { appendGrouped, openFolderPicker } from "./folders";
import { deviceImuReady } from "../../store/deviceMap";
import { inLoader } from "../../net/otaUpdate";
import { formatWifiStatus } from "../../net/wifiPolicy";
import { WifiPolicySection } from "./wifiPolicySection";
import { KioskSection } from "./kioskSection";
import { MeshSection } from "./meshSection";
import { deviceHasMesh, meshPeers } from "../../net/mesh";
import { StoredEffectsSection } from "./storedEffectsSection";
import { deviceHasEffectStore } from "../../net/effectStore";
import { PowerSection } from "./powerSection";
import { deviceHasPower } from "../../power/power";
import { deviceHasKiosk } from "../../net/kiosk";
import { isBleUrl } from "../../net/bleTransport";
import { meshStore, type MeshRecord } from "../../store/meshStore";
import { fixtureShareBody } from "../../store/shareAccess";
import { openShareSheet } from "./shareSheet";
import { librarySearchBar } from "./librarySearch";
import { libraryCardMore } from "./libraryCard";

let openHandle: { close: () => void } | null = null;

// Connecting-plug animation period (ms). The button is recreated on every
// re-render (one per status change while connecting), so its animation is phase-
// synced to a global clock via the --conn-phase delay to avoid restarting.
const CONN_ANIM_MS = 1200;

function showDeviceSheet(title: string, mount: (sheet: SheetHandle) => () => void): void {
  if (openHandle) return; // already open — don't stack
  const sheet = Sheet(title, {
    desktop: "details",
    onClose: () => {
      dispose();
      openHandle = null;
    },
  });
  openHandle = sheet;
  const dispose = mount(sheet);
}

export function openDeviceSheet(): void {
  showDeviceSheet("Devices", (sheet) => mountDeviceList(sheet.body, sheet.close).dispose);
}

export function openConnectionSheet(): void {
  showDeviceSheet("Connection", (sheet) => {
    const summary = document.createElement("p");
    summary.className = "connection-sheet-status";
    summary.setAttribute("role", "status");
    const dot = document.createElement("span");
    dot.className = "device-dot";
    dot.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    summary.append(dot, label);
    const notices = document.createElement("div");
    const sync = (): void => {
      const status = appState.status;
      const fixture = deviceStore.active()?.label || appState.client?.welcome?.deviceName;
      const text = status.text.charAt(0).toUpperCase() + status.text.slice(1);
      const description = fixture ? `${text} · ${fixture}` : text;
      dot.dataset["state"] = status.state;
      if (label.textContent !== description) label.textContent = description;
      notices.replaceChildren();
      appendConnectionNotices(notices);
    };
    sync();
    sheet.body.append(summary, notices, ConnectActions({ beforeOpen: sheet.close }));
    return appState.subscribe(sync);
  });
}

export function DeviceBrowserScreen(): Screen & { search: HTMLElement } {
  const el = document.createElement("div");
  el.className = "screen screen--devices-lib";
  let list: DeviceListHandle | undefined;
  return {
    el,
    search: librarySearchBar("Search devices", (query) => list?.search(query)),
    onMount: () => {
      list = mountDeviceList(el);
      setTabMenuItems([{ label: "Flash a new device", icon: "chip", onClick: openFlashEntry }]);
    },
    onUnmount: () => {
      list?.dispose();
      setTabMenuItems([]);
    },
  };
}

interface DeviceListHandle {
  search: (query: string) => void;
  dispose: () => void;
}

interface DeviceListActions {
  close: (() => void) | undefined;
  refresh: () => void;
}

function mountDeviceList(list: HTMLElement, close?: () => void): DeviceListHandle {
  let active = true;
  let query = "";
  let meshes: MeshRecord[] = [];
  const refresh = (): void => {
    if (active) list.replaceChildren(render(meshes, { close, refresh }, query));
  };
  const unsubDev = deviceStore.subscribe(refresh);
  const unsubApp = appState.subscribe(refresh);
  const unsubProbe = deviceProber.subscribe(refresh);
  void deviceProber.probeAllNow();
  const unsubFound = discovery.subscribe(refresh);
  const stopDiscovery = discovery.start();
  const loadMeshes = (): void => {
    void meshStore
      .list()
      .then((m) => {
        meshes = m;
        refresh();
      })
      .catch(() => undefined);
  };
  const unsubMesh = meshStore.subscribe(loadMeshes);
  loadMeshes();
  refresh();
  return {
    search: (value) => {
      query = value.trim().toLowerCase();
      refresh();
    },
    dispose: () => {
      active = false;
      unsubDev();
      unsubApp();
      unsubProbe();
      unsubFound();
      unsubMesh();
      stopDiscovery();
    },
  };
}

/** A mesh shown as a group: its gateway's row, the other saved members under it. */
interface MeshGroup {
  mesh: MeshRecord;
  gateway: KnownDevice;
  members: KnownDevice[];
}

/** Group the saved devices by the meshes this app administers. The gateway is the
 * connected member, else one heard on the network, else the first. A device is in one
 * group at most (the newest mesh that lists it); a mesh with one saved device is not a
 * group. */
export function meshGroups(
  devices: readonly KnownDevice[],
  records: readonly MeshRecord[],
  activeId: string | null,
  reachable: (id: string) => boolean,
): MeshGroup[] {
  const byId = new Map(devices.map((d) => [d.id, d] as const));
  const taken = new Set<string>();
  const groups: MeshGroup[] = [];
  const newestFirst = [...records].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const mesh of newestFirst) {
    const devs: KnownDevice[] = [];
    for (const m of mesh.members) {
      const d = byId.get(m.deviceId);
      if (d && !taken.has(d.id) && !devs.includes(d)) devs.push(d);
    }
    if (devs.length < 2) continue;
    const gateway = devs.find((d) => d.id === activeId) ?? devs.find((d) => reachable(d.id)) ?? devs[0]!;
    for (const d of devs) taken.add(d.id);
    groups.push({ mesh, gateway, members: devs.filter((d) => d !== gateway) });
  }
  return groups;
}

/** Which collapsible sections the user opened (per browser; a convenience only). */
const OPEN_KEY = "ledmapper.deviceSheet.open";
function readOpen(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}
function writeOpen(s: Set<string>): void {
  try {
    localStorage.setItem(OPEN_KEY, JSON.stringify([...s]));
  } catch {
    /* storage blocked: the section just starts collapsed next time */
  }
}

/** A collapsible section (collapsed until opened; remembered by `key`): a header button
 * with a chevron, a label and a count, over its body. */
function collapsible(key: string, label: string, count: number, body: HTMLElement, cls: string): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = `device-collapse ${cls}`;
  const header = document.createElement("button");
  header.type = "button";
  header.className = "folder-header device-collapse-head";
  const chev = icon("chevron");
  chev.classList.add("folder-chevron");
  const name = document.createElement("span");
  name.className = "folder-header-name";
  name.textContent = label;
  const n = document.createElement("span");
  n.className = "folder-count";
  n.textContent = String(count);
  header.append(chev, name, n);
  body.classList.add("device-collapse-body");
  const open = readOpen();
  let isOpen = open.has(key);
  const apply = (): void => {
    header.classList.toggle("folder-header--collapsed", !isOpen);
    header.setAttribute("aria-expanded", String(isOpen));
    body.classList.toggle("folder-hidden", !isOpen);
  };
  apply();
  header.addEventListener("click", () => {
    isOpen = !isOpen;
    const s = readOpen();
    if (isOpen) s.add(key);
    else s.delete(key);
    writeOpen(s);
    apply();
  });
  wrap.append(header, body);
  return wrap;
}

function deviceBrowserSection(title: string, body: HTMLElement): HTMLElement {
  const section = document.createElement("section");
  section.className = "device-browser-section";
  const heading = document.createElement("h2");
  heading.className = "library-section-head";
  heading.textContent = title;
  section.append(heading, body);
  return section;
}

function appendConnectionNotices(wrap: HTMLElement): void {
  const status = appState.status;
  // -- inline cert-trust (design doc §6.2): when the active device needs its
  // self-signed cert trusted, show the trust action here (mirrored in the pill).
  if (status.certUrl) {
    const card = document.createElement("div");
    card.className = "k-card";
    card.style.borderColor = "var(--warn)";
    card.style.marginBottom = "var(--sp-3)";
    const p = document.createElement("div");
    p.className = "device-trust-text";
    p.textContent = trustText(status.trustKind ?? "first", deviceStore.active()?.label);
    p.style.marginBottom = "var(--sp-2)";
    const again = status.trustKind === "again";
    const btn = Button({
      label: again ? "Trust again & connect" : "Trust & connect",
      onClick: () => trustCert(status.certUrl!),
    });
    // The way out that needs neither the cert nor the device's one Wi-Fi session.
    const ble = Button({ label: "Connect over Bluetooth", onClick: () => connectOverBle() });
    card.append(p, btn, ble);
    wrap.append(card);
  }
  // -- per-device certificate changed (TOFU): a known device now reports a different
  // certificate. Expected only after a factory reset; otherwise it may be an impostor.
  if (status.certChanged) {
    const card = document.createElement("div");
    card.className = "k-card";
    card.style.borderColor = "var(--err)";
    card.style.marginBottom = "var(--sp-3)";
    const p = document.createElement("div");
    p.textContent = status.certChanged.message;
    p.style.marginBottom = "var(--sp-2)";
    const btn = Button({
      label: "I reset it — trust the new certificate",
      onClick: () => {
        appState.retrustCert();
        toast("Certificate re-trusted");
      },
    });
    const off = Button({ label: "Disconnect", onClick: () => appState.disconnect() });
    card.append(p, btn, off);
    wrap.append(card);
  }
  if (status.error) {
    const e = document.createElement("div");
    e.className = "k-card";
    e.style.borderColor = "var(--err)";
    e.style.color = "var(--err)";
    e.style.marginBottom = "var(--sp-3)";
    e.textContent = status.error;
    wrap.append(e);
  }
}

function render(meshes: readonly MeshRecord[], actions: DeviceListActions, query: string): HTMLElement {
  const wrap = document.createElement("div");
  const status = appState.status;
  const activeId = deviceStore.activeId();
  const devices = deviceStore.list();
  const found = discovery.view();
  const matches = (...values: (string | undefined)[]): boolean =>
    values.some((value) => value?.toLowerCase().includes(query));
  const savedResults = query
    ? devices.filter((dev) => matches(dev.label, deviceHost(dev), dev.lanUrl, dev.bleMac, found.matched.get(dev.id)?.host))
    : devices;
  const foundResults = query ? found.fresh.filter((dev) => matches(dev.name, dev.host, dev.id)) : found.fresh;
  appendConnectionNotices(wrap);

  if (query && savedResults.length === 0 && foundResults.length === 0) {
    wrap.append(EmptyState({ icon: "device", title: "No devices match your search" }));
    return wrap;
  }
  if (devices.length === 0 && found.fresh.length === 0 && !actions.close) {
    wrap.className = "device-browser-list--empty";
    const empty = document.createElement("section");
    empty.className = "k-empty device-browser-empty";
    const heading = document.createElement("h2");
    heading.textContent = "No devices yet";
    const hint = document.createElement("p");
    hint.textContent = "Connect a fixture to get started.";
    if (discovery.reach() === "browser") {
      hint.append(document.createElement("br"), "The Splanc app or a paired bridge can find fixtures automatically.");
    }
    empty.append(icon("device"), heading, hint);
    wrap.append(empty);
    return wrap;
  } else if (devices.length === 0 && found.fresh.length === 0) {
    const empty = document.createElement("div");
    empty.className = "device-empty";
    empty.textContent = "No devices yet. Connect one to get started.";
    wrap.append(empty);
  }

  // Display names that appear on more than one device — those rows get the
  // MAC-suffix disambiguator so a user with two "Kitchen"s can tell them apart.
  const nameCounts = new Map<string, number>();
  for (const d of devices) nameCounts.set(d.label, (nameCounts.get(d.label) ?? 0) + 1);
  const reachable = (id: string): boolean => deviceProber.isReachable(id) || found.matched.has(id);
  const rowOf = (dev: KnownDevice): HTMLElement =>
    deviceRow(
      dev,
      dev.id === activeId,
      actions,
      status,
      reachable(dev.id),
      (nameCounts.get(dev.label) ?? 0) > 1,
      found.matched.get(dev.id),
      deviceProber.hasProbed(dev.id),
    );
  // Looked for and not found (not the connected one, not a Bluetooth-only one).
  const inactive = (dev: KnownDevice): boolean =>
    dev.id !== activeId && !reachable(dev.id) && !isBleUrl(dev.wssUrl) && deviceProber.hasProbed(dev.id);

  // Mesh members sit under their gateway's row; a group whose gateway is inactive is
  // inactive as a whole.
  const groups = query ? [] : meshGroups(devices, meshes, activeId, reachable);
  const groupOf = new Map(groups.map((g) => [g.gateway.id, g] as const));
  const inGroup = new Set(groups.flatMap((g) => g.members.map((m) => m.id)));
  const rowOrGroup = (dev: KnownDevice): HTMLElement => {
    const g = groupOf.get(dev.id);
    if (!g) return rowOf(dev);
    const box = document.createElement("div");
    box.className = "device-mesh";
    const members = document.createElement("div");
    members.className = "device-mesh-members";
    for (const m of g.members) members.append(rowOf(m));
    const label = g.mesh.name ? `Mesh members · ${g.mesh.name}` : "Mesh members";
    box.append(rowOf(dev), collapsible(`mesh:${g.mesh.meshId}`, label, g.members.length, members, "device-mesh-group"));
    return box;
  };
  const saved = actions.close ? wrap : document.createElement("div");
  if (!actions.close && savedResults.length > 0) {
    saved.className = "maps-list";
    wrap.append(deviceBrowserSection("Saved devices", saved));
  }
  const top = savedResults.filter((d) => !inGroup.has(d.id));
  if (query) {
    for (const dev of top) saved.appendChild(rowOf(dev));
  } else {
    appendGrouped(saved, top.filter((d) => !inactive(d)), (dev) => dev.folder, rowOrGroup, { scope: "devices" });
  }

  // -- fixtures found on the network that aren't in the list yet.
  if (foundResults.length > 0) {
    const foundList = FoundList(foundResults);
    if (actions.close) {
      const cap = document.createElement("div");
      cap.className = "device-add-label device-found-label";
      cap.textContent = "On this network";
      wrap.append(cap, foundList);
    } else {
      foundList.classList.add("maps-list");
      wrap.append(deviceBrowserSection("On this network", foundList));
    }
  }

  // -- known fixtures that weren't found: one collapsed section, one note.
  const away = query ? [] : top.filter(inactive);
  if (away.length > 0) {
    const body = document.createElement("div");
    body.className = "device-inactive-list";
    const note = document.createElement("div");
    note.className = "device-stale";
    const p = document.createElement("p");
    p.className = "device-stale-text";
    p.textContent =
      "These weren't found on this network. Check they're plugged in and on the same Wi-Fi as " +
      "this phone. Moved one to a different Wi-Fi? Set it up again over Bluetooth. No need to flash it again.";
    const again = Button({
      label: "Set up Wi-Fi again",
      icon: "bluetooth",
      variant: "quiet",
      onClick: () => {
        // Straight into "Set up a new fixture" (Bluetooth → Wi-Fi): pick the new
        // network, then the fixture in the Bluetooth list.
        actions.close?.();
        openAddDevice("ble");
      },
    });
    again.classList.add("device-stale-act");
    again.title = "Set up a fixture's Wi-Fi again over Bluetooth";
    note.append(p, again);
    body.append(note);
    for (const d of away) body.append(rowOrGroup(d));
    saved.append(collapsible("inactive", "Inactive", away.length, body, "device-inactive"));
  }

  const addSection = document.createElement("div");
  addSection.className = "device-add";
  if (actions.close) {
    addSection.append(ConnectActions({ quietConnect: devices.length > 0 || found.fresh.length > 0 }));
  }
  if (!query && discovery.reach() === "browser" && found.fresh.length === 0) {
    const hint = document.createElement("p");
    hint.className = "device-hint";
    hint.textContent =
      "A browser can't search your network for new fixtures by itself. Fixtures you have " +
      "connected before show up here; the Splanc app (or a paired Splanc bridge) also finds new ones.";
    addSection.append(hint);
  }
  if (addSection.childElementCount) wrap.append(addSection);
  return wrap;
}

function deviceRow(
  dev: KnownDevice,
  isActive: boolean,
  actions: DeviceListActions,
  status = appState.status,
  isReachable = false,
  // Set when another device in the list shares this display name: append the
  // MAC-suffix disambiguator so the two entries are distinguishable.
  ambiguousName = false,
  // Heard on the network just now (net/discovery.ts): its current address.
  found?: FoundFixture,
  // Looked for at least once since boot (deviceProber): "not reachable" is a
  // finding, not just "not asked yet".
  probed = false,
): HTMLElement {
  const row = document.createElement("div");
  row.className = "device-row";

  // Fully connected only once the handshake AND clock sync are done (status
  // "connected"). "connecting…" and "syncing clock…" both report state
  // "connecting", so both keep the in-progress affordance below.
  const fullyConnected = isActive && status.state === "connected";
  // A Wi-Fi fixture that was looked for and isn't there (not one only ever
  // reached over Bluetooth: that has no network to have moved off).
  const stale = !isActive && !isReachable && !isBleUrl(dev.wssUrl);
  const dot = document.createElement("span");
  dot.className = "device-dot";
  dot.dataset["state"] = isActive
    ? status.state // connecting (incl. syncing) / connected / error / offline
    : isReachable
      ? "reachable" // on the LAN, MAC known — yellow
      : "offline";

  const info = document.createElement("div");
  info.className = "device-info";
  const name = document.createElement("div");
  name.className = "device-name";
  name.textContent = dev.label;
  const meta = document.createElement("div");
  meta.className = "device-url";
  // No IP in the subtitle: next to the row's buttons it clips on a phone. The
  // address is in the ⋮ details (and the tooltip).
  const base = isActive
    ? connectedMeta(status) + (appState.client?.welcome && inLoader(appState.client.welcome) ? " · in its updater: update it from ⋮" : "")
    : isReachable
      ? "on this network"
      : stale
        ? probed
          ? "Can't reach it"
          : "Looking for it…"
        : "Bluetooth";
  meta.title = found ? found.host : deviceHost(dev);
  // Disambiguate colliding display names with the stable MAC suffix so two
  // devices both called "Kitchen" are still tellable apart.
  const tag = ambiguousName ? deviceDisambiguator(dev) : "";
  meta.textContent = tag ? `${base} · ${tag}` : base;
  info.append(name, meta);

  const btns = document.createElement("div");
  btns.className = "device-btns";
  if (fullyConnected) {
    btns.append(
      IconButton("plug-off", {
        title: "Disconnect",
        className: "device-disconnect",
        onClick: () => appState.disconnect(),
      }),
    );
  } else if (isActive) {
    // Active but not fully connected yet (connecting, syncing clock, or awaiting
    // cert trust): a gray, pulsing plug so it reads as in-progress. Tap cancels.
    // Phase-sync the animation to a global clock so the re-render on each status
    // change doesn't restart it (negative delay = current phase of a 1.2s cycle).
    const connectingBtn = IconButton("plug", {
      title: "Connecting… (tap to cancel)",
      className: "device-connecting",
      onClick: () => appState.disconnect(),
    });
    const nowMs = typeof performance !== "undefined" ? performance.now() : 0;
    connectingBtn.style.setProperty("--conn-phase", `-${nowMs % CONN_ANIM_MS}ms`);
    btns.append(connectingBtn);
  } else if (isReachable) {
    // A device heard on the network connects at the address it was heard at
    // (it may have moved since this record was made).
    const url = found?.url ?? dev.wssUrl;
    btns.append(plug("Connect", () => appState.connect(url, dev.label)));
  } else if (isBleUrl(dev.wssUrl) && dev.lanUrl) {
    // Reached over Bluetooth before, with a known Wi-Fi address: going back to
    // Wi-Fi is one tap, not a re-add by IP (#444 — the BLE fallback used to swallow
    // the device's Wi-Fi record).
    const lanUrl = dev.lanUrl;
    btns.append(
      plug(`Connect over Wi-Fi (${hostOfUrl(lanUrl)})`, () => appState.connect(lanUrl, dev.label)),
      IconButton("ble-search", { title: "Find over Bluetooth", onClick: () => bleRediscover(dev) }),
    );
  } else if (!stale) {
    // Reached only over Bluetooth before: find it there again.
    btns.append(IconButton("ble-search", { title: "Find over Bluetooth", onClick: () => bleRediscover(dev) }));
  }
  // The 3-dots menu opens the device config (rename, folder, color correction,
  // and Forget). Delete lives in there rather than as a top-level trash button,
  // so it isn't a one-tap action next to Connect.
  btns.append(libraryCardMore(() => openDeviceDetail(dev, actions), "Options"));

  row.append(dot, info, btns);

  // The connected fixture leads on: the one primary action in the sheet.
  if (fullyConnected) {
    const next = Button({
      label: "Choose an effect",
      icon: "sparkles",
      block: true,
      onClick: () => {
        actions.close?.();
        location.hash = "#/effects";
      },
    });
    next.classList.add("device-next");
    row.classList.add("device-row--lead");
    row.append(next);
  }
  return row;
}

/** The row's connect button: an accent plug; `title` names the action in full
 * (tooltip, accessible name). */
function plug(title: string, onClick: () => void): HTMLButtonElement {
  const b = IconButton("plug", { title, className: "device-connect", onClick });
  b.setAttribute("aria-label", title);
  return b as HTMLButtonElement;
}

function connectedMeta(status = appState.status): string {
  const c = appState.client;
  if (!c?.isConnected) return status.text;
  // NOT the clock offset: that's device-uptime minus tab-uptime — two unrelated
  // monotonic epochs, so it's huge (hours in ms) and meaningless to a user. Show
  // the round-trip latency (the kept min-RTT sample) instead: small, and an
  // actual connection-quality signal. Infinity until the first clock sync lands.
  const rtt = c.clock.rttMs;
  const base = Number.isFinite(rtt) ? `${status.text} · ${Math.round(rtt)} ms RTT` : status.text;
  // Whole-mesh control (mesh M5): say so wherever this fixture's connection is shown.
  const peers = meshPeers(c.meshState).length;
  return c.meshAll && peers > 0 ? `${base} · controls ${peers + 1} meshed fixtures` : base;
}

/** Detail popup: an inline-editable display name, quick actions, and the recorded
 * LAN address / MAC / folder. */
function openDeviceDetail(dev: KnownDevice, actions: DeviceListActions): void {
  const cur = deviceStore.get(dev.id) ?? dev;
  const fwFields = firmwareCardFields(cur);
  const sheet = Sheet(cur.label || "Device", { desktop: "details" });
  sheet.body.className = "device-detail";
  const isActive = deviceStore.activeId() === dev.id && (appState.client?.isConnected ?? false);
  let currentLabel = cur.label;

  const rowFor = (cap: string, value: string): HTMLElement => {
    const r = document.createElement("div");
    r.className = "device-detail-row";
    const c = document.createElement("span");
    c.className = "device-detail-cap";
    c.textContent = cap;
    const v = document.createElement("span");
    v.className = "device-detail-val metric";
    v.textContent = value;
    r.append(c, v);
    return r;
  };

  // Like rowFor, but the value is a link to the GitHub commit page (FUG-126).
  // Values come pre-computed in FirmwareCardFields so the version + build rows
  // stay in lockstep with buildInfo.firmwareCardFields (which the unit test pins).
  const buildRowFor = (cap: string, fw: FirmwareCardFields): HTMLElement => {
    if (!fw.buildUrl) return rowFor(cap, fw.build);
    const r = document.createElement("div");
    r.className = "device-detail-row";
    const c = document.createElement("span");
    c.className = "device-detail-cap";
    c.textContent = cap;
    const a = document.createElement("a");
    a.className = "device-detail-val metric about-link";
    a.href = fw.buildUrl;
    a.textContent = fw.build;
    a.title = fw.commit;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    r.append(c, a);
    return r;
  };

  // -- display name: a label with a pencil; tapping swaps in an input + floppy.
  const nameField = document.createElement("div");
  nameField.className = "device-detail-field";
  const nameCap = document.createElement("span");
  nameCap.className = "device-detail-cap";
  nameCap.textContent = "Display name (also the Bluetooth name)";
  const nameRow = document.createElement("div");
  nameRow.className = "device-name-row";
  nameField.append(nameCap, nameRow);

  const commit = (name: string): void => {
    // Optimistic + queued for next connect; push live if connected now.
    deviceStore.rename(dev.id, name);
    if (isActive && appState.client) {
      void appState.client
        .setDeviceName(name)
        .then((w) => {
          deviceStore.applyWelcome(dev.id, {
            mac: w.mac,
            deviceName: w.deviceName,
            fwGitCommit: w.fwGitCommit,
            fwGitDirty: w.fwGitDirty,
            fwVersion: w.fwVersion,
          });
          deviceStore.takePending(dev.id);
          toast("Device renamed");
        })
        .catch(() => toast("Rename will apply on next connection"));
    } else {
      toast("Name saved — applies on next connection");
    }
  };

  const showLabel = (): void => {
    const val = document.createElement("span");
    val.className = "device-name-val";
    val.textContent = currentLabel;
    const edit = IconButton("edit", { title: "Rename", onClick: () => showEditor() });
    nameRow.replaceChildren(val, edit);
  };

  const showEditor = (): void => {
    const input = document.createElement("input");
    input.className = "sheet-input device-name-input";
    input.value = currentLabel;
    const saveBtn = IconButton("save", { title: "Save", onClick: () => finish(true) });
    // Save on pointerdown, which fires BEFORE the input's blur. On iOS WKWebView
    // the pointerdown preventDefault doesn't reliably keep the input focused, so
    // tapping the floppy blurs first → the blur's cancel (finish(false)) runs and
    // swallows the save (the rename "flips back" to the old name). Committing in
    // pointerdown guarantees the save lands regardless of blur/click ordering;
    // preventDefault still suppresses the focus flicker. (The click handler stays
    // as a harmless no-op fallback via the `done` guard.)
    saveBtn.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      finish(true);
    });
    let done = false;
    const finish = (save: boolean): void => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      if (save && name && name !== currentLabel) {
        currentLabel = name;
        commit(name);
      }
      showLabel();
    };
    input.addEventListener("blur", () => finish(false)); // tap away cancels
    input.addEventListener("keydown", (e) => {
      if (isImeComposing(e)) return;
      if (e.key === "Enter") {
        e.preventDefault();
        finish(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
    });
    nameRow.replaceChildren(input, saveBtn);
    input.focus({ preventScroll: true });
    input.select();
  };

  showLabel();

  const divider = document.createElement("hr");
  divider.className = "device-detail-divider";

  // The connected fixture's firmware update over Wi-Fi (welcome feature "ota", or it
  // sits in its updater); the flash sheet checks for a layout that needs USB once.
  const w = isActive ? appState.client?.welcome : undefined;
  const canUpdate = !!w && ((w.features ?? []).includes("ota") || inLoader(w));
  const actionGrid = ActionGrid([
      ...(canUpdate
        ? [
            {
              label: "Update firmware",
              icon: "chip" as const,
              onClick: () => {
                sheet.close();
                void import("./flashSheet").then((m) => m.openFlashSheet());
              },
            },
          ]
        : []),
      ...(isBleUrl(cur.wssUrl)
        ? []
        : [
            {
              label: "Share",
              icon: "share" as const,
              onClick: () => {
                sheet.close();
                shareFixture(cur, isActive ? appState.client : null);
              },
            },
          ]),
      {
        label: "Gamma",
        icon: "gamma",
        onClick: () => {
          sheet.close();
          location.hash = "#/settings/color-correction";
        },
      },
      {
        label: "Hardware",
        icon: "chip",
        onClick: () => {
          sheet.close();
          location.hash = "#/settings/hardware";
        },
      },
      {
        label: "Move",
        icon: "folder",
        onClick: () => {
          sheet.close();
          openFolderPicker({
            current: cur.folder ?? "",
            existing: deviceStore.folders(),
            onPick: (folder) => deviceStore.setFolder(dev.id, folder),
          });
        },
      },
      {
        label: "Forget",
        icon: "trash",
        variant: "danger",
        onClick: () => {
          deviceStore.forget(dev.id);
          sheet.close();
        },
      },
    ]);
  // Calibrate IMU straight from the device (no local map needed: it copies the
  // device's map into the library first). Offered once the connected device
  // reports a running IMU and holds a map.
  const client = appState.client;
  if (isActive && client) {
    void (async () => {
      if (!(await deviceImuReady(client))) return;
      // Lazy: the card module pulls in the map library + 3D thumbnail renderer.
      const { calibrateFromDevice, deviceMaps } = await import("./deviceMapCard");
      const st = await deviceMaps.probe(client);
      if (st.kind !== "saved" && st.kind !== "unsaved") return;
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "k-actiontile";
      tile.append(icon("camera"));
      const lbl = document.createElement("span");
      lbl.textContent = "Calibrate IMU";
      tile.append(lbl);
      tile.addEventListener("click", () => {
        tile.disabled = true;
        lbl.textContent = "Copying map…";
        void calibrateFromDevice((route) => {
          sheet.close();
          location.hash = `#${route}`;
        }).finally(() => {
          tile.disabled = false;
          lbl.textContent = "Calibrate IMU";
        });
      });
      actionGrid.insertBefore(tile, actionGrid.lastElementChild);
    })();
  }

  // -- Lamp power (firmware advertising "power"): the on/off toggle, live with
  // the device's power_state pushes (a tap on the lid flips it here too).
  const powerCard =
    isActive && client && deviceHasPower(client.welcome)
      ? PowerSection(client, {
          onTransitions: () => {
            sheet.close();
            location.hash = "#/device/transitions";
          },
          onSensors: () => {
            sheet.close();
            location.hash = "#/sensors";
          },
        })
      : null;

  // -- Wall clock (firmware advertising "wall_clock"): the lamp's local time, its
  // zone and where the time came from; the app pushes it on every connect.
  const clockCard = isActive && client && deviceHasWallClock(client.welcome) ? ClockSection(client) : null;

  // -- Schedule (firmware advertising "schedule"): a summary + the way into the
  // dedicated #/device/schedule flow (docs/design/schedule.md).
  const scheduleCard =
    isActive && client && deviceHasSchedule(client.welcome)
      ? ScheduleSection(client, {
          onOpen: () => {
            sheet.close();
            location.hash = "#/device/schedule";
          },
        })
      : null;

  sheet.body.append(
    nameField,
    ...(powerCard ? [powerCard] : []),
    ...(clockCard ? [clockCard] : []),
    ...(scheduleCard ? [scheduleCard] : []),
    actionGrid,
    divider,
    rowFor("LAN address", deviceHost(cur)),
    rowFor("MAC address", cur.bleMac || "unknown (connect once)"),
    rowFor("Firmware version", fwFields.version),
    buildRowFor("Firmware build", fwFields),
    rowFor("Folder", cur.folder || "Ungrouped"),
  );

  // -- Wi-Fi rejoin policy (firmware advertising "wifi_policy"): a status line on
  // the card and the settings section. Over BLE too — an offline unit is only
  // reachable that way, and this is how it is switched back.
  if (isActive && client && (client.welcome?.features ?? []).includes("wifi_policy")) {
    const wifiLine = document.createElement("div");
    wifiLine.className = "device-detail-wifi";
    wifiLine.textContent = "Wi-Fi: …";
    const section = WifiPolicySection(client, (p) => {
      wifiLine.textContent = formatWifiStatus(p);
      wifiLine.dataset["state"] = p.mode === "offline" ? "offline" : p.state;
      wifiLine.dataset["otaPending"] = String(p.otaPending);
    });
    const wifiDivider = document.createElement("hr");
    wifiDivider.className = "device-detail-divider";
    sheet.body.append(wifiLine, wifiDivider, section);
  }

  // -- Mesh (firmware advertising "mesh", the mesh variant; mesh M5 + M7): create a mesh or
  // add this fixture to one; in a mesh this app administers, its members, joiners to admit,
  // add / remove, and the switch that sends live control through this fixture to all of them.
  if (isActive && client && deviceHasMesh(client.welcome)) {
    const meshDivider = document.createElement("hr");
    meshDivider.className = "device-detail-divider";
    meshDivider.hidden = true;
    const section = MeshSection(client, {
      deviceId: cur.id,
      deviceName: currentLabel,
      onShown: (shown) => (meshDivider.hidden = !shown),
      onChange: actions.refresh,
      navigate: (hash) => {
        sheet.close();
        actions.close?.();
        location.hash = hash;
      },
    });
    sheet.body.append(meshDivider, section);
  }

  // -- The effect store (firmware advertising "effect_store"): effects kept on the
  // device, opened onto deck A with their uniforms as live controls.
  if (isActive && client && deviceHasEffectStore(client.welcome)) {
    const storeDivider = document.createElement("hr");
    storeDivider.className = "device-detail-divider";
    sheet.body.append(storeDivider, StoredEffectsSection(client));
  }

  // -- Kiosk mode (firmware advertising "kiosk"): the owner's public-install controls.
  if (isActive && client && deviceHasKiosk(client.welcome)) {
    const kioskDivider = document.createElement("hr");
    kioskDivider.className = "device-detail-divider";
    sheet.body.append(kioskDivider, KioskSection(client));
  }
}

function hostOfUrl(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** The trust card's explanation (#444). A browser WebSocket can't tell an untrusted
 * certificate from a device refusing a second client — the netstack player serves
 * ONE Wi-Fi session and refuses others while it is live — so the card names both
 * causes and what to do about each, leading with the likelier one. */
export function trustText(kind: "first" | "again", name?: string): string {
  const who = name || "This device";
  if (kind === "again") {
    return (
      `Couldn't connect to ${who} over Wi-Fi. It serves one Wi-Fi connection at a time: if the ` +
      "Splanc agent, another phone or another browser tab is connected to it, close that and " +
      "this reconnects by itself. If this browser forgot its certificate (or the device was " +
      "reset), trust it again."
    );
  }
  return (
    `${who} uses a self-signed certificate — trust it once to connect. If its page then says ` +
    "the connection was refused, something else (the Splanc agent, another phone or browser " +
    "tab) is connected to it: it serves one Wi-Fi connection at a time. Close that, or connect " +
    "over Bluetooth."
  );
}

/**
 * Popup-based self-signed-cert trust (unchanged from main.ts §4.1). A browser
 * only offers "proceed anyway" for a TOP-LEVEL context, so we open the device's
 * https page as a popup; its page postMessages us once past the interstitial.
 */
function trustCert(certUrl: string): void {
  const deviceOrigin = new URL(certUrl).origin;
  const wssUrl = appState.client?.url ?? deviceStore.active()?.wssUrl ?? `wss://${new URL(certUrl).host}/ws`;
  appState.disconnect(); // stop competing for the device's scarce TLS slots
  let popup: Window | null = null;
  let done = false;
  let closedPoll: number | null = null;
  // Named handlers so finish() can REMOVE them: without this, every "Trust &
  // connect" click (and the flow re-pops on a mid-linger bounce) leaked a fresh
  // message + visibilitychange pair. The stale listeners kept firing finish() on
  // later returns, racing disconnect()/connect() and thrashing the player's ~2
  // TLS slots until only a full page reload cleared them — the reload-to-recover
  // bug. One trust attempt now registers exactly one pair and tears it down.
  const onMessage = (ev: MessageEvent): void => {
    if (ev.origin === deviceOrigin && ev.data === "ledmapper-cert-ok") finish(true);
  };
  const onVisible = (): void => {
    if (document.visibilityState === "visible") finish();
  };
  // `confirmed`: the device page itself said the cert is accepted (postMessage), so a
  // failure after this is never the cert — the reconnect runs as a trusted one (busy /
  // unreachable reasons, keeps retrying) instead of looping back to "trust" (#444).
  const finish = (confirmed = false): void => {
    if (done) return;
    done = true;
    window.removeEventListener("message", onMessage);
    document.removeEventListener("visibilitychange", onVisible);
    if (closedPoll !== null) window.clearInterval(closedPoll);
    try {
      popup?.close();
    } catch {
      /* cross-origin close may be refused — the reconnect covers it */
    }
    // Give the player a beat to release the TLS slot the socket we just closed
    // (and the popup's cert-page load) still hold, THEN reconnect over the backoff
    // (not the default single cold attempt): the cert is trusted now, so what's
    // left is transient slot-linger that clears within a second or two. Without
    // the delay the first attempt lands mid-linger and bounces the user back to
    // "trust needed"; without the backoff it wouldn't retry after that.
    window.setTimeout(
      () => appState.connect(wssUrl, undefined, { coldRetryLimit: 6, ...(confirmed ? { trustedBefore: true } : {}) }),
      800,
    );
    toast("Certificate trusted — connecting…");
  };
  window.addEventListener("message", onMessage);
  document.addEventListener("visibilitychange", onVisible);
  // Open the popup blank IN the click gesture (so it isn't blocked), then navigate
  // it to the cert URL after a short settle. The device has a single TLS slot: the
  // wss we just disconnect()ed above is still closing/re-listening on the device, so
  // an IMMEDIATE cert-page GET races the slot free and Chrome gets ERR_TIMED_OUT
  // ("failed to serve the page during certificate trust"). A brief delay lets the
  // device send close_notify + FIN and re-LISTEN before the popup hits it — mirrors
  // the 800ms reconnect settle in finish(); the open side needs it too.
  popup = window.open("about:blank", "ledmapper-cert", "width=420,height=560");
  if (popup === null) {
    toast("Popup blocked — open the device page, accept the warning, then return", { error: true });
    window.open(certUrl, "_blank", "noopener");
    return;
  }
  try {
    popup.document.write(
      "<!doctype html><meta charset=utf-8><title>Certificate</title>" +
        "<body style='font:15px system-ui;padding:2rem;color:#333'>Preparing the device page…</body>",
    );
  } catch {
    /* a cross-origin document.write may be refused — the navigate below still runs */
  }
  // A desktop popup is its own window: closing it changes neither this page's
  // visibility nor sends a message when the device page never loaded (e.g. Chrome's
  // "refused to connect" while the device is busy with another client). Without this
  // the app sat "offline" after the user closed the popup — nothing reconnected.
  closedPoll = window.setInterval(() => {
    let closed = false;
    try {
      closed = popup?.closed === true;
    } catch {
      /* unreadable — the message/visibility paths still cover it */
    }
    if (closed) finish();
  }, 500);
  window.setTimeout(() => {
    if (done) return; // trust already resolved (message/visibility) — don't re-navigate
    try {
      popup!.location.href = certUrl;
    } catch {
      window.open(certUrl, "_blank", "noopener");
    }
  }, 900);
}

/** One fixture's admin access as a share link (docs/design/share-links.md): its address,
 * certificate pin and, when this phone put it in a mesh, its provisioner token. */
function shareFixture(dev: KnownDevice, client: { getMesh(timeoutMs?: number): Promise<{ on?: boolean; meshId?: number; node?: number }> } | null): void {
  openShareSheet({
    kind: "fixture",
    title: dev.label,
    grants:
      "Whoever opens this link in Splanc can find, connect to and control this fixture and, if you put it in a mesh, take it out of that mesh.",
    body: async () => {
      let mesh: { meshId: number; node: number; name?: string } | undefined;
      const s = client ? await client.getMesh(3000).catch(() => null) : null;
      if (s?.on && s.meshId && s.node) mesh = { meshId: s.meshId >>> 0, node: s.node };
      else {
        for (const r of await meshStore.list().catch(() => [] as MeshRecord[])) {
          const m = r.members.find((x) => x.deviceId === dev.id);
          if (m) mesh = { meshId: r.meshId, node: m.node };
        }
      }
      if (mesh) {
        const rec = meshStore.peek(mesh.meshId);
        if (rec) mesh.name = rec.name;
      }
      return fixtureShareBody({ label: dev.label, wssUrl: dev.wssUrl, mac: dev.bleMac, mesh });
    },
  });
}
