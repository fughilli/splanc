# A Splanc bridge on the HITL rig

Status: being built (desk D-629, D-839). Revised for hitl-rig-3 as the bridge DUT, which the
owner chose when the SD card mux went out of stock. Recovery is automatic rollback plus a
network boot from rig-1; there is no relay or mux.

## 1. Summary

The bridge-as-mesh-node work (#704 pimesh service, #705 agent mesh, #706 map, #709 app flow) has
never run on hardware. Today the only way to check it is the owner's bench in D-629: update the
home Pi 3A+ bridge, `splanc-bridge mesh join` over SSH, admit it in the app, look at the map.
This spec puts a dedicated bridge on a HITL rig as a reservable DUT, so agents can run those
steps, and the other bridge checks, themselves.

- **Hardware:** hitl-rig-3, a Pi 3B+ (the field board's SoC and Wi-Fi chip, 1 GB, PoE Ethernet),
  recommissioned from rig host to bridge DUT. No relay, mux or serial console; its PoE port
  on the rack switch can be power-cycled from the harness (§2, §2.5).
- **Recovery without hands:** every system change is a tryboot trial with a health check that
  includes SSH and LAN reachability, so a bad system rolls back by itself. A card that no longer
  boots network-boots from rig-1, which rewrites it with the known-good image, and a hang that
  neither catches gets a PoE power cycle (§2.4, §2.5, §4.4).
- **Placement:** already in the shared rack near rig-1's C6 hub, on rig-1's provisioning AP for
  Wi-Fi and the rack LAN for management (§2.3).
- **Registry:** a seeded, pin-only network unit `pi-bridge-1` of a new resource type `pi-bridge`.
  It gets rig-1's `ap:hitl-rig-1` colocation domain by default. Mesh tests reserve it with C6s
  as one shaped request (`within: "rf"`) (§3).
- **Per reservation:** reset the bridge's state in place (pairing, mesh, Wi-Fi, agent bundle),
  boot a known-good or the candidate system as a NixOS generation, and rewrite the SD card only
  when the bridge can't be recovered otherwise (§4).
- **Tests:** D-629 end to end (§5.1), the system OTA from 1.3.x and its rollback and power-cut
  cases, the agent bundle update, Improv, and the cloud relay link against a relay in the
  reservation container (§5).
- **Prerequisite:** every released bridge image still bakes agent bundle 1.8.2
  (`pi/bridge/image/agent-pin.json`), which has no pimesh, so `splanc-mesh.service` is skipped
  on every released image, the owner's bridge included. #917 bakes 1.18.1; `pi-bridge-v1.5.0`
  then ships it once the owner approves the release.

## 2. Hardware: hitl-rig-3 becomes the bridge

The SD card mux is out of stock, and the owner has a spare board: **hitl-rig-3**, a Pi 3B+ that is
too slow to be a rig host. It is recommissioned as the bridge DUT. It is cordoned out of the
reservation pool, its rig state is backed up, and it runs the bridge image. There is no relay
and no mux. Hands-free recovery comes from two things that already exist or are cheap: the
bridge's automatic rollback (§4.4), and network boot from rig-1 when the card no longer boots
at all (§2.4).

### 2.1 Board: Pi 3B+ (hitl-rig-3)

| | Pi 3B+ (hitl-rig-3) | Field bridge (Pi 3A+) |
| --- | --- | --- |
| SoC, Wi-Fi/BT chip | BCM2837B0, CYW43455 | same |
| RAM | 1 GB | 512 MB |
| Ethernet | built in (LAN7515 on USB), powered over PoE | none |
| Image | `image-pi3` / `toplevel-pi3-hitl` | `image-pi3` |
| Boot ROM | SD, then USB, then network (OTP 17 = `3020000a`: enabled) | SD, then USB |

The radio, its firmware, the patched brcmfmac and the image are the field's. What it doesn't
exercise is the 3A+'s 512 MB. The memory-tight cases (OTA download, Node) are checked by reading
peak memory in the tests and comparing it with 512 MB, not by running out.

### 2.2 What it has, and what it lacks

- **Power:** PoE from the rack switch (port 9 since 2026-12-27; port 1 before). It always has Ethernet. The harness can
  power-cycle that one port (§2.5), so a hard hang that the watchdogs don't catch gets a cold
  boot without hands (§4.4).
- **Management link:** its own Ethernet (`enu1u1u1`, 192.168.68.0/22, the rack LAN that rig-1's
  `end0` is on). SSH, the health check and recovery all use it. In the field the bridge has no
  Ethernet; here it stays a normal link, because until a test gives the bridge the rig AP it is
  the only one. A test that needs the field's Wi-Fi egress sets the wired profile
  `never-default` for its run (§6).
- **No Tailscale.** Its tailnet node was tagged `tag:splanc-hitl` with the rig auth key. The
  `hitl` client takes every online node with that tag for a reservation rig, so a bridge on the
  tailnet would be queried on `:8087`, show no daemon and fail CI as a rig that's down. With
  tailscaled gone, the node goes offline and discovery skips it. The bridge is reached over the
  rack LAN from rig-1: from a reservation container on rig-1, or with `ssh -J` through rig-1.
- **No serial console.** None is needed for recovery, which uses SSH and network boot. After a
  rollback, the updater's `state.json` says why (`last_result`, for example "health check
  failed: splanc-hitl-reach.service not up"). The failed trial's own journal is lost, because
  the bridge keeps its journal in RAM to spare the card. A boot that fails before Linux leaves
  no trace at all.
- **A Waveshare 1.3" OLED HAT** (fitted 2026-12-21: SH1106 on SPI0 CE0, DC=24, RST=25, keys
  21/20/16 + joystick 6/19/5/26/13), so `splanc-display` drives a real panel. Nobody presses its
  keys during a test: the display's confirm flow goes through
  `/run/splanc-update-request/<action>` files, which the tests write directly. Each key press
  is logged (`key <name> pressed`), so a person at the rack can check the keys with
  `splanc-bridge logs`. The panel is write-only over SPI, so nothing can read back what it
  shows. A HAT fitted while the bridge runs stays dark until `splanc-display` restarts, because
  the panel is only initialised when the service opens it.

### 2.3 Where it sits on the radio

All rigs share one 12U rack. rig-3 sits in it a short distance from rig-1's C6 hub, which is the
same geometry the C6 mesh tests already use. The bridge meshes on its AP's channel
(AP-anchored, mesh.md §4.2). rig-1's C6s join the same AP, rig-1's provisioning AP, so they share
one channel by construction. C6s on other rigs are on other APs and other mesh ids, and a mesh
member ignores other meshes' frames. rig-3's onboard Wi-Fi was unused as a rig (its rig AP was
never brought up), so nothing else on the rack depended on it.

### 2.4 Recovery netboot from rig-1

The Pi 3B+ boot ROM reads `bootcode.bin` from the card. When it can't (no card, no FAT, no
`bootcode.bin`), it tries USB and then network boot. rig-3's OTP has network boot enabled, as
every 3B+ ships, so no OTP change is needed. rig-1 serves a recovery boot to rig-3's MAC only
(`pi/hitl/nix/hitl-bridge-netboot.nix`, active on `hitl-rig-1` only):

- **Proxy DHCP and TFTP:** dnsmasq on rig-1's `end0` in proxy mode. It answers only rig-3's
  PXE request, hands out no addresses (the LAN's DHCP server still does that) and serves no DNS.
  It binds `end0` only; NetworkManager's dnsmasq for the provisioning AP on `wlan0` is untouched.
- **Payload** (`pi/bridge/image#hitl-recovery-pi3`): the Pi firmware, the bridge's own pi3
  kernel and its stage 1 with a hook. The hook takes the image URL from the kernel command
  line, streams the known-good image from rig-1 over HTTP onto the card, checks it against its
  sha256 and reboots. It never mounts a root. The card then boots by itself, as `pi-bridge-1`.
- **Known-good image:** the `image-pi3-hitl` CI artifact, served by a small HTTP server on rig-1's
  `end0`. Both are seeded as data, not baked into rig-1's system
  (`pi/hitl/scripts/seed-bridge-recovery.sh`, `SSH_KEY` = the rig's deploy key), so moving to
  a newer golden image needs no rig redeploy. The seed records the image's commit in
  `golden.meta.json`.
- **Kept current:** nothing moves the golden image by itself, while the bridge moves with
  every OTA. `//pi/hitl/harness:bridge_recovery_freshness` flags recovery that is unseeded, down,
  unrecorded, or more than 7 days older (by commit date) than what the bridge runs. The desk
  watchdog runs it, so a stale recovery shows up as a `RECOVERY-*` line. Re-seed from main when
  it fires.
- **Proven on hardware only since 2026-12-27.** The first real run found that this path had
  never worked: stage 1 found no network (the 3B+'s LAN7515 shows up behind USB seconds after
  `udevadm settle`), and after the write a bare `wait` hung on stage 1's own log job, so the
  bridge never rebooted. The hook now waits for the NIC, its link and a DHCP lease itself, waits
  only for its checksum job, and always ends in a reboot (30 min limit), logging each step to
  the console. A full run with no manual step then passed: forced at 05:17:35Z, lease and
  download 41 s later, back on SSH on the new card 305 s after the force.
- **Limit:** the ROM only falls back when it can't read `bootcode.bin`. If `bootcode.bin` is
  readable but corrupt, or a later file is bad (`start.elf`, `config.txt`, the kernel, the
  initrd), the Pi hangs. A PoE cycle (§2.5) gives it another boot, which helps a transient hang
  but not a bad file on a readable card: that still needs hands.

### 2.5 PoE power control

The rack switch is a TP-Link TL-SG1428PE (Easy Smart: a web UI, no API), at 192.168.68.75 on the
rack LAN. `pi/hitl/harness/poe_switch.py` drives its web UI over HTTP: log in, read
`PoeConfigRpm.htm`, post `poe_port_config.cgi`, log out.

- **One port only.** The bridge is on port 9 (`BRIDGE_PORT`), found read-only from the switch's
  port counters: on 2026-12-27, after the owner recabled it with rig-4, a 3000-packet burst from
  rig-1 to the bridge showed only on ports 9 and 10 (rig-1), and one to rig-4 only on 13 and 10.
  Port 9 is also the PoE port drawing a Pi 3B+'s ~3.5 W. (Until then it was port 1, found the
  same way on 2026-12-17.) After any recabling, find it the same way and change the constant. The
  port is a constant, not an argument, and the form builder refuses any other port. The form
  changes only the PoE state; priority and power limit are sent as the UI's "no change".
- **Guard:** it won't turn the port off when it powers nothing, or powers something that
  doesn't draw like a Pi 3B+ (1.5-6 W; a rig's Pi 5 draws ~10 W): a recabled rack. And it
  always turns the port back on, even when the off step fails.
- **No flash save:** a cycle ends with the port enabled, which is what the saved config says.
- **Reach:** through a forward from a reservation on rig-1 (`Reservation.forward(switch, 80)`).
- **Credentials:** `TPLINK_USER`/`TPLINK_PASS`, or the env file in `/workspace/credentials`
  (`tplink_switch.env`). A refused login raises at once and is never retried: the web UI locks
  out after repeated failures. In CI they are the repo secrets `TPLINK_USER`/`TPLINK_PASS`, forwarded into the tests
  by name (`--test_env`, never a value on the command line); unset, the PoE step records an
  error and the ladder ends rig-down.
- **Security follow-up (owner):** the switch ran on its factory-default admin login until
  2026-12-17, when it was rotated to a random password (with the one approved config save).
  The new one is in `/workspace/credentials/tplink_switch.env` and the repo secrets. Its web UI is plain HTTP on
  the rack LAN; restrict who can reach it if the LAN ever carries untrusted devices.
- **Checked on rig-3 (2026-12-17):** `bridge_recover --poe-now` turned port 1 off for 10 s
  (the port read back disabled) and on again. The bridge dropped off SSH, cold-booted (uptime
  0:01) and answered SSH 34 s after the port came back, 55 s for the whole cycle, with
  `splanc-bridge`, `splanc-mesh` and `splanc-hitl-reach` active. No config save.

## 3. Registry

### 3.1 The unit

The bridge is a network DUT like the LED-Mapper Pis: seeded at runtime into
`/var/lib/hitl/seeded-units.json` on **rig-1**, with no image rebuild. rig-1's reservations reach
it over the rack LAN, and its C6s share rig-1's AP with it. With no relay, mux or console there
are no USB components, so it's a plain single-component unit like `pi-ledmapper-*`:

```json
{
  "name": "pi-bridge-1",
  "type": "pi-bridge",
  "kind": "network",
  "address": "192.168.68.52",
  "env": {
    "HITL_DUT_ADDR": "192.168.68.52",
    "HITL_DUT_SSH_USER": "root",
    "HITL_DUT_SSH_PORT": "22",
    "HITL_DUT_BLE_MAC": "<rig-3's onboard BT MAC>",
    "HITL_DUT_ETH_MAC": "b8:27:eb:ee:d8:ad",
    "HITL_BRIDGE_BOARD": "pi3"
  }
}
```

- `seed-network-dut.sh --name pi-bridge-1 --addr 192.168.68.52 --sku pi-bridge` writes it.
  The address is its Ethernet address. If DHCP moves it, as after a card rewrite, it is found
  again by its MAC and re-seeded.
- Seeded units default to **pin-only**: only a request for type `pi-bridge` or unit
  `pi-bridge-1` lands on it, never a caps-only C6 job.

### 3.2 Catalog

`pi/hitl/reserve/catalog.json` (fleet-identical, baked into every rig image) gains:

```json
"pi-bridge": {"kind": "network", "capabilities": ["pi-bridge", "mesh-radio", "improv", "board:pi3"]}
```

and rig-1's host cap rises by one (6 to 7) with a `pi-bridge` class cap of 1. This ships with the
idle-gated rig-1 redeploy that also brings the recovery netboot (§2.4) and the hitl-reserve pin
bump (#889).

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
| **golden** | `image-pi3-hitl` at the newest `pi-bridge-v*` tag | release key + TEST key | the committed system; also the `.img.zst` rig-1's recovery netboot writes (§2.4) |
| **old** | the stock `pi-bridge-v1.3.2` pi3 system (released, release key only) | release key | GC root `hitl/old` |
| **candidate** | `image-pi3-hitl` from the change under test (its agent bundle built from the same tree) | release key + TEST key | per run, dropped at release |

`toplevel-pi3-hitl` / `image-pi3-hitl` is the field pi3 system plus one module
(`pi/bridge/image/nix/hitl.nix`, only in the `-hitl` flake outputs):

- **SSH always on** for the rig's deploy key (`hitl/deploy_key.pub`). The field image runs sshd
  only when the flasher left an `authorized_keys` file on the card.
- **Updates trust the checked-in TEST key too** (`hitl/test-signing-key.pub`) and may come over
  http. This mirrors `max_ota_gate`, which signs with a TEST key for a TEST-trust updater, never
  the release key. The update timers are off, so background checks never race a test.
- **`splanc-hitl-ota <toplevel>`** installs a system through the real updater (§4.4).
- **A stricter health check:** `sshd` and `splanc-hitl-reach` join the health units, so the
  trial also has to be reachable: the rack LAN gateway answers a ping, and sshd answers on the
  LAN address.
- **`SPLANC_BRIDGE_PLAYERS=@/var/lib/splanc-hitl/players`** (agent #918): the bridge only touches
  the reservation's C6s (§6).
- **No Tailscale** (§2.2).
- `pi3-hitl-bad-{bridge-unit,kernel-panic,ssh-unreachable}`: deliberately broken twins for the
  rollback checks.

Later, for the per-change lane: the agent bundle built from the tree (`//agent:bundle`) instead of
`agent-pin.json`, so pimesh and agent changes under test are what runs.

Nothing else differs. The field image never trusts the TEST key.

### 4.2 Start of a reservation (`bridge_dut.prepare`)

All over SSH on Ethernet, all on the DUT. Target: under 2 min when the bridge is already on
golden.

1. **Reach it.** If SSH doesn't answer in 60 s, run the recovery ladder (§4.4).
2. **Pick the system.** If the running system isn't the one the test asks for (golden by
   default), install it with `splanc-hitl-ota <toplevel>`: it fetches the closure from Cachix,
   TEST-signs it into a local channel and applies it through the updater, so the switch is a
   trial with rollback (§4.4). Never `switch-to-configuration boot` directly. The closure differs
   from golden by a few MB unless nixpkgs moved.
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
except T7, which uses the recovery netboot to put an old card image in place.

### 4.3 End of a reservation

The bridge leaves any mesh (`splanc-bridge mesh leave`), and the C6s leave theirs (as
`mesh_join_admin` does). The bridge then goes back to golden if a test changed the system. The
journals (`journalctl -b -1` too, after a reboot) go to `$HITL_SERIAL_LOG_DIR`
whatever the verdict. The next reservation's `prepare` doesn't trust any of this; it checks
again.

### 4.4 Recovery ladder

D-405 (no boot experiments on HITL Pis) protects rig hosts. rig-3 is no longer a rig host: it is a
DUT. Deliberately broken systems, trial boots and card rewrites are what this DUT is for, so
D-405 doesn't apply to it.

**Every system change goes through the updater** (`splanc-hitl-ota <toplevel>` on the bridge).
The tool builds a TEST-signed channel on the bridge from the closure, serves it on `127.0.0.1`
and runs `splanc-system-update apply` against it. So every deploy is a one-shot tryboot trial:

| Failure in the new system | What happens | Hands? |
| --- | --- | --- |
| Kernel, initrd or cmdline won't boot; stage-1 panic or hang | `panic=10`, the stage-1 watchdog (180 s); tryboot falls back to the committed system | no |
| Userspace hang | systemd's 15 s hardware watchdog resets; same fallback | no |
| `splanc-bridge`, `splanc-display`, NetworkManager, `sshd` or `splanc-hitl-reach` not up and stable for 30 s within 300 s; default route lost | health check fails; rollback | no |
| Reachable from nowhere (sshd up but the LAN or port 22 gone) | `splanc-hitl-reach` fails (LAN gateway ping plus the sshd banner on the LAN address); rollback | no |
| Power cut during the trial | the next boot is the committed system | no |
| The card no longer boots (no FAT, no `bootcode.bin`) | recovery netboot from rig-1 rewrites the card (§2.4) | no |
| A hard hang the watchdogs miss | PoE cycle (§2.5): a cold boot | no |
| A system that passes the health check and breaks later | committed, so it stays | **yes**, unless SSH still works |
| `bootcode.bin` readable but corrupt, or a bad `start.elf`, `config.txt`, kernel or initrd | firmware hang before Linux; a PoE cycle only retries it | **yes** |
| Card dead or write-protected | netboot rewrites it again and again | **yes** (new card) |

**Checked on rig-3 (2026-12-17)**, each case deployed with `splanc-hitl-ota` from the committed
`pi3-hitl` system:

| Broken twin | Updater's verdict (`state.json`) | Back on the committed system |
| --- | --- | --- |
| `bad-bridge-unit` (`splanc-bridge` never starts) | "health check failed: splanc-bridge.service not up", `rolled_back` | about 7 min after the trial reboot (300 s health timeout, then a reboot) |
| `bad-ssh-unreachable` (sshd on 2222) | "health check failed: splanc-hitl-reach.service not up", `rolled_back` | about 7 min |
| `bad-kernel-panic` (stage-1 crash) | "the new system did not come up (tryboot fell back to the old one)", `rolled_back` | under 2 min |

All three systems are now on the updater's `bad` list, so it won't offer them again.

**Never** deploy with a plain `switch-to-configuration boot`: on a kernel-loader card that makes
the new system the default at once, with no trial.

Agent-bundle updates have no health check. The tests check the bridge after one and reinstall the
baked bundle if it fails.

**Every bridge test starts with a precheck** (`bridge_recovery.ensure_healthy`): SSH, and
`sshd`, `NetworkManager`, `splanc-hitl-reach`, `splanc-mesh` and `splanc-bridge` active. A
healthy bridge goes straight to the test. An unreachable one gets the ladder below; a
reachable but unhealthy one gets a reboot, then the ladder. Then it is checked again: still not
healthy is a rig-down failure (CI verdict `bridge_down`, RIG_DOWN). The log names the rung that
recovered it (rollback, netboot, poe, reboot or transient).

When SSH doesn't come back, `pi/hitl/harness/bridge_recovery.py` walks the ladder, cheapest first
(`recover()`; `bazel run //pi/hitl/harness:bridge_recover`):

1. **Rollback:** wait up to 8 minutes for SSH (a full trial, the 300 s health timeout and the
   rollback reboot).
2. **Netboot:** if the bridge answers a closed port with a reset but has no SSH, the recovery
   stage 1 is probably rewriting the card (§2.4). It has an address and no firewall; the booted
   bridge's firewall drops such probes. Wait up to 15 minutes while that holds. To force this
   path from a working system, `rm /boot/firmware/bootcode.bin && reboot`.
3. **PoE cycle:** power the bridge's port off for 10 s and on again (§2.5), then wait for steps 1 and 2 to
   play out again after the cold boot. Never more than one cycle per recovery.
4. **Hands:** still down, the test **fails** and names the unit (owner rule: a broken rig is a CI
   failure, never a skip). The harness cordons `pi-bridge-1` and files one desk TODO. DHCP can
   hand it a new address after a rewrite: look for its MAC on the LAN from rig-1 first.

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
| T2 `upgrade` | Boot **old** (1.3.2), plant a sentinel in `/var/lib/splanc-bridge`, pair once with a sandbox relay (§5.4) so `bridge.json` is real, then OTA to the target with `splanc-system-update install --channel <pointer>`. Checks: boots the new system through tryboot, health check commits, identity, pairing, Wi-Fi profiles, SSH host key and sentinel unchanged by hash, `splanc-mesh` now active. |
| T3 `badsig` | A pointer whose manifest has one flipped signature bit: refused before any NAR is fetched. |
| T4 `unhealthy` | A candidate whose `splanc-bridge` never stays up: tryboot trial, health check fails, old system back by itself. |
| T5 `crash` | A forced reset (`sysrq` `b`, as `max_ota_gate`) half way through the NAR download, and again during the trial boot: comes back on the old system, resumes or rolls back. No real power cuts: nothing switches rig-3's PoE. |
| T6 `boot` | Reboot to splash and to `splanc-bridge` active, timed from the journal. Catches boot-time regressions that rpi.nix's measurements assume (the 3B+ boots slightly faster than the 3A+: more RAM, same SD path). |
| T7 `card-migration` | Seed rig-1's recovery server with the 1.2.0 card image (U-Boot), force a netboot rewrite (`rm bootcode.bin`, reboot), boot it, OTA to the target: the one-way U-Boot to tryboot migration (`system-update-rpi.nix`). Then put golden back the same way. Nightly or at release only: it writes the card twice. |
| T8 `recovery` | Force the netboot path (`rm bootcode.bin`, reboot): rig-1 rewrites the card and `pi-bridge-1` comes back on golden. Nightly. |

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
  does by default. Rollout step 5 verifies it once. If it doesn't, the fallback is
  `add-player <ip>` per C6, and that becomes a finding to report.
- **Isolation: the main open risk.** rig-1's AP is shared by every reservation on rig-1. The
  bridge agent opens a session to every fixture it discovers (#705), and that would include
  other reservations' C6s. On a heap-starved C6, an unexpected TLS session can fail someone
  else's test. The agent's players allow-list (#918, `SPLANC_BRIDGE_PLAYERS`; unset = discover
  all as today) closes this: the HITL image points it at `/var/lib/splanc-hitl/players`, which
  `prepare` fills with the reservation's C6 addresses. A missing file allows none. It ships in
  the agent, but only the HITL image sets it. Mesh frames need no such fix: a member ignores other
  mesh ids.
- **Egress.** In the field the default route is `wlan0`, through the AP's NAT. On rig-3, Ethernet
  stays a normal link (§2.2), so by default its traffic leaves over the rack LAN. Tests that check
  the field's path (relay, OTA download, fixtures) set the wired profile `never-default` for
  their run. Management and the health check's reachability probe keep working over the LAN
  subnet route either way.
- **Recovery netboot.** rig-1's proxy DHCP and TFTP answer only rig-3's MAC on the rack LAN
  (§2.4). Nothing on the AP side changes.

## 7. Rollout

| # | Step | Who | Status |
| --- | --- | --- | --- |
| 0 | Bake agent bundle 1.18.1 (it ships pimesh) into the image (#917); `pi-bridge-v1.5.0` after owner preview approval | agent, **owner approves the release** | PR open |
| 0b | Agent players allow-list, `SPLANC_BRIDGE_PLAYERS` (#918) | agent | PR open |
| 1 | `nix/hitl.nix` + `toplevel-pi3-hitl` and the broken twins; recovery payload; rig-1 netboot module | agent | PR open |
| 2 | rig-3: cordon (0 active, 0 queued, no DUTs), back up its rig state, install the bridge system as a one-shot trial and commit it by hand once it's up (its card is U-Boot; the migration's trial falls back to the rig system on any failure) | agent | in progress |
| 3 | Rollback checks on rig-3: broken bridge unit, kernel panic, unreachable sshd. Each must come back on the committed system by itself | agent | |
| 4 | Idle-gated rig-1 redeploy: recovery netboot, `pi-bridge` catalog type and caps, with #889 if it has merged. Seed the payload and golden image; prove the netboot once by removing `bootcode.bin` on rig-3 | agent (owner approved the host change) | |
| 5 | Seed `pi-bridge-1` on rig-1 (§3.1). Smoke: reserve it, `prepare` from cold, check multicast between AP stations (§6) | agent | |
| 6 | `bridge_dut.py` (prepare / restore / recovery, with pure, unit-tested verdicts), then T1 | agent | |
| 7 | T2–T8 + the staging-pointer release gate in `pi-bridge-image.yml` | agent | |
| 8 | 5.3, Improv, relay; the bridge lane rule; nightly schedule | agent | |
| 9 | Reply on D-629 with T1's results and the map screenshot; close it | agent | |

About 8 agent-days in all. The owner's part is approving the release and the rig-1 redeploy, both
already asked on the desk. Nothing needs buying.

### 7.1 Host changes, and why they're allowed

Everything the tests change is on the DUT: rig-3 and its card. rig-3 stopped being a rig host
when it was cordoned and recommissioned. D-405 (no boot experiments on HITL Pis) protects rig
hosts, so it doesn't apply to rig-3 any more: broken systems, trial boots and card rewrites are
what this DUT is for.

On rig-1 the changes are the seeded-unit entry, the catalog's new resource type and caps, and
the recovery netboot module. The owner approved the netboot as a host change. It goes in through
`pi/hitl` and the normal deploy (no idle gate needed since hitl-reserve #31), never by hand. It's inert on every other rig
(`hostName == "hitl-rig-1"`) and until it's seeded. It touches neither `hitl-reserved` nor the
provisioning AP. No hitl-reserve change is needed: seeded units, default domains, shapes and the
planner all exist.

## 8. Risks

| Risk | Mitigation |
| --- | --- |
| The bridge agent opens sessions to other reservations' C6s on the shared AP | Players allow-list (#918, §6) before the lane goes live; until then bridge tests run as a full-rig shape (all of rig-1's C6s) |
| A committed system that breaks later, or a firmware-stage hang | A PoE cycle (§2.5) covers transient hangs; a bad file on a readable card is still out of reach (§4.4), and the test fails as rig-down |
| The PoE tool hits the wrong port | Port 1 is a constant; the form builder refuses any other port and changes only the PoE state; it won't cut a port that powers nothing |
| rig-3 still shows up as a rig | Tailscale is off in the HITL image, so its tagged node goes offline; its rig daemon is gone |
| The proxy DHCP disturbs the LAN | Proxy mode hands out no addresses, answers only rig-3's MAC and only PXE requests, binds `end0` only |
| One scarce unit becomes a queue bottleneck | Path-selected lane, scarce-first planner, nightly for the slow tests; a second bridge later if the queue says so (the capacity model, #890, can price it) |
| SD card wear | Generations instead of image writes; the journal in RAM (already); the netboot rewrites a dead card |
| The HITL image differs from the field image | The delta is one module (§4.1); T2 at release runs from the **stock** 1.3.2 system against the release-signed OTA |
| 1 GB hides the field's 512 MB limits | The tests record peak memory and compare it with 512 MB |
| A rig-1 redeploy drops queued reservations | Fixed by hitl-reserve #31: queue.json keeps the queue and active leases, and running containers survive the switch and are re-adopted. No idle gate. |
| rig-1 down = bridge tests and netboot down | They fail as RIG_DOWN (owner rule) |

## 9. What the owner does

Nothing at the rack. The owner approves:

1. the rig-1 redeploy that brings the recovery netboot (approved);
2. `pi-bridge-v1.5.0` once its preview is ready (desk item).

Hands are needed only in the cases §4.4 still marks as needing them. Security follow-up: the
switch's admin login was factory default until 2026-12-17 and is now rotated (§2.5).

After that, D-629's four steps are a reservation an agent runs.
