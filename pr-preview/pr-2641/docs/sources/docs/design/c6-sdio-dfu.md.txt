# Reflashing the P4 board's ESP32-C6 without the GPIO9 bodge

Status: implemented on branch `c6-sdio-dfu`. Verified on both rig-5 P4 boards (§12): board
B migrated from factory without the bodge; board A was rescued once through a temporary
IO9 jumper, then migrated and drilled the same way, and no longer needs the wire.

Today the P4 reflashes its C6 (`//firmware/p4/c6flash`, `p4-c6-split.md` §5.1) by holding
the C6's IO9 boot strap low while it pulses EN. That starts the C6 ROM's SDIO downloader;
the P4 uploads Espressif's flasher stub through it and writes the images. Holding IO9 needs
a bodge wire from the C6's IO9 pad to P4 GPIO4. This design drops the wire.

The owner's goals:

- no bodge wire;
- a command in the C6 app, and a C6 boot path of ours, that hand the C6 to an SDIO
  downloader the P4 can always reach;
- the factory boot path is told once to boot ours (the one-time migration);
- a C6 app that is stuck is recovered by the P4 power-cycling the C6 and catching it at
  boot.

## 1. The mechanism

The C6 has to run an SDIO downloader of its own: the ROM's is reachable only through the
GPIO9 strap (§7). So:

- **The flasher app** (`//firmware/c6dfu:esp32c6_flasher`) sits in the C6's factory slot,
  labelled `flasher`. It is an IDF `sdio_slave` app that speaks the link's framing
  (`firmware/p4/link/link_codec.h`): a HELLO with `LK_FE_FLASHER`, then the flasher
  protocol (§3). It writes any flash range except its own image.
- **The second-stage bootloader stays stock IDF.** It already does what we need: with
  otadata blank it boots the factory slot, and it falls back to the factory slot whenever
  ota_0 fails validation. The factory slot is the flasher.
- **The front end** (`relay_main.cpp`, ota_0) hands the C6 to the flasher in two ways. It
  obeys `LK_OP_DFU` from the P4, and its boot hook checks the SDIO D2 strap (§2.2). Either
  way it erases otadata and restarts (`c6dfu_boot_flasher`).
- **The P4** (`//firmware/p4/c6flash:c6dfu_client`) drives the flasher. The player uses it
  for regular updates and recovery, and only on a C6 already migrated (§2.4).

"Our bootloader" is therefore the flasher plus the front end's boot hook, not a rebuilt
second-stage bootloader. A custom second stage would add nothing the stock one lacks here.
Installing it would rewrite the bootloader sectors, the one write a power cut turns into a
brick. And the build has no IDF bootloader target (it uses the prebuilt one).

## 2. Getting into the flasher, and back out

### 2.1 The commanded path (the regular update)

The P4 sees a HELLO from a front end whose image SHA differs from the one it carries:

1. The P4 sends `LK_OP_DFU` (front ends with `LK_FE_DFU` only).
2. The front end erases otadata and restarts.
3. The bootloader boots the flasher, and the P4 waits for its HELLO.
4. The P4 checks the front end's slot by MD5. If it differs, it erases, writes in 4000-byte
   chunks and verifies by MD5.
5. `C6DFU_BOOT_OTA0`: the flasher sets ota_0 (`esp_ota_set_boot_partition` checks the
   image first) and restarts.

### 2.2 The SDIO D2 strap (a stuck front end)

The P4 holds SDIO D2 (C6 GPIO22) low, pulses EN and keeps holding for 3 s
(`c6dfu_strap_reset`). The front end's boot hook (`c6dfu_boot_hook.cpp`) runs as an
`ESP_SYSTEM_INIT_FN` in the SECONDARY stage: after flash and heap are up, before
`app_main`, Wi-Fi, BLE or any of our setup. It reads GPIO22 with its pull-up on. If the line
stays low for 20 ms (`c6dfu_strap.h`), it calls `c6dfu_boot_flasher`.

- An app that hangs or crashes anywhere in its own code is caught.
- SDIO traffic can't fake it: the board has 51k pull-ups on D0–D3, and a data transfer
  holds a line for tens of µs, not 20 ms.

### 2.3 Torn writes and bad front ends

- **A power cut during a front-end write:** otadata was erased before the write began, so
  every boot lands in the flasher.
- **A front end that fails validation:** the bootloader falls back to the factory slot.
- **A front end that boots but never proves healthy:** the flasher boots new images with
  rollback pending. The front end's OTA health check (`ota_app.cpp`) marks it valid, or
  rolls it back to the flasher.
- **The P4 that sent the C6 to the flasher goes away:** with no request for 60 s, the
  flasher boots ota_0 if it validates. Otherwise it stays.

### 2.4 What the player does (and never does)

`link_transport.cpp` remembers in NVS (`c6dfu/ours`) that its C6 has said HELLO as the
flasher, or as a front end with `LK_FE_DFU`. Every C6 gets one plain EN pulse (D2 held
high) at P4 boot, as on main: a front end that an earlier P4 run left mid-stream (another
image, a crash, a reflash) holds stale frames and a full send queue, and goes silent once
read (rig-5 board A); ESP-Hosted doesn't mind. Only for a C6 of ours does the player:

- reset it again when it stays silent;
- update it (§2.1);
- recover it when no front end answers (§2.2, at most every sixth backoff step:
  5 s … 5 min).

The C6 is written from the player's loop, never from its setup, so the lamp shows its effect
meanwhile.

**A P4 image on trial over a release from before 1.19.4** leaves the C6 alone until it is
confirmed. A power cut in the trial brings that release back, and it takes the flasher for a
front end: with the C6 in its flasher the lamp would have no radio. The P4 looks for the
flasher's log line in its other app slot (`rollback_knows_flasher`), and counts one it can't
tell as too old. Over 1.19.4 and later the C6 is updated during the trial: the release that a
rollback brings back finds the flasher and writes its own front end again.

**A new front end that is written whole but never answers** is installed three times
(`c6dfu/inst`), then the P4 puts back the one that ran before (`c6dfu/prev`), read from its
other app slot, and leaves this pair of images alone until the next update
(`c6dfu/gaveup`). In the simulator the lamp is off the network for about 90 s. If the
previous one isn't there, or six installs in a row broke off, the P4 tries once an hour (and right
after each start), for
as long as it takes. An image already in place isn't erased again (MD5).

**The player never migrates a C6.** A factory ESP-Hosted C6 gets one log line pointing at
c6migrate.

**An older front end** (one whose HELLO has no `LK_FE_DFU`) still gets updated, the way its
board allows (`c6_update_older`), 45 s after boot at the earliest: the lamp runs its effect on
the older front end first, and the P4 image is confirmed, so a power cut can't roll it back as
well. It waits while an app is connected (for one start at most) or a schedule rule is about
to fire; the Welcome says `fe_update` meanwhile, and the app announces it. Every P4 lamp in
the field is one of these: firmware
1.18.0–1.19.3 wrote the C6 only through the ROM path (IO9 strap), on Arduino's huge_app
layout, so a P4-only update from a release that lacked this would have left their front
ends (and every fix in them, such as the #1083 gateway relay) behind for good, quietly.

1. **A board known to have the IO9 wire** (`c6dfu/bodged`): the ROM path at every release,
   as 1.18/1.19 did. `c6_flash_huge_app` checks the C6's partition table is huge_app (the
   MD5 of its five entries) and writes the front end into huge_app's `app0` at 0x10000.
   Nothing else is written. The table, otadata and the bootloader stay.
2. **Otherwise, one full search per (running image, carried image) pair, up to three if cut off**
   (`c6dfu/older` and the count `older_n`, written before trying, so resets mid-try can't
   loop forever, and one cut before the wire was found doesn't leave the C6 behind). An
   update the user installs starts the count again:
   - the SDIO D2 strap: a bench front end from before the flasher's command still has the
     strap hook, so on our layout the flasher answers and installs the front end (rig-5
     boards A and B, 12-20);
   - else the ROM path through IO9, entered up to four times (one entry can miss: a rig
     board with the wire got in 9 times out of 13). If the ROM answers, the board is marked
     bodged before anything is written, and the front end goes into huge_app's `app0`;
   - else (no flasher, no wire) the front end is used as it is.
3. **Whatever runs is reported.** The Welcome's features carry `fe:<hex>` (the front end's
   image) and `fe_stale` when it isn't the one the P4 carries, with `fe_usb` once the search in 2
   found no way in: only USB updates that one. The app shows the Wi-Fi
   chip's firmware in the device details, warns while it is out of date, and the mesh
   section says why whole-mesh control is off (`web/src/net/frontEnd.ts`).

A front end on huge_app doesn't claim `LK_FE_DFU` (`relay_main.cpp`: only when the table
has the flasher), so its P4 keeps using the ROM path for it.

**Power loss on the ROM path.** The wire is in mask ROM, so nothing a cut does is final: the
P4 remembers the wire before it writes, and a torn `app0` (no front end answers) is written
again through the ROM at the next boot and from the retry loop (every sixth backoff step),
as the stuck-front-end recovery does with the strap on our layout.

## 3. The flasher protocol

The protocol is in `firmware/c6dfu/c6dfu_proto.h` (pure, host-tested by
`c6dfu_proto_test`). It travels in `LK_LINK` frames whose op byte is `LK_OP_FLASH`.

- A request is `op, cmd, tag, args`. A reply is `op, cmd | 0x80, tag, status, data`.
- One request is in flight at a time. The reply is the flow control: a write is
  acknowledged once it is in flash.

| cmd | arguments | reply data |
| --- | --- | --- |
| INFO | – | the running partition, flash size, layout (ours or foreign) |
| ERASE | off, len (4 KB-aligned) | – |
| WRITE | off, ≤ 4000 B | – |
| MD5 | off, len | 16-byte MD5 (the C6 ROM's MD5) |
| BOOT | mode: OTA0, FLASHER, BACK (to the app it was installed over), RESTART | – |

ERASE and WRITE are refused (`C6DFU_OVERLAPS_RUNNING`) if they touch the flasher's own
image, and refused if they run past the end of flash.

### 3.1 Cleaning a board (`C6 WIPE`)

A bench board should go back without anything a run left on it. The P4 can be erased through
its boot ROM, but only a program on the P4 can reach the C6. c6migrate's `C6 WIPE`
(`firmware/p4/c6flash/c6_wipe.h`) does that through the flasher:

- It first reads the layout, the table, the flasher and the bootloader (`C6 CHECK` does only
  that). If the layout or the table isn't ours, it erases nothing. A migrated board keeps the
  factory's bootloader (§5.1) and the flasher of its migration, so either one, if it isn't
  the one in this c6migrate, has to be named by its full MD5. Take the flasher's from the
  c6migrate that installed it.
- It erases otadata, app0, nvs, spiffs and coredump, and reads each back blank by MD5.
- The bootloader, the table and the flasher are refused by address for every erase
  (`c6_wipe_test`). Without them only a wire on the board brings the C6 back.
- otadata goes first. Until it is blank the front end's slot is whole; after that the
  bootloader boots the flasher without looking at ota_0. So a power cut at any point leaves
  a C6 that boots, and running the command again finishes the job.
- With otadata blank it restarts the C6 once and goes on only if the flasher answers. Up to
  there it has erased nothing that a normal update doesn't.
- The bootloader, the table and the flasher's slot must have the same MD5 before and after.

The C6 stays in the flasher. The next P4 player finds it there and installs its front end.

## 4. The C6's partition table on the P4 boards

From `firmware/p4/c6flash/partitions_c6_frontend.csv`: huge_app, with the factory slot cut
from the front of the app slot. nvs, otadata, spiffs and coredump keep huge_app's offsets.

| name | type | offset | size |
| --- | --- | --- | --- |
| nvs | data/nvs | 0x9000 | 0x5000 (20 KB) |
| otadata | data/ota | 0xE000 | 0x2000 (8 KB) |
| flasher | app/factory | 0x10000 | 0x60000 (384 KB) |
| app0 | app/ota_0 | 0x70000 | 0x2A0000 (2688 KB) |
| spiffs | data/spiffs | 0x310000 | 0xE0000 (896 KB) |
| coredump | data/coredump | 0x3F0000 | 0x10000 (64 KB) |

- The flasher is 292 KB (`layout_test` keeps 16 KB of headroom).
- The front end fits with more than 64 KB to spare.
- The front end's OTA code ignores a factory slot labelled `flasher`: it is not a network
  OTA loader.

Bundles (`c6_bundle.py`):

- **The player's bundle** (`c6_bundle_frontend`) is the front end alone. The player never
  writes the bootloader, the table or the flasher.
- **The full bundle** (`c6_bundle_full`: flasher, front end, otadata, table, bootloader, in
  that order) is c6migrate's.

## 5. The one-time migration

### 5.1 Factory boards (ESP-Hosted on the C6, no bodge)

c6migrate's `C6 MIGRATE` (`c6_migrate.cpp`) runs these steps:

0. **Resume.** If a flasher already answers (an earlier run stopped part-way), carry on
   from it on whichever layout it reports, with no reset and no second ESP-Hosted OTA. A
   flasher that has been spoken to says HELLO again after 2 s without a request, so it is
   found.
1. **Probe.** EN pulse, then SDIO card init. A C6 that answers nothing is not ESP-Hosted:
   stop, nothing changed. (ESP-Hosted's host code corrupts its heap on a silent card.)
2. **ESP-Hosted OTA of the flasher image.** The host stack is ESP-Hosted's own API, not
   arduino's wrapper. The slave writes it into its inactive OTA slot. Old slaves boot it on
   OTA end; newer ones (2.6+) are sent `activate`.
3. **The flasher on the foreign layout.**
   - The P4 waits up to 20 s for its HELLO. If none, an EN pulse and 20 s more: the factory
     bootloader boots the new slot.
   - The flasher marks itself valid on the P4's first request, not at boot. Until then a
     factory bootloader with rollback still rolls a flasher that crashes or that the P4
     can't reach back to ESP-Hosted; once the P4 talks to it, a reset doesn't.
   - The P4 checks that the C6 has 4 MB of flash (our table needs it); if not, `BOOT_BACK`
     and stop.
4. **The flasher writes itself into our factory slot (0x10000).**
   - It refuses if that overlaps the slot it runs from.
   - On any failure: `BOOT_BACK` to ESP-Hosted. Once this write has started, ESP-Hosted's
     ota_0 (at 0x10000 on rig-5's boards) is gone: `BOOT_BACK` then finds nothing valid, and
     the flasher stays where the P4 can reach it.
5. **Our partition table (0x8000).** This is the one bricking window (§8). IDF aborts any
   write below the table's end (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`): the flasher
   writes and erases below 0x9000 with that guard off, and refuses anything below 0x8000
   (the bootloader).
6. **Erase otadata (0xE000) and nvs, then `BOOT_RESTART`.** The factory bootloader reads
   our table, finds otadata blank and boots the flasher from the factory slot.
7. **On our layout:** erase spiffs (fresh littlefs), write the front end, `BOOT_OTA0`.

The factory bootloader stays. Our table and images are stock IDF formats it reads. Writing
our bootloader too would add a second bricking window, for nothing.

**Flash reads under the factory bootloader.** Our C6 SDK is Arduino's `qio_qspi` build, so
`esp_flash_read` uses quad I/O. That needs the flash's QE bit, which a QIO bootloader sets
and the app never does. The factory bootloader runs the flash in DIO and leaves QE clear.
Under it every SPI1 read returns garbage. Code still runs (the cache uses the bootloader's
DIO setup), and erase and page program (single-line commands) still land. On board B the
flasher's own image read as 0xFF, and 0x0 and 0x8000 read the same bytes. Every C6 app of
ours (the flasher, the front end, the bench stand-in) links `c6dfu_flash_dio`, which
switches esp_flash reads to DIO in the SECONDARY init stage, before anything reads the
flash. Without it, after a migration the front end's NVS and littlefs would read garbage
too.

**A flasher that can't read** (one built before that fix, left running on ESP-Hosted's
layout) still writes correctly. c6migrate's `C6 BLIND` replaces it without reading. It
writes the bundle's flasher at 0x10000 without verifying, erases 0x9000–0x10000
(ESP-Hosted's nvs, otadata and phy_init) and restarts. With otadata blank the bootloader
boots ota_0, the new flasher; if that image were bad it would fall back to the old one in
ota_1. Then it checks the image by MD5 (the new flasher reads correctly). The flasher now
sits at 0x10000, which is also our factory slot, so `C6 MIGRATE` resumes there: the
flasher copy is skipped by MD5, then come the table, the erases and the front end.

### 5.2 Board after migration

The board has:

- the factory bootloader;
- our table;
- the flasher in factory;
- the front end in ota_0.

After that, the player keeps it up to date (§2.4).

### 5.3 Bodged boards

A board with the IO9 wire, running an older front end on the huge_app layout, can move over
once with c6migrate's `C6 BRINGUP`. That is the ROM path (`c6_flash` with
`kWaveshareP4Wifi6Bodged`), writing the full bundle. Until then the player keeps its front end
current through the same ROM path, in huge_app's `app0` (§2.4): the field's P4 lamps need no
visit. Moving them onto the flasher layout over the air would need the flasher (~170 KB
compressed) inside the P4 image, which its OTA slot has no room for today.

## 6. Hardware plan

### 6.1 Board A (rig-5, CH343 5CF7153559)

Board A's C6 was left in an app that forced the USB-only ROM downloader at every boot (the
failed ROM-route test, §12). Its ESP-Hosted ota_0 was intact; only otadata pointed at the
bad app. Rescue, with a temporary C6 IO9 -> P4 GPIO4 jumper:

1. `C6 ROMERASE D000,0`: the ROM path (IO9 strap + EN) answers and the stub runs; reports
   an MD5 only (a probe of the wire).
2. `C6 ROMERASE D000,2000`: erase ESP-Hosted's otadata; on the next boot ESP-Hosted runs
   from ota_0 and answers SDIO again (`C6 PROBE`).

From there it is a factory board, and the steps below need no wire. On the bench image
`esp32p4_c6migrate`:

1. `C6 MIGRATE`: the full migration (§5.1); `C6 STATUS` shows the front end.
2. `C6 DFU`: the commanded path. The front end is already in place, so expect an MD5 skip,
   then a front end with a different SHA.
3. `C6 STUCK`, then `C6 RECOVER`: the stuck-app recovery with the D2 strap.
4. `C6 TEAR`: a torn front-end write followed by a reset, which must land in the flasher;
   then `C6 DFU`.
5. Flash `esp32p4_player_c6`. Check that it updates the C6 through `LK_OP_DFU` and recovers
   `C6 STUCK` (run from the bench image first) through the strap.

### 6.2 Board B (rig-5, CH343 5CF7155722): the final smoke test

Board B runs only after board A has passed every step above. Each step, and its recovery
if it fails:

| step | what runs | if it fails | recovery |
| --- | --- | --- | --- |
| B0 | flash `esp32p4_c6migrate` onto the P4 (esptool over the CH343) | P4 doesn't boot | reflash the P4 over the CH343 (the P4 is never at risk) |
| B1 | `C6 STATUS`: no HELLO expected (ESP-Hosted) | – | read-only |
| B2 | `C6 MIGRATE` steps 1–2 (probe, ESP-Hosted OTA) | OTA error | none needed: ESP-Hosted keeps running (it writes only its inactive slot) |
| B3 | step 3: flasher HELLO on the foreign layout | no HELLO after reset | ESP-Hosted's bootloader rolls back to ESP-Hosted, or the flasher's 60 s idle timeout hands back |
| B4 | step 4: flasher into 0x10000 | refused or failed | `BOOT_BACK` to ESP-Hosted (automatic) |
| B5 | step 5: partition table | write error (power is not cut on the bench) | rerun `C6 MIGRATE` before any reset: it resumes from the running flasher (step 0). A cut inside the ~50 ms write needs the bodge |
| B6 | step 6: otadata erase, restart onto our layout | no HELLO | EN pulse: blank otadata, so the bootloader boots the flasher |
| B7 | step 7: front end into ota_0, boot it | write or verify error | the C6 stays in the flasher; `C6 DFU` retries |
| B8 | flash `esp32p4_player_c6`; the C6 comes up; a front end with another SHA is updated through `LK_OP_DFU` | no HELLO | `C6 RECOVER` from the bench image (D2 strap) |

## 7. Why not the C6 ROM's own downloader

The first version of this design forced the ROM downloader from software: the
`LP_AON_FORCE_DOWNLOAD_BOOT` bit, then a reset. It cannot work.

**The ROM code.** `esp32c6_rev0_rom.elf` (esp-rom-elfs 20260528), `main` at 0x400188d0:

- The ROM starts the SDIO slave (`sip_init_attach`) only for strap values 1 and 4 to 7.
  Those are GPIO9 low with GPIO8 high: "DOWNLOAD(USB/UART0/SDIO_...)".
- The forced path presents strap 0, `USB_BOOT` ("wait usb download"). That mode serves only
  the C6's own USB-Serial-JTAG. rig-5's C6 devkits print that same banner after a USB-JTAG
  reset into download.

**On hardware (rig-5 board A, 2026-12-16).**

- The factory ESP-Hosted slave accepted an OTA of the old rescue app over SDIO. The
  slave's version is unknown: it doesn't answer `Req_GetCoprocessorFwVersion`.
- The rescue app ended in the forced downloader.
- From then on nothing answered SDIO card init: across EN pulses, with D2 held, with D2
  driven high, or once a second for 60 s.

## 8. What can still brick a board

- **Factory boards:** a power cut during the migration's partition-table write (one 4 KB
  sector, ~50 ms), once per board. Recovery is the IO9 wire or the C6's UART0 (the J2 pads).
  Whether the Waveshare board routes the C6's USB anywhere is unverified.
- **A front end without the boot hook** that hangs with a valid image. Ours links it
  (`c6dfu_boot_hook`, alwayslink). A future front end that dropped it would be recoverable
  only by a torn-write fallback.
- **Not a brick risk:**
  - any front-end write (§2.3);
  - the flasher writing anything outside its own slot;
  - the player (it never touches a C6 it hasn't seen as ours).

## 9. Boot-time cost for the lamp

A normal front-end boot pays one GPIO read (a few µs) in the SECONDARY init stage. Only
while the P4 holds D2 low does the check take 20 ms, and then the C6 restarts into the
flasher anyway. There is no grace window at every boot, so a lamp never blips for this.
The "2 s grace window" is the P4's 3 s strap hold across a reset.

## 10. P4 image size

- **The player** carries only the front end, not the flasher, table or bootloader, and does
  not link ESP-Hosted. Its release (tracker) build is 3,027,600 B, in the 3 MB slot with
  118 KB to spare. main's is 3,042,320 B.
- **The bench image** `esp32p4_c6migrate` carries the full bundle and ESP-Hosted: 2.09 MB.

## 11. Code

| where | what |
| --- | --- |
| `firmware/c6dfu/c6dfu_proto.h` | the flasher protocol (pure) + `c6dfu_proto_test` |
| `firmware/c6dfu/c6dfu_strap.h` | the strap debounce (pure) + `c6dfu_strap_test` |
| `firmware/c6dfu/c6dfu.cpp`, `c6dfu_boot_hook.cpp` | strap read, `c6dfu_boot_flasher`, the front end's boot hook |
| `firmware/c6dfu/flasher_main.cpp` | the flasher app |
| `firmware/c6dfu/stuck_test_main.cpp` | a hanging front-end stand-in with the boot hook (bench) |
| `firmware/p4/c6flash/c6dfu_client.*` | the P4's flasher client |
| `firmware/p4/c6flash/c6_migrate.cpp` | the ESP-Hosted migration (bench image only) |
| `firmware/p4/c6flash/c6_flasher.*` | bundle access; the ROM path (bodged boards only) |
| `firmware/p4/c6flash/c6migrate_main.cpp` | the bench image's console commands |
| `firmware/player_app/link_transport.cpp` | the player: update and recover a C6 of ours |
| `firmware/player_app/relay_main.cpp` | the front end: `LK_OP_DFU` restarts into the flasher |

## 12. Hardware results

- **2026-12-16, board A:** the ROM route failed as described in §7. Board A's C6 needs
  rescue (desk D-771).
- **2026-12-17, board A: rescued through a temporary IO9 jumper, then migrated and drilled
  without it.**
  - `C6 ROMERASE` (§6.1): the C6 ROM answered SDIO and the stub ran 1.9 s after the strap;
    erasing otadata took 31 ms. ESP-Hosted answered SDIO within 1 s of the next boot.
  - `C6 MIGRATE` in one pass, 28.4 s: ESP-Hosted OTA 3.7 s, flasher HELLO 5.5 s later
    from ota_1, flasher into 0x10000 in 1.6 s (it reads right now, §5.1), table 27 ms, front
    end 1.58 MB in 7.3 s. `C6 STATUS`: the front end matches, features 0x03.
  - Drills, after the jumper was pulled (a ROM probe then reached our flasher, not the ROM):
    commanded DFU with an MD5 skip 1.4 s; `C6 STUCK`, then `C6 RECOVER` (D2 strap) 12 s;
    `C6 STUCK`, then `C6 DFU` falling back to the strap 15.1 s; `C6 TEAR` back in the
    flasher after a plain reset in 1.4 s.
  - The player on board A met a front end that an earlier P4 run had left mid-stream (the
    first boot after c6migrate, with this P4's NVS not yet knowing the C6): a stale HELLO,
    then silence, or only stale bytes. It had reset only a C6 it already knew. Two fixes:
    one plain reset of any C6 at P4 boot (as main did), and a C6 learned during a boot gets
    the recovery (resets, the strap) at once; before, the NVS read was cached until the next
    boot.
- **2026-12-16, board B (factory P4 + factory ESP-Hosted C6, no bodge): migrated and
  drilled, no bodge.**
  - ESP-Hosted OTA of the flasher: 3.1 s (slave too old to report its version). The
    flasher said HELLO 5.5 s later from ESP-Hosted's ota_1 (0x190000, +0x180000).
  - The first run stopped at the flasher's copy into 0x10000: "MD5 differs". That was the
    QIO read bug (§5.1). The writes had landed; the reads were garbage. `C6 BLIND` put the
    fixed flasher at 0x10000 in 1.5 s, and it read back right.
  - `C6 MIGRATE` resumed from it and finished in 8.8 s: table 28 ms, restart onto our layout
    0.5 s, front end 1.58 MB written and verified in 7.0 s.
  - Commanded DFU (`LK_OP_DFU`, MD5 skip): 1.4 s.
  - A deliberately hung app (`C6 STUCK`), recovered by `C6 DFU`: the HELLO probe fails in
    3 s, then the D2 strap across an EN pulse (3 s hold). The flasher answers 34 ms after
    the hold; the front end is written and booted in 8.3 s. Total 14.7 s.
  - Torn write (`C6 TEAR`): a plain EN reset lands in the flasher in 0.4 s.
  - Found on the way: IDF's `essl_sdio_init` waits for SDIO function 1 with no timeout. A
    C6 whose app never starts the slave hung the P4 there for good, and that included the
    player (`link_transport.cpp`) facing a hung front end. Both now wait, bounded, in
    `c6_sdio_fn1_ready` first.
  - The player (`esp32p4_player_c6`) on board B:
    - It learns "our flasher layout" from the first HELLO.
    - It updates an older front end by command: from boot to the new front end up takes
      19 s, of which 8.2 s is the flasher.
    - It recovers a hung app on its own: no front end on SDIO, then the strap, then the
      flasher. From boot to the front end up takes 27 s.
    - Two player bugs came out of these runs. First, `LK_OP_DFU` was dropped because
      `send_msg` sends nothing before the link is up. Second, a released D2 read low at the
      C6, so the player's normal reset at boot sent the front end into the flasher. The
      fix drives D2 high through the reset and the boot, then releases it with its
      pull-up.
