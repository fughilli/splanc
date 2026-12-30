/**
 * The Capacitor runtime is initialized by importing the native seam.
 *
 * The native wrapper injects a partial global `Capacitor`; @capacitor/core's module
 * body completes it (adds `registerPlugin`). net/native.ts binds every native plugin
 * (the wss bridge the HITL driver and the app's device sockets use, BLE, StoreKit…)
 * through that global, so it must import @capacitor/core itself rather than rely on
 * some other startup module happening to: lazy routes once removed the only such
 * import (Acid Mode's voice) and every native plugin bind threw on iOS.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

test("importing the native seam installs Capacitor.registerPlugin", async () => {
  const capacitor = () => (globalThis as { Capacitor?: { registerPlugin?: unknown } }).Capacitor;
  assert.equal(capacitor(), undefined, "nothing else set it up first");
  const native = await import("../src/net/native");
  assert.equal(typeof capacitor()?.registerPlugin, "function");
  // In a plain browser/Node it stays the web runtime: not native, platform "web".
  assert.equal(native.isNativePlatform(), false);
  assert.equal(native.nativePlatform(), "web");
});
