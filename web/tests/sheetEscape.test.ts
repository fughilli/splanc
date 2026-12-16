/**
 * Escape on a bottom sheet (src/ui/kit Sheet) closes it, unless the key belongs
 * to something else first: an IME composition, a handler that already took it
 * (defaultPrevented), a control that uses Escape itself (select, a non-empty
 * search field, an expanded combobox/autocomplete), or a popover open inside
 * the sheet (HelpTip), which closes alone.
 */

import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";

import { asFake, fire, installFakeDom } from "./fakeDom";

installFakeDom();

import { HelpTip, Sheet } from "../src/ui/kit";

afterEach(() => {
  document.querySelectorAll(".k-sheet-layer").forEach((layer) => layer.remove());
});

function openSheet(): { body: HTMLElement; closing: () => boolean } {
  const s = Sheet("Test");
  const layer = asFake(document.querySelector(".k-sheet-layer")!);
  return { body: s.body, closing: () => layer.classList.contains("k-sheet-layer--closing") };
}

function escapeOn(el: HTMLElement, init: Record<string, unknown> = {}): Event {
  return fire(asFake(el), "keydown", { key: "Escape", ...init });
}

test("Escape closes the sheet", () => {
  const { body, closing } = openSheet();
  const input = document.createElement("input");
  body.append(input);
  escapeOn(input);
  assert.equal(closing(), true);
});

test("a composing or already-handled Escape leaves the sheet open", () => {
  const { body, closing } = openSheet();
  const input = document.createElement("input");
  body.append(input);
  escapeOn(input, { isComposing: true });
  escapeOn(input, { keyCode: 229 });
  asFake(input).addEventListener("keydown", (e: Event) => e.preventDefault(), { once: true });
  escapeOn(input);
  assert.equal(closing(), false);
  escapeOn(input);
  assert.equal(closing(), true, "the next plain Escape still closes it");
});

test("controls that use Escape themselves keep it", () => {
  const { body, closing } = openSheet();
  const select = document.createElement("select");
  const search = document.createElement("input");
  search.type = "search";
  search.value = "lamp";
  const combo = document.createElement("div");
  combo.setAttribute("aria-expanded", "true");
  const comboInput = document.createElement("input");
  combo.append(comboInput);
  body.append(select, search, combo);

  escapeOn(select);
  escapeOn(search);
  escapeOn(comboInput);
  assert.equal(closing(), false);

  search.value = "";
  escapeOn(search);
  assert.equal(closing(), true, "an empty search field has nothing to clear");
});

test("Escape closes a help tip inside a sheet, not the sheet", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { body, closing } = openSheet();
    const tip = HelpTip({ body: "Help text" });
    body.append(tip.el);
    const trigger = tip.el.querySelector<HTMLElement>(".k-helptip-btn")!;
    fire(asFake(trigger), "click");
    mock.timers.tick(1);
    assert.equal(tip.el.classList.contains("k-helptip--open"), true);

    escapeOn(trigger);
    assert.equal(tip.el.classList.contains("k-helptip--open"), false);
    assert.equal(closing(), false);

    escapeOn(trigger);
    assert.equal(closing(), true);
  } finally {
    mock.timers.reset();
  }
});
