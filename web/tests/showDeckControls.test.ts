import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { FxUniform } from "../src/fx/preview";
import { type FakeDomHandle, fire, installFakeDom } from "./fakeDom";

let dom: FakeDomHandle;
let mod: typeof import("../src/ui/screens/showDeckControls");
before(async () => {
  dom = installFakeDom();
  mod = await import("../src/ui/screens/showDeckControls");
});
after(() => dom.uninstall());

const slider = (name: string, slot: number, value: number): FxUniform =>
  ({ name, slot, width: 1, ui: { kind: "slider", min: 0, max: 1, step: 0 }, default: [value] });
const later = () => performance.now() + 10_000;

test("a cue starts from the effect's defaults, also when the same effect is cued again", () => {
  const c = new mod.DeckControls(0, { onChange: () => {}, onCommit: () => {} });
  assert.ok(c.toggle.hidden, "nothing to adjust before a cue");
  const uniforms = [slider("speed", 0, 0.25)];
  c.load(uniforms);
  assert.equal(c.toggle.hidden, false);
  assert.ok(c.follow([{ slot: 0, value: [0.9] }], later()));
  assert.deepEqual(c.values(), [{ slot: 0, value: [0.9] }]);
  c.load(uniforms);
  assert.deepEqual(c.values(), [{ slot: 0, value: [0.25] }]);
  c.clear();
  assert.ok(c.toggle.hidden);
  c.dispose();
});

test("the lamp's values don't move a control in use, and a rounded one isn't a change", () => {
  const c = new mod.DeckControls(1, { onChange: () => {}, onCommit: () => {} });
  c.load([slider("speed", 0, 0.1)]);
  c.follow([{ slot: 0, value: [Math.fround(0.1)] }], later());
  assert.deepEqual(c.values(), [{ slot: 0, value: [0.1] }]);
  fire(c.el, "pointerdown");
  assert.equal(c.follow([{ slot: 0, value: [0.7] }], later()), false);
  fire(window, "pointerup");
  assert.equal(c.follow([{ slot: 0, value: [0.7] }], later()), true);
  assert.deepEqual(c.values(), [{ slot: 0, value: [0.7] }]);
  c.dispose();
});

test("the adjustments open and close for both decks together", () => {
  const decks: InstanceType<typeof mod.DeckControls>[] = [];
  for (const deck of [0, 1] as const) {
    decks.push(new mod.DeckControls(deck, { onChange: () => {}, onCommit: () => {}, onToggle: (open) => decks[1 - deck]!.setOpen(open) }));
  }
  for (const d of decks) {
    d.load([slider("speed", 0, 0.5)]);
    d.setOpen(false);
  }
  fire(decks[1]!.toggle, "click");
  assert.deepEqual(decks.map((d) => d.el.hidden), [false, false]);
  fire(decks[0]!.toggle, "click");
  assert.deepEqual(decks.map((d) => d.el.hidden), [true, true]);
  for (const d of decks) d.dispose();
});
