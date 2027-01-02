/**
 * App state (design doc §7.3) — a tiny observable store plus the global device
 * ConnectionManager. Screens read `appState` and subscribe; the connection is
 * shared chrome (a single LedMapperClient), so every screen sees the same
 * status pill and every "needs a device" action routes through here.
 */

import { pushWallClock } from "../../net/wallClock";
import { unlockedForUpdate } from "../../net/updateUnlock";
import type { WelcomeMessage } from "@ledmapper/protocol";
import {
  certApprovalUrl,
  ConnectFailedError,
  LedMapperClient,
  type CertRefusal,
  type ClientOptions,
  type LitPattern,
  type SocketFactory,
  type SocketLike,
} from "../../net/client";
import { connectionRegistry, deviceHostKey } from "../../net/connectionRegistry";
import { nativeSocketFactory } from "../../net/nativeSocket";
import { isBleUrl } from "../../net/bleTransport";
import { bridgeHub } from "../../net/bridgeHub";
import { chipUpdates, DROP_SETTLE_MS } from "../../net/chipUpdate";
import { LampPath, type LampPathName } from "../../net/lampPath";
import { deviceStore, isLocalName, type KnownDevice } from "../../store/deviceStore";
import { currentSelection, loadSelection } from "../../store/activeSelection";
import { logEvent, setAppLogRedaction } from "../../store/appLogStore";
import { connTransition, opaqueDeviceId } from "../../store/appLog";

// The app log masks every known device's name / host / URL as its opaque id.
setAppLogRedaction(() => {
  const known: Record<string, string> = {};
  try {
    for (const d of deviceStore.list()) {
      const opaque = opaqueDeviceId(d.id);
      known[d.wssUrl] = opaque;
      if (d.label) known[d.label] = opaque;
      try {
        known[new URL(d.wssUrl).host] = opaque;
      } catch {
        /* ble: */
      }
    }
  } catch {
    /* storage blocked */
  }
  return known;
});
import { noteCertLost } from "./storageAsked";
import { certChangedAgainMessage, certChangedMessage, certPins } from "../../net/deviceTrust";
import { otherLampCertMessage } from "../../net/lampCert";
import { deviceProber } from "../../net/deviceProber";
import { confirmDialog, toast, type PillState } from "../kit";
import type { FpsStateMessage } from "../../net/proto";
import { inLoader, onlyUpdates } from "../../net/otaUpdate";
import { waitsForUpdate } from "../../net/safeStart";
import { pushPendingOnConnect } from "../../capture/imuCalReconnect";
import { deviceHasMesh, meshFallbackNotice } from "../../net/mesh";
import { meshMemberName, onMeshResults, unlockMeshOnConnect } from "../../store/meshSession";
import { meshResultSummary, nodeLabel } from "../screens/meshModel";
import { ComeBack } from "./comeBack";
import { FLOW_KEEPALIVE_MS, FlowHoldPolicy } from "./flowHold";
import { strayErrorNotice } from "./strayError";
import { bootInfo, type BootInfo } from "../../net/lastReset";
import { CATCH_UP_EVERY_MS, meshCatchUp } from "../../store/meshCatchUp";
import { MeshNewerLook, NEWER_LOOK_EVERY_MS } from "../../store/meshNewerLook";
import { addressEvent, changeEvent, connectionEvent, deviceEvents, restartEvent } from "../../store/deviceEvents";
import { addressUrl, findDevice, mdnsHostName, nameOnTapOnly, probeIdentity, type RedialResult } from "../../net/redial";
import { discovery, type FoundFixture } from "../../net/discovery";
import { SYNC_DELAY_MS, syncDeviceLogEvents } from "../../store/deviceLogEvents";
import { LAN_DENIED_STATUS, localNetwork } from "../../net/localNetwork";
import { deviceHasLog } from "../../net/deviceLog";
import { closeLogData, closeSummary, durationLabel, isDeliberate, type AppCloseCause, type SocketCloseInfo } from "../../net/closeReason";

export interface ConnStatus {
  state: PillState;
  text: string;
  /** Set when a self-signed cert must be trusted (cross-origin wss). */
  certUrl: string | null;
  /** With certUrl: "first" = this browser never reached the device over Wi-Fi, so
   * its cert most likely needs trusting; "again" = it did (or the user just trusted
   * it), so the failure is far likelier the device being busy with another client
   * (it serves one Wi-Fi session) or unreachable — the sheet says so and the client
   * keeps retrying by itself (#444). "moved": as "again", with the page of the lamp's own
   * name. "renewed": it did, but the lamp has a new certificate since (KnownDevice.certNew). */
  trustKind?: "first" | "again" | "moved" | "renewed";
  /** Last server/connection error detail (surfaced in the device sheet). */
  error: string | null;
  /** The connected device reported a DIFFERENT certificate than the one first seen
   * for its id (TOFU, net/deviceTrust.ts): warn, offer re-trust (factory reset). */
  certChanged?: {
    mac: string;
    label: string;
    reported: string;
    message: string;
    /** Another lamp than the saved one answers here: accepting connects to this address. */
    otherAt?: string;
    /** It changed only days after the last accepted change: it likely can't keep one. */
    again?: boolean;
  } | null;
}

/** How long openBriefly keeps trying a lamp that refuses: it hands over a session that another
 * app left idle after 15 s (firmware session_takeover.h kIdleMs), and its slowest welcome
 * measured is 8.3 s (ClientOptions.connectTimeoutMs). */
const BRIEF_BUSY_MS = 25_000;

type Listener = () => void;

class AppState {
  private listeners = new Set<Listener>();

  /** Currently active device client (null = explicit offline). */
  client: LedMapperClient | null = null;
  private catchUpTimer: ReturnType<typeof setInterval> | null = null;
  private newerLookTimer: ReturnType<typeof setInterval> | null = null;
  status: ConnStatus = { state: "offline", text: "offline", certUrl: null, error: null };
  /** id of the map selected in the workspace (drives Effects, deep links). */
  selectedMapId: string | null = null;
  theme: "dark" | "light" = "dark";
  /** The connected lamp's boot (when + why it last restarted), from its latest welcome;
   * null from firmware that doesn't report it. */
  boot: BootInfo | null = null;

  /** The ways to the connected lamp, when the paired bridge knows it too. */
  private path: LampPath | null = null;
  /** Stops waiting for the bridge to come back (watchBridge). */
  private bridgeWatch: (() => void) | null = null;

  /** The lamp is used through the bridge: re-mapping, wiring and firmware updates need a
   * direct connection ({@link connectDirect}). */
  get throughBridge(): boolean {
    return this.client !== null && this.path?.current === "bridge";
  }

  /** Connect to the current lamp at its own address, not through the bridge. */
  connectDirect(): void {
    const dev = deviceStore.active();
    if (dev) this.connect(dev.wssUrl, dev.label, { path: "direct" });
  }

  private connTimer: number | null = null;

  /** The client whose lamp is being looked for at a new address (redial), if any. */
  private redialing: { devId: string; client: LedMapperClient | null; beside: boolean } | null = null;
  /** When each device was last looked for (ms), for {@link REDIAL_COOLDOWN_MS}. */
  private readonly redialAt = new Map<string, number>();
  /** Per device: the https origin of its mDNS name, when a search found that name
   * answering with a certificate this browser doesn't trust yet (the trust prompt then
   * points there, so the trust survives later address changes). */
  private readonly redialTrust = new Map<string, string>();
  /** Lamps saved under their own name where something refused at once at their last address:
   * most likely the lamp, with a certificate not trusted there yet. */
  private readonly lastAddrAnswers = new Set<string>();
  /** Lamps whose saved address refused the last attempt, instead of not answering: something
   * is there, so most likely the lamp itself with a certificate not trusted yet. */
  private readonly savedRefused = new Set<string>();
  /** Lamps not reached by their own name on this phone or tablet since they last answered: it
   * may have lost the name while the lamp was off (#2168, {@link nameLost}). */
  private readonly nameMissed = new Set<string>();
  /** The changed certificate was met under the lamp's own name (see {@link retrustCert}). */
  private certChangedAtName = false;
  /** When a lamp's link went, by device id; until it is connected again. */
  private readonly lostAt = new Map<string, number>();

  /** The short state of a lamp that worked here before and now doesn't answer. "trust needed"
   * only once it is known to answer with another certificate. */
  private unreachableText(devId: string, refused = !!this.status.certUrl): string {
    if (this.status.certChanged || (refused && deviceStore.get(devId)?.certNew)) return "trust needed";
    const at = this.lostAt.get(devId);
    return unreachableStatus(at === undefined ? null : Date.now() - at);
  }

  /** Multi-step flows that keep the lamp's session (flowHold.ts). */
  readonly flows = new FlowHoldPolicy();
  private flowTimer: number | null = null;
  private flowInputHooked = false;

  /** A multi-step flow with unsaved state is open (`what` names it): keep the lamp's
   * session while the user works on it, and take it back if another client took it
   * over meanwhile (flowHold.ts). Returns the release; call it when the flow ends. */
  holdFlow(what: string): () => void {
    if (!this.flowInputHooked && typeof document !== "undefined") {
      this.flowInputHooked = true;
      const mark = (): void => this.flows.input(Date.now());
      for (const ev of ["pointerdown", "keydown", "input"]) {
        document.addEventListener(ev, mark, { capture: true, passive: true });
      }
    }
    const release = this.flows.hold(what, Date.now());
    if (this.flowTimer === null && typeof window !== "undefined") {
      this.flowTimer = window.setInterval(() => this.flowTick(), FLOW_KEEPALIVE_MS);
    }
    let done = false;
    return () => {
      if (done) return;
      done = true;
      release();
      if (!this.flows.held && this.flowTimer !== null) {
        clearInterval(this.flowTimer);
        this.flowTimer = null;
      }
    };
  }

  private foregroundHooked = false;
  /** Coming back to the foreground, or back online: check the lamp's link (client.ts
   * checkAlive). A phone that slept or roamed can hold a dead socket the app still shows
   * as connected, with every slider silently doing nothing. */
  private hookForeground(): void {
    if (this.foregroundHooked || typeof document === "undefined") return;
    this.foregroundHooked = true;
    const check = (): void => {
      const c = this.client;
      if (!pageVisible() || !c?.isConnected) return;
      void c.checkAlive().then((alive) => {
        if (!alive) logEvent("conn", "foreground check: the link was silent, reconnecting", {});
      });
    };
    document.addEventListener("visibilitychange", check);
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("online", check);
    }
  }

  private flowTick(): void {
    const c = this.client;
    if (!c?.isConnected || !this.flows.shouldKeepAlive(Date.now(), pageVisible())) return;
    // get_status counts as activity on the lamp (a time_sync_ping does not).
    void c.getStatus().catch(() => undefined);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  private setStatus(patch: Partial<ConnStatus>): void {
    const prev = this.status;
    this.status = { ...this.status, ...patch };
    // No certificate helps while the browser blocks the local network.
    if ((this.status.text === "trust needed" || this.status.text.startsWith(UNREACHABLE)) && localNetwork.for(this.client?.url) === "denied") this.status.text = LAN_DENIED_STATUS;
    this.logStatus(prev);
    this.emit();
  }

  /** Diagnostics app log: a connection state transition, the device as an opaque
   * id (its name, address and URL masked out of the texts). Never throws. */
  private logStatus(prev: ConnStatus): void {
    try {
      const next = this.status;
      const a = { state: prev.state, text: prev.text, error: prev.error ?? null };
      const b = { state: next.state, text: next.text, error: next.error ?? null };
      if (!connTransition(a, b)) return;
      const id = deviceStore.activeId();
      const dev = id ? deviceStore.get(id) : undefined;
      logEvent("conn", `${b.state}: ${b.text}${b.error ? ` — ${b.error}` : ""}`, {
        device: opaqueDeviceId(id),
        transport: dev ? (isBleUrl(dev.wssUrl) ? "ble" : "wifi") : "none",
      });
    } catch {
      /* logging never breaks the connection state */
    }
  }

  /** Follow the browser's local network permission (net/localNetwork.ts): the device sheet
   * shows it, and a connection it held back is made as soon as the user allows it. */
  private followLocalNetwork(): void {
    localNetwork.start(() => {
      const url = this.client?.url;
      if (url && !this.client?.isConnected && this.status.state !== "connected" && localNetwork.for(url) === "granted") {
        this.connect(url, undefined, { coldRetryLimit: 6 });
        return;
      }
      this.setStatus({}); // the text depends on it
    });
  }

  /** Connect to a device by wss URL, tearing down any current client. Records
   * it in the known-devices list and marks it active. Reconnect + cert-trust
   * are handled here so the pill/sheet reflect them everywhere. */
  connect(
    wssUrl: string,
    label?: string,
    opts?: {
      coldRetryLimit?: number;
      socketFactory?: SocketFactory;
      uploadChunkBytes?: number;
      /** The cert is known trusted (the cert page just confirmed it): see
       * ClientOptions.trustedBefore. Otherwise derived from the device store. */
      trustedBefore?: boolean;
      /** Who the caller knows is at `wssUrl` (Improv: the device it just provisioned),
       * so a saved record that is another fixture moves aside (deviceStore.upsert). */
      expect?: { name?: string; bleId?: string };
      /** Restore (no user action): the chosen lamp's MAC. A welcome from another lamp at
       * this address (its lease went to another fixture) is not adopted: the app closes
       * it and stays on the chosen lamp, shown not answering (F5). */
      expectMac?: string;
      /** Only this way to the lamp. Default: its own address or the paired bridge
       * (net/lampPath.ts). */
      path?: LampPathName;
    },
  ): void {
    this.hookForeground();
    this.followLocalNetwork();
    // Release the current connection without probing the device it frees yet: when it
    // is the device we are about to connect to (every reload: restoreActive), that probe
    // opened a second wss next to this one, the player's one TLS slot took one of them
    // and reset the other, and the app sat at "retrying…" for ~3 s.
    const freed = this.detach("switch_device");
    // A Bluetooth device is only reachable through its BLE socket factory (made by
    // the connect flow from a live GATT device). Without one, the fallback below
    // would hand `ble:<id>` to the native WssBridge, which crashes iOS. Keep it
    // offline instead; the user reconnects through the Bluetooth flow.
    if (isBleUrl(wssUrl) && !opts?.socketFactory) {
      this.setStatus({ state: "offline", text: "offline", certUrl: null, error: "Reconnect over Bluetooth" });
      return;
    }
    const dev = deviceStore.upsert(wssUrl, label, opts?.expect);
    deviceStore.setActive(dev.id);
    // A different device was freed: probe it now (it is no longer the active one). Not
    // when it is this same player under another record (an older spelling of its
    // address): that probe would race this connection for the player's TLS slot.
    const freedUrl = freed ? deviceStore.get(freed)?.wssUrl : undefined;
    if (freed && freed !== dev.id && (!freedUrl || deviceHostKey(freedUrl) !== deviceHostKey(wssUrl))) {
      void deviceProber.probeNow(freed);
    }
    // coldRetryLimit defaults to 1 (give up fast on an untrusted cert so we don't
    // starve the cert-approval page's TLS slot). The trust flow passes a higher
    // value: once the user has accepted the cert the only thing left that can
    // fail is a transient — the player freeing a TLS slot the just-closed socket
    // still holds — so retry over the backoff instead of dumping the user back to
    // "trust needed" and making them reconnect by hand.
    const clientOpts: ClientOptions = {};
    if (opts?.coldRetryLimit !== undefined) clientOpts.coldRetryLimit = opts.coldRetryLimit;
    if (opts?.uploadChunkBytes !== undefined) clientOpts.uploadChunkBytes = opts.uploadChunkBytes;
    // In the native wrapper, route the socket through the cert-pinning bridge so
    // the device's self-signed wss:// is trusted (no manual cert accept). Off
    // native this is undefined and the client uses the browser WebSocket.
    // An explicit factory (BLE transport — connect over Bluetooth, offline) wins
    // over the native cert-pinning bridge; both make cert-trust meaningless.
    const path = opts?.socketFactory || opts?.path === "direct" ? null : this.lampPath(dev.id, wssUrl, opts?.trustedBefore === true);
    this.path = path;
    const factory = opts?.socketFactory ?? path?.factory ?? nativeSocketFactory();
    // Reached over Wi-Fi in this browser before (or just trusted): a failure is then
    // not presumed to be the cert (ClientOptions.trustedBefore).
    const trustedBefore = !factory && (opts?.trustedBefore === true || deviceStore.wssTrusted(wssUrl));
    if (trustedBefore) clientOpts.trustedBefore = true;
    const name = (): string => deviceStore.get(dev.id)?.label || label || hostOf(wssUrl);
    // Attempts nothing answered since the last welcome: past REDIAL_AFTER_TIMEOUTS a
    // saved lamp is looked for at a new address (F3), as it is when the retries end at
    // "trust needed". Not over Bluetooth (no address to move).
    let timeouts = 0;
    // The retries ended at "trust needed" (reset on welcome): a refused attempt after
    // that may also start a search (at most once a minute), beside the slow retries.
    let gaveUp = false;
    // Attempts keep failing with no sign of a certificate problem: the lamp is "not
    // reachable" (reset on welcome), not "trust needed": most often it is just off.
    let unreachable = false;
    let attemptAt = 0;
    let searchedForCert = false;
    /** Refusals in a row with a certificate the socket couldn't tell. */
    let certUnknown = 0;
    const redialable = !opts?.socketFactory && !path && !isBleUrl(wssUrl);
    // Saved under its own name: whether that is found is up to this phone and network, so its
    // last address is tried beside the name, not after it.
    const lastAddr = (): string | undefined => (redialable ? deviceStore.get(dev.id)?.lastAddr : undefined);
    // …and the lamp says where it is now, on its own Wi-Fi connection only (#2168).
    if (redialable) clientOpts.askAddress = true;
    const expectMac = opts?.expectMac;
    const otherLamp = (w: WelcomeMessage | null | undefined): boolean =>
      !!expectMac && !!w?.mac && normMac(w.mac) !== normMac(expectMac);
    if (path) clientOpts.idleCheck = path.idleCheck;
    if (factory) {
      clientOpts.socketFactory = factory;
      // …and tell the client the trust affordance is meaningless on this
      // transport, so a transient cold failure (device waking, or one of the
      // ESP's two TLS slots still held by the socket we just closed) retries
      // over the backoff instead of dead-ending at "trust needed".
      clientOpts.certTrustPossible = false;
    }
    const client = new LedMapperClient(wssUrl, clientOpts);
    this.client = client;
    // Register as the sole owner of this device's socket so the liveness prober
    // multiplexes onto it instead of opening a parallel (slot-starving) handshake.
    connectionRegistry.register(client);
    // FUG-82: an effect too heavy for its target keeps playing, slower; the
    // player pushes fps_state when it starts/stops lagging. Mention it once per
    // lagging spell (not an error). Older firmware parked it instead (aborted).
    // A whole-mesh change the gateway refused (alone in its mesh, or this phone's access
    // isn't active there) went to this fixture alone: say so, once a minute at most, so
    // "the effect did nothing on the others" has a reason on screen.
    let fallbackToastAt = -Infinity;
    client.onMeshFallback((code) => {
      const now = Date.now();
      if (now - fallbackToastAt < 60_000) return;
      fallbackToastAt = now;
      toast(meshFallbackNotice(code));
    });
    // The firmware the lamp last welcomed with (the close record outlives the welcome).
    let fw: { version: string | null; build: string | null } | undefined;
    let wasLagging = false;
    client.onFpsState((s) => {
      if (s.aborted) toast(fpsAbortMessage(s), { error: true });
      else if (s.lagging && !wasLagging) toast(fpsLagMessage(s));
      wasLagging = s.lagging;
    });
    client.events = {
      onConnecting: (attempt) => {
        attemptAt = Date.now();
        this.setStatus({
          state: "connecting",
          text: unreachable ? this.unreachableText(dev.id) : attempt <= 1 ? "connecting…" : `connecting (${attempt})…`,
          // Keep a standing reason (not answering / refused) visible across retries.
          error: attempt <= 1 ? null : this.status.error,
        });
      },
      // Say WHY an attempt failed while the client keeps retrying, so a device that
      // is off the network or busy isn't left at a bare "connecting (n)…" (#444).
      onAttemptFailed: (kind) => {
        // (An address nobody has fails too, only later.)
        if (kind === "failed" && Date.now() - attemptAt < REFUSED_AT_ONCE_MS) this.savedRefused.add(dev.id);
        else this.savedRefused.delete(dev.id);
        if (redialable && isLocalName(wssUrl) && nameOnTapOnly()) this.nameMissed.add(dev.id);
        if (lastAddr()) this.maybeRedial(dev.id, client, "not reached by its name", true);
        else if (kind === "timeout" && this.client === client && redialable && ++timeouts >= REDIAL_AFTER_TIMEOUTS) {
          if (this.maybeRedial(dev.id, client, `${timeouts} attempts not answered`, false)) return;
        }
        if (kind === "failed" && gaveUp && redialable) this.maybeRedial(dev.id, client, "still refused", true);
        if (this.client === client && path) {
          const noBridge = bridgeHub.state === "offline" || (bridgeHub.state === "live" && !bridgeHub.passesFrames);
          if (!path.hasDirect && noBridge) this.withoutBridge(wssUrl, label);
          else this.setStatus({ error: `${name()} isn't answering. Retrying…` });
          return;
        }
        if (this.client === client && client.certRejected) {
          this.setStatus({ error: publicAddressMessage(name(), hostOf(wssUrl)) });
          return;
        }
        if (this.client !== client || factory) return;
        if (kind === "timeout") {
          unreachable = true;
          this.setStatus({ text: this.unreachableText(dev.id, false), ...this.movedTrust(dev.id), error: notAnsweringMessage(name(), hostOf(wssUrl)) });
        } else if ((trustedBefore || client.everConnected) && !this.status.certUrl) {
          this.setStatus({ error: refusedMessage(name()) });
        }
      },
      onCertRefused: (r) => {
        if (this.client !== client) return;
        certUnknown = r.reported ? 0 : certUnknown + 1;
        logEvent("conn", `not used: its certificate is not the remembered one (${r.kind})`, { device: opaqueDeviceId(dev.id) });
        // The saved lamp may be at another address by now: look there before asking.
        if (redialable && !searchedForCert) {
          searchedForCert = true;
          if (this.maybeRedial(dev.id, client, "another certificate answers there", false)) return;
        }
        this.askRefused(name(), wssUrl, r, certUnknown);
      },
      // The player handed this (idle) session to another client (#444). The client doesn't
      // reconnect by itself (that would take it straight back): comeBack.ts says when.
      onTakenOver: () => {
        if (this.client !== client) return;
        this.clearReconnectWatch();
        connectionRegistry.unregister(client);
        this.client = null;
        // …unless the user is part-way through a flow on this lamp (a schedule rule):
        // they are using it, the session only looked idle. Take it back at once, so
        // the flow and its unsaved state carry on (flowHold.ts; bounded, no fight).
        if (this.flows.shouldReclaim(Date.now(), pageVisible())) {
          logEvent("conn", `taken over during ${this.flows.flows().join(", ")}: reconnecting`, {
            device: opaqueDeviceId(dev.id),
          });
          this.connect(wssUrl, label, { coldRetryLimit: 6, ...(opts?.socketFactory ? { socketFactory: opts.socketFactory } : {}) });
          return;
        }
        const reconnect = (): void =>
          this.connect(wssUrl, label, { coldRetryLimit: 6, ...(opts?.socketFactory ? { socketFactory: opts.socketFactory } : {}) });
        const lost = client.litPattern;
        if (lost === null) {
          this.comeBackTo(dev.id, wssUrl, name(), reconnect);
          return;
        }
        deviceStore.setActive(null);
        this.setStatus({ state: "offline", text: "offline", certUrl: null, error: takenOverMessage(name()) });
        // A capture or an LED test was running (this phone was locked, or left alone): the
        // lamp ended it for the other client. The pill alone doesn't say that.
        void confirmDialog({ ...lostPatternNotice(name(), lost), confirmLabel: "Reconnect", cancelLabel: "Not now" }).then(
          (ok) => {
            if (ok && this.client === null) reconnect();
          },
        );
      },
      onConnected: (w) => {
        if (otherLamp(w)) {
          if (this.client === client) this.refuseOtherLamp(client, dev.id, name(), wssUrl, w);
          return;
        }
        // Only this lamp's own word, for its own record. Used like any other address: the lamp
        // there must report the right MAC and certificate.
        const at = redialable ? addressUrl(w.address) : null;
        if (at && normMac(w.mac) === normMac(deviceStore.get(dev.id)?.bleMac ?? w.mac)) deviceStore.setLastAddr(dev.id, at);
        timeouts = 0;
        gaveUp = false;
        unreachable = false;
        this.lostAt.delete(dev.id);
        chipUpdates.seen(w);
        this.redialTrust.delete(dev.id);
        this.lastAddrAnswers.delete(dev.id);
        this.nameMissed.delete(dev.id);
        this.setStatus({ state: "connecting", text: "syncing clock…", certUrl: null });
        // The lamp's boot (when + why it last restarted, welcome.uptime_s + last_reset):
        // the device sheet shows it, and every boot seen goes into the lamp's events
        // (the device card's Events; deduped by boot, so a reconnect adds nothing).
        const boot = bootInfo(w as never, Date.now());
        if (this.client === client) this.boot = boot;
        fw = { version: w.fwVersion || null, build: w.fwGitCommit ? w.fwGitCommit.slice(0, 12) : null };
        if (boot) void deviceEvents.record(restartEvent(dev.id, boot, Date.now(), fw));
        // The lamp's own side (feature "device_log"): why it closed the last session (onto
        // the latest connection entry) and its new incidents, as Events. After the connect's
        // own requests; a newer welcome or a disconnect cancels it.
        if (deviceHasLog(w)) {
          const fwNow = fw;
          setTimeout(() => {
            if (this.client !== client || client.welcome !== w) return;
            void syncDeviceLogEvents(client, {
              deviceId: dev.id,
              boot,
              firmware: fwNow,
              events: deviceEvents,
              isCurrent: () => this.client === client && client.welcome === w,
              log: (msg, data) => logEvent("conn", msg, { device: opaqueDeviceId(dev.id), ...(data ?? {}) }),
            });
          }, SYNC_DELAY_MS);
        }
        // A Calibrate IMU solve that never reached this device (it dropped
        // mid-write): push it now, on every (re)connection, until confirmed.
        void pushPendingOnConnect(client, {
          delayMs: 1500,
          isCurrent: () => this.client === client,
          notify: (t) => toast(t),
        }).catch(() => undefined);
        // A lamp of this mesh that was off and is back gets the schedule changes it missed.
        meshCatchUp.use(client);
        // And the other way round: this lamp was away for a change the others have.
        this.newerLook.use(client);
        this.catchUpTimer ??= setInterval(() => {
          void meshCatchUp.tick();
        }, CATCH_UP_EVERY_MS);
        this.newerLookTimer ??= setInterval(() => void this.newerLook.tick(), NEWER_LOOK_EVERY_MS);
        // The lamp's wall clock: this phone's UTC + zone on every (re)connection, after
        // the connect chain's own clock sync has had the link (best effort, silent).
        setTimeout(() => {
          if (this.client !== client || !client.isConnected) return;
          void pushWallClock(client, { keepZone: () => unlockedForUpdate(client) }).catch(() => undefined);
        }, 2500);
      },
      onDisconnected: () => {
        if (!this.lostAt.has(dev.id)) this.lostAt.set(dev.id, Date.now());
        if (this.client === client) {
          chipUpdates.seen(client.welcome); // until just now
          chipUpdates.lost(client.welcome?.mac, DROP_SETTLE_MS);
        }
        this.setStatus({ state: "connecting", text: "reconnecting…" });
        // The client reconnects by itself (e.g. the device restarting through a
        // firmware update), but only the initial connect() ran the post-welcome
        // chain — without this watch the pill sat at "syncing clock…" after the
        // reconnect, and a device back in its updater wasn't called out.
        if (this.client === client) this.watchReconnect(dev.id);
      },
      // Every socket lost, with why (net/closeReason.ts): the app log always, and the
      // lamp's Events unless the user (or a flow) closed it on purpose.
      onSocketClosed: (info) =>
        recordClose(dev.id, { ...info, transport: factory ? (isBleUrl(wssUrl) ? "ble" : "bridge") : "wss" }, fw),
      onServerError: (code, msg) => {
        // An error nobody awaited (a refused slider batch, a busy front end): that change
        // didn't apply, but the connection is fine. A toast, never the connection state
        // (ui/app/strayError.ts: "error" hid every control until a reconnect).
        logEvent("conn", `unawaited server error ${code}: ${msg}`, { device: opaqueDeviceId(dev.id) });
        const n = strayErrorNotice(code, msg, Date.now(), strayErrorToastAt);
        strayErrorToastAt = n.toastAt;
        if (n.toast) toast(n.toast, { error: true });
      },
      // A whole-mesh change the mesh kept refusing (busy) after the client's re-sends: the
      // lamp's Events, not a toast (owner rule). A re-send that got through says nothing.
      onMeshChangeLost: (msg) => {
        logEvent("conn", `mesh change lost after re-sends: ${msg}`, { device: opaqueDeviceId(dev.id) });
        const now = Date.now();
        if (now - meshChangeLostAt < MESH_CHANGE_LOST_EVENT_MS) return;
        meshChangeLostAt = now;
        void deviceEvents.record(changeEvent(dev.id, msg, now)).catch(() => undefined);
      },
      onPlayerFailed: (msg) => {
        logEvent("conn", `the lamp's player did not start: ${msg}`, { device: opaqueDeviceId(dev.id) });
        this.setStatus({ state: "connecting", text: "lamp didn't start", error: playerFailedMessage(name()) });
      },
      // The client gave up auto-retrying because the cert isn't trusted — show
      // the trust affordance and STOP hammering; the user's "Trust & connect"
      // does a fresh connect() once the cert is accepted.
      // A once-trusted lamp that keeps failing may be at a new address (F3): look for it
      // by its MAC. A search that found its mDNS name untrusted points the prompt there.
      onCertTrustNeeded: (url) => {
        const warm = client.everConnected || trustedBefore;
        const moved = warm ? this.redialTrust.get(dev.id) : undefined;
        unreachable = warm;
        this.setStatus({
          state: "connecting",
          text: warm ? this.unreachableText(dev.id, true) : "trust needed",
          ...(moved
            ? this.movedTrust(dev.id)
            : { certUrl: this.lastAddrPage(dev.id) ?? certApprovalUrl(url), trustKind: !warm ? "first" : deviceStore.get(dev.id)?.certNew ? "renewed" : "again" }),
          error: null,
        });
        if (warm && redialable) {
          gaveUp = true;
          this.maybeRedial(dev.id, client, "trust needed at its saved address", true);
        }
      },
    };
    if (lastAddr()) setTimeout(() => this.maybeRedial(dev.id, client, "its name hasn't answered yet", true), NAME_FALLBACK_AFTER_MS);
    void (async () => {
      try {
        await client.connect();
        // Fold the device's identity (MAC + name + build) into its record as soon
        // as we're connected — BEFORE the clock sync — so the device is recorded by
        // its true MAC even if a later step fails, and so a provisional BLE entry
        // that never learns a MAC is distinguishable from a confirmed one in the
        // failure path below. Also push a rename queued while disconnected so the
        // device's Bluetooth name tracks the display name the user set.
        const w = client.welcome;
        // Another lamp answered for the chosen one (refused in onConnected): its welcome
        // must not be folded into the chosen lamp's record either.
        if (otherLamp(w)) return;
        if (w) {
          if (!factory) deviceStore.markWssOk(wssUrl);
          deviceStore.applyWelcome(dev.id, {
            mac: w.mac,
            deviceName: w.deviceName,
            fwGitCommit: w.fwGitCommit,
            fwGitDirty: w.fwGitDirty,
            fwVersion: w.fwVersion,
          });
          if (!inLoader(w)) deviceStore.setUnfinishedUpdate(dev.id, null); // it runs its firmware
          // (A lamp that only takes an update refuses a name: it stays queued.)
          const pending = onlyUpdates(w) ? null : deviceStore.takePending(dev.id);
          if (pending && pending !== w.deviceName) {
            await client
              .setDeviceName(pending)
              .then((nw) =>
                deviceStore.applyWelcome(dev.id, {
                  mac: nw.mac,
                  deviceName: nw.deviceName,
                  fwGitCommit: nw.fwGitCommit,
                  fwGitDirty: nw.fwGitDirty,
                  fwVersion: nw.fwVersion,
                }),
              )
              .catch(() => undefined);
          }
        }
        await this.checkCert(client, dev.id);
        const waiting = waitsForUpdate(client.welcome); // it refuses the clock sync too
        const sync = waiting ? null : await client.syncClock();
        deviceStore.upsert(wssUrl, label); // refresh lastSeen
        // A device in its OTA updater (recovery, docs/design/ota.md) answers only the
        // update protocol: say so, so the user goes to Flash firmware -> Update over Wi-Fi.
        const updater = inLoader(client.welcome);
        this.setStatus({
          state: "connected",
          text: updater ? "in updater" : waiting ? "waiting for an update" : "connected",
          certUrl: null,
          error: null,
        });
        if (updater) {
          toast("This lamp is in its firmware updater. Open it under Devices to get it running again.");
        }
        void sync;
        // A fixture in a mesh this app administers: unlock this connection with the stored
        // admin key, so mesh control and administration work at once (mesh M7).
        if (!updater && deviceHasMesh(client.welcome)) unlockMeshOnConnect(client, () => this.client === client);
        void noteCertLost(client, deviceStore.activeId());
      } catch (e) {
        // Drop a PROVISIONAL BLE entry that never learned an identity (no welcome
        // MAC). It's keyed on an ephemeral Web Bluetooth device.id, so a failed or
        // aborted (re)connect would otherwise strand a duplicate next to the
        // device's real MAC-keyed record — and a `ble:` URL can't be reconnected
        // anyway (the live GATT object is gone; there's nothing to retry). An
        // already-identified device (has a MAC) and every wss entry (stable host
        // key, retryable) are kept.
        // …unless the client is still retrying over its socket factory (BLE keeps the live
        // GATT device, coldRetryLimit > 1): its retry can still reach `welcome`. Forgetting
        // the record and returning here left nothing to run the post-welcome chain, so a
        // kiosk visitor whose first GATT attempt failed sat at "Connecting…" on a live,
        // answered link (only the 2.5 s wall-clock push ran). Watch for the retry instead.
        // A retry that never gets through within the grace still drops the provisional record.
        if (wssUrl.startsWith("ble:") && factory && this.client === client && client.retrying) {
          this.setStatus({ state: "connecting", text: "retrying…", certUrl: null, error: null });
          this.watchReconnect(dev.id);
          window.setTimeout(() => {
            if (this.client !== client || client.everConnected || deviceStore.get(dev.id)?.bleMac) return;
            this.detach();
            deviceStore.forget(dev.id);
            this.setStatus({
              state: "error",
              text: "connection failed",
              certUrl: null,
              error: "Bluetooth connection failed — re-scan to try again",
            });
          }, BLE_RETRY_GRACE_MS);
          return;
        }
        if (wssUrl.startsWith("ble:") && !deviceStore.get(dev.id)?.bleMac) {
          deviceStore.forget(dev.id);
          this.setStatus({
            state: "error",
            text: "connection failed",
            certUrl: null,
            error: "Bluetooth connection failed — re-scan to try again",
          });
          return;
        }
        // The likely cause for a cross-origin wss target is the player's
        // self-signed cert (a WebSocket can never prompt for it). Surface the
        // trust URL. For a cert-trust target the client has STOPPED retrying (so
        // it doesn't starve the cert page's TLS slot); reconnection is driven by
        // the user's "Trust & connect". For other failures it reconnects with
        // backoff, so poll for that completing.
        // …but only where the user could actually DO something about a cert: in
        // the native wrapper the socket comes from the cert-pinning bridge, which
        // already trusts it, so this is an ordinary failure to retry (and note
        // certApprovalUrl alone can't tell — it's always non-null in the wrapper).
        // A connect attempt nothing answered is never a certificate problem (a
        // browser rejects an untrusted cert within the handshake): the client keeps
        // retrying it, so say the device isn't answering instead of sending the user
        // to a cert page that can't load either (#444). Likewise a device this browser
        // has reached before that the client is still retrying: no trust card yet.
        const timedOut = !factory && e instanceof ConnectFailedError && e.kind === "timeout";
        if (this.client !== client || (this.redialing?.client === client && !this.redialing.beside)) return;
        if (e instanceof ConnectFailedError && e.refusal) {
          this.setStatus({ state: "connecting", text: "trust needed", certUrl: null });
          this.watchReconnect(dev.id);
          return;
        }
        if (timedOut || (trustedBefore && !client.hasGivenUp)) {
          this.setStatus({
            state: "connecting",
            text: unreachable ? this.unreachableText(dev.id) : "retrying…",
            ...this.movedTrust(dev.id),
            error: timedOut ? notAnsweringMessage(name(), hostOf(wssUrl)) : refusedMessage(name()),
          });
          this.watchReconnect(dev.id);
          return;
        }
        if (client.hasGivenUp && this.status.certUrl) {
          // onCertTrustNeeded already put up the (right kind of) trust card.
          this.watchReconnect(dev.id);
          return;
        }
        const certUrl = factory ? null : certApprovalUrl(wssUrl);
        this.setStatus({
          state: certUrl ? "connecting" : "error",
          text: !certUrl ? "connection failed" : trustedBefore ? this.unreachableText(dev.id, true) : "trust needed",
          certUrl,
          trustKind: !trustedBefore ? "first" : deviceStore.get(dev.id)?.certNew ? "renewed" : "again",
          error: client.certRejected ? publicAddressMessage(name(), hostOf(wssUrl)) : certUrl ? null : path ? `${name()} isn't answering. Retrying…` : "connection failed — retrying",
        });
        // Watch for a background reconnect in BOTH cases. A cert-trust target whose
        // client was given a retry budget (the trust flow / the HITL journey pass
        // coldRetryLimit > 1) keeps retrying after this first connect() rejects —
        // typically its first socket timed out at the 10 s bound while the player's
        // single TLS slot was still held by the cert page's connection. That retry
        // then reaches `welcome`, but nothing ran the post-welcome chain any more,
        // so the pill sat at "syncing clock…" forever with a live socket. A client
        // that has given up never connects, so the watch just idles until the next
        // connect()/disconnect() clears it.
        this.watchReconnect(dev.id);
      }
    })();
  }

  /** Poll for a background reconnect completing (after cert trust / a flaky
   * network) so the pill flips to connected without a page reload. */
  private watchReconnect(devId?: string): void {
    if (this.connTimer !== null) return;
    // Bound to the client that is current NOW: if the user switches devices, the
    // next client's welcome must never be folded into this device's record.
    const owner = this.client;
    this.connTimer = window.setInterval(() => {
      const c = this.client;
      if (c === null || c !== owner) {
        this.clearReconnectWatch();
        return;
      }
      if (c.isConnected) {
        this.clearReconnectWatch();
        const w = c.welcome;
        // A restore that reached another lamp was refused in onConnected (this.client is
        // null then, so this is only a guard against folding its welcome in).
        if (this.client !== c) return;
        if (devId !== undefined && w) {
          if (!isBleUrl(c.url) && !c.viaFactory) deviceStore.markWssOk(c.url);
          deviceStore.applyWelcome(devId, {
            mac: w.mac,
            deviceName: w.deviceName,
            fwGitCommit: w.fwGitCommit,
            fwGitDirty: w.fwGitDirty,
            fwVersion: w.fwVersion,
          });
        }
        this.setStatus({
          state: "connected",
          text: inLoader(w) ? "in updater" : waitsForUpdate(w) ? "waiting for an update" : "connected",
          certUrl: null,
          error: null,
        });
        void (async () => {
          if (devId !== undefined) await this.checkCert(c, devId).catch(() => undefined);
          // The updater answers only the update protocol (no clock sync).
          if (!onlyUpdates(c.welcome)) await c.syncClock().catch(() => undefined);
          // A fixture in a mesh this app administers: unlock this connection too (a first
          // connect that only got through on a background retry, or any reconnect).
          if (!inLoader(c.welcome) && deviceHasMesh(c.welcome)) unlockMeshOnConnect(c, () => this.client === c);
          if (devId !== undefined) void noteCertLost(c, deviceStore.activeId());
        })();
      }
    }, 600);
  }
  private clearReconnectWatch(): void {
    if (this.connTimer !== null) {
      clearInterval(this.connTimer);
      this.connTimer = null;
    }
  }

  /**
   * Look for the lamp `client` is failing to reach at a new address (soak finding F3:
   * a power cut, a new DHCP lease, and the app dialed the old IP forever), unless it
   * has no MAC to recognise it by, a search is running, or it was looked for within
   * {@link REDIAL_COOLDOWN_MS}. Returns whether a search started.
   *
   * `beside`: the client's retries ended at "trust needed" and go on slowly (one refused
   * handshake per GAVE_UP_RETRY_MS: a busy lamp, a rotated certificate, or a lamp that
   * moved). The search then runs beside them, quietly: the trust card stays, the saved
   * address is not dialed. Otherwise (nothing answers at the saved address) the
   * client's retries pause while the search runs, the saved address is tried too, and
   * the search owns the connection status.
   */
  private maybeRedial(devId: string, client: LedMapperClient, why: string, beside: boolean): boolean {
    if (this.client !== client || this.redialing !== null || client.isConnected) return false;
    const dev = deviceStore.get(devId);
    if (!dev?.bleMac || isBleUrl(dev.wssUrl)) return false;
    const now = Date.now();
    const every = dev.lastAddr ? NAME_FALLBACK_EVERY_MS : REDIAL_COOLDOWN_MS;
    if (now - (this.redialAt.get(devId) ?? -Infinity) < every) return false;
    this.redialAt.set(devId, now);
    void this.redial(devId, client, why, beside);
    return true;
  }

  /** The search itself (see net/redial.ts), then reconnect: at the address where the
   * lamp's welcome carried its MAC (the record follows it there), else at the saved one. */
  private async redial(devId: string, client: LedMapperClient | null, why: string, beside = false, nameConfirmed = false): Promise<void> {
    const dev = deviceStore.get(devId)!;
    this.redialing = { devId, client, beside };
    const from = hostOf(dev.wssUrl);
    const opaque = opaqueDeviceId(devId);
    logEvent("conn", `${why}: looking for it by its MAC`, { device: opaque });
    // Stop the saved address's retries first: they and the probes can reach the same
    // lamp, which has one or two TLS slots.
    if (client && !beside) {
      connectionRegistry.unregister(client);
      client.close("closed");
    }
    if (!beside) this.setStatus({ state: "connecting", text: "looking for it…", certUrl: null, error: lookingMessage(dev.label) });
    const factory = nativeSocketFactory();
    let result: RedialResult = { kind: "not_found", tried: [], nameUntrusted: null, certChanged: null };
    try {
      // Not waited for before the saved address is dialed.
      const found = discoverySnapshot();
      result = await findDevice(dev, {
        probe: (url, signal) => probeIdentity(url, { ...(factory ? { socketFactory: factory } : {}), ...(signal ? { signal } : {}) }),
        found: () => found,
        pinFor: (mac) => certPins.get(mac),
        skipSaved: beside,
        nameConfirmed,
        nameOnTap: nameOnTapOnly(),
        onAttempt: (a) => {
          if (a.source === "last_addr") {
            if (a.rejected === "other_mac") deviceStore.setLastAddr(devId, null); // another lamp's now
            if (a.outcome === "failed" && a.ms < REFUSED_AT_ONCE_MS) this.lastAddrAnswers.add(devId);
            else this.lastAddrAnswers.delete(devId);
          }
          logEvent("conn", `looked at ${hostOf(a.url)} (${a.source}): ${a.outcome}${a.rejected ? `, ${a.rejected}` : ""}`, {
            device: opaque,
            ...(a.mac ? { answered: a.mac } : {}),
          });
        },
      });
    } catch {
      /* not found */
    } finally {
      this.redialing = null;
    }
    // The user connected elsewhere or disconnected meanwhile.
    if (this.client !== client || deviceStore.activeId() !== devId) return;
    if (beside && client?.isConnected) return; // its own retries got there first
    if (result.kind === "found") {
      this.redialTrust.delete(devId);
      let url = dev.wssUrl;
      if (result.url !== dev.wssUrl) {
        const moved = deviceStore.readdress(devId, result.url, !factory);
        if (moved) {
          url = moved.wssUrl;
          const to = hostOf(result.url);
          logEvent("conn", `re-resolved ${dev.label} at ${to} (was ${from})`, { device: opaqueDeviceId(moved.id), via: result.source });
          void deviceEvents.move(devId, moved.id);
          void deviceEvents.record(addressEvent(moved.id, from, to, result.source, Date.now()));
        }
      }
      if (client && url === client.url && !beside) this.resume(devId, client);
      else this.connect(url, undefined, { coldRetryLimit: 6, ...(factory ? {} : { trustedBefore: true }) });
      return;
    }
    if (nameConfirmed && nameOnTapOnly()) this.nameMissed.add(devId);
    logEvent("conn", `not found at a new address (tried ${result.tried.length}): retrying ${from}`, { device: opaque });
    if (result.nameUntrusted && !factory) this.redialTrust.set(devId, `https://${result.nameUntrusted}/`);
    // It is there, with another certificate than before: ask, or the lamp just looks gone.
    if (result.certChanged) this.certChangedAtName = deviceHostKey(result.certChanged.url) === mdnsHostName(dev.bleMac);
    const ask = (): void => {
      if (result.certChanged && dev.bleMac) this.askCertChanged(dev.bleMac, dev.label, result.certChanged.reported);
    };
    if (beside) {
      ask();
      if (result.certChanged && client && !client.isConnected) this.setStatus({ text: "trust needed" });
      const page = this.lastAddrPage(devId);
      if (page && client && !client.isConnected && this.status.certUrl) this.setStatus({ certUrl: page });
      // The client is still retrying slowly: point its standing trust card at the name.
      if (this.redialTrust.has(devId) && client && !client.isConnected && this.status.certUrl) {
        this.setStatus({ text: this.unreachableText(devId, true), ...this.movedTrust(devId) });
      }
      return;
    }
    // Keep retrying the saved address (a lamp that was only busy or slow comes back
    // there), with the prompt to trust it under its name standing meanwhile.
    if (client) this.resume(devId, client);
    else this.connect(dev.wssUrl, undefined, { coldRetryLimit: 6 });
    ask(); // after connect(), which drops an open question
    if (this.redialTrust.has(devId)) this.setStatus({ state: "connecting", text: this.unreachableText(devId, true), ...this.movedTrust(devId) });
    else if (result.certChanged) this.setStatus({ state: "connecting", text: "trust needed" });
  }

  /** Reopen the client a search paused (the lamp is at, or only reachable at, its saved
   * address): the same session object, so its listeners carry on; the reconnect watch
   * runs the post-welcome chain, as after any background reconnect. */
  private resume(devId: string, client: LedMapperClient): void {
    connectionRegistry.register(client);
    this.setStatus({ state: "connecting", text: "reconnecting…", certUrl: null, error: null });
    void client.connect().catch(() => undefined);
    this.watchReconnect(devId);
  }

  /** The status fields of the "moved" trust prompt for `devId`, while one stands (a
   * search found its mDNS name with a certificate not trusted yet); else no prompt. */
  private movedTrust(devId: string): Pick<ConnStatus, "certUrl" | "trustKind"> | { certUrl: null } {
    const url = this.redialTrust.get(devId);
    if (!url) return { certUrl: null };
    const dev = deviceStore.get(devId);
    // It said so itself at its saved address, or something refuses there: that page first.
    if (dev?.certNew) return { certUrl: certApprovalUrl(dev.wssUrl) ?? url, trustKind: "renewed" };
    if (dev && this.savedRefused.has(devId)) return { certUrl: certApprovalUrl(dev.wssUrl) ?? url, trustKind: "again" };
    return { certUrl: url, trustKind: "moved" };
  }

  /** The page to offer first for a lamp saved under its name that isn't reached by it: at
   * its last address, when something answers there. A name that worked before is more
   * likely not found (many phones) than its certificate forgotten, and its page then
   * doesn't open. Null: the name's own page. */
  private lastAddrPage(devId: string): string | null {
    const last = deviceStore.get(devId)?.lastAddr;
    return last && this.lastAddrAnswers.has(devId) ? certApprovalUrl(last) : null;
  }

  /** The active lamp worked here before and isn't where it was saved: nothing there refuses the
   * connection (that would be a lamp that is busy, or forgot its certificate), or it is saved
   * under its name and that isn't found. It may be on with a new address. */
  mayHaveMoved(): boolean {
    const dev = deviceStore.active();
    const kind = this.status.trustKind;
    if (!dev || !this.status.certUrl || isBleUrl(dev.wssUrl)) return false;
    return kind === "moved" || (kind === "again" && (isLocalName(dev.wssUrl) || !this.savedRefused.has(dev.id)));
  }

  /** The other page the active lamp's certificate can be trusted at, while a trust prompt
   * stands: its saved address or its own name. A browser can't tell a name this network
   * doesn't look up (many phones) from an untrusted certificate, so neither page is sure
   * to open. Null when there is only one. */
  trustAlternative(): string | null {
    const dev = deviceStore.active();
    const shown = this.status.certUrl;
    const named = dev && (this.redialTrust.get(dev.id) ?? (dev.lastAddr ? certApprovalUrl(dev.lastAddr) : null));
    if (!dev || !shown || !named) return null;
    const other = shown === named ? certApprovalUrl(dev.wssUrl) : named;
    return other === shown ? null : other;
  }

  /** The active lamp was looked for by its name on this phone and not found: reconnecting the
   * phone's Wi-Fi may be what helps. */
  nameLost(): boolean {
    const id = deviceStore.activeId();
    return id !== null && this.nameMissed.has(id);
  }

  /** The user trusted lamp `devId`'s certificate under its mDNS name (the "moved" trust
   * prompt, which disconnected to free the lamp's TLS slot): look for it now, instead
   * of redialing the saved address it stopped answering at. */
  redialDevice(devId: string, nameConfirmed = false): void {
    const dev = deviceStore.get(devId);
    if (!dev) return;
    if (!dev.bleMac || isBleUrl(dev.wssUrl) || this.redialing !== null || this.client !== null) {
      if (!this.client) this.connect(dev.wssUrl, undefined, { coldRetryLimit: 6 });
      return;
    }
    deviceStore.setActive(devId);
    this.redialAt.set(devId, Date.now());
    void this.redial(devId, null, nameConfirmed ? "trusted under its name" : "its new certificate was accepted", false, nameConfirmed);
  }

  disconnect(): void {
    const wasActive = this.detach("user");
    // While connected the prober skips the active device; now that it's freed,
    // probe it immediately so its row flips to reachable/offline right away
    // instead of after up to a full poll interval.
    if (wasActive) void deviceProber.probeNow(wasActive);
  }

  /** The ways to a lamp the paired bridge knows too; null: there is only its own address. */
  private lampPath(devId: string, wssUrl: string, trusted: boolean): LampPath | null {
    if (isBleUrl(wssUrl)) return null;
    const ref = { mac: deviceStore.get(devId)?.bleMac, url: wssUrl };
    const lamp = bridgeHub.lamp(ref);
    if (!lamp || !bridgeHub.usable(lamp)) return null;
    const native = nativeSocketFactory();
    const direct = native ?? (trusted || deviceStore.wssTrusted(wssUrl) ? (u: string) => new WebSocket(u) as unknown as SocketLike : null);
    return new LampPath({
      direct,
      bridge: () => bridgeHub.socket(lamp.id),
      // Not when the bridge has the lamp in use, or when it was just looked for in vain.
      directFirst: () => !bridgeHub.holds(ref) && (!deviceProber.hasProbed(devId) || deviceProber.isReachable(devId)),
    });
  }

  /** Another lamp beside the current one (Show Mode's others), its best way first; it
   * reconnects by itself. Null: nothing here can reach it without asking the user. */
  openPeer(dev: Pick<KnownDevice, "id" | "wssUrl">, changed: () => void): { client: LedMapperClient; close: () => void } | null {
    const trusted = deviceStore.wssTrusted(dev.wssUrl);
    const path = this.lampPath(dev.id, dev.wssUrl, trusted);
    const factory = path?.factory ?? nativeSocketFactory();
    if ((!factory && !trusted) || isBleUrl(dev.wssUrl)) return null;
    const client = new LedMapperClient(dev.wssUrl, {
      ...(factory ? { socketFactory: factory, certTrustPossible: false } : { trustedBefore: true }),
      ...(path ? { idleCheck: path.idleCheck } : {}),
    });
    let returning = false;
    const back = new ComeBack(() => {
      returning = true;
      void client.connect().catch(() => undefined);
    });
    client.events = {
      onConnected: () => {
        returning = false;
        changed();
      },
      onDisconnected: changed,
      onTakenOver: () => void back.taken(),
      onAttemptFailed: () => {
        if (!returning) return;
        client.close(); // not its endless retries: comeBack.ts says when
        back.failed();
      },
    };
    // This lamp alone, not its mesh.
    client.setMeshTargets([]);
    connectionRegistry.register(client);
    void client.connect().catch(() => undefined);
    return {
      client,
      close: () => {
        back.cancel();
        client.events = {};
        connectionRegistry.unregister(client);
        client.close();
      },
    };
  }

  /** One short visit to a lamp, its best way first: the app's own connection when it has one,
   * otherwise one that ends with `release`. Rejects with a reason the user can read. */
  async openBriefly(dev: Pick<KnownDevice, "id" | "wssUrl">): Promise<{ client: LedMapperClient; release: () => void }> {
    const own = this.client;
    if (own?.isConnected && (deviceStore.activeId() === dev.id || deviceHostKey(own.url) === deviceHostKey(dev.wssUrl))) {
      return { client: own, release: () => undefined };
    }
    if (isBleUrl(dev.wssUrl)) throw new Error("this app knows it over Bluetooth only. Connect to it first");
    const trusted = deviceStore.wssTrusted(dev.wssUrl);
    const path = this.lampPath(dev.id, dev.wssUrl, trusted);
    const factory = path?.factory ?? nativeSocketFactory();
    const client = new LedMapperClient(dev.wssUrl, {
      ...(factory ? { socketFactory: factory, certTrustPossible: false } : trusted ? { trustedBefore: true, warmRetryLimit: Infinity } : {}),
      ...(path ? { idleCheck: path.idleCheck } : {}),
    });
    // This lamp alone, not its mesh.
    client.setMeshTargets([]);
    connectionRegistry.register(client);
    const release = (): void => {
      client.events = {};
      connectionRegistry.unregister(client);
      client.close();
    };
    try {
      await new Promise<void>((resolve, reject) => {
        const late = setTimeout(() => reject(new Error("it refuses the connection, another app may be using it")), BRIEF_BUSY_MS);
        const fail = (why: string): void => {
          clearTimeout(late);
          reject(new Error(why));
        };
        client.events = {
          onConnected: () => {
            clearTimeout(late);
            resolve();
          },
          onTakenOver: () => fail("another app is using it"),
          onCertTrustNeeded: () => fail("it doesn't answer, or this browser doesn't trust it yet. Connect to it once in Devices"),
          onCertRefused: (r) => fail(new ConnectFailedError("failed", r).message),
          // Refused: a lamp that is busy for a moment, so the client tries again. Nothing at
          // all: it is off, or not on this network.
          onAttemptFailed: (kind) => {
            if (kind === "timeout") fail("it doesn't answer");
          },
        };
        client.connect().catch(() => undefined);
      });
    } catch (e) {
      release();
      throw e;
    }
    return { client, release };
  }

  private readonly newerLook = new MeshNewerLook((dev) => this.openPeer(dev, () => undefined));

  /** The lamp another client took last. */
  private comeBack: { key: string; back: ComeBack } | null = null;

  /** Another client took the connected lamp's session: get it back without a fight. */
  private comeBackTo(devId: string, wssUrl: string, name: string, reconnect: () => void): void {
    const show = (trying: boolean): void => {
      if (!trying) deviceStore.setActive(null);
      this.setStatus(
        trying
          ? { state: "connecting", text: "connecting…", certUrl: null, error: null }
          : { state: "offline", text: "offline", certUrl: null, error: takenOverMessage(name) },
      );
    };
    const key = `${devId} ${wssUrl}`;
    if (this.comeBack?.key !== key) {
      this.comeBack?.back.cancel();
      const back = new ComeBack(() => {
        if (this.client !== null || deviceStore.get(devId)?.wssUrl !== wssUrl) return;
        reconnect();
        const client = this.client as LedMapperClient | null;
        if (!client) return;
        const failed = client.events.onAttemptFailed;
        client.events.onAttemptFailed = (kind, attempt) => {
          if (client.everConnected || this.client !== client) {
            failed?.(kind, attempt);
            return;
          }
          this.detach();
          show(back.failed());
        };
      });
      this.comeBack = { key, back };
    }
    this.comeBack.back.onGivenUp = () => this.client === null && show(false);
    show(this.comeBack.back.taken());
  }

  /** The bridge can't be reached and this browser hasn't used the lamp's own address yet:
   * try that (it may ask to trust the lamp), and return to the bridge once it is back. */
  private withoutBridge(wssUrl: string, label?: string): void {
    this.connect(wssUrl, label, { path: "direct" });
    const client = this.client;
    const release = bridgeHub.use();
    const unsub = bridgeHub.subscribe(() => {
      if (bridgeHub.state !== "live" || !bridgeHub.passesFrames || this.client !== client || client?.isConnected) return;
      // (Connecting would take the question about a changed certificate off the screen.)
      if (this.status.certChanged) return;
      this.connect(wssUrl, label);
    });
    this.bridgeWatch = () => {
      unsub();
      release();
    };
  }

  /** Close the connection and clear the active device; returns the device it freed. */
  private detach(why: AppCloseCause = "closed"): string | null {
    this.comeBack?.back.cancel();
    this.clearReconnectWatch();
    this.bridgeWatch?.();
    this.bridgeWatch = null;
    const old = this.client;
    this.boot = null;
    // Detach first: closing fires onDisconnected, which must not treat this
    // deliberate close as a drop to watch for a reconnect.
    this.client = null;
    if (old?.isConnected) chipUpdates.seen(old.welcome); // it may start as soon as we are gone
    if (old) connectionRegistry.unregister(old);
    old?.close(why);
    const wasActive = deviceStore.activeId();
    deviceStore.setActive(null);
    this.setStatus({ state: "offline", text: "offline", certUrl: null, certChanged: null, error: null });
    return wasActive;
  }

  /** Capture/demo-mode seam (FUG-103 docs screenshots): force a connected client
   * + status without opening a real socket, so the user guide can show a
   * connected device with a plausible RTT. Only the `?demo` bootstrap
   * (src/demo/init.ts) ever calls this; no production path does. */
  setDemoConnection(client: LedMapperClient, status: ConnStatus): void {
    this.client = client;
    this.setStatus(status);
  }

  /**
   * Reconnect to the lamp the user last chose, on boot (back-compat with ?url=).
   *
   * Only to that lamp (soak finding F5): the choice is read from its durable copy
   * (store/activeSelection.ts; localStorage alone lost it when Chrome was force-stopped),
   * resolved by record id or, failing that, by the lamp's MAC, and connected with that
   * MAC expected. If it doesn't answer, the app stays on it and says so (the client's
   * "<name> isn't answering…" and its retries); it never falls back to another lamp.
   * Nothing is chosen for the user when there is no saved choice. Resolves once the
   * connect has been started (or skipped).
   */
  async restoreActive(urlOverride?: string | null): Promise<void> {
    // A restored device is one we've already connected to, so its cert is almost
    // certainly still trusted — a fresh-page reconnect that fails is far more
    // likely a slow cold handshake (heap-tight C6, maybe still booting) than a
    // genuinely untrusted cert. Retry over the backoff before concluding "trust
    // needed" (default coldRetryLimit 1 dead-ended at the trust prompt after a
    // single slow miss, stranding a reload that used to just reconnect).
    if (urlOverride) {
      this.connect(urlOverride, undefined, { coldRetryLimit: 6 });
      return;
    }
    const before = currentSelection()?.at ?? 0;
    const { sel, source } = await loadSelection();
    // The user picked a lamp (or disconnected) while the saved choice was being read.
    if (this.client !== null || (currentSelection()?.at ?? 0) > before) return;
    if (!sel?.id) {
      if (deviceStore.activeId() !== null) deviceStore.setActive(null);
      return;
    }
    let hit = deviceStore.resolveSelection(sel);
    const who = sel.label || "the chosen lamp";
    if (!hit && sel.url && !isBleUrl(sel.url)) {
      // Its record was lost with the uncommitted device list (chosen for the first time
      // right before the kill): the selection itself says where the lamp was.
      const dev = deviceStore.rebuild(sel);
      hit = { dev, by: "id" };
    }
    if (!hit) {
      logEvent("conn", `restore: ${who} is no longer saved; not connecting to any other lamp`, {
        device: opaqueDeviceId(sel.id),
        source,
      });
      return;
    }
    const { dev, by } = hit;
    const mac = sel.mac || dev.bleMac;
    logEvent(
      "conn",
      `restore: reconnecting to ${dev.label} at ${hostOf(dev.wssUrl)} (chosen ${ageText(Date.now() - sel.at, sel.at)}; ` +
        `from ${source}${by === "mac" ? ", found by its MAC" : ""})`,
      { device: opaqueDeviceId(dev.id), source, by, ...(mac ? { mac } : {}) },
    );
    // The selection may be newer than the localStorage copy this page started with.
    if (deviceStore.activeId() !== dev.id) deviceStore.setActive(dev.id);
    // A Bluetooth device can't be reopened from its stored key alone (it needs a
    // fresh GATT pick/scan), so don't auto-restore it on boot.
    if (isBleUrl(dev.wssUrl)) return;
    this.connect(dev.wssUrl, undefined, { coldRetryLimit: 6, ...(mac ? { expectMac: mac } : {}) });
  }

  /** A restore reached ANOTHER lamp at the chosen lamp's saved address (its lease went
   * to another fixture). Close it without adopting it; the chosen lamp stays selected and
   * is shown not answering, with Connect one tap away. */
  private refuseOtherLamp(client: LedMapperClient, devId: string, name: string, wssUrl: string, w: WelcomeMessage): void {
    this.clearReconnectWatch();
    connectionRegistry.unregister(client);
    this.client = null;
    client.close("closed");
    const other = w.deviceName || w.mac || "another lamp";
    logEvent("conn", `restore: ${hostOf(wssUrl)} answered as ${other}, not ${name}: not adopting it; ${name} stays selected`, {
      device: opaqueDeviceId(devId),
      answered: w.mac ?? "",
    });
    this.setStatus({ state: "offline", text: "offline", certUrl: null, error: otherLampMessage(name, hostOf(wssUrl), other) });
  }

  setSelectedMap(id: string | null): void {
    this.selectedMapId = id;
    this.emit();
  }

  /** TOFU check of the device's own TLS certificate (per-device-cert.md): remember
   * it on first sight (or replacing the legacy shared one), warn if a known device
   * now reports a different one. Best-effort: older firmware has no tls_info. */
  private async checkCert(client: LedMapperClient, devId: string): Promise<void> {
    if (client.certSha256) {
      this.setStatus({ certChanged: null }); // compared before the connection was used (lampCert.ts)
      return;
    }
    const w = client.welcome;
    if (!w?.mac || !(w.features ?? []).includes("tls_info")) return;
    const info = await client.getTlsInfo().catch(() => null);
    const v = certPins.check(w.mac, info);
    if (v.kind === "changed") {
      const label = deviceStore.get(devId)?.label ?? w.deviceName ?? w.mac;
      this.askCertChanged(w.mac, label, v.reported);
    } else {
      this.setStatus({ certChanged: null });
    }
  }

  /** Put the "certificate changed" question to the user (deviceSheet.ts shows it). */
  private askCertChanged(mac: string, label: string, reported: string): void {
    const again = certPins.changedRecently(mac);
    const message = again ? certChangedAgainMessage(label) : certChangedMessage(label);
    this.setStatus({ certChanged: { mac, label, reported, message, ...(again ? { again } : {}) } });
  }

  /** Ask about a lamp that was refused for its certificate (client.ts onCertRefused). */
  private askRefused(label: string, url: string, r: CertRefusal, unknown: number): void {
    if (!r.reported) {
      const what = `${label}'s security certificate couldn't be checked.`;
      // iOS forgets what it kept of earlier connections when the app is closed.
      this.setStatus({ error: unknown < 3 ? `${what} Retrying…` : `${what} Close the app completely, then open it again.` });
    } else if (r.kind === "changed") {
      this.askCertChanged(r.mac, label, r.reported);
    } else {
      this.setStatus({
        certChanged: { mac: r.mac, label, reported: r.reported, message: otherLampCertMessage(label, r.deviceName), otherAt: url },
      });
    }
  }

  /** The user confirmed the device was factory-reset: accept its new certificate. When a
   * search found the lamp but couldn't adopt it, look again now that it can be. */
  retrustCert(): void {
    const c = this.status.certChanged;
    if (!c) return;
    certPins.retrust(c.mac, c.reported);
    this.setStatus({ certChanged: null });
    if (c.otherAt && !this.client?.isConnected) {
      this.connect(c.otherAt, undefined, { coldRetryLimit: 6 });
      return;
    }
    const devId = deviceStore.activeId();
    if (!devId || this.client?.isConnected || this.redialing !== null) return;
    this.clearReconnectWatch();
    const old = this.client;
    this.client = null;
    if (old) connectionRegistry.unregister(old);
    old?.close("closed");
    this.redialDevice(devId, this.certChangedAtName);
  }

  /** Expose the raw welcome (LED count seed etc.) when connected. */
  welcome(): WelcomeMessage | null {
    return this.client?.welcome ?? null;
  }
}

/**
 * Record a lost socket (client.ts onSocketClosed): one app-log line with the whole close
 * record (the diagnostics export and every Report carry the app log), and an entry in the
 * lamp's Events, unless the user or a flow closed it on purpose. Repeats of the same close
 * coalesce there (deviceEvents.mergeEvent). Never throws.
 */
export function recordClose(
  deviceId: string,
  info: SocketCloseInfo,
  firmware?: { version: string | null; build: string | null },
  nowMs = Date.now(),
): void {
  try {
    const background = !pageVisible();
    logEvent("conn", `socket closed: ${closeSummary(info)}`, {
      device: opaqueDeviceId(deviceId),
      background,
      ...closeLogData(info),
    });
    if (isDeliberate(info)) return;
    void deviceEvents.record(connectionEvent(deviceId, info, nowMs, { background, ...(firmware ? { firmware } : {}) }));
  } catch {
    /* logging never breaks the connection */
  }
}

/** How long a provisional Bluetooth entry whose first connect failed may keep retrying
 * (the client's backoff: 1 + 2 + 4 + 8 s) before it is dropped as unreachable. */
const BLE_RETRY_GRACE_MS = 20_000;

function pageVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Attempts nothing answered at a saved lamp's address (each bounded at 10 s) before it
 * is looked for elsewhere (F3). Refused attempts don't count here (a busy or rebooting
 * lamp refuses); those end at "trust needed", which starts a search too. The saved
 * address is tried first, so a lamp that was only slow costs one extra handshake. */
export const REDIAL_AFTER_TIMEOUTS = 2;
/** A lamp is looked for at most this often (ms) while it stays unreachable. */
export const REDIAL_COOLDOWN_MS = 60_000;
/** For a lamp saved under its name: what the name gets before its last address is tried
 * beside it, and how often (ms) that is tried again while the name doesn't answer. */
const NAME_FALLBACK_AFTER_MS = 3_000;
const NAME_FALLBACK_EVERY_MS = 15_000;
/** A browser refuses an untrusted certificate well within this; an address nobody has fails
 * after about 3 s at the earliest. */
const REFUSED_AT_ONCE_MS = 2_000;
/** How long discovery (a paired bridge, the iOS app's Bonjour browse) gets to report. */
const DISCOVERY_SETTLE_MS = 3_000;

/** What discovery knows now; it first listens a moment where it has a source. */
async function discoverySnapshot(): Promise<FoundFixture[]> {
  if (discovery.reach() === "browser") return discovery.list();
  const stop = discovery.start();
  await new Promise<void>((r) => setTimeout(r, DISCOVERY_SETTLE_MS));
  const list = discovery.list();
  stop();
  return list;
}

/** Status detail while a lamp is looked for at a new address. */
export function lookingMessage(name: string): string {
  return `${name} isn't answering at its saved address. Looking for it on this network (it may have a new address)…`;
}

/** Status detail when a restore found another lamp at the chosen lamp's address. */
export function otherLampMessage(name: string, host: string, other: string): string {
  return (
    `${name} isn't answering at ${host}: another lamp (${other}) answers there now. ` +
    `${name} may be off or on a new address. Tap Connect to try again.`
  );
}

/** Same hardware MAC, whatever the case / separators. */
function normMac(m: string): string {
  return m.replace(/[^0-9a-f]/gi, "").toUpperCase();
}

/** "12 s ago" / "3 min ago" / "2 h ago" for the restore log line (an older install's
 * selection has no date). */
function ageText(ms: number, at: number): string {
  if (at <= 0) return "before this app version";
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 120) return `${s} s ago`;
  if (s < 7200) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

/** A P4 lamp whose radio chip answers but whose player never started (error player_failed). */
export function playerFailedMessage(name: string): string {
  return (
    `${name} is on, but its player didn't start. Power-cycle the lamp. ` +
    `If that doesn't help, install the firmware again over USB.`
  );
}

/** The short state of a lamp that can't be reached (saved devices, header). */
export const UNREACHABLE = "not reachable";
/** ...with how long, once it is a minute or more and this session saw the link go. */
export function unreachableStatus(sinceMs: number | null): string {
  return sinceMs === null || sinceMs < 60_000 ? UNREACHABLE : `${UNREACHABLE} (${durationLabel(sinceMs)})`;
}

/** Status detail while nothing answers a connect attempt (the client keeps retrying). */
export function notAnsweringMessage(name: string, host: string): string {
  return (
    `${name} isn't answering at ${host}. It may be restarting, off this Wi-Fi network, or ` +
    "on a new address. Retrying… (or connect over Bluetooth)"
  );
}

/** Status detail for a lamp dialled at a public address, where its own certificate isn't enough. */
export function publicAddressMessage(name: string, host: string): string {
  return (
    `${host} is a public internet address, and the certificate ${name} uses there isn't one this phone accepts. ` +
    "Connect on the lamp's own Wi-Fi network, or through a VPN into that network. To use the public address, " +
    "give it a valid certificate."
  );
}

/** Status detail after another client took the session over (#444). */
export function takenOverMessage(name: string): string {
  return (
    `Another client (the Splanc agent, another phone or browser tab) took over ${name}'s ` +
    "Wi-Fi connection while this app was idle. Tap Connect to take it back."
  );
}

/** The notice when that ended a capture or an LED test this app had running. */
export function lostPatternNotice(name: string, lost: LitPattern): { title: string; message: string } {
  const what = lost === "mapping" ? "mapping" : "the LED test";
  return {
    title: `${name} is in use elsewhere`,
    message:
      `Another phone or computer connected to ${name} while this app was idle, so ${what} stopped. ` +
      (lost === "mapping"
        ? "What you captured so far is kept: press “Stop & finish” to use it, or reconnect and map again."
        : "Reconnect to run it again."),
  };
}

/** Status detail when connecting to a device this browser has reached before fails at once.
 * A browser can't tell why: the lamp may be off, or busy (the netstack player serves ONE
 * Wi-Fi session and refuses a second client while it is live, #444). */
export function refusedMessage(name: string): string {
  return (
    `${name} isn't reachable. It may be switched off, restarting or on another network. It also ` +
    "serves one Wi-Fi connection at a time: if another client (the Splanc agent, another phone " +
    "or browser tab) is using it, close that. Retrying…"
  );
}

/** The gentle notice when an effect starts lagging (FUG-82): it keeps playing. */
export function fpsLagMessage(s: FpsStateMessage): string {
  const rate = s.achievedFps || s.currentFps;
  const target = s.auto ? s.minFps || 25 : s.targetFps;
  return `Effect running at ${rate ? `${rate} fps` : "a reduced rate"} (below its ${target} fps target) — it keeps playing. Simplify it for smoother motion.`;
}

/** Older firmware (before effects lagged instead) parked an effect it couldn't
 * hold and set fps_state.aborted; current firmware never does. */
export function fpsAbortMessage(s: FpsStateMessage): string {
  return `Effect stopped by the device's older firmware: it couldn't hold ${s.auto ? `${s.minFps || 25}` : `the pinned ${s.targetFps}`} fps. Update the firmware (slow effects then keep playing) or simplify the effect.`;
}

/** When an unawaited server error was last toasted (a drag can be refused 30 times a second). */
let strayErrorToastAt = 0;
/** At most one Events entry for lost mesh changes per this long (a burst gives up together). */
const MESH_CHANGE_LOST_EVENT_MS = 60_000;
let meshChangeLostAt = -MESH_CHANGE_LOST_EVENT_MS;

export const appState = new AppState();

// A whole-mesh change (an effect shared with every member, mesh M6) that some fixtures
// missed: say which, wherever the user is. The Mesh section lists every fixture's answer.
onMeshResults((c, r) => {
  if (c !== appState.client) return;
  const sum = meshResultSummary(r, (n) => meshMemberName(appState.client!, n) ?? nodeLabel(n));
  if (sum.allOk || sum.partial || appState.client.showsEffectResult?.(r)) return;
  const missed = sum.rows.filter((x) => !x.ok).map((x) => `${x.name} (${x.text.toLowerCase()})`);
  toast(`${sum.line}. Missed: ${missed.join(", ")}`, { error: true });
});
