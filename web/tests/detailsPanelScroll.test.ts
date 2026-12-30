/**
 * A desktop details panel scrolls only its body (desktop.css), so the head with
 * Close never covers a row. The panel takes focus when it opens, and the browser
 * scrolls a focused element's ancestors, not its children: mountDetails hands the
 * scrolling keys to the body.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { asFake, fire, installFakeDom } from "./fakeDom";

installFakeDom();

import { mountDetails } from "../src/ui/kit/details";

function openPanel(height: number, scrollHeight: number) {
  const host = document.createElement("div");
  document.body.append(host);
  const panel = document.createElement("section");
  const head = document.createElement("header");
  const body = document.createElement("div");
  const button = document.createElement("button");
  body.append(button);
  panel.append(head, body, document.createElement("footer"));
  mountDetails(host, panel);
  const b = asFake(body);
  b.rect = { x: 0, y: 0, width: 300, height };
  b.scrollHeight = scrollHeight;
  return { panel: asFake(panel), body: b, button: asFake(button) };
}

test("the scrolling keys on the focused panel scroll its body", () => {
  const { panel, body } = openPanel(400, 1400);
  const e = fire(panel, "keydown", { key: "PageDown" });
  assert.equal(e.defaultPrevented, true);
  assert.equal(body.scrollTop, 340);
  fire(panel, "keydown", { key: "ArrowDown" });
  assert.equal(body.scrollTop, 380);
  fire(panel, "keydown", { key: "End" });
  assert.equal(body.scrollTop, 1000, "clamped to the bottom");
  fire(panel, "keydown", { key: " ", shiftKey: true });
  assert.equal(body.scrollTop, 660);
  fire(panel, "keydown", { key: "Home" });
  assert.equal(body.scrollTop, 0);
});

test("keys on a control inside, modified keys and a body that fits are left alone", () => {
  const { panel, body, button } = openPanel(400, 1400);
  const onButton = fire(button, "keydown", { key: " " });
  assert.equal(onButton.defaultPrevented, false, "Space presses the button");
  fire(panel, "keydown", { key: "End", ctrlKey: true });
  assert.equal(body.scrollTop, 0);

  const short = openPanel(400, 300);
  const e = fire(short.panel, "keydown", { key: "PageDown" });
  assert.equal(e.defaultPrevented, false);
  assert.equal(short.body.scrollTop, 0);
});
