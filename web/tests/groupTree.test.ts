/**
 * The group outline (src/geom/groupTree.ts) behind the agent's fixture summary and
 * get_groups' tree_text, and the web AI prompt's FIXTURE GROUPS block
 * (src/effects/ai/system-prompt.ts; docs/design/led-groups.md §6).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { buildSystemPrompt, compactChildNames, fixtureGroupsBlock, SYSTEM_PROMPT } from "../src/effects/ai/system-prompt";
import { groupTreeLines, groupTreeText } from "../src/geom/groupTree";
import type { LedGroupsDoc } from "../src/geom/ledGroups";

const RADIOLARIAN: LedGroupsDoc = {
  mapId: "m",
  groups: [
    ...Array.from({ length: 6 }, (_, i) => ({ path: `core.face${i + 1}`, ranges: [i * 10, 10] })),
    ...Array.from({ length: 12 }, (_, i) => ({ path: `tips.tip${i + 1}`, ranges: [60 + i * 5, 5] })),
    { path: "ring", ranges: [0, 4] },
  ],
};

test("groupTreeLines: top-level groups (in first-listed order) with child names and member counts", () => {
  assert.deepEqual(groupTreeLines(RADIOLARIAN, 120), [
    { path: "core", leds: 60, children: ["face1", "face2", "face3", "face4", "face5", "face6"] },
    { path: "tips", leds: 60, children: Array.from({ length: 12 }, (_, i) => `tip${i + 1}`) },
    { path: "ring", leds: 4, children: [] },
  ]);
  assert.deepEqual(groupTreeLines(null, 10), []);
});

test("groupTreeText: an indented outline with counts", () => {
  const t = groupTreeText(RADIOLARIAN, 120).split("\n");
  assert.equal(t[0], "core (60 LEDs)");
  assert.equal(t[1], "  face1 (10 LEDs)");
  assert.ok(t.includes("ring (4 LEDs)"));
  assert.equal(groupTreeText({ mapId: "m", groups: [] }, 10), "(no groups)");
  assert.match(groupTreeText(RADIOLARIAN, 120, 3), /… \d+ more$/);
});

test("the AI prompt's FIXTURE GROUPS block compacts numbered children and is appended last", () => {
  assert.equal(compactChildNames(["face1", "face2", "face3", "face4"]), "face1..face4");
  assert.equal(compactChildNames(["a1", "a2", "b"]), "a1, a2, b");
  const block = fixtureGroupsBlock(groupTreeLines(RADIOLARIAN, 120));
  assert.equal(
    block,
    'FIXTURE GROUPS (use in_group("p"), group_index("p"), group_count("p"), group_t("p"), group_child_t("p")):\n' +
      "  core (60 LEDs): face1..face6\n  tips (60 LEDs): tip1..tip12\n  ring (4 LEDs)",
  );
  assert.equal(fixtureGroupsBlock([]), "");
  const p = buildSystemPrompt({ fixture: { groups: groupTreeLines(RADIOLARIAN, 120) } });
  assert.ok(p.startsWith(SYSTEM_PROMPT), "the cached prefix is unchanged");
  assert.ok(p.endsWith(block));
  assert.equal(buildSystemPrompt({}), SYSTEM_PROMPT);
});
