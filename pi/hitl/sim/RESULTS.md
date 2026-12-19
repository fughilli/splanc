# HITL on pyrite: results

## Latest run: 2026-12-16, released `sim` 0.11.6, firmware 1.18.1

Run on a Mac mini with `HITL_PYRITE_TIME_SCALE=10`, this branch's harness (upstream main merged in) and the released firmware bundle.
16 of 18 pass.

| test | result | wall |
| --- | --- | --- |
| improv_e2e | PASS | 34 s |
| e2e_netstack | PASS | 40 s |
| tls_churn_netstack (`--skip-nvs-reboot`) | PASS | 45 s |
| led_capture_netstack (`--ws-scheme wss`) | PASS | 39 s |
| ble_player_e2e_netstack | PASS | 36 s |
| ble_capture_e2e_netstack | PASS | 58 s |
| map_upload_netstack | PASS | 57 s |
| preconnect_netstack | PASS | 59 s |
| serial_probe | exit 0 (prints no verdict) | 45 s |
| identify_blink | PASS | 124 s |
| effect_store_netstack | PASS | 72 s |
| loaded_tls_netstack | PASS | 101 s |
| improv_wrong_password | PASS | 250 s |
| improv_fresh_join (`--join-budget 90 --absent-budget 200`) | PASS | 214 s |
| rejoin_loop (`--boots 5`; the gate's default is 30) | PASS | 244 s |
| upgrade_keeps_wifi (1.18.0 -> 1.18.1) | PASS | 129 s |
| ble_rename | FAIL: the second and later scans see no device name (pyrite#6616). PASS in 86 s on a development build with the fix | 1042 s |
| stable_identity | FAIL, one problem: the gateway answers mDNS with A = 127.0.0.1, not the lease (pyrite#6617) | 85 s |

The other tests were not rerun. The rest of this file is the 2026-12-04 run.

## Run of 2026-12-04

Fork `simantic-dev/splanc`, branch `pyrite-sim`; tests are fughilli/splanc's own, unchanged (`HITL_BACKEND=pyrite`, see `README.md`).
Run 2026-12-04 on a Mac mini (load 4-30), sim = a local merge of the open pyrite branches c6-wifi-join, wifi-ap-spec, wifi-chan, ble-host-mdns
(never pushed), sim-fixtures `ble-host-mdns-sf` (PR #1923) + `wifi-ap-spec-sf`, `HITL_PYRITE_TIME_SCALE=10`.
Firmware for the "main" rows: the CI `esp32c6-flashbundle` of main `04c56c7` (the commit this branch is based on). Wall times are the sim run
on a shared host, not silicon.

## 1. Per-PR runs (open PRs of fughilli/splanc)

CI keeps `esp32c6-flashbundle` for 3 days and only heads built since the upload step landed have one: **#510, #486, #325 and #586 have no
bundle** (their last test.yaml runs are Nov 20-22, before the step existed) and there is no bazel/nix/ESP toolchain on this Mac to build them.
For those, the PR's own HITL test was run from the PR checkout with the backend on top, against the **main** bundle: that shows what the
sim can and cannot grade of the PR's test, not whether the PR works. Those rows say "main fw".

| PR | firmware | tests | result | wall | classification |
| --- | --- | --- | --- | --- | --- |
| #722 ota: debug mode + workshop USB flash | PR bundle (`bd5cd41`) | e2e_netstack | PASS | 46 s | |
| | PR workshop bundle | boot smoke (loader+app layout) | boots, BLE up, marked healthy after 20 s | ~1 min | |
| | | ota_gate, web_ota_journey, max_ota_gate | not run | | needs bazel-built test-signed `.ota` packages + the OTA test-key flash bundle (CI publishes neither); web_ota also needs headless Chromium and `lan_relay.py`. Not a sim limit |
| | | CI itself | **PR/merge bug candidate**: the PR's `test` job fails to build: `pi/mesh_radio/src/bridge.rs:348: missing field 'debug' in initializer of 'StatusMsg'` (E0063), so every `//agent` test is NO STATUS (run 47194695170). Stays with the owner | | PR bug |
| #741 player: 16 KiB fx cap on the P4 | PR bundle (`59131de`) | e2e_netstack | PASS | 50 s | |
| | | effect_store_netstack | PASS (setup 2/2, store 7/7, load 3/3, reboot 3/3, big 3/3, delete 2/2, capacity 10/10) | 100 s | |
| #510 mDNS rename goodbye | main fw (no PR bundle) | mdns_rename (the PR's test) | FAIL: unicast answers never name the new name alone; 0 goodbyes logged | 221 s | expected: main lacks the PR's change, so the test discriminates. Sim side: unicast queries/answers work (67 packets), **multicast is not observable** (0 multicast packets: the gateway answers queries only, it shows no goodbye/announcement on the group), so the PR's goodbye/announce grading can only be read from the DUT serial |
| | | ble_rename, stable_identity | see section 2 (FAIL, FAIL) | | sim gap #6111; gateway A record |
| #486 OSC over wss | main fw (no PR bundle) | live_latency (PR's version; `--minutes 0.5 --osc-seconds 10 --probe-timeout 150`) | first two runs SKIP (the rig-side probe's hard-coded 5 s TLS connect/handshake limit, fixed in the shim by stretching socket timeouts); third run FAIL: echo p50 5.9 s against a 90 ms budget, 3 probe samples | 229 s, 187 s, 161 s | the first is time dilation; the last is a performance gate (400 knob events/s into a render-heavy effect) that the sim, at about half real time, cannot judge |
| | | slider_drag | not run | | needs `--device-ws` of a running player |
| | | frontend_relay | not run | | needs the P4 C6 front-end bundle (bazel only) |
| | | osc_deck_follow (main) | SKIP: baseline OSC never reached deck A | 41 s | **OSC over UDP**: the gateway forwards TCP only. The PR's OSC-over-wss path is TCP and fits the sim; no test of it ran (no bundle) |
| #325 ramps | main fw (no PR bundle) | ramps (the PR's test) | not run | | needs two DUTs on one rig and the two-channel logic analyzer broker (the harness talks to the rig's `/shared/logic-analyzer` directly, not through a Reservation) |
| #586 device metrics | main fw (no PR bundle) | device_metrics (the PR's test) | SKIP (`get_device_metrics` unknown to main fw) | 44 s | PR firmware missing; harness ran end to end to the first request |
| | | e2e_netstack (main fw, control) | PASS | 49 s | |

## 2. Part 1: BLE and mDNS tests (main fw `04c56c7`)

| test | result | wall | classification |
| --- | --- | --- | --- |
| improv_e2e | PASS | 42 s | |
| e2e_netstack | PASS | 49 s | |
| tls_churn_netstack (`--skip-nvs-reboot`) | PASS (3/3 recovered, cert_ok 0/3) | 68 s | |
| led_capture_netstack (`--ws-scheme wss`) | PASS | 50 s | |
| ble_player_e2e_netstack | PASS | 46 s | |
| ble_capture_e2e_netstack | PASS | 69 s | |
| identify_blink | PASS | 187 s | |
| improv_wrong_password (default budgets, 3 rounds) | PASS: rejected in 8-13 s wall, fallback 2.1 s | 383 s | in-engine AP (wifi-ap-spec #6074) rejects a wrong PSK with the 4-way timeout; the firmware reports `password_rejected`, falls back, and the fix re-joins |
| improv_fresh_join | PASS (stored, joined, resend, blind, stored_blind, recover; `absent` ends in the expected UNABLE_TO_CONNECT) | 262 s | needs `--join-budget 90 --absent-budget 200` (wall budgets on a slow sim) |
| stable_identity | FAIL, one problem: `mDNS A record ['127.0.0.1'] does not carry the lease 10.0.2.15` | 104 s | sim capability: the gateway answers mDNS from loopback with A = 127.0.0.1 by design. Everything else passes: MAC and lease stable across the reset, SRV/TXT id correct, second client refused |
| ble_rename | FAIL: `conn` never saw the new name; `adv`, `long`, `final` SKIP (scanner never matched); improv + render-keeps-running PASS | 1587 s | sim gap: no scan response for a scripted central, the name is invisible (pyrite#6111). The firmware does rename (wss and BLE replies carry the new name) |

## 3. Test coverage (every HITL target in `pi/hitl/harness/BUILD.bazel`)

PASS = ran unchanged, verdict PASS. "Dilation" = the sim runs 0.3-0.6x real time and the test compares the DUT's clock or a fixed wall limit with the host's.

| test | result | why / what it needs |
| --- | --- | --- |
| improv_e2e, e2e_netstack, tls_churn_netstack, led_capture_netstack, ble_player_e2e_netstack, ble_capture_e2e_netstack, identify_blink, improv_wrong_password, improv_fresh_join, effect_store_netstack | PASS | section 2 / 1 |
| map_upload_netstack, preconnect_netstack, loaded_tls_netstack, serial_probe | PASS | 67 / 83 / 156 / 55 s (serial_probe prints no verdict, exit 0) |
| flash_render_netstack | SKIP (hardware) | the firmware reports "flash auto-suspend off (flash not supported) jedec c84016": the sim's flash chip id is one the firmware does not enable auto-suspend on |
| osc_deck_follow | SKIP | OSC is UDP; the gateway forwards TCP only |
| wide_uniforms_netstack | FAIL (pose/plane over wss OK; the two OSC cases BAD) | OSC over UDP, as above |
| connect_render_netstack | FAIL | dilation: its own 8.5 s wss connect limit; connects take longer on the sim |
| clock_sntp_netstack, clock_rtc_absent_netstack | FAIL | dilation: the DUT's SNTP sync works (SYNCED, rtt 56 ms) but it is compared with the host clock, and the sim's clock falls behind it (~-1 s per 2 s) |
| stable_identity, ble_rename | FAIL | section 2 |
| netstack_examples, slot_repro | not run | take no `--bundle`: their images come from bazel runfiles |
| led_capture_jit_netstack, fx_bench_netstack, fx_bench_jit_netstack | not run | the JIT-variant bundle is not a CI artifact; the fx benches are silicon render-time measurements |
| dut_id, map_la, wifi_cadence, led_capacity/timing, fx_keypoints, time_base_skew | not run | need the logic analyzer broker beyond `capture` (channel maps, two channels), or a second DUT |
| fx_debug_netstack | not run | `hitl-fxdbg` rig command (debug probe) |
| rejoin_loop (`--boots 5`; the gate's default is 30) | PASS: 5/5 rejoined from stored credentials, lease at 6.9 s (sim clock) | 398 s |
| upgrade_keeps_wifi (release 1.17.0 -> main, `--from-bundle/--to-bundle`) | PASS: stored credentials survive a reset and an update that does not erase | 176 s |
| lamp_power_netstack | FAIL, 2 checks of 33: `transition/off_takes_its_time` 3.18 s and `on_takes_its_time` 3.09 s (want about 1.5 s) | 129 s | dilation: the transition is timed on the host clock, the sim runs at about half real time. Power on/off, the GPIO-pull trigger (TTP223 driver) and the reset persistence pass |
| no_reboot_no_park, heavy_effect_reachability, clock_app, schedule_fire, kiosk | not run | not attempted: they drive the console with background `cat /dev/ttyACM0 &`, pid files, `kill` and `net` shell fragments beyond the single write + capture served here (kiosk also BLE-pins through `ble_identify`) |
| ota_gate, max_ota_gate, web_ota_journey | not run | bazel-built OTA packages and the test-key flash bundle (not CI artifacts); web_ota also Chromium + `lan_relay.py`; max_ota uses the rig's sysrq reset |
| live_latency_netstack | FAIL (performance gate) | see PR #486 in section 1: p50 5.9 s against 90 ms |
| video_stream_netstack, video_latency_netstack | not run | throughput/latency gates on a real C6's fps; the sim is about half real time, so the numbers would not mean anything |
| rig_isolation, mesh_* (smoke, range, apply_at_skew, gateway, join_admin, effect, app_e2e, spike), agent_crossfade, agent_rediscover | not run | several DUTs on one rig, RF control, the mesh images (bazel only), or a built node agent (`agent_rediscover` also uses the unmodified `--no-mdns` MCP and WASM bundle) |
| ramps (PR #325) | not run | two DUTs + two-channel analyzer |

## 4. What the sim needed (new gaps, and how this branch covers them)

| gap | covered by | pyrite |
| --- | --- | --- |
| a scripted central sees no scan response, so the advertised name is invisible | not covered: `ble_rename` fails on it | #6111 |
| BLE AdvA is the public address (24:..) although the firmware advertises its static random one (e4:..) | the bleak shim shows the e4 form and connects with the real one | #6110 |
| the gateway answers mDNS from 127.0.0.1 with A = 127.0.0.1, and shows no multicast (goodbyes, announcements) | `sitecustomize.py` shows the DUT's address as the reply's source; the A record and multicast stay a gap | |
| the gateway forwards TCP only: OSC over UDP to the DUT never arrives | not covered (`osc_deck_follow`, `wide_uniforms` OSC cases) | |
| a scenario cannot reset the chip in place (`--uart-tcp usj,rfc2217` is single-machine) and the flash is not kept across runs | the backend has the sim dump the flash at SIGTERM (`--dump-mem`) and boots the next run from it for `hitl-monitor --reset`, and overlays the bundle's images for a flash without `--erase-fs` | |
| `sim --ascii` turns every non-ASCII byte of the console into `.` (the firmware's em dash in `password rejected (...) \u2014 Improv UNABLE_TO_CONNECT`) | the backend reads the console as hex and decodes UTF-8 itself | |
| the sim's flash chip id is not one the firmware enables auto-suspend on | not covered (`flash_render` SKIPs) | |
| host-side clocks: the sim runs at roughly half real time on this host | `HITL_PYRITE_TIME_SCALE` for timeouts, sim-clock sleeps and serial windows; tests that compare the DUT clock or a duration with the host clock still fail (`clock_sntp`, `clock_rtc_absent`, `lamp_power` transitions) | |
| second DUT / analyzer channels / `wifi_stations` | not covered | |
