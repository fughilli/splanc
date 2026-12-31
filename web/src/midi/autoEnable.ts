/**
 * Turning MIDI on without being asked. The browser's question ("control and
 * reprogram your MIDI devices") makes no sense to someone without a controller,
 * so a screen may only cause it when a mapping for that screen is stored, that
 * is, when the user has set up a controller before. Everyone else turns MIDI on
 * with a button in the MIDI settings.
 */

import { midiStore } from "../store/midiStore";
import { midiManager, type MidiControlEvent } from "./manager";

/** A control is bound to at least one Show mode action. */
export function hasShowMapping(): boolean {
  return Object.keys(midiStore.showBindings()).length > 0;
}

/** A control has a name. Effects bind their uniforms to names, so without one
 * no controller can drive an effect. */
export function hasNamedControls(): boolean {
  return midiStore.semantics().length > 0;
}

/** Turn MIDI on if `mapped`. A refusal is fine: the screen works without it. */
export function enableIfMapped(mapped: boolean): void {
  if (mapped) void midiManager.enable();
}

/** Show mode's hardware input, until the returned function is called. It listens
 * even while MIDI is off, so turning it on in the MIDI map works right away. */
export function attachShowMidi(dispatch: (ev: MidiControlEvent) => void): () => void {
  enableIfMapped(hasShowMapping());
  return midiManager.onControl(dispatch);
}
