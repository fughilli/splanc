/**
 * Connection sheet, Devices library, and device details (design doc §6.2 / §7.4).
 * The header opens the current connection and its setup actions. The device list shows
 * known devices by name, shows reachability (probed over the wss the app already
 * uses — a device answers `welcome` with its MAC + name), and lets the user
 * connect, re-discover over Bluetooth when unreachable, rename, and forget.
 *
 * Tapping a saved fixture opens connection controls and a shortcut to its settings.
 * New fixtures discovered on the network have a direct Connect action. Known
 * fixtures that aren't reachable go in a collapsed "Inactive" section with
 * Wi-Fi setup guidance.
 *
 * Meshes (mesh M7, meshStore): the fixtures of a mesh this app administers are listed
 * under their gateway (the connected member, else one on the network), in a
 * collapsible "Mesh members" group, rather than as separate top-level rows.
 */

import { firmwareCardFields, type FirmwareCardFields } from "../../buildInfo";
import { Button, EmptyState, IconButton, Sheet, SheetField, SheetRow, confirmDialog, icon, toast, type SheetHandle } from "../kit";
import { sheetFocusTarget } from "../kit/details";
import { ClockSection } from "./clockSection";
import { deviceHasWallClock } from "../../net/wallClock";
import { ScheduleSection } from "./scheduleSection";
import { deviceHasSchedule } from "../../net/schedule";
import { deviceHasLoops } from "../../net/loop";
import { LoopCard } from "./loopCard";
import { appState } from "../app/state";
import { updateLeft } from "../app/updateLeft";
import { openScreen } from "../app/openScreen";
import { deviceProber } from "../../net/deviceProber";
import { CHIP_UPDATING_TEXT, chipUpdates } from "../../net/chipUpdate";
import { bridgeHub } from "../../net/bridgeHub";
import { bridgeDevices, isReachable } from "../app/lampList";
import { bridgeStatus, liveViaBridgeButton, openBridgeSheet } from "./bridgeSheet";
import { LAN_PROMPT_TEXT, lanDeniedText, localNetwork } from "../../net/localNetwork";
import { deviceHostKey } from "../../net/connectionRegistry";
import { nameOnTapOnly } from "../../net/redial";
import {
  deviceStore,
  deviceHost,
  deviceIdForUrl,
  deviceDisambiguator,
  type KnownDevice,
} from "../../store/deviceStore";
import type { UnfinishedUpdate } from "../../store/lampRecovery";
import { bleRediscover, connectOverBle, findOverBluetooth, openAddDevice } from "./addDevice";
import { discovery, normalizeMac, wifiUrl, type FoundFixture } from "../../net/discovery";
import { ConnectActions, FoundList, openFlashEntry } from "./connectPicker";
import type { LivePlayer } from "../../net/liveProtocol";
import type { Screen } from "../app/router";
import { setTabMenuItems } from "../app/tabMenu";
import { appendGrouped, openFolderPicker } from "./folders";
import { deviceImuAvailability, deviceSupportsImuCalibration, knownImuAvailability } from "../../store/deviceMap";
import { BRING_BACK_LABEL, canStartInstalled, inLoader } from "../../net/otaUpdate";
import { WifiPolicySection } from "./wifiPolicySection";
import { KioskSection } from "./kioskSection";
import { MeshSection, meshListenNoteEl } from "./meshSection";
import { deviceHasMesh, meshPeers } from "../../net/mesh";
import { StoredEffectsSection } from "./storedEffectsSection";
import { deviceHasEffectStore } from "../../net/effectStore";
import { countLooks, deviceHasLookCleanup, looksText } from "../../net/savedLooks";
import { deviceHasStorage, storageSummary, type StorageSummary } from "../../net/storage";
import { PowerSection } from "./powerSection";
import { deviceHasPower } from "../../power/power";
import { deviceHasKiosk } from "../../net/kiosk";
import { isBleUrl } from "../../net/bleTransport";
import { bleAvailable } from "../../net/improv";
import { meshStore, type MeshRecord } from "../../store/meshStore";
import { fixtureShareBody } from "../../store/shareAccess";
import { openShareSheet } from "./shareSheet";
import { uptimeRows } from "../../net/lastReset";
import { frontEndLabel, frontEndNotice, frontEndOf } from "../../net/frontEnd";
import { safeStartNote, waitsForUpdate, type LampNote, type SafeStartFields } from "../../net/safeStart";
import { deviceHasStorageReset, storageLost, storageResetFailed } from "../../net/storageLost";
import { storageAtStart } from "../app/storageAsked";
import { trackerOffNote } from "../../net/trackerOff";
import { librarySearchBar } from "./librarySearch";
import { libraryCard } from "./libraryCard";
import { openLibraryTextEditor } from "./libraryTextEditor";

let openHandle: { close: () => void } | null = null;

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
    const setStatus = connectionSubtitle(sheet);
    const renderHeader = deviceHeader(sheet);
    const details = Button({
      label: "Open device details",
      icon: "device",
      block: true,
      onClick: () => {
        const dev = deviceStore.active();
        if (dev) openDeviceDetail(dev, { close: sheet.close });
      },
    });
    details.setAttribute("aria-haspopup", "dialog");
    const notices = document.createElement("div");
    const connectedActions = document.createElement("div");
    const setup = document.createElement("div");
    let hadDevice: boolean | undefined;
    const sync = (): void => {
      const status = appState.status;
      const dev = deviceStore.active();
      const title = dev?.label || appState.client?.welcome?.deviceName || "Connection";
      if (sheet.title.textContent !== title) sheet.title.textContent = title;
      setStatus(status.state, dev ? connectedMeta(status) : status.text);
      renderHeader(dev);
      notices.replaceChildren();
      appendConnectionNotices(notices);
      connectedActions.replaceChildren();
      if (dev) appendDisconnect(connectedActions);
      if (hadDevice !== !!dev) {
        hadDevice = !!dev;
        setup.replaceChildren(ConnectActions({ quietConnect: hadDevice, beforeOpen: sheet.close }));
        sheet.footer.replaceChildren(...(dev ? [details] : []));
      }
    };
    sync();
    sheet.body.className = "sheet-stack";
    sheet.body.append(notices, connectedActions, setup);
    const unsubApp = appState.subscribe(sync);
    const unsubDev = deviceStore.subscribe(sync);
    return () => { unsubApp(); unsubDev(); };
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
  refresh?: () => void;
}

function mountDeviceList(list: HTMLElement, close?: () => void): DeviceListHandle {
  list.tabIndex = -1;
  let active = true;
  let query = "";
  let meshes: MeshRecord[] = [];
  const refresh = (): void => {
    if (!active) return;
    const restoreFocus = list.contains(document.activeElement) ? sheetFocusTarget() : null;
    list.replaceChildren(render(meshes, { close, refresh }, query));
    if (restoreFocus) (restoreFocus() ?? list).focus({ preventScroll: true });
  };
  const unsubDev = deviceStore.subscribe(refresh);
  const unsubApp = appState.subscribe(refresh);
  const unsubProbe = deviceProber.subscribe(refresh);
  const unsubChip = chipUpdates.subscribe(refresh);
  void deviceProber.probeAllNow();
  const unsubFound = discovery.subscribe(refresh);
  const unsubBridge = bridgeHub.subscribe(refresh);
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
  if (appState.client?.isConnected) void deviceImuAvailability(appState.client);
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
      unsubChip();
      unsubFound();
      unsubBridge();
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

/** A collapsible section (remembered by `key`): a header button with a chevron, a label and
 * a count, over its body. Collapsed until opened, or with `startOpen` open until closed. */
function collapsible(key: string, label: string, count: number, body: HTMLElement, cls: string, startOpen = false): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = `device-collapse ${cls}`;
  const header = document.createElement("button");
  header.type = "button";
  header.className = "folder-header device-collapse-head";
  header.dataset["libraryKey"] = `device-section:${key}`;
  const chev = icon("chevron-down");
  chev.classList.add("folder-chevron");
  const name = document.createElement("span");
  name.className = "folder-header-name";
  name.textContent = label;
  const n = document.createElement("span");
  n.className = "folder-count";
  n.textContent = String(count);
  header.append(chev, name, n);
  body.classList.add("device-collapse-body");
  // The remembered choice: `key` opened, `-key` closed (a section that starts open).
  const mark = startOpen ? `-${key}` : key;
  let isOpen = readOpen().has(mark) !== startOpen;
  const apply = (): void => {
    header.classList.toggle("folder-header--collapsed", !isOpen);
    header.setAttribute("aria-expanded", String(isOpen));
    body.classList.toggle("folder-hidden", !isOpen);
  };
  apply();
  header.addEventListener("click", () => {
    isOpen = !isOpen;
    const s = readOpen();
    if (isOpen !== startOpen) s.add(mark);
    else s.delete(mark);
    writeOpen(s);
    apply();
  });
  wrap.append(header, body);
  return wrap;
}

/** The bridge's own row; tapping it opens its sheet. */
function bridgeRow(actions: DeviceListActions): HTMLElement {
  const st = bridgeStatus();
  const mark = icon("bridge");
  mark.classList.add("device-bridge-icon");
  const info = document.createElement("span");
  info.className = "device-info";
  const name = document.createElement("span");
  name.className = "device-name";
  name.textContent = bridgeHub.title;
  const meta = document.createElement("span");
  meta.className = "device-url";
  meta.textContent = st.text;
  info.append(name, meta);
  return libraryCard("device-row device-library-card device-bridge", "bridge", () => openBridgeSheet(actions.close), mark, info);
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

const openUpdate = (): void => void openScreen(() => import("./flashSheet"), (m) => m.openFlashSheet());

/** What the connected lamp says it had to leave off (a safe start, its tracker): why, and the
 * way to the setting. With the lamp's name where the screen doesn't already show it. */
function lampNoteCards(go: (hash: string) => void, name?: string, update: () => void = openUpdate): HTMLElement[] {
  const w = appState.client?.isConnected ? appState.client.welcome : null;
  const card = (cls: string, note: LampNote | null, title: string): HTMLElement[] => {
    if (!note) return [];
    const el = document.createElement("div");
    el.className = `k-card ${cls}`;
    el.setAttribute("role", "alert");
    el.style.borderColor = "var(--warn)";
    el.style.marginBottom = "var(--sp-3)";
    const head = document.createElement("strong");
    head.textContent = name ? title : note.title;
    const p = document.createElement("div");
    p.textContent = note.body;
    p.style.margin = "var(--sp-1) 0 var(--sp-2)";
    const { label, hash } = note.action;
    el.append(head, p, Button({ label, onClick: () => (hash === null ? update() : go(hash)) }));
    return [el];
  };
  return [
    ...card("safe-start-card", safeStartNote(w as SafeStartFields | null), waitsForUpdate(w) ? `${name} is waiting for an update` : `${name} started with safe settings`),
    ...card("tracker-off-card", trackerOffNote(w), `${name}: the tracker is off`),
  ];
}

/** The connected lamp couldn't read its storage at the start (net/storageLost.ts): what that
 * means and the reset, after a question. Empty (and quiet) on every other lamp. */
function storageLostSlot(name: string): HTMLElement {
  const slot = document.createElement("div");
  const client = appState.client?.isConnected ? appState.client : null;
  const w = client?.welcome;
  if (!client || !w || !deviceHasStorageReset(w)) return slot;
  void storageAtStart(client).then((m) => {
    const lost = storageLost(m, frontEndOf(w) !== null);
    if (!lost) return;
    const el = document.createElement("div");
    el.className = "k-card storage-lost-card";
    el.setAttribute("role", "alert");
    el.style.borderColor = "var(--warn)";
    el.style.marginBottom = "var(--sp-3)";
    const head = document.createElement("strong");
    head.textContent = lost.title;
    const p = document.createElement("div");
    p.textContent = lost.body;
    p.style.margin = "var(--sp-1) 0 var(--sp-2)";
    const reset = Button({
      label: "Reset storage",
      onClick: () => void (async () => {
        const ok = await confirmDialog({
          title: `Reset the storage of “${name}”?`,
          message: lost.confirm,
          confirmLabel: "Reset storage",
          danger: true,
        });
        if (!ok) return;
        reset.disabled = true;
        try {
          await client.resetStorage();
          p.textContent = "The storage is being reset. The lamp restarts now.";
          reset.remove();
        } catch (e) {
          reset.disabled = false;
          p.textContent = storageResetFailed(e);
        }
      })(),
    });
    el.append(head, p, reset);
    slot.replaceChildren(el);
  });
  return slot;
}

/** After a lamp wasn't reached by its name on a phone or tablet (#2168). */
export const NAME_LOST_TEXT = "If the lamp is on, turn your phone's Wi-Fi off and on, then try again.";
function nameLostHint(): HTMLElement {
  const el = document.createElement("div");
  el.className = "device-name-lost";
  el.textContent = NAME_LOST_TEXT;
  el.style.marginTop = "var(--sp-2)";
  return el;
}

/** A card's buttons: side by side, or below each other with room between them on a phone. */
function buttonRow(...buttons: HTMLElement[]): HTMLElement {
  const row = document.createElement("div");
  row.style.display = "flex";
  row.style.flexWrap = "wrap";
  row.style.gap = "var(--sp-2)";
  row.append(...buttons);
  return row;
}

function appendConnectionNotices(wrap: HTMLElement, close?: () => void): void {
  const status = appState.status;
  // -- the browser blocks the local network (net/localNetwork.ts): neither the certificate nor
  // another client is in the way then, so this replaces both of their texts.
  const failing = status.certUrl !== null || (status.error !== null && status.state !== "connected");
  const lanUrl = appState.client?.url ?? deviceStore.active()?.wssUrl;
  // (Not in the way of a connection through the bridge.)
  const lan = failing && !appState.throughBridge ? localNetwork.for(lanUrl) : "unknown";
  if (lan === "denied") {
    const card = document.createElement("div");
    card.className = "k-card";
    card.style.borderColor = "var(--warn)";
    card.style.marginBottom = "var(--sp-3)";
    const p = document.createElement("div");
    p.className = "device-lan-text";
    p.textContent = lanDeniedText(deviceStore.active()?.label);
    p.style.marginBottom = "var(--sp-2)";
    const retry = Button({
      label: "Try again",
      onClick: () => appState.connect(lanUrl!, undefined, { coldRetryLimit: 6 }),
    });
    card.append(p, buttonRow(retry, Button({ label: "Connect over Bluetooth", onClick: () => connectOverBle() })));
    wrap.append(card);
    return;
  }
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
    // The browser's own question, which may be on screen already: before the rest.
    if (lan === "prompt") p.textContent = `${LAN_PROMPT_TEXT} ${p.textContent}`;
    p.style.marginBottom = "var(--sp-2)";
    const again = status.trustKind === "again" || status.trustKind === "renewed";
    // Over Bluetooth the lamp says where it is now, and it is saved there: the better way
    // back, so text and button come before its page. Not without Bluetooth in this browser.
    const lost = appState.mayHaveMoved() && bleAvailable() ? deviceStore.active() : undefined;
    card.append(p);
    let page = p; // what the page's texts go into
    if (lost) {
      const find = document.createElement("div");
      find.className = "device-find-text";
      find.textContent = FIND_TEXT;
      find.style.marginTop = "var(--sp-2)";
      p.append(find);
      page = document.createElement("div");
      page.className = "device-page-text";
      page.style.margin = "var(--sp-3) 0 var(--sp-2)";
      card.append(buttonRow(Button({ label: "Find it over Bluetooth", onClick: () => findOverBluetooth(lost) })), page);
    }
    if (status.trustKind === "again" || status.trustKind === "moved") {
      const second = document.createElement("div");
      second.textContent = status.trustKind === "again" ? TRUST_AGAIN_TEXT : movedText(status.certUrl, nameOnTapOnly());
      second.style.marginTop = "var(--sp-2)";
      page.append(second);
    }
    if (appState.nameLost()) page.append(nameLostHint());
    const other = appState.trustAlternative();
    if (other) {
      const alt = document.createElement("div");
      alt.className = "device-trust-other";
      alt.style.marginTop = "var(--sp-2)";
      const link = document.createElement("a");
      link.href = other;
      link.textContent = new URL(other).host;
      // As tall as a button: a line of text alone is easy to miss with a finger.
      link.style.display = "inline-block";
      link.style.padding = "12px 0";
      link.addEventListener("click", (ev) => {
        ev.preventDefault();
        trustCert(other);
      });
      alt.append("If that page doesn't open, try this one:", document.createElement("br"), link);
      page.append(alt);
    }
    const btn = Button({
      label: again ? "Trust again & connect" : "Trust & connect",
      ...(lost ? { variant: "quiet" as const } : {}),
      onClick: () => trustCert(status.certUrl!),
    });
    // The way out that needs neither the cert nor the device's one Wi-Fi session.
    const ble = Button({ label: "Connect over Bluetooth", ...(lost ? { variant: "quiet" as const } : {}), onClick: () => connectOverBle() });
    // For a lamp that isn't reachable, no button that can't work in this browser.
    const lamp = status.trustKind === "again" || status.trustKind === "moved";
    card.append(lamp && !bleAvailable() ? buttonRow(btn) : buttonRow(btn, ble));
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
    const other = !!status.certChanged.otherAt;
    const again = !!status.certChanged.again;
    const btn = Button({
      label: other ? "Connect to this lamp" : again ? "Use it until it restarts" : "I reset it — trust the new certificate",
      onClick: () => {
        appState.retrustCert();
        if (!other && !again) toast("Certificate re-trusted");
      },
    });
    const off = Button({ label: "Disconnect", onClick: () => appState.disconnect() });
    card.append(p, buttonRow(btn, off));
    wrap.append(card);
  }
  // -- an ESP32-P4 lamp whose Wi-Fi chip (its C6 front end) runs older firmware the lamp
  // couldn't update: say so, instead of features quietly not working (net/frontEnd.ts).
  const fe = appState.client?.isConnected ? frontEndOf(appState.client.welcome) : null;
  const feNotice = frontEndNotice(fe);
  if (feNotice) {
    const card = document.createElement("div");
    card.className = "k-card";
    if (fe?.stale) card.style.borderColor = "var(--warn)";
    card.style.marginBottom = "var(--sp-3)";
    card.textContent = feNotice;
    wrap.append(card);
  }
  // -- a lamp in a safe start, or without its tracker (net/safeStart.ts, net/trackerOff.ts).
  const active = deviceStore.list().find((d) => d.id === deviceStore.activeId());
  wrap.append(...lampNoteCards((hash) => {
    location.hash = hash;
  }, active?.label, () => {
    close?.();
    openUpdate();
  }));
  wrap.append(storageLostSlot(active?.label ?? "the lamp"));
  // The trust card of a lamp that worked here before already says that it isn't reachable.
  if (status.error && !(status.certUrl && status.trustKind !== "first")) {
    const e = document.createElement("div");
    e.className = "k-card";
    e.style.borderColor = "var(--err)";
    e.style.color = "var(--err)";
    e.style.marginBottom = "var(--sp-3)";
    e.textContent = lan === "prompt" ? `${LAN_PROMPT_TEXT} ${status.error}` : status.error;
    if (appState.nameLost()) e.append(nameLostHint());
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
  // (The bridge's fixtures are listed under it.)
  const fresh = found.fresh.filter((f) => !bridgeHub.lamp({ mac: f.id, url: f.url }));
  const foundResults = query ? fresh.filter((dev) => matches(dev.name, dev.host, dev.id)) : fresh;
  appendConnectionNotices(wrap, actions.close);

  const ofBridge = bridgeDevices(devices);
  const bridgeIds = new Set(ofBridge.map((d) => d.id));
  const bridgeResults = query ? ofBridge.filter((dev) => matches(dev.label, deviceHost(dev), dev.bleMac)) : ofBridge;
  if (query && savedResults.length === 0 && foundResults.length === 0 && bridgeResults.length === 0) {
    wrap.append(EmptyState({ icon: "device", title: "No devices match your search" }));
    return wrap;
  }
  const nothing = devices.length === 0 && found.fresh.length === 0 && !bridgeHub.paired;
  if (nothing && !actions.close) {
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
  } else if (nothing) {
    const empty = document.createElement("div");
    empty.className = "device-empty";
    empty.textContent = "No devices yet. Connect one to get started.";
    wrap.append(empty);
  }

  // Display names that appear on more than one device — those rows get the
  // MAC-suffix disambiguator so a user with two "Kitchen"s can tell them apart.
  const nameCounts = new Map<string, number>();
  for (const d of [...devices.filter((d) => !bridgeIds.has(d.id)), ...ofBridge]) nameCounts.set(d.label, (nameCounts.get(d.label) ?? 0) + 1);
  const reachable = (id: string): boolean => {
    const dev = ofBridge.find((d) => d.id === id) ?? deviceStore.get(id);
    return !!dev && isReachable(dev, found);
  };
  const rowOf = (dev: KnownDevice): HTMLElement =>
    deviceRow(
      dev,
      dev.id === activeId,
      actions,
      status,
      reachable(dev.id),
      (nameCounts.get(dev.label) ?? 0) > 1,
      found.matched.get(dev.id),
      hasLooked(dev),
    );
  // Looked for and not found (not the connected one, not a Bluetooth-only one). A lamp whose
  // update was interrupted stays in view: its row leads to the way back. So does one that is
  // back in a minute or two.
  const inactive = (dev: KnownDevice): boolean =>
    dev.id !== activeId && !dev.unfinishedUpdate && !chipUpdates.updating(dev.bleMac) && !reachable(dev.id) && !isBleUrl(dev.wssUrl) && deviceProber.hasProbed(dev.id);

  // Mesh members sit under their gateway's row, shown (each connects on its own; the field
  // missed them folded away); a group whose gateway is inactive is inactive as a whole.
  // (Fixtures of the bridge group among themselves: they are listed under it.)
  const groups = query
    ? []
    : [
        ...meshGroups(ofBridge, meshes, activeId, reachable),
        ...meshGroups(devices.filter((d) => !bridgeIds.has(d.id)), meshes, activeId, reachable),
      ];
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
    box.append(rowOf(dev), collapsible(`mesh:${g.mesh.meshId}`, label, g.members.length, members, "device-mesh-group", true));
    return box;
  };
  if (bridgeHub.paired && (!query || bridgeResults.length > 0)) {
    const box = document.createElement("div");
    box.className = "maps-list device-bridge-list";
    const list = document.createElement("div");
    list.className = "device-mesh-members";
    const rows = bridgeResults.filter((d) => !inGroup.has(d.id));
    if (query) for (const d of rows) list.append(rowOf(d));
    else appendGrouped(list, rows, (dev) => dev.folder, rowOrGroup, { scope: "bridge" });
    const wrapRow = document.createElement("div");
    wrapRow.className = "device-mesh";
    wrapRow.append(bridgeRow(actions));
    if (bridgeResults.length > 0) {
      wrapRow.append(query ? list : collapsible("bridge", "Fixtures", bridgeResults.length, list, "device-mesh-group", true));
    } else if (bridgeHub.state === "live") {
      const none = document.createElement("p");
      none.className = "device-hint";
      none.textContent = "The bridge hasn't found any fixtures on its Wi-Fi yet.";
      wrapRow.append(none);
    }
    box.append(wrapRow);
    wrap.append(actions.close ? box : deviceBrowserSection("Bridge", box));
  }
  const saved = actions.close ? wrap : document.createElement("div");
  const top = savedResults.filter((d) => !inGroup.has(d.id) && !bridgeIds.has(d.id));
  if (!actions.close && top.length > 0) {
    saved.className = "maps-list";
    wrap.append(deviceBrowserSection("Saved devices", saved));
  }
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
  const connection = savedDeviceStatus(dev, isActive, status, isReachable, probed);
  const dot = document.createElement("span");
  dot.className = "device-dot";
  dot.dataset["state"] = connection.state;
  dot.setAttribute("aria-hidden", "true");

  const info = document.createElement("span");
  info.className = "device-info";
  const name = document.createElement("span");
  name.className = "device-name";
  name.textContent = dev.label;
  const meta = document.createElement("span");
  meta.className = "device-url";
  meta.title = found ? found.host : deviceHost(dev);
  const tag = ambiguousName ? deviceDisambiguator(dev) : "";
  meta.textContent = tag ? `${connection.text} · ${tag}` : connection.text;
  info.append(name, meta);
  return libraryCard("device-row device-library-card", dev.id, () => openDeviceSummary(dev, actions), dot, info);
}

/** Heard on the network, by this browser or by the bridge. */
/** Not reachable is a finding by now, not just "not asked yet". */
function hasLooked(dev: KnownDevice): boolean {
  const lamp = bridgeHub.lamp({ mac: dev.bleMac, url: dev.wssUrl });
  if (lamp && (bridgeHub.state === "live" || bridgeHub.reach(lamp) !== "unknown")) return true;
  return deviceProber.hasProbed(dev.id);
}

function savedDeviceStatus(
  dev: KnownDevice,
  isActive: boolean,
  status: typeof appState.status,
  reachable: boolean,
  probed: boolean,
): { state: string; text: string } {
  if (isActive) {
    const w = appState.client?.welcome;
    if (status.state === "connecting" && chipUpdates.updating(dev.bleMac)) return { state: "connecting", text: CHIP_UPDATING_TEXT };
    return {
      state: status.state,
      text: w && inLoader(w) ? `${connectedMeta(status)} · firmware updater` : connectedMeta(status),
    };
  }
  const lamp = bridgeHub.lamp({ mac: dev.bleMac, url: dev.wssUrl });
  const ofBridge = lamp !== undefined;
  if (lamp?.new_identity) return { state: "error", text: "Was it reset?" };
  if (reachable) return { state: "reachable", text: ofBridge ? "Available" : "on this network" };
  if (isBleUrl(dev.wssUrl)) return { state: "offline", text: "Bluetooth" };
  if (chipUpdates.updating(dev.bleMac)) return { state: "connecting", text: CHIP_UPDATING_TEXT };
  if (dev.unfinishedUpdate) return { state: "offline", text: "Update not finished" };
  return { state: "offline", text: !probed ? "Looking for it…" : ofBridge ? "Not answering" : "Can't reach it" };
}

function connectionSubtitle(sheet: SheetHandle): (state: string, text: string) => void {
  sheet.subtitle.classList.add("sheet-status");
  sheet.subtitle.setAttribute("role", "status");
  const dot = document.createElement("span");
  dot.className = "device-dot";
  dot.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  sheet.subtitle.append(dot, label);
  return (state, text) => {
    dot.dataset["state"] = state;
    const sentence = text.charAt(0).toUpperCase() + text.slice(1);
    if (label.textContent !== sentence) label.textContent = sentence;
  };
}

function unfinishedUpdateNote(u: UnfinishedUpdate): HTMLElement {
  const d = document.createElement("div");
  d.className = "k-card";
  d.textContent = `The update to ${u.version || "new firmware"} didn't finish. The lamp may be waiting to continue it.`;
  return d;
}

function appendDisconnect(host: HTMLElement): void {
  if (appState.status.certChanged) return; // The certificate notice has its own Disconnect.
  const label = appState.status.state === "connected" ? "Disconnect" : "Cancel connection";
  host.append(Button({
    label,
    icon: "plug-off",
    variant: "quiet",
    block: true,
    onClick: () => appState.disconnect(),
  }));
}

function connectedMeta(status = appState.status): string {
  const c = appState.client;
  if (!c?.isConnected) return status.text;
  // Whole-mesh control (mesh M5): say so wherever this fixture's connection is shown.
  const peers = meshPeers(c.meshState).length;
  return c.meshRelays && peers > 0 ? `${status.text} · controls ${peers + 1} fixtures` : status.text;
}

function findDeviceRecord(dev: KnownDevice): KnownDevice | undefined {
  const mac = normalizeMac(dev.bleMac);
  const saved = deviceStore.get(dev.id);
  if (saved && (!mac || normalizeMac(saved.bleMac) === mac)) return saved;
  if (mac) return deviceStore.list().find((d) => normalizeMac(d.bleMac) === mac);
  return undefined;
}

/** Render the management controls for a device in either connection entry point. */
function deviceHeader(sheet: SheetHandle, onForget?: () => void): (dev: KnownDevice | undefined) => void {
  let record: KnownDevice | undefined;
  const rename = IconButton("edit", {
    title: "Rename device",
    onClick: () => {
      const dev = record;
      if (!dev) return;
      openLibraryTextEditor("Rename device", "Display name (also used over Bluetooth)", dev.label, (name) =>
        renameDevice(dev, name),
      );
    },
  });
  const share = IconButton("share", {
    title: "Share device",
    onClick: () => {
      const dev = record;
      if (dev) shareFixture(dev, deviceStore.activeId() === dev.id ? appState.client : null);
    },
  });
  const forget = IconButton("trash", {
    title: "Forget device",
    className: "k-sheet-danger",
    onClick: () => void remove(),
  });
  async function remove(): Promise<void> {
    const target = record;
    if (!target) return;
    const ok = await confirmDialog({
      title: "Forget device",
      message: `Remove “${target.label}” from your saved devices?`,
      confirmLabel: "Forget",
      danger: true,
    });
    if (!ok) return;
    const dev = findDeviceRecord(target);
    if (!dev) return;
    onForget?.();
    if (deviceStore.activeId() === dev.id) appState.disconnect();
    deviceStore.forget(dev.id);
    void import("../../store/deviceEvents").then((m) => m.deviceEvents.clear(dev.id));
  }
  return (dev) => {
    const previous = record;
    record = dev;
    if (!dev) {
      if (previous) {
        sheet.actions.replaceChildren();
        sheet.fields.replaceChildren();
      }
      return;
    }
    share.hidden = isBleUrl(dev.wssUrl);
    if (!previous) sheet.actions.replaceChildren(rename, share, forget);
    if (previous?.id === dev.id && previous.folder === dev.folder) return;
    sheet.fields.replaceChildren(SheetField({
      label: "Folder",
      value: dev.folder ?? "",
      emptyLabel: "Add folder",
      icon: "folder",
      onClick: () => openFolderPicker({
        current: dev.folder ?? "",
        existing: deviceStore.folders(),
        onPick: (folder) => {
          const saved = findDeviceRecord(dev);
          if (saved) deviceStore.setFolder(saved.id, folder);
        },
      }),
    }));
  };
}

async function renameDevice(target: KnownDevice, name: string): Promise<void> {
  const dev = findDeviceRecord(target);
  if (!dev || !name || name === dev.label) return;
  // Queue the new name for the next connection, and push it now when possible.
  deviceStore.rename(dev.id, name);
  const client = deviceStore.activeId() === dev.id ? appState.client : null;
  if (!client?.isConnected) {
    toast("Name saved — applies on next connection");
    return;
  }
  try {
    const w = await client.setDeviceName(name);
    deviceStore.applyWelcome(dev.id, {
      mac: w.mac,
      deviceName: w.deviceName,
      fwGitCommit: w.fwGitCommit,
      fwGitDirty: w.fwGitDirty,
      fwVersion: w.fwVersion,
    });
    deviceStore.takePending(dev.id);
    toast("Device renamed");
  } catch {
    toast("Rename will apply on next connection");
  }
}

/** Quick actions for a saved fixture from the device list. */
function openDeviceSummary(dev: KnownDevice, actions: DeviceListActions): void {
  const sheet = Sheet(dev.label, {
    desktop: "details",
    onClose: () => { for (const stop of subscriptions) stop(); },
  });
  sheet.body.className = "sheet-stack device-summary";
  const setStatus = connectionSubtitle(sheet);
  const renderHeader = deviceHeader(sheet, sheet.close);
  const notices = document.createElement("div");
  const connectionActions = document.createElement("div");
  connectionActions.className = "connection-sheet-actions";
  sheet.body.append(notices, connectionActions);

  function closeSummary(): void {
    sheet.close();
    actions.close?.();
  }
  let record = dev;
  let connectingUrl: string | undefined;
  let question: HTMLElement | null = null;
  const details = Button({
    label: "Open device details",
    icon: "device",
    block: true,
    onClick: () => openDeviceDetail(record, { ...actions, close: closeSummary }),
  });
  details.setAttribute("aria-haspopup", "dialog");
  sheet.footer.append(details);

  function sync(): void {
    record = findDeviceRecord(record) ?? record;
    const status = appState.status;
    const active = deviceStore.activeId() === record.id;
    // Its library ID may change once the welcome confirms the MAC.
    const connecting = connectingUrl !== undefined && appState.client?.url === connectingUrl && status.state !== "connected";
    const found = discovery.view().matched.get(record.id);
    const reachable = isReachable(record);
    const connection = savedDeviceStatus(record, active || connecting, status, reachable, hasLooked(record));
    sheet.title.textContent = record.label;
    setStatus(connection.state, connection.text);
    // (A fixture only the bridge knows has nothing saved to rename or forget yet.)
    renderHeader(findDeviceRecord(record));
    notices.replaceChildren();
    connectionActions.replaceChildren();
    const lamp = bridgeHub.lamp({ mac: record.bleMac, url: record.wssUrl });
    if (lamp?.new_identity && status.state !== "connected") {
      // (One card while the question is open, so that what it says stays.)
      question ??= resetQuestion(lamp, record, () => {
        connectingUrl = record.wssUrl;
        appState.connect(record.wssUrl, record.label);
      });
      notices.append(question);
      if (active || connecting) appendDisconnect(connectionActions);
      return;
    }
    question = null;
    if (active || connecting || (connectingUrl && !appState.client && status.error)) appendConnectionNotices(notices, closeSummary);
    if (active || connecting) {
      if (active && status.state === "connected" && appState.client?.isConnected) {
        const welcome = appState.client.welcome;
        if (waitsForUpdate(welcome)) {
          // Its card above has the one thing it takes: the update.
        } else if (!welcome || !inLoader(welcome)) {
          if (updateLeft(appState.client, sync) && record.updaterTried !== welcome?.fwVersion) notices.append(updateLeftCard(appState.client, closeSummary));
          connectionActions.append(Button({
            label: "Choose an effect",
            icon: "sparkles",
            variant: "quiet",
            onClick: () => {
              closeSummary();
              location.hash = "#/effects";
            },
          }));
        } else {
          // Waiting in its updater: finish the update there, or start its firmware again.
          connectionActions.append(Button({
            label: canStartInstalled(welcome) ? "Get it running again" : "Finish the update",
            icon: "chip",
            variant: "primary",
            block: true,
            onClick: () => {
              closeSummary();
              const client = appState.client;
              // Over Bluetooth it has its own page: the flash sheet talks about Wi-Fi.
              if (client && isBleUrl(client.url)) {
                void openScreen(() => import("./bluetoothRescue"), (m) => m.continueOverBluetooth(record.id, client));
              } else void openScreen(() => import("./flashSheet"), (m) => m.openFlashSheet());
            },
          }));
        }
      }
      // Still trying its old address: the way back doesn't wait for "Cancel connection".
      if (status.state !== "connected") appendUnfinishedUpdate();
      appendDisconnect(connectionActions);
      if (status.state !== "connected") appendLiveViaBridge(lamp);
      return;
    }
    appendUnfinishedUpdate();
    const bluetooth = isBleUrl(record.wssUrl);
    // A Wi-Fi fixture not heard lately still gets a way in: the background probe can miss a
    // busy or just-restarted fixture, and a summary with nothing to tap was a dead end
    // (field, 2026-12-23: a mesh member that "wouldn't let me connect").
    const url = wifiUrl(record, found, (u) => deviceStore.wssTrusted(u));
    if (url) {
      connectionActions.append(Button({
        label: bluetooth ? "Connect over Wi-Fi" : reachable ? "Connect" : "Try to connect",
        icon: "plug",
        variant: "quiet",
        onClick: () => {
          connectingUrl = url;
          appState.connect(url, record.label);
        },
      }));
    }
    if (bluetooth) {
      connectionActions.append(Button({
        label: "Find over Bluetooth",
        icon: "ble-search",
        variant: "quiet",
        onClick: () => bleRediscover(record),
      }));
    }
    appendLiveViaBridge(lamp);
  }
  /** The app handed the lamp to its updater and hasn't seen it run its firmware since. */
  function appendUnfinishedUpdate(): void {
    if (record.unfinishedUpdate) {
      notices.append(unfinishedUpdateNote(record.unfinishedUpdate));
      connectionActions.append(Button({
        label: BRING_BACK_LABEL,
        block: true,
        onClick: () => {
          closeSummary();
          void openScreen(() => import("./recoverLamp"), (m) => m.openRecoverLamp(record.id));
        },
      }));
    }
  }
  /** Behind an older bridge, this fixture may only work on that page. */
  function appendLiveViaBridge(lamp: LivePlayer | undefined): void {
    const open = lamp && liveViaBridgeButton(closeSummary);
    if (open) connectionActions.append(open);
  }
  sync();
  const subscriptions = [appState, deviceStore, discovery, deviceProber, chipUpdates, bridgeHub].map((source) => source.subscribe(sync));
}

/** The last part of an update is left (net/updaterStep.ts): said calmly, the lamp works. */
function updateLeftCard(client: { overBluetooth?: boolean } | null, close: () => void): HTMLElement {
  const card = document.createElement("div");
  card.className = "k-card update-left";
  const title = document.createElement("div");
  title.className = "update-left-title";
  title.textContent = "One part of the last update is left";
  const p = document.createElement("div");
  const ble = client?.overBluetooth === true;
  p.textContent = `The lamp works normally. ${ble ? "Connect to it over Wi-Fi to finish the update; this part needs Wi-Fi." : "Finish the update when it suits you; the light goes off a few times."}`;
  card.append(title, p);
  if (!ble) {
    card.append(Button({
      label: "Finish the update",
      onClick: () => {
        close();
        void openScreen(() => import("./flashSheet"), (m) => m.openFinishUpdate());
      },
    }));
  }
  return card;
}

/** The bridge found a lamp with another certificate than it remembers: only the user knows
 * whether that is a reset. */
function resetQuestion(lamp: LivePlayer, dev: KnownDevice, connect: () => void): HTMLElement {
  const card = document.createElement("div");
  card.className = "k-card";
  card.style.borderColor = "var(--err)";
  const p = document.createElement("div");
  p.style.marginBottom = "var(--sp-2)";
  p.textContent = `${dev.label} has a new security certificate. That's normal after a reset. If nobody reset it, another device may be answering in its place.`;
  const btn = Button({
    label: "I reset it: connect",
    onClick: () => {
      btn.disabled = true;
      bridgeHub.trust(lamp).then(connect).catch((e: unknown) => {
        p.textContent = `That didn't work: ${(e as Error).message}`;
        btn.disabled = false;
      });
    },
  });
  card.append(p, btn);
  return card;
}

/** Technical information and controls for one saved fixture. */
function openDeviceDetail(dev: KnownDevice, actions: DeviceListActions): void {
  let closed = false;
  const sheet = Sheet(dev.label, {
    desktop: "details",
    onClose: () => {
      closed = true;
      for (const stop of subscriptions) stop();
    },
  });
  sheet.body.className = "sheet-stack device-detail";
  const setStatus = connectionSubtitle(sheet);
  let record = dev;
  const current = (): KnownDevice => {
    record = findDeviceRecord(record) ?? record;
    return record;
  };
  const navigate = (hash: string): void => {
    sheet.close();
    actions.close?.();
    location.hash = hash;
  };

  const live = document.createElement("div");
  live.className = "sheet-stack";
  const settings = document.createElement("div");
  settings.className = "sheet-stack sheet-section";
  const extras = document.createElement("div");
  extras.className = "sheet-stack";
  const info = document.createElement("details");
  info.className = "sheet-section sheet-details";
  info.open = deviceStore.activeId() !== dev.id || appState.status.state !== "connected";
  const infoTitle = document.createElement("summary");
  infoTitle.textContent = "Device information";
  const facts = document.createElement("div");
  facts.className = "sheet-stack";
  // Why this lamp can't join a mesh by itself (MeshSection's last state): with its facts.
  const meshNote = document.createElement("div");
  meshNote.className = "sheet-stack";
  // How full the lamp's storage is (feature "storage"): a fact line, and a note only when
  // saving new effects or keypoints is about to stop working.
  const storageNote = document.createElement("div");
  storageNote.className = "sheet-stack";
  let storage: StorageSummary | null = null;
  // Looks the lamp keeps for effects this app doesn't know (savedLooksSheet.ts): only while
  // it has any.
  const looksNote = document.createElement("div");
  looksNote.className = "sheet-stack";
  looksNote.style.marginTop = "var(--sp-3)";
  info.append(infoTitle, facts, storageNote, looksNote, meshNote);
  // What happened to this lamp (restarts and why), with Report on anything
  // abnormal (deviceEventsSheet.ts). Kept on the phone, so offline lamps have it too.
  const history = document.createElement("div");
  history.className = "sheet-stack sheet-section";
  history.append(SheetRow({
    label: "Events",
    icon: "info",
    onClick: () => {
      const cur = current();
      void openScreen(() => import("./deviceEventsSheet"), (m) =>
        m.openDeviceEventsSheet(cur.id, cur.label, {
          client: () => (deviceStore.activeId() === cur.id && appState.client?.isConnected ? appState.client : null),
        }),
      );
    },
  }));
  // "Device log" (the connected lamp's retained log, close reasons and incidents, to copy
  // or share: deviceLogSheet.ts). Needs the lamp connected; sync() fills it.
  const logSlot = document.createElement("div");
  logSlot.className = "sheet-stack";
  history.append(logSlot);
  sheet.body.append(live, settings, extras, history, info);

  function renderRecord(): void {
    const cur = current();
    sheet.title.textContent = cur.label;
    const fw = firmwareCardFields(cur);
    const address = isBleUrl(cur.wssUrl) ? cur.lanUrl : cur.wssUrl;
    facts.replaceChildren(
      deviceFact("LAN address", address ? deviceHost({ ...cur, wssUrl: address }) : "Unknown"),
      deviceFact("MAC address", cur.bleMac || "Unknown"),
      deviceFact("Firmware version", fw.version),
      deviceFact("Firmware build", fw.build, fw),
    );
    // How long the lamp has been up and why it last restarted (welcome.uptime_s/last_reset).
    const boot = deviceStore.activeId() === cur.id && appState.client?.isConnected ? appState.boot : null;
    if (boot) {
      const up = { ...boot, uptimeS: (Date.now() - boot.bootedAtMs) / 1000 };
      facts.append(...uptimeRows(up).map(([k, v]) => deviceFact(k, v)));
    }
    // An ESP32-P4 lamp's Wi-Fi chip (its C6 front end) and whether it is out of date.
    const fe = deviceStore.activeId() === cur.id && appState.client?.isConnected ? frontEndOf(appState.client.welcome) : null;
    if (fe) facts.append(deviceFact("Wi-Fi chip firmware", frontEndLabel(fe)));
    const live = deviceStore.activeId() === cur.id && appState.client?.isConnected;
    if (live && storage) facts.append(deviceFact("Storage", storage.text));
  }

  function showStorage(s: StorageSummary | null): void {
    storage = s;
    renderRecord();
    storageNote.replaceChildren(...(s?.note ? [meshListenNoteEl(s.note)] : []));
    if (s?.note) info.open = true;
  }

  async function showUnknownLooks(client: NonNullable<typeof appState.client>): Promise<void> {
    const { looksToCleanUp, openSavedLooksSheet } = await import("./savedLooksSheet");
    const sets = await looksToCleanUp(client);
    if (closed || shownClient !== client) return;
    looksNote.replaceChildren();
    if (sets.length === 0) return;
    looksNote.append(SheetRow({
      label: "Clean up saved looks",
      value: looksText(countLooks(sets)),
      icon: "trash",
      onClick: () => openSavedLooksSheet(client, sets, () => void showUnknownLooks(client)),
    }));
  }

  let shownClient: typeof appState.client = null;
  function sync(): void {
    const cur = current();
    const status = appState.status;
    const active = deviceStore.activeId() === cur.id;
    const connection = savedDeviceStatus(cur, active, status, isReachable(cur), hasLooked(cur));
    setStatus(connection.state, connection.text);
    const client = active && status.state === "connected" && appState.client?.isConnected ? appState.client : null;

    if (shownClient === client) return;
    shownClient = client;
    storage = null;
    storageNote.replaceChildren();
    looksNote.replaceChildren();
    renderRecord(); // the boot facts follow the connection
    live.replaceChildren();
    settings.replaceChildren();
    extras.replaceChildren();
    logSlot.replaceChildren();
    if (!client) return;
    const w = client.welcome;
    live.append(...lampNoteCards(navigate, undefined, () => {
      sheet.close();
      actions.close?.();
      openUpdate();
    }), storageLostSlot(cur.label));
    if (waitsForUpdate(w)) return; // it refuses everything but the update
    logSlot.append(SheetRow({
      label: "Device log",
      icon: "docs",
      onClick: () => {
        const name = current().label;
        void openScreen(() => import("./deviceLogSheet"), (m) => m.openDeviceLogSheet({ client, name }));
      },
    }));
    // The bridge doesn't pass on what could cut a fixture off or change its wiring.
    const viaBridge = appState.throughBridge;
    if (viaBridge) {
      const p = document.createElement("p");
      p.className = "device-stale-text";
      p.textContent = "Connected through the bridge. Firmware, wiring, color correction and mapping need a direct connection on the same Wi-Fi.";
      settings.append(p, Button({ label: "Connect directly", icon: "wifi", variant: "quiet", onClick: () => appState.connectDirect() }));
    } else if (w && ((w.features ?? []).includes("ota") || inLoader(w))) {
      settings.append(SheetRow({
        label: "Firmware",
        icon: "chip",
        onClick: () => {
          sheet.close();
          actions.close?.();
          void openScreen(() => import("./flashSheet"), (m) => m.openFlashSheet());
        },
      }));
    }
    if (!viaBridge) settings.append(
      SheetRow({ label: "Color correction", icon: "gamma", onClick: () => navigate("#/settings/color-correction") }),
      SheetRow({ label: "Hardware", icon: "chip", onClick: () => navigate("#/settings/hardware") }),
    );
    if (deviceSupportsImuCalibration(w)) {
      const session = w?.sessionId;
      const isCurrent = (): boolean => !closed && shownClient === client &&
        client.isConnected && client.welcome?.sessionId === session;
      const calibrate = SheetRow({
        label: "Calibrate IMU",
        icon: "camera",
        onClick: () => {
          if (!isCurrent()) return;
          calibrate.disabled = true;
          const label = calibrate.querySelector("span");
          if (label) label.textContent = "Copying…";
          void import("./deviceMapCard")
            .then(({ calibrateFromDevice }) => {
              if (isCurrent()) return calibrateFromDevice((route) => {
                if (isCurrent()) navigate(`#${route}`);
              });
            })
            .finally(() => {
              if (label) label.textContent = "Calibrate IMU";
              calibrate.disabled = !isCurrent();
            });
        },
      });
      calibrate.classList.add("k-fade-disabled");
      calibrate.disabled = true;
      const place = (): void => {
        if (!calibrate.parentNode) settings.append(calibrate);
      };
      const known = knownImuAvailability(client);
      if (known && known !== "none") place();
      void (async () => {
        const imu = await deviceImuAvailability(client);
        if (!isCurrent() || imu === "none") return;
        place();
        if (imu !== "ready") return;
        const { deviceMaps } = await import("./deviceMapCard");
        const state = await deviceMaps.probe(client);
        if (isCurrent()) calibrate.disabled = state.kind !== "saved" && state.kind !== "unsaved";
      })().catch(() => undefined);
    }

    if (deviceHasPower(w)) {
      live.append(PowerSection(client, {
        onTransitions: () => navigate("#/device/transitions"),
        onSensors: () => navigate("#/sensors"),
        inMesh: { now: () => meshPeers(client.meshState).length > 0, onChange: (fn) => client.onMeshState(fn) },
      }));
    }
    if (deviceHasWallClock(w)) live.append(ClockSection(client));
    // Loop mode ("loop"): the running loop with Skip / Pause / Back to the loop.
    if (deviceHasLoops(w)) live.append(LoopCard(client, { onOpen: () => navigate("#/device/loops") }));
    if (deviceHasSchedule(w)) live.append(ScheduleSection(client, { onOpen: () => navigate("#/device/schedule") }));
    if ((w?.features ?? []).includes("wifi_policy")) {
      const wifi = document.createElement("div");
      wifi.className = "sheet-stack sheet-section";
      wifi.append(WifiPolicySection(client));
      extras.append(wifi);
    }
    if (deviceHasMesh(w)) {
      extras.append(MeshSection(client, {
        deviceId: cur.id,
        deviceName: cur.label,
        onListenNote: (n) => {
          meshNote.replaceChildren(...(n ? [meshListenNoteEl(n)] : []));
          if (n?.tone === "warn") info.open = true;
        },
        ...(actions.refresh ? { onChange: actions.refresh } : {}),
        navigate,
        connectTo: (id) => {
          const d = deviceStore.list().find((x) => x.id === id);
          if (!d || d.id === cur.id) return null;
          const url = isBleUrl(d.wssUrl) ? d.lanUrl ?? d.wssUrl : d.wssUrl;
          return () => {
            sheet.close();
            actions.close?.();
            appState.connect(url, d.label);
          };
        },
        connectUrl: (url, name) => () => {
          sheet.close();
          actions.close?.();
          appState.connect(url, name);
        },
      }));
    }
    if (deviceHasStorage(w)) {
      void client.getStorage().then(
        (m) => {
          if (!closed && shownClient === client) showStorage(storageSummary(m));
        },
        () => undefined, // an older or busy lamp: no storage line
      );
    }
    if (deviceHasLookCleanup(w)) void showUnknownLooks(client);
    if (deviceHasEffectStore(w)) extras.append(StoredEffectsSection(client));
    if (deviceHasKiosk(w)) extras.append(KioskSection(client));
  }

  renderRecord();
  sync();
  const subscriptions = [
    appState.subscribe(sync),
    deviceStore.subscribe(() => { renderRecord(); sync(); }),
    discovery.subscribe(sync),
    deviceProber.subscribe(sync),
    chipUpdates.subscribe(sync),
    bridgeHub.subscribe(sync),
  ];
}

function deviceFact(label: string, value: string, fw?: FirmwareCardFields): HTMLElement {
  const row = document.createElement("div");
  row.className = "device-detail-row";
  const caption = document.createElement("span");
  caption.className = "device-detail-cap";
  caption.textContent = label;
  if (fw?.buildUrl) {
    const link = document.createElement("a");
    link.className = "device-detail-val metric about-link";
    link.href = fw.buildUrl;
    link.textContent = value;
    link.title = fw.commit;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    row.append(caption, link);
  } else {
    const text = document.createElement("span");
    text.className = "device-detail-val metric";
    text.textContent = value;
    row.append(caption, text);
  }
  return row;
}

/** Under the "not reachable" text of the trust card, for a device that worked here before. */
export const TRUST_AGAIN_TEXT =
  "If it is on and still can't be reached, its certificate may need confirming again: after the " +
  "lamp was reset, or if this browser forgot it.";

/** Before that, where the browser has Bluetooth. */
export const FIND_TEXT =
  "If it is on and near you, find it over Bluetooth. It joins your Wi-Fi again, and the app saves the address it has now.";

/** The same for a lamp its own name may still find ("moved"). `forgets`: a phone or tablet,
 * which can lose the name while the lamp is off (#2168). */
export function movedText(certUrl: string, forgets: boolean): string {
  return (
    "It may have a new address (after a power cut or a router restart) or a new certificate " +
    "(after its storage was reset or couldn't be read). You can also trust it once under its own " +
    `name, ${new URL(certUrl).host}.` +
    (forgets
      ? " A phone or tablet can lose that name while the lamp is off. Then turn its Wi-Fi off and on, and try again."
      : "")
  );
}

/** The trust card's explanation (#444). A browser WebSocket can't tell an untrusted
 * certificate from a device refusing a second client — the netstack player serves
 * ONE Wi-Fi session and refuses others while it is live — so the card names both
 * causes and what to do about each, leading with the likelier one. A device that worked
 * here before is most often just off: its certificate comes second ({@link TRUST_AGAIN_TEXT}, {@link movedText}). */
export function trustText(kind: "first" | "again" | "moved" | "renewed", name?: string): string {
  const who = name || "This device";
  if (kind === "renewed") {
    return (
      `${who} has a new certificate, because its storage couldn't be read or was reset. Confirm it ` +
      "once more to connect. If its page doesn't open, the lamp is off or still starting."
    );
  }
  if (kind !== "first") {
    return (
      `${who} isn't reachable over Wi-Fi. It may be switched off, restarting or on another ` +
      "network. It serves one Wi-Fi connection at a time, so close the Splanc agent, another " +
      "phone or browser tab that may be using it. Once it answers, this reconnects by itself."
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
  // The "moved" prompt trusts the lamp under its mDNS name, not at the saved address it
  // stopped answering at: afterwards, look for it (by its MAC) rather than redial that.
  const movedId = new URL(certUrl).host !== deviceHostKey(wssUrl) ? deviceStore.activeId() : null;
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
      () =>
        movedId
          ? appState.redialDevice(movedId, true)
          : appState.connect(wssUrl, undefined, { coldRetryLimit: 6, ...(confirmed ? { trustedBefore: true } : {}) }),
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
