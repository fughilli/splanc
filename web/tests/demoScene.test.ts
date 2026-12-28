import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { installFakeDom } from "./fakeDom";
import { BLANK_EFFECT_SOURCE, effectStore, type StoredEffect } from "../src/store/effectStore";
import { mapStore, type StoredMapSummary } from "../src/store/mapStore";
import { prepareTutorialScene } from "../src/demo/tutorialScene";
import { seedBuiltinEffects, STARTERS } from "../src/store/seedEffects";
import { MAXA_DEMO_ID, MAXA_TUTORIAL_ID, MAXA_DEMO_SCENE } from "../src/demo/maxaScene";
import { SHOWCASE_SCENES } from "../src/demo/showcaseScenes";

installFakeDom();

test("tutorial creates an editable Maxa scene, restores a deleted fixture, and preserves subsequent edits", async () => {
  const effects = new Map<string, StoredEffect>();
  const maps: StoredMapSummary[] = [];
  let creates = 0;
  mock.method(effectStore, "get", async (id: string) => effects.get(id));
  mock.method(effectStore, "createWithId", async (effect: StoredEffect) => { effects.set(effect.id, effect); });
  mock.method(mapStore, "list", async () => maps);
  mock.method(mapStore, "create", async () => {
    creates++;
    maps.push({ id: "local-maxa", deviceMapId: "sample-maxa" } as StoredMapSummary);
    return "local-maxa";
  });
  try {
    await prepareTutorialScene();
    assert.equal(creates, 1);
    const effect = effects.get(MAXA_TUTORIAL_ID)!;
    assert.deepEqual(effect.scene, MAXA_DEMO_SCENE);
    effect.source = "user's next experiment";
    await prepareTutorialScene();
    assert.equal(creates, 1);
    assert.equal(effects.get(MAXA_TUTORIAL_ID)!.source, "user's next experiment");
  } finally { mock.restoreAll(); }
});

test("an installation with Maxa already seeded receives the other two scenes", async () => {
  localStorage.clear();
  localStorage.setItem("ledmapper.seededEffects.v6", "1");
  localStorage.setItem("ledmapper.seededEffects.maxa.v1", "1");
  const created: StoredEffect[] = [];
  mock.method(effectStore, "get", async () => undefined);
  mock.method(effectStore, "createWithId", async (effect: StoredEffect) => { created.push(effect); });
  try {
    await seedBuiltinEffects();
    assert.deepEqual(created.map(effect => effect.scene?.mapId), ["sample-tenere", "sample-primitive-obsession"]);
    assert.equal(SHOWCASE_SCENES[2]!.scene.uniforms.floodTint!.every(channel => channel === 0), true);
  } finally { mock.restoreAll(); localStorage.clear(); }
});

test("refreshing a starter's source preserves its custom display name", async () => {
  localStorage.clear();
  const id = "builtin-rainbow-sweep";
  const existing: StoredEffect = {
    id,
    name: "Stage rainbow",
    nameCustomized: true,
    source: "old source",
    tags: [],
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z",
  };
  const effects = new Map([[id, existing]]);
  mock.method(effectStore, "get", async (id: string) => effects.get(id));
  mock.method(effectStore, "createWithId", async (effect: StoredEffect) => { effects.set(effect.id, effect); });
  try {
    await seedBuiltinEffects();
    const saved = effects.get(id)!;
    assert.equal(saved.name, existing.name);
    assert.equal(saved.nameCustomized, true);
    assert.notEqual(saved.source, existing.source);
  } finally { mock.restoreAll(); localStorage.clear(); }
});

test("updating an install refreshes the built-ins it has and leaves the deleted ones out", async () => {
  localStorage.clear();
  for (const key of ["v6", "maxa.v1", "sample-tenere.v1", "sample-primitive-obsession.v1"]) {
    localStorage.setItem(`ledmapper.seededEffects.${key}`, "1");
  }
  const old = (id: string, scene?: StoredEffect["scene"]): StoredEffect =>
    ({ id, name: id, source: "old source", tags: [], createdAt: "2024-01-01T00:00:00Z", updatedAt: "2024-01-01T00:00:00Z", ...(scene ? { scene } : {}) });
  const scene = { ...MAXA_DEMO_SCENE, uniforms: { speed: [3] } };
  const effects = new Map([["builtin-comet", old("builtin-comet")], ["builtin-maxa-acid", old("builtin-maxa-acid", scene)]]);
  mock.method(effectStore, "get", async (id: string) => effects.get(id));
  mock.method(effectStore, "createWithId", async (effect: StoredEffect) => { effects.set(effect.id, effect); });
  try {
    await seedBuiltinEffects();
    assert.deepEqual([...effects.keys()], ["builtin-comet", "builtin-maxa-acid"]);
    for (const e of effects.values()) assert.notEqual(e.source, "old source");
    assert.deepEqual(effects.get("builtin-maxa-acid")!.scene, scene);
  } finally { mock.restoreAll(); localStorage.clear(); }
});

test("every built-in that moves keeps in step on a mesh", () => {
  for (const { id, source } of [...STARTERS, ...SHOWCASE_SCENES, { id: "blank", source: BLANK_EFFECT_SOURCE }]) {
    const code = source.replace(/\/\/.*/g, "");
    assert.ok(!/\btime\b|\bframe\b/.test(code), `${id}: reads a clock of its own`);
    if (!/void update/.test(code)) continue;
    const phases = [...code.matchAll(/phase_sync\((\w+),/g)].map((m) => m[1]);
    assert.ok(phases.length > 0, `${id}: no synced phase`);
    for (const ph of phases) assert.match(code, new RegExp(`shared state float ${ph};`), `${id}: ${ph}`);
  }
});

test("existing installs get the canned scene once, and deletion stays respected", async () => {
  localStorage.clear();
  localStorage.setItem("ledmapper.seededEffects.v6", "1");
  const effects = new Map<string, StoredEffect>();
  let creates = 0;
  mock.method(effectStore, "get", async (id: string) => effects.get(id));
  mock.method(effectStore, "createWithId", async (effect: StoredEffect) => {
    creates++; effects.set(effect.id, effect);
  });
  try {
    await seedBuiltinEffects();
    assert.equal(creates, 3);
    assert.deepEqual(effects.get(MAXA_DEMO_ID)!.scene, MAXA_DEMO_SCENE);
    effects.delete(MAXA_DEMO_ID);
    await seedBuiltinEffects();
    assert.equal(creates, 3);
  } finally { mock.restoreAll(); localStorage.clear(); }
});
