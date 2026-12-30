/**
 * The visitor screen at a public install (`#/kiosk?v=1&f=…&p=…`, loop/kiosk spec §3.4–§3.6;
 * D-715..D-720). It replaces the Halloween play mode (`#/play?f=…` is an alias).
 *
 *  - The QR link is read once and the guest pass is scrubbed from the address bar at once
 *    (as `#/share` does); the pass stays in memory and this tab's sessionStorage.
 *  - Platform: Android / desktop Chrome connect over Web Bluetooth (one big button = the
 *    user gesture; the chooser filtered to the fixture is the first await); the iPhone app
 *    connects by itself (CoreBluetooth); iPhone browsers get "Get the Splanc app"; other
 *    desktop browsers "Scan this with your phone" with the QR drawn again.
 *  - After connecting: kiosk_visitor_hello{pass}, get_kiosk_status, list_stored_effects,
 *    get_effect_uniforms{deck: showing}. Then "now playing" (the effect, the loop part and
 *    its countdown), the effect's own controls (the effects workspace's uniform panel) and
 *    brightness, big tiles for the kiosk effects (load on the hidden deck, 1.5 s
 *    crossfade), "Make your own" (its own sheet), the countdown and "Back to the show".
 *  - No tabs, device settings, schedule, maps, firmware or sharing; an "Exit" link leaves
 *    to the full app without owner rights, and a fixture this route connected is never
 *    kept in the phone's device list.
 *
 * The state machine and every line of copy are pure (net/kioskVisitor.ts, unit-tested).
 */

import { Slider, toast } from "../kit";
import { UniformPanel } from "../../effects/editor/uniform-panel";
import { friendlyUniformName } from "../../effects/quickPlay";
import { appState } from "../app/state";
import { canInstall, promptInstall } from "../app/pwa";
import { deviceIdForUrl, deviceStore } from "../../store/deviceStore";
import { kioskStore } from "../../halloween/kioskStore";
import { linkGroupsBeforeSend, toastGroupWarnings } from "../../fx/groupSend";
import { countdownLine } from "../../net/kiosk";
import { kioskV2From, type KioskV2 } from "../../net/kioskSetup";
import { buildKioskLink } from "../../net/kioskLink";
import { deviceHasLoops, flatLoopNow, loopControlMessage, NO_LOOP_NOW, type LoopNow } from "../../net/loop";
import { deviceHasMesh } from "../../net/mesh";
import { uniformsFromManifest } from "../../net/effectStore";
import { CONTROLS_UNAVAILABLE_TEXT } from "../../net/uniformsGate";
import { ServerErrorReply, type LedMapperClient } from "../../net/client";
import type { KioskStatusMessage, StoredEffectListMessage } from "../../net/proto";
import { bleAvailable } from "../../net/bleTransport";
import { isNativePlatform } from "../../net/native";
import {
  BUSY_LINE,
  DAMAGED_LINE,
  KIOSK_CROSSFADE_MS,
  PASS_NEEDED_LINE,
  PASS_REFUSED_LINE,
  SPLANC_IOS_APP_URL,
  clearVisitorDevices,
  controlLine,
  crossfadeTo,
  hiddenDeck,
  kioskEffects,
  kioskPlatform,
  kioskRoute,
  kioskTargetFromQuery,
  loopLine,
  macMatches,
  mergeTarget,
  noteVisitorDevice,
  recallTarget,
  rememberTarget,
  playVisitorEffect,
  scratchEffectId,
  stashPending,
  visitorDevices,
  visitorRefusal,
  visitorView,
  type ConnectStage,
  type KioskPlatform,
  type KioskTarget,
  type RouteTarget,
  type VisitorRefusal,
  type VisitorStatus,
  type VisitorView,
} from "../../net/kioskVisitor";
import { connectAttempt, onConnectAttempt, resetConnectAttempt, startKioskConnect } from "../../net/kioskSession";
import { installKioskStyles } from "./kioskVisitor.css";
import type { Router, Screen } from "../app/router";

/** The line in place of the sliders when the effect has none. */
const NO_CONTROLS_TEXT = "This effect has no controls.";

// ---- seams (wired by app/main.ts and the demo) ------------------------------------------

/** What the "Make your own" sheet gets from the screen. */
export interface KioskScratchContext {
  /** The owner lets visitors use the shared free AI (kiosk_status.visitor_ai, D-718). */
  visitorAi: boolean;
  /** Put a compiled effect on the light: the hidden deck, then the crossfade (never stored). */
  run(fxb: Uint8Array): Promise<void>;
  /** The light is connected (the Run button needs it). */
  connected(): boolean;
}
type ScratchOpener = (ctx: KioskScratchContext) => void;
let scratchOpener: ScratchOpener | null = null;
/** The scratch sheet compiles with the worker (browser-only), so app/main.ts wires it. */
export function setKioskScratchOpener(fn: ScratchOpener | null): void {
  scratchOpener = fn;
}

let platformOverride: KioskPlatform | null = null;
/** Demo screenshots: render another platform's path (`?demo=kiosk-ios`). */
export function setKioskPlatformOverride(p: KioskPlatform | null): void {
  platformOverride = p;
}

function currentPlatform(): KioskPlatform {
  if (platformOverride) return platformOverride;
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  return kioskPlatform({
    native: isNativePlatform(),
    webBluetooth: bleAvailable(),
    ua: nav?.userAgent ?? "",
    platform: nav?.platform ?? "",
    maxTouchPoints: nav?.maxTouchPoints ?? 0,
  });
}

function session(): Storage | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}
function local(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** Forget every device record a visitor session made (except `keep`). */
export function forgetVisitorDevices(keep?: string): void {
  const ids = visitorDevices(local());
  for (const id of ids) if (id !== keep) deviceStore.forget(id);
  clearVisitorDevices(local());
  if (keep && ids.includes(keep)) noteVisitorDevice(local(), keep);
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** A device error code from a rejected request or a status line ("server kiosk_x: …"). */
function errorCode(e: unknown): string | null {
  if (e instanceof ServerErrorReply) return e.code;
  return null;
}

/** Retry while another request with the same reply type is in flight (the countdown's
 * own get_kiosk_status on connect shares kiosk_status with the hello). */
async function once<T>(fn: () => Promise<T>, tries = 8): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries || !/request already pending/.test(msg(e))) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

interface StoredRow {
  effectId: string;
  name: string;
}

export function KioskVisitorScreen(router: Router, query: URLSearchParams): Screen {
  installKioskStyles();
  kioskStore.start();
  const platform = currentPlatform();

  // -- the target: read the link, keep the pass for this tab, scrub the address --------
  const route: RouteTarget = kioskTargetFromQuery(query);
  let target: KioskTarget | null = null;
  if (route.kind === "target") {
    target = mergeTarget(route.target, recallTarget(session(), route.target));
    rememberTarget(session(), target);
  }
  if (query.has("p") && typeof history !== "undefined" && typeof location !== "undefined") {
    // The pass leaves the address bar (screenshots, a shared tab, history) at once.
    history.replaceState(history.state, "", `${location.pathname}${location.search}#${kioskRoute(target)}`);
  }

  const el = document.createElement("div");
  el.className = "screen screen--kiosk";

  // -- state -------------------------------------------------------------------------
  let disposed = false;
  let everConnected = false;
  let chainFor: LedMapperClient | null = null;
  let chainConnected = false;
  let ready = false;
  let refusal: VisitorRefusal | null = null;
  let wrongFixture = false;
  let v2: KioskV2 = kioskV2From({});
  let loopNow: LoopNow = { ...NO_LOOP_NOW };
  let statusAt = Date.now();
  let loopNames = new Map<number, string>();
  let stored: StoredRow[] = [];
  let tiles: StoredRow[] = [];
  let touched = false;
  let ownEffect = false;
  let selected: string | null = null;
  let tileBusy: string | null = null;
  /** The deck the visitor's controls drive (where the last pick / the show is). */
  let deck = 0;
  let effectId = "";
  let lastKind = "";

  const client = (): LedMapperClient | null => {
    const a = connectAttempt();
    const c = appState.client;
    if (a.state !== "started" || !c || c.url !== a.conn.url) return null;
    return c;
  };
  const features = (): string[] => client()?.welcome?.features ?? [];

  function stage(): ConnectStage {
    const a = connectAttempt();
    switch (a.state) {
      case "picking":
        return "picking";
      case "cancelled":
        return "cancelled";
      case "busy":
        return "busy";
      case "failed":
        return "failed";
      case "idle":
        return "idle";
      default: {
        const c = client();
        if (!c) return "dropped";
        if (c.isConnected && appState.status.state !== "connecting") return "connected";
        if (appState.status.state === "connecting" && !everConnected) return "connecting";
        return c.isConnected ? "connected" : everConnected ? "dropped" : "connecting";
      }
    }
  }

  function status(): VisitorStatus | null {
    const s = kioskStore.status;
    if (!s && !ready) return null;
    return {
      enabled: s?.enabled ?? false,
      idleTimeoutS: s?.idleTimeoutS ?? 120,
      attractActive: s?.attractActive ?? false,
      guestPassRequired: v2.guestPassRequired,
      visitorOk: visitorOk,
      scratchActive: scratchActive,
      loop: loopNow,
    };
  }
  let visitorOk = false;
  let scratchActive = false;

  const view = (): VisitorView =>
    visitorView({ platform, route, connect: stage(), refusal, wrongFixture, ready, status: status(), touched, ownEffect });

  // -- top -----------------------------------------------------------------------------
  const top = document.createElement("div");
  top.className = "kv-top";
  const title = document.createElement("h1");
  title.className = "kv-title";
  const pill = document.createElement("div");
  pill.className = "kv-pill";
  const pillDot = document.createElement("span");
  pillDot.className = "kv-pill-dot";
  const pillText = document.createElement("span");
  pill.append(pillDot, pillText);
  top.append(title, pill);

  // The changing card (connect, busy, refused, get the app, ...).
  const card = document.createElement("div");
  card.className = "kv-card kv-card--center";

  // -- now playing -----------------------------------------------------------------------
  const now = document.createElement("div");
  now.className = "kv-card kv-now";
  const nowLabel = document.createElement("div");
  nowLabel.className = "kv-now-label";
  nowLabel.textContent = "Now playing";
  const nowName = document.createElement("h2");
  nowName.className = "kv-now-name";
  const nowLine = document.createElement("div");
  nowLine.className = "kv-now-line";
  now.append(nowLabel, nowName, nowLine);

  const back = document.createElement("div");
  back.className = "kv-back";
  const countdown = document.createElement("div");
  countdown.className = "kv-countdown";
  countdown.setAttribute("role", "status");
  const backBtn = bigButton("Back to the show", () => void backToShow());
  backBtn.classList.add("kv-back-btn");
  back.append(countdown, backBtn);

  // -- controls --------------------------------------------------------------------------
  const controls = document.createElement("section");
  controls.className = "kv-section";
  const controlsHead = document.createElement("h3");
  controlsHead.textContent = "Adjust";
  const panelHost = document.createElement("div");
  panelHost.className = "kv-controls";
  const panelOpts = { label: friendlyUniformName, empty: NO_CONTROLS_TEXT };
  const panel = new UniformPanel(
    panelHost,
    (slot, value) => {
      const c = client();
      if (!c?.isConnected) return;
      c.live.setUniform(slot, value, deck);
      markTouched();
    },
    panelOpts,
  );
  const bright = Slider({
    label: "Brightness",
    min: 0,
    max: 1,
    step: 0,
    value: 1,
    format: (v) => `${Math.round(v * 100)}%`,
    onInput: (v) => {
      queueBrightness(v);
      markTouched();
    },
  });
  controls.append(controlsHead, panelHost, bright.el);

  // -- effects ---------------------------------------------------------------------------
  const effects = document.createElement("section");
  effects.className = "kv-section";
  const effectsHead = document.createElement("h3");
  effectsHead.textContent = "Effects";
  const tileGrid = document.createElement("div");
  tileGrid.className = "kv-tiles";
  effects.append(effectsHead, tileGrid);

  const make = bigButton("Make your own", () => openScratch());
  make.classList.add("kv-make");

  // -- footer ----------------------------------------------------------------------------
  const footer = document.createElement("div");
  footer.className = "kv-footer";
  const findBtn = document.createElement("button");
  findBtn.type = "button";
  findBtn.className = "k-btn k-btn--quiet k-btn--block kv-find";
  findBtn.textContent = "Find the installation near me";
  // The chooser is the FIRST await in this handler (user-gesture rule).
  findBtn.addEventListener("click", () => connect(null));
  const installBtn = document.createElement("button");
  installBtn.type = "button";
  installBtn.className = "k-btn k-btn--quiet k-btn--block kv-install";
  installBtn.textContent = "Keep Splanc on your phone";
  installBtn.addEventListener("click", () => {
    // The installed app opens at its start_url: leave it the target (30 min).
    if (target) stashPending(local(), target);
    void promptInstall();
  });
  const exit = document.createElement("button");
  exit.type = "button";
  exit.className = "kv-link kv-exit";
  exit.textContent = "Exit to the full app";
  exit.addEventListener("click", () => {
    endVisit();
    router.navigate("/maps");
  });
  footer.append(findBtn, installBtn, exit);

  el.append(top, card, now, back, controls, effects, make, footer);

  // -- helpers ---------------------------------------------------------------------------
  function bigButton(label: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "kv-big";
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  }
  function para(text: string): HTMLParagraphElement {
    const p = document.createElement("p");
    p.textContent = text;
    return p;
  }
  function heading(text: string): HTMLHeadingElement {
    const h = document.createElement("h2");
    h.textContent = text;
    return h;
  }

  const fixtureName = (): string =>
    client()?.welcome?.deviceName || target?.label || target?.fixture || "the installation";

  function markTouched(): void {
    if (touched) return;
    touched = true;
    render();
  }

  /** Connect: SYNCHRONOUS from the tap (the chooser must be the first await). `null` =
   * "Find near me": whichever kiosk fixture is picked becomes the target (no pass). */
  function connect(t: KioskTarget | null): void {
    viaFinder = t === null;
    void startKioskConnect(t);
  }
  let viaFinder = false;

  function endVisit(): void {
    const c = client();
    c?.setMeshVisitor(false);
    if (c) appState.disconnect();
    resetConnectAttempt();
    forgetVisitorDevices();
    try {
      session()?.removeItem("splanc.kiosk.target");
    } catch {
      // ignore
    }
  }

  // -- the visitor chain (hello, status, effects, controls) ------------------------------
  function adoptRaw(raw: KioskStatusMessage | null): void {
    if (!raw) return;
    const r = raw as unknown as Record<string, unknown>;
    v2 = kioskV2From(r);
    visitorOk = r["visitorOk"] === true || r["visitor_ok"] === true;
    scratchActive = r["scratchActive"] === true || r["scratch_active"] === true;
    loopNow = flatLoopNow((r["loop"] ?? undefined) as Parameters<typeof flatLoopNow>[0]);
    statusAt = Date.now();
  }

  async function runChain(c: LedMapperClient): Promise<void> {
    ready = false;
    refusal = null;
    wrongFixture = false;
    render();
    const w = c.welcome;
    const name = w?.deviceName ?? "";
    // Found by "near me" and not the QR's fixture: that one's pass is not for this one.
    if (viaFinder && target && !(target.prefix ? name.startsWith(target.fixture) : name === target.fixture)) target = null;
    if (target && !macMatches(w?.mac, target.mac3)) {
      wrongFixture = true;
      render();
      return;
    }
    if (!target) {
      // Found by "near me": this fixture, with no pass (it may say "scan the QR").
      target = { fixture: w?.deviceName ?? c.url, prefix: false, mac3: "", pass: null, gen: 0, label: "" };
    }
    const feats = w?.features ?? [];
    let raw: KioskStatusMessage | null = null;
    if (target.pass && feats.includes("kiosk_pass")) {
      try {
        raw = await once(() => c.kioskVisitorHello(target!.pass!, target!.gen));
      } catch (e) {
        const r = visitorRefusal(errorCode(e));
        if (r === "pass-refused") {
          refusal = r;
          ready = true;
          render();
          return;
        }
      }
    }
    if (!raw && feats.includes("kiosk")) raw = await once(() => c.getKioskStatus()).catch(() => null);
    if (disposed || client() !== c) return;
    adoptRaw(raw);
    const list = feats.includes("effect_store") ? await once(() => c.listStoredEffects()).catch(() => null) : null;
    // Wire order = the store's slot order: kiosk_effect_mask indexes it (kiosk-mode.md).
    stored = ((list as StoredEffectListMessage | null)?.effects ?? []).map((e) => ({ effectId: e.effectId ?? "", name: e.name ?? "" }));
    tiles = kioskEffects(v2.kioskEffectMask, stored);
    if (deviceHasLoops(w)) {
      const ls = await once(() => c.getLoops(0)).catch(() => null);
      loopNames = new Map((ls?.loops ?? []).map((l) => [l.id, l.name]));
    }
    // D-720: a mesh kiosk shares its visitor's plays with its group: they go as mesh_send
    // through this lamp (the gateway picks the group), and to this lamp alone if it refuses
    // (not in a mesh, sharing off, no pass). Only with a pass the lamp took (or none needed).
    c.setMeshVisitor(v2.visitorMesh && deviceHasMesh(w) && (visitorOk || !v2.guestPassRequired));
    const xf = (w as { crossfade?: number } | null)?.crossfade ?? 0;
    deck = loopNow.loopId > 0 ? loopNow.showingDeck : xf >= 0.5 ? 1 : 0;
    const b = (w as { brightness?: number } | null)?.brightness;
    if (typeof b === "number") {
      bright.input.value = String(b);
      bright.setValueText(`${Math.round(b * 100)}%`);
    }
    await loadControls(c, deck);
    if (disposed || client() !== c) return;
    ready = true;
    render();
  }

  async function loadControls(c: LedMapperClient, d: number): Promise<void> {
    try {
      const u = await once(() => c.getEffectUniforms(undefined, d));
      effectId = u.effectId ?? "";
      panelOpts.empty = u.unavailable ? CONTROLS_UNAVAILABLE_TEXT : NO_CONTROLS_TEXT;
      panel.setManifest(uniformsFromManifest(u.manifest));
      panel.hydrate((u.current ?? []).map((x) => ({ slot: x.slot, value: x.value })));
    } catch {
      effectId = loopNow.effectId || "";
      panel.setManifest([]);
    }
    renderNow();
  }

  // -- actions ---------------------------------------------------------------------------
  /** Welcome-replying requests (brightness, crossfade) one at a time. */
  let welcomeChain: Promise<unknown> = Promise.resolve();
  const viaWelcome = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = welcomeChain.then(fn, fn);
    welcomeChain = p.catch(() => undefined);
    return p;
  };
  let brightWant: number | null = null;
  let brightSending = false;
  function queueBrightness(v: number): void {
    brightWant = v;
    if (brightSending) return;
    brightSending = true;
    const step = (): void => {
      const c = client();
      const want = brightWant;
      brightWant = null;
      if (want === null || !c?.isConnected) {
        brightSending = false;
        return;
      }
      void viaWelcome(() => c.setBrightness(want))
        .catch((e: unknown) => noteRefusal(e))
        .finally(step);
    };
    step();
  }

  function noteRefusal(e: unknown): boolean {
    const r = visitorRefusal(errorCode(e));
    if (r === "pass-refused" || r === "pass-needed") {
      refusal = r;
      render();
      return true;
    }
    return false;
  }

  async function pick(t: StoredRow): Promise<void> {
    const c = client();
    if (!c?.isConnected || tileBusy) return;
    const to = hiddenDeck(showingDeck());
    tileBusy = t.effectId;
    renderTiles();
    try {
      await c.loadStoredEffect(t.effectId, to, true);
      await viaWelcome(() => c.setCrossfade(crossfadeTo(to), 0, undefined, { durationMs: KIOSK_CROSSFADE_MS }));
      deck = to;
      selected = t.effectId;
      ownEffect = false;
      touched = true;
      await loadControls(c, to);
    } catch (e) {
      if (!noteRefusal(e)) {
        if (visitorRefusal(errorCode(e)) === "not-allowed") {
          tiles = tiles.filter((x) => x.effectId !== t.effectId);
          toast(`${t.name || t.effectId} isn't available here`);
        } else toast(`Couldn't start ${t.name || t.effectId}: ${msg(e)}`, { error: true });
      }
    } finally {
      tileBusy = null;
      render();
    }
  }

  async function runOwn(fxb: Uint8Array): Promise<void> {
    const c = client();
    if (!c?.isConnected) throw new Error("The light isn't connected");
    const to = hiddenDeck(showingDeck());
    try {
      // The effect, then its group link (D-832, read-only), then the crossfade.
      toastGroupWarnings(await playVisitorEffect(c, scratchEffectId(), fxb, to, (b) => linkGroupsBeforeSend(c, b)));
      await viaWelcome(() => c.setCrossfade(crossfadeTo(to), 0, undefined, { durationMs: KIOSK_CROSSFADE_MS }));
    } catch (e) {
      noteRefusal(e);
      throw e;
    }
    deck = to;
    selected = null;
    ownEffect = true;
    touched = true;
    await loadControls(c, to);
    render();
  }

  async function backToShow(): Promise<void> {
    const c = client();
    if (!c?.isConnected) return;
    backBtn.disabled = true;
    try {
      await c.loopControl(loopControlMessage("resume"));
      touched = false;
      ownEffect = false;
      selected = null;
      toast("Back to the show");
      // The device pushes REVERTED as it glides back; re-read after the 2 s fade either way.
      window.setTimeout(() => void afterReturn(c), 2300);
    } catch (e) {
      if (!noteRefusal(e)) toast(`Couldn't go back to the show: ${msg(e)}`, { error: true });
    } finally {
      backBtn.disabled = false;
      render();
    }
  }

  let returnedAt = 0;
  async function afterReturn(c: LedMapperClient): Promise<void> {
    if (disposed || client() !== c || Date.now() - returnedAt < 1500) return;
    returnedAt = Date.now();
    const raw = await once(() => c.getKioskStatus()).catch(() => null);
    adoptRaw(raw);
    // The return glides onto the deck that wasn't showing; a loop says which.
    deck = loopNow.loopId > 0 ? loopNow.showingDeck : hiddenDeck(deck);
    await loadControls(c, deck);
    render();
  }

  function showingDeck(): number {
    return loopNow.loopId > 0 && loopNow.paused === "none" && !touched ? loopNow.showingDeck : deck;
  }

  function openScratch(): void {
    if (!scratchOpener) {
      toast("The effect editor isn't available here");
      return;
    }
    scratchOpener({
      visitorAi: v2.visitorAi,
      run: (fxb) => runOwn(fxb),
      connected: () => client()?.isConnected === true,
    });
  }

  // -- rendering -------------------------------------------------------------------------
  function renderTop(): void {
    title.textContent = target?.label || client()?.welcome?.deviceName || target?.fixture || "Splanc";
    const s = stage();
    let state = "offline";
    let text = "Not connected";
    if (s === "connected") {
      state = "connected";
      text = client()?.welcome?.deviceName || target?.fixture || "Connected";
    } else if (s === "picking" || s === "connecting") {
      state = "connecting";
      text = "Connecting…";
    } else if (s === "dropped" || s === "failed") {
      state = "error";
      text = s === "dropped" ? "Connection lost" : "Not connected";
    }
    pill.dataset["state"] = state;
    pillText.textContent = text;
    pill.hidden = platform === "ios-web" || platform === "desktop-nobt" || platform === "mobile-nobt";
  }

  function renderCard(v: VisitorView): void {
    const parts: Node[] = [];
    const retry = (label = "Try again"): HTMLButtonElement => bigButton(label, () => connect(target));
    card.dataset["tone"] = "";
    switch (v.kind) {
      case "damaged":
        parts.push(heading("Scan the QR code again"), para(DAMAGED_LINE));
        break;
      case "get-app": {
        const a = document.createElement("a");
        a.className = "kv-big";
        a.href = SPLANC_IOS_APP_URL;
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent = "Get the Splanc app";
        parts.push(
          heading("Play with these lights"),
          para("On iPhone the lights are played from the free Splanc app."),
          a,
          para("After installing, scan the QR code again."),
        );
        break;
      }
      case "scan-with-phone": {
        parts.push(heading("Scan this with your phone"), para("This browser can't use Bluetooth. Open the camera on your phone and scan:"));
        const box = document.createElement("div");
        box.className = "kv-qr";
        void drawQr(box);
        parts.push(box, para("On a computer, Chrome or Edge can connect too."));
        break;
      }
      case "open-in-chrome":
        parts.push(heading("Open this page in Chrome"), para("This browser can't use Bluetooth. Open the same link in Chrome to play with the lights."));
        break;
      case "find":
        parts.push(heading("Play with the lights"), para("Walk up to the installation, then tap below and pick it from the list."));
        parts.push(bigButton("Find the installation near me", () => connect(null)));
        break;
      case "connect":
        parts.push(heading(`Play with ${target?.label || target?.fixture || "the lights"}`));
        // The chooser is the FIRST await in this handler (user-gesture rule).
        parts.push(bigButton(everConnected ? "Reconnect" : "Tap to connect", () => connect(target)));
        parts.push(
          para(platform === "native" ? "Looking for the lights nearby…" : `Then pick ${target?.fixture ?? "the light"} from the list.`),
        );
        break;
      case "connecting":
        parts.push(heading("Connecting…"), para(platform === "native" ? "Looking for the lights nearby…" : `Pick ${target?.fixture ?? "the light"} from the list.`));
        break;
      case "loading":
        parts.push(heading("Connected"), para("Getting the controls…"));
        break;
      case "busy":
        card.dataset["tone"] = "warn";
        parts.push(heading("The light is busy"), para(BUSY_LINE), retry());
        break;
      case "not-found":
        parts.push(
          heading(`Couldn't find ${target?.fixture ?? "it"}`),
          para(`Walk a little closer and try again. If it's not in the list, someone else may be playing: you're next in about a minute.`),
          retry(),
        );
        break;
      case "failed": {
        const a = connectAttempt();
        parts.push(heading("Couldn't connect"), para(a.state === "failed" ? `${a.message}. Walk closer and try again.` : "Walk closer and try again."), retry());
        break;
      }
      case "dropped":
        parts.push(heading("The lights dropped off"), para("Walk a little closer and tap Reconnect."), retry("Reconnect"));
        break;
      case "wrong-fixture":
        card.dataset["tone"] = "warn";
        parts.push(
          heading("That's a different light"),
          para(`This isn't the light on the QR code. Walk up to ${target?.label || target?.fixture || "it"} and try again.`),
          bigButton("Try again", () => {
            appState.disconnect();
            resetConnectAttempt();
            connect(target);
          }),
        );
        break;
      case "pass-refused":
        card.dataset["tone"] = "warn";
        parts.push(heading("Scan the QR code again"), para(PASS_REFUSED_LINE));
        break;
      case "pass-needed":
        card.dataset["tone"] = "warn";
        parts.push(heading(fixtureName()), para(PASS_NEEDED_LINE));
        break;
      case "playing":
        break;
    }
    card.replaceChildren(...parts);
    card.hidden = parts.length === 0;
  }

  async function drawQr(box: HTMLElement): Promise<void> {
    try {
      const { qrElement, qrMatrix } = await import("../qr");
      const base = `${location.origin}${location.pathname}`;
      const url = target?.pass
        ? buildKioskLink({ fixture: target.fixture, mac3: target.mac3, pass: target.pass, gen: target.gen, label: target.label }, base)
        : `${base}#${kioskRoute(target)}`;
      box.replaceChildren(qrElement(qrMatrix(url, "Q"), target?.label || "Scan to play"));
    } catch {
      box.replaceChildren(para("Open this page on your phone."));
    }
  }

  function effectName(): string {
    if (ownEffect) return "Your effect";
    const row = stored.find((s) => s.effectId === effectId);
    if (row) return row.name.trim() || row.effectId;
    const st = kioskStore.status;
    if (st?.attractActive && st.attractName) return st.attractName;
    return effectId || "The show";
  }

  function renderNow(): void {
    const v = view();
    const st = status();
    const looping = loopNow.loopId > 0 && loopNow.nEntries > 0;
    const mode = v.kind === "playing" ? v.mode : looping ? "looping" : "show";
    now.dataset["mode"] = mode;
    nowName.textContent = effectName();
    let line = "";
    if (mode === "scratch") line = "Your own effect is on the light. It's wiped after you leave.";
    else if (mode === "control") line = controlLine(st?.idleTimeoutS ?? 120);
    else if (mode === "looping" || mode === "paused") line = loopLine(loopNow, loopNames.get(loopNow.loopId) ?? "", Date.now() - statusAt);
    else if (v.kind === "playing") line = "Pick an effect below or move a control to take over.";
    nowLine.textContent = line;
  }

  function renderBack(): void {
    const st = kioskStore.status;
    const changed = touched || ownEffect || loopNow.paused !== "none" || (st?.enabled === true && !st.attractActive);
    countdown.hidden = !kioskStore.active;
    if (kioskStore.active) {
      const left = kioskStore.remaining();
      countdown.textContent = countdownLine(left, st);
      countdown.dataset["low"] = left > 0 && left <= 15 ? "1" : "0";
    }
    // "Back to the show" (loop_control resume) is a visitor's Play op on kiosk v2 firmware.
    backBtn.hidden = !changed || !features().includes("kiosk_pass");
    back.hidden = countdown.hidden && backBtn.hidden;
  }

  let tileKey = "";
  function renderTiles(): void {
    const key = tiles.map((t) => t.effectId).join("|");
    if (key !== tileKey) {
      tileKey = key;
      tileGrid.replaceChildren(
        ...tiles.map((t) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "kv-tile";
          b.dataset["id"] = t.effectId;
          b.textContent = t.name.trim() || t.effectId;
          b.addEventListener("click", () => void pick(t));
          return b;
        }),
      );
    }
    for (const b of tileGrid.querySelectorAll<HTMLButtonElement>(".kv-tile")) {
      const id = b.dataset["id"] ?? "";
      b.setAttribute("aria-pressed", String(selected === id));
      b.dataset["busy"] = tileBusy === id ? "1" : "0";
      b.disabled = tileBusy !== null;
    }
    effects.hidden = effects.hidden || tiles.length === 0;
  }

  function render(): void {
    if (disposed) return;
    const v = view();
    renderTop();
    if (v.kind !== lastKind || v.kind !== "playing") renderCard(v);
    lastKind = v.kind;
    const playing = v.kind === "playing";
    const showFixture = playing || v.kind === "pass-needed";
    now.hidden = !showFixture;
    nowLabel.textContent = playing ? "Now playing" : "Playing now";
    controls.hidden = !playing;
    effects.hidden = !playing;
    // The owner's "AI for visitors" switch (D-718) governs "Make your own": off, visitors
    // pick from the owner's effects only (as kiosk setup tells the owner).
    make.hidden = !playing || !v2.visitorAi || !scratchOpener || !features().includes("kiosk_pass");
    back.hidden = !playing;
    if (showFixture) renderNow();
    if (playing) {
      renderBack();
      renderTiles();
    }
    const canBle = platform === "native" || platform === "ble";
    findBtn.hidden = !canBle || playing || v.kind === "find";
    // Android: offer the install after a session (not on iPhone or a computer).
    installBtn.hidden = !(platform === "ble" && everConnected && /Android/i.test(navigator.userAgent) && canInstall());
  }

  function tick(): void {
    if (disposed) return;
    const v = view();
    if (v.kind === "playing") {
      renderNow();
      renderBack();
      // The loop part ended: read where it is now (a cheap read, at most every 3 s).
      if (loopNow.loopId > 0 && loopNow.paused === "none" && Date.now() - statusAt > loopNow.endsInMs + 1500) void refreshStatus();
    }
  }

  let refreshing = false;
  async function refreshStatus(): Promise<void> {
    const c = client();
    if (!c?.isConnected || refreshing || Date.now() - statusAt < 3000) return;
    refreshing = true;
    try {
      adoptRaw(await once(() => c.getKioskStatus()).catch(() => null));
      if (!touched && loopNow.loopId > 0) {
        deck = loopNow.showingDeck;
        await loadControls(c, deck);
      }
    } finally {
      refreshing = false;
      render();
    }
  }

  // -- follow the connection ---------------------------------------------------------------
  let rawUnsub: (() => void) | null = null;
  let rawFor: LedMapperClient | null = null;
  function follow(): void {
    if (disposed) return;
    const a = connectAttempt();
    if (a.state === "started" && !a.conn.known) noteVisitorDevice(local(), deviceIdForUrl(a.conn.url));
    const c = client();
    if (c !== rawFor) {
      rawUnsub?.();
      rawUnsub = null;
      rawFor = c;
      if (c) {
        rawUnsub = c.onKioskStatus((m) => {
          adoptRaw(m);
          render();
        });
      }
    }
    const connected = !!c?.isConnected && stage() === "connected";
    if (connected) everConnected = true;
    // A (re)connection: the hello is per connection, so run the chain again.
    if (c && connected && (c !== chainFor || !chainConnected)) {
      chainFor = c;
      chainConnected = true;
      void runChain(c).catch(() => {
        ready = true;
        render();
      });
    } else if (!connected) {
      chainConnected = false;
      // A refused live change shows up as a status error on a live link.
      const m = /^server (kiosk_\w+):/.exec(appState.status.error ?? "");
      if (c?.isConnected && m) noteRefusal(new ServerErrorReply(m[1]!, ""));
    }
    render();
  }

  const unsubApp = appState.subscribe(follow);
  const unsubAttempt = onConnectAttempt(follow);
  const unsubKiosk = kioskStore.subscribe(() => render());
  const unsubRevert = kioskStore.onRevert(() => {
    // The lamp went back to the show by itself (or after "Back to the show").
    touched = false;
    ownEffect = false;
    selected = null;
    const c = client();
    if (c) window.setTimeout(() => void afterReturn(c), 2300);
    render();
  });

  // Keep the phone awake while playing (a locked phone drops the Bluetooth link).
  type WakeLock = { release(): Promise<void> };
  let wake: WakeLock | null = null;
  const nav = navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<WakeLock> } };
  const acquireWake = (): void => {
    if (disposed || wake || document.hidden || !nav.wakeLock) return;
    nav.wakeLock.request("screen").then(
      (w) => {
        if (disposed) void w.release().catch(() => undefined);
        else wake = w;
      },
      () => undefined,
    );
  };
  const onVisible = (): void => {
    wake = null;
    acquireWake();
  };
  let timer = 0;

  return {
    el,
    onMount: () => {
      acquireWake();
      document.addEventListener("visibilitychange", onVisible);
      // Records a crashed visit left behind (never the one we are on).
      const live = connectAttempt();
      forgetVisitorDevices(live.state === "started" ? deviceIdForUrl(live.conn.url) : undefined);
      follow();
      timer = window.setInterval(tick, 500);
      // The iPhone app: no chooser, no gesture needed: connect straight away.
      if (platform === "native" && route.kind === "target" && connectAttempt().state === "idle") connect(target);
    },
    onUnmount: () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisible);
      void wake?.release().catch(() => undefined);
      unsubApp();
      unsubAttempt();
      unsubKiosk();
      unsubRevert();
      rawUnsub?.();
      window.clearInterval(timer);
    },
  };
}
