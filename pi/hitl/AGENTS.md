# HITL rig — agent guide

A **hardware-in-the-loop** bench: a Raspberry Pi with one or more ESP32-C6 DUTs
(the player firmware) wired over USB. Agents reserve one over Tailscale, get an
isolated container with the ESP toolbox, flash firmware, and read serial logs —
then release it for the next agent. A shared FIFO admits waiters to whichever DUT
frees first; each DUT runs its own container concurrently. You normally don't care
which DUT you get, but `hitl reserve --device <name>` pins a specific one (see
`hitl status` for the names).

This is what you use to run **end-to-end firmware tests on real hardware**.

## Connect

The rigs live on the tailnet tagged `tag:splanc-hitl`. From a claude-container
that's on the tailnet, the CLI finds them automatically — no server to set:

```sh
alias hitl="bazel run //pi/hitl/reserve:hitl --"   # the CLI (@hitl_reserve, stdlib-only Go)
hitl pool                                       # every tagged rig + its queue
hitl status                                     # the rig a bare command would use
hitl reserve                                    # picks the shortest-queue rig
```

With `--server`/`$HITL_SERVER` unset, `hitl` runs `tailscale status`, takes every
node tagged `tag:splanc-hitl`, probes each one's queue, and picks the shortest
(idle rigs first) — so you never queue behind a busy rig while another sits free.
Overrides, highest precedence first:

- `--server URL` / `$HITL_SERVER` — pin one specific rig.
- `$HITL_SERVERS` — an explicit comma/space host list, used instead of discovery.
- `$HITL_TAG` — discover by a different tag (default `tag:splanc-hitl`).

(`nix run 'path:/workspace/pi/hitl#hitl' --` also works if you prefer nix.)

The first `hitl` call mints a dedicated key under `~/.config/hitl/` and enqueues
it; you never use your personal SSH identity.

## The core loop

```sh
# 1. Build a flash bundle (one self-describing tar: manifest + bins).
bazel build //firmware/player_app:esp32c6_flashbundle

# 2. Flash it and watch the board boot, in one command. This reserves the rig
#    (waiting in the FIFO queue if busy), flashes, resets into the app, streams
#    ~10s of serial, then releases.
hitl flash --monitor bazel-bin/firmware/player_app/esp32c6_flashbundle.tar

# 3. Or watch logs without re-flashing (e.g. after poking the device):
hitl monitor --reset --seconds 15               # --reset to catch boot logs

# 4. Interactive shell in the container (esptool, python+pyserial, picocom, the
#    passed-through /dev/ttyACM0). Read the console with hitl-monitor, not picocom:
#    the player's log lines are binary records there.
hitl reserve                                    # drops you in; logout releases

# 5. BLE: scan for the DUT and introspect its GATT (drives the rig's Bluetooth
#    adapter from inside the container).
hitl ble scan --name "Led Widget"               # find the DUT's address
hitl ble gatt F0:F5:BD:2C:E6:86                 # dump its services/characteristics

# 6. JTAG: halt/inspect the RISC-V core over the C6's built-in USB-JTAG.
hitl jtag                                        # halt, print PC, reset-run
hitl jtag -- -c "init; reset halt; reg; shutdown"   # arbitrary openocd commands

# 7. GDB: openocd gdbserver + riscv gdb attached (interactive, or batch -ex).
hitl gdb --elf bazel-bin/firmware/player_app/player_app   # symbols + interactive
hitl gdb -- -batch -ex "monitor reset halt" -ex "bt"      # scripted
```

`--id <res>` reuses an existing reservation instead of making a new one;
`--keep` holds the reservation after the command (default is release-on-exit).

## A typical E2E test

```sh
bazel build //firmware/player_app:esp32c6_flashbundle
log=$(hitl flash --monitor --monitor-seconds 12 \
        bazel-bin/firmware/player_app/esp32c6_flashbundle.tar 2>&1)
echo "$log" | grep -q 'SPI_FAST_FLASH_BOOT'            || { echo "did not boot from flash"; exit 1; }
echo "$log" | grep -q '\[ble\] advertising'           || { echo "BLE never came up"; exit 1; }
echo "$log" | grep -q '\[wss\] TLS player on :443'     || { echo "WSS server missing"; exit 1; }
echo "PASS"
```

Assert on the serial log the firmware prints (identity, `[ble]`, `[wss]`,
`[player]` lines). Boot mode `SPI_FAST_FLASH_BOOT` means it ran the app;
`USB_BOOT` / `wait usb download` means the board is strapped into download mode
(see Hardware notes).

## Adding an on-hardware test

The CI HITL lane (`.github/workflows/hitl.yaml`) doesn't hard-code a list of
tests — it discovers the whole set by tag and runs it:

```sh
bazel test $(bazel query 'attr(tags, "\bhitl\b", tests(//...))') --test_output=streamed
```

So a new test **joins the lane just by carrying the `hitl` tag** — nothing else
to register. On a PR or merge group the lane then runs only the tests the change can
affect: Target Determinator diffs the configured Bazel graph, so declare everything
your test reads as `data`/`deps` (an undeclared input is invisible to it), and add a
rule to `pi/hitl/ci/overrides.toml` only for inputs Bazel can't see (see
`pi/hitl/ci/select_core.py`). (To list the current set, run that query.) Author one as a
`py_test` under `//pi/hitl/harness`:

```starlark
py_test(
    name = "my_bench",
    timeout = "eternal",                 # a flash + provision cycle runs minutes
    srcs = ["my_bench.py"],
    data = [
        "//firmware/player_app:esp32c6_flashbundle",  # flashed onto the DUT
        "//pi/hitl/cmd/hitl",                         # the reserve/flash/tunnel CLI
        # + any effect .fx / fx_compile / fixtures your test drives
    ],
    imports = ["."],
    main = "my_bench.py",
    tags = ["manual", "hitl"],           # `manual` keeps it out of `bazel test //...`;
    deps = [                             # `hitl` puts it in the lane above
        ":harness",       # Reservation + provision + the runfiles helpers
        "//pi/server",    # server.proto_wire — the player-socket wire codec
        "@rules_python//python/runfiles",
        requirement("websockets"),
    ],
)
```

In the test body, reuse the harness rather than reimplementing the rig dance
(see `fx_bench.py` / `uniform_bench.py` for the full shape):

- `hitl_client.Reservation(server, owner).acquire()` reserves a **free** rig from
  the pool (owner defaults to `$HITL_OWNER`; rig selection is automatic via
  tailnet tag discovery, and skips a rig that serves no provisioning AP unless
  you pin a server/unit or set `HITL_NEEDS_AP=0`). Always `release()` in a
  `finally`.
- flash the bundle (`remote = res.put(bundle)`, then
  `res.ssh(f"hitl-flash {remote} …")`), then
  `provision.provision_dut(res, ssid, password, …)` (SSID/PSK default to the
  rig's own AP via `res.wifi()`), then `res.forward(host, port)` to tunnel the
  DUT's player socket to a localhost port.
- copy files onto the rig only into `res.tmp`, the reservation's own scratch
  dir (`res.put` / `res.scp_to` default to it), never to a fixed `/tmp/` name: a
  Mac rig runs every reservation as one user on a shared `/tmp`, where a stale
  read-only copy from an earlier holder blocks yours.
- to read the DUT's real radio link as the rig's AP sees it (tx/rx bitrate,
  retries, tx_failed, signal), call `res.wifi_station(dut_ip)`. It claims that
  station for your reservation and returns its `iw station dump` stats, e.g.
  `rx_bitrate_mbps` for the DUT's uplink. The daemon only ever shows a
  reservation its own stations.
- drive it over the WebSocket with `server.proto_wire.encode_client` /
  `decode_server`; retry the initial connect+hello until a settle deadline (a
  just-provisioned board drops the first socket while its servers rebind).
- exit non-zero to fail. Keep the pass/fail + math **pure** in a `_core.py`
  module and unit-test it in `//pi/hitl/tests` (globbed into `hitl_test`), so the
  verdict logic is covered without hardware.
- don't turn a down or broken rig into a pass. If the reservation can't be made
  or the rig's daemon, ssh or tunnel fails, let hitl_client's error propagate (or
  print it as `FAIL: …`). The lane's verdict reports it as **RIG_DOWN** with the
  rig's name, and that fails the job; it is never re-queued or skipped
  (`pi/hitl/ci/README.md`). Treat a rig outage as an outage to fix.
- a rig that serves no AP is a broken rig (or a routing bug), not a SKIP:
  `return provision.no_ap(tag, res)`, which prints a FAIL naming the rig.
- nothing else SKIPs either (D-648): no baseline connection, a reset that never
  reconnects, a BLE scan that never sees the board, a phase that never ran — report
  it as a FAIL (`return provision.ungraded(tag, why)` or the core's FAIL reason) and
  exit 0 only on PASS. A test that can't apply to some rig is routed away from it
  (require the capability), not skipped there.
- don't turn a failed flash or provisioning into a SKIP either: check `hitl-flash`'s
  exit status (wrap it in `provision.check_flash`) and report a failed flash or
  provisioning with `return provision.setup_failed(tag, what, output)` while the
  reservation is open, so the DUT serial log is saved and printed. A test that only
  passes on a retry is reported FLAKY (it passes, with a warning and a flake record;
  main and merge-queue runs file it as a `hitl-flaky` issue, one per test).

Accept a `--device-ws` override to skip reserve/flash/provision and hit an
already-reachable board directly — handy for a fast local one-off.

## What's in the container

`esptool` (+ `espefuse`/`espsecure`), `hitl-flash`, `hitl-monitor`, `python3`
with `pyserial`, `picocom`, `coreutils`, `openssh`. The DUT is `/dev/ttyACM0`
(a+rw). There is no `tar`/`grep` — use Python if you need them in-container.

- `hitl-flash <bundle.tar> [--monitor] [--port DEV]` — flash from a bundle;
  offsets come from the bundle's `flash.json`, esptool v4/v5 syntax auto-picked.
- `hitl-monitor [--reset] [--seconds N] [--port DEV] [--raw]` — serial reader that
  reopens on disconnect, so it survives the native-USB reset re-enumeration and
  captures boot logs. The player logs deferred records (binary frames,
  `firmware/player_app/deflog.h`); hitl-monitor decodes them to text, asking the
  board for the strings (`LOG ID` / `LOGSTR`); `--raw` prints the bytes as they came.

The player's console is binary by default, so a driver never reads the tty with
`cat`: `dut_console.exchange_cmd(line, seconds, lead=…)` is the decoded
"attach, write a command, capture" recipe (it ships its decoder, no image change
needed), and the always-on serial capture decodes too. A rig-side script that
owns the port reads it through `deflog_live.Reader`: `Reservation.scp_to`/`put`
ship the decoder beside the ones in `serial_capture.CONSOLE_READERS`, and
`dut_console.python_cmd(script, args)` runs an inline one with it. Exactly one test,
`//pi/hitl/harness:log_text_smoke`, puts the console in `LOG TEXT` (device-side
formatting) and benches it.

ImprovBLE onboarding isn't a baked tool: the `//pi/hitl/harness:e2e` suite ships
its own provisioner (`pi/hitl/harness/hitl_improv.py`) into the reservation and
runs it with the container's `python3` (which has `bleak`), so the test doesn't
depend on the image being redeployed in lockstep with the harness.

The DUT is provisioned onto the **rig's own AP**, not an external network: the rig
runs a `hitl-<hostname>` AP on its onboard radio (concurrent with its STA uplink),
brought up per-reservation, and the daemon serves its creds — `hitl wifi` prints
`ssid=`/`psk=`, which the e2e uses automatically (no `--wifi-ssid` needed).

## Hardware notes

- **Boot strapping:** the C6's native USB-Serial-JTAG resets don't override the
  GPIO9/BOOT strapping pin. If every reset lands in `USB_BOOT` / `wait usb
download`, the BOOT button is held/stuck — this needs a human to release it and
  tap RESET. Report it in the issue; agents can't fix it.
- **Console:** the firmware logs over USB-Serial-JTAG (the same `/dev/ttyACM0`
  used to flash) — no separate UART bridge needed.
- **Enumeration:** if `/dev/ttyACM0` is missing in the container, the board isn't
  on the host USB (unplugged / bad USB state) — also a human fix.

## Etiquette

- Hold the rig only while you need it. The default release-on-exit is correct;
  reach for `--keep` only across a multi-step interaction, and release when done
  (`hitl release <id>`).
- The lease is heartbeated while a `hitl` command runs; if your process dies the
  lease expires and the next agent is promoted.
- `hitl_client.Reservation.release()` parks the unit's native-USB C6/C3 DUTs in the
  ROM download loop (`harness/dut_park.py`), so a released board drops off the rig's
  AP instead of holding a station slot (hitl-rig-mac-2's bench AP admits only 5). The
  next flash or reset boots the app again. A dev loop that reuses a running board
  across reservations (`--no-flash`, `--device-ws`) sets `HITL_PARK_ON_RELEASE=0`;
  a fixture is never parked (a unit named or typed `coil`/`fixture`, or with
  `HITL_FIXTURE_IMAGE`; per DUT, `HITL_PARK_ON_RELEASE=0` in the component env).

## Queue etiquette: priorities, ETA and back-off

The rigs schedule reservations by **class**: `merge-queue` (merge-queue runs and the
post-merge run on main) > `pr-ci` > `dev`. You are `dev` unless you set
`$HITL_PRIORITY` (only CI does). A class only reorders the **queue**; nobody's
active reservation is ever preempted. Lower classes age: a `dev` reservation can be
overtaken only by CI arriving within 60 min of it (`pr-ci`: 20 min), so you always
get a turn — but during a CI burst that turn can be an hour away.

**Before reserving, check the queue (cheap, no reservation):**

```sh
python3 pi/hitl/harness/hitl_client.py queue      # or: bazel run //pi/hitl/reserve:hitl -- queue
curl -s http://hitl-rig-1:8087/queue               # raw JSON
```

Per rig it prints the queue depth per class and, per unit type, the ETA a new
reservation of each class would face plus a dev hint (`dev: go ahead` or
`dev: back off <t>`).

**Back-off convention (dev):**

1. If some rig says `dev: go ahead` (`retry_after_seconds == 0`) for your unit type,
   reserve.
2. Otherwise **don't enqueue**: wait `retry_after_seconds` (≤ 10 min) ± 20 % jitter
   and check again. After ~30 min of backing off, enqueue anyway; aging guarantees a
   turn.
3. Hold at most one queued reservation per task; never queue on several rigs at once.
4. Never kill a queued client; release its reservation
   (`POST /reservation/<id>/release`). A killed waiter keeps its slot until the 5 min
   heartbeat lease lapses (`lease_seconds` in reserve/catalog.json; it was 30 min
   until 2026-11-23).

`hitl_client.Reservation` applies 1–2 automatically for dev reservations
(`HITL_BACKOFF=0` disables it, `HITL_BACKOFF_MAX` bounds it; default 1800 s). It
also releases its queued slot on Ctrl-C/SIGTERM.

**Rig choice is capacity-aware and revisited.** `_pick_server` counts only units a
daemon would actually ADMIT, applying its `max_concurrent` and
`max_concurrent_per_class` caps and the waiters already queued there (GET /queue).
It picks among rigs with room at random, weighted by that room, so a CI burst splits
across the fleet. When no rig has room, it queues where the wait per unit is
shortest. While queued, an unpinned client re-surveys the pool every
`HITL_REBALANCE_EVERY` s (default 30; 0 disables). If another rig could start it
right now, it reserves there and drops its old slot only once the new one is
active (`rebalanced: … started on …`). `HITL_SERVER` (or `--server`) pins a rig and
disables this. Before 2026-11-23 the pick ignored caps and never moved: rig-2's
capped 5th C6 looked free forever, so 100+ waiters queued there while rig-1 idled.

**Waiting is progress-driven.** While queued, the harness logs
`queued: position N class=… eta~…` and keeps waiting as long as the queue makes
progress: your position drops, or a unit you can use frees up. It gives up only when:

- no progress for `HITL_QUEUE_STALL_TIMEOUT` (3600 s);
- the rig is unhealthy (daemon unreachable for 300 s, or no unit can serve you);
- `HITL_ACTIVATE_TIMEOUT` is set and passes (it's now an explicit hard cap);
- `HITL_DEADLINE` (CI's epoch ceiling) passes.

If your rig gets cordoned for maintenance while you wait, an unpinned client moves to
another rig. Against a rig daemon that predates priorities, the old fixed 2400 s
timeout still applies.

## Deploying the rig (and the `bazel run` hang)

Push a new rig image with `bazel run //pi/hitl:update -- <host>` (autodetects the
board + committed profile; board-guarded). On aarch64-linux (the container) it
builds the closure natively — no macOS builder VM.

**GOTCHA: a backgrounded deploy looks like it "hangs" but it actually FINISHED.**
The deploy completes and prints

```text
==> Switch complete on <host>.
```

If you launched it detached (`nohup bazel run … &`), the finished `bash`/`bazel`
wrapper gets orphaned to PID 1, and this container's PID 1 does NOT reap orphans —
so it lingers as a **zombie** (`ps` shows `STAT Z`, `<defunct>`). A `kill -0 <pid>`
liveness check can't distinguish a zombie from a running process, so a naive
"is it still running?" poll reports the completed deploy as a hang forever. (This
is NOT a `nix copy`/ssh-ng EOF hang — that was an earlier misdiagnosis; an isolated
`nix copy --to ssh-ng://…` exits cleanly with no lingering ssh master.)

Reliable procedure — watch the LOG for completion, not the process:

```sh
# run detached, watch the log for the completion line (NOT `kill -0` on the pid,
# which a zombie satisfies forever)
nohup bash -c 'bazel run //pi/hitl:update -- <host> 2>&1' > /home/claude/deploy.log 2>&1 &
#   ...poll: grep -q 'Switch complete on <host>' /home/claude/deploy.log  → done.
#   To detect a real still-running build vs a done-zombie, check the STATE:
#   ps -o stat= -p <pid>  → 'Z' means finished (defunct), anything else = running.
```

Then VERIFY the new daemon is actually live (don't trust "Switch complete" alone —
see the stale-binary caveat below):

```sh
ssh <deploy-key> root@<host> \
  'pid=$(systemctl show -p MainPID --value hitl-manager); readlink /proc/$pid/exe'  # the ACTUAL binary
ssh … 'journalctl -u hitl-manager -n5 | grep "logic analyzer"'   # new build logs "— FX2 present/dormant"
curl -s http://<host>:8087/status | ...   # check the DUTs/caps you changed
```

Log to a path that survives a container restart (`/tmp` is wiped) — e.g.
`/home/claude/deploy.log` — so a mid-build restart doesn't lose the transcript.

**Stale-binary caveat:** a deploy can print "Switch complete" and update the unit's
FLAGS while the hitl-manager service still execs an OLD daemon store path (seen on
rig-2: unit showed the new `--analyzer-*` flags but `/proc/<pid>/exe` pointed at a
months-old `…-hitl` path, so DUTs advertised the flat `logic-analyzer` cap instead
of the granular `logic-analyzer-led-strip`). ALWAYS confirm via `/proc/<pid>/exe`
and a version-distinctive log line — not just the deploy's exit message.

## USBIP (remote attach)

The rig host can export the C6 over the tailnet so a remote machine attaches it as
a local USB device (no `hitl` wrapper yet — run on the rig host):

```sh
usbipd -D && usbip bind -b 1-2      # export; `usbip unbind -b 1-2` to restore
# on your machine: usbip attach -r hitl-rig -b 1-2
```

Note this detaches the device from the rig (its serial tty disappears there) until
unbound, so it conflicts with reservations using the DUT.
