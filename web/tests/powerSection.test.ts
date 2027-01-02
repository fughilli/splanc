/**
 * The lamp's power card: a lamp says when it starts to turn on or off, but not always when it is
 * done, so the card asks then. The real card against a scripted lamp.
 */

import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { installFakeDom, textOf } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_800_000_000_000 });
after(() => mock.timers.reset());

import { POWER_PHASE_OFF, POWER_PHASE_TURNING_OFF, type PowerState } from "../src/net/proto";
import { PowerSection, type PowerSectionClient } from "../src/ui/screens/powerSection";

const state = (phase: number, seq: number): PowerState =>
  ({ on: false, phase, seq, onTransition: { durationMs: 0 }, offTransition: { durationMs: 2000 } }) as unknown as PowerState;

async function advance(ms: number): Promise<void> {
  mock.timers.tick(ms);
  for (let i = 0; i < 10; i++) await new Promise<void>((r) => setImmediate(r));
}

test("turning off ends at Off, also when the lamp doesn't say so", async () => {
  let now = state(POWER_PHASE_TURNING_OFF, 2);
  let asked = 0;
  let fails = false;
  const client: PowerSectionClient = {
    getPower: async () => {
      asked++;
      if (fails) throw new Error("timed out");
      return now;
    },
    setPower: async () => now,
    onPowerState: () => () => undefined,
  };
  const el = PowerSection(client, { onTransitions: () => undefined, onSensors: () => undefined });
  (dom.document.body as unknown as { append(n: unknown): void }).append(el);
  await advance(0);
  const text = (): string => textOf(el as never);
  assert.match(text(), /Turning off…/);
  await advance(1900);
  assert.equal(asked, 1, "not before its transition is over");
  fails = true;
  now = state(POWER_PHASE_OFF, 2);
  await advance(500);
  assert.equal(asked, 2);
  assert.match(text(), /Turning off…/);
  fails = false;
  await advance(2400);
  assert.match(text(), /Off/);
  assert.doesNotMatch(text(), /Turning/);
  await advance(60_000);
  assert.equal(asked, 3, "settled: no more questions");
  el.remove();
});
