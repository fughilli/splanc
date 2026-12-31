/**
 * Known-devices store (design doc §6.2 / §7.5) — localStorage-backed list of
 * players the user has connected to. Each record keeps the display name (which
 * is also the device's Bluetooth-advertised name), the last-known LAN address
 * (the wss URL), and the hardware MAC the device reports in its `welcome`. That
 * MAC lets the app recognize the SAME player across the BLE-onboarding and LAN
 * paths. Screens read/mutate through this module only.
 */

import { currentSelection, saveSelection, type ActiveSelection } from "./activeSelection";
import { parseUnfinishedUpdate, parseWifiSetup, type UnfinishedUpdate, type WifiSetup } from "./lampRecovery";

export interface KnownDevice {
  id: string;
  /** Last-known LAN address as a wss URL (wss://host[:port]/ws). */
  wssUrl: string;
  /** Display name — also the device's Bluetooth-advertised name. */
  label: string;
  /** Last hardware MAC the device reported (welcome.mac); "" until seen. */
  bleMac: string;
  /** Web Bluetooth's stable device id captured when this device was provisioned
   * over BLE — used to warn if a re-discover picks a DIFFERENT physical device. */
  bleId?: string;
  /** True once the device reported its own name (so a host fallback never
   * clobbers a real device name). */
  named: boolean;
  /** A rename queued while disconnected — pushed to the device on next connect
   * (which renames its Bluetooth advertisement + persists it). */
  pendingName?: string;
  /** Optional folder for organizing devices; "" / absent = ungrouped. */
  folder?: string;
  /** Firmware git commit last reported in `welcome` (full hash); absent/"" until
   * seen or on older firmware. Shown + linked on the device card (FUG-126). */
  fwGitCommit?: string;
  /** Whether that firmware build had a dirty working tree. */
  fwGitDirty?: boolean;
  /** Firmware release version last reported in `welcome` (nearest firmware-v*
   * tag, e.g. "1.2.0"); absent/"" until seen or on older firmware. Shown on the
   * device card alongside the commit. */
  fwVersion?: string;
  /** Diffuse-capture stride length (LED spacing between lit pixels per phase),
   * a PER-DEVICE setting — it depends on this fixture's physical LED pitch and
   * diffuser, so it's persisted with the device and reused on every re-map.
   * Set on the Hardware Setup page; absent = the capture default. */
  captureStride?: number;
  /** Per-output-channel capture profile (index = hardware channel): `regular`
   * (every LED coded, dense) or `strided` (stride N, diffuse detector). A mixed
   * fixture (a dense LED curtain on CH0 + a diffused rope on CH1) needs both in
   * one map. Absent / all-null = today's per-device behaviour (captureStride +
   * the global diffuse toggle) — see capture/channelCapture.ts. */
  captureChannels?: (ChannelCaptureProfile | null)[];
  /** A Bluetooth (`ble:`) record's last-known LAN address (wss URL), kept when the
   * device's Wi-Fi record is merged into it on a Bluetooth connect, so falling back
   * to Bluetooth never loses the way back to Wi-Fi (#444). Absent on wss records. */
  lanUrl?: string;
  /** The last address of a lamp now saved under its own `.local` name. A phone may stop
   * finding that name, so this one is still tried (net/redial.ts). */
  lastAddr?: string;
  /** ISO time a wss session last reached `welcome` at this record's LAN address
   * (wssUrl, or lanUrl for a Bluetooth record): its certificate was trusted in this
   * browser. A later failure there is then far likelier a busy or unreachable device
   * than a cert to trust (net/client.ts trustedBefore). */
  wssOkAt?: string;
  /** The lamp's next start brings a new certificate, as far as the app knows (it couldn't read
   * its storage): the failure after it is the certificate, not a lamp that is off. Until the
   * next welcome. */
  certNew?: true;
  /** This app gave the lamp its Wi-Fi (store/lampRecovery.ts). */
  wifiSetup?: WifiSetup;
  /** An update that was started and not seen to finish (store/lampRecovery.ts). */
  unfinishedUpdate?: UnfinishedUpdate;
  /** The release whose updater didn't start on this lamp (net/updaterStep.ts "earlier"): that
   * one isn't offered again. */
  updaterTried?: string;
  /** ISO timestamp of the last successful connection. */
  lastSeen: string;
}

/** An address that only resolves by mDNS. */
export function isLocalName(url: string): boolean {
  return labelForUrl(url).replace(/:\d+$/, "").toLowerCase().endsWith(".local");
}

/** Whether a URL is a synthetic Bluetooth key (`ble:<id>`), not a LAN address. */
function isBleKey(url: string): boolean {
  return url.startsWith("ble:");
}

/** How one output channel is captured (see KnownDevice.captureChannels). */
export type ChannelCaptureMode = "regular" | "strided";
export interface ChannelCaptureProfile {
  mode: ChannelCaptureMode;
  /** Stride spacing for `strided` (clamped like captureStride); ignored for
   * `regular`. */
  stride: number;
}

/** A stored per-channel entry, validated (anything malformed reads as unset). */
export function sanitizeChannelCapture(p: unknown): ChannelCaptureProfile | null {
  if (!p || typeof p !== "object") return null;
  const o = p as { mode?: unknown; stride?: unknown };
  if (o.mode !== "regular" && o.mode !== "strided") return null;
  return { mode: o.mode, stride: clampCaptureStride(o.stride) ?? DEFAULT_CAPTURE_STRIDE };
}

function sanitizeChannelCaptures(v: unknown): (ChannelCaptureProfile | null)[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.slice(0, MAX_CAPTURE_CHANNELS).map(sanitizeChannelCapture);
  while (out.length > 0 && out[out.length - 1] === null) out.pop();
  return out.length > 0 ? out : undefined;
}

/** Output channels a per-channel capture profile can describe. */
export const MAX_CAPTURE_CHANNELS = 16;

/** Bounds for the per-device diffuse-capture stride (matches capture.ts). */
export const MIN_CAPTURE_STRIDE = 1;
export const MAX_CAPTURE_STRIDE = 16;
export const DEFAULT_CAPTURE_STRIDE = 4;

const KEY = "ledmapper.devices";
/** deviceEffects.ts's store (id -> effects sent to that device). */
const DEVICE_EFFECTS_KEY = "ledmapper.deviceEffects";
const ACTIVE_KEY = "ledmapper.activeDevice";
/** The device most recently made active; kept after a disconnect (unlike ACTIVE_KEY). */
const LAST_KEY = "ledmapper.lastDevice";

type Listener = () => void;

/** Friendly default label from a wss URL (host[:port]). */
function labelForUrl(wssUrl: string): string {
  try {
    return new URL(wssUrl).host;
  } catch {
    return wssUrl;
  }
}

/** Fill in fields absent from older stored records. NB: every read() maps stored
 * records through here, so any field NOT copied is silently dropped on read-back.
 * The firmware build info (fwGitCommit/fwGitDirty/fwVersion) was missing — so the
 * device card always re-read "unknown (connect once)" even right after a welcome
 * populated it. Preserve them (kept optional so older records without them work). */
function normalize(d: Partial<KnownDevice> & { id: string; wssUrl: string }): KnownDevice {
  return {
    id: d.id,
    wssUrl: d.wssUrl,
    label: d.label ?? labelForUrl(d.wssUrl),
    bleMac: d.bleMac ?? "",
    named: d.named ?? false,
    ...(d.bleId ? { bleId: d.bleId } : {}),
    ...(d.folder ? { folder: d.folder } : {}),
    ...(d.pendingName ? { pendingName: d.pendingName } : {}),
    ...(d.fwGitCommit !== undefined ? { fwGitCommit: d.fwGitCommit } : {}),
    ...(d.fwGitDirty !== undefined ? { fwGitDirty: d.fwGitDirty } : {}),
    ...(d.fwVersion !== undefined ? { fwVersion: d.fwVersion } : {}),
    ...(typeof d.updaterTried === "string" ? { updaterTried: d.updaterTried } : {}),
    ...(d.captureStride !== undefined ? { captureStride: d.captureStride } : {}),
    ...(d.lanUrl ? { lanUrl: d.lanUrl } : {}),
    ...(d.lastAddr ? { lastAddr: d.lastAddr } : {}),
    ...(d.wssOkAt ? { wssOkAt: d.wssOkAt } : {}),
    ...(d.certNew ? { certNew: true as const } : {}),
    ...((): Pick<KnownDevice, "wifiSetup" | "unfinishedUpdate"> => {
      const s = parseWifiSetup(d.wifiSetup);
      const u = parseUnfinishedUpdate(d.unfinishedUpdate);
      return { ...(s ? { wifiSetup: s } : {}), ...(u ? { unfinishedUpdate: u } : {}) };
    })(),
    ...((): Pick<KnownDevice, "captureChannels"> => {
      const cc = sanitizeChannelCaptures(d.captureChannels);
      return cc ? { captureChannels: cc } : {};
    })(),
    lastSeen: d.lastSeen ?? new Date(0).toISOString(),
  };
}

/** Clamp a stride to the supported per-device range, or undefined if not a
 * usable number (so a bad value falls back to the capture default). */
export function clampCaptureStride(n: unknown): number | undefined {
  const v = typeof n === "number" ? n : parseInt(String(n), 10);
  if (!Number.isFinite(v)) return undefined;
  return Math.min(MAX_CAPTURE_STRIDE, Math.max(MIN_CAPTURE_STRIDE, Math.round(v)));
}

function read(): KnownDevice[] {
  try {
    const raw = localStorage.getItem(KEY);
    const arr = raw ? (JSON.parse(raw) as KnownDevice[]) : [];
    return Array.isArray(arr) ? arr.filter((d) => d && d.id && d.wssUrl).map(normalize) : [];
  } catch {
    return [];
  }
}

function write(list: KnownDevice[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* non-fatal */
  }
}

/** Stable id derived from the wss URL (so re-adding the same device dedups). */
function idForUrl(wssUrl: string): string {
  return `dev-${wssUrl.replace(/[^a-z0-9]+/gi, "-")}`;
}

/** The id a record moves to when its address is taken over by another device
 * (applyWelcome): keyed by the hardware MAC, so it can't collide with any URL id. */
function idForMac(mac: string): string {
  return `dev-mac-${mac.replace(/[^0-9a-f]/gi, "").toUpperCase()}`;
}

/** Same hardware MAC, whatever the case / separators. */
function sameMac(a: string, b: string): boolean {
  const n = (m: string): string => m.replace(/[^0-9a-f]/gi, "").toUpperCase();
  return n(a) === n(b);
}

/** Move `old` off its URL id (another device now answers at its address) to a
 * MAC-keyed id, keeping its fields and per-id settings but not its certificate
 * trust (that was the old device's certificate). Returns the list without `old` and
 * with the moved record (unless one for that MAC already exists, or it never had a
 * MAC: then nothing identifies it and it is dropped). */
function displace(list: KnownDevice[], old: KnownDevice): KnownDevice[] {
  const rest = list.filter((x) => x !== old);
  if (!old.bleMac) return rest;
  const movedId = idForMac(old.bleMac);
  if (rest.some((x) => x.id === movedId)) return rest;
  const moved: KnownDevice = { ...old, id: movedId };
  delete moved.wssOkAt;
  moveDeviceData(old.id, movedId);
  return [...rest, moved];
}

/** Carry a device's per-id settings stored outside its record (brightness set point,
 * colour-correction profile, the effects sent to it) from `from` to `to`. A setting
 * `to` already has is kept (a merge never overwrites the survivor's own). */
function moveDeviceData(from: string, to: string): void {
  try {
    for (const prefix of ["brightness:", "cc:profile:"]) {
      const v = localStorage.getItem(prefix + from);
      if (v !== null) {
        if (localStorage.getItem(prefix + to) === null) localStorage.setItem(prefix + to, v);
        localStorage.removeItem(prefix + from);
      }
    }
    const raw = localStorage.getItem(DEVICE_EFFECTS_KEY);
    if (raw) {
      const m = JSON.parse(raw) as Record<string, unknown>;
      if (m && typeof m === "object" && from in m) {
        if (!(to in m)) m[to] = m[from];
        delete m[from];
        localStorage.setItem(DEVICE_EFFECTS_KEY, JSON.stringify(m));
      }
    }
  } catch {
    /* non-fatal: the record itself still moves */
  }
}

/** The record for `wssUrl`: the one under its URL id, else the one most recently seen
 * there (a record re-addressed to it by readdress keeps its MAC id; a record moved
 * aside by displace keeps its old address too, but was seen there before). */
function recordAt(list: KnownDevice[], wssUrl: string): KnownDevice | undefined {
  const byId = list.find((d) => d.id === idForUrl(wssUrl));
  if (byId) return byId;
  let best: KnownDevice | undefined;
  for (const d of list) if (d.wssUrl === wssUrl && (!best || d.lastSeen > best.lastSeen)) best = d;
  return best;
}

/** The host[:port] of a device's LAN address (for the detail view). */
export function deviceHost(dev: KnownDevice): string {
  try {
    return new URL(dev.wssUrl).host;
  } catch {
    return dev.wssUrl;
  }
}

/** A short stable tag that tells two same-named devices apart: the last three
 * octets of the device's MAC ("E2F5EF") — the identity suffix the default
 * "Led Widget XXXXXX" name derives from. "" until a MAC is known (connect once).
 * MAC-based, never name-based, so a rename can't change or hide it. */
export function deviceDisambiguator(dev: Pick<KnownDevice, "bleMac">): string {
  const hex = (dev.bleMac ?? "").replace(/[^0-9a-f]/gi, "").toUpperCase();
  return hex.length >= 6 ? hex.slice(-6) : hex;
}

class DeviceStore {
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  list(): KnownDevice[] {
    return read().sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  }

  get(id: string): KnownDevice | undefined {
    return read().find((d) => d.id === id);
  }

  activeId(): string | null {
    return localStorage.getItem(ACTIVE_KEY);
  }

  /** The active device, else the one most recently connected (if still known). */
  lastId(): string | null {
    const id = this.activeId() ?? localStorage.getItem(LAST_KEY);
    return id && this.get(id) ? id : null;
  }

  active(): KnownDevice | undefined {
    const id = this.activeId();
    return id ? this.get(id) : undefined;
  }

  private mutate(id: string, fn: (d: KnownDevice) => void): KnownDevice | undefined {
    const list = read();
    const d = list.find((x) => x.id === id);
    if (!d) return undefined;
    fn(d);
    write(list);
    this.emit();
    return d;
  }

  /** Add (or refresh lastSeen for) a device by URL; returns its id. Does not
   * change the active selection.
   *
   * `expect` is who the caller knows is at that address (Improv provisioning: the
   * Bluetooth device it just set up, by its own name and Web Bluetooth id). When
   * the saved record for the URL is visibly another fixture (a reused DHCP lease),
   * that record moves aside (see `displace`) and the address gets a fresh one, so
   * the app never shows the old fixture's name while it connects to the new one. */
  upsert(wssUrl: string, label?: string, expect?: { name?: string; bleId?: string }): KnownDevice {
    let list = read();
    const id = idForUrl(wssUrl);
    const now = new Date().toISOString();
    let existing = recordAt(list, wssUrl);
    if (existing && expect) {
      const otherName =
        !!expect.name && existing.named && !existing.pendingName && existing.label !== expect.name;
      const otherBle = !!expect.bleId && !!existing.bleId && existing.bleId !== expect.bleId;
      if (otherName || otherBle) {
        list = displace(list, existing);
        existing = undefined;
      }
    }
    if (existing) {
      existing.lastSeen = now;
      existing.wssUrl = wssUrl;
      if (label && !existing.named) existing.label = label;
      write(list);
      this.emit();
      return existing;
    }
    const dev = normalize({
      id,
      wssUrl,
      label: label ?? expect?.name ?? labelForUrl(wssUrl),
      lastSeen: now,
    });
    list.push(dev);
    write(list);
    this.emit();
    return dev;
  }

  /** Fold a device's `welcome` (mac + device name) into its record: adopt the
   * MAC and, unless a rename is queued, the device's own name as the display
   * name. Also collapses any OTHER record for the same physical device.
   *
   * The store dedups by URL string (idForUrl), but the same player is reachable
   * under different URL spellings — BLE-onboarding registers wss://ledmapper.local/ws
   * while "add device by address" adds wss://<ip>, and a manual entry can differ
   * from a prior one only by an added port/path. Each spelling is a distinct id,
   * so the same device shows up twice. The `welcome` MAC is the true hardware
   * identity, so once we learn it we merge any duplicate that shares it into THIS
   * record — the freshly-connected one, whose URL we know is reachable — folding
   * the absorbed record's user-set fields (folder, BLE id, a queued rename, a
   * user-given name) in so nothing is lost. */
  applyWelcome(
    id: string,
    welcome: {
      mac?: string;
      deviceName?: string;
      fwGitCommit?: string;
      fwGitDirty?: boolean;
      fwVersion?: string;
    },
  ): void {
    let list = read();
    let d = list.find((x) => x.id === id);
    if (!d) return;
    // A DIFFERENT device answered at this record's address: the old one's DHCP lease
    // went to another fixture (CalvinLamp moved .71 -> .75 and PixieLamp2 got .71).
    // Records are keyed by URL, so without this the newcomer's welcome overwrote the
    // old fixture's record (name, MAC, folder, settings) and the app showed the old
    // name while connecting. Move the old fixture's record to a MAC-keyed id (its
    // per-id settings go with it; its certificate trust stays behind, since it is the
    // old device's), and give this address a fresh record for the device that is
    // here. The old record folds back into whichever URL that fixture answers at next
    // (the MAC merge below).
    if (d.bleMac && welcome.mac && !sameMac(d.bleMac, welcome.mac)) {
      list = displace(list, d);
      d = normalize({ id, wssUrl: d.wssUrl, lastSeen: new Date().toISOString() });
      list.push(d);
    }
    if (welcome.mac) d.bleMac = welcome.mac;
    if (welcome.deviceName && !d.pendingName) {
      d.label = welcome.deviceName;
      d.named = true;
    }
    // Build info: adopt whatever the latest welcome reported (a firmware update
    // can change it; "" means older firmware / unstamped — leave prior value).
    if (welcome.fwGitCommit !== undefined) d.fwGitCommit = welcome.fwGitCommit;
    if (welcome.fwGitDirty !== undefined) d.fwGitDirty = welcome.fwGitDirty;
    if (welcome.fwVersion !== undefined) d.fwVersion = welcome.fwVersion;
    d.lastSeen = new Date().toISOString();
    const cur = d;
    const dups = welcome.mac ? list.filter((x) => x.id !== id && x.bleMac && sameMac(x.bleMac, welcome.mac!)) : [];
    for (const dup of dups) {
      const d = cur;
      moveDeviceData(dup.id, id);
      if (!d.folder && dup.folder) d.folder = dup.folder;
      if (!d.bleId && dup.bleId) d.bleId = dup.bleId;
      if (!d.pendingName && dup.pendingName) d.pendingName = dup.pendingName;
      if (dup.wifiSetup && dup.wifiSetup.at > (d.wifiSetup?.at ?? 0)) d.wifiSetup = dup.wifiSetup;
      if (dup.unfinishedUpdate && !d.unfinishedUpdate) d.unfinishedUpdate = dup.unfinishedUpdate;
      // Capture settings set while reached over another path (e.g. LAN at home,
      // then BLE on site) belong to the same physical fixture.
      if (d.captureStride === undefined && dup.captureStride !== undefined) d.captureStride = dup.captureStride;
      if (!d.captureChannels && dup.captureChannels) d.captureChannels = dup.captureChannels;
      if (!d.named && dup.named) {
        d.label = dup.label;
        d.named = true;
      }
      // Reached over Bluetooth now: keep the Wi-Fi record's LAN address (and that it
      // was trusted) so the device can still be connected over Wi-Fi from here.
      if (isBleKey(d.wssUrl)) {
        const lan = isBleKey(dup.wssUrl) ? dup.lanUrl : dup.wssUrl;
        if (lan && (!d.lanUrl || (dup.wssOkAt ?? "") > (d.wssOkAt ?? ""))) {
          d.lanUrl = lan;
          if (dup.wssOkAt) d.wssOkAt = dup.wssOkAt;
          else delete d.wssOkAt;
        }
      }
    }
    write(dups.length ? list.filter((x) => !dups.includes(x)) : list);
    const active = this.activeId();
    if (active && dups.some((x) => x.id === active)) this.setActive(id);
    else if (active === id && cur.bleMac) {
      // The active lamp's MAC (or name) just became known or changed: the durable
      // selection carries it, so it survives this record's id changing later.
      const saved = currentSelection();
      if (!saved || saved.id !== id || !saved.mac || !sameMac(saved.mac, cur.bleMac) || saved.label !== cur.label) {
        this.saveSelection(id);
      }
    }
    this.emit();
  }

  /** A wss session at `wssUrl` reached `welcome`: its certificate is trusted in
   * this browser (see KnownDevice.wssOkAt). */
  markWssOk(wssUrl: string): void {
    if (isBleKey(wssUrl)) return;
    this.mutate(this.idAt(wssUrl), (d) => {
      d.wssOkAt = new Date().toISOString();
      delete d.certNew;
    });
  }

  /** The lamp said that its next start brings a new certificate (KnownDevice.certNew). */
  expectNewCert(id: string): void {
    this.mutate(id, (d) => {
      d.certNew = true;
    });
  }

  /** Whether a wss session at `wssUrl` has reached `welcome` in this browser before
   * (on its own record, or as a Bluetooth record's remembered LAN address). */
  wssTrusted(wssUrl: string): boolean {
    return read().some((d) => !!d.wssOkAt && (d.wssUrl === wssUrl || d.lanUrl === wssUrl));
  }

  /** Record the Web Bluetooth device id captured during BLE provisioning, keyed
   * by the resulting wss URL. */
  setBleId(wssUrl: string, bleId: string): void {
    if (!bleId) return;
    this.mutate(this.idAt(wssUrl), (d) => {
      d.bleId = bleId;
    });
  }

  /** This app just gave the lamp at `wssUrl` its Wi-Fi. */
  setWifiSetup(wssUrl: string, setup: WifiSetup): void {
    if (!setup.by) return;
    this.mutate(this.idAt(wssUrl), (d) => {
      d.wifiSetup = setup;
    });
  }

  /** An update was handed to the lamp's updater, or (null) the lamp runs its firmware. */
  setUnfinishedUpdate(id: string, update: UnfinishedUpdate | null): void {
    if (!update && !this.get(id)?.unfinishedUpdate) return;
    this.mutate(id, (d) => {
      if (update) d.unfinishedUpdate = update;
      else delete d.unfinishedUpdate;
    });
  }

  setUpdaterTried(id: string, version: string): void {
    if (!this.get(id) || this.get(id)?.updaterTried === version) return;
    this.mutate(id, (d) => {
      d.updaterTried = version;
    });
  }

  /** Where the lamp saved under its own name is now (it said so itself), or (null) no longer:
   * another lamp answered at its last address. */
  setLastAddr(id: string, url: string | null): void {
    const d = this.get(id);
    if (!d || !isLocalName(d.wssUrl) || (d.lastAddr ?? null) === url) return;
    this.mutate(id, (x) => {
      if (url) x.lastAddr = url;
      else delete x.lastAddr;
    });
    if (this.activeId() === id) this.saveSelection(id);
  }

  /** The id of the record saved at `wssUrl`: its URL id, or the MAC id of a record
   * re-addressed there (readdress). */
  private idAt(wssUrl: string): string {
    return recordAt(read(), wssUrl)?.id ?? idForUrl(wssUrl);
  }

  /**
   * The device came back at another address (a new DHCP lease after a power cut, F3)
   * and its welcome there carried this record's MAC (net/redial.ts verified it): point
   * the record at `wssUrl`. The record moves to its MAC id, which no address can take
   * later, with its per-id settings, and stays the active / last device. Any other
   * record saved at `wssUrl` was a fixture that has left that address (the welcome
   * there was this device's): it moves aside like in applyWelcome. `trusted`: the
   * welcome came over a browser WebSocket, so this browser trusts the certificate at
   * the new address (wssOkAt). Returns the record (null when unknown or MAC-less).
   */
  readdress(id: string, wssUrl: string, trusted: boolean): KnownDevice | null {
    let list = read();
    const d = list.find((x) => x.id === id);
    if (!d || !d.bleMac || isBleKey(d.wssUrl) || isBleKey(wssUrl)) return null;
    for (const other of list.filter((x) => x !== d && x.wssUrl === wssUrl)) {
      list = other.bleMac && sameMac(other.bleMac, d.bleMac) ? list.filter((x) => x !== other) : displace(list, other);
    }
    const newId = idForMac(d.bleMac);
    if (newId !== id) {
      // A leftover record already under this MAC id is the same device: this one wins.
      list = list.filter((x) => x === d || x.id !== newId);
      moveDeviceData(id, newId);
      d.id = newId;
    }
    const now = new Date().toISOString();
    if (!isLocalName(wssUrl)) delete d.lastAddr;
    else if (!isLocalName(d.wssUrl)) d.lastAddr = d.wssUrl;
    d.wssUrl = wssUrl;
    d.lastSeen = now;
    if (trusted) d.wssOkAt = now;
    else delete d.wssOkAt;
    write(list);
    if (newId !== id) {
      if (localStorage.getItem(ACTIVE_KEY) === id) localStorage.setItem(ACTIVE_KEY, newId);
      if (localStorage.getItem(LAST_KEY) === id) localStorage.setItem(LAST_KEY, newId);
    }
    this.emit();
    return d;
  }

  setActive(id: string | null): void {
    if (id === null) localStorage.removeItem(ACTIVE_KEY);
    else {
      localStorage.setItem(ACTIVE_KEY, id);
      localStorage.setItem(LAST_KEY, id);
    }
    this.saveSelection(id);
    this.emit();
  }

  /** Persist the selection durably, by identity (store/activeSelection.ts, F5): the
   * record id plus the lamp's MAC, so a restart finds the same lamp even if its record
   * id changed since. Re-saved when the active lamp's MAC becomes known. */
  private saveSelection(id: string | null): void {
    const d = id ? this.get(id) : undefined;
    void saveSelection({ id, mac: d?.bleMac ?? "", label: d?.label ?? "", url: d?.wssUrl ?? "", lastAddr: d?.lastAddr ?? "" });
  }

  /** The saved record a selection points at: by its id, else (the id changed: a MAC
   * merge, a record moved to its MAC id, or the device list lost a later write) the
   * record with its MAC. Never any other lamp: undefined when neither matches. */
  resolveSelection(sel: Pick<ActiveSelection, "id" | "mac">): { dev: KnownDevice; by: "id" | "mac" } | undefined {
    const list = read();
    const byId = sel.id ? list.find((d) => d.id === sel.id) : undefined;
    // An id whose record now holds ANOTHER lamp (its address was taken over) is not it.
    if (byId && (!sel.mac || !byId.bleMac || sameMac(byId.bleMac, sel.mac))) return { dev: byId, by: "id" };
    if (!sel.mac) return undefined;
    const byMac = list
      .filter((d) => d.bleMac && sameMac(d.bleMac, sel.mac))
      .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))[0];
    return byMac ? { dev: byMac, by: "mac" } : undefined;
  }

  /** The selected lamp's record was lost with the device list and is made anew from the
   * selection. It also knows who the lamp is and, saved under its name, its last address:
   * without those a name this phone doesn't find would be the only way to it. */
  rebuild(sel: Pick<ActiveSelection, "mac" | "label" | "url" | "lastAddr">): KnownDevice {
    const dev = this.upsert(sel.url, sel.label || undefined);
    return (
      this.mutate(dev.id, (d) => {
        if (sel.mac && !d.bleMac) d.bleMac = sel.mac;
        if (sel.lastAddr && isLocalName(d.wssUrl)) {
          d.lastAddr = sel.lastAddr;
          d.wssOkAt ??= new Date().toISOString(); // it was reached there (readdress)
        }
      }) ?? dev
    );
  }

  /** Set the display name. Shown immediately (optimistic) and queued as a
   * pendingName to push to the device on the next connection; if a device is
   * connected the caller also pushes it live via client.setDeviceName. */
  rename(id: string, label: string): void {
    const name = label.trim();
    if (!name) return;
    this.mutate(id, (d) => {
      d.label = name;
      d.named = true;
      d.pendingName = name;
    });
  }

  /** Read + clear a queued rename (called when it has been pushed to a device). */
  takePending(id: string): string | undefined {
    let pending: string | undefined;
    this.mutate(id, (d) => {
      pending = d.pendingName;
      delete d.pendingName;
    });
    return pending;
  }

  /** The diffuse-capture stride persisted for a device, or undefined if unset. */
  getCaptureStride(id: string): number | undefined {
    return this.get(id)?.captureStride;
  }

  /** Persist a device's diffuse-capture stride (per-device — it tracks this
   * fixture's LED pitch/diffuser). Pass undefined to clear back to the default. */
  setCaptureStride(id: string, stride: number | undefined): void {
    const v = stride === undefined ? undefined : clampCaptureStride(stride);
    this.mutate(id, (d) => {
      if (v === undefined) delete d.captureStride;
      else d.captureStride = v;
    });
  }

  /** The per-channel capture profiles for a device (index = channel; null =
   * unset), or undefined when none is set (= today's per-device behaviour). */
  getChannelCaptures(id: string): (ChannelCaptureProfile | null)[] | undefined {
    return this.get(id)?.captureChannels;
  }

  /** Set (or clear, with undefined) one channel's capture profile. Clearing the
   * last one removes the field, so the device is back to today's behaviour. */
  setChannelCapture(id: string, channel: number, p: ChannelCaptureProfile | undefined): void {
    if (!Number.isInteger(channel) || channel < 0 || channel >= MAX_CAPTURE_CHANNELS) return;
    const v = p === undefined ? null : sanitizeChannelCapture(p);
    this.mutate(id, (d) => {
      const arr = [...(d.captureChannels ?? [])];
      while (arr.length <= channel) arr.push(null);
      arr[channel] = v;
      const clean = sanitizeChannelCaptures(arr);
      if (clean) d.captureChannels = clean;
      else delete d.captureChannels;
    });
  }

  /** Assign a folder (empty string = ungrouped). */
  setFolder(id: string, folder: string): void {
    this.mutate(id, (d) => {
      d.folder = folder.trim();
    });
  }

  /** Distinct non-empty folder names, sorted. */
  folders(): string[] {
    const set = new Set<string>();
    for (const d of read()) if (d.folder) set.add(d.folder);
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  forget(id: string): void {
    write(read().filter((d) => d.id !== id));
    if (this.activeId() === id) this.setActive(null);
    if (localStorage.getItem(LAST_KEY) === id) localStorage.removeItem(LAST_KEY);
    this.emit();
  }
}

export const deviceStore = new DeviceStore();
export { idForUrl as deviceIdForUrl };
