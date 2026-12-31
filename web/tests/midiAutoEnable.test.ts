/**
 * When a screen may cause the browser's MIDI question (#2152): Show mode only
 * with a control mapped to it, Acid mode only with a named control. Real
 * manager and store; only the browser API and localStorage are fakes.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { type FakeDomHandle, installFakeDom } from "./fakeDom";

let dom: FakeDomHandle;
let manager: typeof import("../src/midi/manager");
let store: typeof import("../src/store/midiStore");
let auto: typeof import("../src/midi/autoEnable");

const KNOB = { device: "Nano", kind: "cc", channel: 0, number: 74 } as const;

let asked = 0;
let answer: "Allow" | "Block" = "Allow";
const input = { id: "in1", name: "Nano", state: "connected", onmidimessage: null as ((e: unknown) => void) | null };
const turnKnob = (value: number) =>
  input.onmidimessage?.({ data: new Uint8Array([0xb0, KNOB.number, value]), timeStamp: 0 });
const settled = () => new Promise((r) => setImmediate(r));

before(async () => {
  dom = installFakeDom();
  Object.defineProperty(globalThis.navigator, "requestMIDIAccess", {
    configurable: true,
    value: async () => {
      asked++;
      if (answer === "Block") throw new Error("NotAllowedError");
      return { inputs: new Map([[input.id, input]]), outputs: new Map(), onstatechange: null };
    },
  });
  manager = await import("../src/midi/manager");
  store = await import("../src/store/midiStore");
  auto = await import("../src/midi/autoEnable");
});
after(() => dom.uninstall());

beforeEach(() => {
  localStorage.clear();
  // The manager is shared by the whole app: back to "never asked".
  (manager.midiManager as unknown as { access: null }).access = null;
  input.onmidimessage = null;
  asked = 0;
  answer = "Allow";
});

test("without a mapping Show mode doesn't ask, and MIDI turned on later works at once", async () => {
  const got: number[] = [];
  const stop = auto.attachShowMidi((ev) => got.push(ev.control.number));
  await settled();
  assert.equal(asked, 0);
  assert.equal(await manager.midiManager.enable(), true); // the button in the MIDI map
  turnKnob(64);
  assert.deepEqual(got, [KNOB.number]);
  stop();
  turnKnob(65);
  assert.equal(got.length, 1);
});

test("with a mapping Show mode asks, and the controller works without another step", async () => {
  store.midiStore.setShowBinding("crossfade", KNOB);
  let got = 0;
  const stop = auto.attachShowMidi(() => got++);
  await settled();
  assert.equal(asked, 1);
  turnKnob(64);
  assert.equal(got, 1);
  stop();
});

test("a refusal leaves Show mode running, and MIDI can still be turned on later", async () => {
  store.midiStore.setShowBinding("crossfade", KNOB);
  answer = "Block";
  let got = 0;
  const stop = auto.attachShowMidi(() => got++);
  await settled();
  assert.equal(asked, 1);
  assert.equal(manager.midiManager.enabled, false);
  answer = "Allow";
  await manager.midiManager.enable();
  turnKnob(64);
  assert.equal(got, 1);
  stop();
});

test("a named control counts for effects, not for Show mode, and the other way round", () => {
  assert.equal(auto.hasNamedControls(), false);
  store.midiStore.assignSemantic(KNOB, "speed");
  assert.deepEqual([auto.hasNamedControls(), auto.hasShowMapping()], [true, false]);
  localStorage.clear();
  store.midiStore.setShowBinding("crossfade", KNOB);
  assert.deepEqual([auto.hasNamedControls(), auto.hasShowMapping()], [false, true]);
});

test("Acid mode's rule: asks only when it is mapped, and a refusal isn't an error", async () => {
  auto.enableIfMapped(auto.hasNamedControls());
  await settled();
  assert.equal(asked, 0);
  store.midiStore.assignSemantic(KNOB, "speed");
  answer = "Block";
  auto.enableIfMapped(auto.hasNamedControls());
  await settled();
  assert.equal(asked, 1);
  assert.equal(manager.midiManager.enabled, false);
});
