/**
 * Device settings: the "Stored effects" section (firmware feature
 * "effect_store"; docs/design/effect-store.md). Lists the compiled effects kept
 * on the device; tapping one opens its own sheet, which plays it (loads it onto
 * deck A and makes it the running effect, which the device also resumes on
 * boot), then shows its uniforms as live controls, and deletes it.
 *
 * One primary action per screen: the list only opens an effect; the effect's
 * sheet has "Play on this device" as its primary and "Delete from device" in
 * the header.
 *
 * Effects get into the store from the effect editor's Device pane ("Save") or any
 * client sending submit_effect{store: true}: the device needn't have come from
 * this phone's library, so the controls come from the manifest the device
 * reports, not from a local source.
 */

import { Button, IconButton, Sheet, confirmDialog, toast } from "../kit";
import { UniformPanel } from "../../effects/editor/uniform-panel";
import {
  displayName,
  normalizeStoredEffects,
  storeErrorText,
  storeUsage,
  storedEffectDetail,
  uniformsFromManifest,
  type StoredEffectEntry,
  type StoredEffects,
} from "../../net/effectStore";
import type {
  EffectUniformsMessage,
  StoredEffectListMessage,
  UniformValueFlat,
} from "../../net/proto";
import { CONTROLS_UNAVAILABLE_TEXT } from "../../net/uniformsGate";
import { SocketClosedError } from "../../net/client";
import { isReplaced, type EffectProgress } from "../../net/effectLane";
import type { MeshStateInfo } from "../../net/mesh";
import { meshMemberName } from "../../store/meshSession";
import { progressWords } from "../effectProgress";
import { nodeLabel } from "./meshModel";
import { controlsFromSource } from "../../effects/controlsFromSource";
import { installStoredEffectsStyles } from "./storedEffects.css";

/** Over controls that come from this app's copy of the effect. */
const STARTING_VALUES_TEXT = "The lamp's firmware can't show the current values, so these are the starting ones.";

export interface StoredEffectsClient {
  readonly welcome?: { features?: string[] } | null;
  listStoredEffects(): Promise<StoredEffectListMessage>;
  loadStoredEffect(effectId: string, deck?: number, activate?: boolean): Promise<unknown>;
  deleteStoredEffect(effectId: string): Promise<StoredEffectListMessage>;
  getEffectUniforms(effectId?: string, deck?: number): Promise<EffectUniformsMessage>;
  waitForWelcome?(pred: () => boolean, timeoutMs: number): Promise<unknown>;
  /** A committed set (persisted on the device: the opened effect boots with it). */
  setUniforms(values: UniformValueFlat[], commit?: boolean, deck?: number): boolean;
  readonly live: { setUniform(slot: number, value: number[], deck?: number): void };
  /** How what was put on the lights is getting on (net/effectLane.ts). */
  onEffectProgress?(fn: (p: EffectProgress) => void): () => void;
  /** How many lamps it plays on, the connected one included. */
  readonly playLamps?: number;
  /** With the last mesh state read, for the other lamps' names. */
  readonly meshState?: MeshStateInfo | null;
}

/** Quiet time after the last control move before the values are committed. */
const COMMIT_AFTER_MS = 800;

/** How long the lamp may take to be back after a dropped connection. */
const RECONNECT_MS = 15_000;

/** Whether `e` is the running deck-A effect. */
const playing = (e: StoredEffectEntry): boolean => e.decks.includes(0);

export function StoredEffectsSection(client: StoredEffectsClient): HTMLElement {
  installStoredEffectsStyles();
  const el = document.createElement("div");
  el.className = "stored-effects";
  let store: StoredEffects | null = null;

  const render = (): void => {
    el.replaceChildren();
    const h = document.createElement("div");
    h.className = "device-detail-cap";
    h.textContent = "Stored effects";
    el.append(h);
    if (store === null) {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = "Reading…";
      el.append(p);
      return;
    }
    const usage = document.createElement("p");
    usage.className = "muted stored-effects-usage";
    usage.textContent =
      store.effects.length === 0
        ? "None yet. Open the effect editor’s Device pane and tap Save."
        : storeUsage(store);
    el.append(usage);
    const list = document.createElement("ul");
    list.className = "stored-effects-list";
    for (const e of store.effects) {
      const li = document.createElement("li");
      li.className = "stored-effects-row";
      li.dataset["effectId"] = e.effectId;
      // The whole row is the one control: it opens the effect's sheet.
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "stored-effects-open";
      btn.setAttribute("aria-label", `Open ${displayName(e)}`);
      const text = document.createElement("div");
      text.className = "stored-effects-text";
      const name = document.createElement("div");
      name.className = "stored-effects-name";
      name.textContent = displayName(e);
      const detail = document.createElement("div");
      detail.className = "muted stored-effects-detail";
      detail.textContent = storedEffectDetail(e);
      text.append(name, detail);
      btn.append(text);
      if (playing(e)) {
        const badge = document.createElement("span");
        badge.className = "stored-effects-badge";
        badge.textContent = "Playing";
        btn.append(badge);
      }
      btn.setAttribute("aria-haspopup", "dialog");
      btn.addEventListener("click", () => openSheet(e.effectId));
      li.append(btn);
      list.append(li);
    }
    el.append(list);
  };

  const refresh = async (): Promise<void> => {
    try {
      store = normalizeStoredEffects(await client.listStoredEffects());
    } catch (e) {
      toast(storeErrorText(e), { error: true });
    }
    render();
  };

  /** The effect's own sheet: play it, tune it, delete it. */
  const openSheet = (effectId: string): void => {
    const find = (): StoredEffectEntry | undefined => store?.effects.find((x) => x.effectId === effectId);
    const first = find();
    if (!first) return;
    let commitTimer: ReturnType<typeof setTimeout> | null = null;
    let busy = false;
    let controls = false;
    const lamps = (): number => client.playLamps ?? 1;
    /** How Play is getting on. */
    let progress: string | null = null;
    const unfollow = client.onEffectProgress?.((p) => {
      if (p.effectId !== effectId || p.deck !== 0) {
        // Something else took the lights.
        if (p.deck === 0 && p.phase === "sent" && progress !== null) {
          progress = null;
          controls = false;
          draw();
        }
        return;
      }
      if (p.phase === "failed" || p.phase === "replaced") progress = null;
      else {
        progress = progressWords(p, {
          effect: displayName(find() ?? { name: "", effectId }), lamp: "this device",
          nameOf: (n) => meshMemberName({ meshState: client.meshState ?? null }, n) ?? nodeLabel(n),
        });
      }
      draw();
    });
    /** A line in place of, or over, the controls. */
    let note = "";
    /** Only the controls moved here are known: save those, never the starting values. */
    let partial = false;
    const moved = new Set<number>();
    const toSave = (): UniformValueFlat[] => panel.values().filter((v) => !partial || moved.has(v.slot));
    const sheet = Sheet(displayName(first), {
      onClose: () => {
        unfollow?.();
        if (commitTimer !== null) {
          clearTimeout(commitTimer);
          commitTimer = null;
          client.setUniforms(toSave(), true);
        }
      },
    });
    sheet.body.classList.add("stored-effect-sheet");
    const deleteButton = IconButton("trash", {
      title: "Delete from device",
      className: "k-sheet-danger",
      onClick: () => void remove(),
    });
    sheet.actions.append(deleteButton);

    const panelHost = document.createElement("div");
    panelHost.className = "stored-effects-uniforms";
    const panel = new UniformPanel(panelHost, (slot, value) => {
      moved.add(slot);
      client.live.setUniform(slot, value);
      if (commitTimer !== null) clearTimeout(commitTimer);
      commitTimer = setTimeout(() => {
        commitTimer = null;
        client.setUniforms(toSave(), true);
      }, COMMIT_AFTER_MS);
    });

    const draw = (): void => {
      const e = find();
      sheet.body.replaceChildren();
      deleteButton.disabled = busy || !e;
      if (!e) return;
      sheet.subtitle.textContent = storedEffectDetail(e);
      const isPlaying = playing(e) && controls;
      // Who didn't take it has a line of its own, under the button.
      const [label, ...missed] = (progress ?? (isPlaying ? "Playing on this device" : lamps() > 1 ? `Play on all ${lamps()} lamps` : "Play on this device")).split(" · ");
      sheet.body.append(
        Button({
          label: label!,
          variant: isPlaying ? "quiet" : "primary",
          block: true,
          icon: "play",
          disabled: busy || isPlaying,
          onClick: () => void play(),
        }),
      );
      if (missed.length > 0) {
        const p = document.createElement("p");
        p.className = "muted stored-effect-note";
        p.setAttribute("role", "status");
        p.textContent = missed.join(" · ");
        sheet.body.append(p);
      }
      if (controls) {
        const cap = document.createElement("div");
        cap.className = "device-detail-cap stored-effect-controls-cap";
        cap.textContent = "Controls";
        sheet.body.append(cap);
        if (note) {
          const p = document.createElement("p");
          p.className = "muted stored-effect-note";
          p.textContent = note;
          sheet.body.append(p);
        }
        if (!note || partial) sheet.body.append(panelHost);
      }
    };

    const run = async (what: () => Promise<void>): Promise<void> => {
      if (busy) return;
      busy = true;
      draw();
      try {
        await what();
      } catch (e) {
        if (!isReplaced(e)) toast(storeErrorText(e), { error: true });
      } finally {
        busy = false;
        draw();
        render();
      }
    };

    /** Asking can end the connection on some firmware (net/uniformsGate.ts). The client learns
     * that from the second time on, so come back and ask again. */
    const readControls = async (): Promise<EffectUniformsMessage> => {
      for (let tries = 1; ; tries++) {
        try {
          return await client.getEffectUniforms();
        } catch (e) {
          if (!(e instanceof SocketClosedError) || tries >= 3 || !client.waitForWelcome) throw e;
          await client.waitForWelcome(() => true, RECONNECT_MS);
        }
      }
    };

    const play = (): Promise<void> =>
      run(async () => {
        await client.loadStoredEffect(effectId, 0, true);
        // The device now runs it: its manifest + live values drive the controls.
        const u = await readControls();
        const own = u.unavailable ? await controlsFromSource(u.effectId, u.unavailable.fxbBytes, client.welcome?.features ?? []) : null;
        partial = own !== null;
        moved.clear();
        note = u.unavailable ? (own ? STARTING_VALUES_TEXT : CONTROLS_UNAVAILABLE_TEXT) : "";
        panel.setManifest(own ?? uniformsFromManifest(u.manifest));
        panel.hydrate(u.current.map((x) => ({ slot: x.slot, value: x.value })));
        controls = true;
        store = normalizeStoredEffects(await client.listStoredEffects());
      });

    const remove = async (): Promise<void> => {
      const e = find();
      const ok = await confirmDialog({
        title: "Delete stored effect?",
        message: `Remove “${e ? displayName(e) : effectId}” from the device? What is playing keeps playing.`,
        confirmLabel: "Delete",
        danger: true,
      });
      if (!ok) return;
      await run(async () => {
        store = normalizeStoredEffects(await client.deleteStoredEffect(effectId));
      });
      if (!find()) sheet.close();
    };

    draw();
  };

  render();
  void refresh();
  return el;
}
