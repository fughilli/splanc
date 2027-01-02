# Firmware RAM attribution dashboard

Grafana: `splanc.grafana.net/d/ram-attribution`. It shows the static and runtime RAM of every
shipping firmware image, one data point per main commit, down to objects and symbols, so a
RAM-down (or a regression) shows up as the commit and the symbol that moved.

| target              | image                                       | chip     |
| ------------------- | ------------------------------------------- | -------- |
| `esp32c6_netstack`  | the C6 player (release `esp32c6-ota-*.tar`) | ESP32-C6 |
| `esp32p4_player_c6` | the P4 player as released (tracker module)  | ESP32-P4 |
| `esp32c6_frontend`  | the P4 board's C6 front end (relay)         | ESP32-C6 |
| `esp32c3_netstack`  | the C3 player (build-only)                  | ESP32-C3 |

## Static attribution (`elfattr.py`, `snapshot.py`)

The images are linked without DWARF or a map file, so attribution goes by symbol.
`snapshot.py` asks Bazel for the image's ELF (`cquery --output_groups=elf`) and for the inputs
of its link action (`aquery 'mnemonic("CppLink", ...)'`: our `.a`s, the Rust static
libraries, the vendor SDK archives, the toolchain's libc/libgcc). `elfattr.py` (stdlib only)
indexes every defined symbol of every input (archive member = object) and matches each sized
symbol of the final ELF to it:

- **region**: `iram`, `dram_data`, `dram_bss`, `rtc` (LP/RTC SRAM; heap on the C6 player),
  `psram`, `flash_text`, `flash_rodata`, from the chip's memory map (NOBITS sections in the
  flash map, such as `.flash_rodata_dummy`, take no image bytes and count nowhere).
- **component**: a Bazel target (`//firmware/player_app:netstack_transport`), a Rust crate
  (`rust:ledmapper_player_ffi`, from the mangled path, so crates bundled into one static
  library still separate), a vendor archive (`sdk:libpp.a`) or the toolchain
  (`toolchain:libc_nano`).
- **object**: the `.o` (a source file) or, for Rust, `crate::module`.
- **symbol**: demangled (`c++filt` when present), per-build hashes stripped, so it is stable
  across commits. Aliases (two names, one address) count once.
- A local symbol that several inputs define with the same name and size (`__func__.3`, a
  `static const` table of the same name in two libraries) is `<shared>`: the image's symbol
  table doesn't say whose copy it is.
- Bytes in a section that no symbol covers (string literals, alignment, blocks the linker
  script reserves) are `<no symbol>`.

On the C6 player every static byte comes out of the boot heap that sizes the LED buffers. The
snapshot repeats `boot_heap_budget_test`'s prediction (calibration from
`firmware/player_app/boot_heap_budget.json`, or the same numbers built in until that file
exists) and the 1024+1024 requirement (`kRuntimeHeapReserve`, `kHeapFloor` from `main.cpp`).

Run it by hand after a build, with the build's flags:

    bazel build -c opt //firmware/player_app:esp32c6_netstack
    python3 pi/hitl/observability/ram/snapshot.py --target esp32c6_netstack --out /tmp/ram -- -c opt

## Memory pressure vs merge rate (`ram-daily.json`)

The dashboard's first plot puts the C6 player's lowest free memory on HITL next to the PRs merged
to main, per UTC day. Memory is the median over the day's main runs with at least 35 tests
(shorter runs skip the tests that drive the heap lowest); a merge is a main commit whose subject
ends in `(#N)`. `publish.py` keeps the merge dates in its state and only reads the newest commits
each time. The red part of the bars is the PRs whose title is about memory or image space
(`MEMORY_TITLE`).

Below it, how hard it is to add something right now: the room left before a gate stops a PR, how
many days it lasts at the last week's rate of additions if nobody frees any, what was added and
freed per day, and which components grew (`ram-growth.json`). Each main build is compared with the
one before.

## Runtime (`runtime.py`)

Parsed from the `hitl-serial-logs` artifact of main HITL runs, from lines the firmware already
prints: `[led] capacity … heap N before` (boot heap), `[heap] boot done` (free and largest
block after setup), the `[player-netstack]` status line (`heap=`, `max=` largest block,
`min=` minimum free since boot, `tls=` TLS region peak), `[stack] free …` (task stack
high-water marks), `[heap] alloc FAILED`, `[heap] steps` (the free heap as each boot step
starts, so the heap the LED buffers, BLE, the TLS identity and Wi-Fi each take; see
`docs/design/ram-refactor.md` §2.2) and `[log] ring` (the log ring's fill high-water and the
bytes it dropped unsent). A run's figure is the lowest over its tests (boot
heap: the median). Mesh tests run the `_meshdev` image and are their own lane.

## Pipeline

1. `test.yaml` (firmware job, every push and PR): after each image is built, `snapshot.py`
   writes `<target>.json`; the job uploads them as the `ram-attribution` artifact. On a PR the
   step summary compares them with the newest main build on the dashboard
   (`publish.py --compare`), and the flash side: each app image's size against main, the
   room left under its size gate (the C6 app: `//firmware/loader:layout_test`, 64 KiB under
   its OTA slot; "(low)" under 16 KiB) and the components whose image bytes moved.
   Report-only: these steps never fail the job.
2. `ram-dashboard.yaml` (when a Test or HITL run on main completes, every 6 h, on demand):
   `publish.py` ingests the new `ram-attribution` and `hitl-serial-logs` artifacts into the
   state kept on the `ram-data` release (`ram-state.json.gz`) and rewrites the assets the
   dashboard reads: `ram-history.json`, `ram-runtime.json`, `ram-runtime-tests.json` and one
   `ram-<target>.json` per image (per-object and per-symbol bytes as arrays aligned with the
   newest-first commit list, so the dashboard's JSONata diffs any two commits) plus its
   `ram-<target>-flame.json` (flame-graph rows).
3. `gen_dashboard.py` writes `../dashboards/ram-attribution.json`; `grafana-dashboards.yaml`
   syncs it.

Windows: per-object bytes for the newest 150 commits of a target, per-symbol bytes for 40,
flame graphs for 10, runtime for 180 days. Objects under 64 B and symbols under 32 B (in every
commit of the window) are folded into one row per component.

Backfill: Actions artifacts expire after 14 days, so older static history has to be built.
Check out each commit, build the images, run `snapshot.py` (with `--sha` if needed), then
`publish.py --seed-from-release --add-snapshots DIR --upload-release`.

## Not yet: heap by owner

The runtime figures are totals. A per-owner breakdown would need the firmware to report it.
Proposal (cheap, not implemented): a fixed table of 16 `uint32_t` live-byte counters (64 B of
.bss), one per subsystem (`led`, `fx`, `tls`, `drv`, `fs`, `mesh`, …), updated by a thin
allocation helper at the firmware's own allocation sites, printed as a
`[heapattr] led=… fx=… tls=…` line at the status-line cadence. Vendor use (Wi-Fi, BLE, lwIP,
FreeRTOS) is then total used minus the tagged sum. The JTAG heap census
(`--//firmware/player_app:heap_census_enabled`) stays the tool for call-site detail.

## Tests

    cd pi/hitl/observability/ram && python3 -m unittest discover -p 'test_*.py'
    python3 pi/hitl/observability/ram/gen_dashboard.py --check
