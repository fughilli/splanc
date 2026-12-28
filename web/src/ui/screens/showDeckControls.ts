/**
 * A deck's adjustments in Show mode: the sliders and colours of the effect on it. A move
 * goes to the deck at once, whether or not the crossfader shows it, so the incoming look
 * can be set up in the previews first. The panel follows the lamp too (another phone, a
 * keypoint, the agent), except while it is being used here.
 */

import type { FxUniform } from "../../fx/preview";
import { UniformPanel } from "../../effects/editor/uniform-panel";
import { friendlyUniformName } from "../../effects/quickPlay";
import { reassembleUniformValues } from "../../net/uniformWire";
import type { UniformValueFlat } from "../../net/proto";
import { Button } from "../kit";

/** How long after a move here the lamp may still report the value before it. */
export const FOLLOW_AFTER_MS = 1500;
/** Below this width one deck's adjustments show at a time, and they start folded away. */
const ROOMY_PX = 700;

const openKey = (deck: number): string => `splanc.show-adjust.${deck}`;

function startsOpen(deck: number): boolean {
  try {
    const saved = localStorage.getItem(openKey(deck));
    if (saved !== null) return saved === "true";
  } catch { /* Storage can be unavailable in a private context. */ }
  return globalThis.innerWidth >= ROOMY_PX;
}

export interface DeckControlsOpts {
  onChange: (slot: number, value: number[]) => void;
  /** The end of a gesture. */
  onCommit: () => void;
  /** The adjustments were opened here. */
  onOpen?: () => void;
}

export class DeckControls {
  readonly el = document.createElement("div");
  /** Shows and hides `el`. */
  readonly toggle: HTMLButtonElement;
  private readonly panel: UniformPanel;
  private uniforms: FxUniform[] = [];
  private open: boolean;
  private loaded = false;
  /** Something plays on the deck, so it may have keypoints even with nothing to adjust. */
  private playing = false;
  private readonly host = document.createElement("div");
  private held = false;
  private movedAt = -Infinity;
  private readonly release = (): void => { this.held = false; };

  constructor(private readonly deck: 0 | 1, opts: DeckControlsOpts) {
    const name = `Adjust Deck ${deck === 0 ? "A" : "B"}`;
    this.open = startsOpen(deck);
    this.el.className = "show-adjust";
    this.el.id = `show-adjust-${deck}`;
    this.el.dataset["deck"] = String(deck);
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-label", name);
    this.el.append(this.host);
    this.panel = new UniformPanel(this.host, (slot, value) => {
      this.movedAt = performance.now();
      opts.onChange(slot, value);
    }, { label: friendlyUniformName, empty: "This effect has nothing to adjust.", onCommit: () => opts.onCommit() });
    this.el.addEventListener("pointerdown", () => { this.held = true; });
    window.addEventListener("pointerup", this.release, true);
    window.addEventListener("pointercancel", this.release, true);
    this.toggle = Button({
      label: "Adjust",
      icon: "show-mode",
      variant: "quiet",
      onClick: () => {
        this.open = !this.open;
        try {
          localStorage.setItem(openKey(deck), String(this.open));
        } catch { /* Storage can be unavailable in a private context. */ }
        this.sync();
        if (this.open) opts.onOpen?.();
      },
    });
    this.toggle.classList.add("show-adjust-toggle");
    this.toggle.setAttribute("aria-label", name);
    this.toggle.setAttribute("aria-controls", this.el.id);
    this.sync();
  }

  /** The deck has a (newly cued) effect: its adjustments, at their defaults. */
  load(uniforms: FxUniform[]): void {
    this.uniforms = uniforms;
    this.loaded = true;
    this.movedAt = -Infinity;
    this.panel.setManifest([]); // or it would keep the last run's values
    this.panel.setManifest(uniforms);
    this.sync();
  }

  get isOpen(): boolean {
    return this.open;
  }

  /** Hide the adjustments to make room, without remembering that as the choice. */
  fold(): void {
    this.open = false;
    this.sync();
  }

  /** Back to the remembered choice. */
  restore(): void {
    this.open = startsOpen(this.deck);
    this.sync();
  }

  /** Nothing to adjust: no effect, or (`playing`) one whose program isn't here. */
  clear(playing = false): void {
    this.playing = playing;
    this.uniforms = [];
    this.loaded = false;
    this.panel.setManifest([]);
    this.sync();
  }

  values(): UniformValueFlat[] {
    return this.panel.values();
  }

  /** Take over the lamp's values, asked for at `asked`. False if they were left alone
   * because the panel is in use, or was just before the lamp was asked. */
  follow(values: readonly UniformValueFlat[], asked: number): boolean {
    if (this.held || asked - this.movedAt < FOLLOW_AFTER_MS) return false;
    const now = new Map(this.panel.values().map((v) => [v.slot, v.value]));
    for (const { slot, value } of reassembleUniformValues(values, this.uniforms)) {
      const shown = now.get(slot);
      // The lamp keeps 32-bit floats, so an unchanged value comes back a little off.
      if (shown && value.every((x, i) => Math.abs(x - (shown[i] ?? NaN)) <= 1e-5 * Math.max(1, Math.abs(x)))) continue;
      this.panel.setLive(slot, value);
    }
    return true;
  }

  dispose(): void {
    window.removeEventListener("pointerup", this.release, true);
    window.removeEventListener("pointercancel", this.release, true);
  }

  private sync(): void {
    const any = this.loaded || this.playing;
    this.host.hidden = !this.loaded;
    this.toggle.hidden = !any;
    this.toggle.setAttribute("aria-expanded", String(this.open));
    this.el.hidden = !any || !this.open;
  }
}
