# HITL on a simulated ESP32-C6 (pyrite)

`HITL_BACKEND=pyrite` swaps the Raspberry Pi rig for
[pyrite](https://github.com/simantic-dev/pyrite)'s `sim` running one ESP32-C6. The on-hardware tests
are not edited: `hitl_client.Reservation` becomes `harness/pyrite_backend.PyriteReservation` (a
four-line hook at the bottom of `hitl_client.py`) and answers the same calls.

| Rig call                                                                                                                       | Served by                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `acquire()`                                                                                                                    | temp dir + free localhost ports; the sim starts at the first flash (or at once if `HITL_PYRITE_IMAGE` is set)                                                                                                                                                                                                                                                                                            |
| `scp_to`                                                                                                                       | copy into the temp dir (`/tmp/x` on the rig is `<temp dir>/x` here)                                                                                                                                                                                                                                                                                                                                      |
| `hitl-flash <bundle> [--monitor ...]`                                                                                          | `esptool merge_bin` of the bundle's `flash.json` into a 4 MB image, then a **sim restart** with it (`--erase-fs`: a fresh flash; without it the images are written over the flash the sim left, like an esptool update)                                                                                                                                                                                  |
| `hitl-monitor [--reset] --seconds N`                                                                                           | `--reset` with `HITL_PYRITE_RFC2217=1` resets the chip in place (DTR/RTS over the scenario's `bridge: rfc2217:`), and the AP, BLE peers and sim clock run on. Without it, it restarts the sim **from the flash the previous run left** (the sim dumps it at SIGTERM). Either way stored Wi-Fi credentials, the device cert and the filesystem survive; returns the USB-Serial-JTAG text of N sim seconds |
| `python3 <shipped script>` (`hitl_improv.py provision`, `hitl_ble_player.py exchange`, `ble_name_watch.py`, `ble_identify.py`) | run locally; their `bleak` is `shims/python/bleak`, a bleak-compatible subset over the host-driven BLE central in simantic-dev/examples (`peers/ble/host_central.py`). Improv with any credentials works, so the wrong-password and fresh-join gates run                                                                                                                                                 |
| `python3 -c <probe>` to the DUT's LAN address (`stable_identity`)                                                              | run locally with `shims/python/sitecustomize.py` mapping `<dut ip>:443/80/81` to the gateway forwards and `:5353/udp` to the gateway's mDNS responder (`mdns:`)                                                                                                                                                                                                                                          |
| `printf ... > /dev/ttyACM0`, `timeout N cat /dev/ttyACM0` (wired `PROV`, console commands)                                     | the scenario's `uart` bridge on `splanc.usj` (RX), and the USB-Serial-JTAG capture (TX)                                                                                                                                                                                                                                                                                                                  |
| `forward(ip, port)`                                                                                                            | the in-engine WPA2 AP's gateway forwards device 443/80/81 to localhost                                                                                                                                                                                                                                                                                                                                   |
| `wifi()`                                                                                                                       | the AP's `splanclab` / `splanc-pass-123`                                                                                                                                                                                                                                                                                                                                                                 |
| `hitl-capture --json`                                                                                                          | WS2812 decoder peer (`peers/led/ws2812.py`) on GPIO20 (a second one listens on GPIO14); first frame decoded after the call, as `{pixels:[{r,g,b}]}`                                                                                                                                                                                                                                                      |
| `mkdir`, `ap_lock`, `assert_reachable`, serial capture                                                                         | trivial (one DUT, own AP)                                                                                                                                                                                                                                                                                                                                                                                |
| anything else                                                                                                                  | `NotImplementedError` naming the missing capability                                                                                                                                                                                                                                                                                                                                                      |

## Setup

1. pyrite `sim` 0.11.10 or later (0.11.8 and 0.11.9 also run, without `HITL_PYRITE_VTIME`):
   `curl -fsSL https://simantic.com/install | sh`, with a free Simantic account;
   `PYRITE_SIM=<path to sim>`. The ESP32-C6 mask ROM is built into `sim`.
2. `git clone https://github.com/simantic-dev/examples` for three Python peers
   (`peers/ble/host_central.py`, `peers/ble/host_central_client.py`, `peers/led/ws2812.py`):
   `PYRITE_PEERS=<path>` (`PYRITE_WS2812` overrides the decoder path).
3. esptool (`HITL_PYRITE_ESPTOOL`, default
   `~/.espressif/python_env/idf6.1_py3.15_env/bin/python -m esptool`).
4. Python deps: `pip install protobuf grpcio-tools websockets fastapi pydantic numpy scipy`,
   generate `ledmapper_pb2`
   (`python -m grpc_tools.protoc -Ishared/protocol/proto --python_out=<gen> shared/protocol/proto/ledmapper.proto`),
   and clone `Studio-Fug/rules_requirements` (JUnit writer).
5. Firmware: `pi/hitl/sim/fetch_bundle.sh <pr-number|main>` (uses `gh run download` / the release
   asset; never commit the tar).

## Run one test (without bazel)

```sh
R=$PWD
export HITL_BACKEND=pyrite PYRITE_SIM=... PYRITE_PEERS=...
export PYTHONPATH=$R/pi/hitl/harness:$R/pi/server:$GEN:$RULES_REQUIREMENTS/python:$R/pi/hitl/sim/shims:$R/shared/protocol/python:$R/firmware/pattern/python:$R/pi/reconstruction
# the tests' clock is the sim's, so a slow host does not fail a clock or latency gate (sim 0.11.10 or later)
export HITL_PYRITE_VTIME=1
# on a slow or loaded host, also loosen the wall-clock timeouts:
# export HITL_PYRITE_TIME_SCALE=10 HITL_WS_OPEN_TIMEOUT=240 HITL_WS_RPC_TIMEOUT=240 HITL_WS_CONNECT_SETTLE=900
cd pi/hitl/harness
python hitl_improv_e2e.py --sku esp32c6 --bundle $BUNDLE.tar     # improv_e2e
python hitl_e2e.py --sku esp32c6 --bundle $BUNDLE.tar            # e2e_netstack
python hitl_tls_churn.py --skip-nvs-reboot --bundle $BUNDLE.tar  # tls_churn_netstack
python hitl_led_capture.py --ws-scheme wss --bundle $BUNDLE.tar  # led_capture_netstack
```

Tests that take `--fx-compile` or `--fxb` need the effect compiler, which plain `rustc` builds:

```sh
rustc --edition 2021 -O --crate-type rlib --crate-name ledmapper_fx_compiler fx_compiler/src/lib.rs -o libledmapper_fx_compiler.rlib
rustc --edition 2021 -O fx_compiler/bin/compile_main.rs --extern ledmapper_fx_compiler=libledmapper_fx_compiler.rlib -o fx_compile
./fx_compile pi/hitl/harness/ab_demo/plasmaHueFixed.fx plasma.fxb
```

`shims/python/runfiles` stands in for rules_python's runfiles (so `--bundle` is always explicit).

## Differences from the rig, on purpose

- **hitl-flash restarts the sim** with the merged image instead of running esptool over RFC 2217. A
  flash is a cold boot (an erased filesystem with `--erase-fs`), and so is `--reset` without
  `HITL_PYRITE_RFC2217=1` (for `sim` 0.11.9 and older, whose scenarios have no `bridge: rfc2217:`),
  with the flash kept.
- **Virtual time** (`HITL_PYRITE_VTIME=1`, off by default; needs a `sim` with `gateway: ntp:`,
  0.11.10 or later, else the run fails saying so): the test code's clock is the simulator's, so a
  clock or latency gate does not depend on how fast the host runs the sim. No test file, limit or
  assertion changes, and the device's own clock is never the reference.
  - Virtual: `time.time`, `time.time_ns`, `time.monotonic`, `time.monotonic_ns`, `time.sleep`,
    `asyncio.sleep` and the timeouts of `Thread.join` and `asyncio.wait_for`, **when called from
    a file in `pi/hitl/harness/`** (not `pyrite_backend.py`) or, in rig-side scripts, from a
    shipped script or `-c` code; the serial line stamps; and the NTP time the gateway answers (no
    real time server is asked).
  - Host time, as before: everything called from the standard library or third-party code (the event
    loop's own timers, `asyncio.wait` timeouts, socket, websocket and `subprocess`
    timeouts), `time.gmtime`/`localtime`/`strftime` with no time argument, `perf_counter`,
    `datetime`, the BLE shim, and the backend's own wall bounds.
  - The clock starts at the host's UTC, is monotonic, is never ahead of the sim and at most 1
    virtual ms behind it (the BLE peer writes the sim's time to a shared file every virtual ms). It
    falls behind UTC by as much as the sim lags. While no sim runs it advances with the host. The
    sim's gateway still exchanges frames every 10 ms of virtual time.
  - NTP is answered at once, so the device usually has SNTP time before `clock_app`,
    `clock_rtc_absent` and `schedule_fire` push theirs: the firmware refuses the push (`NOT_BETTER`,
    which the gates accept) and those runs grade the SNTP clock and the carry-over, not the pushed
    value.
  - `HITL_PYRITE_WALL_STAMPS` is ignored: serial stamps and the test's clock are already one clock.
- **Time dilation**: the sim is 3-10x slower than silicon on a loaded host, so
  `HITL_PYRITE_TIME_SCALE=N` stretches the wall timeouts the tests pass to `urlopen`,
  `socket.create_connection`, `websockets.connect` (open + ping) and, inside the rig-side scripts,
  `asyncio.wait_for`/`wait`. A `sleep(s)` of a second or more in a test waits s seconds of the
  **sim's** clock (the newest serial timestamp), so "wait for the debounced flash save" means device
  seconds. Budgets that are measured in wall seconds (`--join-budget`, `--wrong-budget`) still need
  widening on the command line (the firmware's own serial clock is what the gates grade where they
  can).
- Serial "seconds" are sim seconds: `hitl-monitor --seconds N` returns when the sim has run N
  seconds (bounded by 8N wall) and the BLE marker is up.
- Serial lines are stamped with the sim's clock. `HITL_PYRITE_WALL_STAMPS=1` stamps them with their
  arrival time instead, for tests that mark phases with the host's clock (`connect_render`).
- The Improv central is no longer scripted at boot: provisioning happens when the test asks, like on
  the rig.

## Status

See `RESULTS.md`, and for CI the marks in `ci_tests.txt` (each test's measured time, and why it is
known to fail or left out) and the lane's report. When a marked test passes the report says so:
delete its mark.

## Not served (raises NotImplementedError, or fails with the reason)

- AP station stats (`wifi_stations`), analyzer channel maps and the second analyzer channel
  (`--two-channel`), a second DUT in one reservation. Analyzer ops other than `capture` get a 400,
  and the test grades without the analyzer (`wifi_cadence`: from the firmware's `[ft]` lines).
- Rig shell commands other than the ones above (iperf, tc, mount, `lan_relay.py`, the mesh RF
  controller).
- BLE pairing, multicast mDNS groups (the gateway answers queries; it does not show the device's
  goodbyes or announcements).

See `RESULTS.md` for what passes.

## Reading the simulator report

The headline counts selected tests, including any missing shard results. A first-attempt pass
needs one recorded passing attempt. The second count includes passes recovered by retries.
A named run counts only the requested tests. The comparison artifact records both commit
SHAs, the first attempt status and the number of attempts for each test.

The agreement column compares every test with a verdict on both sides. The headline says
whether the rig ran the same revision or a different one, and the comparison artifact records
it as `same_revision`. A disagreement across revisions is a weaker signal. A rig outage does
not establish a firmware failure. If the matching rig run finishes later, rerun just the
report job on the same commit to pick up its verdict.

The lane is informational by default. Before enforcing a check, look for three consecutive
full runs where every selected test passes on the first attempt. To require first-attempt
passes for `clock_sntp_netstack`, `map_upload_netstack` and `schedule_fire_netstack`, set
the Actions repository variable `HITL_SIM_REQUIRE_SMOKE` to `true`. Missing evidence also
fails this check. These tests already run in the full suite, so this adds no jobs or retries.
Named runs stay informational. This setting only affects the report job on runs with
simulator credentials. The existing path filters, fork exclusions and branch rules still apply.
