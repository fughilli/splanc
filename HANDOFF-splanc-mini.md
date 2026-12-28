# splanc.mini bring-up: handoff to the merge-queue agent

**Do not merge this branch.** It holds this note on top of `kevin/splanc-mini-rebase-wip`.
Read it, then work from the branches below. Written 2026-12-27 on a laptop. Its
network was too slow to finish the rebase there.

## What you are taking over

The splanc.mini (ESP32-C6) bring-up is done to the point of a working board. That covers:
- PD power and the buck-boost driving 12 V LED strips;
- overtemp derate, the sensors (IMU, compass and baro), the microphone and the beat mesh;
- live board telemetry and field capture in the app;
- deferred logging: the device sends binary log records and the host formats them, with one
  Rust decoder bound into the firmware, Python, Go and wasm.

Every piece of the working state is pushed. None of the new branches has a PR yet.

Your job:
1. Finish the rebase onto main (half done, see below).
2. Verify each commit.
3. Force-push the stack branches.
4. Open the PRs.
5. Merge in order.

## The stack, bottom to top (all pushed, NOT yet rebased; base is ~253 commits behind main)

| # | Branch | Head | PR | Notes |
|---|---|---|---|---|
| 1 | kevin/c6-tick-hook-cache-suspend | 9379caed8 | #1372 | |
| 2 | splanc-mini-hardware | 6bd12ddd1 | #1401 | hardware/ description |
| 3 | splanc-mini-power | 0e895589e | #1402 | |
| 4 | splanc-mini-board-power-api | 02eef406b | #1403 | |
| 5 | splanc-mini-telemetry | 5989e803a | #1404 | |
| 6 | splanc-mini-imu | 26adb56d4 | #1405 | |
| 7 | splanc-mini-compass-baro | 89ef4072e | #1456 | |
| 8 | c6-flash-size | a54ca88d6 | #1475 | mini OTA layout |
| 9 | splanc-mini-audio | 070a51053 | #1476 | |
| 10 | splanc-mini-beat | af9d249eb | #1477 | |
| 11 | kevin/splanc-mini-beat-console | 28c160196 | (new) | beat in get_audio, telemetry mic panel, MIC console cmd |
| 12 | kevin/splanc-mini-pd-usb | 158818466 | (new, **draft**) | USB-C data, overtemp derate, bus robustness. **Strip the DEBUG parts named in its commit message before merge** (main.cpp '#'-name hook, bring-up debug) |
| 13 | kevin/splanc-mini-telemetry-push | f90020ca9 | (new) | telemetry pushes, raw mic, beat debug view |
| 14 | kevin/splanc-mini-beat-tests | 62fddb0c4 | (new) | audio→beat tests from real mic captures (520 KB test data) |
| 15 | kevin/splanc-mini-field-capture | d0ac4f243 | (new) | web+agent live telemetry, field capture |
| 16 | kevin/deflog-firmware | ecb07398d | (new) | deferred log records on device |
| 17 | kevin/deflog-host | 49eee8571 | (new) | string tables, decoders, app, agent, release |
| 18 | kevin/deflog-hitl | 2ceb25916 | (new) | every console reader decodes; one text-mode smoke test |
| 19 | kevin/deflog-rust | 558f83f40 | (new) | one decoder in Rust (shared/deflog) for device/Python/Go/wasm |
| — | kevin/netstack-gtk-diag | e4c3a6706 | (new, **draft, DO NOT MERGE**) | group-key decrypt diagnostics + test-signed mini OTA; on top of #18. Context for #1953 |

Separate chains:
- **C3 badge, off main:** kevin/c3-badge-native-mac (#1406, 1ec8be341), then c3-badge-ble
  (#1478, 8fe67856d). Rebase it too.
- **#1951 (OTA restart keepalive, kevin/ota-restart-keepalive):** independent and complete
  on its branch.

Related issues: #1470 (custom BLE stack), #1947 (Python 3.14), #1952 (rev-2 PD sink),
#1953 (hotspot group decrypt / HW decryption RE).

## The rebase in progress: `kevin/splanc-mini-rebase-wip` (9d07f83b6)

The stack was cherry-picked one commit at a time onto **main de12ef4ac**:
- Commits 1–17 (through deflog-host) are done, with conflicts resolved.
- Its top commit is the deflog-hitl cherry-pick, stopped part way. The commit message says
  what is left: `pi/hitl/harness/mesh_serial_bridge.py` still has conflict markers, and the
  srcs list in `pi/hitl/tests/BUILD.bazel` needs sorting.
- **Not built or tested yet.**

Still to apply on top: deflog-rust (558f83f40), then optionally the gtk-diag commit
(e4c3a6706) as its own draft branch.

Mapping from original to rebased commit: run `git log --oneline main..kevin/splanc-mini-rebase-wip`.
Subjects are unchanged, so branch heads can be found by subject. Point each stack branch at its
rebased commit, verify, then `git push --force-with-lease` the existing branches.

### Decisions made while resolving (check them)

**Protocol numbers**

Main took ClientMessage 170–174 and ServerMessage 85–86, and reserved 78/79 "for board
power, audio". Our numbers are kept as they were:
- set/get_board_power: 162 and 163
- board_power_state: 78
- audio: 79
- SubscribeTelemetry: 175
- get_log_strings: 176
- TelemetrySubscription, AudioPcm, BeatDebug and LogStrings: 87, 88, 89 and 90

The "78, 79 reserved" comment was removed.

**DeviceLogPart:** main added TELEMETRY=3 and MEMBER=4, so **DEVICE_LOG_RECORDS moved from 3
to 5**:
- firmware: devlog_wire.h `kPartRecords = 5`
- web: deviceLog.ts `p === 5`

`DeviceLog.build` stays 15. If anything else hard-codes 3 for records, fix it.
web/src/gen/ledmapper_pb.ts was regenerated with buf at each protocol commit.

**Mesh ports:** main's Topic is 29 and our Beat is 28. Both are in, and the "reserved" test
now probes 30. The wifi_p2p two-hop test runs main's topic check first, then our beat check.

**uniform_pool.rs:** main's topic/age handling and our AUDIO_ENTRIES/BEAT_ENTRIES are merged:
- index ranges: SENSOR, then CLOCK0, AUDIO0, BEAT0, FIXED, then dynamic;
- `b.age` handling comes first in apply_frame.

**Other files**
- **mesh_ffi.rs:** topics and beat are side by side (packet arms, per-tick calls, host stubs).
- **iram_to_flash.txt:** `mini_board::limit_q8` was added to main's new flash-first line.
- **serial_log.h:** `ring_empty()` is now `ring_.used() == 0`. Main's planned restart uses it.
- **dut_console.py:** main's `window_cmd`/`raw_cmd`/`write_cmd` are kept, and our decoded
  `exchange_cmd` is added after them. Its writes now start with a line end, as main's do.
  Callers use `exchange_cmd`.
- **provision.py:** main's single-descriptor `_WIRE_PY` is kept. Ours dropped because the
  join lines it matches are Console() text.
- **hitl-flash:** main moved it to `pi/hitl/harness/hitl_flash.py`. `post_flash` now decodes
  through deflog_live, because its needles (`[board]`, `[boot] reset_reason=`,
  `[heap] boot done:`, TXATTEN) are Log() lines, which arrive as records.
  `@deflogDir@` is filled by container.nix.
- **MODULE.bazel.lock:** main's version was taken on every conflict. Regenerate it if Bazel
  asks.

## Verify (per commit, unfiltered output)

**Firmware**
- Build `bazelisk build -c opt --//firmware/ota:trust=test //firmware/player_app:esp32c6_netstack_splancmini`.
- Run the stack gate `firmware/player_app/tests/test_stack_bound.py`. logdrain needs 2020 of
  2048 B with the Rust renderer, a thin margin.
- Check the flash-first frame-path pinning tests.

**Rust:** `//firmware/beat_mesh/...`, `//firmware/player/...`, `//firmware/mesh/...`,
`//firmware/player_app:*_test` (topic_pool, beat_pool, member_topics) and
`//shared/deflog/...` (3,656 shared vectors).

**Web / agent / tools / HITL:** `//web:web_ts`, the web tests, the agent typecheck and
tests, `//tools:logstrings_test` and the hitl harness tests.

**On a Mac you need `--@rules_rust//rust/settings:extra_exec_rustc_flags=-Cstrip=none`.**
cc_test doesn't build there.

## Needs doing on the rigs / hardware

- **Redeploy the HITL rig image.** container.nix changed: hitl-monitor and hitl-flash decode,
  and the image builds `libsplanc_deflog_abi.so` (`//pi/hitl:nix_deflog`,
  `SPLANC_DEFLOG_LIB`). The nix build was never run on Linux. Until the redeploy, readers fall
  back to raw.
- **LOG BENCH** (the text-mode smoke test, hitl_log_text_smoke) bounds the renderer at
  ≤1.75× vsnprintf and ≤260 µs per line. On splanc.mini board 3, the Rust renderer measured
  101 µs per line (C++ renderer: 123 µs), 1.12× vsnprintf, 0 mismatches. If it fails on a rig,
  revert only the firmware part of deflog-rust.
- **Board 3** runs the deflog-rust image (test-signed). There are
  3 reworked minis for mesh beat testing.

## Known open items

- **pd-usb DEBUG strip:** see row 12.
- **Blob logging waste:** the closed Wi-Fi blobs' `*_printf` (pp, net80211, phy, coexist)
  call vsnprintf and throw the result away. phy_cal_param_track may run periodically. Proposed:
  wrap them to no-ops, and send IDF log lines through deflog in idf_log_vprintf.
- **Coil whine:** under load from the buck-boost. Parked.
- **C-C DFU on a blank/corrupt image:** needs a strapping or part change in rev 2 (#1952).
- **Hotspot group-key decrypt (#1953):** diagnostics are on the gtk-diag branch. Don't merge
  that branch.
