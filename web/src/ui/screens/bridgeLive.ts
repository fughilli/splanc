/**
 * Live via bridge — drive EVERY fixture from one place through a Splanc bridge
 * (docs/design/live-vj-relay.md). A player serves one connection at a time, so
 * the bridge holds them all and this screen talks to the bridge: through the
 * relay from anywhere, or directly on the LAN when it answers there (lower
 * latency; the pill says which).
 *
 *   pair (code from the bridge's screen) -> pick fixtures / rooms -> cue effects
 *   on decks A/B, crossfade, brightness, uniform sliders, keypoint pads, the
 *   Show Mode lock, clock sync, latency probe.
 *
 * Every slider goes through BridgeLiveClient.control (coalesced per tick); a
 * slider's release sends its final value at once, committed.
 *
 * Failed sends never interrupt: no toasts for a fixture that didn't take a control,
 * a cue or a query. They go to a bounded per-fixture issues list (net/bridgeIssues.ts)
 * behind a quiet chip next to the status pill, and to the diagnostics log (rate
 * limited). Fixture chips show who is unreachable / unknown (net/bridgeReach.ts),
 * debounced, and stay selectable. A bridge that is down shows in the status pill.
 */

import { Button, Card, Chip, EmptyState, Field, Sheet, Slider, StatusPill, Switch, toast, confirmDialog, type SheetHandle } from "../kit";
import { logEvent } from "../../store/appLogStore";
import { BridgeIssueLog, issuesLabel, type BridgeIssue } from "../../net/bridgeIssues";
import { ReachDebouncer, fixtureReach, type FixtureReach } from "../../net/bridgeReach";
import { effectStore, type StoredEffect } from "../../store/effectStore";
import {
  BridgeLiveClient,
  commonUniforms,
  forgetBridge,
  pairWithCode,
  type BridgeCreds,
  type LiveClientOptions,
  type LiveState,
} from "../../net/bridgeLive";
import type { LivePlayer, PerPlayer } from "../../net/liveProtocol";
import type { Router, Screen } from "../app/router";
import { installBridgeLiveStyles } from "./bridgeLive.css";
import { ColorSwatch } from "../kit/hsvPicker";

const STORE_KEY = "splanc.bridge.v1";

/** Demo/capture seam (demo/bridgeLiveDemo.ts): options for the screen's client, e.g.
 * a scripted socket. Unset in every normal load. */
let clientOptions: LiveClientOptions | undefined;
export function setBridgeLiveClientOptions(o: LiveClientOptions | undefined): void {
  clientOptions = o;
}
export const DEFAULT_RELAY = "https://splanc.pages.dev";

interface UniformDesc {
  name: string;
  width: number;
  ui: { kind: string; min?: number; max?: number; step?: number; options?: string[] };
  min?: number;
  max?: number;
  default: number[];
  current?: number[];
}

interface EffectInfo {
  effect_id: string | null;
  uniforms: UniformDesc[];
  keypoints: { name: string }[] | null;
}

export function loadCreds(): BridgeCreds | null {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const c = raw ? (JSON.parse(raw) as BridgeCreds) : null;
    return c && c.token && c.relay ? c : null;
  } catch {
    return null;
  }
}

export function saveCreds(c: BridgeCreds | null): void {
  try {
    if (c) localStorage.setItem(STORE_KEY, JSON.stringify(c));
    else localStorage.removeItem(STORE_KEY);
  } catch {
    /* private mode: this session only */
  }
}

export function newClientId(): string {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function defaultName(): string {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const dev = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : "browser";
  return `Splanc app (${dev})`;
}

export function BridgeLiveScreen(router: Router): Screen {
  installBridgeLiveStyles();
  const el = document.createElement("div");
  el.className = "screen bridge-screen";

  let creds = loadCreds();
  let client: BridgeLiveClient | null = null;
  let selected = new Set<string>();
  let library: StoredEffect[] = [];
  let effect: EffectInfo | null = null;
  let deck: 0 | 1 = 0;
  let crossfade = 0;
  let xfMode = 0;
  let rtt: number | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let unsubLib: (() => void) | null = null;

  const pill = StatusPill(() => void measure());

  // Failed sends: recorded, never toasted (see the header).
  const issues = new BridgeIssueLog({ log: (msg, data) => logEvent("conn", msg, data) });
  const reachView = new ReachDebouncer();
  /** The fixture chips of the last render, by player id (status updates in place). */
  let chipById = new Map<string, HTMLElement>();
  let issuesSheet: { sheet: SheetHandle; list: HTMLElement } | null = null;
  let uiTimer: ReturnType<typeof setTimeout> | null = null;
  let reachTimer: ReturnType<typeof setInterval> | null = null;
  const issuesChip = Chip({ label: "Issues", icon: "alert", onClick: () => openIssues() });
  issuesChip.classList.add("bridge-issues");
  issuesChip.setAttribute("aria-haspopup", "dialog");
  issues.subscribe(() => scheduleIssuesUi());
  const recordFailure = (op: string, e: unknown): void =>
    issues.record({ code: op, message: `${op}: ${e instanceof Error ? e.message : String(e)}` });

  // -- pairing -----------------------------------------------------------------------

  function renderPairing(): void {
    const code = Field({ label: "Pairing code (on the bridge's screen)", placeholder: "ABCD-EFGH" });
    code.input.autocapitalize = "characters";
    code.input.autocomplete = "off";
    const name = Field({ label: "Name this device (other performers see it)", value: defaultName() });
    const relay = Field({ label: "Relay", value: DEFAULT_RELAY });
    const adv = document.createElement("details");
    adv.className = "bridge-adv";
    const sum = document.createElement("summary");
    sum.textContent = "Advanced";
    adv.append(sum, relay.el);
    const go = Button({
      label: "Pair",
      icon: "link",
      variant: "primary",
      block: true,
      onClick: () => void pair(),
    });
    async function pair(): Promise<void> {
      go.disabled = true;
      try {
        const base = relay.input.value.trim().replace(/\/+$/, "") || DEFAULT_RELAY;
        const token = await pairWithCode(base, code.input.value.trim(), name.input.value.trim() || defaultName());
        creds = { relay: base, token, clientId: newClientId(), name: name.input.value.trim() || defaultName() };
        saveCreds(creds);
        toast("Paired with the bridge");
        start();
      } catch (e) {
        toast(`Pairing failed: ${(e as Error).message}`, { error: true });
      } finally {
        go.disabled = false;
      }
    }
    const intro = document.createElement("p");
    intro.className = "bridge-dim";
    intro.textContent =
      "A Splanc bridge (e.g. the Raspberry Pi appliance) keeps the one connection each fixture allows, so " +
      "this app can drive all of them at once — through the relay from anywhere, or directly on the same " +
      "network. Press the bridge's pairing button (or wait for its code), then enter the code here.";
    // A bridge not on the network yet (or moving to another one) has its own flow (#698).
    const setup = Button({
      label: "Set up a new bridge",
      icon: "bluetooth",
      variant: "quiet",
      block: true,
      onClick: () => router.navigate("/bridge/setup"),
    });
    setup.classList.add("bridge-setup-link");
    const pairing = Card(intro, code.el, name.el, adv, go, setup);
    pairing.classList.add("bridge-pairing");
    el.replaceChildren(pairing);
  }

  // -- live --------------------------------------------------------------------------

  function start(): void {
    if (!creds) return renderPairing();
    client?.close();
    const c = new BridgeLiveClient(creds, clientOptions);
    client = c;
    c.events = {
      onState: (s, detail) => {
        updatePill(s);
        if (s === "revoked") {
          toast(detail ?? "Access revoked", { error: true });
          saveCreds(null);
          creds = null;
          stop();
          renderPairing();
        }
      },
      onWelcome: () => {
        if (selected.size === 0) selected = new Set(c.players.map((p) => p.id));
        render();
        void refreshEffect();
      },
      onPlayers: () => render(),
      onError: (code, msg, player) => {
        // A uniform one of a mixed selection's effects lacks: expected, not an issue.
        if (code === "bad_uniform") return;
        const p = player ? c.players.find((x) => x.id === player) : undefined;
        issues.record({ playerId: player ?? null, ...(p ? { name: p.name } : {}), code, message: msg });
      },
      onFps: (m) => {
        // Advisory only: a lagging effect keeps playing, just slower. The fixture's
        // chip shows it; the issues list keeps the detail (no toast per fixture).
        if (m.lagging) {
          const rate = m.achieved_fps || m.current_fps;
          issues.record({
            playerId: m.player,
            name: m.name,
            code: "lagging",
            message: `effect running at ${rate ? `${rate} fps` : "a reduced rate"}, below its ${m.auto ? m.min_fps || 25 : m.target_fps} fps target (it keeps playing)`,
          });
        }
      },
      onLan: () => {
        if (creds) saveCreds(creds);
      },
    };
    renderShell();
    updatePill("connecting");
    c.connect().catch((e: Error) => {
      updatePill(e.message === "revoked" ? "revoked" : "offline", e.message);
      if (e.message !== "revoked") setTimeout(() => client === c && start(), 3000);
    });
    pingTimer = setInterval(() => void measure(true), 15_000);
    // Failures age out and held status changes mature: re-check the chips (cheap,
    // attribute writes only when something changed).
    reachTimer = setInterval(() => applyReach(), 1000);
  }

  function stop(): void {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = null;
    if (reachTimer) clearInterval(reachTimer);
    reachTimer = null;
    if (uiTimer) clearTimeout(uiTimer);
    uiTimer = null;
    issuesSheet?.sheet.close();
    client?.close();
    client = null;
  }

  function updatePill(s: LiveState, detail?: string): void {
    const via = client?.via === "lan" ? "direct (LAN)" : "via relay";
    const ms = rtt !== null ? ` · ${Math.round(rtt)} ms` : "";
    if (s === "live") pill.set("connected", `Live ${via}${ms}`);
    else if (s === "connecting") pill.set("connecting", "Connecting to bridge…");
    else if (s === "bridge-offline") pill.set("error", "Bridge offline");
    else if (s === "revoked") pill.set("error", "Not paired");
    else pill.set("offline", detail ? `Offline: ${detail}` : "Offline");
  }

  async function measure(quiet = false): Promise<void> {
    const c = client;
    if (!c?.connected) return;
    try {
      rtt = await c.ping();
      updatePill(c.state);
      if (!quiet) {
        const probe = await c.query("probe", {}, sel());
        issues.noteResults(probe.results, "probe");
        const dev = (probe.results ?? [])
          .filter((r) => r.ok)
          .map((r) => `${r.player.name} ${(r.result as { device_rtt_ms: number }).device_rtt_ms} ms`);
        toast(`App ⇄ bridge ${Math.round(rtt)} ms (${c.via === "lan" ? "direct" : "via relay"}); bridge ⇄ fixture: ${dev.join(", ") || "n/a"}`, { ms: 6000 });
      }
    } catch (e) {
      // The bridge stopped answering on a socket that still looks open: the pill
      // says so (the reconnect logic takes it from there).
      if (client === c && c.state === "live") pill.set("error", "Bridge not answering");
      if (!quiet) recordFailure("latency", e);
    }
  }

  const sel = (): string[] => [...selected];

  // The shell: pill + sections that render() refills.
  const head = document.createElement("div");
  head.className = "bridge-head";
  const lanNote = document.createElement("div");
  lanNote.className = "bridge-lan";
  const fixturesEl = document.createElement("div");
  fixturesEl.className = "bridge-fixtures";
  const controlsEl = document.createElement("div");
  controlsEl.className = "bridge-controls";
  const uniformsEl = document.createElement("div");
  uniformsEl.className = "bridge-uniforms";
  const liveControls = document.createElement("div");
  liveControls.className = "bridge-live-controls";
  liveControls.append(controlsEl, uniformsEl);
  const workspace = document.createElement("div");
  workspace.className = "bridge-live-workspace";
  workspace.append(fixturesEl, liveControls);
  const footer = document.createElement("div");
  footer.className = "bridge-footer";

  function renderShell(): void {
    head.replaceChildren(pill.el, issuesChip);
    updateIssuesChip();
    el.replaceChildren(head, lanNote, workspace, footer);
    renderControls();
    renderFooter();
    render();
  }

  function render(): void {
    const c = client;
    if (!c) return;
    // Direct-path hint: advertised but not in use.
    lanNote.replaceChildren();
    if (c.via === "relay" && c.welcome?.lan) {
      const lan = c.welcome.lan;
      const t = document.createElement("span");
      t.textContent = "Via the relay. On the bridge's network? Connect directly for lower latency: ";
      const a = document.createElement("a");
      a.href = lan.page;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = "trust the bridge once";
      const retry = Button({
        label: "Go direct",
        variant: "quiet",
        onClick: () =>
          void c.upgradeToLan().then((ok) => {
            toast(ok ? "Connected directly" : (c.lanNote ?? "Not reachable directly"), { error: !ok });
            updatePill(c.state);
            render();
          }),
      });
      const fp = document.createElement("div");
      fp.className = "bridge-dim";
      fp.textContent = `Certificate SHA-256 ${lan.sha256.slice(0, 16)}…`;
      lanNote.append(t, a, retry, fp);
    }
    renderFixtures(c.players, c.rooms);
  }

  function renderFixtures(players: LivePlayer[], rooms: Record<string, string[]>): void {
    chipById = new Map();
    reachView.retain(players.map((p) => p.id));
    if (players.length === 0) {
      fixturesEl.replaceChildren(EmptyState({ icon: "device", title: "The bridge hasn't found any fixtures on its network yet" }));
      return;
    }
    const row = document.createElement("div");
    row.className = "bridge-chips";
    const all = Chip({
      label: "All",
      on: players.every((p) => selected.has(p.id)),
      onClick: () => {
        selected = players.every((p) => selected.has(p.id)) ? new Set() : new Set(players.map((p) => p.id));
        render();
        void refreshEffect();
      },
    });
    row.append(all);
    for (const [room, ids] of Object.entries(rooms)) {
      row.append(
        Chip({
          label: room,
          icon: "folder",
          on: ids.length > 0 && ids.every((id) => selected.has(id)),
          onClick: () => {
            selected = new Set(ids);
            render();
            void refreshEffect();
          },
        }),
      );
    }
    for (const p of players) {
      const chip = Chip({
        label: p.name,
        on: selected.has(p.id),
        onClick: () => {
          if (selected.has(p.id)) selected.delete(p.id);
          else selected.add(p.id);
          render();
          void refreshEffect();
        },
      });
      chip.dataset["online"] = p.connected ? "1" : "0";
      const rate = p.fps ? p.fps.achieved || p.fps.current : 0;
      const fps = p.fps?.lagging
        ? ` · lagging at ${rate ? `${rate} fps` : "a reduced rate"} (below target)`
        : rate
          ? ` · ${rate} fps`
          : "";
      chip.dataset["base"] = `${p.host}${p.fw ? ` · fw ${p.fw}` : ""}${fps}${p.lock ? ` · locked by ${p.lock.by}` : ""}`;
      chipById.set(p.id, chip);
      if (p.fps?.lagging) chip.dataset["lagging"] = "1";
      if (p.lock) {
        const b = document.createElement("span");
        b.className = "bridge-lock";
        b.textContent = p.lock.mine ? "🔒 you" : `🔒 ${p.lock.by}`;
        chip.append(b);
      }
      row.append(chip);
    }
    fixturesEl.replaceChildren(row);
    applyReach();
  }

  /** Each fixture chip's reachability, debounced; updated in place (no re-render,
   * no reflow: only its look and tooltip change). Unreachable stays selectable. */
  function applyReach(): void {
    const c = client;
    if (!c) return;
    const now = Date.now();
    for (const p of c.players) {
      const chip = chipById.get(p.id);
      const shown = reachView.update(p.id, fixtureReach(p, issues.isFailing(p.id)), now);
      if (!chip) continue;
      if (chip.dataset["reach"] !== shown) chip.dataset["reach"] = shown;
      const why = shown === "unreachable" ? (issues.list().find((i) => i.key === p.id)?.message ?? p.reach_error) : undefined;
      const title = `${p.name}: ${REACH_TEXT[shown]}${why ? ` (${why})` : ""} · ${chip.dataset["base"] ?? p.host}`;
      if (chip.title !== title) chip.title = title;
    }
    updateIssuesChip();
  }

  /** Coalesce the issues UI (a slider drag can fail many times a second). */
  function scheduleIssuesUi(): void {
    if (uiTimer) return;
    uiTimer = setTimeout(() => {
      uiTimer = null;
      applyReach();
      if (issuesSheet) renderIssueList(issuesSheet.list);
    }, 250);
  }

  function unreachableNow(): number {
    let n = 0;
    for (const chip of chipById.values()) if (chip.dataset["reach"] === "unreachable") n++;
    return n;
  }

  /** The chip keeps its slot (visibility, not display) so the head never reflows. */
  function updateIssuesChip(): void {
    const label = issuesLabel(unreachableNow(), issues.size);
    const span = issuesChip.querySelector("span:last-child");
    const text = label || "Issues";
    if (span && span.textContent !== text) span.textContent = text;
    const hidden = label === "" ? "1" : "0";
    if (issuesChip.dataset["hidden"] !== hidden) {
      issuesChip.dataset["hidden"] = hidden;
      issuesChip.tabIndex = label === "" ? -1 : 0;
      issuesChip.setAttribute("aria-hidden", String(label === ""));
    }
  }

  /** The issues list, opened only by the user (never by itself). */
  function openIssues(): void {
    if (issuesSheet) return;
    const sheet = Sheet("Fixture issues", { onClose: () => (issuesSheet = null) });
    sheet.body.classList.add("bridge-issues-sheet");
    const intro = document.createElement("p");
    intro.className = "bridge-dim";
    intro.textContent =
      "Sends that didn't reach a fixture. Nothing here stops the show: the other fixtures keep taking every control, and these are skipped until they answer again.";
    const list = document.createElement("div");
    list.className = "bridge-issue-list";
    const clear = Button({ label: "Clear list", icon: "trash", variant: "quiet", block: true, onClick: () => issues.clear() });
    sheet.body.append(intro, list, clear);
    issuesSheet = { sheet, list };
    renderIssueList(list);
  }

  function renderIssueList(list: HTMLElement): void {
    const all = issues.list();
    if (all.length === 0) {
      list.replaceChildren(EmptyState({ icon: "check", title: "No issues" }));
      return;
    }
    list.replaceChildren(...all.map(issueRow));
  }

  function issueRow(i: BridgeIssue): HTMLElement {
    const row = document.createElement("div");
    row.className = "bridge-issue";
    row.dataset["kind"] = i.unreachable ? "unreachable" : "other";
    const top = document.createElement("div");
    top.className = "bridge-issue-top";
    const name = document.createElement("span");
    name.className = "bridge-issue-name";
    name.textContent = i.name;
    const meta = document.createElement("span");
    meta.className = "bridge-dim";
    meta.textContent = `${i.count > 1 ? `${i.count}× · ` : ""}last ${clockTime(i.lastAt)}`;
    top.append(name, meta);
    const msg = document.createElement("div");
    msg.className = "bridge-issue-msg";
    msg.textContent = i.message;
    row.append(top, msg);
    return row;
  }

  function renderControls(): void {
    const bri = Slider({
      label: "Brightness",
      min: 0,
      max: 100,
      step: 1,
      value: 100,
      format: (v) => `${v}%`,
      onInput: (v) => client?.control(sel(), { bri: v / 100 }),
      onChange: () => client?.flush(),
    });

    // Effect cue: library -> deck A/B (the bridge compiles per fixture firmware).
    const pick = document.createElement("select");
    pick.className = "bridge-select";
    const fillPick = (): void => {
      pick.replaceChildren(
        ...library.map((e) => {
          const o = document.createElement("option");
          o.value = e.id;
          o.textContent = e.name;
          return o;
        }),
      );
    };
    fillPick();
    unsubLib?.();
    unsubLib = effectStore.subscribe(() => void effectStore.list({ sort: "name" }).then((l) => ((library = l), fillPick())));
    void effectStore.list({ sort: "name" }).then((l) => ((library = l), fillPick()));
    const cue = (d: 0 | 1) =>
      Button({
        label: `Cue ${d === 0 ? "A" : "B"}`,
        icon: "effect-to-device",
        ...(d === 0 ? { variant: "primary" as const } : {}),
        onClick: () => void cueDeck(d, pick.value),
      });

    const fader = Slider({
      label: "Crossfade A ⇄ B",
      // Continuous 0..1 (the wire position is a double): no 101-step grid.
      min: 0,
      max: 1,
      step: 0,
      value: 0,
      format: crossfadeLabel,
      onInput: (v) => {
        crossfade = v;
        client?.control(sel(), { xf: { pos: crossfade, mode: xfMode } });
      },
      onChange: () => client?.flush(),
    });
    const hsv = Switch({
      on: false,
      label: "HSV crossfade",
      onChange: (on) => {
        xfMode = on ? 1 : 0;
        client?.control(sel(), { xf: { pos: crossfade, mode: xfMode } });
      },
    });
    const hsvRow = document.createElement("label");
    hsvRow.className = "bridge-row";
    hsvRow.append(hsv.el, document.createTextNode(" HSV blend"));

    const deckSw = Switch({
      on: false,
      label: "Edit deck B",
      onChange: (on) => {
        deck = on ? 1 : 0;
        void refreshEffect();
      },
    });
    const deckRow = document.createElement("label");
    deckRow.className = "bridge-row";
    deckRow.append(deckSw.el, document.createTextNode(" Sliders edit deck B"));

    const lock = Switch({
      on: false,
      label: "Show Mode lock",
      onChange: (on) =>
        void client
          ?.query("lock", { on }, sel())
          .then((r) => {
            issues.noteResults(r.results, "lock");
            if (!r.ok) recordFailure("lock", new Error(r.error ?? "refused"));
          })
          .catch((e: unknown) => recordFailure("lock", e)),
    });
    const lockRow = document.createElement("label");
    lockRow.className = "bridge-row";
    lockRow.append(lock.el, document.createTextNode(" Show Mode lock (agents and other phones can't change these fixtures)"));

    const tools = document.createElement("div");
    tools.className = "bridge-tools";
    tools.append(
      Button({ label: "Sync clocks", variant: "quiet", onClick: () => void align() }),
      Button({
        label: "Identify",
        variant: "quiet",
        onClick: () =>
          void client
            ?.query("identify", {}, sel())
            .then((r) => issues.noteResults(r.results, "identify"))
            .catch((e: unknown) => recordFailure("identify", e)),
      }),
      Button({ label: "Latency", variant: "quiet", onClick: () => void measure() }),
    );

    const cueRow = document.createElement("div");
    cueRow.className = "bridge-cue";
    cueRow.append(pick, cue(0), cue(1));
    // One reserved line under the cue buttons (no toast, no reflow when it changes).
    cueStatus.className = "bridge-cue-status bridge-dim";
    cueStatus.setAttribute("aria-live", "polite");
    controlsEl.replaceChildren(Card(bri.el, cueRow, cueStatus, fader.el, hsvRow, deckRow, lockRow, tools));
  }

  const cueStatus = document.createElement("div");

  async function align(): Promise<void> {
    const r = await client?.query("align", {}, sel()).catch((e: unknown) => (recordFailure("sync clocks", e), undefined));
    const d = r?.data as { skew_bound_ms?: number; time_base?: string } | undefined;
    if (d) toast(`Clocks aligned (${d.time_base}; skew ≤ ${d.skew_bound_ms} ms)`);
  }

  async function cueDeck(d: 0 | 1, id: string): Promise<void> {
    const c = client;
    const e = library.find((x) => x.id === id);
    if (!c?.connected || !e) return;
    const n = selected.size;
    const deckName = d === 0 ? "A" : "B";
    cueStatus.textContent = `Cueing "${e.name}" on deck ${deckName} (${n} ${n === 1 ? "fixture" : "fixtures"})…`;
    const r = await c.query("deploy", { effect_id: e.id, source: e.source, deck: d }, sel()).catch((err: Error) => ({ ok: false, error: err.message, results: [] as PerPlayer[] }));
    issues.noteResults(r.results, "cue");
    const results = r.results ?? [];
    const done = results.filter((x) => x.ok).length;
    if (!r.ok && results.length === 0) {
      recordFailure("cue", new Error(r.error ?? "failed"));
      cueStatus.textContent = `"${e.name}" wasn't cued: the bridge didn't take it (see Issues).`;
    } else if (done < results.length) {
      cueStatus.textContent = `"${e.name}" on deck ${deckName}: ${done} of ${results.length} fixtures (the rest are in Issues).`;
    } else {
      cueStatus.textContent = `"${e.name}" on deck ${deckName}.`;
    }
    deck = d;
    void refreshEffect();
  }

  /** The selected fixtures' active effect on the current deck -> shared sliders. */
  async function refreshEffect(): Promise<void> {
    const c = client;
    if (!c?.connected || selected.size === 0) {
      uniformsEl.replaceChildren();
      return;
    }
    try {
      const r = await c.query("effect", { deck }, sel());
      issues.noteResults(r.results, "effect");
      const infos = (r.results ?? []).filter((x) => x.ok).map((x) => x.result as EffectInfo);
      effect = infos[0] ?? null;
      const shared = commonUniforms(infos.map((i) => i.uniforms));
      renderUniforms(shared, infos);
    } catch {
      /* keep the old sliders */
    }
  }

  function renderUniforms(us: UniformDesc[], infos: EffectInfo[]): void {
    const ids = new Set(infos.map((i) => i.effect_id ?? ""));
    const title = document.createElement("div");
    title.className = "bridge-sub";
    title.textContent =
      infos.length === 0
        ? "No effect info"
        : `Deck ${deck === 0 ? "A" : "B"}: ${[...ids].map((x) => x || "(none)").join(" / ")}${ids.size > 1 ? " (mixed: shared uniforms only)" : ""}`;
    const items: HTMLElement[] = [title];
    for (const u of us) {
      if (u.width !== 1 && u.ui.kind !== "color") continue; // vectors: the editor has them
      if (u.ui.kind === "color") {
        // The live HSV picker (D-541): float colour, every move streams over
        // the bridge (coalesced per tick), the gesture end commits. A vec4
        // keeps / edits its alpha.
        const send = (v: number[], commit: boolean): void => {
          client?.control(sel(), { deck, u: { [u.name]: v }, ...(commit ? { commit: true } : {}) });
          if (commit) client?.flush();
        };
        const swatch = ColorSwatch({
          value: (u.current ?? u.default).slice(),
          alpha: u.width >= 4,
          title: u.name,
          onInput: (v) => send(v, false),
          onCommit: (v) => send(v, true),
        });
        const row = document.createElement("div");
        row.className = "bridge-color";
        const name = document.createElement("span");
        name.textContent = u.name;
        row.append(name, swatch.el);
        items.push(row);
        continue;
      }
      if (u.ui.kind === "toggle") {
        const sw = Switch({ on: (u.current ?? u.default)[0]! > 0.5, label: u.name, onChange: (on) => (client?.control(sel(), { deck, u: { [u.name]: on }, commit: true }), client?.flush()) });
        const row = document.createElement("label");
        row.className = "bridge-row";
        row.append(sw.el, document.createTextNode(` ${u.name}`));
        items.push(row);
        continue;
      }
      const min = u.min ?? u.ui.min ?? 0;
      const max = u.max ?? u.ui.max ?? 1;
      // The uniform's own step (0 = continuous f32, 1 = int); no invented grid.
      const step = u.ui.kind === "dropdown" ? 1 : u.ui.step && u.ui.step > 0 ? u.ui.step : 0;
      const s = Slider({
        label: u.name,
        min,
        max,
        step,
        value: (u.current ?? u.default)[0] ?? min,
        format: (v) => (u.ui.kind === "dropdown" ? (u.ui.options?.[v] ?? String(v)) : fmtLive(v, step)),
        onInput: (v) => client?.control(sel(), { deck, u: { [u.name]: v } }),
        onChange: (v) => {
          client?.control(sel(), { deck, u: { [u.name]: v }, commit: true });
          client?.flush();
        },
      });
      items.push(s.el);
    }
    // Keypoint pads (stored on the device): tap = morph there in 0.5 s.
    const kps = effect?.keypoints ?? [];
    if (kps.length) {
      const pads = document.createElement("div");
      pads.className = "bridge-pads";
      for (const k of kps) {
        pads.append(
          Button({
            label: k.name,
            variant: "quiet",
            onClick: () => {
              client?.control(sel(), { kb: { w: { [k.name]: 1 }, seconds: 0.5, deck } });
              client?.flush();
            },
          }),
        );
      }
      items.push(pads);
    }
    uniformsEl.replaceChildren(Card(...items));
  }

  function renderFooter(): void {
    const forget = Button({
      label: "Forget this bridge",
      variant: "danger",
      onClick: () =>
        void (async () => {
          const ok = await confirmDialog({
            title: "Forget this bridge?",
            message: "This revokes this app's access (and its direct-connection ticket). Pair again with a new code.",
            confirmLabel: "Forget",
            danger: true,
          });
          if (!ok || !creds) return;
          const c = creds;
          stop();
          await forgetBridge(c.relay, c.token);
          saveCreds(null);
          creds = null;
          renderPairing();
        })(),
    });
    const info = document.createElement("div");
    info.className = "bridge-dim";
    info.textContent = creds ? `Relay ${creds.relay} · this device: ${creds.name}` : "";
    footer.replaceChildren(info, forget);
  }

  return {
    el,
    onMount: () => (creds ? start() : renderPairing()),
    onUnmount: () => {
      stop();
      issuesSheet?.sheet.close();
      unsubLib?.();
      unsubLib = null;
    },
  };
}

const REACH_TEXT: Record<FixtureReach, string> = {
  reachable: "reachable",
  unreachable: "unreachable (sends to it are skipped)",
  unknown: "not confirmed by the bridge yet",
};

/** HH:MM:SS, local time. */
function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** A live slider's readout: whole numbers on an integer grid, else up to 3
 * decimals (a continuous slider is finer than the label). */
function fmtLive(v: number, step: number): string {
  if (step >= 1 && Number.isInteger(step)) return String(Math.round(v));
  return String(Math.round(v * 1000) / 1000);
}

/** The crossfader readout for a 0..1 position: "A", "B" or the A / B percent
 * split (rounded for display only; the position itself is continuous). */
function crossfadeLabel(pos: number): string {
  const pct = Math.round(Math.min(1, Math.max(0, pos)) * 100);
  return pct === 0 ? "A" : pct === 100 ? "B" : `${100 - pct} / ${pct}`;
}
