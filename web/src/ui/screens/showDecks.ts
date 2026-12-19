/**
 * Show mode's two deck previews: what the lamps show now (the live deck) and
 * the incoming deck, each rendered by the same firmware VM on the fixture's
 * real LED layout (EffectFixturePreview, the Effects tab's fixture stage).
 *
 * The incoming deck has an Adjust panel: its uniforms can be set while it has
 * no weight, and only its preview follows (effects/showStaging.ts keeps the
 * values in the app until the crossfade starts to show the deck). The live
 * deck's preview follows the device's own values (polled by showMode.ts).
 *
 * Phone: the two stack, live first. Desktop: side by side, A left, B right.
 */

import { UniformPanel } from "../../effects/editor/uniform-panel";
import { friendlyUniformName } from "../../effects/quickPlay";
import { deckWeight, liveDeck, type Deck, type StagedUniforms } from "../../effects/showStaging";
import type { FxCompiled, FxUniform } from "../../fx/preview";
import type { UniformValueFlat } from "../../net/proto";
import type { StoredEffect } from "../../store/effectStore";
import { Button } from "../kit";
import { EffectFixturePreview, type FixtureLayout } from "./effectFixturePreview";
import { installEffectsHomeStyles } from "./effectsHome.css";

export interface DeckView {
  /** The library effect on the deck (null: empty, or not in the library). */
  effect: StoredEffect | null;
  /** The deck's values on the device (the preview's base). */
  uniforms: readonly UniformValueFlat[];
  playing: boolean;
}

export interface ShowDecksState {
  crossfade: number;
  layout: FixtureLayout | null;
  decks: [DeckView, DeckView];
  staged: StagedUniforms;
}

interface Pane {
  deck: Deck;
  el: HTMLElement;
  role: HTMLElement;
  name: HTMLElement;
  preview: EffectFixturePreview;
  adjust: HTMLButtonElement;
  panelHost: HTMLElement;
  note: HTMLElement;
  empty: HTMLElement;
  panel: UniformPanel | null;
  /** The effect source the panel's manifest was compiled from. */
  panelSource: string | null;
  open: boolean;
  /** The uniforms last handed to the preview (a new array = re-apply). */
  shown: UniformValueFlat[];
}

/** Deck previews run the VM on the main thread: at most this many frames a
 * second each, so two of them leave a throttled phone's fader smooth. */
export const SHOW_PREVIEW_FPS = 12;

export class ShowDeckPreviews {
  readonly el = document.createElement("section");
  private readonly panes: [Pane, Pane];
  private state: ShowDecksState | null = null;
  private held = false;
  private manifests = new Map<string, Promise<FxUniform[]>>();

  constructor(
    private readonly compile: (source: string) => Promise<FxCompiled>,
    /** A uniform edit on `deck` (the screen stages it or sends it). */
    private readonly onEdit: (deck: Deck, slot: number, value: number[]) => void,
  ) {
    installEffectsHomeStyles();
    this.el.className = "show-previews";
    this.el.setAttribute("aria-label", "Deck previews");
    this.panes = [this.makePane(0), this.makePane(1)];
    this.el.append(this.panes[0].el, this.panes[1].el);
  }

  private makePane(deck: Deck): Pane {
    const el = document.createElement("div");
    el.className = "show-preview";
    el.dataset["deck"] = String(deck);
    const head = document.createElement("div");
    head.className = "show-preview-head";
    const letter = document.createElement("span");
    letter.className = "show-preview-deck";
    letter.textContent = deck === 0 ? "A" : "B";
    const role = document.createElement("span");
    role.className = "show-preview-role";
    const name = document.createElement("span");
    name.className = "show-preview-name";
    head.append(letter, role, name);
    const preview = new EffectFixturePreview({ maxFps: SHOW_PREVIEW_FPS });
    preview.el.classList.add("show-preview-stage");
    const panelHost = document.createElement("div");
    panelHost.className = "show-preview-panel";
    panelHost.hidden = true;
    const note = document.createElement("p");
    note.className = "show-preview-note";
    const empty = document.createElement("div");
    empty.className = "show-preview-empty";
    empty.textContent = "Cue an effect to preview it here";
    const pane: Pane = {
      deck, el, role, name, preview, panelHost, note, empty,
      adjust: Button({
        label: "Adjust before crossfading",
        icon: "settings",
        variant: "quiet",
        block: true,
        onClick: () => {
          pane.open = !pane.open;
          this.render();
        },
      }),
      panel: null,
      panelSource: null,
      open: false,
      shown: [],
    };
    pane.adjust.classList.add("show-preview-adjust");
    el.append(head, preview.el, empty, note, pane.adjust, panelHost);
    return pane;
  }

  /** Freeze both previews on their current frame (fader drag, fades): the
   * crossfade itself is on the lamps, and the main thread is the fader's. */
  hold(on: boolean): void {
    if (this.held === on) return;
    this.held = on;
    this.render();
  }

  update(state: ShowDecksState): void {
    this.state = state;
    this.render();
  }

  private render(): void {
    const s = this.state;
    if (!s) return;
    const live = liveDeck(s.crossfade);
    // Live first on a phone (the CSS orders by data-role); A | B on desktop.
    for (const pane of this.panes) {
      const view = s.decks[pane.deck];
      const isLive = pane.deck === live;
      const visible = deckWeight(pane.deck, s.crossfade) > 0;
      pane.el.dataset["role"] = isLive ? "live" : "incoming";
      pane.role.textContent = isLive ? "On the lamps" : visible ? "Mixing in" : "Incoming";
      pane.name.textContent = view.effect?.name ?? "Empty";
      pane.name.classList.toggle("show-preview-name--empty", !view.effect);
      pane.empty.hidden = !!view.effect;
      const effectId = view.effect?.id ?? null;
      const uniforms = s.staged.merged(pane.deck, effectId, view.uniforms);
      if (!sameValues(uniforms, pane.shown)) pane.shown = uniforms;
      pane.preview.update(view.effect, s.layout, view.playing && !!view.effect && !this.held, pane.shown, null);
      const canAdjust = !isLive && !!view.effect;
      pane.adjust.hidden = !canAdjust;
      pane.adjust.setAttribute("aria-expanded", String(canAdjust && pane.open));
      const label = pane.adjust.querySelector("span:last-child") ?? pane.adjust;
      label.textContent = pane.open ? "Done adjusting" : "Adjust before crossfading";
      pane.panelHost.hidden = !(canAdjust && pane.open);
      pane.note.hidden = !canAdjust;
      pane.note.textContent = !canAdjust ? "" : visible
        ? "This deck is on the lamps: changes apply now."
        : s.staged.pending(pane.deck)
          ? "Changes wait here and go out with the crossfade."
          : "Only this preview changes until you crossfade.";
      if (canAdjust && pane.open) void this.syncPanel(pane, view.effect!, uniforms);
    }
  }

  private manifest(source: string): Promise<FxUniform[]> {
    let m = this.manifests.get(source);
    if (!m) {
      m = this.compile(source).then((r) => (r.ok ? r.uniforms : []), () => []);
      this.manifests.set(source, m);
    }
    return m;
  }

  private async syncPanel(pane: Pane, effect: StoredEffect, values: UniformValueFlat[]): Promise<void> {
    if (pane.panel && pane.panelSource === effect.source) return; // edits drive it from here on
    const uniforms = await this.manifest(effect.source);
    if (this.state?.decks[pane.deck].effect?.source !== effect.source) return;
    pane.panelHost.replaceChildren();
    const host = document.createElement("div");
    pane.panelHost.append(host);
    pane.panel = new UniformPanel(host, (slot, value) => this.onEdit(pane.deck, slot, value), {
      label: friendlyUniformName,
      empty: "This effect has nothing to adjust.",
    });
    pane.panel.setManifest(uniforms);
    pane.panel.hydrate(values);
    pane.panelSource = effect.source;
  }

  dispose(): void {
    for (const pane of this.panes) pane.preview.dispose();
  }
}

function sameValues(a: readonly UniformValueFlat[], b: readonly UniformValueFlat[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.slot !== y.slot || x.value.length !== y.value.length) return false;
    for (let k = 0; k < x.value.length; k++) if (x.value[k] !== y.value[k]) return false;
  }
  return true;
}
