/**
 * "Finish over Bluetooth": bring a lamp back that waits in its updater, without any Wi-Fi.
 * Opened from "Bring the lamp back" (recoverLamp.ts) with the browser's list, or by the device
 * sheet for a lamp the app is already connected to over Bluetooth (then with that connection).
 *
 * Its own connection otherwise, not appState's: the app would adopt whichever lamp was picked,
 * and what to do here is this page's to say. Texts and choices: net/bleRescue.ts.
 */

import { appState } from "../app/state";
import { openScreen } from "../app/openScreen";
import { Button, Sheet, toast, type SheetHandle } from "../kit";
import { deviceStore } from "../../store/deviceStore";
import {
  BLE_UPLOAD_CHUNK_BYTES,
  bleAvailable,
  bleDeviceUrl,
  bleSocketFactory,
  requestBleDevice,
  type BleDevice,
} from "../../net/bleTransport";
import {
  RESCUE_KEEP_TEXT,
  RESCUE_LOST_TEXT,
  rescueEntries,
  rescueErrorText,
  rescueIntro,
  rescueResumedText,
  takesNewWifi,
} from "../../net/bleRescue";
import { LedMapperClient } from "../../net/client";
import { normalizeMac } from "../../net/discovery";
import type { ImprovDevice } from "../../net/improv";
import { isNativePlatform } from "../../net/native";
import {
  canStartInstalled,
  deviceBoard,
  inLoader,
  loaderReason,
  OtaError,
  startInstalled,
  updateFirmware,
  type DeviceBoard,
} from "../../net/otaUpdate";
import { isChooserCancel } from "../../net/kioskConnect";

/** Whether this browser or app can do it at all. */
export function canRescueOverBluetooth(): boolean {
  return isNativePlatform() || bleAvailable();
}

const CONNECT_MS = 60_000;

/** Straight from the tap: the browser shows its list only then. `onPicked`: a lamp was chosen
 * (not when the list was closed again). */
export function finishOverBluetooth(lampId: string, onPicked?: () => void): void {
  void (async () => {
    let device: BleDevice;
    try {
      device = isNativePlatform()
        ? await (await import("./addDevice")).pickPlayerDeviceNative()
        : await requestBleDevice(); // FIRST: the user gesture
    } catch (e) {
      if (!isChooserCancel(e)) toast(`Bluetooth: ${errText(e)}`, { error: true });
      return;
    }
    onPicked?.();
    // The lamp takes one Bluetooth connection.
    if (appState.client?.url === bleDeviceUrl(device)) appState.disconnect();
    new Rescue(lampId, device, null).connect();
  })();
}

/** For the lamp the app is connected to over Bluetooth, waiting in its updater. */
export function continueOverBluetooth(lampId: string, client: LedMapperClient): void {
  new Rescue(lampId, null, client).show();
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function p(text: string): HTMLElement {
  const el = document.createElement("p");
  el.textContent = text;
  return el;
}

class Rescue {
  private readonly sheet: SheetHandle;
  private client: LedMapperClient | null;
  private closed = false;
  private readonly awake = new ScreenAwake();

  constructor(
    private readonly lampId: string,
    private readonly device: BleDevice | null,
    /** The app's own connection, which stays when this page closes. */
    private readonly shared: LedMapperClient | null,
  ) {
    this.client = shared;
    this.sheet = Sheet(`Bring ${this.name()} back`, {
      onClose: () => {
        this.closed = true;
        this.awake.release();
        this.drop();
      },
    });
    this.sheet.body.classList.add("flash-sheet");
  }

  private name(): string {
    return deviceStore.get(this.lampId)?.label || this.device?.name || "the lamp";
  }

  private drop(): void {
    if (this.client && this.client !== this.shared) this.client.close();
    this.client = null;
  }

  private wanted = (): boolean => !this.closed && (!this.shared || appState.client === this.shared);

  private render(...els: HTMLElement[]): void {
    this.sheet.body.replaceChildren(...els);
  }

  private status(text: string, kind: "" | "ok" | "err" = ""): HTMLElement {
    const el = document.createElement("div");
    el.className = `flash-status${kind ? ` flash-status--${kind}` : ""}`;
    el.setAttribute("role", "status");
    el.textContent = text;
    return el;
  }

  connect(): void {
    const device = this.device;
    if (!device) return;
    this.drop();
    this.render(this.status("Connecting over Bluetooth…"), p("Stay near the lamp."));
    const client = new LedMapperClient(bleDeviceUrl(device), {
      socketFactory: bleSocketFactory(device),
      certTrustPossible: false,
      coldRetryLimit: 6,
      uploadChunkBytes: BLE_UPLOAD_CHUNK_BYTES,
    });
    this.client = client;
    void (async () => {
      try {
        // Its first try may fail; the client goes on trying while somebody waits.
        const there = client.waitForWelcome(() => true, CONNECT_MS);
        client.connect().catch(() => undefined);
        await there;
      } catch {
        if (this.closed || this.client !== client) return;
        this.drop();
        this.render(
          this.status("Couldn't connect to the lamp", "err"),
          p("Move closer to it, check that it is switched on, and that no other phone or computer is connected to it."),
          Button({ label: "Try again", icon: "bluetooth", variant: "primary", block: true, onClick: () => this.connect() }),
          this.chooseAgain(),
        );
        return;
      }
      if (!this.closed && this.client === client) this.show();
    })();
  }

  private chooseAgain(): HTMLElement {
    return Button({
      label: "Choose a different lamp",
      variant: "quiet",
      block: true,
      onClick: () => finishOverBluetooth(this.lampId, () => this.sheet.close()),
    });
  }

  /** What the lamp says it is and needs. */
  show(): void {
    const w = this.client?.welcome;
    if (!w) {
      if (this.device) this.connect();
      else this.render(this.status("The Bluetooth connection is gone", "err"), p("Connect to the lamp over Bluetooth again."));
      return;
    }
    const lamp = deviceStore.get(this.lampId);
    if (lamp?.bleMac && w.mac && normalizeMac(w.mac) !== normalizeMac(lamp.bleMac)) {
      this.drop();
      this.render(
        this.status("That's another lamp", "err"),
        p(`You picked “${w.deviceName || w.mac}”, not “${lamp.label}”. Nothing was changed on it.`),
        this.chooseAgain(),
      );
      return;
    }
    if (!inLoader(w)) {
      this.settled();
      this.render(
        this.status(`✓ ${this.name()} is running`, "ok"),
        p(`It runs its firmware${w.fwVersion ? ` (${w.fwVersion})` : ""}, so there is nothing to finish. ${AFTER_TEXT}`),
        ...this.ending(),
      );
      return;
    }
    const reason = loaderReason(w);
    this.render(
      p(rescueIntro(this.name(), reason)),
      Button({
        label: reason === "incomplete" ? "Finish the update" : "Update over Bluetooth",
        icon: "bluetooth",
        variant: "primary",
        block: true,
        onClick: () => void this.update(),
      }),
      ...(canStartInstalled(w)
        ? [Button({ label: "Start without updating", variant: "quiet", block: true, onClick: () => void this.start() })]
        : []),
      ...(takesNewWifi(reason) ? [this.newWifi()] : []),
    );
  }

  /** Give it another network: the add-device dialog, with this lamp already chosen. */
  private newWifi(): HTMLElement {
    return Button({
      label: "Set up another Wi-Fi network",
      icon: "wifi",
      variant: "quiet",
      block: true,
      onClick: () => {
        const inUpdater = inLoader(this.client?.welcome ?? null);
        const device = this.device;
        this.sheet.close();
        if (this.shared && appState.client === this.shared) appState.disconnect(); // one connection at a time
        void openScreen(
          () => import("./addDevice"),
          async (m) => {
            const known = device ? await improvDevice(device) : undefined;
            m.openAddDevice("ble", undefined, { known: true, move: true, inUpdater, ...(known ? { device: known } : {}) });
          },
        );
      },
    });
  }

  private ending(): HTMLElement[] {
    return [
      Button({ label: "Done", variant: "primary", block: true, onClick: () => this.sheet.close() }),
      this.newWifi(),
    ];
  }

  /** The lamp runs its firmware: nothing is left to finish. */
  private settled(): void {
    const w = this.client?.welcome;
    if (w && deviceStore.get(this.lampId)) {
      deviceStore.applyWelcome(this.lampId, {
        mac: w.mac,
        deviceName: w.deviceName,
        fwGitCommit: w.fwGitCommit,
        fwGitDirty: w.fwGitDirty,
        fwVersion: w.fwVersion,
      });
    }
    deviceStore.setUnfinishedUpdate(this.lampId, null);
  }

  private failed(title: string, e: unknown): void {
    this.awake.release();
    if (this.closed) return;
    this.render(
      this.status(title, "err"),
      p(rescueErrorText(e)),
      Button({ label: "Try again", icon: "bluetooth", variant: "primary", block: true, onClick: () => this.show() }),
    );
  }

  private async start(): Promise<void> {
    const client = this.client;
    if (!client) return this.show();
    const status = this.status("Starting the firmware…");
    this.render(status, p("Keep the lamp switched on and stay near it for the next minute."));
    this.awake.hold();
    try {
      await startInstalled(client, { onStatus: (t) => (status.textContent = t), stillWanted: this.wanted });
      this.awake.release();
      if (this.closed) return;
      this.settled();
      this.render(this.status(`✓ ${this.name()} is running`, "ok"), p(AFTER_TEXT), ...this.ending());
    } catch (e) {
      this.failed("The lamp didn't start", e);
    }
  }

  private async update(): Promise<void> {
    const client = this.client;
    if (!client?.welcome) return this.show();
    const status = this.status("Getting the firmware…");
    const bar = document.createElement("div");
    bar.className = "flash-bar";
    const fill = document.createElement("div");
    fill.className = "flash-bar-fill";
    bar.append(fill);
    const keep = p(RESCUE_KEEP_TEXT);
    this.render(status, bar, keep);
    this.awake.hold();
    try {
      const { version, pkg, keyEpoch } = await rescueSource.load(
        deviceStore.get(this.lampId)?.unfinishedUpdate?.version ?? "",
        deviceBoard(client.welcome),
      );
      if (this.closed) return;
      // It may have gone back to its firmware by itself meanwhile (5 minutes without a task).
      if (client.welcome && !inLoader(client.welcome)) return this.show();
      const lamp = deviceStore.get(this.lampId);
      if (lamp) {
        // From here the lamp needs this to be finished: the app says so until it has been.
        const ssid = lamp.unfinishedUpdate?.ssid || lamp.wifiSetup?.ssid || "";
        deviceStore.setUnfinishedUpdate(this.lampId, { version, ssid, at: Date.now() });
      }
      let drops = 0;
      let lost = false;
      const result = await updateFirmware(client, pkg, {
        ...(keyEpoch ? { keyEpoch } : {}),
        // The lamp keeps what arrived: go on for as long as this page is open.
        resumeWaitMs: 24 * 3600_000,
        maxResumes: Infinity,
        stillWanted: this.wanted,
        onProgress: (pr) => {
          const pct = pr.total > 0 ? Math.min(100, Math.round((pr.sent / pr.total) * 100)) : 0;
          fill.style.width = `${pct}%`;
          if (pr.phase === "resume" && !lost) {
            lost = true;
            drops++;
            keep.textContent = RESCUE_LOST_TEXT;
          } else if (pr.phase === "transfer" && lost) {
            lost = false;
            keep.textContent = rescueResumedText(drops);
          }
          status.textContent =
            pr.phase === "transfer"
              ? `Sending the firmware… ${pct}%`
              : pr.phase === "resume" || (pr.phase === "wait" && lost)
                ? `Reconnecting… (${pct}% sent)`
                : pr.phase === "verify"
                  ? "Checking the firmware…"
                  : "Starting the new firmware…";
        },
      });
      this.awake.release();
      if (this.closed) return;
      this.settled();
      this.render(
        this.status(`✓ Updated${version ? ` to ${version}` : ""}`, "ok"),
        p(`${this.name()} is running again${result.resumes ? ", although the connection dropped on the way" : ""}. ${AFTER_TEXT}`),
        ...this.ending(),
      );
    } catch (e) {
      this.failed("The update isn't finished", e);
    }
  }
}

interface RescueFirmware {
  version: string;
  pkg: Uint8Array;
  keyEpoch?: Uint8Array;
}

/** The firmware to send, from the phone's store when it is offline. (An object, so that the
 * tests can put their own in.) */
export const rescueSource = {
  async load(wanted: string, board: DeviceBoard): Promise<RescueFirmware> {
    const [{ loadReleaseFirmwareIndex }, { loadFirmwareIndex }, { cachedIds }, { entriesForBoard }, { c6Package }] = await Promise.all([
      import("../../flash/githubReleaseRepo"),
      import("../../flash/firmwareRepo"),
      import("../../flash/firmwareCache"),
      import("../../flash/boardMatch"),
      import("./flashSheet"),
    ]);
    // Like the flash sheet: without a release, what this build of the app brings along.
    const index = (await loadReleaseFirmwareIndex()) ?? (await loadFirmwareIndex());
    const entries = index ? entriesForBoard(index.entries, board) : [];
    for (const e of rescueEntries(entries, wanted, await cachedIds())) {
      try {
        return { version: e.version ?? "", ...(await c6Package(e)) };
      } catch {
        // Not to be had (offline, or it can't be installed this way): the next one.
      }
    }
    throw new OtaError(
      "no_package",
      "The firmware couldn't be downloaded, and this device has none stored. Bluetooth is only for the lamp: " +
        "go online over Wi-Fi or mobile data, then try again.",
    );
  },
};

const AFTER_TEXT = "It joins its Wi-Fi network by itself. If that network is gone, set up another one now.";

/** The picked lamp as the Wi-Fi set-up knows it. */
async function improvDevice(device: BleDevice): Promise<ImprovDevice | undefined> {
  if (!isNativePlatform()) return device as unknown as ImprovDevice;
  if (!device.id) return undefined;
  return (await import("../../net/capacitorImprov")).improvDeviceById(device.id, device.name);
}

/** Keeps the screen on: a locked phone stops the page and with it the transfer. */
class ScreenAwake {
  private lock: { release(): Promise<void> } | null = null;
  private wantIt = false;

  hold(): void {
    if (this.wantIt) return;
    this.wantIt = true;
    document.addEventListener("visibilitychange", this.ask);
    this.ask();
  }

  release(): void {
    this.wantIt = false;
    document.removeEventListener("visibilitychange", this.ask);
    void this.lock?.release().catch(() => undefined);
    this.lock = null;
  }

  private readonly ask = (): void => {
    const nav = navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } };
    if (!this.wantIt || document.hidden || !nav.wakeLock) return;
    nav.wakeLock.request("screen").then(
      (l) => {
        if (this.wantIt) this.lock = l;
        else void l.release().catch(() => undefined);
      },
      () => undefined,
    );
  };
}
