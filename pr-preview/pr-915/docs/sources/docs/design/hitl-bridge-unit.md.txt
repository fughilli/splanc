# A Splanc bridge on the HITL rig

Status: proposal (desk D-629). Nothing is bought, deployed or changed on a rig yet.

## 1. Summary

The bridge-as-mesh-node work (#704 pimesh service, #705 agent mesh, #706 map, #709 app flow) has
never run on hardware. Today the only way to check it is the owner's bench in D-629: update the
home Pi 3A+ bridge, `splanc-bridge mesh join` over SSH, admit it in the app, look at the map.
This spec puts a dedicated bridge on a HITL rig as a reservable DUT, so agents can run those
steps, and the other bridge checks, themselves.

- **Hardware:** a Raspberry Pi 3A+ (the field board), its own power supply switched by a USB
  relay, a USB Ethernet adapter for management, a 3.3 V USB-UART on the GPIO console, and an SD
  card mux so a known-good image can be rewritten without hands. About $160 (§2.4).
- **Placement:** hitl-rig-1, in the shared rack next to rig-1's C6 hub, on rig-1's provisioning
  AP (§2.5). rig-1 already hosts the two LED-Mapper DUT Pis, so the network-DUT path is proven there.
- **Registry:** a seeded, pin-only network unit `pi-bridge-1` of a new resource type `pi-bridge`.
  It gets rig-1's `ap:hitl-rig-1` colocation domain by default. Mesh tests reserve it with C6s
  as one shaped request (`within: "rf"`) (§3).
- **Per reservation:** reset the bridge's state in place (pairing, mesh, Wi-Fi, agent bundle),
  boot a known-good or the candidate system as a NixOS generation, and rewrite the SD card only
  when the bridge can't be recovered otherwise (§4).
- **Tests:** D-629 end to end (§5.1), the system OTA from 1.3.x and its rollback and power-cut
  cases, the agent bundle update, Improv, and the cloud relay link against a relay in the
  reservation container (§5).
- **Prerequisite, not covered by this spec:** every released bridge image still bakes agent
  bundle 1.8.2 (`pi/bridge/image/agent-pin.json`, unchanged since #309). `splanc-mesh.service`
  runs pimesh from the baked bundle and its `ConditionPathExists` skips it when the bundle
  has none. So no released image runs the mesh member yet, the owner's bridge included. The
  1.18.1 bundle on splanc.io does ship `pi-bridge/mesh/pimesh`. A pin bump plus a
  `pi-bridge-v1.5.0` tag is needed before D-629 can pass on any bridge, HITL or home.

## 2. Hardware

### 2.1 Board: Pi 3A+

| | Pi 3A+ (recommended) | Pi Zero 2 W | Pi 3B+ |
| --- | --- | --- | --- |
| Matches the field bridge | **yes** (D-611 bench board) | no | no |
| Wi-Fi chip | CYW43455, the chip the mesh transport was measured on (mesh-pi-transport.md §4.1) | CYW43436, never measured for the mesh (§6 item 2) | CYW43455 |
| RAM | 512 MB + zram (the field's tight case for OTA and Node) | 512 MB + zram | 1 GB |
| USB | 1 × USB-A on mainline dwc2 (rpi.nix) | 1 × micro-USB OTG | 4 × USB-A + Ethernet behind dwc_otg |
| Ethernet | none: needs a USB adapter | none: needs an OTG adapter | built in |
| Image | `image-pi3` (shared with 3B/3B+) | `image-zero2w` | `image-pi3` |
| Price | ~$25 | ~$15 | ~$35 |

The 3A+ exercises what the owner's bridge runs: 512 MB, the dwc2 USB path, the CYW43455 driver
and firmware, and the patched brcmfmac. A Zero 2 W would test a radio no user bridge has been
checked on. A 3B+ hides the memory limit.

### 2.2 What else the bridge needs

- **Power:** its own 5.1 V / 2.5 A micro-USB supply on a rack outlet, not rig USB. The rig Pi 5s
  run on PoE HATs with a 1.6 A USB budget that 4 C6s already use (hitl-rig-usb-power-budget).
- **Power control:** a 1-channel USB relay on the supply's 5 V line, wired through the
  **normally-closed** contact. With no USB or a rebooting rig, the bridge stays powered. The
  relay's USB side is a CH340 serial port on rig-1's USB, passed into the reservation as a unit
  component. Only the holder of `pi-bridge-1` can switch it. Needed for power-cut tests (§5.2),
  hard hangs and the re-image path. The LED-Mapper Pis have no switchable power, so
  `max_ota_gate` fakes power cuts with `sysrq`, which can't cut power during the boot firmware.
- **Management link:** a USB 2.0 Ethernet adapter (RTL8152 or AX88772) on the 3A+'s only USB
  port, cabled to the rack switch like every other DUT Pi (pi/hitl/README.md: "every rig and DUT
  Pi is on Ethernet"). Improv, AP joins and mesh tests all cycle `wlan0`. Ethernet keeps SSH up
  while they do. In the HITL image `eth0` is `ipv4.never-default`, so the bridge's own traffic
  (relay, OTA downloads, fixtures) goes over Wi-Fi as in the field (§6).
- **Console:** a 3.3 V USB-UART with a unique serial number (FT232R or CP2102N), on GPIO 14/15
  (header pins 8 and 10, ground on 6), into rig-1's USB. `rpi.nix` already puts the kernel
  console on `serial0` at 115200. This is the out-of-band view: boot, the stage-1 watchdog, the
  OTA trial boot, kernel panics. The DUT serial log rule (hitl-firmware-logs-standard) is met
  the way it is for C6s: the harness captures the console for the whole reservation and attaches
  it to any failure.
- **SD card mux:** an SDWire-class mux (SDWireC or compatible: a microSD adapter in the Pi's slot,
  USB mass storage on the rig side, a USB control interface to switch). With the Pi off, the
  reservation writes a known-good image to the card, switches the card back and powers on. This
  is the only way to recover a card that no longer boots without the owner. It is also the only
  way to test the U-Boot to tryboot card migration (§5.2, T7), which changes a card for good.
- **Cards:** two 32 GB high-endurance microSD cards. One goes in the mux. The spare is flashed
  with the known-good image and kept on the rack.
- **No OLED HAT** at first. The display's confirm flow goes through
  `/run/splanc-update-request/<action>` files, which the tests write directly (§5.3). A HAT
  would cover the UART pins unless it's on a stacking header. It can be added later for display
  tests.

### 2.3 Wiring

```text
rack outlet ── 5.1 V PSU ── relay (NC) ── micro-USB PWR ─┐
                                                         │  Pi 3A+  (SD slot: SDWire card adapter)
rig-1 USB ── USB-UART ─── GPIO 8/10/6 (console) ─────────┤
rig-1 USB ── relay control (CH340)                       │
rig-1 USB ── SDWire (mass storage + control) ── card ────┤
rack switch ── USB Ethernet adapter ── USB-A ────────────┘
          wlan0 ~~~ rig-1 provisioning AP ~~~ rig-1 C6 DUTs (same rack, < 1 m)
```

Put the SDWire and the UART on the rig-1 Pi 5's other USB controller from the C6 hub. A card
write is a few hundred MB of bulk traffic, and the C6s' flashing shares the bus with the hub
(hitl-rig-hardware-constraints). The relay and the UART each draw well under 50 mA.

### 2.4 Cost (approximate, December 2026)

| Item | Qty | ~USD |
| --- | --- | --- |
| Raspberry Pi 3A+ | 1 | 25 |
| 5.1 V 2.5 A micro-USB supply (official) | 1 | 10 |
| 32 GB high-endurance microSD | 2 | 24 |
| USB 2.0 Ethernet adapter (RTL8152/AX88772) + patch cable | 1 | 15 |
| 3.3 V USB-UART, FT232R or CP2102N, with jumper wires | 1 | 12 |
| 1-channel USB relay (CH340) + micro-USB power pigtail | 1 | 12 |
| SD card mux (SDWireC or compatible) | 1 | 60 |
| **Total** | | **~160** |

Without the SD mux it's about $100. You then lose the unattended re-image (a dead card waits
for the owner) and the card-migration test. Prices vary by seller; the mux is the uncertain one.

### 2.5 Which rig

| | rig-1 (recommended) | rig-5 | rig-2 |
| --- | --- | --- | --- |
| C6s on its AP | 4 | 2 (XIAO) | 5 |
| Precedent | hosts both DUT Pis (seeded network units, Ethernet, the `max_ota_gate` pattern) | none | none |
| Load | moderate | light | busiest, has the analyzer (scarce) |
| AP | onboard Pi 5 | RTL8851BU dongle; rig-4's twin has throughput trouble (D-766) | onboard Pi 5 |
| Mesh tests already run there | `mesh_app_e2e`, `mesh_join_admin` | 2-board gangs only | yes |

rig-1 is the natural home. A bridge + 2 C6 gang leaves 2 of its C6s for other work, and
bridge + 3 C6 is possible when a test needs a hop. rig-5 is the fallback: bridge + its 2 XIAO
C6s makes a 3-node mesh without taking capacity from rig-1. Its dongle AP adds a variable that
has nothing to do with the bridge.

**Radio range.** All rigs share one 12U rack, so any spot within a metre of rig-1's C6 hub has
the same geometry the C6 mesh tests already use. The bridge meshes on its AP's channel
(AP-anchored, mesh.md §4.2), and rig-1's C6s join the same AP, so they share one channel by
construction. C6s on other rigs are on other APs and other mesh ids. A mesh member ignores other
meshes' frames.

## 3. Registry

### 3.1 The unit

The bridge is a network DUT like the LED-Mapper Pis: seeded at runtime into
`/var/lib/hitl/seeded-units.json`, with no image rebuild. It is a **composite** seeded unit
(`discovery.SeededUnit.Components`, already in hitl-reserve), so the console, relay and mux go to
whoever holds the bridge:

```json
{
  "name": "pi-bridge-1",
  "type": "pi-bridge",
  "kind": "network",
  "address": "pi-bridge-1.local",
  "env": {
    "HITL_DUT_ADDR": "pi-bridge-1.local",
    "HITL_DUT_SSH_USER": "root",
    "HITL_DUT_SSH_PORT": "22",
    "HITL_DUT_BLE_MAC": "<the 3A+'s onboard BT MAC>",
    "HITL_BRIDGE_BOARD": "pi3"
  },
  "components": [
    {"name": "pi-bridge-1", "type": "pi-bridge", "kind": "network", "address": "pi-bridge-1.local"},
    {"name": "pi-bridge-1-console", "type": "uart-console", "kind": "usb",
     "devices": ["/dev/serial/by-id/usb-FTDI_FT232R_USB_UART_<serial>-if00-port0"],
     "env": {"HITL_BRIDGE_CONSOLE": "/dev/serial/by-id/usb-FTDI_FT232R_USB_UART_<serial>-if00-port0"}},
    {"name": "pi-bridge-1-power", "type": "usb-relay", "kind": "usb",
     "devices": ["/dev/serial/by-path/<rig-1 port>"],
     "env": {"HITL_BRIDGE_RELAY": "/dev/serial/by-path/<rig-1 port>"}},
    {"name": "pi-bridge-1-sd", "type": "sd-mux", "kind": "usb",
     "devices": ["/dev/disk/by-id/<sdwire disk>", "/dev/bus/usb/<sdwire ctl>"],
     "env": {"HITL_BRIDGE_SDMUX": "<sdwire serial>"}}
  ]
}
```

- `seed-network-dut.sh` writes only single-component units today. It gains `--component
  NAME:TYPE:DEVICE` (repeatable), or this entry is written with the same atomic copy. Either way
  it's a splanc change, not a hitl-reserve one.
- Seeded units default to **pin-only**: only a request for type `pi-bridge` or unit
  `pi-bridge-1` lands on it, never a caps-only C6 job.
- The relay is a CH340 with no serial number, so it's addressed by USB path. Only one sits on
  the rig, and the path is fixed by the port it's plugged into.

### 3.2 Catalog

`pi/hitl/reserve/catalog.json` (fleet-identical, baked into every rig image) gains:

```json
"pi-bridge":    {"kind": "network", "capabilities": ["pi-bridge", "mesh-radio", "improv", "board:pi3a"]},
"uart-console": {"kind": "usb",     "capabilities": ["console"]},
"usb-relay":    {"kind": "usb",     "capabilities": ["power-switch"]},
"sd-mux":       {"kind": "usb",     "capabilities": ["sd-mux"]}
```

and rig-1's host cap rises by one (6 to 7) with a `pi-bridge` class cap of 1. This ships with the
next idle-gated rig-1 redeploy, which the hitl-reserve pin bump (#889) also needs.

### 3.3 Colocation and the scheduler

hitl-reserve #25 gives every unit without explicit domains the catalog's default domains. The
fleet catalog has no `domains` block yet, and on a host without one, #26 treats the whole host as
one colocation scope. That already puts `pi-bridge-1` with rig-1's C6s. Step 3 of the rollout
adds `"domains": {"ap:{host}": {"kind": "rf"}}` and `"default_domains": ["ap:{host}"]`, so the
scope has a name (`ap:hitl-rig-1`) on the schedule view and in `/status`. A mesh test asks for
one shape (#26, client in #885):

```json
{"owner": "bridge_mesh_join@runner", "priority": "pr-ci",
 "shape": {"members": [{"unit_type": "pi-bridge", "count": 1},
                       {"unit_type": "esp32c6",   "count": 2}],
           "colocation": {"within": "rf"},
           "expected_seconds": 900},
 "estimate_key": "//pi/hitl/harness:bridge_mesh_join"}
```

- The grant is all or nothing, so a bridge is never held idle while C6s gather (`mesh_gang.py`'s
  problem).
- A single bridge holds a scarce capability (#25: at most 3 units). With `--planner=on` (#27),
  bridge shapes are planned first, and work that doesn't need the bridge can't take it while a
  bridge shape waits.
- Single-unit bridge tests (Improv, OTA, relay) ask for `{"unit_type": "pi-bridge"}` alone.
- Until #885/#889 are live on rig-1, the first tests use `mesh_gang.acquire_gang` with the bridge
  pinned (`--unit pi-bridge-1`) plus N C6s on the same server. That's the path the mesh tests
  use today.

## 4. Provisioning per reservation

### 4.1 Images and generations

Three systems, all for `pi3`, built by `pi/bridge/image` (Nix, not Bazel, like
`max_ota_images.sh`):

| Name | What | Trusts | Kept as |
| --- | --- | --- | --- |
| **golden** | `image-pi3-hitl` at the newest `pi-bridge-v*` tag | release key + TEST key | GC root `/nix/var/nix/gcroots/hitl/golden`; also the `.img.zst` the mux writes |
| **old** | the stock `pi-bridge-v1.3.2` pi3 system (released, release key only) | release key | GC root `hitl/old` |
| **candidate** | `image-pi3-hitl` from the change under test (its agent bundle built from the same tree) | release key + TEST key | per run, dropped at release |

`image-pi3-hitl` is the field `image-pi3` plus a small, listed delta (a module `nix/hitl.nix`,
only in the `-hitl` outputs):

- the rig's deploy key in `/var/lib/splanc-ssh/authorized_keys`, so sshd runs;
- the checked-in TEST OTA key next to the release key in `ota-public-keys.txt`. This mirrors
  `max_ota_gate`, which signs with the TEST key for a TEST-trust updater, never the release key;
- `SPLANC_AUTO_UPDATE=0`, so background checks never race a test;
- `eth0` as `never-default` (§2.2);
- the agent bundle from the build tree (`//agent:bundle`) instead of `agent-pin.json`, so
  pimesh and agent changes in the change under test are what runs;
- `enable_uart=1`, if `nixos-raspberrypi` doesn't already set it for the pi3 console.

Nothing else differs. The field image never trusts the TEST key.

### 4.2 Start of a reservation (`bridge_dut.prepare`)

All over SSH on Ethernet, all on the DUT. Target: under 2 min when the bridge is already on
golden.

1. **Reach it.** If SSH doesn't answer in 60 s, run the recovery ladder (§4.4).
2. **Pick the system.** If the running system isn't the one the test asks for (golden by
   default), boot it: `nix-env -p /nix/var/nix/profiles/system --set <path>`, then
   `switch-to-configuration boot`, then reboot. `deploy_live` and `max_ota_gate` do the same.
   A candidate comes from Cachix: the bridge has internet through the rig AP's NAT, and `nix copy
   --from https://fugstudio.cachix.org` runs with the cache's public key passed on the command
   line. Its closure differs from golden by a few MB unless nixpkgs moved.
3. **Reset state** (services stopped, then started again):
   - `/var/lib/splanc-bridge`: bridge identity and hub config. Deleted, so pairing starts fresh.
     The test can ask to keep it (the OTA test checks that it survives).
   - `/var/lib/splanc-mesh`: device key, mesh state, provisioner token. Deleted, so the bridge
     isn't a member of any earlier run's mesh. A new device key also means no admit from an
     earlier run can match it.
   - `/var/lib/splanc-agent`: the installed bundles and update status. Reset to the baked one.
   - NetworkManager: every `splanc-wifi*` profile is removed except `hitl-ap` (rig-1's AP,
     written by `prepare` from `hitl wifi`). Improv tests remove that one too.
   - `/var/lib/splanc-ssh` and the SSH host key are kept, so access survives.
4. **Health:** `splanc-bridge`, `splanc-display`, `splanc-mesh` and NetworkManager are active,
   `status.json` reads `unpaired`, `wlan0` is associated to `hitl-ap`, and `pimesh status`
   answers with no mesh.

`prepare` never writes the SD card. Generations plus deleting state cover every test in §5
except T7.

### 4.3 End of a reservation

The bridge leaves any mesh (`splanc-bridge mesh leave`), and the C6s leave theirs (as
`mesh_join_admin` does). The bridge then goes back to golden if a test changed the system. The
console log and journals (`journalctl -b -1` too, after a reboot) go to `$HITL_SERIAL_LOG_DIR`
whatever the verdict. The next reservation's `prepare` doesn't trust any of this; it checks
again.

### 4.4 Recovery ladder

When SSH doesn't come back:

1. Read the console. If there's a login prompt but no network, restart NetworkManager over the
   console.
2. Power-cycle with the relay (5 s off). Wait 3 min; the first boot after a re-image takes
   longer (`splanc.boot_deadline`).
3. Re-image: power off, switch the mux to the rig, write `golden.img.zst` with a read-back check,
   switch the mux to the Pi, power on. Then re-seed `authorized_keys` and `hitl-ap` from the
   console or the boot partition (`splanc-flash-config` imports them from FAT on first boot,
   the flasher's path).
4. If it's still down, the test **fails** and names the unit (owner rule: a broken rig is a CI
   failure, never a skip). The harness cordons `pi-bridge-1` and files one desk TODO asking the
   owner to swap in the spare card.

## 5. Tests

Every test is a harness `py_binary` like `max_ota_gate` (its systems are Nix-built, passed with
`--images`), tagged `hitl` + `manual` and run by a bridge lane (§5.5). Results go out as
`HITL_METRIC` lines; each prints `RESULT ... verdict=PASS|FAIL`.

### 5.1 T1 `bridge_mesh_join`: D-629, automated

Shape: bridge + 2 C6 on rig-1 (`within: rf`).

| D-629 step | Automated as |
| --- | --- |
| 1. Update the bridge (OTA from 1.3.x) | T2 covers the OTA itself. Here `prepare` boots the candidate as a generation. |
| 2. `splanc-bridge mesh join` | Flash both C6s with `:esp32c6_netstack_meshdev`, wire-provision them onto rig-1's AP, form a mesh on C6 #0 with `mesh_admin_tool` (as `mesh_join_admin`). Then `splanc-bridge mesh join` over SSH: the agent reads the mesh id from a fixture's `get_mesh` and pimesh asks to join. |
| 3. Admit it | Two variants. **Protocol:** `mesh_admin_tool` admits the pending member whose key hash matches the bridge's (`pimesh status`). **App:** the `mesh_app_e2e` Playwright driver taps "Add bridge to mesh" (#709) and walks its five stages. The protocol variant runs on every bridge-lane run, the app variant nightly. |
| 4. Map and neighbours | `splanc-bridge mesh` and `get_mesh` (#705): the bridge is a member of kind `bridge` (firmware marker `0x18d4bfec`, fps 0). It lists both C6s as radio neighbours with RSSI and delivery above a floor. The gateway's topology lists the bridge with links both ways. App variant: a screenshot of `#/mesh/topology` with the bridge's square, attached to the result. |

It then checks what the owner would only see by accident:

- **Control:** the app certifies the bridge's delegate key, then `mesh_send set_brightness` from
  the bridge reaches both C6s with an OK each (#705's delegate path).
- **Effects keep running:** both C6s render through the whole join and admit (their frame
  counters advance every second). Admitting a member must not cut an effect.
- **Channel mismatch:** move the bridge to a second AP profile on another channel. `pimesh
  status` must report `channel_ok: false` with the hint text, and the bridge must not hop.
- **Leave:** `splanc-bridge mesh leave`; the gateway drops it within `MEMBER_STALE_US`.

### 5.2 T2 to T7: system OTA (single unit, like `max_ota_gate`)

| Test | What |
| --- | --- |
| T2 `upgrade` | Boot **old** (1.3.2), plant a sentinel in `/var/lib/splanc-bridge`, pair once with a sandbox relay (T5) so `bridge.json` is real, then OTA to the target with `splanc-system-update install --channel <pointer>`. Checks: boots the new system through tryboot, health check commits, identity, pairing, Wi-Fi profiles, SSH host key and sentinel unchanged by hash, `splanc-mesh` now active. |
| T3 `badsig` | A pointer whose manifest has one flipped signature bit: refused before any NAR is fetched. |
| T4 `unhealthy` | A candidate whose `splanc-bridge` never stays up: tryboot trial, health check fails, old system back by itself. |
| T5 `powercut` | Relay off half way through the NAR download, and again during the trial boot: comes back on the old system, resumes or rolls back. Real power cuts, which `max_ota_gate` can only fake. |
| T6 `boot` | Power-on to splash and to `splanc-bridge` active, timed from the console. Catches boot-time regressions on the 3A+ that rpi.nix's measurements assume. |
| T7 `card-migration` | Mux-write the 1.2.0 card (U-Boot), boot it, OTA to the target: the one-way U-Boot to tryboot migration (`system-update-rpi.nix`). Then re-image golden. Nightly or at release only: it writes the card twice. |

Two signing cases:

- **Per change:** the candidate is signed with the TEST key, and the channel pointer and NARs are
  served from the reservation container through an SSH reverse tunnel (`max_ota_gate`'s
  pattern). T2 then runs from golden, not 1.3.2, because stock 1.3.2 trusts only the release
  key.
- **Per release (the real "OTA from 1.3.x"):** `pi-bridge-image.yml` publishes a tag's signed
  OTA to a **staging** pointer first (`pi-bridge-ota-rc`). T2 runs from stock 1.3.2 against that
  pointer, and only a pass moves the public `pi-bridge-ota` pointer. This gates every bridge
  release on the board users have. It's a workflow change; the signing job is unchanged.

### 5.3 Agent bundle update

The container serves a `latest.json` for the bundle under test. The test runs `selfupdate.py
check --latest <tunnelled url>` and checks the offer in `update-status.json`. It then confirms the
way the OLED does, by touching `/run/splanc-update-request/install-agent` as user `splanc`.
Checks: the bundle is swapped, the previous one is kept, the bridge restarts, and the pairing is
kept. A bad sha256 is refused.

### 5.4 Improv and the relay

- **Improv** (single unit): remove every Wi-Fi profile. Over BLE from the rig's adapter
  (`hitl_improv.py`, pinned by `HITL_DUT_BLE_MAC`, like the LED-Mapper Pis), provision the
  bridge onto rig-1's AP. Checks: the stored keyfile matches the flasher's rendering, the URL
  returned ends in `#splanc-bridge`, and a second provision with the same SSID replaces the
  profile in place. A wrong password restores the previous network and returns
  `UNABLE_TO_CONNECT`. A fresh scan is done every time (#698's flow).
- **Relay link in a sandbox:** `splanc-agent relay` runs in the reservation container (the
  relay Worker on Node, `src/relayHost.ts`) and is reverse-tunnelled to the bridge's
  `localhost`. `SPLANC_RELAY` points at it, so no traffic goes to splanc.pages.dev. Checks:
  the pairing code in `status.json`, redeem, a cloud MCP `list_players` through the relay that
  returns the gang's C6s, `revoke-all`, and the bridge reconnecting after the relay restarts.
  Run as a gang (bridge + 1 C6) so there's a player to list.

### 5.5 Lane and selection

- **Bridge lane:** opt-in and path-selected, like the phone lanes. An `overrides.toml` rule
  turns it on for changes under `pi/bridge/**`, `pi/mesh_radio/**`, `agent/src/bridge/**`,
  `web/src/net/bridgeMeshJoin.ts` and the mesh crates pimesh links. The candidate closure is
  built on the existing aarch64 runner (`pi-bridge-image.yml` gains a PR-time `pi3-hitl` build
  of the closure only, no image or flasher) and pushed to Cachix.
- **Per change:** T1 (protocol variant), T2 to T4, 5.3, Improv.
- **Nightly and at release:** everything, including T1's app variant, T5 to T7 and the relay test.
- A change that touches none of those paths never reserves the bridge.

## 6. Network

- **Rig AP.** The bridge joins rig-1's provisioning AP (`hitl-rig-1`, NetworkManager shared mode:
  DHCP and NAT to the rack uplink), the AP every rig-1 C6 joins. The AP is brought up for
  reservations. The bridge's `hitl-ap` profile autoconnects, so the bridge rejoins whenever the
  AP comes back. The AP is 2.4 GHz, as the C6s and the mesh need.
- **Containers are routed, not bridged.** A reservation container reaches the AP subnet routed
  (10.88.x to 10.42.0.x), so multicast never reaches it (hitl-rig2-multicast note; true on
  every rig). The tests never need mDNS from the container:
  - they reach the bridge at its seeded Ethernet address (resolved host-side, as for
    `pi-ledmapper-*`) or its unicast Wi-Fi address;
  - they read what the bridge sees from its side (`splanc-bridge status`, `get_mesh`).
- **The bridge's own discovery** runs on `wlan0`, at layer 2 on the AP with the C6s, so it's the
  field's mDNS path. The AP must forward multicast between stations; NetworkManager's AP mode
  does by default. Rollout step 4 verifies it once. If it doesn't, the fallback is
  `add-player <ip>` per C6, and that becomes a finding to report.
- **Isolation: the main open risk.** rig-1's AP is shared by every reservation on rig-1. The
  bridge agent opens a session to every fixture it discovers (#705), and that would include
  other reservations' C6s. On a heap-starved C6, an unexpected TLS session can fail someone
  else's test. Before the bridge joins the lane, the agent needs a fixture allow-list
  (`SPLANC_BRIDGE_PLAYERS=<addr,...>`, empty = discover all as today), and the HITL image sets it
  from the reservation's C6 addresses. A small agent change with a unit test; it ships in the
  agent, but only the HITL image sets it. Mesh frames need no such fix: a member ignores other
  mesh ids.
- **Egress.** The bridge's default route is `wlan0`, through the AP's NAT. That's how relay,
  Cachix and GitHub release downloads leave, as in the field. Ethernet is only for management and
  is never the default route.

## 7. Rollout

| # | Step | Who | Effort |
| --- | --- | --- | --- |
| 0 | Bump `agent-pin.json` to the current bundle (at least 1.18.1, has pimesh) and cut `pi-bridge-v1.5.0`. Unblocks D-629 for the home bridge too. | agent | 0.5 day |
| 1 | `nix/hitl.nix` + `image-pi3-hitl` (+ golden `.img.zst` on tags), the agent fixture allow-list, the PR-time closure build | agent | 1.5 days |
| 2 | Buy the parts (§2.4); flash the golden image to both cards; wire it per §2.3 beside rig-1's hub; plug the Ethernet into the rack switch; tell the agent it's powered | **owner** | ~1 h hands-on |
| 3 | Find the by-id/by-path devices, write the seeded entry (§3.1), catalog types, domains and rig-1 caps, toolbox additions (an SDWire control tool, a relay CLI, `zstd`) in `container.nix`; idle-gated rig-1 redeploy, with #889 if not done | agent, **owner approves the redeploy** | 1 day |
| 4 | Smoke: reserve `pi-bridge-1`; console, relay power-cycle, mux write and boot, `prepare` from cold; check multicast between AP stations (§6) | agent | 0.5 day |
| 5 | `bridge_dut.py` (prepare / restore / recovery, with pure, unit-tested verdicts), then T1 | agent | 2–3 days |
| 6 | T2–T7 + the staging-pointer release gate in `pi-bridge-image.yml` | agent | 2–3 days |
| 7 | 5.3, Improv, relay; the bridge lane rule; nightly schedule | agent | 2 days |
| 8 | Reply on D-629 with T1's results and map screenshot; close it | agent | — |

About 10 agent-days in all; steps 5–7 can run in parallel once step 4 passes. The owner's part
is buying, one hour at the rack, and approving one rig-1 redeploy.

### 7.1 Host changes, and why they're allowed

Everything the tests change is on the DUT: the bridge Pi, its card, and its relay, console and
mux, which are its components. On rig-1 the changes are the seeded-unit entry, the catalog's new
resource types and caps, and container toolbox packages. Those are missing HITL features (the
pi/hitl README's rule) and go in through `pi/hitl` and its deploy, never by hand. No
hitl-reserve change is needed: composite seeded units, device passthrough, default domains,
shapes and the planner all exist.

## 8. Risks

| Risk | Mitigation |
| --- | --- |
| The bridge agent opens sessions to other reservations' C6s on the shared AP | Fixture allow-list (§6) before the lane goes live; until then bridge tests run as a full-rig shape (all of rig-1's C6s) |
| One scarce unit becomes a queue bottleneck | Path-selected lane, scarce-first planner, nightly for the slow tests; a second bridge on rig-5 later if the queue says so (the capacity recommender, #890, can price it) |
| SD card wear and corruption | Generations instead of image writes, high-endurance cards, journal in RAM (already), the mux and a spare card |
| The HITL image differs from the field image | The delta is one module (§4.1); T2 at release runs from the **stock** 1.3.2 system against the release-signed OTA, so the release path is tested with no HITL delta |
| A rig-1 redeploy drops queued reservations | Idle-gated switch (hitl-idle-gated-deploy), with owner approval |
| Ethernet hides Wi-Fi-only behaviour | `never-default` on `eth0`; the relay, OTA and fixture traffic all go over `wlan0` |
| The 3A+'s one USB port has the Ethernet adapter | Nothing else needs it: console on GPIO, power and SD from outside |
| rig-1 down = bridge tests down | They fail as RIG_DOWN (owner rule); rig-5 is the documented second home |
| 1.3.2 pointer or NARs pruned from releases | The **old** system is GC-rooted on the card; T2's start doesn't depend on GitHub |

## 9. What the owner does

1. Decide the hardware and placement (desk decision filed with this spec).
2. Buy the parts in §2.4.
3. When the agent has published the golden image, write it to both cards with the Bridge Flasher
   or `dd`. The agent supplies a `splanc-bridge.conf` and `authorized_keys` for the boot
   partition, so no Wi-Fi details need typing.
4. At the rack, next to rig-1's C6 hub:
   - card in the SDWire, SDWire in the Pi;
   - UART on header pins 6, 8 and 10;
   - USB Ethernet in the Pi's USB-A, cabled to the switch;
   - relay inline on the supply, NC contact;
   - UART, relay and SDWire USB into rig-1, on the controller that isn't the C6 hub's;
   - supply into the PDU.
5. Approve the one idle-gated rig-1 redeploy that adds the catalog types and toolbox.

After that, D-629's four steps are a reservation an agent runs.
