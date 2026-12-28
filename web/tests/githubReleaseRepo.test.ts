/** GitHub-releases firmware source — parsing the releases API into a picker index. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersionsDesc, offeredIndex, p4PackageAsset, proxiedAssetUrl, releasesToFirmwareIndex } from "../src/flash/githubReleaseRepo";

function asset(name: string) {
  return { name, browser_download_url: `https://example.test/${name}` };
}

// Two releases (newest first, as the API returns them), with the old-layout bundles
// releases carried up to 1.19.x and an unrelated asset: both must be ignored.
const SHA_120 = "0123456789abcdef0123456789abcdef01234567";
const RELEASES = [
  {
    tag_name: "firmware-v1.12.0",
    draft: false,
    target_commitish: SHA_120, // release.yaml pins this to the tagged commit
    assets: [
      asset("esp32c6-netstack-1.12.0.tar"),
      asset("esp32c6-netstack-1.12.0.ota"),
      asset("esp32c6-ota-1.12.0.tar"),
      asset("checksums.txt"),
    ],
  },
  {
    tag_name: "firmware-v1.11.0",
    draft: false,
    target_commitish: "main", // no pinned SHA → commit omitted
    assets: [asset("esp32c6-ota-1.11.0.tar"), asset("esp32c6-netstack-1.11.0.tar")],
  },
  // Before the updater existed: nothing to offer.
  { tag_name: "firmware-v1.1.0", draft: false, assets: [asset("esp32c6-vendor-1.1.0.tar"), asset("esp32c6-netstack-1.1.0.tar")] },
];

test("one entry per release × board, newest first; other flash layouts are never offered", () => {
  const idx = releasesToFirmwareIndex(RELEASES)!;
  assert.deepEqual(
    idx.entries.map((e) => e.id),
    ["firmware-v1.12.0::ota", "firmware-v1.11.0::ota"],
  );
  const e = idx.entries[0]!;
  assert.equal(e.chip, "esp32c6");
  assert.equal(e.family, "esp");
  assert.equal(e.manifest, "flash.json");
  assert.equal(e.tarUrl, "https://example.test/esp32c6-ota-1.12.0.tar");
  // Version = tag minus the component prefix; commit = the pinned 40-hex SHA.
  assert.equal(e.version, "1.12.0");
  assert.equal(e.commit, SHA_120);
  assert.equal(idx.entries[1]!.commit, undefined); // "main" is not a full SHA → omitted
});

test("the picker names version and board, no flash layout", () => {
  const idx = releasesToFirmwareIndex(RELEASES)!;
  assert.equal(idx.entries[0]!.label, "1.12.0 for ESP32-C6");
  for (const e of idx.entries) assert.doesNotMatch(e.label, /netstack|loader|layout|vendor/i);
});

test("a release list an older app cached loses its old-layout entries and names", () => {
  const old = (id: string, label: string, chip = "esp32c6") => ({
    id, label, chip, family: "esp" as const, manifest: "flash.json", tarUrl: "https://example.test/x.tar", version: "1.19.5",
  });
  const cached = {
    revision: null,
    builtAt: null,
    entries: [
      old("firmware-v1.19.5::ota", "Netstack + OTA loader — firmware-v1.19.5"),
      old("firmware-v1.19.5::netstack", "Heapless netstack (legacy layout) — firmware-v1.19.5"),
      old("firmware-v1.19.5::player", "ESP32-P4 player (+ C6 front end) — firmware-v1.19.5", "esp32p4"),
    ],
  };
  assert.deepEqual(
    offeredIndex(cached)!.entries.map((e) => [e.id, e.label]),
    [
      ["firmware-v1.19.5::ota", "1.19.5 for ESP32-C6"],
      ["firmware-v1.19.5::player", "1.19.5 for ESP32-P4"],
    ],
  );
  assert.equal(offeredIndex({ ...cached, entries: [cached.entries[1]!] }), null);
  assert.equal(offeredIndex(null), null);
});

test("proxiedAssetUrl routes an asset URL through the CORS proxy, encoded", () => {
  const raw = "https://github.com/fughilli/splanc/releases/download/firmware-v1.0.0/esp32c6-vendor-1.0.0.tar";
  const p = proxiedAssetUrl(raw);
  assert.ok(p.startsWith("https://splanc.pages.dev/gh-asset?url="));
  // The original URL must be percent-encoded so its :/ don't corrupt our query.
  assert.ok(p.includes(encodeURIComponent(raw)));
  assert.equal(new URL(p).searchParams.get("url"), raw);
});

test("entry ids are unique across releases and boards", () => {
  const idx = releasesToFirmwareIndex(RELEASES)!;
  assert.equal(new Set(idx.entries.map((e) => e.id)).size, idx.entries.length);
});

test("releases with no firmware assets, drafts, and non-arrays degrade to null", () => {
  assert.equal(releasesToFirmwareIndex([]), null);
  assert.equal(releasesToFirmwareIndex([{ tag_name: "app-v1.0.0", draft: false, assets: [asset("site.tar.gz")] }]), null);
  assert.equal(
    releasesToFirmwareIndex([{ tag_name: "firmware-v9", draft: true, assets: [asset("esp32c6-ota-9.tar")] }]),
    null,
  );
  assert.equal(releasesToFirmwareIndex({ not: "an array" }), null);
  assert.equal(releasesToFirmwareIndex(null), null);
});

test("versions sort numerically, newest first, whatever order the API returns", () => {
  // The API orders by creation date; a re-published or back-ported release can land
  // anywhere. 1.10.0 must sort above 1.9.0 (plain string order puts it below).
  const rel = (v: string) => ({ tag_name: `firmware-v${v}`, draft: false, assets: [asset(`esp32c6-ota-${v}.tar`)] });
  const idx = releasesToFirmwareIndex([rel("1.9.0"), rel("1.10.0"), rel("1.8.2"), rel("1.10.1-rc1"), rel("1.10.1")]);
  assert.deepEqual(
    idx!.entries.map((e) => e.version),
    ["1.10.1", "1.10.1-rc1", "1.10.0", "1.9.0", "1.8.2"],
  );
});

test("compareVersionsDesc: numeric parts, missing parts as zero, pre-releases below releases", () => {
  const sorted = ["1.9", "1.10.0", "1.9.10", "1.9.9", "2.0.0-rc2", "2.0.0-rc10", "2.0.0", "dev"].sort(compareVersionsDesc);
  assert.deepEqual(sorted, ["2.0.0", "2.0.0-rc10", "2.0.0-rc2", "1.10.0", "1.9.10", "1.9.9", "1.9", "dev"]);
  assert.equal(compareVersionsDesc("1.10", "1.10.0"), 0);
});

test("the ESP32-P4 player bundle is listed as its own chip, after the C6 image", () => {
  const index = releasesToFirmwareIndex([
    {
      tag_name: "firmware-v1.9.0",
      draft: false,
      assets: [
        asset("esp32p4-player-1.9.0.tar"),
        asset("esp32p4-player-1.9.0.ota"), // the package alone is not a flashable entry
        asset("esp32c6-netstack-1.9.0.tar"),
        asset("esp32c6-ota-1.9.0.tar"),
      ],
    },
  ]);
  assert.ok(index);
  assert.deepEqual(
    index.entries.map((e) => [e.id, e.chip]),
    [
      ["firmware-v1.9.0::ota", "esp32c6"],
      ["firmware-v1.9.0::player", "esp32p4"],
    ],
  );
  const p4 = index.entries[1]!;
  assert.equal(p4.label, "1.9.0 for ESP32-P4");
  assert.equal(p4.tarUrl, "https://example.test/esp32p4-player-1.9.0.tar");
  assert.equal(p4.version, "1.9.0");
  assert.equal(p4PackageAsset("v1.9.0"), "esp32p4-player-1.9.0.ota");
});
