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
import { withDeviceLock } from "../../effects/devicePerf";
import { friendlyUniformName } from "../../effects/quickPlay";
import { deviceEffects } from "../../store/deviceEffects";
import { deviceStore } from "../../store/deviceStore";
import { nowPlaying } from "../../store/nowPlaying";
import { effectStore, isBuiltinEffect, type StoredEffect } from "../../store/effectStore";
import type { FxCompiled } from "../../fx/preview";
import { appState } from "../app/state";
import { UploadUnansweredError, type LedMapperClient } from "../../net/client";
import { meshPeers } from "../../net/mesh";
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

  let current = e;
  const builtin = isBuiltinEffect(e.id);
  sheet.actions.append(
    IconButton("edit", {
      title: "Rename effect",
      onClick: () => openLibraryTextEditor("Rename effect", "Effect name", current.name, (name) =>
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
      value: current.folder ?? "",
      emptyLabel: "Add folder",
      onClick: () => void effectStore.folders().then((existing) => {
        if (disposed) return;
        openFolderPicker({
          current: current.folder ?? "",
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
        value: current.tags.map((tag) => `#${tag}`).join(" "),
        emptyLabel: "Add tags",
        onClick: () => openLibraryTextEditor("Edit tags", "Tags (space-separated)", current.tags.join(" "), (tags) =>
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
    current = saved;
    sheet.title.textContent = current.name;
    renderFields();
  }
  renderFields();
  async function remove(): Promise<void> {
    const ok = await confirmDialog({
      title: "Delete effect",
      message: `Delete “${current.name}”? This cannot be undone.`,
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

  type Playback = { client: LedMapperClient; pending: boolean };
  let playback: Playback | undefined;

  async function play(attempt: Playback): Promise<void> {
    const c = attempt.client;
    const current = (): boolean => !disposed && playback === attempt && appState.client === c && c.isConnected;
    if (!current() || attempt.pending) return;
    const devId = deviceStore.activeId();
    attempt.pending = true;
    actionSlot.replaceChildren();
    setStatus("connecting", `Starting on ${fixtureName()}…`);
    let playing: (() => void) | undefined;
    let lateAnswer: (() => void) | undefined;
    try {
      const r = await compile();
      if (!current()) return;
      if (!r.ok) {
        setStatus("error", "This effect has an error. Open it in the editor to fix it.");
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
        toastGroupWarnings(groupWarns);
        adjust.hidden = false;
        // Whole-mesh control (mesh M6): every member switched with it.
        const peers = c.meshRelays ? meshPeers(c.meshState).length : 0;
        setStatus("connected", peers ? `Playing on ${fixtureName()} + ${peers} fixture${peers === 1 ? "" : "s"}` : `Playing on ${fixtureName()}`);
      };
      lateAnswer = (): void => {
        // The lamp loaded it after all. A second try under way reports for itself.
        if (!current() || attempt.pending) return;
        actionSlot.replaceChildren();
        loaded();
        playing?.();
      };
      await withDeviceLock(async () => {
        if (!current()) return;
        await c.submitEffect(e.id, r.bytecode, true);
        if (current()) loaded();
      });
      if (!current()) return;
      playing();
    } catch (err) {
      if (!current()) return;
      const help: HTMLElement[] = [];
      if (err instanceof UploadUnansweredError) {
        // The lamp stayed silent: a short status, and what to do right above the button.
        setStatus("error", `No answer from ${fixtureName()}`);
        const p = document.createElement("p");
        p.className = "fxtune-help";
        p.textContent = err.message;
        help.push(p);
        void err.late.then(() => lateAnswer?.());
      } else {
        setStatus("error", `Couldn't start it on ${fixtureName()}: ${msg(err)}`);
      }
      actionSlot.replaceChildren(...help, Button({ label: "Try again", variant: "quiet", block: true, onClick: () => void play(attempt) }));
    } finally {
      attempt.pending = false;
    }
  }

  function render(): void {
    if (disposed) return;
    const client = appState.client;
    if (client?.isConnected && appState.status.state === "connected") {
      if (playback?.client !== client) {
        adjust.hidden = true;
        playback = { client, pending: false };
        void play(playback);
      }
      return;
    }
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
