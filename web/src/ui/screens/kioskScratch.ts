/**
 * "Make your own" for a kiosk visitor (loop/kiosk spec §3.6 step 4; D-717, D-718): a
 * scratch effects workspace in its own sheet: a live preview, an AI prompt ("describe a
 * look") and, folded away, the code.
 *
 *  - The draft lives in memory and this tab's sessionStorage only. It reaches the
 *    phone's effects library only through the explicit "Keep a copy on my phone".
 *  - "Run on the light" compiles and sends submit_effect{deck: hidden, activate} plus the
 *    1.5 s crossfade (the screen's `run`). It is never stored: the lamp wipes it after the
 *    visit.
 *  - AI: a visitor's own configured provider (their phone, their key), else the shared
 *    free relay while the owner allows it (kiosk_status.visitor_ai). No managed key or
 *    credits token is ever involved; a busy relay says "try again in a minute".
 *
 * Browser-only (the compiler worker), wired by app/main.ts through setKioskScratchOpener.
 */

import type { OutputMap, Topology } from "@ledmapper/protocol";
import { Button, Sheet, toast } from "../kit";
import { FxCompilerWorker } from "../../effects/editor/compiler";
import { FxPreview, deriveLedTopology, type FxCompiled, type FxUniform } from "../../fx/preview";
import { linkLayoutGroups } from "../../fx/groupLink";
import type { LedGroupsDoc } from "../../geom/ledGroups";
import { extractTopology } from "../../topology/extract";
import { generateFixture } from "../../effects/fixtures";
import { MapView } from "../mapview";
import { appState } from "../app/state";
import { deviceMaps } from "./deviceMapCard";
import { BLANK_EFFECT_SOURCE, effectStore } from "../../store/effectStore";
import { isAiConfigured, type AiProvider } from "../../effects/ai/provider";
import { pushUserAsk, runChatTurn, type ChatMessage } from "../../effects/ai/generate";
import { captureDemoPreview, makeDemoProvider, DEMO_AI_ENDPOINT, DEMO_BUSY_MESSAGE, isDemoAiBusy } from "../../effects/ai/providers/demo";
import { loadScratch, saveScratch, visitorAiRoute } from "../../net/kioskVisitor";
import { installKioskStyles } from "./kioskVisitor.css";
import type { KioskScratchContext } from "./kioskVisitor";

/** A visitor at a public install, not the owner: short, friendly, one effect at a time. */
const VISITOR_SYSTEM =
  "You are helping a visitor at a public light installation make their own LED effect on their phone. " +
  "Keep replies to one or two short, friendly sentences. Always write the whole effect with set_script. " +
  "Keep it bright and lively, and keep every motion bounded (fract / mod phases; never time * a uniform).";

function session(): Storage | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function openKioskScratch(ctx: KioskScratchContext): void {
  installKioskStyles();
  let disposed = false;
  const worker = new FxCompilerWorker();
  worker.warm();
  const draft = loadScratch(session()) ?? { name: "My effect", source: BLANK_EFFECT_SOURCE };

  const sheet = Sheet("Make your own", {
    onClose: () => {
      disposed = true;
      chatAbort.abort();
      cancelAnimationFrame(raf);
      preview?.dispose();
      mapView?.stop();
      worker.dispose();
    },
  });
  const body = sheet.body;
  body.classList.add("kv-sheet");

  // -- preview -----------------------------------------------------------------------
  const previewBox = document.createElement("div");
  previewBox.className = "kv-preview";
  const canvas = document.createElement("canvas");
  previewBox.append(canvas);

  // -- code ----------------------------------------------------------------------------
  const code = document.createElement("textarea");
  code.className = "kv-code";
  code.spellcheck = false;
  code.setAttribute("aria-label", "Effect code");
  code.value = draft.source;
  const diag = document.createElement("div");
  diag.className = "kv-diag";
  diag.setAttribute("role", "status");


  const keep = Button({ label: "Keep a copy on my phone", variant: "quiet", block: true, onClick: () => void keepCopy() });
  const note = document.createElement("p");
  note.className = "kv-note";
  note.textContent = "Your effect plays on the light while you're here. It's wiped from the light after you leave.";

  // -- AI ------------------------------------------------------------------------------
  const route = visitorAiRoute(isAiConfigured(), ctx.visitorAi);
  // With AI the prompt is the one primary action (its result plays by itself); "Run on the
  // light" is for code edits.
  const run = Button({ label: "Run on the light", variant: route === "none" ? "primary" : "quiet", block: true, onClick: () => void runOnLight() });
  const provider: AiProvider | undefined = route === "free" ? makeDemoProvider(DEMO_AI_ENDPOINT, { vision: true, maxTokens: 2500, timeoutMs: 60_000 }) : undefined;
  const chatAbort = new AbortController();
  const history: ChatMessage[] = [];
  const ai = document.createElement("section");
  ai.className = "kv-section";
  const aiHead = document.createElement("h3");
  aiHead.textContent = "Describe your effect";
  const chat = document.createElement("div");
  chat.className = "kv-chat";
  const ask = document.createElement("div");
  ask.className = "kv-ask";
  const askBox = document.createElement("textarea");
  askBox.placeholder = "Describe a look: slow purple waves, fireflies, a sunrise…";
  askBox.setAttribute("aria-label", "Describe your effect");
  const askBtn = Button({ label: "Make it", variant: "primary", block: true, onClick: () => void askAi() });
  ask.append(askBox, askBtn);
  ai.append(aiHead, chat, ask);
  ai.hidden = route === "none";

  // The prompt leads: a visitor describes a look; the code is there for the curious.
  const more = document.createElement("details");
  more.className = "kv-more";
  const moreHead = document.createElement("summary");
  moreHead.textContent = "Edit the code";
  more.append(moreHead, code);
  more.open = route === "none";

  body.append(previewBox, ai, diag, run, more, keep, note);

  // -- compile + preview ---------------------------------------------------------------
  let compileSeq = 0;
  let compileTimer = 0;
  let preview: FxPreview | null = null;
  let mapView: MapView | null = null;
  let previewFxb: Uint8Array | null = null;
  let map: OutputMap | null = null;
  let groups: LedGroupsDoc | undefined;
  let positions: Float32Array | null = null;
  let raf = 0;
  let startT = 0;
  let lastT = 0;
  let frame = 0;

  async function compile(): Promise<FxCompiled> {
    const seq = ++compileSeq;
    diag.dataset["kind"] = "";
    diag.textContent = "Compiling…";
    const r = await worker.compile(code.value);
    if (disposed || seq !== compileSeq) return r;
    if (!r.ok) {
      const d = r.diagnostics[0];
      diag.dataset["kind"] = "err";
      diag.textContent = r.compilerUnavailable !== undefined ? "Downloading the effect compiler…" : d ? `Line ${d.line}: ${d.msg}` : "It didn't compile.";
      return r;
    }
    diag.textContent = "Ready to run.";
    await swapPreview(r);
    return r;
  }
  const scheduleCompile = (): void => {
    window.clearTimeout(compileTimer);
    compileTimer = window.setTimeout(() => void compile(), 400);
  };
  code.addEventListener("input", () => {
    saveScratch(session(), { name: draft.name, source: code.value });
    scheduleCompile();
  });

  /** The effect's group queries answer as on the light. */
  function linkGroups(): void {
    const vm = preview;
    const m = map;
    if (vm && previewFxb && m) void linkLayoutGroups(vm, previewFxb, { map: m, groups }, () => preview === vm && map === m);
  }

  function loadMap(m: OutputMap, topo?: Topology, ledGroups?: LedGroupsDoc): void {
    map = m;
    groups = ledGroups;
    linkGroups();
    positions = new Float32Array(m.leds.length * 3);
    m.leds.forEach((l, i) => positions!.set(l.xyz, i * 3));
    try {
      if (!mapView) {
        mapView = new MapView(canvas, m);
        mapView.showStats = false;
        mapView.start();
      } else mapView.update(m);
      mapView.setLedColors(new Uint8Array(m.leds.length * 3));
    } catch {
      previewBox.hidden = true;
      return;
    }
    void (topo ? Promise.resolve(topo) : extractTopology(m).catch(() => undefined)).then((t) => {
      if (!disposed && map === m) preview?.setTopology(deriveLedTopology(m, t));
    });
    if (!raf) raf = requestAnimationFrame(tickPreview);
  }

  async function swapPreview(r: FxCompiled): Promise<void> {
    const next = await FxPreview.create(r.bytecode).catch(() => null);
    if (!next || disposed) {
      next?.dispose();
      return;
    }
    for (const u of r.uniforms) next.setUniform(u.slot, u.default);
    if (map) {
      const m = map;
      void extractTopology(m)
        .catch(() => undefined)
        .then((t) => {
          if (!disposed && preview === next) next.setTopology(deriveLedTopology(m, t));
        });
    }
    preview?.dispose();
    preview = next;
    previewFxb = r.bytecode;
    linkGroups();
    startT = performance.now();
    frame = 0;
  }

  function tickPreview(t: number): void {
    raf = requestAnimationFrame(tickPreview);
    const dt = lastT === 0 ? 16 : Math.min(100, t - lastT);
    lastT = t;
    if (!preview || !mapView || !map || !positions) return;
    preview.tick((t - startT) / 1000, dt / 1000, frame++, map.leds.length);
    mapView.setLedColors(preview.shadeAll(positions));
  }

  // The light's own layout when it shares one (in memory only: never saved to the phone),
  // else a stand-in grid.
  loadMap(generateFixture("grid", { count: 240, seed: 31, jitterFrac: 0.04 }));
  const c = appState.client;
  if (c?.isConnected && (c.welcome?.features ?? []).includes("stored_map")) {
    void Promise.race([deviceMaps.pull(c), new Promise<null>((r) => setTimeout(() => r(null), 8000))])
      .then((p) => {
        if (p && !disposed) loadMap(p.bundle.map, p.bundle.topology, p.bundle.groups);
      })
      .catch(() => undefined);
  }
  void compile();

  // -- actions -------------------------------------------------------------------------
  async function runOnLight(): Promise<void> {
    if (!ctx.connected()) {
      toast("Connect to the light first");
      return;
    }
    run.disabled = true;
    try {
      window.clearTimeout(compileTimer);
      const r = await compile();
      if (!r.ok) throw new Error(diag.textContent || "It didn't compile");
      await ctx.run(r.bytecode);
      toast("It's on the light");
    } catch (e) {
      toast(`Couldn't run it: ${e instanceof Error ? e.message : String(e)}`, { error: true });
    } finally {
      run.disabled = false;
    }
  }

  async function keepCopy(): Promise<void> {
    keep.disabled = true;
    try {
      await effectStore.create({ name: draft.name || "My effect", source: code.value, tags: ["kiosk"] });
      toast("Saved to your effects on this phone");
    } catch (e) {
      toast(`Couldn't save it: ${e instanceof Error ? e.message : String(e)}`, { error: true });
    } finally {
      keep.disabled = false;
    }
  }

  function say(who: "me" | "ai", text: string): void {
    const m = document.createElement("div");
    m.className = "kv-msg";
    m.dataset["who"] = who;
    m.textContent = text;
    chat.append(m);
    chat.scrollTop = chat.scrollHeight;
  }

  /** The AI's latest script compiled: play it once the turn ends. */
  let aiScriptOk = false;

  async function onSetScript(source: string): Promise<string> {
    code.value = source;
    saveScratch(session(), { name: draft.name, source });
    const r = await compile();
    aiScriptOk = r.ok;
    if (!r.ok) {
      const d = r.diagnostics[0];
      return `Compile failed${d ? ` at line ${d.line}: ${d.msg}` : ""}. Fix it and call set_script again.`;
    }
    const names = r.uniforms.map((u: FxUniform) => u.name).join(", ");
    return `OK: it compiled${names ? ` (controls: ${names})` : ""} and shows in the preview. It plays on the light when you finish.`;
  }

  async function askAi(): Promise<void> {
    const text = askBox.value.trim();
    if (!text || askBtn.disabled) return;
    askBox.value = "";
    say("me", text);
    askBtn.disabled = true;
    aiScriptOk = false;
    pushUserAsk(history, `${text}\n\nThe current effect:\n${code.value}`);
    try {
      const res = await runChatTurn(
        history,
        {
          onSetScript,
          onCapturePreview: async () => (provider ? captureDemoPreview(canvas) : canvas.toDataURL("image/png")),
          signal: chatAbort.signal,
        },
        undefined,
        VISITOR_SYSTEM,
        provider,
        { maxRounds: 4, finishAfterScript: (r) => r.startsWith("OK:") },
      );
      if (disposed) return;
      say("ai", res.text.trim() || "Done.");
      // What they asked for goes straight onto the light (wiped after the visit, D-717).
      if (aiScriptOk && ctx.connected()) await runOnLight();
    } catch (e) {
      if (disposed || chatAbort.signal.aborted) return;
      say("ai", isDemoAiBusy(e) ? DEMO_BUSY_MESSAGE : `That didn't work: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      askBtn.disabled = false;
    }
  }
}
