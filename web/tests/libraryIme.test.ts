import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { asFake, fire, installFakeDom, typeInto } from "./fakeDom";
import { openFolderPicker } from "../src/ui/screens/folders";
import { openLibraryTextEditor } from "../src/ui/screens/libraryTextEditor";

installFakeDom();

afterEach(() => {
  document.querySelectorAll(".k-sheet-layer").forEach((layer) => layer.remove());
});

test("a composing Enter cannot move a library item into a folder", () => {
  const folders: string[] = [];
  openFolderPicker({ current: "", existing: [], onPick: (folder) => folders.push(folder) });
  const input = asFake(document.querySelector(".folder-new input")!);
  typeInto(input, "作業部屋");

  fire(input, "keydown", { key: "Enter", isComposing: true });
  fire(input, "keydown", { key: "Enter", keyCode: 229 });
  assert.deepEqual(folders, []);

  fire(input, "keydown", { key: "Enter" });
  assert.deepEqual(folders, ["作業部屋"]);
});

test("the shared rename sheet waits for the committed name and saves it once", () => {
  const savedNames: string[] = [];
  openLibraryTextEditor("Rename", "Map name", "Sample map", async (name) => {
    savedNames.push(name);
  });
  const input = asFake(document.querySelector(".library-text-editor input")!);
  assert.notEqual(document.activeElement, input);
  typeInto(input, " ランプ ");

  fire(input, "keydown", { key: "Enter", isComposing: true });
  assert.deepEqual(savedNames, []);

  fire(input, "keydown", { key: "Enter" });
  fire(input, "keydown", { key: "Enter" });
  assert.deepEqual(savedNames, ["ランプ"]);
});
