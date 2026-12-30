/**
 * A screen loaded on demand (src/ui/app/openScreen.ts): it opens when its code
 * arrives; when that fails the tap is answered by a message whose way on is a
 * reload, never by silence.
 */

import "./moduleStubs";

import assert from "node:assert/strict";
import { test } from "node:test";

import { asFake, installFakeDom, textOf } from "./fakeDom";

installFakeDom();

import { openScreen } from "../src/ui/app/openScreen";

const dialogs = () => asFake(document.body).querySelectorAll(".k-confirm");
const failed = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module"));
const settle = () => new Promise((r) => setImmediate(r));

test("the screen opens once its code is there, without a message", async () => {
  const opened: string[] = [];
  await openScreen(() => Promise.resolve({ name: "firmware" }), (m) => opened.push(m.name));
  assert.deepEqual(opened, ["firmware"]);
  assert.equal(dialogs().length, 0);
});

for (const [label, reloads] of [["Reload the app", 1], ["Not now", 0]] as const) {
  test(`code that can't be loaded: a message, and "${label}"`, async () => {
    let reloaded = 0;
    let opened = 0;
    const done = openScreen(failed, () => opened++, () => reloaded++);
    await settle();
    const dialog = dialogs().at(-1)!;
    assert.equal(textOf(dialog.querySelector(".k-confirm-title")), "This screen couldn't be loaded");
    assert.match(textOf(dialog), /Connect to the internet, reload the app/);
    dialog.querySelectorAll("button").find((b) => textOf(b) === label)!.click();
    await done;
    assert.equal(reloaded, reloads);
    assert.equal(opened, 0);
  });
}

test("a screen that throws while opening is not reported as not loaded", async () => {
  const before = dialogs().length;
  await assert.rejects(
    openScreen(() => Promise.resolve({}), () => {
      throw new Error("bug in the screen");
    }),
    /bug in the screen/,
  );
  assert.equal(dialogs().length, before);
});
