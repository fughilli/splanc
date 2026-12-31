# LED groups

Status: v1 design. PR-1 (data, device store and echo) implements §1, §2 and the
§10.1 / §10.4 PR-1 / §10.5 tests; PR-2 (FX core), PR-3 (device linking and mesh),
PR-4 (host link, deploy, agent) and PR-5 (app editor) follow, and append their
measurements here.

The owner decisions are in "Decisions" at the end; where they differ from wording
above, they win.

## 0. Summary

A fixture's map gets named, nested groups of LED ids, for example `core.face1` and `tips.tip3`. Effects query them with four built-ins:

| Built-in | Returns |
|---|---|
| `in_group("p")` | bool |
| `group_index("p")` | int: which child of `p` this LED is in |
| `group_count("p")` | int: number of children |
| `group_t("p")` | float: 0..1 position within `p` |

**Lowering (D-700).** An effect compiles to ONE map-independent **core** `.fxb` (format 6). Each group query in the core is a `CallImport slot` instruction, and the core carries an **import table** that names what each slot is: `in_group:tips`, …

For every fixture, the host generates a small **group module** (`.fxm`). It is bytecode functions, one per slot, built from that fixture's groups. The device's **linker** binds the module to the core's slots through a fixed jump table.

How each kind of slot is resolved:

- **Per-LED-constant slots** are evaluated **once per LED at link time** into packed per-LED **lanes**. Lanes take 1 to 32 bits per LED and live in the deck's existing `FX_ARENA` slice.
- **Per-fixture-constant slots** (`group_count`) become a constant.
- A shade() expression that contains a group query is still LED-invariant, so the existing memo pass caches the whole expression. Per frame it costs one `LoadLedCache`, the same as any memoized map expression.
- When the memo cache does not bind, a query costs one dispatch plus a lane read: about 30 to 45 C6 cycles.

**Distribution.** The core is broadcast once over the mesh. Each fixture gets its module by unicast; byte-identical modules are sent together. Modules are keyed by the core's **import hash**, not by the whole core, so re-deploying an edited effect with the same group queries re-sends nothing per fixture.

**Missing groups (D-702).** A group that is missing on a fixture becomes an empty slot in that fixture's module: false, -1, 0, 0. The deploy succeeds and warns, naming the fixtures that lack the group.

**Authoring (D-703).** A Groups panel on the app's Map Detail screen, with tap, lasso, box, segment and range selection, and a tree to name, nest, rename, recolour and delete groups. The map view colours LEDs by group. The agent gets `get_groups`, `set_groups` and `suggest_groups`.

---

## 1. Semantics (normative)

These rules are implemented once in Rust (`fx_compiler/src/groups.rs`) and once in TS (`web/src/geom/ledGroups.ts`). The shared golden file (§10.1) pins the two together.

### 1.1 Names
- A **path** is 1 to 4 dot-separated **segments**.
- Each segment matches `[a-z0-9_]{1,24}`.
- The whole path is at most 63 bytes.
- Examples: `tips`, `tips.tip3`, `core.face_12`.
- Paths are case-sensitive. Uppercase is invalid: the app turns typed names into valid segments and shows the result before saving.
- The empty path is invalid.

### 1.2 Definition
- `LedGroups.groups` is an ordered list of `LedGroup { path, ranges, color }`.
- Paths are unique within the list.
- `ranges` lists LED ids **directly** on that group.
- An LED id is the global output index (wiring order: channel 0's LEDs first). It is the same id as `LedEntry.id` and `led.idx`.
- Ids ≥ the map's `led_count` are invalid: hosts refuse them, and the device refuses the upload.
- A path **exists** if some listed group has that path or has it as a dotted prefix. So `tips.tip1` alone implies an implicit `tips`.
- `direct(p)` = the union of the ranges of the group with path `p` (empty if `p` is implicit).
- `members(p)` = `direct(p)` ∪ `members(c)` for every child `c` of `p`. A parent includes all its descendants.
- **Children** of `p` are the distinct paths `p.x` (exactly one more segment) that exist, in **order of first appearance**. A child appears when the first listed group whose path is `p.x` or starts with `p.x.` is reached.
- The app and the agent write groups in natural-sorted order by default (`tip2` before `tip10`), so authored order and name order agree unless the user reorders. (See D4 in §13.)
- Siblings may overlap. An LED may belong to any number of groups.

### 1.3 The four queries
LED `i`, path `p`. `n_c` is the number of children of `p`. `M` is `members(p)` sorted by id, and `n = |M|`.

| Query | Value | Missing path / not a member |
|---|---|---|
| `in_group(p)` | `i ∈ M` | `false` |
| `group_index(p)` | the index (0..n_c−1) of the **first** child, in child order, whose members contain `i`; `-1` if `i` is in no child (including when it is only a direct member of `p`) | `-1` |
| `group_count(p)` | `n_c` (0 for a leaf) | `0` |
| `group_t(p)` | `q / 65535.0` (f32 division), where `q = 0` if `n == 1`, else `q = floor((rank·65535 + (n−1) div 2) / (n−1))`, and `rank` is `i`'s 0-based position in `M` | `0.0` |

- **Overlapping children:** `group_index` returns the lowest child index that contains the LED, which is the earliest in child order. This is deterministic, so authors control it by ordering.
- **`group_t`:** the first member is exactly 0.0 and the last is exactly 1.0. The value is monotone in id. The error against the exact `rank/(n−1)` is at most 1/131070.
- **Unmapped LEDs** belong to groups by id like any other LED.

Worked example: 300 LEDs, a radiolarian.
- Groups: `core.face1`..`core.face6` = 30 LEDs each over ids 0..179, then `tips.tip1`..`tips.tip12` = 10 LEDs each over ids 180..299.
- `in_group("tips")` at 185 is true.
- `group_index("tips")` is 0 at 185, 11 at 299 and -1 at 5.
- `group_count("tips")` is 12, and `group_count("tips.tip1")` is 0.
- `group_t("tips.tip3")`: tip3 is 200..209. It is 0.0 at 200 and 1.0 at 209. At 205, `q = floor((5·65535 + 4)/9) = 36408`, so the value is 36408 / 65535 = 0.555550.
- If an extra `tips.glow` = 185..194 is listed after the tips, `group_index("tips")` at 186 is 0 (tip1 is first).

### 1.3a `group_child_t` (D-706)
`group_child_t(p)`: the position of LED `i` within whichever child of `p` it is in. Let `c` be the
child `group_index(p)` picks (the first child, in child order, whose members contain `i`). The value
is `group_t(c)` at `i` (the same `q / 65535`), and `0.0` when `i` is in no child or `p` is missing. It
is LED_CONST / UNIT like `group_t`, with default 0. The conformance cases (§10.1) include it.

### 1.4 Limits (v1)
| Item | Limit |
|---|---|
| `LedGroup` entries per fixture | 128 |
| Path depth / segment / path bytes | 4 / 24 / 63 |
| Encoded `LedGroups` | 4096 B on every target (one C6 upload stage) |
| Distinct imports per core | 32 (`fx_vm::link::MAX_IMPORTS`) |
| Module size | the target's `FX_MAX_BYTES`: C6 4096, P4 16384, host player 1 MiB |
| Modules kept on a device | 12 (LRU by last bind) |

---

## 2. Data and protocol (PR-1 lands ALL proto changes)

File: `shared/protocol/proto/ledmapper.proto`.

All proto additions for the whole feature land in PR-1, so that PR-2 to PR-5 never edit the proto. None of the 100 most recently pushed remote branches use the numbers below; this was checked against the ClientMessage and ServerMessage oneofs.

### 2.1 New messages (add after `MappingBundle`, ~:252)

```proto
// LED groups (docs/design/led-groups.md): named, nested sets of LED ids on one fixture.
message LedGroup {
  // Dotted path, e.g. "tips.tip3": 1..4 segments of [a-z0-9_]{1,24}, <= 63 bytes.
  string path = 1;
  // LEDs listed directly on this group, as flat [start, count] pairs (LED id =
  // wiring order; count >= 1; start + count <= the map's led_count). Hosts send
  // them sorted by start and merged (no overlap, no adjacency).
  repeated uint32 ranges = 2 [packed = true];
  // Display colour 0xRRGGBB for map views and plots; 0 = automatic (palette by position).
  uint32 color = 3;
}

message LedGroups {
  // The OutputMap the groups were authored on; the device refuses a mismatch.
  string map_id = 1;
  repeated LedGroup groups = 2;
}

// Store this fixture's groups (feature "led_groups"). Persisted verbatim next to the
// map; echoed in get_stored_map (MappingBundle.groups). Deletes every stored group
// module (they were built for the old groups). Reply: result_ready{map_id}, or error
// (`no_map`, `map_mismatch`, `bad_groups`, `groups_too_large`).
message SubmitGroups {
  LedGroups groups = 1;
  // Remove the stored groups (and every group module) instead; `groups` is ignored.
  bool clear = 2;
}

// A group module (FXM1, docs/design/led-groups.md §Module) for the cores whose import
// table hashes to its import_hash (feature "fx_link"). Stored (LRU, 12) and bound at
// once to any loaded deck whose core matches. Reply: result_ready{map_id: "fxm:%08x"
// of the import hash}, or error (`bad_module`, `module_too_large`, `stale_module`:
// its groups_hash is not the stored groups').
message SubmitModule {
  bytes fxm = 1;
}

// How a deck's core is linked (StoredEffect.link).
enum FxLinkState {
  FX_LINK_NONE = 0;       // the core has no imports
  FX_LINK_OK = 1;         // every slot bound (lane, const, or live)
  FX_LINK_NO_MODULE = 2;  // no module for its import hash: every slot at its default
  FX_LINK_PARTIAL = 3;    // bound, but some slots fell back to default (no arena room / dropped)
  FX_LINK_STALE = 4;      // bound to a module built for groups since replaced
}
```

### 2.2 Additions to existing messages

| Message | Addition |
|---|---|
| `MappingBundle` (:249) | `LedGroups groups = 3;` |
| `StoredMapChunk` (:2686) | `bool has_groups = 5;` `fixed32 groups_hash = 6;` (FNV-1a 32 of the stored `LedGroups` bytes, 0 = none) |
| `UploadChunk.Kind` (:469) | `GROUPS = 3;` (reassembles a submit_groups frame) `MODULE = 4;` (reassembles a submit_module frame) |
| `StoredEffect` (`EffectList` entries) | `fixed32 import_hash = 5;` `fixed32 module_hash = 6;` `FxLinkState link = 7;` |
| `GetFxSnapshot.Section` | `SECTION_LINK = 10;`: the deck's link region (§3.6 layout), raw |
| `ClientMessage` oneof (:1223) | `SubmitGroups submit_groups = 143;` `SubmitModule submit_module = 144;` (after `delete_stored_effect = 142`, with a comment "LED groups (docs/design/led-groups.md)") |

No new ServerMessage arm: replies use `result_ready` (8) and `error` (9). Welcome is **not** extended, to avoid the golden/Pydantic trap in `pi/server/tests/test_proto_wire.py`. Device capabilities are features.

### 2.3 Features (welcome.features)
- `led_groups`: answers submit_groups and echoes groups in get_stored_map (PR-1).
- `fx_link`: answers submit_module, links format-6 cores, and fills the StoredEffect link fields (PR-3).
- Hosts require `fx_link` to deploy a core with imports. `fxb_format ≥ 6` alone is not enough, because PR-2 raises the VM's format before PR-3 ships linking.

### 2.4 Firmware profile and envelope guards
- In `shared/protocol/rust/gen_main.rs`, stub in the firmware profile: `.ledmapper.v1.SubmitModule.fxm` (`max_bytes(1)`), `.ledmapper.v1.SubmitGroups.groups` (`skip(true)`) and `.ledmapper.v1.MappingBundle.groups` (`skip(true)`). The device reads these arms in place (pbview / hand walk) and never as by-value structs.
- `firmware/player_app/tests/envelope_size.rs` must stay green: ClientMessage ≤ 560 B, ServerMessage ≤ 768 B.
- If `EffectList` with the three new `StoredEffect` fields pushes ServerMessage past 768 B, encode `list_effects` zero-copy into `out`, the way `handle_get_stored_map` is.
- Add the two new arms to both exhaustive matches in `firmware/player/tests/phone_client_frames.rs`: `arm_name()` and the reply expectation.
- Add `ARM_SUBMIT_GROUPS = 143` and `ARM_SUBMIT_MODULE = 144` to `firmware/store/src/lib.rs` (next to :117–124).

### 2.5 Hashes (shared definitions)
FNV-1a 32 (offset `0x811c9dc5`, prime `0x01000193`), as in `Program::layout_hash`. Everywhere it is used:
- **groups_hash** = FNV-1a over the exact bytes of `SubmitGroups.groups`, which is the encoded `LedGroups`, as stored.
  - The device computes it on receipt and on boot replay.
  - A host computes it from the bytes it encodes, `toBinary(LedGroupsSchema, g)`. After a pull, the host **must use the device-reported** `StoredMapChunk.groups_hash`; it never recomputes after a decode and re-encode.
  - A golden test pins TS encoding == Rust == device for the fixtures in §10.1.
- **import_hash** = FNV-1a over the IMPORTS TLV value (§3.2). If the result is 0, it is 1, because 0 means "no imports".
- **module_hash** = FNV-1a over all bytes of the `.fxm`.

### 2.6 Device storage and echo (PR-1)
- `firmware/player_app/main.cpp`:
  - `static const char *kGroupsPath = "/lfs/groups.pb";` holds the raw submit_groups frame, verbatim, like map.pb and topo.pb at :658.
  - PR-3 adds `kModuleDir "/lfs/gm"` with files `%08x.fxm` (named by import_hash).
- `persist_if_upload` (main.cpp:1458):
  - request arm 143 with reply `result_ready`: `fs_write_file(kGroupsPath, …)` (with `clear` set: `remove(kGroupsPath)`), then delete every file in `/lfs/gm`.
  - A successful submit_map (both the direct path at :1481 and the sharded path at :2135) also removes `kGroupsPath` and `/lfs/gm/*` (see D1).
- Sharded upload (main.cpp ~:2095): `upload_kind == 3` (GROUPS) and `upload_kind == 4` (MODULE) are staged and dispatched exactly like kind 2 (EFFECT) through `dispatch_plain`, so persisting happens in `persist_if_upload`.
- Boot replay (main.cpp:1626): `fs_replay(kMapPath); fs_replay(kTopoPath); fs_replay(kGroupsPath);`, then the effects as today.
- `firmware/player_app/ffi.rs` intercepts arm 143 in `lm_player_handle`, next to `ARM_SUBMIT_TOPOLOGY` at :2052, with `unsafe fn handle_submit_groups(frame: &[u8]) -> pb::ServerMessage`. It:
  1. hand-walks the frame with `firmware/store/src/groups.rs::check_groups(body: &[u8], led_count: u32, map_id: &str) -> Result<GroupsInfo, GroupsError>`. That function checks:
     - the structure is well-formed;
     - map_id equals `MAP_META`'s, else `map_mismatch`;
     - there are ≤ 128 groups;
     - each path follows the grammar of §1.1;
     - the ranges are pairs with `count ≥ 1` and `start + count ≤ led_count`;
     - the body is ≤ 4096 B, else `groups_too_large`;
     - any other failure is `bad_groups`.
  2. sets the statics `GROUPS_HASH: u32`, `GROUPS_BODY: (u32 off, u32 len)` (the body's offset and length inside the frame, which is also the file);
  3. marks every linked deck `FX_LINK_STALE` (PR-3). Decks keep rendering their baked lanes until the new module arrives.
  4. replies `result_ready{map_id}`.
- **Echo:**
  - `handle_get_stored_map` (ffi.rs:3134) streams `MappingBundle{map=1, topology=2, groups=3}`.
  - `firmware/store/src/lib.rs` `dump` gains
    ```rust
    pub struct GroupsSrc<'a> { pub len: usize, pub read: &'a dyn Fn(usize, &mut [u8]) -> usize }
    ```
    and `bundle_len_src` and `encode_bundle_window_src` take a third `Option<&GroupsSrc>`.
  - Bytes come from flash through a new C++ hook `extern "C" fn lm_groups_read(file_off: u32, out: *mut u8, cap: usize) -> i32` (main.cpp reads `kGroupsPath`).
  - The `StoredMapChunk` encoder (ffi.rs:3214) emits `has_groups = 5` and `groups_hash = 6` (fixed32, tag `(6<<3)|5`).
  - Any C++ hook added to ffi.rs needs `#[no_mangle]` stubs in every host target that links `player_ffi_host` (`ffi_test`, `transport_bench`, …). Find them with `bazel query 'rdeps(//firmware/..., //firmware/player_app:player_ffi_host)'`.
- Feature `led_groups` is added to the `features!()` base list (ffi.rs:3551), so every C6/P4/host build has it.
- `pi/player_rs` (the native host engine) is **out of scope for v1**. It does not advertise the features. Its fx_vm runs a format-6 core with every slot at its default (§3.5), so group effects render "empty" there.

### 2.7 Web and agent data layer (PR-1)
- **`web/src/net/proto.ts`:**
  - the `MappingBundle` interface (:1400) gains `groups?: LedGroups`;
  - add `submit_groups: "submitGroups"` and `submit_module: "submitModule"` to the client arm table at :43;
  - regenerate `web/src/gen/ledmapper_pb.ts` (`shared/protocol/proto/gen_ts.sh`) and `shared/protocol/ts/generated/index.ts`.
- **`web/src/net/client.ts`:**
  - `submitGroups(groups: LedGroups): Promise<ResultReadyMessage>`, sharded `"GROUPS"`;
  - `clearGroups(): Promise<ResultReadyMessage>`;
  - `submitModule(fxm: Uint8Array): Promise<ResultReadyMessage>`, sharded `"MODULE"`; PR-3 makes it answerable;
  - `pullStoredMap()` returns `groups` and `groupsHash` (from the first chunk's `groupsHash`).
- **`web/src/net/ledGroupsWire.ts`** (new):
  - `encodeLedGroups(g: LedGroups): Uint8Array`;
  - `groupsHash(g: LedGroups): number`;
  - `fnv1a32(b: Uint8Array): number`.
- **`web/src/geom/ledGroups.ts`** (new, pure, no DOM). It implements §1 and is used by the agent, the app and the plots:
  ```ts
  export interface LedGroupDef { path: string; ranges: number[]; color?: number }   // flat [start,count,...]
  export interface LedGroupsDoc { mapId: string; groups: LedGroupDef[] }
  export const GROUP_LIMITS = { maxGroups: 128, maxDepth: 4, maxSegment: 24, maxPath: 63, maxEncodedBytes: 4096 } as const;
  export type GroupFn = "in_group" | "group_index" | "group_count" | "group_t";
  export interface GroupIssue { path?: string; code: "bad_path" | "duplicate" | "out_of_range" | "too_many" | "too_large" | "empty_range"; msg: string }
  export function validateGroups(doc: LedGroupsDoc, ledCount: number): GroupIssue[];
  export function normalizeGroups(doc: LedGroupsDoc): LedGroupsDoc;          // sort+merge ranges; keeps group order
  export function naturalSortGroups(doc: LedGroupsDoc): LedGroupsDoc;        // order by path, natural
  export function slugSegment(label: string): string;                          // "Face 1" -> "face_1"
  export interface ResolvedGroup { path: string; members: Uint32Array; children: string[]; direct: Uint32Array }
  export interface ResolvedGroups { ledCount: number; byPath: Map<string, ResolvedGroup>; roots: string[] }
  export function resolveGroups(doc: LedGroupsDoc, ledCount: number): ResolvedGroups;
  export function groupQuery(res: ResolvedGroups, fn: GroupFn, path: string, led: number): number; // encoded: bool 0/1, int, t as q 0..65535
  export function groupValue(res: ResolvedGroups, fn: GroupFn, path: string, led: number): number; // decoded (t = q/65535)
  export function leafGroupOf(res: ResolvedGroups, led: number): string | null; // deepest path containing led, first in list order on ties
  export function idsToRanges(ids: Iterable<number>): number[];
  export function rangesToIds(ranges: number[]): number[];
  export function autoColor(index: number): number;   // 12-colour palette, 0xRRGGBB
  ```
- **`web/src/store/mapStore.ts`:**
  - the payload `{ map, topology, groups? }` gains `groups?: LedGroupsDoc`;
  - `StoredMapSummary` gains `groupCount?: number`;
  - new `setGroups(id: string, groups: LedGroupsDoc | null): Promise<void>`;
  - `createFromBundle`, `encodeBundle` (:531) and `encodeLibrary` (:551) carry `groups` through `encodeMappingBundle`.
  - `mapBundle.ts` needs no format change: it base64-wraps the `MappingBundle`, and `LIBRARY_BUNDLE_VERSION` stays 1, because the new field is additive.
- **`web/src/store/deviceGroups.ts`** (new): a host cache of each device's groups, used for mesh members you are not connected to.
  - IndexedDB store `device_groups`, keyed by device id (MAC), holding `{ mapId, ledCount, groupsHash, groups: LedGroupsDoc, seenAt }`.
  - It is written whenever a pull or a push succeeds.
  - The agent has the same cache as `groups-cache.json` in the hub config directory (PR-4).
- **`web/src/fx/groupLink.ts`** (new). PR-1 creates the **stub** with the final signatures (§5.4), returning `{ skipped: "not implemented" }`. PR-4 implements it. PR-5 calls it.

**Compatibility:**
- An old app with new firmware ignores MappingBundle field 3 and StoredMapChunk fields 5 and 6 (proto3 unknown fields).
- An old `.binpb` with no groups decodes with `groups` undefined.
- A new app with old firmware (no `led_groups`) keeps groups app-side only, and the "Send to device" control explains: "This fixture's firmware can't store groups. Update it to use groups in effects."
- Old firmware that receives arm 143 answers `error{unsupported}`. That never happens, because hosts check the feature first.

---

### 2.8 PR-1 implementation notes
- **Host builds keep the groups in RAM.** `ffi.rs` declares `lm_groups_read` as a C++ hook only
  on the device builds; the `host_store` builds (`player_ffi_host`, and the desktop host player
  `player_ffi_host_player`, which also advertises `led_groups`) keep the last accepted
  submit_groups frame in a 4 KiB static and read it from there. So no host target needs a
  `#[no_mangle]` stub, and the host tests and the host player echo groups like a device.
- **Flash reads stay outside the player mutex.** `main.cpp` reads the stored groups frame ahead
  for every get_stored_map (`fs_prefetch_groups`, below render priority) and serves
  `lm_groups_read` from that copy, the pattern the keypoint and effect-store files use.
- **A failed persist forgets the groups** (`lm_groups_forget`), so get_stored_map never echoes
  a file that isn't there. A clear removes `/lfs/groups.pb`.
- **Sharded GROUPS / MODULE uploads** take the EFFECT path: reassembled in RAM on the netstack
  build (no flash writes while windows arrive), staged from `upload.tmp` on the vendor build,
  then dispatched whole.
- **submit_module** answers `error{unsupported}` until PR-3 (`fx_link`).
- **`device_groups`** lives in its own IndexedDB database (`ledmapper_groups`), so adding it does
  not bump the shared `ledmapper` schema version that mapStore and effectStore open together.
- `StoredMapChunk.has_groups` / `groups_hash` are also in the JSON schema
  (`shared/protocol/schemas/server_messages.json`) as optional fields, so the generated
  Pydantic and TS types accept them.

## 3. Linker and format (PR-2: fx_vm + fx_compiler; PR-3: device integration)

### 3.1 `.fxb` format 6
- `FORMAT_VERSION = 6`, with `pub const FORMAT_LINK: u8 = 6;` in `firmware/fx_vm/src/lib.rs` (:701) and `FXB_FORMAT_LINK = 6` in `fx_compiler/src/lib.rs` (:279).
- The compiler stamps format 6 **only** on a core with at least one import. All other effects are byte-identical to today: same format byte, same bytes. Formats are linear, so a format-6 VM runs everything older.
- All eight header flag bits are in use, so format 6 adds an **extension block** after the format-3 wide header:

```
off  size  field
0    4     magic "FXB1"
4    1     version = 6
5    1     flags (unchanged meanings)
6    1     n_state (u8, min 255)        7  1  n_uniform_slots (u8, min 255)
8    2     manifest_len   10 2 n_consts   12 2 code_len   14 2 update_entry   16 2 shade_entry
18   2     n_state (u16)  20 2 n_uniform_slots (u16)
22   2     ext_len (u16): bytes of the extension block that follows   [NEW in 6]
24   ext_len  extension block: TLV list { tag u8, len u16 LE, value[len] }; unknown tags skipped
24+ext_len  manifest, consts, code, buffer table, memo trailer, shared footer (as format 5)
```

- **Header length rule:** 18 if `version < 3`; 22 if `3 ≤ version < 6`; `24 + ext_len` if `version ≥ 6`. Every parser must use it:
  - `fx_vm::Program::parse` (:967);
  - the `fx_compiler` disassembler (:4636);
  - `web/src/net/fxbTextures.ts::fxbHeaderLen`, which `web/src/effects/costModel.ts` and `web/src/fx/fxDebug.ts` also use;
  - grep `fxb[4]`, `getUint16(8`, `18 +` and `22` across `web/`, `agent/`, `tools/` and `firmware/` before merging.
- `web/src/net/fxbFormat.ts`: add `6: "LED groups (in_group, group_index, group_count, group_t)"` to `FORMAT_FEATURE`, and set `FXB_FORMAT_SYNC` to `FXB_FORMAT_LINK = 6` in `fxbTextures.ts`.

### 3.2 The IMPORTS extension (tag `0x01`)
```
value:
  n        u8                  1..=32
  n × entry:
    class   u8   0 = LED_CONST (depends only on the LED id; constant per map+module)
                 1 = FIXTURE_CONST (one value per fixture)
    ret     u8   0 = BOOL, 1 = INT, 2 = UNIT
    default i32 LE  the slot's raw value when unbound/empty: BOOL 0|1, INT value, UNIT q (0..65535)
    sym_len u8   1..=64
    sym     [sym_len] ASCII "<function>:<argument>"
```
- v1 symbols:

  | Symbol | class | ret | default |
  |---|---|---|---|
  | `in_group:<path>` | LED_CONST | BOOL | 0 |
  | `group_index:<path>` | LED_CONST | INT | -1 |
  | `group_count:<path>` | FIXTURE_CONST | INT | 0 |
  | `group_t:<path>` | LED_CONST | UNIT | 0 |

- Slots are numbered in order of first use in the source. The same symbol used twice gets the same slot.
- The table is generic: a future non-group import (a per-fixture calibration curve, say) is a new symbol prefix and needs no format change.

### 3.3 Opcode `CallImport = 132`
- Append it at the end of `enum Op`, after `PhaseSync = 131`; `LAST_OP = CallImport`.
- Encoding: `[132] [slot u8]`, 2 bytes. It pops nothing (v1 imports take no arguments) and pushes 1 slot.
- Value pushed, by the slot's binding (§3.6):
  - unbound: the core's `default`, decoded;
  - CONST: the pre-decoded word;
  - LANE: the lane element for `led.idx` (`idx ≥ lane LEDs` gives the default), decoded;
  - LIVE: `module.eval(entry, led.idx)`, decoded. If the eval returns `None`, the default is used.
- **Decode** (one function, `fx_vm::link::decode(ret, v: i32) -> f32`, the stack word):
  - BOOL: `if v != 0 {1.0} else {0.0}`;
  - INT: `f32::from_bits(v as u32)` (the int carries its i32 bits, like `GraphQuery`);
  - UNIT: `(v.clamp(0, 65535) as f32) / 65535.0`.
- The decode is applied identically on every path, so lanes, live, wasm and host are bit-identical. For UNIT, the lane stores the decoded f32 bits (§3.6), so the hot path does no soft-float.
- In update()/init() (no current LED), LED_CONST slots read LED index 0. The compiler forbids that use directly (§4.2), so it only happens through a helper.
- Interpreter: the `run()` arm calls an `#[inline(never)]` helper. Do not add `run()` parameters: an extra argument costs every program (#328). The link pointer lives in `Vm` fields.

**Every site that must learn `CallImport`** (missing any one breaks the build or the tests):
1. `firmware/fx_vm/src/lib.rs`: the enum, `from_u8`/`LAST_OP` (:380, :629, :2613) and the `run()` arm;
2. `firmware/fx_vm/tests/vm.rs`: the `classify()` audit and its `0..=LAST_OP` loop;
3. `fx_compiler/src/lib.rs`: `fx_vm_op::CALL_IMPORT = 132` (mirror near :5163) and the `decode_op` disassembly arm, which prints `CALL_IMPORT 3 ; in_group:tips` using the table;
4. `fx_compiler/src/opt.rs`: `op_len` (exhaustive; 2 bytes). It is a pure push, never folded;
5. `fx_compiler/src/memo.rs`: `eff()` is `pure(0, 1)`. Variance comes from the import class: LED_CONST is `Led` and FIXTURE_CONST is `Const` (§3.8). `op_cycles` = 40;
6. `firmware/fx_jit/src/lib.rs`: `op_len` (exhaustive) is `CallImport => 2`. `op_to_ir` stays `None` (a block boundary, like `LoadCtx`);
7. `firmware/fx_aot/src/lib.rs`: add it to the "unsupported → VM" list at :256 (§3.9);
8. `web/src/effects/costModel.ts`: the opcode cost table gets 40 cycles, with its length table;
9. `tools/fx_profile`: if it has its own name table, add the name.

### 3.4 Module format `FXM1`
```
off  size        field
0    4           magic "FXM1"
4    1           version = 1
5    1           flags = 0 (reserved; nonzero -> bad_module)
6    1           n_slots (must equal the core's import count at bind)
7    1           reserved = 0
8    4           import_hash  (u32 LE) the core import table this was generated for
12   4           groups_hash  (u32 LE) of the groups it encodes; 0 = not tied to groups
16   2           n_consts     18 2 code_len    20 2 data_len    22 2 reserved = 0
24   4·n_slots   slot table: entry u16 LE (code offset; 0xFFFF = empty -> core default),
                             lane_bits u8 (0 const, 1 BOOL, 8|16 INT, 32 UNIT), reserved u8
..   4·n_consts  consts (i32 LE)
..   code_len    code (module ISA below)
..   data_len    data (tables for LoadTab)
```
Total = `24 + 4·n_slots + 4·n_consts + code_len + data_len`.

**Module ISA.** It is a strict subset of the VM's encoding plus one module-only opcode. All values are i32, and the operand stack holds 8. Each function is called as `f(led_id: i32) -> i32`: `led_id` is local 0, read-only.

| Byte | Op | Operands | Semantics |
|---|---|---|---|
| 0x00 | PushConst | u16 idx | push consts[idx] |
| 0x04 | LoadLocal | u8 0, u8 1 | push led_id (only slot 0, n 1) |
| 0x23 | AddI | | wrapping add |
| 0x24 | SubI | | wrapping sub |
| 0x25 | MulI | | wrapping mul |
| 0x26 | DivI | | truncating; ÷0 → 0; MIN/−1 → MIN |
| 0x1B | Jmp | i16 rel | pc = next + rel; **rel ≥ 0** |
| 0x68 | BrCmpI | u8 kind, i16 rel | pop b, a; if NOT cmp(a,b) then pc = next + rel; **rel ≥ 0**; kinds 0 lt, 1 le, 2 gt, 3 ge, 4 eq, 5 ne (as the VM) |
| 0x21 | Ret | u8 1 | return top |
| 0xF0 | LoadTab | u16 off, u16 count, u8 enc | pop i; push `0 ≤ i < count ? elem : 0`. enc 0 = bit (bit i = `data[off + i/8] >> (i%8) & 1`), 1 = i8, 2 = i16 LE, 3 = u16 LE |

`next` is the byte after the instruction, the VM's convention (lib.rs:3099).

**Static validation** (`Module::parse`): a linear decode of all of `code`. It checks that:
- every opcode is in the table;
- `PushConst idx < n_consts`;
- `LoadLocal` operands are exactly `0, 1`;
- branch targets are forward, on instruction boundaries and ≤ code_len;
- `Ret` operand is 1;
- `LoadTab` `off + size(enc, count) ≤ data_len`;
- every slot entry is `0xFFFF` or an instruction boundary;
- the sizes add up exactly;
- flags and reserved bytes are 0.

Because branches only go forward, every call terminates in ≤ code_len instructions. At run time the stack is bounds-checked; an overflow, an underflow, or running off the end returns `None`, which means the default.

### 3.5 `fx_vm` API (new module `firmware/fx_vm/src/link.rs`, `no_std`, re-exported)
```rust
pub const MAX_IMPORTS: usize = 32;
pub mod class { pub const LED_CONST: u8 = 0; pub const FIXTURE_CONST: u8 = 1; }
pub mod ret   { pub const BOOL: u8 = 0; pub const INT: u8 = 1; pub const UNIT: u8 = 2; }
pub const TAG_IMPORTS: u8 = 0x01;
pub const MODULE_MAGIC: [u8; 4] = *b"FXM1";
pub const MODULE_VERSION: u8 = 1;

#[derive(Clone, Copy)] pub struct Import<'a> { pub class: u8, pub ret: u8, pub default: i32, pub sym: &'a [u8] }

impl<'a> Program<'a> {
    pub fn n_imports(&self) -> u8;                       // 0 when no IMPORTS ext
    pub fn import(&self, slot: u8) -> Option<Import<'a>>;
    pub fn import_hash(&self) -> u32;                    // 0 when no imports
}

#[derive(Debug, PartialEq, Eq)] pub enum ModErr { TooShort, BadMagic, BadVersion, BadHeader, BadSlot, BadCode, BadData }
pub struct Module<'a> { /* borrows the bytes */ }
impl<'a> Module<'a> {
    pub fn parse(buf: &'a [u8]) -> Result<Module<'a>, ModErr>;   // includes static validation
    pub fn n_slots(&self) -> u8;
    pub fn import_hash(&self) -> u32;
    pub fn groups_hash(&self) -> u32;
    pub fn slot(&self, i: u8) -> Option<(u16, u8)>;              // (entry, lane_bits); entry 0xFFFF = empty
    pub fn eval(&self, slot: u8, led_id: u32) -> Option<i32>;    // None for an empty slot / runtime fault
}
pub fn fnv1a32(b: &[u8]) -> u32;
pub fn decode(ret: u8, v: i32) -> f32;

#[repr(u8)] #[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum LinkState { None = 0, Ok = 1, NoModule = 2, Partial = 3, Stale = 4 }   // == FxLinkState

#[derive(Clone, Copy, Debug, Default)]
pub struct LinkReport { pub state: u8, pub consts: u8, pub lanes: u8, pub live: u8, pub empty: u8, pub bytes: usize, pub module_resident: bool }

/// Bytes `link` needs to bind every LED_CONST slot as a lane (worst case INT=16 bits
/// when `module` is None) plus the region header and slot table. Deck reservations use it.
pub fn link_bytes_all_lanes(prog: &Program, module: Option<&Module>, leds: usize) -> usize;

/// Bake `module` for `prog` into `mem` (layout §3.6) for LEDs 0..leds. `groups_hash` is
/// the device's current groups hash: a module with a nonzero groups_hash that differs is
/// not bound (state NoModule; the host gets `stale_module` on submit). Never panics, never
/// writes past `mem`. Slots that fit nowhere stay at their default (state Partial).
pub fn link(prog: &Program, module: Option<&Module>, leds: usize, groups_hash: u32, mem: &mut [u8]) -> LinkReport;

impl Vm {
    /// Bind a link region produced by `link` (unbind with `clear_link`). Invalidates the
    /// per-LED memo cache (its words may hold old group results). The caller keeps `mem`
    /// alive and unmoved while bound (the set_led_cache contract).
    pub fn set_link(&mut self, mem: &[u8]);
    pub fn clear_link(&mut self);
}
```

Binding rules:
- If `module.import_hash ≠ prog.import_hash()` or `n_slots ≠ n_imports`, nothing is bound and the state is NoModule.
- With no module, every slot is at its default and the state is NoModule.
- With a core that has no imports, the state is None and `CallImport` never appears.

### 3.6 Link region layout (`mem`, produced by `link`, opaque to hosts)
```
0   u8   n_slots          1 u8 state          2 u16 module_off (0 = none)   4 u16 module_len   6 u16 reserved
8   8·n  SlotBind { mode u8 (0 DEFAULT, 1 CONST, 2 LANE, 3 LIVE), ret u8, bits u8, rsv u8, word u32 }
         word = DEFAULT/CONST: the final stack word bits; LANE: byte offset of the lane in mem;
                LIVE: the module entry
..       lanes, each starting 4-byte aligned: BOOL ceil(leds/8) B (bit i = LED i), INT8 leds B,
         INT16 2·leds B, UNIT 4·leds B (the decoded f32 bits)
..       module copy (only when a slot is LIVE)
```

**Allocation order inside `link`:**
1. Region header and slot table.
2. FIXTURE_CONST slots become CONST: evaluate at `led_id = 0` and decode.
3. LED_CONST slots in slot order become LANE if their lane fits.
4. If any LED_CONST slot is left and the module bytes fit, copy the module; those slots become LIVE.
5. Anything still left is DEFAULT, and the state is Partial.

Empty module slots are DEFAULT, and that does **not** make the state Partial (a missing group is OK).

### 3.7 Device integration (PR-3: `firmware/player_app/ffi.rs`, `main.cpp`)

**Arena.** Today each deck's `FX_ARENA` slice is `[buffers][memo cache]` (`bind_arena`, ffi.rs:5812). It becomes `[buffers][link region][memo cache]`.
- `bind_arena` computes `need = arena_need(prog)`, then links into `arena[o+need .. o+n]`, using at most the space left; `link` returns the bytes used.
- Then the memo binds `led_cache_fit(FX_MEMO_LEDS, n − need − link_used)` on the tail, as today.
- Deck B's reservation in `fx_load` (ffi.rs:5893) adds `link_bytes_all_lanes(prog, None, FX_MEMO_LEDS)` to `need` before the "two decks fit" check. If that doesn't fit, it reserves without it, and lanes fall back as in §3.6.
- No new static RAM.

**Where the module bytes come from.**
- At `fx_load` and at every relink (`fx_memo_rebind` on a map, topology or LED-count change), the ffi calls a new C++ hook:
  ```rust
  extern "C" { fn lm_gm_fetch(import_hash: u32, out: *mut u8, cap: usize) -> i32; } // len, 0 = none, <0 = error
  ```
  main.cpp implements it by reading `/lfs/gm/%08x.fxm`.
- The ffi reads the module into the free tail of the deck's slice (past the lanes it is about to write: try `link` with the module placed at the end of the slice), validates it, bakes it, and keeps the copy only if a slot is LIVE.
- If the tail can't hold the module, the result is NoModule or Partial, and it is reported.

**`handle_submit_module(frame)`**, intercepting arm 144:
- `Module::parse`. A parse failure is `bad_module`; a module over `FX_MAX_BYTES` is `module_too_large`.
- If `groups_hash ≠ 0 && ≠ GROUPS_HASH`, the reply is `stale_module`.
- For each loaded deck whose `prog.import_hash() == module.import_hash()`, relink from the frame bytes.
- Reply `result_ready{map_id: format!("fxm:{:08x}", import_hash)}`.
- `persist_if_upload` then writes `/lfs/gm/%08x.fxm` (atomic write).
- If more than 12 files exist, delete the least recently bound. main.cpp keeps a 12-entry RAM table `{hash, last_bind_ms}`, rebuilt from the directory listing at boot.

**On submit_groups:** delete `/lfs/gm/*`, and set the decks' link state to STALE (lanes keep rendering) until a module with the new groups_hash arrives.

**`handle_list_effects`** (ffi.rs:4484) fills `import_hash`, `module_hash` (FNV of the bound module, 0 if none) and `link` per deck.

**GetFxSnapshot `SECTION_LINK`:** the deck's link region bytes (header, slots and lanes).

**Features:** add `fx_link` to the base `features!()` list. The welcome `fxb_format` comes from `fx_vm::FORMAT_VERSION`, so it is 6 after PR-2.

**Load paths that must link** (all go through `fx_load`, so this happens automatically): submit_effect (deck A/B, hold), `load_stored_effect`, the boot replay of fx.pb, kiosk revert, power transitions, mesh blob loads.

**Bake cost** on the C6 (an estimate; PR-3 measures and records it in `docs/design/led-groups.md`): about 150 to 400 cycles per LED per LED_CONST slot. That is about 5 to 30 ms for 2048 LEDs × 6 slots (measured: 17.8 ms with the run-length bake, see §3.11). It is cold work, done once per load, map change or module arrival, off the per-LED path. Effects keep running (lag beats a cut-out).

### 3.8 Memo, prep, JIT/AOT, interpreter
- **memo.rs:** `CallImport` has a valid range of one instruction.
  - Variance is `Led` for LED_CONST, so an enclosing per-LED expression is bracketed with `LoadLedCache`/`StoreLedCache` exactly like `atan2(led.pos.x, led.pos.z)`.
  - Variance is `Const` for FIXTURE_CONST, so a non-trivial expression around `group_count` is hoisted into the prep entry.
  - `optimize()` needs the import classes: pass `&[u8]` classes into the memo config (`MemoConfig` gains `import_classes: Vec<u8>`, default empty).
- **Invalidation:**
  - `Vm::set_link` and `clear_link` call `invalidate_led_cache()`.
  - Prep runs every frame, so hoisted constants pick up a relink on the next frame.
  - The ffi calls `set_link` after every relink.
- **Helpers:** memo does not transform code reachable from `update()` or inside user functions. Group calls there take the LANE/CONST path, which costs about 30 to 45 cycles.
- **JIT** (`firmware/fx_jit`): `CallImport` ends a straight-line block. No change beyond `op_len`.
- **AOT** (`firmware/fx_aot`): v1 lists `CallImport` as unsupported, so the effect stays on the VM. Follow-up: a helper lowering `(0, 1, Helper)` that calls the same `#[inline(never)]` VM helper.
- **Interpreter:** CONST and LANE reads are branch-light. LIVE calls `Module::eval` (the mini-interpreter) per LED per frame, about 120 to 400 cycles. LIVE only happens when the arena can't hold the lanes.

### 3.9 Keypoints, layout hashes, deploy identity
- `Program::layout_hash` (lib.rs:1054) is **unchanged**: code, consts, shared and n_state. The import table and the module do not change it.
- Keypoints, the mesh `set_fx_state` restore and the deploy records keep working across fixtures that run the same core with different modules.
- `DeckState.hash` (the PerfReport identity) is unchanged too: it hashes the core.
- `module_hash` is reported separately: `StoredEffect.module_hash`, the agent's deploy results, and `compare_with_preview`.

### 3.10 Honest cost

| Case | Per LED per frame (C6) | RAM | Notes |
|---|---|---|---|
| Group query inside a memoized shade() expression (the common case) | **+0** beyond the `LoadLedCache` the expression costs anyway | the memo words the expression needs (4 B + 1/8 B per word) | Group code never runs after the first frame |
| Memo not bound (arena full, helper, over the 16 B/LED memo budget), lane bound | ~30–45 cycles per call: dispatch, bounds check, load, sign-extend / bit test / f32 bits | lanes: BOOL 1 bit, INT 8 or 16 bits, UNIT 32 bits per LED per slot; 2048 LEDs × (in_group + group_index + group_t) = 256 + 2048 + 8192 B | Lanes are allocated **before** memo, from the same arena, at ≤ 1/4 of memo's per-word density, so whenever memo could have held a group result, a lane fits |
| No lane room, module fits (LIVE) | ~120–400 cycles per call (mini-interpreter; tree depth ⌈log2 boundaries⌉) | module bytes (≤ 4 KiB on C6) in the arena slice | Reported as state OK with `live > 0` in `LinkReport`; `estimate_effect` warns |
| Neither fits | slot at default (empty group) | 0 | State PARTIAL; deploy warns "group X disabled on lamp-2: no FX arena room (buffers use N KB)" |
| `group_count` anywhere | 0 after prep hoisting; else ~25 cycles (CONST push) | 8 B | |
| update()/helpers | as the "memo not bound" row | | |
| Bake at link | ~150–400 cycles × LEDs × LED_CONST slots, once | transient (module read into the arena tail) | 5–30 ms at 2048 LEDs × 6 slots |
| Core size | +2 B per call site; +7 + len(sym) B per import (~20 B) | | vs the 4 KiB cap |

Why this design and not the alternatives:
- **A per-fixture full compile** (the DESIGN.md original) is rejected by D-700: it costs mesh airtime and loses the shared core.
- **Memo only, with no lanes:** cases that don't bind would pay 120 to 400 cycles every frame.
- **Native range tables in the VM:** zero RAM, but O(log R) per call and group-specific. The owner asked for a general linker.

The lane bake is the owner's suggestion, "evaluate once per map into a per-LED result". It keeps the linker general, because any LED_CONST import bakes the same way, and it bounds the worst case at one dispatch.


### 3.11 PR-3 implementation notes (measured)

**Where the code lives.** `firmware/player_app/gm.rs` (bake, keep, the module store's recency table, `handle_submit_module`), `ffi.rs` (`bind_arena_src`, deck B's reservation, list_effects), `fxdbg.rs` (`SECTION_LINK`), `main.cpp` (`/lfs/gm`, the read-ahead, `[gm]` log lines), `mesh_blob.rs` (the module share).

**Bake time on the C6** (2048 LEDs × 6 LED_CONST slots over fragmented groups, `:led_groups_netstack` step 7, from the `[gm] bake` serial line): **17.8 ms** for the module upload and for the effect load (21 048 B of lanes; 13.4 ms in a build that kept a second, leaner evaluator for the id-dependent runs, dropped to fit the netstack app slot). That is under one frame, so it is not split across frames; the frame it lands in starts up to that much late (no cut-out).
- The first build baked LED by LED (`Module::eval` per LED per slot): **70 ms**, about 900 cycles per evaluation, two frames late. `bake_lane` now bakes by runs: one traced evaluation finds the ids that take the same path through the module's compare tree; a constant result fills the run, and an id-dependent one (a `group_t` ramp, a table lookup) runs only the code after the path's last branch for the rest of the run. Same values bit for bit (`run_length_bake_matches_per_led_eval` checks every LED of random modules against the per-LED evaluation), about 4× faster here.
- The estimate in §3.7 (150 to 400 cycles per LED per slot) was low for per-LED evaluation; by runs the cost is per run, plus a few instructions per LED for ramps and tables.

**RAM.** Lanes come out of the deck's `FX_ARENA` slice, between the buffers and the memo cache; no new static RAM (`FX_ARENA` is unchanged; the lanes take the room the memo cache would otherwise use). The only heap is the module read-ahead (≤ 4 KiB, freed when the load takes it). On the C6 (`:led_groups_netstack`, rig 2) the minimum free heap was 26 992 B before the 2048-LED bake and 26 432 B after it.

**Flash.** The C6 netstack app grows about 15 KB (the module interpreter and link about 7.6 KB, the store and bake about 4.5 KB, the mesh share about 1.5 KB). That left it 208 B inside `//firmware/loader:layout_test`'s 64 KiB slot headroom, after cuts in this PR (one interpreter for tracing and evaluation, one gateway branch for modules and effects, one flash reader). The next firmware feature needs room found first.

**Departures from §3.7 / §5:**
- The 12-entry recency table lives in Rust (`gm::GmLru`) and orders by a bind counter, not milliseconds; main.cpp seeds it from the `/lfs/gm` listing at boot and deletes the file it evicts.
- Lanes cover the map's LED count (the strips' sum when there is no map), capped at `FX_TOPO_CAP`, not `FX_MEMO_LEDS`.
- A new map clears the group definitions, so it marks linked decks STALE too (not only submit_groups); the lanes keep rendering until a module for the new groups arrives.
- The module is read from flash ahead of the player mutex (the effect's own read-ahead pattern) into a transient heap buffer (≤ 4 KiB), so the flash read never holds the render task; a module that isn't stored is remembered too, so the load doesn't open the flash under the mutex to find nothing. The bake itself runs under the mutex, between frames.
- The bake is by runs (above), a change inside `fx_vm::link`; the API and the region layout are PR-2's.
- On a gateway, a `mesh_send{submit_module}` is checked and shared to the named members only; the gateway never links it itself.

---

## 4. Group-module generation and the compiler front end (PR-2)

### 4.1 Front end (`fx_compiler/src/lib.rs`)
- The four names are parsed like `texture_call` (lib.rs:3702): name, `(`, **one string literal** (`Tok::Str`), `)`.
- Each one emits `CALL_IMPORT slot`, interning `(symbol) → slot` in a new compiler field `imports: Vec<ImportDef>`.
- Types: `in_group` is `Ty::Bool`, `group_index` and `group_count` are `Ty::Int`, `group_t` is `Ty::Float`.

Diagnostics (errors), with exact text:
- `"<fn>() takes one group name in quotes, e.g. <fn>(\"tips\")"` for a non-literal or a wrong argument count.
- `"group name '<p>': use 1-4 dot-separated names of a-z, 0-9 and _ (e.g. \"tips.tip3\")"`.
- `"<fn>() reads the current LED: call it in shade() or in a function shade() calls"` when `cur_fn` is `update`, `init` or `poll` (`in_per_led_code()` false). This applies to `in_group`, `group_index` and `group_t`. `group_count` is allowed everywhere except const initializers: it is not in `CONST_BUILTINS`.
- `"too many group queries (<n> > 32): reuse names or combine groups"`.
- In a driver (`poll` present): `"group queries are not available in drivers"`.

Output:
- `Compiled` gains `pub imports: Vec<ImportInfo>` with `pub struct ImportInfo { pub slot: u8, pub func: String, pub path: String, pub class: u8, pub ret: u8 }`.
- `finish()` writes the ext block (§3.1/3.2) and stamps format 6 iff `!imports.is_empty()`.
- The wide counts are always written in format 6.

No warnings for missing groups at compile time: compiling never sees a map. Warnings come from module generation (§4.3).

### 4.2 `lang.rs`
- Add four `LangEntry` items, category `"groups"`, `Kind::Builtin`, `Scope::Any`. The editor, docs pane and AI prompt pick them up through `bazel run //fx_compiler:fx_lang > web/src/effects/editor/lang-table.gen.ts`.
- The summaries and docs restate §1.3, including the overlap rule and the missing-group values.
- `cost`: `"0 when memoized, ~40 cycles otherwise"`.
- The examples must compile with no warnings (the language has no `?:`). For example:
  - `"vec3 shade(Led led) {\n  if (in_group(\"tips\")) { return vec3(1.0, 0.4, 0.0); }\n  return vec3(0.0, 0.1, 0.4);\n}"`
  - `"float h = float(group_index(\"tips\")) / float(max(group_count(\"tips\"), 1));"`
  - `"float t = group_t(\"tips.tip3\");"`
- `tests/lang.rs` enforces the table.

### 4.3 Generator (`fx_compiler/src/groups.rs`, `fx_compiler/src/link.rs`)
```rust
// groups.rs: §1 reference semantics
pub struct GroupDef { pub path: String, pub ranges: Vec<u32>, pub color: u32 }   // flat [start,count,...]
pub struct Groups { pub map_id: String, pub groups: Vec<GroupDef> }
pub enum GroupFn { InGroup, Index, Count, T }
pub struct GroupIssue { pub path: Option<String>, pub code: &'static str, pub msg: String }  // codes as ledGroups.ts
pub fn groups_from_json(s: &str) -> Result<Groups, String>;   // {"map_id":..,"groups":[{"path":..,"ranges":[..],"color":0}]}
pub fn validate(g: &Groups, led_count: u32) -> Vec<GroupIssue>;
pub struct Resolved { /* paths -> sorted members, children */ }
pub fn resolve(g: &Groups, led_count: u32) -> Resolved;
impl Resolved {
    pub fn exists(&self, path: &str) -> bool;
    pub fn eval(&self, f: GroupFn, path: &str, led: u32) -> i32;   // encoded (bool 0/1, int, q)
}

// link.rs: the module generator
pub struct SlotOut { pub slot: u8, pub sym: String, pub state: &'static str /* "ok"|"missing"|"dropped" */,
                     pub encoding: &'static str /* "const"|"tree"|"bitmap"|"i8"|"i16"|"u16" */, pub bytes: usize, pub lane_bits: u8 }
pub struct ModuleOut { pub fxm: Vec<u8>, pub module_hash: u32, pub import_hash: u32, pub slots: Vec<SlotOut>,
                       pub missing: Vec<String>, pub warnings: Vec<String> }
pub fn imports_of(core_fxb: &[u8]) -> Result<Vec<ImportInfo>, String>;
/// fxm is EMPTY when no slot resolved to anything (nothing to send: every slot is default).
pub fn group_module(core_fxb: &[u8], groups: Option<&Groups>, led_count: u32, groups_hash: u32, max_bytes: usize) -> Result<ModuleOut, String>;
```

**Algorithm**, per slot `(fn, path)`:
1. If the path does not exist, the slot is `entry = 0xFFFF`, the path goes into `missing`, and the slot state is `missing`.
2. `group_count`: emit `PushConst k; Ret 1` with `lane_bits = 0`.
3. LED_CONST: compute `v[id] = eval(fn, path, id)` for `id` in `0..led_count`. Let `d` be the default. Build **runs**, the maximal id intervals where:
   - BOOL/INT: `v` is constant;
   - UNIT: the ids are consecutive members, so rank rises by 1.
   Gaps (`v == d`) are their own runs.
4. Encode each function both ways and keep the smaller:
   - **tree:** a balanced binary search on run boundaries. Each internal node is `LoadLocal 0 1; PushConst b; BrCmpI lt, rel` (10 B, plus a 4 B const deduped in the pool).
     - BOOL/INT leaves are `PushConst v; Ret 1` (5 B).
     - UNIT leaves compute `((id + (r0 − lo))·65535 + (n−1)/2)/(n−1)` with `LoadLocal, PushConst, AddI, PushConst, MulI, PushConst, AddI, PushConst, DivI, Ret` (21 B). UNIT trees are only allowed when `n ≤ 32768`, so i32 cannot overflow; otherwise use a table.
   - **table** over the span `[lo, hi]` of non-default ids. The code is a bounds check plus `LoadTab` (~30 B). The data is BOOL bitmap `ceil(span/8)`, INT i8 `span` (or i16 `2·span`) and UNIT u16 `2·span`.
5. `lane_bits`: BOOL is 1; INT is 8 if every value is in −128..127, else 16; UNIT is 32.
6. The const pool is deduped. Data blobs are concatenated.
7. If the total exceeds `max_bytes`, set the **largest** LED_CONST slot to `0xFFFF`, state `dropped`, and warn `"group '<p>' is too fragmented for <fn>() on this fixture (module <n> B > <max> B); it reads as empty there: group fewer, longer LED runs"`. Repeat until it fits.
8. If every slot is `0xFFFF`, return an empty `fxm`.

**Sizes**, with 2048 LEDs and up to 64 children:

| Function | Contiguous group(s) | Worst case (fragmented) |
|---|---|---|
| `in_group` | ~45 B (2 nodes, 3 leaves) | bitmap 256 B + 30 |
| `group_index` over 64 adjacent contiguous children | tree ~1.25 KB (65 nodes + 66 leaves + consts) | i8 table 2048 + 30 B |
| `group_t` | ~65 B | u16 table 4096 + 30 B, over the C6 cap: dropped with the warning on C6, kept on P4 |
| `group_count` | 9 B | 9 B |
| A module for a typical effect (3–6 queries, contiguous groups) | 150–1500 B | |

Module header: 24 + 4·n_slots.

A module of ≤ ~150 B rides one mesh relay packet (§5.2). Larger ones go as a mesh blob (≤ 10 KiB).

**Wasm exports:**
- `fx_compiler/bin/wasm_lib.rs`:
  - `CompileResult::imports() -> String` (JSON `ImportInfo[]`);
  - `fx_group_module(core_fxb: &[u8], groups_json: &str, led_count: u32, groups_hash: u32, max_bytes: u32) -> GroupModuleResult` with `ok()`, `fxm() -> Vec<u8>` and `report() -> String` (JSON of `ModuleOut` minus `fxm`);
  - `fx_group_eval(groups_json: &str, led_count: u32, func: &str, path: &str) -> Vec<i32>`;
  - `fx_groups_check(groups_json: &str, led_count: u32) -> String`.
- `firmware/fx_vm/bin/wasm_lib.rs`:
  - `FxPreview::link_module(&mut self, fxm: &[u8], led_count: u32, groups_hash: u32) -> String` (JSON `LinkReport`), `FxPreview::clear_link(&mut self)`;
  - the same two methods on `FxReplay`.
  - Link memory is a `Vec<u8>` owned by the wrapper, sized `link_bytes_all_lanes`, so the preview never takes the LIVE path unless asked.
  - Test hook: `link_module_forced(fxm, led_count, groups_hash, mode)` with mode 0 auto, 1 force LIVE, 2 force DEFAULT.
- **CLI** `fx_compiler/bin/fx_compile`: `--groups <groups.json> --leds <n> [--groups-hash <hex>] [--module-max <bytes>] --module-out <path.fxm>`. It writes the module next to the `.fxb`, prints `ModuleOut` warnings, and exits 0 even when groups are missing.
- **TS** (`web/src/fx/preview.ts`):
  ```ts
  export interface GroupModuleOut { fxm: Uint8Array; moduleHash: number; importHash: number; slots: SlotOut[]; missing: string[]; warnings: string[] }
  export function generateGroupModule(coreFxb: Uint8Array, groups: LedGroupsDoc | null, ledCount: number, groupsHash: number, maxBytes: number): GroupModuleOut;
  export function fxbImports(fxb: Uint8Array): ImportInfo[];
  class FxPreview { linkModule(fxm: Uint8Array, ledCount: number, groupsHash: number): LinkReport; clearLink(): void }
  ```

---

## 5. Deploy and mesh (PR-3 device side; PR-4 host side)

### 5.1 Plain single-fixture deploy (agent and app)
1. Compile the core once per firmware toolchain (`agent/src/toolchain.ts`, unchanged).
2. If `compiled.imports.length > 0`:
   - require feature `fx_link`, else fail: `"<player>: this firmware can't run effects that use LED groups: update the firmware"`;
   - read the device groups (`groupsFor(session)`: pull `get_stored_map`, cache by `groups_hash`);
   - `generateGroupModule(core, groups, ledCount, groups_hash, maxBytes)`, where `maxBytes` is 16384 if the device has `fx_wide`, else 4096;
   - if `fxm` is not empty, `submit_module` **before** `submit_effect`, so the load links the first frame.
3. Then `submit_effect` as today: deck A, hold, or deck B for the in-step path.

The host keeps `lastModule[playerId][importHash] = moduleHash` and skips re-sending when the hash matches and `groups_hash` has not changed. If unsure, send: modules are small.

### 5.2 Mesh (several players, one gateway each; `agent/src/meshDeploy.ts`, `web/src/net/meshEffect.ts`)
1. **Members' groups.** The gateway does not relay bulk reads, so a member's groups come from the host cache (§2.7 `deviceGroups` / agent `groups-cache.json`), keyed by MAC.
   - A member with no cache entry is treated as having no groups. The deploy warns: `"groups of <member> are unknown to this host: connect to it once (or open its map in the app) so group effects use them"`.
2. **Modules first.**
   - Group the targets by `module_hash`.
   - For each distinct module: `mesh_send{ targets{nodes: [≤8 node ids]}, inner: submit_module, skip_gateway: true, want_reply: true }`. The gateway's own module goes direct (`submit_module`).
   - Wait for the `mesh.result`. A member answering `0xb020 stale_module` is reported as `"<member>'s groups changed since this host last saw them: reconnect to refresh"`. Its slots stay at their defaults, and the deploy continues.
3. **Core once.** The existing share (`meshShareEffect` / M6 cue then `apply_at`) is **unchanged**. Every member links on load, using the module it already holds.

Firmware (PR-3):
- `firmware/mesh/src/gateway.rs`: `arm::SUBMIT_MODULE = 144`, added to `RELAYED`.
- `firmware/mesh/src/blob.rs` and `firmware/player_app/mesh_blob.rs`: a blob may carry a `submit_module` frame. Such a blob is dispatched on arrival (flag `NOW`, never staged or switched), and only to its targeted nodes.
- Member error codes in `MeshResult`:
  - `0xb020` STALE_MODULE;
  - `0xb021` BAD_MODULE;
  - `0xb022` MODULE_TOO_LARGE.
  These go in `firmware/player_app/mesh_blob.rs` next to `LATE = 0xb011`, mirrored in `web/src/net/meshEffect.ts`.
- Catch-up and reboots: a member reloads the gateway's core (as today) and finds its own module in `/lfs/gm` by import_hash.

**Airtime per deploy:** one core (≤ 4 KiB) plus Σ over distinct modules (typically 0.1 to 1.5 KB each). The per-fixture-compile alternative costs N × core. Re-deploying an edited effect with the same imports sends 0 module bytes.

### 5.3 Tool results (agent; PR-4)
- **`compile_effect`** per player adds:
  ```json
  "groups": { "used": ["tips","core.face1"], "imports": [{"slot":0,"fn":"in_group","group":"tips"}],
              "missing": ["core.face1"], "module_bytes": 212, "encodings": {"tips": "tree"} }
  ```
  `missing` is computed against the player's cached or pulled groups. If unknown, it is `"unknown"`.
- **`deploy_effect`** per player adds:
  ```json
  "groups": { "link": "ok"|"no_groups"|"partial"|"stale"|"no_module", "module_bytes": 212, "module_hash": "1a2b3c4d",
              "missing": ["core.face1"], "dropped": [], "live_slots": 0 }
  ```
  - The link state is read back with `list_effects` after the load, when the device has `fx_link`.
  - There is a top-level `"group_warnings": [ "group 'core.face1' is missing on lamp-2, lamp-3: in_group() is false, group_index() -1, group_count() 0 and group_t() 0 there", … ]`, aggregated per group across players.
  - The deploy still succeeds.
- **`preview_effect`:**
  - With one player, it links that player's module into `FxPreview`, so the preview matches the device.
  - With a room, it links each fixture's own module.
  - It returns `group_warnings` the same way.
- **`estimate_effect`** adds the finding `"group queries outside memoized code cost ~40 cycles per call per LED"` when a `CallImport` sits in a helper or update.
- **`compare_with_preview`** regenerates the module from the pulled groups. If its hash ≠ the device's `StoredEffect.module_hash`, the verdict is `inputs differ: group module (device <h1>, host <h2>)`.
- **`save_effect` / library:** unchanged. The library stores source.
- **Device effect store:** `submit_effect{store:true}` of a core with imports also sends its module.

### 5.4 `web/src/fx/groupLink.ts` (PR-1 stub, PR-4 implementation; shared by the agent and the app)
```ts
export interface DeviceGroupsInfo { mapId: string; ledCount: number; groupsHash: number; groups: LedGroupsDoc | null }
export interface LinkTarget { id: string; name: string; groups: DeviceGroupsInfo | null; node?: number; maxModuleBytes: number }
export interface TargetLink { target: LinkTarget; module: GroupModuleOut | null; missing: string[]; dropped: string[] }
export interface LinkPlan { coreFxb: Uint8Array; importHash: number; perTarget: TargetLink[]; warnings: string[] }
export function planLinks(coreFxb: Uint8Array, targets: LinkTarget[]): LinkPlan;
export function groupWarnings(plan: LinkPlan): string[];                     // the aggregated lines of §5.3
export async function sendModuleDirect(client: DeviceClient, l: TargetLink): Promise<void>;
export async function sendModulesViaMesh(gateway: DeviceClient, plan: LinkPlan): Promise<MeshModuleReport>;
export async function readDeviceGroups(client: DeviceClient): Promise<DeviceGroupsInfo>;
export interface RelinkReport { decks: { deck: number; effectId: string; link: string }[]; skipped?: string }
/** After set/submit groups: fetch each loaded deck's core (GetFxSnapshot SECTION_PROGRAM),
 *  regenerate its module for the new groups and submit it. Stored-but-unloaded effects are
 *  relinked when next deployed (§13 risk R6). */
export async function relinkAfterGroupsChange(client: DeviceClient, doc: LedGroupsDoc): Promise<RelinkReport>;
```

---

## 6. Agent (PR-4)

- **`summarize()`** (`agent/src/session.ts:3406`) adds
  ```json
  "groups": { "count": 18, "hash": "1a2b3c4d",
              "tree": [ {"path":"core","leds":180,"children":["face1",...,"face6"]},
                        {"path":"tips","leds":120,"children":["tip1",...,"tip12"]} ] }
  ```
  It covers the top two levels and at most 64 entries. It is `null` when there are no groups. `fixture/summary` serves the same.
- **`plot_fixture`:**
  - `color_by` gains `"group"`, and there is a new optional `group: string` (a parent path; the default is the top level).
  - LEDs are coloured by the child of `group` they belong to, using `group_index` semantics so overlap goes to the first child. Colours come from `LedGroup.color`, or `autoColor`. Non-members are grey.
  - The legend lists `path: n LEDs`.
  - `agent/src/fixtureplot.ts` gets `ColorBy` += `"group"`; `buildScene(fixtures, colorBy, opts?: { group?: string })`.
- **`export_map` CSV** (`web/src/geom/mapExport.ts`): append a column `groups` **after** the existing columns, so existing indices stay stable. It holds the `;`-separated leaf paths containing the LED, in list order, e.g. `core.face2;glow`; empty if none. LXF is unchanged.
- **New tools** (`agent/src/server.ts`):
  - **`get_groups { players }`** returns per player `{ map_id, groups_hash, led_count, groups: [{path, leds, ranges: [[start,count],...], color, children}], tree_text }`. `tree_text` is an indented outline with counts, for the model to read.
  - **`set_groups { groups: [{ path, ranges?: [[start,count]], leds?: number[], color?: "#rrggbb" }], mode?: "replace"|"merge"|"delete", copy_from?: string, players }`**
    - `replace` (the default) overwrites the fixture's groups. `merge` replaces or adds the given paths. `delete` removes the given paths and their descendants.
    - `copy_from` copies another player's groups. The map_id is rewritten to each target's, and the copy is refused if any id ≥ the target's LED count.
    - It validates with `validateGroups` and normalizes, then `submit_groups`, updates the cache, and calls `relinkAfterGroupsChange`.
    - It returns `get_groups`' shape plus `relinked`.
    - It needs a direct session: a mesh member that isn't connected gets `"connect to <member> directly to change its groups"`.
    - Description rule: **ask the user before replacing or deleting existing groups.** This is added to the MCP instructions, like the keypoint rule.
  - **`suggest_groups { kinds?: ("tips"|"core"|"faces"|"segments"|"channels"|"bands")[], max_groups?: number (default 64), players }`**
    - It **proposes only**. It returns `{ groups: [{path, ranges, leds, why}], stats: {fragmentation: {path: runs}}, plot: PNG }`, where the plot is the proposal drawn as `color_by: "group"`.
    - It never writes. The model calls `set_groups` after the user agrees.
- **Heuristics** (`web/src/geom/groupSuggest.ts`, pure, also used by the app's "Suggest" button):
  - Inputs: positions (mapped plus interpolated), topology (segments, associations, branch points), LED order, channels.
  - **tips:**
    - With topology: segments with a free end (`a == -1 || b == -1`) or a degree-1 node, whose free end is ≥ 1.15 × the median LED radius from the centroid.
    - Without topology: LEDs with radius ≥ the 80th percentile, split into components by id adjacency (consecutive ids within 2.5 × the median neighbour spacing).
    - Each tip is `tips.tipK`, with K by lowest LED id, starting at 1.
  - **core:** every LED not in a tip.
  - **faces:** core LEDs projected to unit directions from the centroid; spherical k-means for k ∈ {4, 6, 8, 12, 20}, choosing the best mean silhouette (ties go to the smaller k); clusters smaller than 3 LEDs merge into their nearest neighbour.
    - Each face is `core.faceK`, ordered by lowest id.
    - Faces are tested on a synthetic dodecahedral shell and must recover 12 ± 0.
  - **segments:** `seg.s<i>`, one per topology segment.
  - **channels:** `ch.ch<c>` from the hardware config.
  - **bands:** `bands.b0..b3`, quartiles of height (+y).
  - Each proposal reports its id-run count, because many runs make a bigger module.
- **Web AI prompt** (`web/src/effects/ai/system-prompt.ts`):
  - When the editor has a target fixture with groups, append a block:
    ```
    FIXTURE GROUPS (use in_group("p"), group_index("p"), group_count("p"), group_t("p")):
      core (180 LEDs): face1..face6
      tips (120 LEDs): tip1..tip12
    ```
    It is capped at 40 lines.
  - The builtin table updates automatically from `lang-table.gen.ts`.
  - The `buildSystemPrompt` input type gains `fixture?: { groups?: GroupTreeLine[] }`.
- **Skill docs:**
  - `agent/skill/effect-language.md`: a "Groups" section with the four built-ins, the semantics table and the missing-group behaviour.
  - `agent/skill/geometry.md`: "Finding and defining groups". The workflow is `get_groups` → `suggest_groups` → confirm with the user → `set_groups` → `plot_fixture color_by:"group"`.
  - `agent/skill/SKILL.md`: the tool list.
  - A new example `agent/skill/examples/group_tips.fx`, in which tips glow from base to tip using `group_index` and `group_t` per tip. It needs per-tip names or D6.

---

## 7. App editor UX (PR-5)

Placement: the **Map Detail** screen (`web/src/ui/screens/mapDetail.ts`) gets a fourth panel, `PanelId = "none" | "xform" | "topo" | "mesh" | "groups"`, with a "Groups" action tile next to Topology. New files:
- `web/src/ui/screens/groupsPanel.ts` and `groupsPanel.css.ts`: the tree;
- `web/src/ui/screens/groupSelect.ts`: selection mode, with its pure selection model in `web/src/ui/screens/groupSelectModel.ts`;
- `web/src/ui/screens/groupSheets.ts`: the name/nest/colour sheet, the delete confirmation and the device send sheet.

mapDetail.ts only wires them; it is already 1034 lines.

**MapView additions** (`web/src/ui/mapview.ts`):
```ts
setGroupColors(colors: (string | null)[] | null): void;      // per map.leds index; null = dim grey
setSelectedLeds(ids: ReadonlySet<number> | null): void;      // ring highlight (by LED id)
setSelectionTool(tool: "off" | "tap" | "lasso" | "box", onSelect: (ids: number[], op: "add" | "remove" | "toggle") => void): void;
screenPositions(): { id: number; x: number; y: number; depth: number }[];  // last drawn, CSS px
```
- While a tool other than `"off"` is active, one-finger and mouse drags draw the lasso or box instead of orbiting.
- Orbit moves to two fingers (touch) or the right/middle button (mouse), plus the existing orbit buttons.
- The tap pick reuses the ~14 px nearest pick.

**Flow:**
1. **Groups panel (tree).**
   - Rows are indented by depth. Each row shows a colour swatch (tap it to recolour), the segment name, the LED count, and an overflow "⋯" button.
   - The overflow menu, in a sheet on phone and a popover on desktop, has: Edit LEDs, Rename, Add child, Move under…, Colour, Delete.
   - Tapping a row **focuses** it: its members are lit in its colour and the others are dimmed.
   - While the panel is open, the viewport is coloured by group: each LED takes the colour of `leafGroupOf`, and LEDs in no group are grey.
   - The panel footer has exactly two buttons, at least 8 px apart: **"New group"** (secondary) and **"Save"**, which is greyed until dirty, like the topology Save. When the map is linked to a device and the device has `led_groups`, a "Send to device" row appears below as its own full-width button, not crammed beside the others.
   - There is a "Suggest groups" link button in the empty state and in the overflow of the panel header. It opens the proposal sheet (groupSuggest.ts results) with checkboxes and "Add selected".
2. **New group / Edit LEDs** is a dedicated **selection mode**, the multi-step flow:
   - The panel hides. The viewport takes the full screen, and a bottom toolbar shows:
     - Row 1, tools as icon+label chips: **Tap**, **Lasso**, **Box**, **Segment** (tap an LED to select its whole topology segment, from `LedAssociation`), **Range** (opens a small sheet: from id, to id).
     - Row 2: a segmented **Add / Remove** control; **Invert**, the complement within the LEDs of the map; **Clear**; a "**N LEDs**" counter; **Next** (primary).
   - A toggle chip **"Nearest side only"** keeps only LEDs whose view depth is ≤ the fixture centroid's depth. It is on by default for lasso and box, which suits shell faces.
   - Edit LEDs on an existing group starts from that group's **direct** members. The members it inherits from children show as non-editable rings.
   - **Next** opens the **Name sheet**, step 2: a name field (live slug preview, with the error text from `validateGroups`), the parent (a picker of existing paths, or "top level"), and the colour (12 palette swatches plus "Custom…", which uses `hsvPicker`). Then **Create**.
3. **Rename / Move under…:** a sheet. It changes the path prefix of the group and **all its descendants**. The order is preserved.
4. **Delete:** a confirmation sheet, "Delete 'tips' and its 12 subgroups (120 LEDs)?". Delete removes the group and its descendants.
5. **Save** writes `mapStore.setGroups(mapId, doc)`, normalized.
   - **Send to device** (in its own sheet) shows a diff summary (added, removed and changed groups), then `client.submitGroups` and `relinkAfterGroupsChange`. It reports per deck "Relinked 'aurora' on deck A" or the warnings.
   - When the device's `groups_hash` differs from the local hash (checked on screen load if connected), the panel shows "Device has different groups" with **Use device's** and **Send mine**, as two buttons on separate rows on phone.
6. **Re-map carry-over** (D1): after a new capture replaces a map with the **same LED count**, `capture.ts` (`pushMapToDevice`, :2633) re-submits the previous groups with the new `map_id` and toasts "Kept 18 LED groups".

**Layout:**
- **Phone (390 px):**
  - The viewport is the top 55 vh. The panel is the bottom drawer, as with the existing panels.
  - The selection toolbar has two rows. Every control is at least 44 px tall with at least 8 px gaps; labels may wrap under icons.
  - Sheets use `Sheet()` from `web/src/ui/kit`.
- **Desktop (1280 px):**
  - The panel is docked on the right (existing `detail-panel`, 360 px).
  - The selection toolbar is one floating row centred at the bottom of the viewport.
  - Keyboard: L lasso, B box, T tap, I invert, Esc cancel, Enter next.
- Both dark and light themes use the existing tokens (`web/src/ui/kit/tokens.css`). Group colours get a 1 px outline in light theme for contrast.

**Screenshot check (acceptance):**
- Use the Playwright screenshot tool, at 390×844 and 1280×800, in dark and light: 4 combinations × 6 states.
- The states are:
  - the tree with nested groups;
  - focus on one group;
  - lasso in progress;
  - the name sheet with a slug error;
  - the delete confirmation;
  - the device-mismatch banner.
- Review each against the owner's rules: no crammed buttons, ≥ 8 px spacing, multi-step flows in their own sheet.

**App effect send paths** (PR-5):
- The effect editor's "Send to device" (`effectEditor.ts`), `effectTune.ts`, `playMode.ts`, `showMode.ts` and the stored-effects store action use `groupLink.planLinks` and `sendModuleDirect` / `sendModulesViaMesh` before `submitEffect` / `meshShareEffect`, and show `groupWarnings` as a toast with "Details".
- The in-app preview (`web/src/fx/preview.ts` callers) links the target fixture's module.

---

## 8. Version and compatibility matrix

| Host \ Firmware | old (no `led_groups`) | PR-1 (`led_groups`) | PR-3 (`fx_link`) |
|---|---|---|---|
| old app / old agent | unchanged | unchanged (ignores new bundle fields) | unchanged; group effects can't be authored |
| new host, effect without groups | unchanged (format ≤ 5) | unchanged | unchanged |
| new host, effect with groups | refuse: "update the firmware" (D2) | refuse: "update the firmware" (`fx_link` missing) | deploy with modules |
| new host, set_groups | refuse: "update the firmware to store groups"; the app keeps them locally | stored and echoed | stored, echoed, relinked |

`pi/player_rs`: runs format-6 cores with defaults and advertises neither feature, so hosts refuse group effects there with the same message. Support is a follow-up.

---

## 9. Files touched (by PR)

See §11 for the boundaries. This section lists the non-obvious places.

- **Opcode sites:** §3.3.
- **`.fxb` header parsers:** §3.1.
- **Host stubs for new C++ hooks** (`lm_groups_read`, `lm_gm_fetch`): every rdep of `player_ffi_host`.
- **`firmware/player/tests/phone_client_frames.rs`:** both exhaustive matches.
- **Golden and Pydantic:** `StoredEffect` and `StoredMapChunk` are effect/map arms in `web/src/net/proto.ts`, not in `proto_examples.py`. Check with `grep -n "stored_map_chunk\|effect_list" pi/server/proto_examples.py`. If they are present, regenerate `web/tests/golden_proto_frames.json` with `bazel run //pi/server:gen_proto_golden`.

---

## 10. Testing

### 10.1 Shared conformance
- **`shared/testdata/ledgroups/*.json`** (PR-1): ≥ 8 cases. Each holds `{ groups, led_count, queries: [{fn, path, values: [per LED encoded]}], groups_hash }`.
  - Cases: the radiolarian example (§1.3), overlap, implicit parents, empty group, missing path, a single-LED group, a 2048-LED fragmented group, and a 4-deep nesting.
  - Read by `fx_compiler/tests/groups.rs` (Rust reference), `web/src/geom/ledGroups.test.ts` (TS) and `firmware/store/tests/groups.rs` (the device validator accepts the valid cases and rejects the invalid ones).
- **`groups_hash` parity:**
  - TS `groupsHash(encode(doc))` == the case's value == the hash the device computes.
  - `firmware/player_app/tests/ffi.rs`: submit_groups, then get_stored_map shows `has_groups` and the same hash.
- **Module golden:** `fx_compiler/tests/testdata/groups_core.fx`, its expected `.fxb` ext block bytes, and the expected `.fxm` bytes for the radiolarian groups. This freezes the format.

### 10.2 Compiler (PR-2; `fx_compiler/tests/groups.rs`, `tests/lang.rs`)
- Format 6 is stamped iff a group query exists. Corpus effects are byte-identical before and after PR-2: `fx_compiler/tests` already has corpus compiles; add an assertion that their `.fxb` hashes are unchanged.
- Each diagnostic in §4.1 has a test.
- Slots dedupe, ordered by first use.
- `disassemble` shows the import table and `CALL_IMPORT n ; sym`.
- **Memo:**
  - `return in_group("tips") ? …` (if form) puts `CALL_IMPORT` inside a `MemoReport.cached` item;
  - `group_count` in shade gets hoisted;
  - group calls in a helper are not transformed.
- The `optimizer_preserves_output` differential test gains group effects, run with a linked module.
- Generator:
  - for every conformance case and every LED, `Module::eval` equals `Resolved::eval`;
  - tree and table encodings agree;
  - the size cap drops the largest slot with the exact warning;
  - an empty `fxm` when nothing resolves.

### 10.3 VM linker (PR-2; `firmware/fx_vm/tests/link.rs`, `tests/vm.rs`)
- `Module::parse` never panics: a proptest or fuzz loop over 100k random and mutated modules. Backward branches, bad const indices and odd `LoadLocal` operands are rejected.
- **Differential:** random groups (≤ 64 groups, ≤ 2048 LEDs), random group effects, all LEDs over 3 frames. These must be bit-identical:
  - (a) lanes;
  - (b) forced LIVE;
  - (c) the expected values from `Resolved::eval` through `decode`;
  - (d) the memo cache bound vs unbound.
- **Mismatches:**
  - an import_hash mismatch gives defaults;
  - a stale groups_hash gives defaults;
  - an unbound format-6 program gives defaults;
  - `Partial` when `mem` is too small, with the slots that fit still correct.
- The `classify()` audit includes op 132.
- `fx_jit` `op_len` test; `fx_aot` lowers `None` for a program with `CallImport`.

### 10.4 Device host tests (PR-1, PR-3; `firmware/player_app/tests/`)
- **PR-1:**
  - submit_groups: ok, `map_mismatch`, `bad_groups`, `groups_too_large`;
  - persisted and echoed (`ffi.rs` tests through the host player);
  - a new map clears the groups;
  - sharded kind GROUPS;
  - `envelope_size.rs` stays green.
- **PR-3:**
  - submit_module: ok, `bad_module`, `stale_module`, `module_too_large`;
  - the arena layout with buffers, lanes and memo, including a deck-B reservation;
  - `memory_bounds.rs` / `memory_workloads.rs` with a 2048-LED map plus a 3-query effect: min free heap does not drop (lanes come out of FX_ARENA);
  - `list_effects` link fields;
  - SECTION_LINK;
  - the module store with LRU 12 (host fs fake);
  - boot replay order (map, topology, groups, effect) links from the store.

### 10.5 Web (PR-1, PR-4, PR-5; `bazel test //web:unit_tests`)
- `ledGroups.test.ts`: conformance, normalize, slug, `idsToRanges`, natural sort.
- `mapStore` groups round-trip; `.binpb` and library bundle round-trips keep the groups; an old bundle decodes.
- `groupLink.test.ts` (PR-4): `planLinks` warnings text; mesh module batching by hash (≤ 8 nodes per send); stale-member reporting; skip-resend logic. Uses a mock client.
- `groupSelectModel.test.ts` (PR-5): lasso point-in-polygon, box, invert, add/remove, nearest-side filter, rename and move of a path prefix with descendants.
- `fxbTextures` / `costModel` / `fxDebug` parse a format-6 `.fxb` (header length 24 + ext).
- Preview: `FxPreview.linkModule` output equals the expected per-LED colours for a fixture effect.

### 10.6 Agent (PR-4; `agent/` tests)
- `summarize` groups block; `plot_fixture color_by:"group"` (scene colours); `export_map` `groups` column.
- `set_groups` validate, normalize, submit, relink (mock session); `copy_from`; the `mode` variants.
- `suggest_groups` on synthetic fixtures:
  - a radiolarian (dodecahedral shell with 12 spikes) gives 12 tips and 12 faces;
  - a straight strip gives no tips;
  - with and without topology.
- `deploy_effect`: modules are sent before the effect; `group_warnings` aggregation; old firmware is refused.

### 10.7 HITL (PR-3; `pi/hitl/harness/`)
- **`hitl_led_groups.py`** plus `led_groups_core.py`, target `:led_groups_netstack`, tags `hitl`, `manual`, `HITL_SKU=esp32c6`. It follows the `hitl_effect_store.py` pattern. Steps:
  1. Reserve, flash with fs erase, provision, tunnel wss. Assert the features include `led_groups` and `fx_link`, and `fxb_format ≥ 6`.
  2. Upload a 60-LED map. `submit_groups`: `tips.tip1 = [10,10]`, `tips.tip2 = [40,5]`, `core = [0,10, 20,20, 45,15]`. Read `groups_hash` via `get_stored_map{max_len:1}`.
  3. Compile `led_groups.fx` with `fx_compile --groups … --leds 60 --groups-hash <h> --module-out`. The effect is red if `in_group("tips")`, otherwise blue, with green scaled by `group_t("tips.tip1")`. Then `submit_module`, then `submit_effect`.
  4. `fx_debug` pause, then `get_fx_snapshot SECTION_OUTPUT`. Assert that ids 10..19 and 40..44 are red-dominant, everything else is blue-dominant, and green rises across 10..19. `list_effects` shows link OK and the module hash.
  5. Reboot (`hitl-monitor --reset`). After reconnect, the snapshot is the same: the module came from `/lfs/gm`.
  6. `submit_groups` with `tips.tip1 = [12,3]`: the state is STALE and the old output stays. Re-send the module: the new output matches.
  7. A module whose `groups_hash` is wrong gives `stale_module`.
  8. A missing group: a second effect uses `in_group("nope")`. It deploys and renders all blue.
- The verdict follows the HITL gate rules: infrastructure problems are SKIP; a reached DUT that fails is FAIL; a rig that is down fails CI. The DUT serial log is captured on FAIL.
- **Performance:** `fx_bench` gets a groups mode. Add `pi/hitl/harness/benchmarks_groups/` with its own filegroup, so it is not mixed into the calibration set, and the target `:fx_bench_groups_netstack`. `fx_bench.py --groups <json>` uploads the groups and each effect's module. The effects:
  - `grp_base.fx`: the same as G1 with `led.idx < 30.0` in place of the group test.
  - `grp_memo.fx` (G1): `in_group` inside a memoized expression.
  - `grp_helper.fx` (G2): the same query inside a helper, so it uses the lane path.
  - `grp_helper_base.fx`: G2 with `led.idx < 30.0`.

  Acceptance, on per-LED cycles at 256 LEDs:
  - G1 ≤ base + max(3%, 15 cycles);
  - G2 ≤ helper_base + 60 cycles;
  - the existing fx_bench corpus on the PR-3 firmware is within the bench's existing regression gate against main. Effects without groups gain only one match arm.
- **Mesh:**
  - **Required:** a `firmware/mesh/meshsim` scenario `core_once_modules_unicast`. A gateway and 4 members, where 2 members have identical groups. Assert:
    - 3 module sends: 1 batched plus 2 single;
    - the core blob is fetched once per member;
    - every member links OK;
    - a stale member answers `0xb020`;
    - relay bytes equal core + Σ distinct modules.
  - **If a 2-DUT mesh rig is free:** extend `hitl_mesh_effect.py` with `--groups`. Each DUT gets different groups, and the snapshot check of step 4 runs on both. Optional for merge.

---

## 12. Docs
- `docs/design/led-groups.md`: PR-1 creates it from §0 to §10. PR-2 and PR-3 append their measurements (bake time, lane bytes, bench numbers).
- `docs/user-guide.md`: a "LED groups" section (PR-5).
- `docs/design/ram-budget.md`: one paragraph saying lanes come from FX_ARENA, with no new static RAM (PR-3).

---

## 13. Risks

- **R1. Arena pressure (C6).**
  - Lanes share `FX_ARENA` (24 KB) with buffers and memo. An effect with large per-LED buffers on 2048 LEDs can leave no room, so slots go LIVE or default (PARTIAL).
  - Mitigation: it is reported per deploy, and `estimate_effect` flags it.
  - UNIT lanes are 4 B/LED: prefer `group_index`, an i8, where it is enough.
- **R2. Bake time** of 5 to 30 ms at 2048 LEDs × 6 slots on the load frame. That is one late frame, not a cut-out. PR-3 must measure it; if it is above 33 ms, bake in chunks across frames with the slots at their defaults until done.
- **R3. `groups_hash` drift.** A different protobuf encoder could re-encode differently. Mitigation: hosts use the device-reported hash after a pull, and a golden test pins TS against the device.
- **R4. Fragmented groups** (lasso selections across wiring order) make large modules. `group_t` on a fragmented 2048-LED group exceeds the C6 cap and is dropped with a warning. The editor shows each group's run count ("12 runs"), and `suggest_groups` reports fragmentation.
- **R5. Module store eviction.** More than 12 distinct group cores (store, kiosk, power slots) evict the least recently bound module. A stored effect later loaded by the device itself (a schedule) then runs with empty groups and shows `FX_LINK_NO_MODULE` in `list_effects`. Follow-up: pin the modules of persisted cores.
- **R6.** Relinking after a groups change covers **loaded** decks only. Stored, unloaded effects relink the next time a host deploys or loads them.
- **R7.** Mesh members that the host never connected to get empty groups (warned). Changing a member's groups needs a direct connection.
- **R8. JIT/AOT.** `CallImport` splits JIT blocks, and AOT falls back to the VM for group effects in v1. Expect slightly lower JIT coverage in group-heavy shaders. The fx_bench groups mode measures it.
- **R9. Envelope guard.** The new `StoredEffect` fields may push the ServerMessage by-value size; the fallback is a zero-copy `list_effects` encoder (§2.4).
- **R10. `pi/player_rs`** (native host engine): group effects render empty there until it implements the two arms. Hosts refuse them there through the missing feature.

## 14. Decisions
- D-700: compile against each fixture's map, as a shared core plus per-fixture group module (fixed jump-table linker). Core broadcast, modules unicast.
- D-701: functions with dotted names.
- D-702: missing group → warn, treat as empty.
- D-703: full in-app editor in v1.
- D-704: the device drops groups when a new map arrives; the app re-sends them automatically if the LED count is unchanged, and otherwise asks the user to review them in the editor.
- D-705: on older firmware the deploy refuses on that lamp with "update firmware to use groups"; the other lamps still deploy. No host fallback build.
- D-706: add `group_child_t("tips")` in v1.
- D-707: the host keeps a copy of groups (map library); the device rejects a stale module (group hash mismatch) and runs the effect with empty groups plus a warning. No new mesh read.
- D-708: group edits relink the running effect immediately, between frames, with no restart or blip.
- Defaults set by the orchestrator (not owner-confirmed; easy to change):
  - overlapping children → `group_index` returns the first child in order;
  - child order = order written, with natural sort when there is no explicit order;
  - `group_t` outside the group = 0.
