/**
 * Tune sheet (docs/ux/oobe-review.md): tapping an effect on the Effects tab
 * plays it on the connected fixture and opens this sheet with its adjustments
 * (the effect's sliders and colours, with readable names). The code editor is
 * available from the Open or Edit action at the bottom of the sheet.
 *
 * Not connected: the sheet says so and offers "Connect a fixture" (the device
 * drawer). If a fixture connects while the sheet is open, the effect starts.
 */

import { linkGroupsBeforeSend, toastGroupWarnings } from "../../fx/groupSend";
import { Button, IconButton, Sheet, SheetField, confirmDialog, toast } from "../kit";
import { UniformPanel } from "../../effects/editor/uniform-panel";
import { deviceGate } from "../../effects/devicePerf";
import { friendlyUniformName } from "../../effects/quickPlay";
import { deviceEffects } from "../../store/deviceEffects";
import { deviceStore } from "../../store/deviceStore";
import { nowPlaying } from "../../store/nowPlaying";
import { effectStore, isBuiltinEffect, type StoredEffect } from "../../store/effectStore";
import type { FxCompiled } from "../../fx/preview";
import { appState } from "../app/state";
import { UploadUnansweredError, type LedMapperClient } from "../../net/client";
import { EffectNotPlayed, WAIT_MS } from "../../net/effectLane";
import { meshMemberName } from "../../store/meshSession";
import { progressWords } from "../effectProgress";
import { nodeLabel } from "./meshModel";
import { openDeviceSheet } from "./deviceSheet";
import { openFolderPicker } from "./folders";
import { installEffectsHomeStyles } from "./effectsHome.css";
import { openLibraryTextEditor } from "./libraryTextEditor";
import type { Router } from "../app/router";

// The effect compiler, wired by app/main.ts (the worker client is browser-only,
// so this module stays importable from the CJS unit-test build).
type Compile = (source: string) => Promise<FxCompiled>;
let compileFx: Compile | null = null;
export function setTuneCompiler(fn: Compile): void {
  compileFx = fn;
}

export function compileEffectForPlayback(source: string): Promise<FxCompiled> {
  return compileFx
    ? compileFx(source)
    : Promise.resolve({ ok: false, bytecode: new Uint8Array(), uniforms: [], diagnostics: [] });
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function fixtureName(): string {
  return appState.client?.welcome?.deviceName || deviceStore.active()?.label || "your fixture";
}

export function openEffectTune(router: Router, e: StoredEffect, onChange: () => Promise<void>): void {
  installEffectsHomeStyles();
  let disposed = false;
  const sheet = Sheet(e.name, {
    desktop: "details",
    onClose: () => {
      disposed = true;
      playback?.stop?.();
      unsub();
    },
  });
  sheet.body.classList.add("fxtune");

  sheet.subtitle.classList.add("sheet-status");
  sheet.subtitle.setAttribute("role", "status");
  const statusDot = document.createElement("span");
  statusDot.className = "device-dot";
  statusDot.setAttribute("aria-hidden", "true");
  const statusText = document.createElement("span");
  sheet.subtitle.append(statusDot, statusText);

  // The one primary action slot (Connect / Try again), empty while playing.
  const actionSlot = document.createElement("div");
  actionSlot.className = "fxtune-action";

  const adjust = document.createElement("section");
  adjust.className = "fxtune-adjust";
  const adjustHead = document.createElement("h3");
  adjustHead.className = "fxtune-heading";
  adjustHead.textContent = "Adjust";
  const host = document.createElement("div");
  host.className = "fxtune-controls";
  adjust.append(adjustHead, host);
  adjust.hidden = true;

  const panel = new UniformPanel(
    host,
    (slot, value) => {
      const c = appState.client;
      if (c?.isConnected) c.live.setUniform(slot, value);
    },
    {
      label: friendlyUniformName,
      empty: "This effect has nothing to adjust.",
      onCommit: () => {
        const c = appState.client;
        if (c?.isConnected) c.live.commit();
      },
    },
  );

  let shown = e;
  const builtin = isBuiltinEffect(e.id);
  sheet.actions.append(
    IconButton("edit", {
      title: "Rename effect",
      onClick: () => openLibraryTextEditor("Rename effect", "Effect name", shown.name, (name) =>
        updateDetails(effectStore.rename(e.id, name || "Untitled effect")),
      ),
    }),
    IconButton("duplicate", {
      title: "Duplicate effect",
      onClick: () => void effectStore.duplicate(e.id).then(async (copy) => {
        if (!copy) return;
        await onChange();
        toast("Effect duplicated");
      }).catch(() => toast("Couldn’t duplicate the effect", { error: true })),
    }),
    IconButton("trash", { title: "Delete effect", className: "k-sheet-danger", onClick: () => void remove() }),
  );
  const renderFields = (): void => {
    sheet.fields.replaceChildren(SheetField({
      label: "Folder",
      icon: "folder",
      value: shown.folder ?? "",
      emptyLabel: "Add folder",
      onClick: () => void effectStore.folders().then((existing) => {
        if (disposed) return;
        openFolderPicker({
          current: shown.folder ?? "",
          existing,
          onPick: (folder) => void updateDetails(effectStore.setFolder(e.id, folder))
            .catch(() => toast("Couldn’t move the effect", { error: true })),
        });
      }).catch(() => toast("Couldn’t load folders", { error: true })),
    }));
    if (!builtin) {
      sheet.fields.append(SheetField({
        label: "Tags",
        icon: "tag",
        value: shown.tags.map((tag) => `#${tag}`).join(" "),
        emptyLabel: "Add tags",
        onClick: () => openLibraryTextEditor("Edit tags", "Tags (space-separated)", shown.tags.join(" "), (tags) =>
          updateDetails(effectStore.setTags(e.id, tags.split(/\s+/))),
        ),
      }));
    }
  };
  async function updateDetails(save: Promise<void>): Promise<void> {
    await save;
    await onChange();
    const saved = await effectStore.get(e.id);
    if (!saved || disposed) return;
    shown = saved;
    sheet.title.textContent = shown.name;
    renderFields();
  }
  renderFields();
  async function remove(): Promise<void> {
    const ok = await confirmDialog({
      title: "Delete effect",
      message: `Delete “${shown.name}”? This cannot be undone.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    try {
      await effectStore.delete(e.id);
      deviceEffects.forgetEverywhere(e.id);
      sheet.close();
      await onChange();
      toast("Effect deleted");
    } catch {
      toast("Couldn’t delete the effect", { error: true });
    }
  }

  sheet.body.append(actionSlot, adjust);
  sheet.footer.append(Button({
    label: builtin ? "Open" : "Edit",
    icon: "code",
    block: true,
    onClick: () => {
      sheet.close();
      router.navigate(`/effects/edit/${e.id}`);
    },
  }));

  const setStatus = (kind: "connected" | "connecting" | "offline" | "error", text: string): void => {
    statusDot.dataset["state"] = kind;
    statusText.textContent = text;
  };

  let compiled: Promise<FxCompiled> | null = null;
  const compile = (): Promise<FxCompiled> => {
    return (compiled ??= compileEffectForPlayback(e.source).catch((error: unknown) => {
      compiled = null;
      throw error;
    }));
  };

  type Playback = { client: LedMapperClient; pending: boolean; played: boolean; at: number; stop?: () => void };
  let playback: Playback | undefined;
  /** The lamp went before the effect played on it. */
  let lost: Playback | undefined;

  async function play(attempt: Playback): Promise<void> {
    const c = attempt.client;
    const here = (): boolean => appState.client === c && c.isConnected;
    if (disposed || playback !== attempt || !here() || attempt.pending) return;
    // The tap counts from here: a newer one takes its place, closing the sheet doesn't.
    const choice = c.chooseEffect();
    const current = (): boolean => choice.current && here();
    const devId = deviceStore.activeId();
    attempt.pending = true;
    attempt.at = Date.now();
    actionSlot.replaceChildren();
    setStatus("connecting", `Starting on ${fixtureName()}…`);
    attempt.stop?.();
    attempt.stop = c.onEffectProgress((p) => {
      if (p.choice !== choice || disposed) return;
      const words = progressWords(p, {
        effect: shown.name, lamp: fixtureName(), nameOf: (n) => meshMemberName(c, n) ?? nodeLabel(n),
      });
      if (p.phase === "sent") setStatus((p.missed?.length ?? 0) > 0 ? "connecting" : "connected", words);
      else if (p.phase === "waiting" || p.phase === "starting") setStatus("connecting", words);
    });
    let playing: (() => void) | undefined;
    let lateAnswer: (() => void) | undefined;
    try {
      const r = await compile();
      if (!current()) return;
      if (!r.ok) {
        setStatus("error", "This effect has an error. Open it in the editor to fix it.");
        if (disposed) toast(`“${shown.name}” has an error`, { error: true });
        return;
      }
      panel.setManifest(r.uniforms);
      // LED groups: the fixture's group module goes first, so the load links frame 1.
      const groupWarns = await linkGroupsBeforeSend(c, r.bytecode);
      if (!current()) return;
      const loaded = (): void => {
        const values = panel.values();
        if (values.length > 0) c.setUniforms(values);
        deviceEffects.markSent(devId, e.id);
        nowPlaying.set(devId, e.id);
      };
      playing = (): void => {
        attempt.played = true;
        if (disposed) return;
        toastGroupWarnings(groupWarns);
        adjust.hidden = false;
      };
      lateAnswer = (): void => {
        // The lamp loaded it after all. A second try under way reports for itself.
        if (!current() || attempt.pending) return;
        actionSlot.replaceChildren();
        loaded();
        playing?.();
        setStatus("connected", `Playing on ${fixtureName()}`);
      };
      await c.submitEffect(e.id, r.bytecode, true, undefined, false, { choice, gate: deviceGate });
      if (!current()) return;
      loaded();
      playing();
    } catch (err) {
      if (!current()) return;
      if (disposed) {
        // Nobody sees this sheet any more.
        toast(`“${shown.name}”: ${msg(err)}`, { error: true });
        return;
      }
      const help: HTMLElement[] = [];
      if (err instanceof UploadUnansweredError) {
        // The lamp stayed silent: a short status, and what to do right above the button.
        setStatus("error", `No answer from ${fixtureName()}`);
        const p = document.createElement("p");
        p.className = "fxtune-help";
        p.textContent = err.message;
        help.push(p);
        void err.late.then(() => lateAnswer?.());
      } else if (err instanceof EffectNotPlayed) {
        setStatus("error", msg(err));
      } else {
        setStatus("error", `Couldn't start it on ${fixtureName()}: ${msg(err)}`);
      }
      actionSlot.replaceChildren(...help, Button({ label: "Try again", variant: "quiet", block: true, onClick: () => void play(attempt) }));
    } finally {
      attempt.pending = false;
      // Something else was chosen, here or on another screen.
      if (!choice.current && here() && !disposed && !attempt.played) {
        setStatus("offline", "Not playing");
        actionSlot.replaceChildren(Button({ label: "Play", variant: "quiet", block: true, onClick: () => void play(attempt) }));
      }
    }
  }

  function render(): void {
    if (disposed) return;
    const client = appState.client;
    if (client?.isConnected && appState.status.state === "connected") {
      if (playback?.client !== client) {
        adjust.hidden = true;
        const late = lost?.client === client && Date.now() - lost.at > WAIT_MS;
        lost = undefined;
        const next: Playback = { client, pending: false, played: false, at: Date.now() };
        playback = next;
        if (late) {
          // It's back long after the tap: nothing starts by itself then.
          setStatus("offline", "It didn't play: the connection was lost");
          actionSlot.replaceChildren(Button({ label: "Try again", variant: "quiet", block: true, onClick: () => void play(next) }));
          return;
        }
        void play(next);
      }
      return;
    }
    if (playback && !playback.played) lost = playback;
    playback?.stop?.();
    playback = undefined;
    adjust.hidden = true;
    if (appState.status.state === "connecting") {
      setStatus("connecting", `Connecting to ${fixtureName()}…`);
      actionSlot.replaceChildren();
      return;
    }
    setStatus("offline", "No fixture connected");
    actionSlot.replaceChildren(
      Button({
        label: "Connect a fixture",
        variant: "quiet",
        block: true,
        onClick: () => {
          sheet.close();
          openDeviceSheet();
        },
      }),
    );
  }

  const unsub = appState.subscribe(render);
  render();
}
