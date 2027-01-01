import assert from "node:assert/strict";
import { test } from "node:test";
import { asFake, installFakeDom, textOf } from "./fakeDom";
import { flushAsync } from "./onDeviceFakes";
import { UploadUnansweredError, type LedMapperClient } from "../src/net/client";
import type { ResultReadyMessage } from "@ledmapper/protocol";
import { EffectNotPlayed, type EffectProgress } from "../src/net/effectLane";
import type { StoredEffect } from "../src/store/effectStore";
import type { Router } from "../src/ui/app/router";
import { appState } from "../src/ui/app/state";
import { openEffectTune, setTuneCompiler } from "../src/ui/screens/effectTune";

installFakeDom();

/** A lamp's turns as the sheet sees them (net/effectLane.ts has its own test). */
function turns(send: () => Promise<unknown>, lamps: Partial<EffectProgress> = { lamps: 1, took: 1 }) {
  const subs = new Set<(p: EffectProgress) => void>();
  let chosen = { current: true, at: 0 };
  return {
    chooseEffect: () => {
      chosen.current = false;
      return (chosen = { current: true, at: 0 });
    },
    onEffectProgress: (fn: (p: EffectProgress) => void) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    submitEffect: async (effectId: string, _b: unknown, _a: unknown, _d: unknown, _h: unknown, play: { choice: EffectProgress["choice"] }) => {
      const tell = (p: Partial<EffectProgress>): void => {
        for (const fn of [...subs]) fn({ deck: 0, effectId, choice: play.choice, phase: "starting", lamps: 1, ...p });
      };
      tell({ lamps: lamps.lamps ?? 1 });
      await send();
      tell({ phase: "sent", ...lamps });
    },
  };
}

test("a new fixture gets the open effect even while the old fixture is finishing a send", async () => {
  const calls: string[] = [];
  let finishFirst!: () => void;
  const firstSend = new Promise<void>((resolve) => { finishFirst = resolve; });
  const connect = (name: string, sent: Promise<void>): void => {
    const client = {
      isConnected: true,
      welcome: { deviceName: name },
      ...turns(() => { calls.push(name); return sent; }),
      close: () => undefined,
    } as unknown as LedMapperClient;
    appState.setDemoConnection(client, { state: "connected", text: "connected", certUrl: null, error: null });
  };
  const example: StoredEffect = {
    id: "effect-a", name: "Test effect", source: "", tags: [], createdAt: "", updatedAt: "",
  };
  setTuneCompiler(async () => ({ ok: true, bytecode: new Uint8Array([1]), uniforms: [], diagnostics: [] }));
  const status = () => textOf(asFake(document.querySelector(".k-sheet [role=status]")));
  try {
    connect("First fixture", firstSend);
    openEffectTune({} as Router, example, async () => undefined);
    await flushAsync();
    assert.deepEqual(calls, ["First fixture"]);

    connect("Second fixture", Promise.resolve());
    assert.match(status(), /Starting on Second fixture/);
    finishFirst();
    await flushAsync();
    assert.deepEqual(calls, ["First fixture", "Second fixture"]);
    assert.match(status(), /Playing on Second fixture/);
  } finally {
    finishFirst();
    document.querySelector<HTMLButtonElement>('.k-sheet button[title="Close"]')?.click();
    appState.disconnect();
  }
});

test("a lamp that never answers: the sheet says what to do and offers another try", async () => {
  let sends = 0;
  const client = {
    isConnected: true,
    welcome: { deviceName: "Kitchen" },
    ...turns(() => (++sends === 1 ? Promise.reject(new UploadUnansweredError("result_ready", false)) : Promise.resolve())),
    close: () => undefined,
  } as unknown as LedMapperClient;
  const example: StoredEffect = {
    id: "effect-b", name: "Test effect", source: "", tags: [], createdAt: "", updatedAt: "",
  };
  setTuneCompiler(async () => ({ ok: true, bytecode: new Uint8Array([1]), uniforms: [], diagnostics: [] }));
  // The last one: the sheet of the test before may still be closing.
  const el = () => [...document.querySelectorAll<HTMLElement>(".k-sheet")].at(-1)!;
  const sheet = () => textOf(asFake(el()));
  try {
    appState.setDemoConnection(client, { state: "connected", text: "connected", certUrl: null, error: null });
    openEffectTune({} as Router, example, async () => undefined);
    await flushAsync();
    assert.match(sheet(), /No answer from Kitchen/);
    assert.match(sheet(), /Try again\. If that doesn't help, restart the lamp/);
    el().querySelector<HTMLButtonElement>(".fxtune-action button")!.click();
    await flushAsync();
    assert.equal(sends, 2);
    assert.match(sheet(), /Playing on Kitchen/);
    assert.doesNotMatch(sheet(), /No answer/);
  } finally {
    document.querySelector<HTMLButtonElement>('.k-sheet button[title="Close"]')?.click();
    appState.disconnect();
  }
});

test("a lamp that answers late: the sheet takes the failure back by itself", async () => {
  let answer!: (r: ResultReadyMessage) => void;
  const late = new Promise<ResultReadyMessage>((resolve) => (answer = resolve));
  const client = {
    isConnected: true,
    welcome: { deviceName: "Kitchen" },
    ...turns(() => Promise.reject(new UploadUnansweredError("result_ready", false, late))),
    close: () => undefined,
  } as unknown as LedMapperClient;
  const example: StoredEffect = {
    id: "effect-c", name: "Test effect", source: "", tags: [], createdAt: "", updatedAt: "",
  };
  setTuneCompiler(async () => ({ ok: true, bytecode: new Uint8Array([1]), uniforms: [], diagnostics: [] }));
  const el = () => [...document.querySelectorAll<HTMLElement>(".k-sheet")].at(-1)!;
  const sheet = () => textOf(asFake(el()));
  try {
    appState.setDemoConnection(client, { state: "connected", text: "connected", certUrl: null, error: null });
    openEffectTune({} as Router, example, async () => undefined);
    await flushAsync();
    assert.match(sheet(), /No answer from Kitchen/);
    answer({ type: "result_ready", mapId: "effect-c" } as ResultReadyMessage);
    await flushAsync();
    assert.match(sheet(), /Playing on Kitchen/);
    assert.doesNotMatch(sheet(), /No answer|Try again/);
  } finally {
    document.querySelector<HTMLButtonElement>('.k-sheet button[title="Close"]')?.click();
    appState.disconnect();
  }
});

test("a mesh: the sheet says how many lamps play it, and that one hasn't answered", async () => {
  let refuse = false;
  const client = {
    isConnected: true,
    welcome: { deviceName: "Shelf" },
    meshState: null,
    ...turns(() => (refuse ? Promise.reject(new EffectNotPlayed()) : Promise.resolve()), { lamps: 3, took: 2, missed: [{ node: 0xabc, answered: false }] }),
    close: () => undefined,
  } as unknown as LedMapperClient;
  const example: StoredEffect = { id: "effect-d", name: "Pulse", source: "", tags: [], createdAt: "", updatedAt: "" };
  setTuneCompiler(async () => ({ ok: true, bytecode: new Uint8Array([1]), uniforms: [], diagnostics: [] }));
  const el = () => [...document.querySelectorAll<HTMLElement>(".k-sheet")].at(-1)!;
  const sheet = () => textOf(asFake(el()));
  try {
    appState.setDemoConnection(client, { state: "connected", text: "connected", certUrl: null, error: null });
    openEffectTune({} as Router, example, async () => undefined);
    await flushAsync();
    assert.match(sheet(), /Playing on 2 of 3 lamps so far · .+ hasn't answered yet/);
    document.querySelector<HTMLButtonElement>('.k-sheet button[title="Close"]')?.click();
    refuse = true;
    openEffectTune({} as Router, example, async () => undefined);
    await flushAsync();
    assert.match(sheet(), /It didn't play/);
    assert.match(sheet(), /Try again/);
  } finally {
    document.querySelector<HTMLButtonElement>('.k-sheet button[title="Close"]')?.click();
    appState.disconnect();
  }
});
