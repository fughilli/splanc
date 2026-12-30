import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { installFakeDom } from "./fakeDom";
import { mapStore, type StoredMapSummary } from "../src/store/mapStore";
import { effectStore, type StoredEffect } from "../src/store/effectStore";
import { migrateSampleMapNames, migrateSampleEffectNames, sampleMapCardTitle } from "../src/store/sampleNames";
installFakeDom();
test("name migration preserves custom names and edited tutorial source, and runs once", async () => {
  localStorage.clear();
  localStorage.setItem("ledmapper.sampleNames.effects.v1", "1");
  const renamed: string[] = [], written: StoredEffect[] = [];
  mock.method(mapStore, "list", async () => [
    { id: "deer", deviceMapId: "sample-maxa", name: "Sample: Maxa Art Car" },
    { id: "tree", deviceMapId: "sample-tenere", name: "My edited tree" },
  ] as StoredMapSummary[]);
  mock.method(mapStore, "get", async () => undefined);
  mock.method(mapStore, "rename", async (_id: string, name: string) => { renamed.push(name); });
  const existing = {
    source: "",
    tags: [],
    createdAt: "2026-10-02T00:00:00Z",
    updatedAt: "2026-10-02T00:00:00Z",
  };
  const effects: StoredEffect[] = [
    { ...existing, id: "builtin-comet", name: "Comet along the run" },
    { ...existing, id: "builtin-maxa-acid", name: "Resting Deer: spatial bands + topology flood" },
    { ...existing, id: "builtin-tenere-acid", name: "Tree of Tenere: spatial bands + topology flood", nameCustomized: true },
    {
      ...existing,
      id: "tutorial-maxa-acid",
      name: "Maxa: spatial bands + topology flood (tutorial)",
      source: "edited source",
      scene: { mapId: "sample-maxa", uniforms: {} },
    },
  ];
  mock.method(effectStore, "get", async (id: string) => effects.find((effect) => effect.id === id));
  mock.method(effectStore, "createWithId", async (record: StoredEffect) => { written.push(record); });
  try {
    await migrateSampleMapNames(); await migrateSampleEffectNames();
    await migrateSampleMapNames(); await migrateSampleEffectNames();
    assert.deepEqual(renamed, ["Sample: Resting Deer"]);
    assert.equal(sampleMapCardTitle("sample-maxa", renamed[0]!), "Resting Deer");
    assert.equal(sampleMapCardTitle("sample-tenere", "My edited tree"), "My edited tree");
    assert.deepEqual(written, [
      { ...effects[0], name: "Comet" },
      { ...effects[1], name: "Resting Deer" },
      { ...effects[3], name: "Resting Deer (tutorial)" },
    ]);
  } finally { mock.restoreAll(); localStorage.clear(); }
});
