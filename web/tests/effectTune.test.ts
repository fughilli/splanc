import assert from "node:assert/strict";
import { test } from "node:test";
import { asFake, installFakeDom, textOf } from "./fakeDom";
import { flushAsync } from "./onDeviceFakes";
import type { LedMapperClient } from "../src/net/client";
import type { StoredEffect } from "../src/store/effectStore";
import type { Router } from "../src/ui/app/router";
import { appState } from "../src/ui/app/state";
import { openEffectTune, setTuneCompiler } from "../src/ui/screens/effectTune";

installFakeDom();

test("a new fixture gets the open effect even while the old fixture is finishing a send", async () => {
  const calls: string[] = [];
  let finishFirst!: () => void;
  const firstSend = new Promise<void>((resolve) => { finishFirst = resolve; });
  const connect = (name: string, sent: Promise<void>): void => {
    const client = {
      isConnected: true,
      welcome: { deviceName: name },
      submitEffect: () => { calls.push(name); return sent; },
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
