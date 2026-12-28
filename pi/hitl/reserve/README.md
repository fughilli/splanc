# pi/hitl/reserve — the generalized reservation module, wired into splanc

This directory brings [`hitl-reserve`](https://github.com/fughilli/hitl-reserve)
— the generalized hardware reservation/queueing system extracted from this repo's
`pi/hitl` rig — back into splanc as a Bazel module (`@hitl_reserve`, pinned in the
root `MODULE.bazel`).

This is now the rig's reservation system: the old `cmd/hitl-managerd` daemon,
`cmd/hitl` CLI, and `internal/*` have been removed, and the nix deploy
(`nix/hitl-app.nix` → `hitl-reserved --catalog reserve/catalog.json`) builds and
runs `@hitl_reserve`. Same rig behavior, on a reusable, hardware-agnostic engine
other repos share. The harness (`harness/hitl_client.py`) drives the daemon's HTTP
API directly and does its own ssh/scp/tunnel plumbing (splanc-specific, kept out of
the general CLI).

## Run

```bash
# Daemon (on a rig):
bazel run //pi/hitl/reserve:hitl-reserved -- \
  --catalog $(bazel info workspace)/pi/hitl/reserve/catalog.json \
  --host "$(hostname)" --workspace splanc --image hitl-test:latest

# Client:
export HITL_HOSTS="hitl-rig-1,hitl-rig-2,hitl-rig-3,amd-rig"
bazel run //pi/hitl/reserve:hitl -- status
bazel run //pi/hitl/reserve:hitl -- reserve --type esp32c6 -- ./run-test.sh
bazel run //pi/hitl/reserve:hitl -- reserve --unit led-mapper-pi-1   # the pin-only Pi
bazel run //pi/hitl/reserve:hitl -- reserve --type esp32c6+hackrf -- ./sdr-re.sh  # amd-rig composite
```

[`catalog.json`](catalog.json) expresses the splanc **Pi fleet** in the new schema;
set the Pi's real address and per-rig `--host`/`--workspace` at deploy.

### amd-rig — the SDR bench ([`catalog-sdr.json`](catalog-sdr.json))

`amd-rig` is an x86_64 mini-PC (deployed by `//pi/hitl:hitl_sdr`, an `amd64-generic`
board variant of the same flake — see the `pi/hitl/BUILD.bazel` header). It offers
**one composite reservable unit**, `c6-sdr` (type `esp32c6+hackrf`): **two**
ESP32-C6s wired next to a HackRF One, handed out **together as a single atomic
reservation** for reverse-engineering the ESP32's lower-layer WiFi/BT stacks (two
C6s enable TX/RX-between-DUTs experiments; the HackRF is the on-air oracle). The
reservation environment carries the ESP32 toolbox **and** an SDR toolbox
(`hackrf_info`/`hackrf_transfer`/`hackrf_sweep` + GNU Radio with gr-osmosdr, plus
`gnuradio-python` for flowgraphs — see `nix/container.nix` `withSdr`). Reserve it
with `--type esp32c6+hackrf` (or `--unit c6-sdr`); the daemon runs the environment
privileged (single-unit bench) so it reaches both C6s' ttys/USB-JTAGs and the
tty-less HackRF's raw USB.

**Addressing the two C6s in-container.** The daemon injects each DUT's port and
USB-JTAG serial as env: `HITL_TTY`/`HITL_ADAPTER_SERIAL` for DUT 0 and
`HITL_TTY_1`/`HITL_ADAPTER_SERIAL_1` for DUT 1. The toolbox commands
(`hitl-monitor`, `hitl-flash`, `hitl-jtag`, `hitl-gdb`) take a `--dut N` selector
(default `0`, so single-DUT habits are unchanged) that resolves the right
tty/adapter; `hitl-devices` prints the DUT→tty/serial map. Example:

```bash
hitl-devices                                  # list both C6s
hitl-flash --dut 0 bundle-a.tar.gz            # flash DUT 0
hitl-flash --dut 1 bundle-b.tar.gz            # flash DUT 1
hitl-monitor --dut 1 --seconds 5              # read DUT 1's console
hitl-jtag --dut 1                             # openocd against DUT 1's USB-JTAG
```

### P4 + C6 boards on a Pi rig (type `esp32p4-c6`, seeded)

An ESP32-P4 board with its C6 front end (the P4 player, `//firmware/player_app:esp32p4_player_c6`)
talks over a CH343 USB-serial bridge, not the Espressif USB-JTAG that discovery globs, so a rig
can't discover one. A rig that has one seeds it as a USB unit instead (no redeploy; the daemon
reads `/var/lib/hitl/seeded-units.json` within seconds):

```bash
bazel run //pi/hitl:seed_network_dut -- hitl-rig-4 --name p4-c --sku esp32p4-c6 \
    --usb-dev /dev/serial/by-path/platform-fe3c0000.usb-usb-0:1.4:1.0 \
    --station-mac b0:a6:04:98:6b:e8 --cap ethernet
bazel run //pi/hitl:seed_network_dut -- hitl-rig-4 --name p4-d --sku esp32p4-c6 \
    --usb-dev /dev/serial/by-path/platform-fe3c0000.usb-usb-0:1.2:1.0 \
    --station-mac b0:a6:04:98:68:84 --cap ethernet
```

Units are keyed by USB port (`/dev/serial/by-path/`) by default: the unit is whatever board
sits in that port, so a replaced board needs no reseed. A `/dev/serial/by-id/` path pins one
board by its serial number instead, for the cases that must follow a specific board.
(rig-4 today: p4-c is CH343 5B90121344, p4-d is 5B90177207.)

rig-1 and rig-5 have two P4 + C6 boards each (2026-12-23), on rig-1's bus-3 hub and rig-5's
bus-3 hub:

```bash
bazel run //pi/hitl:seed_network_dut -- hitl-rig-1 --name p4-e --sku esp32p4-c6 \
    --usb-dev /dev/serial/by-path/platform-xhci-hcd.1-usb-0:2.1:1.0 \
    --station-mac 10:bd:a3:a2:aa:ac
bazel run //pi/hitl:seed_network_dut -- hitl-rig-1 --name p4-f --sku esp32p4-c6 \
    --usb-dev /dev/serial/by-path/platform-xhci-hcd.1-usb-0:2.4:1.0 \
    --station-mac 10:bd:a3:91:ce:dc
bazel run //pi/hitl:seed_network_dut -- hitl-rig-5 --name p4-g --sku esp32p4-c6 \
    --usb-dev /dev/serial/by-path/platform-xhci-hcd.1.auto-usb-0:1.1:1.0 \
    --station-mac 98:a3:16:81:9e:d8
bazel run //pi/hitl:seed_network_dut -- hitl-rig-5 --name p4-h --sku esp32p4-c6 \
    --usb-dev /dev/serial/by-path/platform-xhci-hcd.1.auto-usb-0:1.4:1.0 \
    --station-mac 98:a3:16:81:d0:a0
```

`--station-mac` is the C6's Wi-Fi MAC. The CH343's serial says nothing about it, so without it
the container-to-board filter ([`nix/hitl-dutnet.nix`](../nix/hitl-dutnet.nix)) can't tell whose
address it is. The boot log prints it plus 2 (`[player] identity from the front end`). It belongs
to the board while the unit belongs to the port: **after swapping or replacing a P4, seed its
unit again with the new MAC.** Seeding replaces the whole unit, so repeat every option.

| unit | CH343 serial | C6 Wi-Fi MAC        |
| ---- | ------------ | ------------------- |
| p4-c | 5B90121344   | `b0:a6:04:98:6b:e8` |
| p4-d | 5B90177207   | `b0:a6:04:98:68:84` |
| p4-e | 5CF7179782   | `10:bd:a3:a2:aa:ac` |
| p4-f | 5CF7180564   | `10:bd:a3:91:ce:dc` |
| p4-g | 5CF7153559   | `98:a3:16:81:9e:d8` |
| p4-h | 5CF7155722   | `98:a3:16:81:d0:a0` |

rig-1 already seeds three network DUTs, so its fifth seeded unit needs `seeded_max` 6 (and the
matching `networkMaxDuts` firewall range). Flashing a P4 needs a rig image whose `hitl-flash`
ships `esptool5`.

The resource type `esp32p4-c6` (in [`catalog.json`](catalog.json)) carries `flash`, `monitor`,
`improv`, `wss-app`, `chip:esp32p4`, `p4` and `c6-coproc`. `ethernet` is per unit: only
hitl-rig-4's two boards (Waveshare, IP101 PHY fitted) are cabled to the rig LAN's switch and get a
DHCP address there, so only they are seeded with `--cap ethernet` (the daemon unions a seeded
unit's `capabilities` with its type's). Boards without the PHY (rig-5's, rig-1's, the Mac mini's)
are seeded without it, and a test that needs Ethernet (`p4_eth_runtime`) requires the cap. A seeded
unit is pin-only, so only `hitl reserve --type esp32p4-c6` or `--unit p4-c` lands on one, never a
C6 test's caps-only request. In the container the board's console is `/dev/ttyACM0`, as a C6's.
Opening that port pulses RTS, which resets the P4 (the CH343 wires RTS to EN). The P4 updates its
own C6 (the flasher layout, `docs/design/c6-sdio-dfu.md`), so flashing the P4 is enough.

## Concurrency limits and deploys

**Limits change live.** The nix options `hitl.maxConcurrent` and
`hitl.maxConcurrentPerClass` (pi/hitl/nix/hitl-app.nix) are only the daemon's
defaults. To change them on a running rig, with no restart:

```sh
pi/hitl/scripts/hitl-limits.sh all                                   # every rig: caps + usage
pi/hitl/scripts/hitl-limits.sh hitl-rig-4 --set max=6,esp32p4-c6=2 --reason "P4s bookable"
pi/hitl/scripts/hitl-limits.sh hitl-rig-4 --set esp32c6=3            # one class; 0 removes a cap
pi/hitl/scripts/hitl-limits.sh hitl-rig-4 --reset                    # back to the nix defaults
```

- Scale-up admits queued work at once.
- Scale-down never stops a running reservation; admission pauses until usage is
  under the new cap.
- The change persists on the rig (`/var/lib/hitl/limits.json`) and wins over the nix
  defaults until `--reset`, so after changing a nix default on a rig that has an
  override, reset (or set) it there too.
- The script reads the rig's admin token over ssh (`/var/lib/hitl/admin-token`,
  created by the daemon), or uses `$HITL_ADMIN_TOKEN`. The Go CLI does the same with
  `hitl limits --host http://RIG:8087 --set … --token-file …`.

**Deploys don't wait for idle.** A `deploy_live` / `:update` switch restarts only
`hitl-reserved`:

- Each reservation container runs in its own systemd scope (`--systemd-run`).
- The unit has `KillMode=process` and `stopIfChanged = false`.
- `hitl-image-load` no longer removes running containers.
- The new daemon reloads `queue.json` (queued and active reservations) and re-adopts
  every container still running. Queued clients keep their ids and positions, and
  running tests keep their ssh sessions on the old image until they finish. New
  reservations start on the new closure.

If a test does lose its rig anyway (a reboot), `hitl_client` raises `RigLost`
(`rig-lost: …`). The CI verdict re-runs it and does not count it against the test.

## Concept mapping (pi/hitl → hitl-reserve)

| pi/hitl (managerd)                                      | hitl-reserve                                                                             |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| DUT (a board, or a network DUT)                         | **unit** — now composable from ≥1 **component** (e.g. a C6 + a HackRF reserved together) |
| SKU (`skus.bzl`)                                        | **resource type** (component capabilities) + **unit type** (reservation target)          |
| `runner.Device` (name, kind, sku, devices, env)         | **component** (+ unit bundles several)                                                   |
| network DUT is pin-only (kind=="network")               | `pin_only` unit (explicit, not kind-inferred)                                            |
| logic analyzer broker (`internal/analyzer`, `/capture`) | **shared resource** (`shared.Broker`), generic `POST /shared/{name}`                     |
| `logic-analyzer-*` caps from the channel map            | shared-resource **binding** caps + live discovery `TapCaps`                              |
| `--discover` by-id USB monitor                          | `discovery` block in the catalog                                                         |
| pool over `$HITL_SERVERS`                               | pool over `$HITL_HOSTS`                                                                  |
| metrics labeled `rig`                                   | metrics labeled `host` **and** `workspace` (multi-repo dashboards)                       |
| `--dut '{…}'` flags / seeded network-DUT file           | declarative `catalog.json` (+ optional discovery)                                        |

## What still lives in `pi/hitl` (not generalized)

The ESP-specific extras that don't generalize stay on the managerd path for now:
per-reservation BLE/HCI (btmon) capture, the NetworkManager provisioning-AP
controller (hitl-reserve exposes a generic `engine.Hook` to reattach this), the
flash/monitor/ble/jtag/gdb toolbox subcommands, and the FX2 WS2812 `.sr`
reset-synthesis decode fix (`FUG-140`). Migrating those onto hitl-reserve
(as a custom runner image + shared-resource brokers + Hook) is the follow-up.

## Co-developing hitl-reserve locally

```bash
bazel run //pi/hitl/reserve:hitl-reserved \
  --override_module=hitl_reserve=/path/to/hitl-reserve -- --catalog …
```

Re-pin the `git_override` commit in the root `MODULE.bazel` when hitl-reserve
changes (and to its `main` SHA once its import PR merges).
